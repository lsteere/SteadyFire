# Roadmap — finishing what is open

Status: **DRAFT 2026-10-20, for review before any further code.** All
decisions D1–D7 answered 2026-10-20. Covers every
project that is started or designed but not finished, in the order they should
land, with what each one depends on. The detailed spec for each lives in its
own design doc; this one says how they fit together.

---

## 0. The shape of it

Five threads are tangled together. They meet at three questions, so those
questions are settled first:

| Question | Settled by | Threads that depend on it |
|---|---|---|
| What does a service's picture show? | Step 2 | Kits, Group Settings (image, placement) |
| How is "how long has it been open" expressed? | Step 3 | Ranges, watches, Group Settings (Ranges), the remote Pi |
| What is a kit? | Step 4 | Ranges phase 5, Door + Lock, garage commands |

Group Settings touches all three, so it comes after them.

```
1 Garage opener ──────────────┐
2 Under the picture ──────────┤
3 Time in state ──────────────┼─► 6 Ranges phase 5 (closed: D5, D8) ─► 7 Group Settings ─► 5 Release + remote Pi
4 Kit types (needs 1) ────────┘
```

**D7 REVERSED (2026-10-21, your decision): no release until the whole kit +
Ranges project is finished, Group Settings included.** Step 5 therefore comes
LAST. A v0.5.6-alpha was cut after step 4 and fully undone before any push.

Step 0 runs alongside: your look at what is already built.

---

## Step 0 — Look at Ranges phase 4 (you, in the UI)

Phase 4 (watches fire on bands, numbered levels, "Attribute" wording) is
committed but you haven't seen it yet. Steps 3 and 7 both rework parts of it,
so problems found now are cheaper than problems found after.

Small items to sweep up while you look:
- Event rows in the Attributes list still read "Cluster — Event".
- **D2 (yes):** hide a device's own rating (CO₂ LevelValue) from the watch
  picker while its measured value has a Range attached, but never hide one a
  watch already uses. Migration: `attribute_dict.rates_attribute_id`, set on
  the 10 concentration clusters' LevelValue. The same fact names it
  "CO₂ · Device rating" everywhere.
- **D3 (yes):** `suppress_watch = 1` on the Peak/Average MeasuredValue
  attributes (and their windows) of the concentration clusters.

---

## Step 1 — YoLink garage opener is a button, not a state

✅ **Done** — `068d600` (migration 3048).

Small and standalone, and a prerequisite for the Garage Door kit's opener
role (step 4). Everything YoLink-specific stays in YoLink files.

1. `server/data/yolink/types/GarageDoor.json`: stop mapping `state.state` to
   OnOff; replace the On/Off commands (both toggle) with one `Toggle`.
2. `YoLink.resolveCommand`: a type whose definition declares `Toggle` itself
   sends it unchanged, with nothing to confirm. Today Toggle is turned into
   On or Off from the fake state.
3. Catalog, type 61006: replace the image rule "hot when Open" with a cold
   default (a momentary button rests cold). The headline goes away and the
   state-verification setting has nothing left to verify.
4. Check: the "Open Garage Door" and "Close Garage Door" routines already
   send Toggle, so they keep working. Past On/Off history stays as history.

5. **D1 (yes): a Press button** for any service whose only command is
   Toggle and which has no state, chosen by capability like every other
   control. Step 8 adds Open/Close on the kit; Press stays on the opener's
   own page.

---

## Step 2 — Under the picture shows what the picture shows

✅ **Done** — 2026-10-20 (migration 3049).

Spec: `Ranges_Design.md` §5.6 (to be rewritten).

1. **The picture's subject** comes from the type's image rules: the worst
   level when the rules test the level (air quality), otherwise the
   headline. One function, in `shared/ImageStates.js`.
2. **Under the picture** becomes a switch: that subject, on or off. The
   catalog's `headline_caption` decides the starting value. Choosing any
   other attribute goes away; those attributes are still chips.
3. **Level pictures get a neutral fallback.** The plain artwork shows until a
   Range is in force. "Good" means level 0 graded by a Range, not "nothing
   attached". Today the air-quality picture says Good when nothing has graded
   the air.
4. The worst level is never placed under a picture whose subject is the
   headline (a door). It stays available as a chip.
5. Data: nothing was ever stored as "picture"; the existing chip and hidden
   choices stay valid. No migration beyond the image-rule change in item 3.

This step does not depend on kits. A kit is a type after step 4, so it gets
the same rule for free.

---

## Step 3 — Time in state: from time Ranges to an ordinary attribute

✅ **Done** — 2026-10-20 (migration 3050).

