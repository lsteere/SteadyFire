# Ranges — Design

Status: **COMPLETE 2026-10-21.** Phases 1–4 built; phase 5 closed with nothing to
build (swing dropped, D8; condensation margin dropped, D5); 2d deferred. §6.3
time ranges are replaced by `Time_In_State_Design.md`. History: **phase 1 built
2026-10-07** (calculated readings: dew
point and dew point gap, migration 3036, `74e6740`); **phase 2a built
2026-10-07** (reading ranges with settle and dwell, the library, the picker,
shaded tags, band rows in the event log; migration 3037); **phase 2b built
2026-10-07** (the picture follows the worst level; migration 3038). Drafted 2026-10-05, revised the same
day after five rounds of review, and again 2026-10-06 (the picture is a
level → image map on the device type, not an image per band; calculated readings
can live on a stitched kit, §5.5). §13 was settled 2026-10-07; the decisions
that differ from the original ★ answers are marked there.

Grounded against the live database and source on 2026-10-05.

> **One sentence.** A *Range* is a named, reusable set of bands that the user
> attaches to a reading, including a **calculated** one such as dew point. The
> server decides which band each reading is in. The tag, the picture, the
> chart, the event log and every watch read that one answer instead of keeping
> a threshold of their own.

It replaces:

- the **one-off thresholds on watches**: hold durations
  (`fire_mode = 'hold'`) and numeric comparisons (`gt`/`lt`/`between`/`outside`)
  on a watch's When;
- the **air-quality type's image rules**, which key on the device's own
  AirQuality rating (cluster 91);
- the parked **air-quality gauge** (thermometer-style bars): **dropped by
  decision**, never built. Tags and the picture replace it.

---

## 0. Why

Today a threshold is written wherever it is used, and nothing else can see it:

| Where | What it holds | Who else can see it |
|---|---|---|
| `watch_source` | comparison + value, `hold_duration_seconds` | nobody: only that watch |
| `routine_condition` | the same comparison columns | nobody |
| `service_interlock` | the same comparison columns | nobody |
| `endpoint_type_image_dict` | the same comparison columns, per device type | the image only |
| charts, chips | nothing | — |

So "the crawl space is wet" is a fact the house cannot show. A garage door left
open is only "left open" inside the watch that times it, and that countdown is
in memory: a restart forgets the door has been open for an hour.

And the readings that matter most are not always ones a device sends. The crawl
space (§10) needed **dew point**, which no sensor reports.

**The rule that stops this becoming another copy: a Range says what the
condition IS; a watch says what to DO about it.** A Range never notifies anyone.
Entering a band is an event, and the existing watch → routine → Tell Someone
path does the telling. (The alert subsystem was removed in migrations 2032–2038
for being a second way to say what a routine says; the word "alert" is banned by
`Shared.test.js`. This must not rebuild it.)

---

## 1. What the user sees

### 1.1 Vocabulary

| Word | Meaning |
|---|---|
| **Range** | A named set of bands: "Indoor CO₂", "Crawl space dew gap", "Exterior door". |
| **Band** | One region of a Range: "Good", "Pipes sweating", "Left open". |
| **Level** | How bad a band is, on one six-step scale shared by every Range (§1.3). |
| **Calculated reading** | A value the server works out from other readings: dew point, dew point gap, condensation margin, swing (§5). |

### 1.2 Three ways a Range reads its value

**Reading range**: bands by value, for any number, sent or calculated.

```
Indoor CO₂ (ppm)                         level
  below 800          Good                0
  800 – 1000         Fair                1
  1000 – 1400        Moderate            2
  1400 – 2000        Poor                3
  2000 – 5000        Very poor           4
  5000 and above     Extremely poor      5
  Settle: 25 ppm

  If the sensor reports only a level:
  Low → Good · Medium → Moderate · High → Poor · Critical → Very poor
```

**Time range**: bands by how long a state has lasted.

```
Exterior door        timing: Open
  under 10 min       Open             0
  10 – 60 min        Left open        3
  60 min and over    Left open long   4
```

When the door is not Open it is in no band; a time range only speaks about the
state it times.

**Dwell.** Any reading band can say "only after it stays there for…".
"Crawl space humidity above 60% for 48 hours" is a reading band with a 48-hour
dwell. ★ A wait counts **at this band or beyond**, in the direction the value
moves (decided 2026-10-08): above 50% for a day is Damp however many bands
above 50 it crossed, and a two-sided Range waits the same way on both sides
(§6.2). This covers the half of today's hold watches that time a *numeric*
condition. Time ranges cover the other half.

### 1.3 Level: the one scale every Range shares

Every band picks a **level from 0 to 5**, shown as the NUMBER in its shade.

★ **Decided 2026-10-17 (user): levels are numbers, not words.** They were named
after Matter's six air-quality words (Good … Extremely poor), which were wrong on
every other Range — a door's "Left Open" read as "Poor" — collided with band
names (a band was named after its level until typed), and with the device's own
rating (Low … Critical). Now: the level picker shows 0–5 with the hint "0 is
normal, 5 the worst"; a new band starts with no name and saving asks for one;
every chip that showed the worst level's word (under the picture, "Overall",
the Attributes sheet) shows the worst BAND's name in its shade; the catalog's
image rules read "≥ 3"; the `{level}` watch token is retired (`{band}` says it).
Display only — levels were always stored 0–5. Band names saved as level words
("Good") are now ordinary names.

- **0 is normal.** Anything above 0 has crossed a threshold. Two-sided ranges
  work naturally: humidity's *Too dry* and *Too damp* can both be level 1.
- **Level decides "worst".** When several readings feed one picture or one
  card, the highest level wins. This is the US EPA's own method: each pollutant
  gets a sub-index and the overall AQI is the worst of them (§9).
- **Level sets the tag's shade** (§1.4).
- **Level picks the picture** (§1.5). A band names **no image**. Images are
  mapped to levels once, on the device type.

A band still says which level it is, rather than its position deciding: Ranges
have different numbers of bands (formaldehyde has three, and its third is level
3), so "highest threshold crossed" means highest **level**, never "the
fourth boundary".

### 1.4 Tags: always on, shaded by level

A **tag** shows a reading and its shade, all the time, not only when it is bad.
**No band word on the tag** (decided 2026-10-07): the shade says which band, and
the worst band's word is printed once, under the picture (§1.5).

```
 CO₂ 1,240 ppm        PM2.5 6 µg/m³        Dew gap 1.8°
```

