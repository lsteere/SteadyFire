# Save Rules — Design

Status: **DONE 2026-10-22** (`297d654`..`cae0c61`, migration 3058). Every
rule below was decided with you in one session (2026-10-21). §4 is the work,
page by page; §5 is the order; §6 is what the build changed from this plan.

> **If the page has a Save button at the top, nothing is kept until you press
> it. If it doesn't, everything is kept as you go.**

---

## 1. The rules

1. **Two kinds of page, told apart by the header.** An **editor** has Save in
   its header; nothing on it is kept until Save is pressed. Every other page
   **saves as you go**: each change is kept the moment it is made. There is no
   third kind — no Save on a card, no Save part-way down a page.

2. **Editors are for things you BUILD, or for system configuration.** Watches,
   routines, schedules, curves, ranges, modes, users; Server Config, Matter
   Config, YoLink Config, Security Policy, Device Catalog. Everything you
   ADJUST — devices, services, **groups, kits**, your own settings, the home
   screen, locations, holidays — saves as you go.
   The test for a new page: *would a half-finished change do the wrong thing?*

3. **Save says "Saved".** An editor for ONE THING (opened from a list) also
   **closes** on Save — you are done with it. A **settings page** (opened from
   the menu) **stays** where it is, because tuning a setting is save → try it →
   adjust, and nobody should have to find the setting again on a long page.
   A refused Save keeps you on the page with the reason. Back with unsaved
   changes asks Keep editing / Discard.

4. **Whatever a page opens follows that page.** Sheets, pickers and sub-forms
   never decide for themselves; their button is **Done** / **Cancel**, never
   Save. In an editor, Done puts the change into the draft; on a
   save-as-you-go page, Done keeps it. A single-choice picker applies on tap;
   a multi-choice picker waits for Done.

5. **A typed value is kept with Enter or ✓.** Never per keystroke, never on
   leaving the field; ✕ / Esc restores it. The ✓ is a check mark, never the
   Save icon — the Save icon means "the header Save of an editor" and nothing
   else. Leaving a save-as-you-go page with a typed value not yet confirmed
   asks Keep editing / Discard, the same prompt editors use.

6. **Actions are not settings.** They happen at once on every page, in an
   editor too, and are never part of a draft: **Enable / Disable**, Delete,
   run a routine, operate a device, Test, firmware update, Re-commission,
   force a password reset, apply a Bluetooth adapter, choose the Thread
   network, move a device onto it. Anything that destroys
   or disrupts asks first. On a record not yet saved there is nothing to act
   on, so Enable/Disable/Delete stay hidden until the first Save (already so).

7. **Save-as-you-go is quiet when it works.** The control showing its new
   state is the confirmation — no toast. A refused change puts the control
   back and a toast says why.

### What a new record made from inside a page is

A **shared** record — a Range, a quick-action routine — is its own thing and is
kept when it is made; only the LINK to the page follows the page. That is why
the Watch editor's quick-action routine is created at once and is correct as
it stands: it is found-or-created, reusable, and harmless if the watch is
discarded.

---

## 2. Decided (2026-10-21, with you)

- Groups and kits **save as you go** (reverses the 2026-07-07 buffered Group
  Editor — `project_container_editor_buffered`). What tipped it: the
  Attributes sheet, Range picker, calculated attributes and kit settings all
  saved at once inside a page whose Discard said otherwise, and they are the
  same sheets a service page opens.
- **New Kit** collects type, name and the type's required members in one
  sheet; **Create** stays disabled until the kit would be complete. A kit is
  never born incomplete.
- Removing a member a kit's type requires **asks first** and says the kit
  will stop working.
- Record editors close on Save; settings pages stay (rule 3).
- Enable/Disable is an action — immediate everywhere (rule 6).
- Typed values: Enter or ✓ only; an unconfirmed one prompts on leaving.
- No success toast on save-as-you-go pages.

---

## 3. Where every page stands

| Page | Kind | Today |
|---|---|---|
| Watch, Routine, Allow Schedule, Curve, Range, Mode, User editors | Editor, closes | Conforms, except sub-form ✓ icons (§4.5) |
| Server Config | Settings editor, stays | 10 card Saves; password fields save at once |
| Matter Config | Settings editor, stays | 2 card Saves; Wi-Fi / Thread forms save at once |
| YoLink Config | Settings editor, stays | Save was a card at the foot of the page (corrected 2026-10-22) |
| Security Policy, Device Catalog | Settings editor, stays | Conforms |
| Group / Kit page | Save as you go | Header Save; half its settings save at once anyway |
| Device / service page, Service Behaviors | Save as you go | Conforms, except the name ✓ icon |
| Backup card (System Monitor) | Save as you go | Card Save |
| Home tiles, mode bar, User Settings, notifications, lists, Account | Save as you go | Conforms (tiles: icon only) |
| Locations, Special Dates | Save as you go | Conforms, except ✓ icons |

---

## 4. The work

### 4.1 Group / Kit page → save as you go (`pageContainerDetail.jsx`)

- Remove the header Save, `isDirty`, `useDirtyNavGuard`, `flush()`, the
  `orig*Ref` snapshots, `keptRef` and deferred creation (App.jsx pushes
  `new_group` / `container_kind` with no cid).
- Members add / remove / reorder write at once (the commands exist).
- Name edits through `PageHero`'s ✓, as on the device page.
- Kit fields write at once (`KIT_UPDATE`).
- Removing a required member: confirm, using `kitProblem` on the list that
  would remain.
- Attributes sheet, Range picker, calculated attributes, kit settings card:
  **no change** — they already save at once, which is now right.

**New Group** — a sheet with a name; Create → `GROUP_CREATE` → open its page.

