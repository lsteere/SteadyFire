# Re-Commissioning — Design

Status: **SCOPE — parked on the backburner 2026-08-27** (no code named re-commission exists)
Roadmap item: CLAUDE.md → Upcoming → "Re-Commissioning — PARKED"

> Deprioritized by the user the day after it was scoped. Not cancelled. This spec is
> complete and measured, so picking it back up costs no re-derivation — start at §4,
> which is the finding that decides the shape of the whole feature.
Grounded against the live database and the live matterjs-server on 2026-08-26.

---

## 1. Goal

A device is factory-reset, replaced under warranty, or otherwise falls off the
fabric. Re-commissioning **re-pairs it as the device it already was** — keeping its
name, location, groups, kits, favourites, service settings, timers, interlocks,
watches and routines — instead of admitting it as a stranger and making the user
rebuild the house around it.

**Non-goal:** this is not a backup/restore feature, and not a way to recover a
device the user has already deleted. See §4 — that door closes the moment Remove
is pressed, and closing it is correct.

---

## 2. What actually changes on a re-pair

There are two identity layers, and only one of them moves.

| Layer | Example | Survives a re-pair? |
|---|---|---|
| **Entity cids** (`shared/cid.js` `ENTITY`) | `Device.019de0c7-…`, `Rout.`, `Wtch.`, `Group.`, `Curve.` | **Yes — never change** |
| **Protocol cids** (`buildId`) | `Matter.12870094331232977000.30.1.6` | **No — the node_id segment is reassigned** |

The fabric is ours and does not change. Endpoint, cluster and attribute ids are
properties of the model, so for the same hardware they come back identical. The
**only** thing that moves is the `node_id` segment. So the whole operation is one
scoped prefix substitution:

```
Matter.<fabric>.<OLD>.…   →   Matter.<fabric>.<NEW>.…
```

A physical device is anchored by a stable `Device.<uuid>` row that *carries*
`node_cid`, so anything keyed to the device survives on its own. Only the columns
literally storing a protocol cid need rewriting.

---

## 3. The remap surface — measured, not listed

The 2026-07 scope carried a hand-written list of columns to remap. **That list was
already wrong by the time it was written down**: `service_interlock.cluster_cid`
and `service_interlock.target_cid` both hold protocol cids and did not exist yet.
A hand list is exactly the failure mode `CID_REFERENCES` was built to end.

Live scan of `server/data/auto.db` — every column currently holding a protocol cid:

| Column | Rows | Class |
|---|---|---|
| `node.node_cid` | 38 | identity |
| `device.node_cid` | 41 | config |
| `device_service.endpoint_cid` | 63 | config |
| `service_settings.endpoint_cid` | 10 | config |
| `service_settings.override_indicator_cid` | 1 | config |
| `cluster_group_member.cluster_cid` | 24 | config |
| `kit_member.endpoint_cid` | 9 | config |
| `timer.target_cid` | 8 | config |
| `routine_action.target_cid` | 13 | user logic |
| `watch_source.target_cid` | 7 | user logic |
| `service_interlock.cluster_cid` | 1 | user logic |
| `service_interlock.target_cid` | 1 | user logic |
| `event_log.target_cid` | 10 882 | history |
| `telemetry.target_cid` | 27 041 | history |
| `telemetry_rollup.target_cid` | 19 184 | history |
| `notification_log.target_cid` | 57 | history |

Also scanned: **every non-cid-named text column in the schema** for an embedded
protocol cid. The only hits are prose and logs — `note_item.text`,
`note_message.text`, `notification_log.message`, `system_log.*`. **No JSON
parameter blob or free-text config field hides a reference.** The remap surface is
exactly the cid-named columns above.

### 3.1 Drive it from `CID_REFERENCES`, with two named exceptions

`server/classes/storage/CidReferences.js` already declares every cid-storing
column, and `auditCidCoverage()` warns at boot about any column it misses. That is
the inventory — a `RemapService` walks it rather than re-listing it, so the next
cid column added is remapped for free.

Two things the walk must get right:

