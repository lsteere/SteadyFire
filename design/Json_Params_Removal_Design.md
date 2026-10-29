# Removing JSON params — Design

Status: **✅ BUILT 2026-10-25** — D1–D7 answered (§7), all as recommended;
all four phases built (migrations 3072–3075). Roadmap step 11
(`design/Roadmap.md`). Follows migration 3071, which moved the first reference
out and added the boot check.

> **A routine step's settings are columns and rows, never a JSON blob.** A
> reference is a column the cid registry can see; a value keeps its type; a
> "?" is a row like any other value.

---

## 1. Why

`routine_action.params` and `action.params` are JSON text. Three costs, all
measured:

- **References hide in them.** The cid registry finds cid columns by name, so a
  cid inside a blob gets no delete warning, no dangling flag, no re-pair
  rewrite and no Used By. The same leak was closed three times, one value at a
  time: a Change Mode step's mode (2091), a schedule's special date (3069), a
  Tell Someone step's speaker (3071). Two are still there: a caller's answer to
  "which mode?" (`{"value":"Mode.…"}`), and a notify step's email audience
  (`"user:User.x"` strings inside an array).
- **Nothing describes them.** The shape is decided by whichever code wrote the
  row, so readers carry fallbacks for old shapes (`channel` before the merge,
  three audience fields before one list), and the database cannot answer
  "which steps send email" without parsing every row.
- **The `?` machinery has to scan text.** `markedSlot` / `_marksIn` /
  `bindParams` walk the parsed blob looking for a leaf equal to `"?"`, and
  `Notify.js` tells a data field from a Play argument by the CASE of its key
  (`message` vs `Volume`) because both share one object.

The boot check `auditJsonCids` (3071) stops new references going in. It cannot
take the old ones out, and it does nothing for types or the scanning.

---

## 2. What `params` holds today

From the code (every writer and reader) and the dev box's data on 2026-10-25.
⚠ The remote Pi has not been measured; it is read-only (see §8).

