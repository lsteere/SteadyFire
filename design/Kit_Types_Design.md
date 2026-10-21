# Kit Types — Design

Status: **BUILT 2026-10-20** (migration 3051). Q1–Q6 as recommended. ⚠ Not yet built: the two Ranges gaps in §5 (kit-hosted calculated attributes in the watch picker and on a Behaviors page) — still open. Roadmap step 4
(`design/Roadmap.md`). Replaces "Looks like" and the open parts of the
device-systems notes. Builds on `Ranges_Design.md` §5.5 (a kit is one
virtual service whose attributes reference its members).

> **Every kit has a type we define.** You choose the type, then fill its
> roles with services. Its picture, image rules, headline, chips and
> controls come from the type, exactly as they do for any device. There are
> no untyped kits.

---

## 1. Decided (2026-10-20, with you)

- Every kit has a type, and **we** define the types, at least to start with.
- The first three types: **Air Quality Sensor**, **Garage Door**, **Door + Lock**.
- **Air Quality Sensor:** any two or more of the climate measurements, and
  **each measurement at most once**.
- **You configure every kit type's pictures and image rules** in the Device
  Catalog. The migration creates each type with its roles only.
- The garage opener is a button, not a state (step 1, `068d600`).

---

## 2. A kit type is a type

A kit type is a row in `endpoint_type_dict` under the pseudo-protocol
**`Kit`**. A kit's own cid is `Kit.<uuid>`, so `parseId` already reads its
protocol as `Kit`, and its type is looked up in the same table as every
device's. That reuses, unchanged:

- artwork (`service_image`) and image rules (`endpoint_type_image_dict`),
  including level rules
- the headline (`primary_cluster_id` / `primary_attribute_id`) and
  `headline_caption`
- service rank, and the custom-control registry key (`Kit.<type_id>`)
- the Device Catalog editor: a **Kit** tab appears because the editor lists
  every protocol that has types
- placements, Under the picture (step 2) and Group Settings

| `endpoint_type_id` | name | headline |
|---|---|---|
| 1 | AirQualitySensor | the first member present in role order (§3.3) |
| 2 | GarageDoor | door: BooleanState (69/0) |
| 3 | DoorLock (Door + Lock) | lock: LockState (257/0) |

⚠ **Audit at build time:** `App[protocol]` is how code reaches an adapter,
and `App.Kit` is the kit manager, not an adapter. A kit service is never
commanded directly (its members are), and `isStatelessCluster` reads
`isStateless?.()`. Every other `this.app[protocol]` call site is checked
before the type rows exist.

---

## 3. Roles

### 3.1 What a role is

A role is a named slot with a set of eligible clusters, a minimum and a
maximum:

