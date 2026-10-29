# Time in State — Design

Status: **BUILT 2026-10-20** (migration 3050). **§5 Watches REVISED and
BUILT 2026-10-22 (Roadmap D9, migration 3060):** the time is typed into the
When, and band Whens on durations are retired. As-built notes in §5.8.
**§9 BUILT 2026-10-23 (migration 3065): durations are no longer readings** —
no "Open for" attribute, no duration Range. **§9.1 (same day, migration
3066): the counter chip is gone too** — the timestamp under the image already
says when the state began. ⚠ §2–§4 and §6–§7 below describe the 3050 design and are kept as its
record; §5 and §9 are what stands. Roadmap step 3 (`design/Roadmap.md`,
decision D4 = option A). Replaces `Ranges_Design.md` §6.3 (time Ranges,
migrations 3044/3045).

> **How long a state has lasted is not a reading.** A watch says how long is
> too long ("is Open · for at least 10 minutes", §5); a person sees it on a
> counter chip ("Open · 23m", §9). Both read one clock, `App.StateClock`.

---

## 1. Why

A time Range is a second kind of Range, and it does not fit the engine. The
problems, all measured in today's code (`Range.js`: `_inForce`,
`_sameSlot`, `_establishTime`, `_settleTime`, `time_ranges`):

- **A door is in no band most of the time.** The Range only applies while
  the door is in the state it times. When the door closes, the band becomes
  "none", and that is not logged.
- **The first band is filler.** "Open: under 10 min" exists only to start
  the count. The watch picker skips it, yet it carries a level and a shade.
- **Two Ranges per attribute.** One per state, kept apart by `timed_value`,
  with a "which one applies now" rule and a per-state line on every surface.
- **Half the Range editor does not apply.** There is a kind switch, no unit,
  no settle and no Must stay.
- **Every different time limit is a separate named Range.**

Each of these goes away once the duration is its own reading.

---

## 2. The model

### 2.1 Which services, which states