| Step (`action_type`) | `params` holds | Live rows |
|---|---|---|
| `notify` | `channels` (list of `app_notification`/`email`/`sound`/`tts`), `message`, `audience` (list: `all`, `role:<r>`, `user:User.x` — email only), Play arguments at the top level, PascalCase (`Sound`, `Volume`, `Repeat`, `Duration`) | 34 |
| `command` | the command's arguments, which vary per command and come from the device catalog (`Level`, `transition_ms`, …) | 6 (2 with arguments) |
| `write_attribute` | `attribute_id`, `value` | 0 |
| `repeat` | `times` or `seconds` | 1 |
| `stop_with_error` | `message` | 0 |
| `run_routine` | `{"value": …}` — this step's answer to the called routine's `?` | 1 (no answer) |
| `delay`, `set_mode`, `clear_mode`, `if`, `else`, `end_if`, `end_repeat` | nothing (their settings are columns already) | — |
| `action.params` (a watch's, schedule's or mode's link) | `{"value": …}` — the link's answer to the routine's `?` | 5 links, 0 answers |

**The remote Pi, measured read-only 2026-10-25 (schema 3034):** 67 steps,
17 links. Four watch links answer "which mode?" (`{"value":"Mode.…"}`, three
modes, one routine), so the known exception is live there. Four more links
answer with a word or a message template. Four `write_attribute` steps ask
for a setpoint (`"value":"?"`), four notify steps ask for their message, one
notify step plays a sound with no message, a `repeat` uses `seconds`, and two
`command` steps carry an OBJECT argument:
`MoveToHueAndSaturation {"Color":{"hue_deg":239,"sat_pct":100}}` (colour is one
argument by design, `Matter.reviseArgList`). The 23 notify steps still holding
`annunciator_cid` in params move when 3071 reaches it. Channels and audience
use the same values as here (`all`, `role:admin`; no `user:` yet).

A `?` can sit on any leaf: an argument, `message` (2 live notify steps ask for
their message), a Play argument, a `write_attribute` value. It can also sit in
`command` or `target_cid`, which are columns already.

**Out of scope:** `watch_source.time_spec` (a TimeSpec. It names no record
since 3069 and has one parser; see D5). History and preferences
(`event_log.metadata`, `system_log.data`, `user_account.settings`) are not
step settings.

---

## 3. The model

### 3.1 Fixed fields become columns on `routine_action`

| Column | From | Steps |
|---|---|---|
| `message` text | `params.message` | notify, stop_with_error |
| `repeat_times` integer, `repeat_seconds` integer | `params.times` / `.seconds` | repeat |
| `attribute_id` integer | `params.attribute_id` | write_attribute |
| `annunciator_cid` | (done in 3071) | notify |

`message` keeps `?` verbatim, as `target_cid` and `command` already do.

### 3.2 Lists become child rows

- **`routine_action_channel`** (`routine_cid`, `execution_order`, `channel`):
  one row per channel, the shape `watch_mod` already uses for a set (see D3).
- **`routine_action_audience`** (`routine_cid`, `execution_order`, `kind`,
  `role`, `user_cid`). `kind` is `all` / `role` / `user`. `user_cid` is a real
  column, so deleting a person can clean their rows (needs a `user` authority
  in the registry; see D4).

**As built (3073):**

- **One reader, one writer, one delete.** `server/classes/routine/Steps.js`:
  `loadSteps` (the engine, the routine projection, AutoName, the question
  descriptor; the inventory calls `attachNotifyRows` over every step at once),
  `insertNotifyRows` (called by `_insertAction`), `deleteSteps` (the one list
  of a step's child tables). `attachConditions` moved there too.
- **On a loaded step** `channels` is a list in `NOTIFY_CHANNELS` order (not the
  order ticked — nothing reads that order, and the editor already shows it
  this way) and `audience` the editor's tokens in the order picked.
- **The sentence's "?" is a slot, `message`**, beside command / target /
  answer. `_describeNotifyParam` no longer tells the sentence from a Play
  argument by key case; params holds only Play arguments, so it need not.
- **A user is an authority** (`user_account.user_id`, prefix `User`), the
  audience entry's policy is `delete`, and `user.delete` now sweeps. A step
  whose only recipient is deleted is left with no audience and is refused at
  run time by `notifyProblem` (before, the email silently went to nobody).
- **A stale client** is refused when a notify step's params carries any
  lowercase key — since 3073 params holds PascalCase Play arguments alone.

### 3.3 Arguments become rows

**`routine_action_arg`** (`routine_cid`, `execution_order`, `name`, `value`,
`value_type`). One row per argument, for a command's arguments, a notify
step's Play arguments, and a `write_attribute`'s value (name `value`).

- `value` is text and `value_type` says how to read it: `number` / `string` /
  `boolean` / `null` / `mark`. A `?` is `value_type = 'mark'`, so "does this
  routine ask" becomes a query rather than a scan. See D1.
- Keyed like `routine_condition`: by the step's `execution_order`, replaced
  wholesale with the steps, deleted with them.
- **An object value is one row per part (D7).** A nullable `part` column:
  `Color` arrives as (`Color`, `hue_deg`, `239`, `number`) and (`Color`,
  `sat_pct`, `100`, `number`), and `loadSteps` puts the object back together. A
  scalar argument has `part` NULL. Every stored value keeps a real type, and
  there is no JSON left for a check to scan.

**As built (3074):**

- `routine_action_arg` (routine_cid, execution_order, seq, name, part, value,
  value_type); `routine_action.attribute_id`, `repeat_times`, `repeat_seconds`;
  a Stop with error's sentence in `message`. A loaded step carries `args` (one
  plain object, `{}` when it has none); `attachArgs` / `insertArgRows` in
  `routine/Steps.js`. A list, or an object inside an object, is refused at save
  ("a step cannot store") rather than kept as text.
- **`params` is empty for every step** and off the wire. Any step still sending
  it is a client from before 3074 and is refused with the reload message. The
  migration left a row in params only for JSON it could not move (an array or
  deeper nesting — none measured, here or on the remote).
- **The `?` reads `args`** (`markedSlot` slot `args`, `bindArgs` patches
  `{ args }`). `_askingRows` is gone: the question is read from `loadSteps`, so
  no hand-picked column list can miss a slot again.
- **The no-cid rule covers argument values** (`routine_action_arg.value`,
  checked as plain strings by the same boot audit).
- Verified: 45 steps and the 3 asking routines match the pre-migration backup
  (the question found in the same slot, key and step), and all 41 routines
  duplicate through `routine.duplicate` (GET → CREATE → `_insertAction`)
  unchanged.

### 3.4 The answer becomes one column

`action.answer` and `routine_action.answer` (text) plus `answer_type`, in the
same `value_type` vocabulary (`number` / `string` / `boolean` / `mark`; a link
with no answer has both NULL, and a NULL `answer` reads as no answer whatever
the type says). **One home for every answer.** It replaces
`{"value": …}`, and it is the reason the `param_cid` split (one answer, two
homes by question type) was rejected on 2026-10-25. The registry gets one
entry per column with `accepts: ['mode']`. A number or a word names nothing an
authority vouches for, so `referenceOf` passes over it. A mode answer is
visible to Used By, to the delete confirm and to the sweep.

As built (3072):

- **On the wire a link and a Run Routine step carry `answer`, a plain value**
  (D2), absent when there is none. `{"value":…}` is gone from the wire too.
- **A Run Routine step can pass its own `?` down.** That worked by accident
  (`markedSlot` found `value:"?"` among the params leaves); it is now a slot of
  its own, `answer` (Run Routine only, as `target` is Change Mode only), and
  the question it asks is the called routine's question.
- **When the named mode is deleted:** a step's answer is `flag`ged (the
  `target_cid` policy on the same table — a step switching to a deleted mode
  one hop away is the same break). A link's answer is `null_out`: a link has
  no flag column, and a cleared answer is visibly unanswered in the editor
  ("needs a value") and reported as skipped at run time. Both owners appear in
  the mode's Used By under "Change mode to", so the delete confirm names them.