- **Tags are on the service page only** (decided 2026-10-07, reversing "every
  tag on the card" after trying it: it did not work). A card shows the worst
  band's word under its picture and no tags. The chart labels its bands with their
  words, so the word is one tap away without crowding the tag.

- **Shade = level.** Level 0 (Good) is **white** (decided 2026-10-07); a reading
  with no Range, or in no band right now, keeps the app's neutral chip. Levels 1–5
  are **red, from light to dark**. The user is red/green colour-impaired but
  reads lightness reliably; this is a **lightness ramp**, the same property that
  made the shipped severity palette readable. Hue never carries the meaning.
- Text flips from dark to light partway down the ramp so contrast holds. Both
  are tokens (`--band-N-bg`, `--band-N-ink`) on `:root`, redefined for dark
  theme, and nowhere else.
- A time tag counts live: `Garage door · Open 14 min · Left open`.
- A reading with no Range attached shows as a plain tag, as today.
- ⚠ Dark red is also the card-edge colour for a broken or "Wake me" device
  (`--severity-3-pip`). The shapes differ (a filled tag versus a 2px edge).
  Accepted unless the first look says otherwise (§13.7).

### 1.5 The picture: the highest level crossed

**The worst band's word is printed under the picture** on the card. When two
readings tie for the worst level, the reading is named too ("CO₂ · Poor"),
which also tells two sides of one two-sided Range apart.

The picture is chosen by the **worst level** across every Range attached to the
service (or, for a stitched kit, to the readings it shows: §5.5). The mapping
from level to image is stated **once, on the device type**, as an ordinary image
rule in the Device Catalog's existing ordered, first-match list. It only gains a
new kind of condition:

```
Air Quality Sensor (type 44) — Image states
  worst level ≥ 5   → extremelypoor
  worst level ≥ 4   → verypoor
  worst level ≥ 3   → poor
  worst level ≥ 2   → moderate
  worst level ≥ 1   → fair
  worst level ≥ 0   → good
  otherwise         → hot (the plain artwork)
```

★ "Good" is a verdict, so only a Range in force can give it (migration 3049,
2026-10-20). Until 3049 the last line was `otherwise → good`, and a sensor with
no Range attached wore the Good picture with nothing having graded the air.

- **Air-quality sensor:** CO₂ at level 3 and PM2.5 at level 0 shows
  `AirQualitySensor-poor.svg`. The six images already exist. A sensor that adds
  ozone or radon needs no new design, and every air-quality sensor shares the
  one map.
- **Every attached Range counts.** A temperature Range on the air-quality
  sensor darkens the air-quality picture when it reaches a level above 0. This
  is intended ("the worst of every measurement the sensor offers"). If it ever
  needs an exception, a per-attachment "doesn't affect the picture" switch can
  be added then.
- **Precedence** is the image-rule list's own: offline → `cold`, then the first
  rule that holds. A type with no level rules ignores levels entirely, so a
  thermometer's picture is untouched until its type is given level rules.
- **No Range attached** → worst level is "none", and no `worst level ≥ N` rule
  holds; the `otherwise` row applies.
- **The device's own AirQuality rating** (cluster 91) stops choosing the
  picture: type 44's current rules (which key on it) are replaced by the six
  above. It stays visible as an ordinary reading ("Device rating: Good"). Its
  Low/High-only levels caused the Good → Poor jump that started this.

### 1.6 Where Ranges live

- **A Ranges library**, its own page, reached from the **hamburger menu only**
  (decided 2026-10-07: not a Schedules tab — a Range has nothing to do with
  time — and not in the bottom bar, which is for places visited daily). The
  same list → card → editor shape as Curves.
  List row: name, what it measures, "used by 4".
- **On the service or device page**, each reading has a **Range** picker
  ("None ▸"): pick one, or "＋ New range…" (the add-from-picker pattern).
- **From the Range editor**, "Used by" → "Add…" opens a multi-select
  Sheet of every reading it fits, so eight door sensors take one trip.
- One Range per reading. "Which band is it in" has one answer.
- The picker offers only Ranges that **fit**: same measurement, a convertible
  unit, the same medium (§4). It refuses the rest **by name**: "This sensor
  reports particles/m³; this range is in µg/m³."

### 1.7 Settle (hysteresis)

A reading range has one **Settle** amount. Moving into a **worse** band happens
at the boundary; moving back into the **better** one needs the value to go
*Settle* past it. With 25 ppm, CO₂ hovering at 990–1010 enters *Moderate* once
at 1000 and stays until it drops below 975. Which side is worse is the bands'
levels, so the rule holds where the bad side is LOW: with 1 °F, a crawl space
enters *Pipe freeze* below 33 °F and leaves it at 34 °F.
★ **Settle is spent on the recovery, never on the warning** (fixed 2026-10-25).
Until then it always applied on the way down, which is right only where higher
is worse; on a low-is-bad Range every warning came *Settle* late (pipe freeze
below 32 instead of 33, a dew gap's *Condensing* below 1 °F instead of 2). Every surface reads the settled band, so flapping is fixed
once. Settle also gives a dehumidifier watch its on/off gap for free.
★ **Settle never stacks with a wait** (decided 2026-10-08): moving down into a
band that has a wait counts time below the real edge, not the settled one — a
band is left the way it is entered. Stacked, a crawl space at 65–69% stayed in
"70% or more for a day" for four days (`settleAt`, shared/Ranges.js).

### 1.8 Everywhere it shows

| Surface | With a Range |
|---|---|
| **Tag** | value · band word, shaded by level (§1.4) |
| **Picture** | the worst level, through the device type's level → image map (§1.5) |
| **Card** | the service's tags; the card is shaded by nothing new (§13.6 for how many tags fit) |
| **Telemetry chart** | each boundary as a horizontal rule with the band word in the right margin, converted to the reading's unit |
| **Event log** | one row per band change: "Crawl space dew gap entered **Pipes sweating** (3.4 °F)", "Garage door entered **Left open** (10 min)" |
| **Watch When** | "Crawl space dew gap **enters** Pipes sweating", "…**enters it or worse**" |

### 1.9 Watches after this change

> ★ **2026-10-22 (Roadmap D9):** how long a STATE lasts is typed into the
> When ("is Open · for at least 10 minutes"), not watched through a duration
> Range's bands. See `Time_In_State_Design.md` §5. Numbers are still watched
> only by their bands, as below.

- **Removed:** the Change / Hold *fire mode* toggle and the hold duration.
- **Removed:** numeric comparisons (*is above*, *is below*, *between*,
  *outside*) on a reading. A reading is offered **by its bands**. One with no
  Range says so and offers "＋ New range…".
- **Kept:** equality on states, enums and cluster events (*is Open*, *is
  Locked*, *button pressed*). A state is not a threshold.
- **Added:** *enters* a band; *enters it or worse* (by level); **Remind every
  N min while it stays**, with the existing "at most N times" cap. Reminders are
  about responding, so they stay on the watch.
- The run gets `{band}`, `{band_previous}`, `{value}` and
  `{duration}`, so "Garage door has been open for {duration}" keeps working.

### 1.10 Edge cases, as the user sees them

- **Offline or missing reading:** no band. The tag shows the offline
  treatment, never a stale "Good". Nothing is logged (the offline event already
  is) and no watch fires.
- **Back online / server restart:** the band is re-established **silently**.
  A door already open is timed from when it actually opened (§6.4). A time
  boundary that passed **while the server was down** is logged and fires its
  watches **once, at boot**: late rather than never.
- **Range edited:** everything attached is re-evaluated at once. Changes are
  logged (cause: the edit) but **fire no watches**. Moving a boundary is not the
  crawl space getting wetter.
- **Range deleted:** the confirm names every reading it is on and every watch
  that triggers on it. Attachments go; those watches are flagged broken (the
  existing dangling treatment), not deleted.
- **A calculated reading's input removed:** the calculated reading goes blank
  and is flagged broken, naming the missing input. It never freezes at its last
  value.
- **Group sources:** a watch on a group fires for any member whose reading
  carries the named Range. Members without it are listed as "not covered" by
  Broken.js, not silently skipped.

---

## 2. Data model

One migration, next free number (3032 at time of writing), SQLite and
PostgreSQL dialects.

```sql
-- A reusable Range. Single-word table name follows the alert_ precedent.
CREATE TABLE range_ (
    range_cid      text PRIMARY KEY,         -- "Range.<uuid>" via the one key minter
    name           text NOT NULL,
    kind           text NOT NULL,            -- 'reading' | 'time'
    measures       text NOT NULL,            -- '<cluster_id>.<attribute_id>' or 'calc.<calc kind>'
    unit           text,                     -- reading kind: the unit its bounds are in (unit_dict.symbol)
    medium         text,                     -- concentrations: 'air' | 'water' | 'soil'
    timed_value    text,                     -- time kind: the internal_value being timed ('Open')
    settle         real,                     -- reading kind: hysteresis, in `unit`
    description    text,                     -- states its SOURCE, and whether standard or convention
    created_at     text
);

-- Its bands. A band's upper edge is the next band's lower edge, so gaps and
-- overlaps cannot be expressed at all.
CREATE TABLE range_band (
    range_cid      text NOT NULL,
    band_id        integer NOT NULL,         -- stable; watches reference it, sort may change
    sort           integer NOT NULL,
    name           text NOT NULL,
    level          integer NOT NULL DEFAULT 0,   -- 0 Good … 5 Extremely poor; also picks the picture (§1.5)
    lower_bound    real,                     -- reading: value in range_.unit; time: seconds. NULL on band 1
    dwell_seconds  integer,                  -- must stay this long before it counts
    CONSTRAINT range_band_pk PRIMARY KEY (range_cid, band_id)
);

-- For sensors that report a level and no number (Matter concentration
-- clusters with only the LEV feature).
CREATE TABLE range_level_map (
    range_cid      text NOT NULL,
    level_value    text NOT NULL,            -- internal_value: 'Low' | 'Medium' | 'High' | 'Critical'
    band_id        integer NOT NULL,
    CONSTRAINT range_level_map_pk PRIMARY KEY (range_cid, level_value)
);

-- Which reading wears which Range. One per reading.
CREATE TABLE range_attach (
    value_cid      text PRIMARY KEY,         -- an attribute cid (depth 6) or a Calc cid
    range_cid      text NOT NULL,
    created_at     text
);
```

**`measures` without protocol.** YoLink maps onto Matter cluster numbers
(Temperature Measurement is 1026 in both, verified: the crawl-space sensor's
temperature is `….1.1026.0`), so one Range fits either. ⚠ Verify every targeted
attribute shares numbering before seeding. Where one does not, add a protocol
prefix to `measures` rather than bend the rule.

**Catalog additions** (reference data, loaded once at boot like every `*_dict`):

```sql
-- Units and how they convert. Bases: 'ratio' → ppm, 'mass' → mg/m³.
CREATE TABLE unit_dict (
    symbol         text PRIMARY KEY,         -- what ValueResolver.unitOf answers: 'ppm', 'µg/m³', '°C', '%'
    family         text NOT NULL,            -- 'ratio' | 'mass' | 'count' | 'activity' | 'temperature' | 'percent' | …
    to_base        real,                     -- multiply to reach the family base
    offset_        real                      -- temperature only (°F ↔ °C)
);

ALTER TABLE cluster_dict  ADD COLUMN molar_mass real;            -- g/mol, gases only: CO 28.01, CO₂ 44.01, NO₂ 46.01, O₃ 48.00, HCHO 30.03
ALTER TABLE attribute_dict ADD COLUMN level_attribute_id integer; -- on a MeasuredValue row: the LevelValue to fall back to (10)
```

**Image rules** gain one condition kind, same migration:

```sql
-- endpoint_type_image_dict: a row tests either an attribute (today) or the
-- service's worst Range level. 'level' rows leave cluster_id/attribute_id NULL
-- and use comparison_operator 'gte' with internal_value = the level.
ALTER TABLE endpoint_type_image_dict ADD COLUMN subject text NOT NULL DEFAULT 'attribute';  -- 'attribute' | 'level'
```

Type 44's six cluster-91 rows are replaced by six `level` rows (§1.5).

**Watch side**, same migration:

- `watch_source.target_type = 'band'`: `target_cid` is the value cid,
  `internal_value` the `band_id`, `comparison_operator` `eq` (*enters*) or `gte`
  (*enters it or worse*, by level). The Range is the one attached to
  `target_cid`, so it is not stored twice.
- `recurring_interval_minutes` and `max_repeats` **stay** (reminders).
- `fire_mode` and `hold_duration_seconds` are **dropped** after conversion (§11).

**Calculated readings**: §5.2.

**Registry entries** (`CidReferences.js`; the boot audit fails without them):

| table.column | policy | on_remap | used_by |
|---|---|---|---|
| `range_attach.value_cid` | delete | clear | `{ lens: 'watches', kind: 'range', owner: 'range_cid' }` |
| `range_attach.range_cid` | delete | — | false (structural) |
| `range_band.range_cid`, `range_level_map.range_cid` | delete | — | false (structural) |
| `calc_input.source_cid` | keep + flag broken | block | `{ lens: 'watches', kind: 'calc', owner: 'calc_cid' }` |
| `calc_reading.host_cid` | delete | clear | false (structural) |

`range` and `calc` join `AUTHORITIES`. A Range attachment on a freshly paired
stranger is a setting (`clear`). A calculated reading is authored logic that
ranges and watches read, the same class as group membership (`block`).

---

## 3. The band rule (shared)

`shared/Ranges.js`: **one** pure module, imported by server and client, the way
`matchesCondition` lives in `shared/Severity.js`.

```js
bandForValue(Range_, value, current_band_id)   // → band_id | null   (applies settle)
bandForLevel(Range_, level_value)              // → band_id | null   (level-only sensors)
bandForElapsed(Range_, seconds)                // → band_id | null
nextTimeEdge(Range_, state_since)              // → ISO | null
worstLevel(Bands_)                             // → highest level among them | null
convert(value, from_unit, to_unit, molar_mass) // → number | null    (null = cannot convert)
rangeProblem(Range_)                           // → i18n key | null  (save-time validation)
```

A `null` value is always `null` (no band), never the first band.

The client uses it **for drawing only**: chart rules, the editor preview, and
`worstLevel` for the picture. `pickImageState` (`shared/ImageStates.js`) gains
the `level` subject and is handed the host's worst level beside its attributes.
The client never decides a live band. That comes from the
server (§6), because settle, dwell and time depend on history the client does not
have. (This is the opposite choice from image rules on purpose: those are a pure
function of the current value. A band is not.)

---

## 4. Measurements: units, levels, medium

The design covers **every measurement the Matter spec defines**. The catalog
already carries all of them:

| Group | Clusters |
|---|---|
| Rating | AirQuality 91 |
| Climate | Temperature 1026, Humidity 1029, Pressure 1027 |
| Gases | CO 1036, CO₂ 1037, NO₂ 1043, Ozone 1045, Formaldehyde 1067, TVOC 1070 |
| Particles | PM1 1068, PM2.5 1066, PM10 1069 |
| Radiation | Radon 1071 |
| Other | Illuminance 1024, Flow 1028 |

### 4.1 Units

A concentration's unit is the **device's** choice. Matter's MeasurementUnit can be
ppm, ppb, ppt, mg/m³, µg/m³, ng/m³, particles/m³ or Bq/m³. `reportedUnit`
(ProtocolAdapter) and `ValueResolver.unitOf` already answer it per reading
(commit 312e218).

A Range states **its** unit. Each reading converts into it before banding:

| Conversion | How |
|---|---|
| Within a family (ppm ↔ ppb ↔ ppt; mg ↔ µg ↔ ng per m³; °C ↔ °F) | `unit_dict.to_base` (+ `offset_`) |
| Ratio ↔ mass, **one gas** | mg/m³ = ppm × molar mass ÷ 24.45 (25 °C, 1 atm), molar mass from `cluster_dict` |
| No conversion | TVOC (a mixture: no single molar mass), particles/m³ ↔ mass, Bq/m³ |

`convert` returns `null` where no conversion exists, and the picker refuses that
attachment by name. Nothing is silently graded in the wrong unit.

### 4.2 Sensors that report a level, not a number

Each concentration cluster's features are optional. A device may send
MeasuredValue (a number), LevelValue only (Low / Medium / High / Critical), or
both. **The number decides when there is one.** The level is used only when there
is no number, through `range_level_map`. Which attribute is the level fallback is
data (`attribute_dict.level_attribute_id`), not code.

So one CO₂ Range works on any CO₂ sensor, and a device's coarse level never
overrides its own reading. (The house's Air Quality Sensor, node 58, reports
CO₂ and PM2.5 levels as only Low/High. That coarse level is what made its own
rating jump.)

### 4.3 Medium

Concentrations carry MeasurementMedium (air, water, soil). A Range is for one
medium; the picker checks it like a unit. This needs `reportedMedium` beside
`reportedUnit` on `ProtocolAdapter`; the Matter answer lives in `Matter.js`.

### 4.4 Averages

Most published levels assume an **average** (§9), and a sensor's MeasuredValue
is live. Ranges grade **live with dwell** by default: an indoor display should
answer when you open a window. Where a device offers AverageMeasuredValue
(attribute 5), a Range can be attached to that attribute instead. It is just
another reading, so this needs no extra design. Recommended for **radon**,
whose limits are annual and whose live readings swing widely.

---

## 5. Calculated readings

> ★★ **SUPERSEDED 2026-10-29 (migration 4004): made by capability, not by hand.**
> Every service and kit with a temperature and a humidity makes dew point and
> dew point gap by itself (`shared/Calc.js` `calcsFrom`; a service's in
> `Calc.syncNode` as its node syncs, a kit's in `Kit.syncCalcs`). Nobody adds or
> deletes one: an unwanted one is hidden in the Attributes sheet. The
> "＋ Calculated reading" walk, `calc.create`, `calc.delete` and
> `kit_type_calc_dict` are gone; rename and "Combine into a kit" stay. A
> service's are made on sight and never deleted by the sync (an offline node
> shows nothing); the calc registry columns are `on_remap: 'structural'`, and a
> re-pair keeps the older of each duplicate pair.

### 5.1 What the user sees

On a device page (or a stitched kit's page, §5.5), **"＋ Calculated reading"**
offers:

| Kind | Inputs | Value |
|---|---|---|
| **Dew point** | a temperature + a humidity | the temperature at which this air's water condenses |
| **Dew point gap** | a temperature + a humidity | air temperature − dew point. Small = anything cooler than the air gets wet |
| **Condensation margin** | a **surface** temperature + an air temperature + a humidity | surface temperature − dew point. **≤ 0 means water is forming on that surface now** |
| ~~**Swing**~~ | any reading + a period (6 h / 24 h / 7 d) | highest − lowest over the period. **DROPPED 2026-10-21 (Roadmap D8)**: nothing here is harmed by movement inside a band, and there are no thresholds to set |

Inputs are chosen from the **host's own services**. **The host is a SERVICE or
a stitched kit, never a device** (revised 2026-10-07; phase 1 hosted on the
device). A service's calc reads that service's own attributes; a kit's calc
reads any of its members. One that needs two services, on the same device or
on two (the YoLink crawl-space sensor reports temperature and humidity on two;
a pipe probe and the air sensor sit on two devices), belongs on a **stitched
kit** (§5.5). The server refuses an input from anywhere else. A picker step
with only one choice is not asked.

*Why not the device:* a device does not read, services do. Device-hosting let a
calc span services, and then needed a rule (`display_role`) to pick which
service wore it: a hidden, unnamed composition beside the explicit one that
kits are. When the inputs a kind needs sit on two services, the picker offers
to combine them into a kit instead.

A calculated reading then behaves **exactly like a sent reading**: a tag, a
chart, a Range, bands, events, watches. Its chart opens with history already
drawn (§5.4).

### 5.2 Data

```sql
CREATE TABLE calc_reading (
    calc_cid         text PRIMARY KEY,       -- "Calc.<uuid>"
    name             text NOT NULL,          -- "Crawl space dew gap"
    kind             text NOT NULL,          -- 'dew_point' | 'dew_gap' | 'margin' | 'swing'
    host_cid         text NOT NULL,          -- whose page shows it: a service (endpoint) cid or a Kit cid (2e; phase 1 stored a Device cid)
    window_seconds   integer,                -- swing only
    created_at       text
);

CREATE TABLE calc_input (
    calc_cid         text NOT NULL,
    role             text NOT NULL,          -- 'temperature' | 'humidity' | 'surface' | 'source'
    source_cid       text NOT NULL,          -- an attribute cid
    CONSTRAINT calc_input_pk PRIMARY KEY (calc_cid, role)
);
```

Telemetry, rollups and `event_log` take the `calc_cid` as `target_cid`, as they
already take `…mesh_signal` for a value no attribute carries.

### 5.3 Engine: `App.Calc`

`server/classes/managers/Calc.js`; formulas in `shared/Calc.js`
(Magnus: a = 17.62, b = 243.12 °C; physics constants, not configuration).

- `Event.onEndpointAttributeChange` → `App.Calc.onInput(cid, value)` for every
  calc that lists `cid`. Recompute, write telemetry at the input's cadence, then
  hand the value to `App.Range.onValue(calc_cid, value)`, the same entry point
  attributes use.
- Any input null or offline → the calc is null (no band, §1.10).
- **Swing** keeps a rolling in-memory buffer per calc, refilled at boot from raw
  telemetry. ⚠ The window must fit inside raw telemetry retention (config,
  migration 3016; about 14 days on this box). Longer windows read hourly rollups.
- Broadcast `EVENTS.CALC_CHANGED { calc_cid, value }`. The client patches it
  like an attribute value.

### 5.4 History backfill

On creation, the calc is filled backward from the inputs' **hourly averages**
(rollups, plus raw telemetry for hours not yet rolled up), every hour before the
hour it was created. Dew point from hourly averages is **approximate** (the
formula is not linear), and the chart says so for the backfilled span.

- **A missing hour carries the input's last value forward, for up to 24 hours**
  (decided 2026-10-07). A sensor that reports on change leaves an hour empty
  when nothing changed, so dropping unmatched hours would leave holes; history
  cannot say whether the device was offline, so the carry is capped. (The crawl
  space: 1,478 temperature hours vs 2,226 humidity hours since 2026-06-27.)
- **Rows go to both `telemetry` and `telemetry_rollup`.** A chart of the last
  14 days reads raw telemetry for every hour raw retention still holds, so a
  rollup-only backfill would leave the 24 h and 7 d charts empty.

As built (phase 1), the tag of a device-hosted reading rides on the card of its
**display input**'s service, the temperature for dew point and gap
(`CALC_KINDS.display_role`; both read in degrees, decided 2026-10-07), until stitched kits give it a card of its own.
**2e deletes `display_role`**: a calc shows where its host shows. A
reading whose input service is deleted is kept and reads as no reading; the
Broken inventory names it (CidReferences: `calc_input.source_cid` is `keep`).

### 5.5 Stitched kits: the one engine, a second host

Agreed 2026-10-06; definition and edges settled 2026-10-07. Built in **phase
2e** (§12), the slice of the device-systems project that Ranges needs. Guarded
composed commands (garage), composite identity (door + lock) and fan-in stay in
that project.

**What a stitched kit is:** a user combines services, from the same device or
from several, into **one virtual service** that surfaces their attributes,
events and controls as if they were one service, exactly as the air-quality
sensor shows CO₂, PM2.5, temperature and humidity on one. The kit's attributes
are **references** to member cids, never copies.

- **One kind of kit** (decided 2026-10-07). This REPLACES today's kit (one
  card holding its members' cards, no integration) in place: same `kit` /
  `kit_member` tables, extended (look-like type, headline, location), and
  existing kits become this kit with no user step. Two kinds would ask a
  question only an engineer could answer. The UI word stays **Kit**. Groups
  share `MemberContainer` and `_buildContainerDevice` with kits and must keep
  working unchanged when the kit side moves to the one-service projection.
- **Any combination of services** (decided). Almost everything a kit does
  comes from its members: readings, events, controls, Ranges, and calcs, which
  are offered whenever the inputs exist (dew point is a CALC KIND, never a kit
  type). A **kit type** is optional, added on top of a kit, and only for intent
  the members cannot show: garage's guarded Open/Close over a blind toggle,
  door + lock's three pictures. Types are the device-systems project, after
  Ranges; 2e builds kits without types.
- **Duplicate controls** (two On/Off members) show as two toggles, each on
  its member's own card under its own name; the kit never guesses which member.
- **Headline:** the first member's headline by default, changeable in the kit
  editor.
- **Only what it creates is the kit's own:** its name, location, picture
  choice, headline and its calcs. Every attribute and event stays owned by its member:
  telemetry, `event_log` rows and Ranges stay on the member's cid and never
  move. A humidity Range is the same whether seen through the kit or not.
- **Controls union** (decided): a member's commands appear on the kit by the
  same capability rule that picks any service's controls.
- **It is a service everywhere a service is:** card, page, chips, charts,
  watch sources, routine Ifs and targets, favourites. The `is_kit` bar in the
  pickers goes.
- **References store the MEMBER's cid** (decided, option A). A watch, If,
  action or Range on "Crawl space → Humidity" stores the member attribute cid;
  `cidName` displays it through the kit. Engines are untouched, and removing a
  member or the kit breaks nothing. ⚠ A swapped member is NOT followed: a
  kit-level cid that re-points on swap would be Replace (removed, migration
  2085) through a side door. If ever wanted, decided as its own question.
- **One kit per service**, refused on save. Groups stay the tool for "the same
  service in many collections" (fan-out commands, unchanged by kits).
- **Absorbed members** (decided, option a): members leave the Devices list,
  Home and the watch/routine pickers; the kit stands in. A member's service
  page survives behind its **device page only**, marked "Part of *kit* ▸",
  keeping its settings (override, verification). A favourited member becomes
  a favourite of the kit. The kit's location defaults to the first member's.
  Deleting a kit returns its members as ordinary cards.
- **Same attribute twice** (air temperature + pipe probe): those readings are
  named by their member's own service name, and only those. ★ **No member
  labels** — added in 3040, removed in 3042 (decided 2026-10-08): a label was a
  second name for a service that already has one, renamed on its device page
  and shown through the kit everywhere. Do not re-propose.
- **Offline:** the kit has no online state of its own. A dropped member's
  readings read as unavailable on the kit and the rest work; the card says
  "1 of 2 offline".
- **No kits of kits** — refused; it is a hierarchy.
- **One calculation engine.** The device-systems "derived attribute" is
  **this** calculated reading with `host_cid` = the kit (§5.1). A later kit
  type that declares "dew point from its temperature and humidity" only causes
  that calc to be created. It never gets an engine of its own.
- **The kit's picture** comes from the device type it chooses to look like
  (optional; none = generic art): that type's artwork and level → image map
  (§1.5), over the worst level of every reading the kit shows, its calcs
  included.
- **Same-device siblings:** when a calc kind's inputs sit on two services, the
  calc picker offers "Combine them into one service?" (§5.1). That is the path
  a YoLink temperature/humidity sensor takes to a dew point.
- **The phase-1 calcs** (two, dev box only, both device-hosted across the
  crawl-space sensor's two services) are recreated on the kit through the UI;
  backfill restores their history. No migration moves them.

### 5.6 Where a reading shows: placements (decided 2026-10-08)

★★ **One system.** Every reading a service or kit could show — and, on a
level picture, the **worst level** across its Ranges — has a placement:
**under the picture**, **chip**, or **hidden**. At most one item sits under
the picture, or none. The
card, the service page and the kit page all ask one resolver,
`placements(svc)` (`client/src/utils/placements.js`); it replaced
`tagReadings`, the headline caption check, the worst-band block and the kit's
member-headline chip rule.

★★ **What a service IS stays separate from what it SHOWS.** The catalog
headline (`primary_attribute_id`) keeps deciding what the type's image rules
test, the "last changed" time and the level-slider rule, and is not movable per
service. A kit's headline is its look-like member's.

- ★★ **Only what the picture depicts may sit under it, and it is a switch**
  (decided 2026-10-20; moved to Service/Kit Settings 2026-10-21; into the
  Attributes sheet 2026-10-23): the subject is under the picture or NOWHERE —
  never a chip, so it never says the same thing twice. It is the sheet's first
  row, wearing a star, and its switch means under the image rather than chip;
  the settings cards have no row of their own for it. The subject
  (`pictureSubject` in `shared/ImageStates.js`) is the headline on an ordinary
  picture; on a level picture it is the worst level once a Range is attached,
  otherwise the device's own rating.
- ★★ **The worst level exists only on a LEVEL PICTURE** (2026-10-21) — a type
  whose image rules test the level (air quality). On a door it only repeated
  the band its own "Open for" chip wears.
- ★★ **A level picture has two sources** (2026-10-21, migration 3055). With no
  Range attached it follows the DEVICE'S OWN RATING — the type's attribute
  rows (`AirQuality` = Good → good …; Unknown → plain artwork); a kit reads a
  member's. Once ANY Range is attached the Ranges own the picture and the
  rating is offered nowhere — not under the picture, not as a chip, not as a
  watch source (`isRatingAttr`; the D2 reasoning for a single value's rating).
  Attached, not "in a band": a Range in no band shows the plain artwork rather
  than the device's verdict leaking back. A partial set of Ranges takes over
  the whole picture, deliberately — blending the device's verdict with the
  bands is the conflict being settled.
- ★ **Level rows are EQUAL to a level; only the last is "or worse"**
  (2026-10-21). "At least" rows worked only in strict-first order, and the Air
  Quality kit's stood the other way round, so it always looked Good.
- **Defaults from the catalog; only choices are stored.** Under the picture:
  on when the type prints its headline (`headline_caption`), always on a level
  picture. A chip: a calculated reading, a reading wearing a Range, one the
  catalog shows (`display_in_ui`) with a value, a kit member's headline.
  Hidden: the rest. A stored "chip" on the subject reads as no choice.
  `reading_placement (host_cid, item_key, placement)` (migration
  3043) holds only overrides, so a catalog change reaches every untouched
  service. `kit.headline_cid` moved into it and was dropped.
- **The worst level reads as the worst band's name**, in its level's shade
  (levels are numbers 0–5, 2026-10-17); the device's rating in its own words.
- **Display only.** A hidden reading still wears its Range, still darkens the
  picture, still charts.
- **Per service, house-wide; applied at once** (`reading.setPlacement`,
  `device.manage`; `EVENTS.PLACEMENTS_CHANGED` patches the projection).
- **Every value is a chip.** What sits under the picture is a chip one size
  larger than the rest (`PictureChip`), shaded by its band; a service with no
  image shows it in the picture's place. The Light Sensor's custom control was
  retired (lux is an ordinary reading); the thermometer's art keeps its
  drawing and puts the same chip under it.
- **Custom layouts that draw their own readings** (the thermostat — the only
  one, `OWNS_PICTURE_SLOT` in `controls/index.js`) own the slot: no picture
  item, and the headline their art shows is hidden by default.

- **The Readings sheet** (`parts/sheetReadings.jsx`) is the one place to
  manage it, opened from ONE row — "Readings ›" (`ReadingsRow`, with a summary
  like "3 shown · 2 with ranges") in **Service Settings** on a service page and
  **Kit Settings** on a kit page. ★ Moved there 2026-10-16 (user decision):
  settings live in settings. The picture, chips and chart "Range: … ›" lines
  used to open it and nothing said they could be tapped; they are display only
  now, and a chart wearing a Range carries a plain "Range: X" label. The row
  shows to everyone; the sheet is read-only without device.manage. It lists
  every reading — where the picture's subject is (switched on the card),
  shown/hidden per other row, "Range: X ›", and calculated readings
  (rename, ⓘ, slide to delete, "＋ Calculated reading…", combine into a kit,
  via `useCalcWalk`). It steps aside while a sheet of its own is open. The
  calculated-readings card and the kit's Headline row are gone.

---

## 6. The engine: `App.Range`

`server/classes/managers/Range.js`, mounted after `Curve`; mirrors `App.Curve`.

### 6.1 Memory

```
RANGE_MAP   range_cid → { ...range_, bands, level_map }
ATTACH_MAP  value_cid → range_cid
BAND_MAP    value_cid → { band_id, entered_at, machine }   (machine: §6.2's runs per edge)
```

Memory-only. Rebuilt at boot (§6.4), never persisted.

★ **A dwell survives a restart** (decided 2026-10-07; replay decided
2026-10-08): at boot, at attach, after a Range edit, and whenever a reading
comes back from no band, its raw telemetry is **replayed** oldest-first through
§6.2's rule — so the band is the one it has earned, and a wait in progress keeps
the time already served. Raw telemetry keeps about 14 days, so a longer wait is
timed from the oldest row on file. A reading with less history than its first
wait is in no band until it earns one. (The earlier "sit in the nearest band
that needs no wait" left a Range whose every band waits with NO band at all —
and, since nothing was broadcast, a page that never heard the Range went on.)

★ **Attach always broadcasts** `BAND_CHANGED` with the Range, band or not: a
reading still waiting for its first band wears the Range all the same.

### 6.2 Reading ranges

`onValue(value_cid, value)` is called from `Event` (before `Watch`, so a watch
fired by the same change sees the new band) and from `App.Calc`.

1. Convert to the Range's unit (§4.1). No number but a level → `bandForLevel`.
2. Update the runs: for each edge (a band's start), when the current unbroken
   run **at or above** it began, and when the run **below it** began — each
   moved by settle on the side that returns to the better band, only where that
   band has no wait (`settleAt`). A value on the other side breaks the run.
3. **Up:** a band above the current one is earned once its edge's above-run has
   lasted the band's wait. **Down:** a band below is earned once the next
   band's below-run has lasted the band's wait. The furthest earned band in the
   direction of travel wins; with no band yet, only up applies, from below the
   first (whose run is "seen at all").
4. Arm one countdown (`range:<value_cid>`) for the next moment a band would be
   earned if the value holds still — a steady reading sends no new value.
5. A band with no wait is earned at once, which makes this `bandForValue`
   exactly. A Range with no waits is still replayed from history: settle
   depends on the band the reading came from, and a restart that forgot it put
   a value inside the settle margin back in the better band, then logged the
   same move twice (fixed 2026-10-31).

### 6.3 Time ranges — RETIRED (migration 3050)

★★ Replaced by **durations**, `design/Time_In_State_Design.md` (2026-10-20).
How long a state has lasted is a reading of its own — "Open for",
`<attribute_cid>~Open` — graded by an ordinary Range that measures `duration`
in seconds. `range_.kind`, `timed_value`, the per-state slots, `_inForce`'s
state choice and `time_ranges` are gone; every time Range was converted in
place. What survives from this section is the engine's countdown (one edge
armed at a time), recovery from the last logged change, and late logging of
an edge passed while the server was down — now keyed by the duration's cid.

### 6.4 Boot and reconnect

- **Reading** → band from the current value, committed **silently**.
- **Time**, currently in `timed_value` → `state_since` = the attribute's
  `last_changed` (already derived from `event_log` in `managers/Device.js`).
  If the elapsed time puts it past the first band, a boundary was crossed while
  we were down → commit **with** event and watches, `metadata.late = true`. Arm
  the next edge.
- ⚠ Needs the timed attribute **logged** (`log_changes = 1`). The editor offers
  only logged states for a time range; if `last_changed` is still missing, time
  from boot and say so in the server log.
- **Offline** → band `null`, timers cancelled, no event. ★ Driven by
  `Range.refreshNode`, called from `SyncService` when a node goes offline and
  once it is re-indexed back online — a door that stays open sends no value to
  say so. This also takes a READING Range's band off an offline sensor, which
  before only happened at its next value.
- ★ **Late is boot and back-online only** (`recover`). Attaching a Range to a
  door already open 20 minutes is not a missed crossing — the Range was not
  there. A late crossing already in the log (same Range and band since the
  state began) is not logged twice.

### 6.5 Commit: one function, every path

1. Update `BAND_MAP`.
2. `event_log`: `event_type = 'band'`, `target_cid` = value cid,
   `old_value`/`new_value` = band names, `metadata = { range_cid, band_id, level,
   value | elapsed_seconds, late?, by_edit? }`, `parent_event_id` = the attribute
   event behind it.
3. Broadcast `EVENTS.BAND_CHANGED { value_cid, range_cid, band_id, level,
   entered_at, state_since }`.
4. Unless `by_edit` → `App.Watch.onBandChange(...)`.

---

## 7. Watches

✅ **Built 2026-10-16** (migration 3046). Every decision below was the user's
(review of 2026-10-16, all seven as recommended).

### 7.1 Band sources

A band source is `watch_source.target_type = 'band'`: `target_cid` the reading
(an attribute cid, a calculated reading `Calc.<uuid>`, or a group's
`Group.<uuid>:<attr>`), `range_cid` the Range (new column — band ids are per
Range), `internal_value` the band_id, `comparison_operator` `eq` or `gte`.

`Range._commit` → `Watch.onBandChange(value_cid, { Range_, Old_, New_,
event_id })` on EVERY band move; `event_id` (the band row, now minted in
`_commit`) is set only for a move that was logged and was not an edit — the
one rule for what fires: boot, attach and offline are silent, a late crossing
fires once, an edit fires nothing. A group source fires for any member whose
band is in the named Range (a member whose own Range wins is in another Range
and is not covered).

- `eq` → fires when the reading enters the source's band.
- `gte` → fires when the band ANSWERS (level ≥ the source band's level) and
  the old one did not — `bandAnswers` in shared/Ranges.js. A rising edge, so
  *Left open → Left open long* does not re-fire an "or worse" source.

Then `_pickFiring` (the ANY/ALL/EACH rule, shared with the attribute path —
band siblings under ALL are asked through `_isSatisfiedNow`), modifiers,
audit row (parent = the band row), run-list. Context adds `{band}`,
`{band_previous}`, `{value}` (the state on
a time Range, else the number with its unit), `{duration}` (how long the state
has lasted on a time Range; how long in the band otherwise — re-entered at
boot for a reading Range).

A band When naming no band the Ranges hold — none chosen (a converted hold),
its Range deleted, its band taken out — can never fire. That is ONE flag,
`needs_band` (`Watch.watchesNeedingBand`, server-decided like
`needs_home_location`), read by Broken.js as "does nothing". The registry KEEPS
`watch_source.range_cid` rather than flagging the watch dangling: dangling
would retire the whole watch, while only that When is dead and the fix is one
pick in the editor. Deleting a Range names the watches on its bands in the
confirm; a Range save that takes out a band a watch uses asks first
(`range.update` answers `confirm_required` without `confirmed`).

### 7.2 Reminders

`_armReminder` (was `_rearmHeldSource`): per source + member READING, same cap
(max_repeats = total fires counting the first). Armed BEFORE the routines run.
`Timer.startReminder` carries Watch's `stillDue` predicate; every band move
calls `Timer.pruneReminders(value_cid)`, so a band the source no longer
answers — or offline, which is no band — ends them. After a restart or a
return from offline, `Watch.resumeReminders` re-arms the next reminder for a
reading still in an answering band, WITHOUT firing; the count starts over.
`watch.reminder.cancel` (was `watch.hold.cancel`) is "I know, it's open".

### 7.3 Deleted

- Hold: `fire_mode = 'hold'`, `hold_duration_seconds` (dropped), `Watch.
  _handleHoldSource` / `executeHeldSource` / `_holdAttributeId` /
  `_holdConditionHolds` / `_isFallingEdge`; `Timer.startHold` / `cancelHold` /
  `HOLD_MAP` / `getActiveHolds` → the reminder map; `WATCH_HOLD_*` events →
  `WATCH_REMINDER_*`.
- Numeric comparisons on a device source: refused at save (as "out of date"),
  like a hold. Event payload fields keep theirs — a field is not a reading.
- In `pageWatchEdit.jsx`: the fire-mode sheet, hold duration,
  `holdFieldsFromForm`, the numeric lo/hi inputs for attributes. The Value
  sheet lists a reading's states, then "How long it stays" (a time Range's
  bands from the second on — its first IS the state change), or a number's
  bands; no Range → "＋ New range…" (the Range editor, preset and attaching).
  A calculated reading is offered as a reading of the service that shows it.
- `COMPARISONS` **stays**: routine Ifs and interlocks still use it (§13.2).

---

## 8. Wire, client, files

### 8.1 Commands (`shared/Shared.js` + authz rows in the migration)

| Command | Purpose |
|---|---|
| `range.getAll` / `range.get` | library list (with `used_by`) / one Range with bands, level map, attachments |
| `range.create` / `range.update` | whole Range, bands replaced wholesale (as image rules are) |
| `range.delete` | with the delete probe, through `useDeleteConfirm` |
| `range.duplicate` | made where the record lives, like the four `*.duplicate` commands |
| `range.attach` | `{ value_cids[], range_cid \| null }` |
| `calc.create` / `calc.update` / `calc.delete` | calculated readings; create triggers backfill |

### 8.2 Projection

`buildDevicePojo` (**the only builder**, `deviceProjection.test.js`) gains:

- `bands: { [value_cid]: { range_cid, band_id, level, entered_at, state_since } }`
- `calcs: [{ calc_cid, name, kind, value, unit }]` on the host device

`clusterState.js` patches both from `BAND_CHANGED` / `CALC_CHANGED`, as it patches
`primary_attrs` today. Tags and the picture read `bands`, so a card can show
CO₂'s level without carrying the CO₂ reading. Range definitions load once into an
App-level context, as curves do.

### 8.3 Files

| File | Change |
|---|---|
| `shared/Ranges.js` | **new**: band rule, conversion, worst-of (§3) |
| `shared/Calc.js` | **new**: dew point, gap, margin, swing |
| `server/classes/managers/Range.js` | **new**: `App.Range` (§6) |
| `server/classes/managers/Calc.js` | **new**: `App.Calc` (§5.3) |
| `server/classes/client/command/Range.js`, `Calc.js` | **new**: handlers |
| `server/classes/protocol/ProtocolAdapter.js` | `reportedMedium` |
| `server/classes/protocol/Matter.js` | its `reportedMedium` (MeasurementMedium) |
| `server/classes/routine/Event.js` | call `App.Calc`, then `App.Range`, then `App.Watch` |
| `server/classes/routine/Watch.js` | band sources, reminders; hold removed |
| `server/classes/routine/Timer.js` | hold map → reminder map; range one-shots on the generic countdown |
| `server/classes/managers/Device.js` | `bands`, `calcs` on the POJO |
| `server/classes/storage/CidReferences.js` | entries + authorities (§2) |
| `server/classes/storage/Dictionaries.js` | `unit_dict`, new columns |
| Broken.js | band names an unattached Range; group "not covered"; calc missing input |
| `client/src/pages/pageRanges.jsx`, `pageRangeEdit.jsx` | **new**: library + editor (Curves' shape) |
| `client/src/parts/_rangePicker.jsx` | **new**: single-select + "＋ New range…", refusal reasons |
| `client/src/parts/bandTag.jsx` | **new**: the one tag: value · word · shade |
| `client/src/parts/calcReadingSheet.jsx` | **new**: add/edit a calculated reading |
| `client/src/parts/telemetryChart.jsx` | boundary rules; "approximate" span for backfill |
| `client/src/parts/deviceComponents.jsx` | tags in the caption slot; worst-of picture via `useServiceImage` |
| `client/src/pages/pageWatchEdit.jsx` | band When, reminders; hold + numeric removed |
| `client/src/utils/clusterState.js` | patch `bands`, `calcs` |
| `client/src/index.css` | `--band-1…5-bg/-ink` on `:root` + dark theme |
| `client/src/i18n/en.json` + `es.json` | every string, both files, same edit |

---

## 9. Reference levels (starter Ranges)

Each starter Range's **description names its source and says whether its steps
are a standard or a convention.** ⚠ Every figure is re-checked against its
primary source before seeding. Rows marked † were not opened this session.

### 9.1 Full six-step standard: US EPA AQI (levels 0–5 map one-to-one)

| Measurement | Averaged | 0 Good | 1 Fair | 2 Moderate | 3 Poor | 4 Very poor | 5 Extremely poor |
|---|---|---|---|---|---|---|---|
| PM2.5 µg/m³ (2024 rev.) | 24 h | ≤ 9.0 | 9.1–35.4 | 35.5–55.4 | 55.5–125.4 | 125.5–225.4 | ≥ 225.5 |
| PM10 µg/m³ | 24 h | ≤ 54 | 55–154 | 155–254 | 255–354 | 355–424 | ≥ 425 |
| Ozone ppb | 8 h (1 h top) | ≤ 54 | 55–70 | 71–85 | 86–105 | 106–200 | ≥ 405 (1 h) |
| CO ppm | 8 h | ≤ 4.4 | 4.5–9.4 | 9.5–12.4 | 12.5–15.4 | 15.5–30.4 | ≥ 30.5 |
| NO₂ ppb | 1 h | ≤ 53 | 54–100 | 101–360 | 361–649 | 650–1249 | ≥ 1250 |

(EPA names: Good, Moderate, Unhealthy for Sensitive Groups, Unhealthy, Very
Unhealthy, Hazardous.) CO note†: UL 2034 alarms sound at 70 ppm sustained, so the
darkest band is a reading, not a safety device. A watch on "CO enters Very poor"
running a Wake me routine is what makes it act.

### 9.2 Six-step, different authority: German UBA

| Measurement | 0 | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|---|
| TVOC mg/m³ | ≤ 0.3 safe | 0.3–1 still safe | 1–3 noticeable | 3–10 alarming | 10–25 unacceptable | > 25 stop using the room |

⚠ Most TVOC sensors report **ppb** against a reference gas; there is no true
conversion (§4.1). A ppb device needs its own Range.

### 9.3 Two or three official lines

| Measurement | Published | Starter bands |
|---|---|---|
| CO₂ ppm | UBA: < 1000 harmless · 1000–2000 ventilate · > 2000 unacceptable. OSHA: 5000 (8 h workplace). ASHRAE 62.1 sets **no** indoor limit. | 0 < 800 · 1 800–1000 · 2 1000–1400 · 3 1400–2000 · 4 2000–5000 · 5 > 5000. **800 and 1400 are conventions.** |
| Formaldehyde µg/m³ † | WHO 100 (30 min); Health Canada 50 (8 h), 123 (1 h) | 0 < 50 · 2 50–100 · 3 > 100. Never darker than Poor. |
| Radon Bq/m³ † | EPA: consider fixing 74–148, act at 148. WHO: 100 reference, 300 max. **Annual** risk. | 0 < 74 · 1 74–100 · 2 100–148 · 3 148–300 · 4 > 300. Attach to the average if offered (§4.4). |

### 9.4 House and comfort (two-sided, mostly conventions)

| Measurement | Basis | Starter bands |
|---|---|---|
| Humidity % | EPA†: 30–50% ideal, keep below 60% (mold). Mold needs **sustained** damp. | 1 *Too dry* < 30 · 0 *Good* 30–50 · 1 *Humid* 50–60 · 3 *Mold risk* > 60, **dwell 48 h** · 4 *Wet* > 80, dwell 24 h |
| Dew point gap °F | Engineering margin, no standard | 0 *Dry* ≥ 10 · 1 *Damp* 5–10 · 3 *Pipes sweating* 2–5 · 4 *Condensing* < 2 |
| Condensation margin °F | Physics: ≤ 0 is condensing | 0 ≥ 5 · 2 0–5 · 4 ≤ 0 |
| Temperature | ASHRAE 55† comfort ≈ 20–26 °C, season-dependent | comfort bands. On the air-quality sensor it counts toward the picture only if a Range is attached (§1.5) |
| Swing (temp or RH) | No published numeric limit; flooring guidance† gives targets (30–50% RH, ≈ 60–80 °F), not allowed swings | **convention**, set by the user |
| PM1 | No standard anywhere. PM1 ⊂ PM2.5, so it can never out-rank PM2.5 on PM2.5's scale. | optional; it can never out-rank PM2.5, so it never changes the picture |
| AirQuality rating (91) | the device's own verdict, no published thresholds | a plain reading; no longer picks the picture |

Every Range attached to a service counts toward its picture (§1.5), so
humidity's damp bands darken the air-quality picture: damp air is an air
problem. The house-risk calculated readings (gap, margin, swing) live on the
device until stitched kits exist, so they are **tags and events**; once they live
on a kit, they count toward the kit's picture (§5.5).

---

## 10. Worked example: the crawl space

**The sensor:** YoLink "Temp & Humidity", location *Crawl Space*. Temperature is
service 1 (`…<device_id>.1.1026.0`), humidity is service 2 (`….2.1029.0`).
Hourly rollups since 2026-06-27.

**What its history says** (dew point by Magnus, from hourly averages):

| Month | Air | RH | Dew point | Smallest air → dew gap | Hours ≥ 80% RH |
|---|---|---|---|---|---|
| Jun (from 27th) | 71–73 °F | 87–94% | 67–71 °F | 1.8 °F | 39 of 39 |
| Jul | 71–74 °F | 83–96% | 66–73 °F | **1.1 °F** | **432 of 432** |
| Aug | 71–74 °F | 75–96% | 63–73 °F | 1.3 °F | 376 of 392 |
| Sep | 70–75 °F | 54–90% | 53–70 °F | 3.0 °F | 285 of 417 |
| Oct (to the 5th) | 71–73 °F | 61–85% | 56–68 °F | 4.6 °F | 26 of 81 |

In July and August the air sat 1–2 °F above its own dew point. Cold-water pipes
carrying ground-temperature water are far cooler than that, so they sweat, drip,
and puddle on the floor, which matches what the house has seen.

**Setup with this spec:**

1. Combine services 1 and 2 into one *Crawl space* service (a stitched kit,
   §5.5), then add calculated reading *Crawl space dew gap* (kind `dew_gap`) on
   it. Its chart opens with June–October drawn (§5.4).
2. Attach *Dew point gap* (§9.4). The tag reads
   `Dew gap 1.8 °F · Condensing`, dark red, all summer.
3. Attach *Humidity* to service 2. *Wet* (> 80%, dwell 24 h) would have been
   the band for nearly all of July.
4. Optional response: a watch "dew gap **enters** Pipes sweating **or worse**"
   → turn on a dehumidifier or vent fan on a smart plug; "enters Dry" → off.
   Settle keeps it from switching on and off rapidly.
5. Later: a wired temperature probe strapped to the cold-water pipe →
   *Condensation margin* (surface = probe). ≤ 0 means water is forming on that
   pipe now: exact rather than inferred.
6. Optional confirmation: a leak sensor on the crawl-space floor under the
   worst pipe sees the puddle directly (the house's leak sensors are all at
   sinks and appliances today).
7. The kit's picture follows the worst level of temperature, humidity and dew
   gap (§5.5). Condensation artwork has to be drawn first; until then it wears
   an existing type's art.

---

## 11. Migrating existing watches

Measured 2026-10-05 on this box: **0** hold sources, **0** numeric watch
sources. ⚠ Count the remote Pi (read-only) before writing any conversion.

If both are zero or near it: **no converter**. Such sources are flagged
`is_dangling` with a reason and re-pointed by hand. A converter nobody runs is
code to maintain for nothing.

✅ **Done (migration 3046):** every hold source and every numeric device
comparison becomes a band source with NO band (`range_cid` NULL) — keeping its
reading, its Run and its reminders — and the watch reports `needs_band` until
a band is picked. Not `is_dangling`: that means "the target is gone" and would
retire the whole watch. The remote Pi's one watch (3 hold sources) is the only
one affected.

If not, per attribute: collect its hold and numeric sources, build one Range
holding every boundary ("<service> (from watches)"), attach it, re-point each
source to its band with reminders carried over, and flag what cannot be
expressed (`outside`, conflicting `between`). Nothing is silently dropped.

---

## 12. Phases

Each ships alone and leaves the app consistent.

1. **Calculated readings: dew point and dew point gap**, with backfill.
   Readings, tags (unshaded) and charts only. Useful on the crawl space on day
   one. ✅ `74e6740`.
2. **Reading ranges**, split 2026-10-07 into four steps that each ship alone:
   **2a** tables, `shared/Ranges.js`, `App.Range` (settle, dwell), band event
   rows, `BAND_CHANGED`, the library, editor and per-reading picker, shaded
   tags on every reading (the headline excepted), exact-unit attach (°C/°F
   convert) — ✅ built; **2b** the picture (level subject, type 44 off cluster
   91, the worst band's word under it) — ✅ built: the word is a chip in its own
   shade; type 44's caption is 'never' and its rating is an ordinary chip
   ("Device rating"); the catalog editor offers "Worst range level" as a row's
   subject; the card and the service page show the SAME chips (tagReadings —
   catalog display_in_ui, plus anything wearing a Range, minus a captioned
   headline), replacing the page's old info badges; **2c** band lines on charts; **2d** full
   unit conversion, medium, level-only sensors, starter Ranges. The original
   phase 2 list: Tables, `unit_dict`, conversion, level map, medium
   check, settle + dwell, shaded tags, chart rules, worst-of picture, `band`
   event rows. Air-quality type rules move off cluster 91. Starter Ranges (§9).
   **2e — stitched kits as one service, done NEXT, before 2c** (decided
   2026-10-07): the kit as a virtual service (§5.5), calc host = service or
   kit (§5.1, `display_role` deleted), "Combine them?" from the calc picker,
   and the parked chip-tap Range picker (tap a chip to set its Range; "Range:
   None ▸" on chart titles for readings without one; the device page's Ranges
   card goes). The picker and the kit page are one surface, "the page that
   shows a host's readings", so they are built once. Order after it: 2c, 2d,
   3, 4, 5. ✅ Steps 1–4 `ae70eb7` (migrations 3040, 3041); steps 5 ("Combine
   into a kit" on the calc card) and 6 (pickerRange.jsx: a chip, or the
   chart's "Range: … ›" line for a reading with no chip, opens one sheet; the
   Ranges card is gone) built after `b2307dc`.
   **2c built**: each band edge a dashed rule (converted from the Range's unit
   by shared/Ranges.js fromRangeUnit), each band named at the right of its
   visible stretch; the scale widens to the nearest edge above and below the
   data, at most one data-span out.
3. **Time ranges.** Timed state, edge timers, boot/late recovery, live counter.
   ✅ Built 2026-10-15 (migration 3044, §6.3). Measured first on the remote Pi:
   3 hold sources, all one watch timing a door's Open; 0 numeric — so §11's
   "no converter" applies when Phase 4 lands.
4. **Watches move onto bands.** Band sources, reminders, deletion of hold +
   numeric comparisons, conversion (§11). One step, because removing hold first
   would strand those watches. ✅ Built 2026-10-16 (migration 3046, §7).
5. **Swing, and the condensation margin** (possible once 2e exists: its
   surface probe is almost always a different device from the air sensor, so
   it is hosted on a kit, §5.1).
6. *Optional:* routine Ifs may test a band.

**After Ranges:** the rest of the device-systems project — guarded composed
commands (garage), composite identity (door + lock), fan-in.

---

## 13. Open decisions

1. **Name.** ★ *Range*.
2. **Routine Ifs and safety interlocks.** ★ Ifs may *also* test a band (phase
   6). Interlocks keep raw comparisons **permanently**: a safety guard must not
   loosen because someone edited a shared Range.
3. **CO₂ upper steps.** ★ The six-band starter with the 800/1400 conventions
   labelled. Alternative: only the official 1000/2000/5000 lines, four bands.
4. **How far past the line.** **Settled 2026-10-07:** the tag shows the value
   and the shade, **no band word**; the worst band's word shows under the
   picture (§1.5). No "+440 over Good" figure.
5. ~~House risks in the picture.~~ **Settled 2026-10-06:** every Range on the
   host counts; images map to levels once, on the device type. Whether a
   reading counts is decided by attaching a Range to it.
6. **Tags on a card.** **Settled 2026-10-07:** every tag, wrapping, on the card
   and the service page — tried first and reviewed on first look. Ties for the
   worst word name the reading ("CO₂ · Poor").
7. **Dark red twice** (tag shade and the severity-3 card edge). ★ Accept; review
   on first look.
8. **Defaults by device type** (every new air-quality sensor wears the starter
   Ranges automatically). ★ Not in v1; per-reading attach with bulk-add.
9. **Starter Ranges.** ★ Seed §9 as ordinary, editable, unattached Ranges.
10. **Swing periods.** ★ Fixed choices: 6 h / 24 h / 7 d to start, kept as data
    (a dictionary table) so they can be changed later by a migration alone.
11. **Library location.** ★ Beside Curves.
12. **Group attachment** — ✅ **built 2026-10-16** (user decisions, all five
    as recommended). The GROUP wears the Range, stored against its reading
    `Group.<uuid>:<attr_id>` (the shape a group watch source uses), and every
    member inherits it LIVE: a member added later wears it, one taken out
    stops (`Range.groupChanged`, from `Group.addMember`/`removeMember`). A
    member's OWN Range for the same slot wins; its sheet names an inherited
    one "(from All Door Sensors)". A Range fits a group only when it fits
    every member — only the states all of them have (`Range.readingOf` on a
    group). Set from Group Settings › Readings (`GroupRangesSheet`, Range lines
    only — no picture, no calculated readings). The library counts a group as
    one wearer, "All Door Sensors (3)". No per-member opt-out: take it out of
    the group, or give it its own. The deleted group's attachments go with
    the cid sweep (`range_attach.value_cid` accepts `group`). This is what
    Phase 4's group watch sources will follow.
13. **Order.** ~~Ranges first, stitched kits after.~~ **Revised 2026-10-07:**
    the kit-as-one-service slice is phase **2e**, next, because the calc host
    rule (service or kit, never device) cannot tighten without it, and the
    chip-tap Range picker and the kit page are one surface. The rest of the
    device-systems project still follows Ranges.

---

## 14. What this is NOT

- **Not a notifier.** No Range or calculated reading tells anyone anything.
- **Not severity.** Level is not `node.importance` and does not paint the card
  edge.
- **Not liveness.** "No report in N hours" stays with HealthMonitor.
- **Not a replacement for `bat_low`.** That transform maps YoLink's battery %
  onto Matter's `BatReplacementNeeded`. It is protocol translation, not a user
  threshold.
- **Not the thermometer-style gauge.** That direction was dropped by decision.

---

## 15. Sources

- [Air quality index (Wikipedia), US EPA breakpoint table](https://en.wikipedia.org/wiki/Air_quality_index)
- [EPA PM NAAQS / AQI fact sheet (2024)](https://www.epa.gov/system/files/documents/2024-02/pm-naaqs-air-quality-index-fact-sheet.pdf)
- [IQAir: 2024 update to the US AQI](https://www.iqair.com/us/support/knowledge-base/KA-05074-US)
- [Umweltbundesamt: TVOC levels](https://umweltbundesamt.de/sites/default/files/medien/4031/bilder/dateien/tvoc_level_20210728_en.pdf)
- [LGL Bayern: TVOC concept](https://www.lgl.bayern.de/gesundheit/umweltbezogener_gesundheitsschutz/chemische_umweltfaktoren/beurteilung_tvoc_konzept.htm)
- [Umweltbundesamt: CO₂ guide values (2008)](https://www.bigdata.fh-aachen.de/wp-content/uploads/2022/11/kohlendioxid_2008.pdf)
- [Atmotube: CO₂ (ASHRAE 62.1 sets no limit; OSHA 5000 ppm)](https://atmotube.com/blog/how-much-co2-is-dangerous)
- [WHO guidelines for indoor air quality: selected pollutants](https://www.who.int/publications/i/item/9789289002134)