New design doc to write: `Time_In_State_Design.md`. It replaces
`Ranges_Design.md` §6.3.

**Why:** a time Range doesn't fit the engine. A door is in no band most of
the time, the first band is only there to start counting, half the Range
editor doesn't apply, it needs one Range per state per attribute, and every
different time limit needs a separate named Range.

**Direction (D4, decided: option A):** every service whose headline is timeable
(`attribute_dict.is_timeable`, migration 3047, committed today)
**automatically** gets one duration attribute per state: "Open for",
"Closed for", "Locked for". Each is a plain number of seconds, empty while
the service is in another state. Ranges on it are ordinary measured Ranges,
with durations as the unit.

What this gives, and why it fits the other threads:
- **One kind of Range.** `RANGE_KIND.TIME`, `timed_value`, the per-state
  slots, `_inForce` and `time_ranges` all go away. The next-edge countdown
  moves to the duration attribute, the one value that changes without being
  reported.
- **Groups work unchanged.** Every member of All Door Sensors has "Open
  for", so a group Range is an ordinary shared-attribute Range. This is why
  the duration must be automatic and catalog-driven, not a user-created
  calculated attribute: Group Settings never passes calculated attributes on.
- **Watches** are band Whens on "Open for", the same as on any measured
  value. Reminders are unchanged. The remote Pi's "Left Open" watch is
  pointed once, at "All Door Sensors · Open for · Left open". Node 4's hour
  becomes its own Range, which wins over the group's.
- **The chip** reads "Open for · 23m", shaded by its band. The door picture
  still shows Open or Closed (step 2).
- **After a restart** the duration is timed from the last logged change, as
  today; `is_timeable` already requires `log_changes`.
- **Migration:** time Ranges become measured Ranges on the matching duration
  attribute. None exist on the dev box, and the remote Pi has never run
  phase 3, so this is schema cleanup only.

Alternative B: hold comes back to the watch, and Ranges stay values only.
Simpler, but it loses group inheritance, the shading and the counter chip.

---

## Step 4 — Kit types

✅ **Done** — `031ea7b` (migrations 3051, 3052). Also built in
this step at the user's direction: the ONE held toggle (step 8 folded in), the
house hold delay (`config.toggle_hold_ms`), Kit Settings holding the members
role by role (no Members card on a kit), the kit Developer card, and the
Attributes sheet's 3-way placement on the picture's subject row. Still open:
kit calculated attributes in the watch picker / Behaviors page. **Decided
2026-10-21: the KIT ITSELF is the watch source, just like any other device.**
The kit's pictures and image rules were configured in the catalog and captured
as migration 3053.

New design doc to write: `Kit_Types_Design.md`. It replaces the open parts of
the device-systems notes and the kit sections of `Ranges_Design.md` §5.5.

**The rule (your decision):** every kit has a type that we define. You pick
the type, then fill its roles with services. Its picture, headline, chips
and controls come from the type, exactly as they do for any device. There
are no untyped kits.

4a. **Schema.** A kit type is a row in `endpoint_type_dict` under the
    pseudo-protocol `Kit`, the way "Local" holds the Annunciator. Artwork,
    image rules, `headline_caption`, rank, the catalog editor and the
    custom-control registry all work unchanged. New tables:
    - `kit_type_role`: role, eligible clusters, minimum, maximum, sort
    - `kit.endpoint_type_id`
    - `kit_member.role`

    "Looks like" is retired; migration drops `look_like_*`.

4b. **The three types.**

    | Type | Roles | Picture |
    |---|---|---|
    | Air Quality Sensor | measurement: temperature, humidity, pressure and the 10 concentration clusters, 2 or more, **each at most once** | Yours to configure |
    | Garage Door | door: contact (69) ×1; opener: a Toggle-able service ×1 | Door artwork, rules on the door role |
    | Door + Lock | door: contact (69) ×1; lock: DoorLock (257) ×1 | **You configure it** in the Device Catalog, using your own three pictures |

4c. **Headline.** The type's primary cluster, resolved to the member filling
    that role. For a pool role (Air Quality Sensor), it is the first member present in
    the role's sort order (temperature, then humidity, and so on).

    Image rules name cluster numbers. Every type's roles use different
    clusters (Air Quality Sensor allows each measurement once), so the cluster always
    identifies the member and no role column is needed. That is also why
    Air Quality Sensor takes each measurement once: dew point is computed from "the"
    temperature and "the" humidity, and with two temperatures there would be
    no saying which.

    **You configure every kit type's pictures and image rules** (2026-10-20).
    The migration creates each type with its roles only, and no artwork or
    rules are seeded.