1. **Match by string prefix, not by `accepts`.** Several `keep` entries declare no
   `accepts` at all (that omission already silently broke the reverse walk once —
   see the registry's own notes). Prefix matching needs no declaration:
   `value = OLD OR value LIKE OLD || '.%'`. It is also immune to the `:<attr>`
   suffix, which rides at the *end* of a cid — the one place where prefix matching
   beats `parseId`.
2. **The registry auto-exempts `<table>_cid` identity columns**, so it does not
   name `node.node_cid` or `fabric.fabric_cid`. `fabric_cid` never changes;
   `node.node_cid` is the row the whole operation pivots on and must be handled
   explicitly. It is also what forces the ordering in §5.

---

## 4. ★★ The constraint that reshapes the project

**Remove destroys the config that re-commissioning exists to preserve.**

`NODE_REMOVE` → `SyncService.removeNode()` → `sweepCidReferences()`. The sweep is
doing its job, and its `delete` policies take:

- `cluster_group_member` — group membership
- `kit_member` — kit membership
- `user_favorites`
- `timer`
- `service_settings` — service name, image, level curve, override indicator
- `service_interlock.cluster_cid` — the safety interlock row

Only `routine_action` and `watch` survive, flagged `is_dangling`.

So **"remove it, add it back, then repair" cannot work.** By the time the new node
arrives there is nothing left to remap. Re-commissioning has to be taken **instead
of** Remove, while the old node row is still present and merely offline.

That is safe by construction: `AUTHORITIES` resolves an endpoint against
`device_service`, whose rows persist for an offline node, so an offline device is
never swept — the config sits intact for as long as the user needs.

**Consequence for `NODE_REMOVE`:** its probe mode (`force: false`,
`command/Node.js:415`) already returns the affected watches and routines. It
should also say what removal *discards* — groups, kits, favourites, settings,
timers, interlocks — and point at Re-pair when the device is being reset or
replaced. Today the probe reports the two things that survive and stays silent
about the six that do not.

---

## 5. Ordering — both nodes exist at once

At the moment the user says "this replaces X", the database holds **both** node
rows and **both** sets of device/device_service rows: commissioning fires
`node_added`, which syncs the new node and lets `Device.syncNode()` mint fresh
`Device.<uuid>` rows and `AutoName` name them. `node.node_cid` is a primary key
and `device_service.endpoint_cid` collides, so a naive substitution fails.

The operation, in one transaction:

1. **Delete the new side's `device` + `device_service` rows.** They are seconds
   old, auto-named, and carry no user data.
2. **Prefix-substitute OLD → NEW** across every `CID_REFERENCES` column, plus
   `device.node_cid`.
3. **Delete the old `node` row.** The new one is kept — it carries the correct
   `node_id` and `date_commissioned`.
4. **Rebuild:** `Device.syncNode(newNode)` against the live index, re-index
   `DeviceService`, then `AutoName.refreshAll()`.
5. **Re-derive the dangling flags.** `deriveWatchDangling()` and
   `_danglingFields()` are the definitions; a re-pair is precisely the "re-point"
   that should clear a flag, and nothing else will clear it. A watch that stayed
   flagged is a watch the engine never loads — a silent outage, not a label.
6. **One `sweepCidReferences({ reason })` last.** Cids that did *not* map — a
   firmware update that changed the endpoint layout, or genuinely different
   replacement hardware — get flagged rather than left silently pointing at
   nothing. Report those to the user by name.

`RemapService` lives in `server/classes/domain/` and is protocol-agnostic: the
adapter supplies only the old and new `node_cid`.

---

## 6. Matching the device to what it was

### 6.1 Identity capture is a WRITE gap, not a READ gap

Measured against the live matterjs-server, all 11 Matter nodes:

- **9 of 11** report `SerialNumber` (0/40/15)
- **10 of 11** report `UniqueID` (0/40/18)
- **11 of 11** report at least one

Neither alone covers the house: the two Leviton dimmers report **only** UniqueID,
the Resideo thermostat reports **only** a serial.

Yet only **3 of 42** `device` rows store a serial — and all three are bridged
children of node 16. The read already works: `Matter._cacheAndBuildNodeInfo()`
(`Matter.js:2559`) reads endpoint 0 / cluster 40 / attribute 15, and
`YoLink.js:1351` supplies the vendor `deviceId`. The value simply never reaches the
`device` row, because `Device.syncNode()` sets `g.serial_number = null` for the
node-level grouping (`Device.js:187`) and populates it only for bridged children.

So identity capture is roughly:

- use `node.serial_number` for the `node:` grouping in `Device.syncNode()`
- add `UNIQUE_ID` to `Matter.ATTRIBUTE.BASIC_INFO`, carry `unique_id` on the
  adapter node-info contract (documented at `ProtocolAdapter.js:372`), and add a
  `device.unique_id` column
- match on **serial first, unique_id second**

This is worth doing on its own merits — it is also duplicate detection and a real
answer to "which physical unit is this?".

⚠ **Verify before relying on it:** a serial number certainly survives a factory
reset. Whether `UniqueID` is required to is a spec question that has not been
checked, and the whole match hinges on it.

### 6.2 Suggest, never merge automatically

After commissioning, if the new node's serial or unique_id matches an existing
**offline** node, offer *"This looks like ‹name›. Re-pair it?"*. Never do it
silently: a wrong auto-merge transplants an entire configuration onto the wrong
hardware, and every symptom afterwards points somewhere else.

mDNS advertises no serial, so the match point is **after** pairing reads Basic
Information — never at discovery.

### 6.3 Bridges

A bridge is **multiple `Device.<uuid>` rows sharing one `node_cid`** — verified
live: node 16 (Tapo hub) has three. Re-pairing a bridge matches at the **node**
level and remaps every child device and endpoint at once. The per-child
serial-first matching in `Device.syncNode()` then re-attaches the children
correctly even if the bridge reshuffles endpoint numbers.

### 6.4 YoLink

A YoLink `node_id` is the vendor's `deviceId`, which is stable across a reset — so
the node_cid never moves and there is nothing to remap. The feature is
Matter-shaped, but `RemapService` stays protocol-agnostic so a future Zigbee or
Z-Wave adapter gets it for free.

---

## 7. Flow

Entry point is **not** after Remove (§4). It is on the device itself:

1. An **offline** device's page offers **Re-pair**.
2. That opens the existing commission modal carrying
   `replaces_device_cid` / `replaces_node_cid`. `_modalCommission.jsx` already
   supports a targeted mode with an "Adding ‹X›" banner from Discovery Phase 1b —
   re-pair is a **third target kind**, not a new modal.
3. Commissioning proceeds unchanged (code, QR, or a discovered entry).
4. `RemapService` runs; the user lands on the same device, with its name, its
   place in every group, and its watches live again.
5. Anything that could not be mapped is named explicitly.

The reverse entry also works: commission normally, and if the new node matches an
offline one, offer the re-pair afterwards (§6.2).

---

## 8. Phases

| Phase | Scope | Size |
|---|---|---|
| **0 — Identity capture** | serial + unique_id persisted for node-level devices, both protocols; one migration | small, independently useful |
| **1 — RemapService** | registry-driven prefix remap, ordering, flag re-derivation, final sweep | medium — the core |
| **2 — Flow** | Re-pair entry point, commission-modal target, post-pair suggestion, `NODE_REMOVE` warning | medium |

Phase 1 is testable without Phase 2 by invoking the remap directly against a
copied database.

---

## 9. Open decisions

1. **Re-pair a device that was already removed?** Recommendation: **no.** The
   config is gone (§4) and reconstructing it is a restore-from-backup problem
   wearing a re-pair costume.
2. **Remap history too** (`event_log`, `telemetry`, `telemetry_rollup`,
   `notification_log`)? Recommendation: **yes** — it is one more prefix `UPDATE`,
   ~57k rows across *all* nodes on this database, and it keeps charts continuous
   across a reset. Note that for genuinely *replacement* hardware this merges two
   units' histories under one identity.
3. **Different replacement hardware** (a dead Leviton replaced by a Lutron)?
   Recommendation: allow it. Endpoint layout differs, so some cids will not map —
   the final sweep flags them and the user re-points what is left.
4. **Does `UniqueID` survive a factory reset?** Spec question, unanswered, and the
   auto-match depends on it (§6.1).
5. **The user-facing word.** CLAUDE.md says "Re-Commissioning"; the UI says
   *Device*, not *Node*. "Re-pair" and "Replace" both read better to a novice and
   mean subtly different things. **User's call — do not coin one.**

---

## 10. Do not

- **Do not hand-write the remap column list.** It went stale once already (§3).
  Walk `CID_REFERENCES`; name the identity-column exception explicitly.
- **Do not remap by `parseId` / `accepts`.** Prefix matching, for the two reasons
  in §3.1.
- **Do not run the remap outside a transaction.** A half-remapped device is a
  device whose watches point at two different nodes.
- **Do not auto-merge on a serial match** (§6.2).
- **Do not "fix" this by making the sweep gentler.** The sweep is correct; the
  answer is that re-pair replaces Remove, not that Remove stops cleaning up.
- **Do not create any routine, watch or group as part of this.** The mechanism
  preserves what the user built; it never authors anything.
