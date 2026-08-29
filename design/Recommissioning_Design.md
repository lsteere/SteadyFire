# Re-Commissioning — Design

Status: **COMPLETE.** Phase 0 @cb116aa (mig 2074), Phase 1 @b0ed22c, Phase 2 (mig 2075).
Roadmap item: CLAUDE.md → In Progress → "Re-Commissioning"

Grounded against the live database and the live matterjs-server on 2026-08-26;
every anchor re-verified 2026-08-28.

> **Read §0 first.** The scope was narrowed and five decisions settled on
> 2026-08-29. Sections written before that are marked where they now read
> differently.

---

## 0. Settled — the shape of the feature

This is a **courtesy**, not a recovery system. A device that was factory-reset
without being decommissioned comes back as a stranger; we offer to let it
continue as what it was. That framing decides everything below, and it keeps the
mechanism small.

**Scope: the same physical device only.** Not replacement hardware. Same unit,
same firmware ⇒ the endpoint layout returns identical ⇒ every cid maps. The
final `sweepCidReferences` stays as a *silent safety net*; if it ever speaks,
stop — do not build a "here's what didn't map" fix-up UI.

**The offer is made after pairing, and it expires when the bridge is burned.**
mDNS carries no serial, so identity is only knowable once Basic Information has
been read — every entry path (QR, code, discovered entry) converges there. The
offer stands only while the newly-paired device is **untouched**. The moment the
user does anything with it — renames it, adds it to a group or kit, favourites
it, gives it a setting, points a watch, routine, timer or interlock at it — they
have chosen to treat it as a new device, and the offer is gone.

That precondition is what keeps this simple: an untouched new side carries no
user data, so there is nothing to reconcile and no irreversible choice to
present. **It replaces the merge/conflict handling this spec used to imply.**

### 0.1 "Untouched" is the same registry walk, run backwards

No second inventory, and nothing persisted. Ask whether the *new* `node_cid`
appears in any `CID_REFERENCES` column **other than the two that sync itself
mints** (`device.node_cid`, `device_service.endpoint_cid`). A row in
`cluster_group_member`, `kit_member`, `user_favorites`, `service_settings`,
`timer`, `routine_action`, `watch_source` or `service_interlock` only ever gets
there by user action. Then add the names: `isAutoName()` (`shared/Utils.js`) —
still `·`-marked means never renamed.

This fails in the safe direction. A cid column added later counts as evidence of
touching by default, so an unknown makes the courtesy quietly unavailable rather
than letting it delete something real.

### 0.2 Nothing is stored

No pending-offer flag, no expiry timestamp, no state machine. "Identity matches
an offline node AND the new side is untouched" is computed on demand, so the
same condition drives the prompt at commissioning time and the offer on the
device page — and it stops being true on its own.

### 0.3 ★★ A re-pair must also retire the OLD FABRIC ENTRY

Found 2026-08-29, after Phase 1 was written and before it shipped.

**Our tables are a projection of the fabric, and the fabric is the source.** A
factory reset wipes the DEVICE's copy of the fabric; it does not touch the
CONTROLLER's. So the old node id stays commissioned and stays enumerated. Delete
our node row without unpairing and the next sync reads that entry, finds no
matching row, and admits it as a brand new device — an auto-named ghost that is
permanently offline and can never come back. Half the re-pair silently undone.

`NODE_REMOVE` already refuses for precisely this reason — *"the next sync
rebuilds it from the vendor account, so the user would watch a 'deleted' device
come back and take its watches and routines with it"* — and the same rule binds
here. So a re-pair **demands `can_remove_node` up front** and unpairs the old
node id as its final step.

**⚠ THE ORDER IS NOT A PREFERENCE.** The unpair happens AFTER the rows have
moved, never before: unpairing fires `node_removed` → `SyncService.removeNode()`
→ `sweepCidReferences()`, which deletes exactly the config §4 is about. Once the
remap has committed, that same event finds nothing under the old cid and is the
harmless no-op `NODE_REMOVE` already relies on. Validate early, act last.

