# Adding a YoLink Device Type

How to teach the server a new YoLink device type, now that YoLink synthesis is
database-driven (no more hardcoded `_DEVICE_MAP` in `YoLink.js`).

---

## First: which kind of "adding a device" is this?

- **A new physical device of a type the server already supports** (e.g. another
  THSensor) → **nothing to do.** The adapter discovers it on the next sync
  (`Home.getDeviceList`) and synthesizes it from the existing map rows.
- **A new device *type*** the server doesn't handle yet (Manipulator valve,
  Siren, Lock, …) → **this document.** You add rows so the adapter knows how to
  turn that type's flat YoLink state into canonical endpoints/clusters.

Support for a type = **the type appears in `yolink_endpoint_map`.** If it isn't
mapped, `getNodeList` skips it (logged as "Skipping unmapped type").

---

## The tables, in three groups

| Group | Tables | Who owns it | Do you touch it? |
|---|---|---|---|
| **Canonical dicts** (shared, `protocol='YoLink'`) | `endpoint_type_dict`, `endpoint_type_cluster_dict`, `cluster_dict`, `attribute_dict`, `cluster_adapter_dict` | hand-authored | **Only if** you introduce a canonical endpoint type / cluster / attribute that doesn't exist yet. Most reuse. |
| **Native catalog** (`yolink_*_dict`) | `yolink_type_dict`, `yolink_attribute_dict`, `yolink_function_dict` | **machine-generated** by `import_catalog.mjs` | **Never by hand.** Already populated for all 31 documented types. You *read* it to see the native field/method names. |
| **Mapping** (`yolink_*_map`) | `yolink_endpoint_map`, `yolink_attribute_map`, `yolink_command_map` | **hand-authored** | **Yes — this is the main work.** |

Plus, rarely: a **transform** in `YoLink._TRANSFORMS` (code) if the value needs a
conversion the existing transforms don't cover.

The native catalog (`yolink_*_dict`) is your **reference** while authoring — it's
the faithful capture of YoLink's published API. The mapping (`yolink_*_map`) is
the **implemented subset** you're adding.

---

## Step 1 — Read the native surface from the catalog

The catalog already holds every documented type. Look up what the type reports
and which methods it exposes:

```sql
SELECT field, data_type, enum_values, description
FROM   yolink_attribute_dict WHERE yolink_type = 'Manipulator';

SELECT method, param_name, param_type
FROM   yolink_function_dict  WHERE yolink_type = 'Manipulator';
```

(If the type is brand-new to YoLink's docs and not in the catalog, refresh it
offline: `node server/data/yolink/import_catalog.mjs Manipulator`, then apply the
generated `yolink_doc_baseload.sql` to your working DB. It INSERTs only the
newly-documented rows (`ON CONFLICT DO NOTHING`) and never disturbs existing
curation — it's a dev aid, not a shipping artifact. You ship the catalog rows in
Step 6 with `dump-and-reload-migration`.)

From this you learn, e.g., that a Manipulator reports `state` as the enum
`["closed","open"]` and is driven by `Manipulator.setState`.

---

## Step 2 — Decide the canonical shape

Map the native surface onto Matter-style **endpoints → clusters → attributes**,
emitting the **same raw value forms Matter uses** (On/Off→boolean, Occupancy→1/0,
temperature→°C×100, battery→0–200, level→0–254). That uniformity is why the
domain/UI treat YoLink and Matter identically.

For a Manipulator (a water valve) modeled as a simple open/close actuator:

| Native field | Canonical endpoint | Cluster / attr | Transform |
|---|---|---|---|
| `state` (`open`/`closed`) | valve service | OnOff `6/0` | `bool_token {true:'open'}` |
| `loraInfo.signal` | (same endpoint) | RSSI `54/4` | `signal` |
| command On/Off | | OnOff `6` | → `setState {state:open/close}` |

Clusters `6` (OnOff) and `54` (RSSI) are **already** defined for YoLink, so no
`cluster_dict`/`attribute_dict` work. We do want a dedicated **valve endpoint
type** (so it reads "Open/Closed", not "On/Off") — that's new.

---

## Step 3 — Canonical dicts (only the new bits)

Reuse an existing endpoint type when one fits (`266` On/Off plug, `263` motion,
`770` temp, `775` humidity, `21` contact, `67` leak, `260` dimmer, `61006` garage
controller). Add rows only for genuinely new canonical structure.

A valve has no standard Matter device type, so — exactly like the garage
controller (`61006`) — give it a **YoLink-private synthetic type id** (use the
high private range; `61007` here). See the example below.