4d. **Kit editor.** Pick a type, see its slots, fill each from the service
    picker filtered to the role. A kit missing a required member (removed,
    re-paired away) shows "incomplete" in `Broken.js` / Current Issues.
    One kit per service stays.

4e. **Calculated attributes created by the type.** Air Quality Sensor creates dew point
    and dew point gap once a temperature and a humidity are both present,
    and removes them when either leaves. This also closes two Ranges gaps:
    kit-hosted calculated attributes are not offered in the watch picker,
    and a Behaviors page does not list watches on calculated attributes.

4f. **Existing kits.** Dev: Air Quality → Air Quality Sensor (its two dew readings
    carry over), Garage Door → Garage Door. The remote Pi's kits are read
    (read-only) before the migration is written, so every kit there has a
    target.

4g. **Catalog editor (Developer Mode):** kit types and their roles can be
    edited like other types; changes are captured into migrations as usual.
    This is what lets you configure Door + Lock, and it needs two changes
    the editor cannot do today:
    - **Image rules on any role's cluster.** Today a rule may only test the
      type's primary cluster, and Door + Lock's "locked" tests the lock, not
      the door.
    - **Values from the shared vocabulary** (Open, Closed, Locked…). A kit
      type belongs to no protocol, so its values cannot come from one
      protocol's catalog rows.

---

## Step 5 — Release, then the remote Pi — LAST (D7 reversed)

The next release ships steps 1–4, 6 and 7 together with every commit since
`v0.5.5-alpha`. **D7 (reversed 2026-10-21):** release after the whole project,
Group Settings included. The original reasoning still holds for the order: If it goes
out before step 3, the remote's "Left Open" watch arrives with no band
chosen and has to be pointed twice. If it goes out before step 4, the
remote's kits are converted twice.

On the remote Pi, after the update:
1. Point the "Left Open" watch at its band once. Confirm whether node 4's
   hour is intended.
2. Build a Door + Lock kit from the real lock and test the three pictures.
3. Bootable backup step 6: the boot drill (`Backup_Design.md`), including
   the Thread device check.

---

## Step 6 — Ranges phase 5 — ✅ CLOSED, nothing to build

Spec: `Ranges_Design.md`.
- **D8: swing DROPPED** (2026-10-21, your decision). It answers "how much did
  it move", and nothing in this house is harmed by movement inside an
  acceptable band — every real risk already has its measure (humidity Range
  with dwell, dew point gap, "Open for", temperature Ranges). It has no
  published thresholds, so every swing Range would be an invented number (D5's
  weakness), and the charts already show the highest and lowest. It was also
  the most new machinery left (rolling buffer, timer recheck, periods table, a
  kit exception to Q3). The design stays in `Ranges_Design.md` §5 if a floor,
  cellar or greenhouse ever needs it.
- **D5: condensation margin DROPPED** (2026-10-20, your decision). A probe on
  a long pipe reads one point of a surface whose temperature varies along its
  length, so the margin would be confidently wrong. The dew point gap on the
  air stays the measure.
- 2d (unit conversion, starter Ranges, level-only sensors) stays deferred.

---

## Step 7 — Group Settings — ⏸ PARKED (backburner, 2026-10-21)

Parked by your decision after phase 1 was reviewed against the code (no code
written). The phase-1 review's open decisions are in the
`project_group_settings` memory.

Spec: `Group_Settings_Design.md`. Phases unchanged, but with two ordering
constraints:
1. State verification: the rule end to end. Independent; it could move
   earlier if you want it sooner.
2. User Override duration and service image.
3. Attribute placement: needs step 2's settled placement rules.
4. Ranges onto the shared semantics: needs step 3, because time Ranges' slots
   are gone by then. It also takes two Ranges gaps:
   - "＋ New range…" works for a single service only.
   - Detaching a group band When copies the group's Range to each member, so
     a member whose own Range wins never fires.
5. Two groups that disagree.

**D6 (decided 2026-10-20):** two groups that disagree → the member must
choose, flagged in Current Issues. The brightness curve and the service
image both inherit, so the rule has no exceptions.

---

## Step 8 — Garage composed commands — FOLDED INTO STEP 4 (2026-10-20)

Replaced by ONE toggle (your decision): the same held button a light's on/off
uses also opens/closes a garage door and locks/unlocks a lock, on cards, device
pages and kit pages. `utils/attributes.js serviceToggle` is the rule;
`parts/buttonToggle.jsx` draws it. A garage kit's toggle is `kit.operate`
(migration 3052): the opener pressed, refused while the door's state is
unknown, proven by the door sensor reaching the other state (60 s). Every
toggle and every Home tile fires on a HOLD of `config.toggle_hold_ms` (System
Settings › Advanced, default 600 ms, 0 = tap). No separate Open/Close commands.