**New Kit** — a sheet: type, name, the type's required members; Create is
disabled while `kitProblem` reports anything. ★ `KIT_CREATE` takes a
`members` list and creates the kit and its members **in one server call**,
refusing a kit with a problem. Today it takes no members, so a complete kit
is a create plus N adds — and an add failing part-way leaves exactly the
incomplete kit this rule forbids. The device page's "combine into a kit"
(`pageDeviceDetail.jsx`, the create-then-add loop) moves onto the same call.

### 4.2 Server Config → one header Save, stays (`pageServerConfig.jsx`)

- The 10 `SaveRow`s become one header Save covering every changed card.
- If a changed card restarts the server (database, network, timezone), Save
  says so first; the restart happens once, after every write.
- Password fields (`PasswordField`, `SYSTEM_ENV_SET`) join the draft and are
  written by the header Save — today they save on their own ✓ inside an
  editor.
- Bluetooth adapter Apply stays an action.
- The header is sticky (`position: sticky`), so Save is reachable from the
  bottom of the page.

### 4.3 Matter Config → one header Save, stays (`pageMatterConfig.jsx`)

- Its 2 `SaveRow`s become a header Save, with the same restart notice.
- Wi-Fi and Thread credentials join the draft and are written by Save.
  Fetching the Thread dataset stays an action (it only reads).

### 4.4 "Saved"

One helper shows it — every editor Save calls it, none words its own. The
record editors close and then show it; settings editors stay and show it.

### 4.5 ✓ and Done

A new plain **check** glyph (`CheckIcon`). `CircleCheckIcon` is taken: it is
a note's done checkbox.

- **Typed-value ✓** (rule 5): device / service name (`PageHero`), Locations
  card (4), access codes, calculated-attribute name.
- **Sub-form Done** (rule 4) — these only put a change into the editor's
  draft, and wearing the Save icon they read as "saved": Watch condition
  form, Routine action form, Allow Schedule day-group and special-date forms,
  curve row form (`curveEditor.jsx`), Special Dates custom-date form.
- **Home tiles** edit mode: its "done" button wears the Save icon.
- Sheet buttons reading "Save" become "Done": access codes, calculated
  attributes, the membership picker's new-group form.

### 4.6 Smaller

- **Backup card**: drop its `SaveRow`; the schedule saves when it changes and
  is valid (a fixed schedule needs a time).
- **Unconfirmed typed value prompt** (rule 5): `useDirtyNavGuard` on the
  save-as-you-go pages that have an inline text edit — device / service page,
  Group / Kit page, Locations — with `isDirty` = a field is open and changed.
- Retire `SaveRow` (`configComponents.jsx`) once nothing uses it.
- New strings in `en.json` and `es.json` together.

### 4.7 Scanners

Both failures are silent and nothing else would catch them:

1. **No editor reaches a part that saves on its own.** From every file that
   renders `SaveButton`, walk the `parts/` and `cards/` imports; none may
   send a write command that rule 6 does not list as an action. This is the
   leak the Group page had.
2. **The Save icon belongs to editors.** `SaveIcon` may be used only by
   `SaveButton`.

(Built as `test/editorSaves.test.js`, with a third check — see §6.)

---

## 5. Order

1. Shared pieces: `CheckIcon`, the "Saved" helper.
2. Group / Kit page (§4.1), with the `KIT_CREATE` change.
3. Server Config and Matter Config (§4.2, §4.3).
4. ✓ / Done swaps, Backup card, the unconfirmed-value prompt (§4.5, §4.6).
5. Scanners (§4.7), each checked by breaking it.
6. CLAUDE.md pointer; update the `project_container_editor_buffered` memory.

---

## 6. As built (2026-10-22)

Where the build departed from §4, and why:

- **"Saved" is `saved()` from `useDirtyNavGuard`** (`closeOnSave` on a record
  editor). It replaced the clear-the-guard-then-close block each record editor
  had by hand. A new account's Save says "Invite sent to …" instead, because
  it says more.
- **One `SaveButton` part** (`parts/buttonSave.jsx`) draws every header Save —
  it was nine hand copies. It is also what defines an EDITOR for the scanner.
- **Settings pages save through `useConfigSave`**: a save that restarts the
  server asks first (on a long page the card's badge may be off screen), then
  "Saved" or "Saved. Server is restarting…". Which saves restart is
  `shared/ConfigRestart.js`, read by the server too — the client used to keep
  its own list, card by card.
- **The passwords needed no new path**: `Config.write` already routes
  `db.password` / `email.password` to .env, so they ride in the one patch and
  `system.env.set` was retired (migration 3058).
- **YoLink Config did not conform** (§3 was wrong): its Save was a card at
  the foot of the page. It is a header Save now.
- **The Group/Kit page keeps no copy**: it reads the container from the App's
  live device list, which the same server builders produce. New Group / New
  Kit are sheets on the Devices page (`sheetNewContainer.jsx`); a new group
  opens with its member picker up.
- **Beyond §4.5's list**: the service rename sheet and the condition sheet's
  number form read Done; My Account's password form reads "Change password"
  (Done read oddly). The Notes quick-capture sheet keeps **Save** (your call).
- **The Backup schedule** editor shows only to those who may change it.
- **The scanner keys on `SaveButton`, not `useDirtyNavGuard`**: the device,
  Group/Kit and Locations pages use the guard for an unconfirmed typed name
  while saving as you go. Its third check — every editor has the guard — is
  new: an editor without one drops its draft on Back, unasked.
- Two refused-save bugs fell out of step 1: a refused Routine save closed the
  page and dropped the edit unexplained; a refused Mode save said nothing.