```sql
-- New endpoint type for the valve (models open/close as On/Off).
INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, scope, primary_cluster_id)
VALUES ('YoLink', 61007, 'Valve', 'Simple', 'Endpoint', 6)
ON CONFLICT (protocol, endpoint_type_id) DO NOTHING;

-- Which clusters that endpoint type carries.
INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 61007, 6,  1, 1),   -- On/Off (operate)
    ('YoLink', 61007, 54, 0, 1)    -- signal
ON CONFLICT (protocol, endpoint_type_id, cluster_id) DO NOTHING;

-- OPTIONAL: display "Open"/"Closed" (and mark open as the hot/active state)
-- instead of the generic "On"/"Off". cluster_adapter_dict maps the CANONICAL raw
-- value (post-transform: true/false) -> label + hot_value, keyed by endpoint type.
INSERT INTO cluster_adapter_dict
    (protocol, cluster_id, attribute_id, internal_value, inbound_value, zdisplay_name, endpoint_type_id, endpoint_type_name, hot_value)
VALUES
    ('YoLink', 6, 0, 'Open',   'true',  'Open',   61007, 'Valve', 1),
    ('YoLink', 6, 0, 'Closed', 'false', 'Closed', 61007, 'Valve', 0)
ON CONFLICT (protocol, cluster_id, attribute_id, inbound_value, endpoint_type_id) DO NOTHING;
```

> **When you'd touch `cluster_dict` / `attribute_dict` too:** only if the type
> introduces a canonical cluster/attribute nothing else uses yet. Follow the
> shape of existing rows in those tables (see the catalog seed in migration
> `0002_catalog.sqlite.sql`) — a numeric measurement (e.g. `TemperatureMeasurement`)
> or a mapped boolean (e.g. `BooleanState`). Set `attribute_dict.value_category`
> = `mapped` (enum, resolved
> via `cluster_adapter_dict`), `numeric` (scaled via `multiplier`/`precision`), or
> `ignore`; set `is_telemetry=1` for values that should chart.

---

## Step 4 — The mapping rows (the core work)

### 4a. `yolink_endpoint_map` — the type's synthesized endpoints

One row per service the type presents.

```sql
INSERT INTO yolink_endpoint_map (yolink_type, endpoint_id, endpoint_type_id) VALUES
    ('Manipulator', 1, 61007);
```

A multi-service type gets several rows with distinct `endpoint_id`s (see how
`THSensor` fans out to `770` + `775`, or `MotionSensor` to `263` + `770`). The
lowest `endpoint_id` is the lead service; there is no "primary" flag — a device's
primary service is decided downstream by `device_service.sort`, not by the
adapter.

### 4b. `yolink_attribute_map` — native field → canonical attribute

One row per attribute each endpoint exposes. Columns:

| Column | Meaning |
|---|---|
| `endpoint_id` | which endpoint (from 4a) |
| `source_field` | the **catalog field path** (`yolink_attribute_dict.field`); validated at load |
| `cluster_id`, `attribute_id` | canonical target |
| `transform` | a fn in `YoLink._TRANSFORMS` (see reference) |
| `transform_arg` | JSON arg for the transform, or `NULL` |

```sql
INSERT INTO yolink_attribute_map
    (yolink_type, endpoint_id, source_field, cluster_id, attribute_id, transform, transform_arg) VALUES
    ('Manipulator', 1, 'state',           6,  0, 'bool_token', '{"true":"open"}'),
    ('Manipulator', 1, 'loraInfo.signal', 54, 4, 'signal',     NULL);
```

Notes:
- `source_field` must match a `yolink_attribute_dict.field` for this type (or
  start with `loraInfo` — the MQTT-report envelope, which is whitelisted). A
  mismatch logs a warning at startup.
- **Declare every attribute the endpoint has, even read-only ones** — the
  interpreter emits the full topology (value `null` when unknown) so each cluster
  is indexed and later live reports have a home.

### 4c. `yolink_command_map` — canonical command → native method (actuators only)

Skip this for read-only sensors. `method` is the **bare action**; the interpreter
prefixes the device type at runtime (`Manipulator.setState`).

```sql
INSERT INTO yolink_command_map
    (yolink_type, cluster_id, command_name, method, params_template, param_transform, echo) VALUES
    ('Manipulator', 6, 'On',  'setState', '{"state":"open"}',  NULL, NULL),
    ('Manipulator', 6, 'Off', 'setState', '{"state":"close"}', NULL, NULL);
```