A service whose headline is timeable (`DeviceService.timedStates`: the
catalog's `is_timeable`, mapped, logged, headline only — migration 3047) has a
duration for **every state its type defines** for that headline. A contact
sensor has Open for and Closed for; a lock has Locked for, Unlocked for, and
the rest of its states.

**Q1:** every state, or only the "active" one (the hot side)? Recommended:
**every state**. It is uniform and costs nothing (§2.3), and "Valve closed
for 3 days" is a real question. The rows are hidden until a Range is
attached (§4).

### 2.2 Its identity

A duration needs a cid: Ranges attach to it, watches name it, and the group
form must exist.

- **Not a seventh dotted segment.** `<attribute_cid>.<raw_value>` already
  means "this attribute's raw value", in event cids that `ValueResolver.resolve`
  parses.
- **Proposed:** a `~<State>` suffix, defined once in `shared/cid.js` with a
  builder and a splitter, the way the group form's `:<attribute_id>` is:

  ```
  Matter.<fab>.12.1.69.0~Open          one door's "Open for"
  Group.<uuid>:0~Open                  All Door Sensors' "Open for"
  ```

- `baseCid` strips it, so every "does this cid still exist" check
  (dangling, `CidReferences`, re-pair's prefix rewrite) sees the attribute
  underneath, unchanged.

### 2.3 Its value

**Seconds since the service entered that state, or empty while it is in
another one.** Nothing new is stored. The value is derived from two things
both sides already have: the headline's current value, and when it last
changed. After a restart, "when it entered" comes from the last logged change
into the state, as today (`_stateSince`). `is_timeable` already requires
`log_changes`.

### 2.4 How it is graded: an ordinary Range

- **One kind of Range again.** `range_.kind` and `timed_value` go away.
- A Range for a duration has `measures = 'duration'` and unit seconds.
  **Q3:** one "Left open" Range then fits any duration, for example "Unlocked
  for" as well. Recommended: **yes**. The alternative is a separate Range per
  state per cluster.
- **No settle and no Must stay** on a duration Range: the value only rises,
  then empties. Saving refuses them. The editor shows edges as durations
  because the unit is a duration, the same way it converts °C and °F. That
  replaces the kind switch.
- **What is logged:** entering or leaving the state is not a band move,
  because the state change is the record, exactly as today. Crossing an edge
  is a move, and its row quotes the elapsed time ("Open for → Left open
  (10m)").

### 2.5 The engine

The value changes without being reported, so a duration reading arms **one
countdown to its next edge**. This is today's `_settleTime` countdown,
re-keyed from "(attribute, time Range in force)" to "duration cid".

- A headline change resets the countdown for the state it left (empty, no
  band) and starts the one for the state it entered (0, first band).
- Everything that only existed to choose between several time Ranges on one
  attribute is deleted: `_inForce`, `_sameSlot`, `time_ranges`, and the
  per-state slot in `attach`.

---

## 3. Groups

All Door Sensors' "Open for" is `Group.<uuid>:0~Open`, a reading every
member shares, so a group Range is an ordinary shared-attribute Range. Members
added later inherit it, and a member's own Range for its own "Open for" wins.
Group Settings phase 4 then applies one rule to it unchanged, which is why
this step comes first.

---

## 4. Where it shows

★ Built detail: a duration's chip shows only while its state lasts ("Open for
23m"); out of it there is nothing to say, so "Open for —" is not drawn.

- **The headline attribute carries its durations**: `durations: [{ state,
  value_cid, band }]` replaces `states` and `band.time_ranges` in the
  projection.
- **Attributes sheet:** under the headline, one row per state ("Open for ·
  23m"), each with an ordinary "Range: X ›" line. The per-state RangeLines
  machinery collapses to the single-reading case.
- **Placement (Q4):** hidden by default, and a chip once a Range is attached
  (`_default`: wears a Range → chip), shaded by its band, with the minute
  tick. Recommended. The picture keeps showing Open or Closed (step 2).
- **Charts:** none. It is a clock, not a measurement.

---

## 5. Watches — REVISED 2026-10-22 (Roadmap D9): the time is typed into the When

> **A number is watched through its Range. How long a state lasts is typed
> into the watch.** A threshold on a number says what a condition IS ("damp"),
> which the chip, the chart and the picture share, so it belongs to a Range.
> How long to wait before acting is part of the RESPONSE (10 minutes for a
> notice and an hour for the siren, on the same door), so it belongs to the
> watch.

As built on 2026-10-20, a "left open" watch was a band When on "Open for": the
person picked the duration attribute, found it wore no Range, went to the Range
editor through "＋ New range…", built one, came back and picked its band. Every
different time limit meant another band in a named Range. This section
replaces that path. The "Open for" attributes, their chips and the Ranges that
shade them (§2–§4) are unchanged.

### 5.1 What the user sees

The When is an ordinary state When with one optional row added:

```
Back door          · is Open · for at least 10 minutes
All Door Sensors   · is Open · for at least 5 minutes
```

- **"For at least"** opens `DurationPicker` (hours, minutes and seconds wheels,
  with `maxHours` set to 168, the same limit as the Range editor). Left empty,
  the When fires the moment the state is entered, exactly as today.
- It is offered only where the state can be timed: the attribute is a
  service's timeable headline (`DeviceService.timedStates`, which is the
  catalog's `is_timeable`, mapped, logged, headline only). Anywhere else the
  row is not drawn. Widening it later is a catalog row, not code.
- It is offered for **every** state the headline defines (Q1): "is Closed for
  at least 3 days" on a valve is a real question.
- **Reminders** ("remind every 5 minutes, at most 3 times") work exactly as
  they do on a band When today, and they need a time to be set: with no time
  the When fires once on entry and has no stay to remind about.
- A kit is offered as today. Its sources store the member's cid
  (Ranges_Design §5.5, option A), so a garage kit's contact member times like
  any door.

### 5.2 Why this rather than bands or a hidden Range

- **Bands on "Open for" (as built 2026-10-20).** Too many steps, and one named
  Range per set of time limits. If they were kept next to the typed time, there
  would be two ways to say one thing, with two wordings and two firing paths.
  **Removed** (§5.5).
- **A Range created automatically from the typed time.** Rejected, because of
  two rules of the Range engine:
  - A reading wears **one** Range (`Range._wornFrom`, `_sameSlot`). A second
    watch on the same door with a different time would have to edit the first
    watch's Range, or a Range the person named themselves.
  - A **member's own Range wins over its group's**. A Range created
    automatically on one door would quietly take that door out of the group's
    Range, and the group's watch would stop firing for it, with nothing on
    screen to say so (`Watch.js`, "a member whose own Range wins … is not
    covered").
  - It would also switch on the "Open for" chip (Q4: a chip once a Range is
    attached), fill the Range library with Ranges nobody named, and leave
    orphan bands when a watch is deleted.
- **This is not D4's Alternative B coming back.** B dropped the duration
  attribute, and with it the chip, the shading and the group Ranges. All of
  those stay. Only the watch's threshold moves back to the watch.
- **It fixes the fault of the hold it replaces.** The pre-3046 hold
  (`fire_mode = 'hold'`) kept its countdown in memory, so a restart forgot a
  door that had been open for an hour (Ranges_Design §0). This one is timed
  from the last logged change (§5.4).
- It is **states only**. A held NUMBER ("humidity above 60% for 48 hours") stays
  a Range band with a wait, which copes with a value jittering across the line.
  The old hold could not.

### 5.3 Storage

- New column **`watch_source.held_seconds`** (integer, null when there is no
  time). The source is an ordinary state source: `target_type 'cluster'`,
  `target_cid` the attribute cid (or the group form `Group.<uuid>:<attr>`),
  `internal_value` the state, `comparison_operator 'eq'`, `fire_mode 'change'`.
- **Whether the source waits is derived from `held_seconds`**, not stored as a
  new `fire_mode` value. One column answers "how long", and the dispatcher reads
  `held_seconds > 0` as "start a countdown on entry instead of firing". That is
  the rule already used for event sources (`Watch.js`: the mode is derived
  rather than "a value that only means not the others").
- `threshold_value` is **not** reused: it is the upper bound of a numeric
  comparison, and one column must not answer two questions.
- The save refuses `held_seconds` on an attribute that is not timeable, and on
  any operator other than `eq`.

### 5.4 The engine

**One duration clock, shared.** The code that knows when a state began and
arms a countdown to a point in time (`Range._stateSince`, and the duration
countdown in `_onDuration` / `_establishDuration`) moves out of `Range.js` into
one module that both Range and Watch call. A held source must not depend on
whether its attribute wears a Range: today `Range._durationsOf` only times
durations that are worn.

For each held source, and for each member reading of a group source:

- **Entering the state** arms a countdown, keyed by `source_cid` + member
  attribute cid, due at `since + held_seconds`.
- **Leaving the state, or going offline**, cancels the countdown and prunes the
  source's reminders. An offline device has no state, the same rule as "offline
  is no band".
- **When the countdown is due**, the state is read live. If it still holds:
  modifiers, then the audit row (parent = the state change that began the
  stay), then the Run. Context: `{value}` is the state and `{duration}` is the
  elapsed time, in words. Modifiers are asked at fire time only: "Away" being
  switched on after the door opened still counts.
- **It fires once per stay.** Reminders then re-arm through
  `Timer.startReminder` as they do today, with `stillDue` = "still in the
  state". `watch.reminder.cancel` is unchanged.
- **Under ALL**, a held source counts as satisfied while its state holds and
  `held_seconds` has elapsed (`_isSatisfiedNow`). It can fire the watch when
  its own countdown completes, or when a sibling rises while it is satisfied.
- **Groups:** every member is armed, and a member that joins later is armed
  from its own `since` when membership changes. A different time for one door
  is a When of its own on that door, not a group exception.

**Restart and back online.** For each held source and member in the state,
`since` comes from the clock (the last logged change). If the time is still to
come, the countdown is armed. If it **has passed**, the When **fires once,
late**, unless it already fired for this stay: there is a watch row for this
`source_cid` and member after `since`. For that lookup the watch audit row
gains `source_cid` in its metadata. Reminders then resume without firing, as
§7.2 of the Ranges spec already does. A late notice beats none when the server
was down while the door sat open, and band moves already behave this way.

### 5.5 Removed

- **Band Whens on a duration reading.** The watch picker stops listing "Open
  for" / "Closed for" as attributes. The value sheet's Range header and
  "bands from the second on" for durations go, as do "＋ New range…" for a
  duration and the duration branch of `Watch._findBandWatches`. A save that
  sends a band source on a duration cid is refused as out of date.
- **Kept:** band Whens on every NUMBER, and "＋ New range…" for a number.
- **Kept:** duration Ranges, for the chip's shade and the event row when an
  edge is crossed ("Open for → Left open (10m)"). A duration Range's "Used by"
  and its delete confirm stop listing watches, because no watch can name its
  bands.

### 5.6 Migration

- Adds `watch_source.held_seconds`.
- Converts every band source on a duration cid **exactly**: `target_cid` is the
  reading with its `~<State>` removed, `internal_value` is the State, and
  `held_seconds` is the band's lower edge in seconds. `eq` and `gte` both
  become the same held source: either fired once, when the stay first reached
  that band. Reminders carry over unchanged, and `range_cid` is cleared.
- Measured 2026-10-22 on this box: one source, "All Door Sensors → Open for ·
  Left Open" (band 2 of "Door Left Open").
- **The remote Pi:** migration 3046, which is immutable, drops
  `hold_duration_seconds` before this migration runs, so its three hold
  sources arrive as band Whens with no band. This migration leaves them alone.
  Each needs a time typed by hand (5, 5 and 60 minutes), which the user has
  accepted.

### 5.8 As built (2026-10-22, migration 3060)

- **The clock is `App.StateClock`** (`server/classes/domain/StateClock.js`):
  `onValue` (Event, before Range), `since` (sync), `establish` (from the log),
  `forgetNode`. Range's `_stateSince` moved there; Range reads `since` from it.
  `SyncService._refreshTimedNode` is the one place offline/online tells the
  clock, the Range and the held Whens, in that order.
- **Event calls `Watch.onTimedValue` beside `Range.onValue`**, above the echo
  and mute gates; held state lives in `Watch.HELD` (`<source_cid>|<member>` →
  `{ watch_cid, since }`), countdowns are `Timer.startCountdown` keys
  `held:<…>`. `rearmHeld` on create, update, toggle and delete;
  `groupChanged` from `Group.addMember/removeMember`; `refreshHeld` at boot
  (after `Range.start`) and per node.
- **Two checks, deliberately different.** The picker offers "For at least"
  only on rows the server marks `timeable` (`DeviceService.timedStates` — the
  headline rule, the same one the "Open for" attributes come from). The save
  check is the catalog fact alone (`StateClock.times`, attribute-level):
  `timedStates` needs the endpoint in the index, so it would refuse to re-save
  a held When while its device is offline.
- **Edit, then restart.** A save never fires a time already passed; a restart
  fires it once unless a watch row for that `source_cid` exists since the stay
  began. A watch saved over an already-long stay therefore fires once at the
  next restart: the door is still left open, so this was left as it is.
- The watch picker no longer receives duration rows, so the routine If's
  filter for them (`sheetConditions.jsx`) and `watchAttrLabel`'s duration
  branch are gone.
- `MAX_WAIT_HOURS` (168, was `MAX_HELD_HOURS` — §9) lives in `shared/Ranges.js`, read by the editor and
  the save.
- Verified with a scratch simulation driving the real `Watch` + `StateClock`:
  fires at the time; reminders keep the cap; a short stay never fires; a
  restart fires once late and not again; offline ends reminders; a save over a
  passed time fires nothing; ALL sees a held sibling as satisfied.

### 5.7 Not in scope

- A routine If on how long ("open for more than 10 minutes"). The shared clock
  makes it straightforward later.
- Group exclusions ("the group, minus these") stay parked.
- Times on states that are not timeable. The catalog decides that.

---

## 6. Migration (3050)

- Each time Range becomes a duration Range: `measures 'duration'`, unit `s`,
  same bands.
- Each attachment's `value_cid` becomes `<value_cid>~<timed_value>`.
- Each band watch source on a time Range gets that same duration cid as its
  `target_cid`.
- `range_.kind` and `timed_value` are dropped. That needs a table rebuild,
  so there are `.sqlite` and `.postgres` variants, as for 3045.
- **Measured 2026-10-20:** the dev box has one time Range, "Door Left Open"
  (timing Open), attached to All Door Sensors (`Group.<uuid>:0`), and one
  watch on it ("All Door Sensors → Open · Left Open", band 2). They become
  `Group.<uuid>:0~Open` with nothing re-pointed by hand. This is the same
  shape the remote Pi's watch will take. The remote Pi has never run 3044.

---

## 7. Phases

1. **Shared:** the cid suffix (builder, splitter, `baseCid`), `measures
   'duration'`, and the save refusals.
2. **Server:** `Range.js` re-keyed onto duration cids, time-kind code
   deleted, `durations` in the projection, the value reader, and migration
   3050.
3. **Client:**
   - the Attributes sheet rows
   - placements
   - RangeLines and the Range picker
   - the Range editor's unit-driven duration inputs (the kind switch is
     removed)
   - the watch picker
4. **Spec:** `Ranges_Design.md` §6.3 replaced by a pointer here, §5.6 and §7
   updated, and the roadmap marked.

**§5 revision (D9), ✅ built 2026-10-22 (migration 3060):**

5. **Server:** move the duration clock out of `Range.js` into a shared module;
   the migration (column + exact conversion, §5.6); held sources in `Watch.js`
   (entry, due, leave/offline, ALL, groups, membership change, restart and back
   online with the late fire); `source_cid` in the watch row's metadata; the
   save refusals (§5.3, §5.5).
6. **Client:** the "For at least" row on a state When (`DurationPicker`,
   `maxHours` 168) and its wording in the When summary (en + es); reminders
   gated on a time; durations and their bands out of the watch picker; "＋ New
   range…" for numbers only.
7. **Spec:** Ranges_Design §1.9 and §7 point here; the roadmap is marked.

---

## 8. Questions

All four decided 2026-10-20, as recommended:

| # | Question | Decision |
|---|---|---|
| Q1 | A duration for every state, or only the active one? | **Every state** |
| Q2 | Its name | **"<State> for"**: "Open for", "Locked for"; Spanish "<State> desde hace" |
| Q3 | Can one duration Range fit any state's duration? | **Yes** (`measures 'duration'`) |
| Q4 | Shown by default? | **Hidden; a chip once a Range is attached** |
| Q5 | How is "left open" watched? (2026-10-22, D9) | **A time typed on the state When; no band Whens on durations; no Range created automatically** |
| Q6 | A time that passed while the server was down? | **Fires once, late, unless it already fired for this stay** |
| Q7 | When are modifiers asked? | **At fire time only** |
| Q8 | Which states can be timed? | **Every state of a timeable headline (as Q1)** |

★ **Durations in words wherever a person reads or hears a message**
(2026-10-20): `{duration}` and every notice say "23 minutes", never "23m",
because "3m" read aloud is wrong (`formatDurationWords` in `shared/Shared.js`).
Compact "23m" stays on chips and in lists, where space is short and nothing is
spoken.

---

## 9. The counter — durations stop being readings (2026-10-23, migration 3065)

**Why.** After §5 no watch read a Range on an "Open for" duration, so such a
Range was a second "too long" that nothing acted on, free to disagree with the
watch's own (Left open at 10 minutes on the chip, a notice at 30 on the
watch). Without a Range an "Open for" row did nothing at all: its counter only
ran inside a Range. The user chose a plain counter over dropping it (option 2).

**What stands.**
- **One counter per timed service**, not one per state: the state it is in and
  for how long — "Open · 23m", "Closed · 3d". Placement item
  `time_in_state` (`shared/Placements.js`), a chip or hidden, **hidden by
  default**; on the service and kit pages like every chip (cards carry only
  the image chip). Named "Time in state" in the Attributes sheet.
- **Projection:** a timed headline (`DeviceService.timedStates`) carries
  `is_timed: true` and `state_since` (ISO). `cluster.stateChange` carries the
  new `state_since`, so the chip restarts live.
- **One clock.** `StateClock.onValue` now runs in
  `DeviceService.processAttributeChange` — where the index takes the value,
  before it is broadcast — instead of in Event. `StateClock.start()` times
  every timed headline at boot (before Range and the held Whens);
  `refreshNode` forgets and re-times a device going offline or coming back,
  ahead of the device-list refetch.
- ★ **Unknown is unknown.** A state with no change left in the log (a leak
  sensor dry for months) is timed FROM NOW for a watch — it can only fire late
  — but `sinceNow`, what the chip reads, answers null until a change is seen:
  "No Leak · <1m" after every restart would be false.

**What went.** The `~<State>` cid and its helpers (`shared/cid.js`),
`measures 'duration'` and `DURATION` (`shared/Ranges.js`), Range's duration
engine (per-edge countdown, late crossings, `elapsed_seconds` quotes,
`band.since`), the headline's `durations` and the group reading's, the Range
editor's duration mode, and their strings. `MAX_DWELL_HOURS` and
`MAX_HELD_HOURS` became one `MAX_WAIT_HOURS`.

**Migration 3065.** Duration Ranges with their bands and attachments, and any
placement chosen for a duration, are deleted; log rows and watch sources that
named a `~<State>` cid are pointed at the attribute it timed. Measured on this
box: no duration Range left, 1 placement, 9 log rows.

### 9.1 The counter goes too (2026-10-23, migration 3066)

**Why.** Seen on the page, "Open · 23m" sat beside the timestamp under the
image, which is the headline's last change — the same moment the counter
started (a repeated report of the same value moves neither). The timestamp
also says something where the counter could not: after a restart, a state
with no logged change still shows its "Added …" date. The user chose to drop
the chip.

**What went.** The `time_in_state` placement item (`shared/Placements.js`,
`Placement.belongsTo`, the resolver, the chip and the Attributes sheet row),
the headline's `is_timed` / `state_since`, `state_since` on
`cluster.stateChange`, `StateClock.sinceNow` and the `known` flag only it
read, `timeInStateText`, `useMinuteTick`, and the "Time in state" string.
Migration 3066 deletes any choice stored for the item.

**What stands.** `App.StateClock` and `DeviceService.timedStates`, for a
When's "for at least" (§5).