- **A colour is not askable.** An answer is one value, and a colour is an
  object; asking for one already printed `[object Object]` in every run list.
  The editor no longer offers the `?` on a colour argument.

### 3.5 Then `params` goes

Both `params` columns are dropped. `auditJsonCids` keeps checking
`watch_source.time_spec` only, unless D5 brings it in.

**As built (3075):** both columns dropped (one generic file; nothing in the
schema referenced them). `auditJsonCids` checks `watch_source.time_spec` and
`routine_action_arg.value`. The wire check stays: a client sending `params` on
a step or a link is refused with the reload message. Before dropping, every
remote row with params was simulated through 3071–3074 — all 52 move whole,
so nothing is lost there either.

---

## 4. One loader, one writer

Steps are read today by `SELECT *` in at least four places: the engine
(`Routine.js`), `ROUTINE_GET`, AutoName, and `_shared.js`'s descriptor. Each
then parses `params` itself. With child tables that becomes a join per reader,
which is where a fifth reader gets the shape wrong.

- **`loadSteps(app, routine_cid)`**: the ONE reader. It returns each step with
  its columns plus `args` (`{ Level: 3 }`, typed), `channels` (list),
  `audience` (list). Every reader above goes through it.
- **`_insertAction`**: already the ONE writer. It gains the child rows.

The **wire** keeps a step as one object with `args`, `channels` and `audience`
as plain JSON values (D2). JSON on the wire is fine; the problem is JSON in
storage. The MCP bridge passes commands through unchanged, so an AI agent
speaks this same shape.

---

## 5. The `?` machinery

| Today | After |
|---|---|
| `markedSlot` scans parsed `params` leaves, plus `command`, plus `target_cid` | reads `args` rows with `value_type = 'mark'`, `message === '?'`, `command`, `target_cid` |
| `bindParams` rewrites the parsed blob and re-serializes it | patches the loaded step's `args` / `message` in memory; nothing is re-serialized |
| `Notify.js` tells data from Play arguments by key case | nothing to tell apart: data are columns, arguments are rows |
| `referenceValue(params)` unpacks `{"value"}` | reads `answer` / `answer_type` |
| `hasParam` must be handed all three columns (a known trap: `_askingRows`) | one `EXISTS` across the step's marks |

The rule "a routine asks ONE question" is unchanged.

---

## 6. Phases

Each phase is one migration (both dialects), leaves everything working, and can
ship alone.

1. **The answer** (§3.4). Smallest and isolated. It closes the known
   exception and makes a mode answer show in Used By. `referenceValue`,
   `referenceParams`, the run-list links, the three link writers and the
   engine's two binding points change.
2. **Notify** (§3.1 message, §3.2 channels + audience). The biggest share of
   live rows. `_executeNotify`, `notifyProblem`, `notifyGap`, `Notification`'s
   audience resolution, AutoName and the editor's notify form change.