A failed unpair is **reported, not thrown** (`fabric_removed: false`): the
re-pair itself committed and works, and the leftover is a separate recoverable
problem. Swallowing it would hand the user the ghost with no way to know why.

**Replace is exempt.** The old unit is alive, its node row stays, and the next
sync matches it to that row — nothing was deleted, so there is no ghost.

### 0.4 "No" means no thanks

Declining does **not** delete the old node. It sits offline until the user
removes it deliberately through the existing Remove flow, whenever they are
ready. There is no second deletion path, and no irreversible button inside a
modal the user hit seconds after commissioning.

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

At the moment the user accepts the offer, the database holds **both** node rows
and **both** sets of device/device_service rows: commissioning fires
`node_added`, which syncs the new node and lets `Device.syncNode()` mint fresh
`Device.<uuid>` rows and `AutoName` name them. `node.node_cid` is a primary key
and `device_service.endpoint_cid` collides, so a naive substitution fails.

The operation, in one transaction:

1. **Delete the new side's `device` + `device_service` rows.** §0 guarantees they
   are untouched — auto-named and carrying no user data — so this is
   unconditionally safe. Without that precondition it would not be.
2. **Prefix-substitute OLD → NEW** across every `CID_REFERENCES` column, plus
   `device.node_cid`.
3. ★ **Delete the *new* `node` row, then `UPDATE` the old one** — its `node_cid`,
   `node_id`, `date_commissioned`, `status` and the three identity columns;
   clear `offline_acked_since`, because it is online now.

   **Not the other way round.** The node row carries `enabled` — the user's
   disable switch (`command/Device.js:280`) — and `importance`, which sets how
   loudly an outage is announced. Keeping the new row and deleting the old
   silently resets both to defaults. Updating in place makes the default
   *preserve*, which is the right default for a feature whose whole purpose is
   preservation; deleting makes the default *lose* and leaves correctness
   depending on remembering to copy two columns.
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

### 6.1 Identity capture is a WRITE gap, not a READ gap — ✅ SHIPPED

> **Phase 0 is done** @cb116aa, migration 2074 — but landed on `node`, not
> `device`, and as **three** columns: `serial_number`, `unique_id`,
> `hardware_id`. Identity belongs to the unit, and `device.serial_number`
> answers a different question (which child of a bridge a row is), so it was
> deliberately left alone. `Node._captureIdentity()` fills nulls only and is
> its own backfill. Live: Matter 11/11 hardware_id, 9 serial, 10 unique_id;
> YoLink 27/27. Details → `reference_matter_unit_identity`.
> The paragraphs below record the original measurement.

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

