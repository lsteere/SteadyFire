# Group Settings — Design

Status: **DRAFT 2026-10-17, not started.** Opened because groups had become
confusing: one setting (Ranges) was group-level, the rest service-level, and
some group values could be overridden on the member while others could not be
expressed there at all. Grounded against the live database and source on
2026-10-17.

> **One rule.** A group's settings are its members' defaults. A member uses
> the group's value unless it is given its own, and its page always says which.

Every inheritable setting obeys that rule the same way, so a person learns it
once instead of setting by setting.

---

## 0. Why

Today:

| Setting | Where it lives | Group-level? |
|---|---|---|
| Ranges | `range_attach` (host = reading cid) | **Yes, live**: `Group.<uuid>:<attr>`, member's own wins (`Range._wornFrom`) |
| State verification | `service_settings.state_verification` | No |
| User Override duration | `service_settings.user_override_seconds` | No |
| Service image | `device_service.service_image` | No |
| Attribute placement | `reading_placement` (host = service or kit) | No |
| Calculated attributes | `calc_reading` (host = service or kit) | No |

The one group-level setting has no vocabulary on the member. Choosing **None**
on a door sensor whose Left Open Range comes from All Door Sensors sent "take
off its own", it had none, and the sheet came back unchanged
(`df4f703` replaced that None with "Set by All Door Sensors — change it
there", a stopgap this design retires). A member cannot say "not the group's,
and nothing instead".

Two consistent models exist. **Groups set nothing** (a group is only a set to
command and watch together) loses group Ranges, which a band watch on a group
needs ("All Door Sensors · Left Open"), and loses "members added later pick it
up". **Groups set defaults** keeps both and is the one chosen here.

---

## 1. The rule, applied

- **Live, never copied.** Joining a group takes on its values; leaving drops
  them; changing the group moves every member that has no value of its own. A
  copy-on-add would overwrite a member's deliberate choice, go stale when the
  group changes, and stay behind when the member leaves with nothing saying
  where it came from.
- **Order of resolution:** the member's own value → the group's → the default
  (catalog or system). One resolver answers this for every setting (§4).
- **"Same as group" is a choice, and so is "none".** On a member in a group
  that sets the value, every picker starts with **Same as *All Lights*** (no
  value of its own), then the member's own choices — **including an explicit
  None / Off**. These are two different stored states.
- **The member's row always names the source:** "State verification: On (from
  All Lights) ›". A value of its own reads plainly; a default reads as today.
- **Group Settings mirrors Service Settings**, the same rows drawn by the same
  component, minus what only one unit can have (§2).

---

## 2. What inherits

| Setting | Inherits? | Why |
|---|---|---|
| State verification | **Yes** | "Verify every light" is a natural group statement |
| User Override duration | **Yes** | Type-gated and shown only on a driven service (`project_user_override`); the group row follows the same gate over its members |
| Service image | **Yes** | Weakest case (each door is usually a different door), included so the rule has no exceptions a person must memorise |
| Attribute placement | **Yes**, per attribute the members share | Hide battery on every door sensor |
| Ranges | **Yes** (already) | Moves onto the shared row semantics, gains "Same as group" / explicit None |
| Calculated attributes | No | Computed from one service's own inputs |
| When offline | No | Node-level: it belongs to the device, not a service |
| Out of service (`enabled`) | No | A status of one unit, not a preference |
| Override indicator, held state | No | A specific indicator cid, and runtime state |
| Brightness curve (`level_curve_cid`) | **Yes** (§8) | Decided 2026-10-20: one rule, no exceptions |

A setting that does not inherit is simply absent from Group Settings. That is
not an exception to learn: it describes one unit, so a group cannot have it.

---

## 3. Storage

- **Host-keyed settings take the group as host**, as Ranges already do:
  `range_attach.value_cid = Group.<uuid>:<attr>`, and `reading_placement`
  gains the same (`host_cid = Group.<uuid>`, `item_key` as for a service).