3. **Arguments** (§3.3), plus repeat and stop_with_error. The `?` machinery
   moves to rows here (§5). Command, Play and write_attribute paths, the arg
   descriptor (`_describe*Param`), the editor's argument form and AutoName's
   value text change.
4. **Drop `params`.** Both columns go, `loadSteps` is the only reader left to
   check, and `auditJsonCids` narrows to `time_spec`.

A phase's migration moves every shape the code still reads, legacy spellings
included, and logs (never drops) a row it cannot move.

---

## 7. Decisions

Answered 2026-10-25: **D1 (a), D2 (a), D3 (a), D4 yes, D5 not now, D6 phased,
D7 (a).**

**D1. How a value keeps its type.** (a) store `value_type` beside the text;
(b) derive it from the device catalog's argument type at read time.
*Recommended: (a).* A step reads the same after a catalog change, the engine
needs no catalog lookup to run, and a `?` gets its own type (`mark`) instead of
a magic string. (b) sends a wrong type to a device the day an argument's
catalog type is corrected.

**D2. The wire shape.** (a) a step carries `args` / `channels` / `audience` as
plain values, and the server maps them to rows; (b) the wire mirrors the
tables (`args: [{name, value, value_type}]`).
*Recommended: (a).* The client and the MCP bridge keep one object per step,
and the mapping lives in `loadSteps` / `_insertAction` only.

**D3. Channels.** (a) a child table, one row per channel; (b) four boolean
columns. *Recommended: (a).* It is the `watch_mod` shape, and a fifth channel
is a row, not a migration. (b) is simpler to query but a fixed list in the
schema.

**D4. The audience's people.** Add a `user` authority to the registry so a
deleted account's audience rows are cleaned (`delete` policy: an email to
nobody is the step's other recipients, not a broken step).
*Recommended: yes.* Without it `user_cid` is a column nothing watches.

**D5. `watch_source.time_spec`.** In scope or not?
*Recommended: not now.* It names no record since 3069, it is one value type
with one parser (`shared/TimeSpec.js`), and nothing reported against it.
Revisit when something does.

**D6. Phased or all at once.** *Recommended: phased* (§6). Phase 1 alone
removes the last known reference. Each later phase is a contained change to
one step family, and a regression points at one migration.

---

**D7. An object value (the `Color` argument).** (a) a nullable `part`
column, one row per part; (b) an `object` value type holding JSON text;
(c) dotted names (`Color.hue_deg`). *Chosen: (a)* — every value keeps a real
type and nothing new needs scanning (§3.3).

## 8. Risks

- **Types.** The main way this goes wrong: `"72"` reaching a device that wants
  `72`. D1 (a) is the guard. The migration types each moved value from its
  JSON type, which is exact.
- **The `?` paths.** A routine whose question is missed runs with its marked
  steps skipped and reports success (the `_askingRows` trap). Phase 3 changes
  every reader at once through `loadSteps`. Check it against both live
  asking notify steps before and after.
- **The remote Pi's data** was measured read-only on 2026-10-25 (§2). It
  held shapes the dev box does not (an object argument, asking
  `write_attribute` steps, mode answers), and it may hold more by release. The migration therefore moves every
  spelling the code reads, and LOGS what it cannot move rather than dropping
  it. The first boot after release is the measurement.
- **A stale PWA** sends the old `params` shape after an update. Refuse it with
  a reload message, as 3009 did for watch-level run lists. Never accept it
  silently and store half a step.
- **Duplicates and copies** (`routine.duplicate`, `watch.duplicate`) copy
  steps and links. They go through the one writer, so they follow, but each
  phase checks them.

## 9. Touchpoints (measured 2026-10-25)

Server: `routine/Routine.js` (engine, notify, bind), `client/command/Routine.js`
(writer, GET, question fields), `client/command/_shared.js` (descriptor,
`notifyGap`, impacts), `client/command/Watch.js` + `managers/Mode.js` +
`client/command/Mode.js` (link writers/readers), `managers/AutoName.js`,
`monitor/Inventory.js`, `storage/CidReferences.js`,
`notification/Notification.js` (audience).
Shared: `RoutineParam.js`, `RoutineBlocks.js` (`repeatSpec`, `stopMessage`),
`Notify.js`.
Client: `pages/pageRoutineEdit.jsx` (about 40 sites), `parts/routineList.jsx`,
`parts/routineLink.js`, `utils/behavior.js`, `pages/pageModeEdit.jsx`.