★ **Shipped as three columns; matching uses TWO of them.** `unique_id` was
measured on 2026-08-29 and does **not** survive a factory reset (decision #4), so
it is excluded. That was not merely dead weight — a volatile field inside the
disagreement rule below can *veto a good match*: a stale or shared `unique_id`
pointing at some other node makes the columns "disagree" and the offer is
withheld even though serial and hardware address both agree correctly.

Matching is therefore **serial_number** and **hardware_id**, each standing alone,
never combined into a composite — a key built from fields that read null
intermittently changes value between reads and silently stops matching.

⚠ **Coverage is thinner than the three columns suggest.** All 11 Matter nodes
report a hardware address but only 9 report a serial, so the two Leviton dimmers
(vendor 4251, nodes 39 and 40) now rest on `hardware_id` **alone**. It is the
radio's factory address and should be as permanent as hardware gets — but it has
not been measured across a reset the way `UniqueID` now has. If it turns out to
be regenerated too, those two devices become unmatchable and re-pair stops
working for them specifically.

Two edge cases must be defined rather than guessed at:

- **They disagree** — serial points at node A, hardware_id at node B. Stop and
  offer nothing; a wrong match transplants a whole configuration.
- **The matched node is online.** Do not offer the re-pair at all. The same unit
  cannot be on the fabric twice, so this means two units share an identity
  string.

This is worth doing on its own merits — it is also duplicate detection and a real
answer to "which physical unit is this?".

✅ **Checked, 2026-08-29.** A serial number survives a factory reset. `UniqueID`
does **not** — measured on real hardware — so it is out of the match (decision
#4). `hardware_id` carries the two serial-less devices and is the remaining
unmeasured assumption.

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

★ **Inverted 2026-08-29.** The post-pair match is the **primary** path, not the
fallback this section originally made it. Identity is only knowable after pairing
(§6.2), so every entry path converges there anyway — one check, one prompt.

1. Commissioning proceeds unchanged (code, QR, or a discovered entry).
2. Basic Information is read; if the identity matches an **offline** node and the
   new side is untouched (§0.1), offer: *"This looks like ‹name›. Continue where
   it left off?"*
3. **Yes** → `RemapService` runs; the user lands on the same device, with its
   name, its place in every group, and its watches live again.
4. **No / dismissed** → nothing happens (§0.3). The old node stays offline for
   the user to remove when ready, and the same offer remains available on the new
   device's page for as long as it is untouched.

A **Re-pair** button on the offline device's page — opening the commission modal
with `replaces_node_cid` as a **third target kind** for `_modalCommission.jsx`
(Discovery Phase 1b already built targeted mode) — becomes optional polish rather
than required work. Phase 2 shrinks accordingly.

---

## 8. Phases — all shipped

| Phase | Scope | Shipped |
|---|---|---|
| **0 — Identity capture** | `serial_number`, `unique_id`, `hardware_id` on `node`, both protocols | @cb116aa, mig 2074 |
| **1 — RemapService** | registry-driven prefix remap, ordering, flag re-derivation, fabric retirement, final sweep | @b0ed22c + @f81b6c5 |
| **2 — Flow** | `NODE_REMAP_OFFER` / `NODE_REMAP`, the post-pair prompt, the defunct notice, Replace, and what Remove discards | mig 2075 |

Nothing in this spec is outstanding. The one unmeasured assumption left is
whether `hardware_id` survives a factory reset — it carries the two serial-less
Levitons on its own (§6.1).

## 9. Decisions — settled 2026-08-29

1. **Re-pair a device that was already removed?** **No.** The config is gone (§4)
   and reconstructing it is a restore-from-backup problem in a re-pair costume.
2. **Remap history too** (`event_log`, `telemetry`, `telemetry_rollup`,
   `notification_log`)? **Yes, with no checkbox.** The only reason this was a real
   question was that replacement hardware would merge two units' histories under
   one identity. Same unit ⇒ that is continuity, not a merge.
3. **Different replacement hardware?** ★ **Reopened 2026-08-29 and answered as a
   SEPARATE operation — see §11.** It is not a looser re-pair; it is a deliberate
   user-initiated swap with a different gate and the opposite history rule.
4. **Does `UniqueID` survive a factory reset?** ★★ **MEASURED 2026-08-29: NO.**
   The device comes back reporting a different one, so `unique_id` is useless for
   the only question the match asks — the one moment it would be consulted is the
   one moment it has already changed. **It is excluded from matching** (§6.1) and
   must stay excluded. The column is still written, because "what does the vendor
   call this unit right now" is a different and still-useful question.
5. **The user-facing word.** ✅ **Settled by §11.** The two words stop competing
   for one feature because there are two features: **Re-pair** = the same unit
   came back; **Replace** = different hardware takes over the role. "Re-Commission"
   stays the internal/roadmap term and nothing user-facing had to be coined.

## 10. Do not

- **Do not hand-write the remap column list.** It went stale once already (§3).
  Walk `CID_REFERENCES`; name the identity-column exception explicitly.
- **Do not remap by `parseId` / `accepts`.** Prefix matching, for the two reasons
  in §3.1.
- **Do not run the remap outside a transaction.** A half-remapped device is a
  device whose watches point at two different nodes.
- **Do not auto-merge on a serial match** (§6.2).
- **Do not unpair the old node BEFORE the remap.** It fires `node_removed`,
  which sweeps away the config the whole feature exists to preserve (§0.3).
- **Do not "fix" this by making the sweep gentler.** The sweep is correct; the
  answer is that re-pair replaces Remove, not that Remove stops cleaning up.
- **Do not create any routine, watch or group as part of this.** The mechanism
  preserves what the user built; it never authors anything.

---

## 11. Replace — swapping in different hardware

Added 2026-08-29. The old unit died, or the user bought a better one. A
**different** physical device takes over an existing device's role.

This is not a re-pair with a looser gate. Re-pair collapses **one unit that has
two rows** down to one; Replace moves **a configuration between two units that
both really exist**. That difference is the whole spec:

| | Re-pair (§0) | Replace |
|---|---|---|
| Trigger | identity match, automatic | user picks: "replace X with Y" |
| Gate | identity | structural (§11.1) |
| Old `node` row | absorbed, then gone | **stays** — the hardware may still work |
| Old FABRIC entry | **unpaired** (§0.3) | left alone — the unit is still in use |
| History | moves (same unit ⇒ continuity) | **stays behind** (§11.2) |
| `importance` | rides along on the row | copied to the new node |

Everything else is shared: the `CID_REFERENCES` prefix walk, the untouched
precondition (§0.1) on the new side, the ordering, the dangling re-derivation and
the final sweep. One `RemapService`, one `same_unit` flag.

**The old device becomes a spare, for free.** `device.node_cid` moves, so the
name, the location, the groups and the watches land on the new hardware, and
`Device.syncNode()` mints the old unit a fresh auto-named bare row. A working
device that lost its job is exactly a spare part with no configuration attached
— nothing to clean up, and no decision to put to the user.

§4 still binds: Replace, like Re-pair, is taken **instead of** Remove, while the
old device's config is still there.

### 11.1 Gate on the REFERENCES, never on the device type

The user's framing is "a different node of the same type", and type equality is
the wrong test — it is a proxy for the real requirement and it is both too strict
and too loose.

**Every cid the old config actually references must exist on the new device.**
Walk `CID_REFERENCES` for the old node, collect the distinct cids in use
(typically a handful), substitute the new node id, and ask the live index whether
each result exists.

- dimmer → **colour bulb**: passes. The extra clusters are capability nobody
  references yet.
- dimmer → **on/off-only switch**: fails, correctly — `…8` (LevelControl) is
  referenced and absent — and the refusal can name the exact watch or routine.
- → **same model**: trivially passes.

So there is no device-type compatibility table, ever. That is a whole subsystem
this test deletes.

### 11.2 History stays with the unit that generated it

Decision #2 chose "remap history, no checkbox" *because* replacement hardware was
out of scope. Replace needs the opposite answer: leave `event_log`, `telemetry`,
`telemetry_rollup` and `notification_log` on the old node. Moving them would make
the chart claim the new unit did things it never did. A break in the line at the
swap is honest — a different sensor started reporting that day. Those columns are
`policy: 'keep'`, so they also survive the old node's eventual removal.

This is the same `same_unit` flag as the row-collapse question, which is the
point: both answers follow from "is this the same physical unit?"

### 11.3 Endpoint renumbering — refuse, do not solve

If the replacement numbers its endpoints differently (old on 1, new on 2), every
referenced cid misses and the swap refuses, naming what did not exist.

Do **not** build an endpoint matcher for v1. Matching endpoint-to-endpoint by
device type is ambiguous the moment a device has two endpoints of the same type,
and it is the "here's what didn't map, go re-point it" UX §0 deleted, returning
through the side door.

Live numbers say wait: config and user-logic references land on endpoint **1**
45 times and on endpoints 2–5 sixteen times — and those higher ones are the
bridge children and multi-endpoint devices, which are the cases least suited to
auto-mapping anyway. When a real swap hits the refusal, that is when we learn
what the mapping rule should be.

### 11.4 What moves off the old node row

`importance` moves — "how loudly do I care when this goes dark" is a property of
the **role**, not the unit. `enabled` does not: it is a per-unit switch, and the
old hardware may have been deliberately disabled.