| Type | Role | Eligible (by the member's headline cluster) | Count |
|---|---|---|---|
| Air Quality Sensor | measurement | 1026 temperature, 1029 humidity, 1027 pressure, then the 10 concentrations (1036 CO, 1037 CO₂, 1043 NO₂, 1045 ozone, 1066 PM2.5, 1067 formaldehyde, 1068 PM1, 1069 PM10, 1070 TVOC, 1071 radon) | 2 or more |
| Garage Door | door | 69 contact | exactly 1 |
| Garage Door | opener | 6 On/Off (the YoLink opener, a relay, a plug) | exactly 1 |
| Door + Lock | door | 69 contact | exactly 1 |
| Door + Lock | lock | 257 DoorLock | exactly 1 |

New table: **`kit_type_role_cluster`** (`endpoint_type_id`, `role`,
`cluster_id`, `sort`, `min_count`, `max_count`), one row per eligible
cluster. A role's minimum and maximum repeat on each of its rows. `sort` is
the role order (§3.3).

### 3.2 A member's role is derived, not stored

**Q1.** A service fits a role when **its headline cluster** is one of the
role's clusters. Add to that one rule for every kit: **no two members share
a headline cluster**. It is your Air Quality ruling, and it holds for the
other two types anyway. Together these mean:

- a member's role is always known from its headline, so `kit_member`
  gains no role column (derive, don't store)
- image rules keep naming plain cluster numbers: within one kit a cluster
  names exactly one member, so no role column is needed on the rules either

### 3.3 The headline

The type's `primary_cluster_id` when a member has it, otherwise the first
member present in role `sort` order. That gives Garage Door → the door,
Door + Lock → the lock, and Air Quality Sensor → temperature if present,
otherwise humidity, and so on. Air Quality's type row leaves
`primary_cluster_id` null, so the role order decides.

---

## 4. Making and keeping a kit

- **New kit:** choose a type from a sheet (just the three for now), name it,
  then fill each role from the service picker filtered to that role. A
  service already in a kit, or whose headline cluster the kit already has,
  is not offered.
- **Q2: only a complete kit can be saved.** Every role at its minimum.
  Later, a kit that loses a member (removed, or re-paired away) stays
  in place and is flagged **incomplete** in `Broken.js` / Current Issues,
  naming the role ("Garage Door is missing its opener"). It is never
  dissolved silently.
- **"Combine into a kit"** (the calculated-attribute walk) offers the types
  the chosen services fit. Temperature + humidity fits Air Quality Sensor,
  so it is offered under that name.
- One kit per service, members by reference, no member labels — all
  unchanged from §5.5.

---

## 5. Calculated attributes come from the type

New table: **`kit_type_calc`** (`endpoint_type_id`, `kind`). Air Quality
Sensor declares `dew_point` and `dew_gap`.

- A kit has a declared kind exactly while its inputs are present
  (`CALC_KINDS` inputs: a temperature and a humidity). Adding the second
  input creates it; removing one deletes it, and `App.Range.forget` takes
  its Ranges off by name.
- **Q3:** on a kit, calculated attributes come **only** from its type. The
  sheet's "＋ Calculated attribute…" stays on single services. A kit's
  existing calculated attributes that match a declared kind are kept as the
  type's, keeping their names and Ranges.
- ⚠ Still open (not built with this step): kit-hosted calculated attributes
  are not offered in the watch picker, and a Behaviors page does not list
  watches on calculated attributes. A kit is not a watch source today, so
  this needs its own decision: offer the kit, or its readings under a member.

---

## 6. The Device Catalog

You configure kit types the way you configure any type. Two limits in the
editor have to go first:

1. **Image rules on any role cluster.** Today a rule may test only the
   type's primary cluster. For a kit type, the editor offers the
   attributes of every cluster its roles name, so "locked" can test the
   lock on Door + Lock.
2. **Values from every protocol.** A kit type belongs to no protocol, so a
   rule's value list is the union of the internal values each protocol uses
   for that cluster and attribute (`Dictionaries.adapterValues`), deduped:
   Open, Closed, Locked, Unlocked…

**Q4:** roles are shown **read-only** in the editor and changed by
migration, at least to start with. You said we define the types, and a role
edit can strand existing kits.

---

## 7. "Looks like" retires

`kit.look_like_protocol` and `look_like_type_id` are dropped. The member
the kit looked like no longer decides the headline, picture, rules or
control; the type does. `Device.buildKitDevice` reads the type row:

- `image_states` comes from `imageStatesOf('Kit', type_id)`.
- `service_image_default` comes from the type row.
- The headline is resolved per §3.3. Members are ordered with the headline
  member first: a control reads its reading by name (a thermometer takes
  the first MeasuredValue).

Until you configure a kit type's picture, its card shows the generic
picture with its headline under it. A type with no artwork prints its
value, the same as any untyped device today.

---

## 8. Migration (3051)

- `endpoint_type_dict`: the three `Kit` rows. `endpoint_type_cluster_dict`
  rows are not needed, because roles say what fits.
- `kit_type_role_cluster` and `kit_type_calc`, created and seeded per §3
  and §5.
- `kit.endpoint_type_id` is added, and each existing kit is assigned the
  type its members fit:
  - dev: Air Quality (temperature + humidity) → 1; Garage Door (opener +
    door sensor) → 2
  - the remote Pi: its kits are **read first** (read-only) and the
    migration written so every one of them has a type. A kit that fits
    none is dissolved: its members return to normal, and the migration
    header lists it by name.
- `look_like_*` dropped. That is a table rebuild in SQLite, so there are
  `.sqlite` and `.postgres` variants.

---

## 9. Not in this step

- Garage **Open/Close** composed commands: step 8. Until then the kit's
  card has the opener's **Press** (step 1).
- Fan-in (several sensors feeding one input): not until a need shows.
- Kit types you define yourself, in the editor: later, if ever (Q4).

---

## 10. Questions

| # | Question | Recommendation |
|---|---|---|
| Q1 | A member's role comes from its headline cluster, and no two members share one? | Yes. Nothing stored, and rules keep plain cluster numbers. |
| Q2 | Only a complete kit can be saved; one that loses a member later is flagged incomplete? | Yes |
| Q3 | Calculated attributes on a kit come only from its type? | Yes |
| Q4 | Roles read-only in the Device Catalog, changed by migration? | Yes, to start |
| Q5 | Garage Door's opener: any service whose headline is On/Off? | Yes. A relay or a plug works the same as the YoLink opener. |
| Q6 | Air Quality Sensor's list: temperature, humidity, pressure and the 10 concentrations? Not the device's own air-quality rating (91)? | Yes, and no rating |