| Column | Meaning |
|---|---|
| `method` | bare YoLink action (`setState`, `toggle`, …); prefixed with the type at runtime |
| `params_template` | static JSON params, or `NULL` when computed |
| `param_transform` | names a builder in `YoLink._PARAM_BUILDERS` (e.g. `level_params`); overrides `params_template` |
| `echo` | optimistic result JSON for **state-less** devices that don't report back (e.g. the garage's momentary toggle carries `{"state":"open"}`) |

---

## Step 5 — Transforms (code — only if needed)

The existing registry covers the common cases. Add to `YoLink._TRANSFORMS` only
if none fit.

| Transform | Native → canonical | `transform_arg` |
|---|---|---|
| `bool_token` | status token → boolean | `{"true":"open"}` (+ optional `"default":false`) |
| `bool_num` | status token → 1/0 (Occupancy) | `{"true":"alert"}` |
| `temp_c100` | °C → °C×100 | — |
| `humidity_c100` | %RH → %RH×100 | — |
| `battery_50` | 0–4 level → 0–200 | — |
| `level` | 0–100 → 0–254 | — |
| `signal` | reads `loraInfo.signal` (RSSI) | — |

Param builders (`YoLink._PARAM_BUILDERS`), for commands whose params are computed:
- `level_params` — Matter Level `0–254` → `Dimmer.setState` (`0` → close).

**Example that needs a new transform:** a **Siren** reports `state` as
`["normal","alert","off"]` — three states, so `bool_token` (two-state) doesn't
fit. You'd add a small transform (e.g. map to an alarm cluster, `off→0`,
`alert→…`) and reference it from the map row. Transforms are the *only* per-value
code; everything else is rows.

---

## Step 6 — Ship it as migrations, then verify

Everything you authored ships through the migration runner (see
`server/data/migrations/README.md`). Two migrations cover a new type:

1. **Native catalog rows** for the type (loaded via the Step 1 base-load, plus any
   curation you applied) — snapshot them, all columns preserved:
   ```
   node server/tools/dump-and-reload-migration.mjs yolink-manipulator-catalog \
        yolink_type_dict yolink_attribute_dict yolink_function_dict
   ```
2. **Your canonical-dict + mapping rows** (the `INSERT … ON CONFLICT DO NOTHING`
   statements from Steps 3–4 — already idempotent, generic SQL) — scaffold a
   migration and paste them in:
   ```
   node server/tools/new-migration.mjs yolink-manipulator-mapping
   ```
3. **Restart the server.** The runner applies both pending migrations, then
   `_loadCatalog` rebuilds `_MODEL` at connect(); the new type is now synthesized.
   A physical device of that type appears on the next sync. **Commit both migrations.**

Sanity check after restart: the device's node should show the expected endpoints,
and there should be **no** "Skipping unmapped type" or "mapped field not in
catalog" warnings for it in the log.

---

## Checklist

- [ ] Type's native fields/methods confirmed in `yolink_attribute_dict` / `yolink_function_dict`
- [ ] Canonical endpoint type chosen (reused) or added to `endpoint_type_dict` + `endpoint_type_cluster_dict`
- [ ] Any brand-new cluster/attribute added to `cluster_dict` / `attribute_dict` (+ `cluster_adapter_dict` for enums) — usually none
- [ ] `yolink_endpoint_map` row(s)
- [ ] `yolink_attribute_map` rows (every attribute per endpoint, `source_field` matches the catalog)
- [ ] `yolink_command_map` rows (actuators only; bare `method`)
- [ ] New transform in `YoLink._TRANSFORMS` only if no existing one fits
- [ ] Shipped as migrations (`dump-and-reload-migration` for catalog, `new-migration` for mapping) + server restarted; log clean of "unmapped"/"not in catalog" warnings

---

## Reference: how a report flows through the model

```
YoLink report ──► _resolveField(field) ──► transform(raw, arg, blob) ──► canonical raw
                    │                                                        │
   'state.temperature' reads _stateObj (data.state OR hoisted root)          │
   'state'/'state.state' → the status enum                                   ▼
   other paths → root                                     attribute_updated {cluster,attr,value}
                                                                             │
                                              ValueResolver (multiplier / cluster_adapter_dict) ──► display + hot
```

Field-resolution rule (in `_resolveField`): `state` and `state.state` resolve to
the status enum in either wire shape; any other `state.x.y` reads `x.y` from
`_stateObj`; a non-`state` path reads from `_stateObj` too (so a hoisted root
field like the Dimmer's `brightness` works). This one rule replaces all the old
per-extractor string/object checks.