Fan-in (several sensors feeding one thermostat input) stays out until a need
shows.

---

## Step 9 — Save rules — ✅ DONE 2026-10-22 (`297d654`..`cae0c61`)

Spec: `design/Save_Rules_Design.md` (§4 the work page by page, §5 the order).
One rule for the whole app: a header Save means nothing is kept until it is
pressed; no header Save means everything is kept as you go. Record editors
close on Save, settings editors stay; groups and kits become save-as-you-go
(New Kit requires its members before Create; `KIT_CREATE` gains `members`).
Independent of steps 5 and 7 — it touches the Group/Kit page that Group
Settings would also touch, so it lands first.

---

## Step 10 — "Left open" is a time on the When — ✅ DONE 2026-10-22 (migration 3060)

Spec: `design/Time_In_State_Design.md` §5 (revised). A "left open" watch had
too many steps: pick "Open for", find it wears no Range, build one in the
Range editor, come back and pick its band. Now the When is "Back door · is
Open · for at least [10 min]", stored as `watch_source.held_seconds`, and timed
by one duration clock shared with Range, so a restart neither forgets the door
nor misses the time. Band Whens on durations are retired. Numbers are still
watched only by their Range's bands.

**2026-10-23 (migration 3065):** durations stopped being readings altogether —
no "Open for" attribute and no duration Range (a second "too long" nothing
acted on). One plain counter chip per timed service, "Open · 23m", hidden by
default. `Time_In_State_Design.md` §9.

---

## Step 11 — Remove JSON params — ✅ DONE 2026-10-25 (3072–3075)

Spec: `design/Json_Params_Removal_Design.md`. A routine step's settings
(`routine_action.params`) and a link's answer to a routine's "?"
(`action.params`) are JSON text, where a reference hides from the cid
registry, a value loses its type, and the "?" machinery has to scan text. The
leak was closed three times, one value at a time (2091, 3069, 3071). This
removes the blob: fixed fields become columns, lists and arguments become
child rows, and every answer goes in one column.

Four phases, each one migration: (1) the answer, which closes the last known
reference, a mode answer; (2) notify; (3) arguments and the "?" machinery;
(4) drop `params`. Decisions D1–D7 answered 2026-10-25 (spec §7, all as
recommended). Phase 1 built: `action.answer` / `routine_action.answer` +
`answer_type`, migration 3072 — the mode answer is now a registered reference.
Phase 2 built: a Tell Someone step's sentence is a column and its channels
and audience are rows (3073). Phase 3 built: arguments are rows, the "?" reads
them, and params is empty for every step (3074). Phase 4 dropped both `params`
columns (3075). Not yet verified in the UI; not released.

---

## Step 12 — Replace matterjs-server with @matter/main — NEXT (decided 2026-11-03)

**Spec: `Matter_Direct_Design.md`, kept locally and not in the repo.** `MatterAdapter.js`
calls the library directly, in process, and matterjs-server goes away with its data model,
peg, service and port 5580. Renames are done (`1607253`). **Next: the proof in that doc's
§5**, which needs a go before each live step. Bluetooth discovery of new devices waits on this
(`Discovery_Design.md` §8). Not started; no release implied.

---

## Not in this plan

Parked or undecided; each has its own note:
- Error surface rework: proposal, undecided.
- Prove-then-unlock for commands (declared vs reported): deferred by you.
- Group-source exclusions and Device Data Path: backburner.
- Ranges 2d.
- Commission via device broadcast, routine/watch conflict detection, and
  Zigbee/Z-Wave.

---

## Decisions needed

| # | Question | Needed before | Recommendation |
|---|---|---|---|
| D1 | Opener card with no button until step 8, or a Press button now? | Step 1 | **Yes: Press button now** |
| D2 | Hide a device's own rating from watches while its value has a Range attached? | Step 0 | **Yes** |
| D3 | Suppress watches on Peak/Average concentration values? | Step 0 | **Yes** |
| D4 | Time in state: automatic duration attributes (A) or hold on the watch (B)? | Step 3 | **A** |
| D5 | Condensation margin | Step 6 | **Dropped** |
| D6 | Group Settings' three open questions | Step 7 | **The member chooses; the curve and the image inherit** |
| D7 | Release after step 4? | Step 5 | ~~Yes~~ **Reversed: after step 7** |
| D8 | Swing | Step 6 | **Dropped** |
| D9 | Left open: a time typed on the When, or a duration Range's band? | Step 10 | **Time on the When** (revises D4's watch half only) |
