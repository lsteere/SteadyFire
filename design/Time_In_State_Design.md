# Time in State — Design

Status: **BUILT 2026-10-20** (migration 3050). Q1–Q4 decided as recommended. Roadmap step 3
(`design/Roadmap.md`, decision D4 = option A). Replaces `Ranges_Design.md`
§6.3 (time Ranges, migrations 3044/3045) once built.

> **"Open for" is an attribute.** Every service whose headline is a state
> worth timing automatically has one duration attribute per state: "Open
> for", "Closed for", "Unlocked for". It is an ordinary number of seconds,
> graded by an ordinary Range, watched like any other attribute.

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

## 5. Watches

- A band When names the duration cid: "Back door · Open for enters Left
  open". `needs_band` and reminders are unchanged; reminders are pruned when
  the door closes, because the band empties.
- **The picker** lists the durations under their service, the way
  calculated attributes are listed.
- **The remote Pi's "Left Open" watch** is pointed once, at "All Door
  Sensors · Open for", band "Left open" (5 minutes). Node 4's hour becomes
  its own Range on node 4's "Open for", which wins over the group's.
- A routine If on a duration ("open for more than 10 minutes") is **not** in
  scope. Ifs test states today, and this can come later if wanted.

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

---

## 8. Questions

All four decided 2026-10-20, as recommended:

| # | Question | Decision |
|---|---|---|
| Q1 | A duration for every state, or only the active one? | **Every state** |
| Q2 | Its name | **"<State> for"**: "Open for", "Locked for"; Spanish "<State> desde hace" |
| Q3 | Can one duration Range fit any state's duration? | **Yes** (`measures 'duration'`) |
| Q4 | Shown by default? | **Hidden; a chip once a Range is attached** |

★ **Durations in words wherever a person reads or hears a message**
(2026-10-20): `{duration}` and every notice say "23 minutes", never "23m",
because "3m" read aloud is wrong (`formatDurationWords` in `shared/Shared.js`).
Compact "23m" stays on chips and in lists, where space is short and nothing is
spoken.