- **Typed per-service columns get a sibling table**, `group_settings`, keyed by
  `cluster_group_cid`, with the same typed columns as `service_settings`
  (`state_verification`, `user_override_seconds`) plus `service_image`. Typed,
  not key/value: every other settings table here is typed, and one column per
  question (`feedback_one_flag_one_question`).
- **NULL means "not set" on both sides.** On the member, NULL = use the
  group's (or the default); a value — including 0 / Off — is its own. The
  migration turns `service_settings.state_verification = 0` into NULL: with
  nothing to inherit until now, 0 and unset meant the same thing, and leaving 0
  would make every existing member read "its own: Off" and ignore its group.
- **Explicit "none" for host-keyed settings** needs a row that says so: a
  `range_attach` row with no Range for that slot, a `reading_placement` row
  whose placement is the catalog default. Exact shape to settle in phase 4.
- **`CidReferences`:** `group_settings.cluster_group_cid` → `policy: 'delete'`,
  `used_by: false` (owned by the group). Nothing is keyed by an endpoint, so
  Re-pair is untouched.

---

## 4. One resolver

A server function — `effectiveSetting(endpoint_cid, key)` →
`{ value, from: 'own' | 'group' | 'default', group_cid }` — and every reader
goes through it. Today's direct reads that must move onto it:

- `DeviceService.js:1922` — the verification set, `SELECT … WHERE
  state_verification = 1`
- `DeviceService.js:1350` — `user_override_seconds` for one service
- `Device.js:979-993` — the device projection (`user_override_seconds`,
  `override_engages_hold`, `state_verification`), which also ships `from` and
  `group_cid` per value so the client never resolves inheritance itself
- `Placement.forHost` — merges the group's choices under the member's
- `Range._wornFrom` — already does this; becomes a caller of the shared rule
  rather than its own copy

Group members are **clusters**, not endpoints: a service is in a group through
one of its clusters, so its groups are the groups holding any cluster of that
endpoint.

**Membership changes** (`Group.js:84-94`) already notify `Range.groupChanged`.
That becomes one hook that tells every owner — verification set, override,
placement, Range — and ends in `DEVICE_LIST_CHANGED`.

---

## 5. Two groups that disagree — DECIDED: the member chooses

All Lights says verify, Kitchen Lights says don't. Ranges already hit this
silently: the first group in `INHERIT` order wins, in no stated order
(`Range.js:265-274`). No live service is in two groups today (20 members, 0
overlaps), so this is a rule to choose, not data to migrate.

- **The member must choose** (recommended). Its row reads "All Lights and
  Kitchen Lights disagree", uses the default until a value of its own is set,
  and the service shows in Current Issues. Visible, never arbitrary.
- **Groups carry a priority order.** Predictable, but one more list to manage.
- **Refuse the second group's value.** Blocks something reasonable.

Groups that AGREE are not a conflict: the member reads "(from All Lights,
Kitchen Lights)".

---

## 6. UI

- **One row component** for an inheritable setting, used on Service Settings
  and Group Settings. It draws the value, the source, and the picker with
  "Same as *group*" when one applies.
- **Group Settings** shows those rows. Its Range lines (drawn on the card since
  2026-10-17) become rows like any other.
- **Service Settings** is unchanged in layout; rows gain the source.
- The ⓘ on Group Settings states the rule in one sentence (§ top).

---

## 7. Phases

1. **The rule, end to end on one setting: state verification.** Resolver,
   `group_settings`, migration (0 → NULL), membership hook, the shared row on
   both cards, "Same as group". Strongest case; 2 live services use it.
2. **User Override duration and service image** onto the same row.
3. **Attribute placement**: group host on `reading_placement`, merge in
   `Placement.forHost`.
4. **Ranges onto the shared semantics**: "Same as group" and explicit None per
   slot; `Range._wornFrom` calls the shared rule; the `df4f703` stopgap goes.
5. **Two-group conflicts** surfaced per §5's chosen rule, for every setting at
   once.

---

## 8. Decided 2026-10-20

1. Two groups that disagree (§5): **the member must choose**, flagged in
   Current Issues.
2. Brightness curve: **inherits**.
3. Service image: **inherits** (no exceptions).
