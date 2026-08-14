# Annunciators and Sirens

Design record from 2026-08-07. Covers three things that turned out to be one
thing:

1. YoLink's **Siren** is unsupported — the device sits in the account and every
   sync skips it.
2. Every YoLink device is cloud-dependent, so a cut fiber silences the siren and
   blinds every sensor at the same instant. A **local siren on the Pi's speaker**
   is the only output that survives.
3. Making a routine play a sound today requires inventing a named **alert** per
   sound, which fills a list meant for reusable notification packages with
   throwaway entries.

The connecting decision: **everything that makes noise becomes a service**, so
one Group holds the YoLink siren, the YoLink SpeakerHub and the Pi speaker, and
one routine action reaches all three.

Written as decisions plus rationale. Open questions are marked and are genuinely
open — this is not a complete design.

---

## 1. What was verified

Read from the live DB, the source, or YoLink's published API — not assumed.

| Fact | Where |
|---|---|
| The Siren is already in the account and skipped every sync (`d88b4c0100093ec1`, type string exactly `Siren`) | live `system_log` |
| `SpeakerHub` (`d88b4c160400a443`), `Hub` and `SmartRemoter` are skipped too | live `system_log` |
| `Siren` documents exactly two methods; `setState` writes only `params.state.alarm` | doc.yosmart.com/docs/yolinkapi/Siren, re-fetched live 2026-08-07, last updated 10/27/2025 |
| `soundLevel` and `alarmDuation` are readable, with **no documented setter** | same |
| Nine different ad-hoc setter names exist across YoLink types (`setAttributes`, `setSettings`, `setDeviceAttributes`, `setOption`, `setProperties`, …) | cached API docs |
| `LockV2.setAttributes` documents `params.soundLevel` [0-3] — the same field the Siren reports | cached API docs |
| `SpeakerHub.playAudio` takes `tone` (4 fixed), `message` (TTS), `volume`, `repeat` (0-10); **no stop** | cached API docs |
| YoLink `repeat: 0` means *play once* | `SpeakerHub.playAudio` spec |
| `alarm.wav` is loopable by construction (continuous phase, edge fades); `chime.wav` is a two-strike bell | `server/sounds/README.md` |
| ↑ **no longer true of `chime.wav`** (2026-08-11): it was rebuilt as a single 2-second struck chime — one tap on a high bar and its ring. The two-strike bell it used to be was kept and is now `door_bell.wav`, which is what that sound always was | `server/sounds/synth.mjs` |
| ↑ **no longer true of `alarm.wav`** (2026-08-09, migration 2019): it was rebuilt as a one-second rising klaxon sweep and `is_loopable` is now 0. Nothing in the shipped library loops, so §2.3's rule stands with an empty left-hand side — Duration is offered by nothing until a sound that can hold a note is added | `server/sounds/synth.mjs` |
| `sound_library` has **zero rows**; the built-ins resolve by path, beside the library | live DB, `Notification.js:479` |
| ↑ **the table is gone** (2026-08-10, migration 2020) — the sounds directory is the library, `is_loopable` rides in the filename as `_loop`, and `level` is deleted along with the urgency→file ladder. See §2.9 | migration 2020 |
| `alert_action.sound_id` was declared with an FK to `sound_library` and **never used by a single one of the 37 rows**; 18 were `sound_type='chime'`, 7 `'tts'`, 12 neither | live DB, 2026-08-10 |
| Audio playback is one-shot: write PCM, end stdin, await close. No loop, no duration, no cancel, no handle | `Notification.js:1025` |
| The routine editor already renders typed command args generically | `Endpoint.js:193` → `_buildArgList` at `_shared.js:344` |
| `char_string`→text, `elapsed_s`→integer, `percent`→percent, enum→picklist all render today | `_ARG_PRIMITIVE_MAP`, `_shared.js:329` |
| Enum options come from `cluster_type_value_dict` — a **static** dictionary | `_shared.js:377` |
| `getArgHint(cluster_id, name)` is an existing adapter-supplied hook for per-protocol arg detail | `_shared.js:371` |
| `cluster_command_dict.suppress_routine` already controls which commands appear in routines | `_shared.js:408` |
| A routine `command` action targets a cluster cid with a command + params | `Routine.js:421` |
| `_executeCommandOnGroup` fans **the same command and params** to every member | `Routine.js:485` |
| Routine action types are `alert`, `command`, `delay`, `write_attribute` | live `routine_action` |
| `routine_action` already has `delay_ms` and a `delay` action type | live schema |
| `LEVEL` = NOMINAL / NOTICE / SERIOUS / EMERGENCY, numeric and comparable | `shared/Severity.js:51` |
| `RESPONSE` (Ignore/Show/Notify/Wake) explicitly promises **nothing** about sounds | `shared/Severity.js:85` |
| `yolink` is already an *alerting* HealthMonitor subsystem | `HealthMonitor.js:87` |
| `ADAPTER_DISCONNECTED` is broadcast to clients; **nothing on the server subscribes** | grep over `server/` |
| Private endpoint type ids in use: 61006 GarageDoor, 61007 Valve. 61008 is free | live `endpoint_type_dict` |
| Matter's **Speaker** device type (0x0022) requires Identify, On/Off, **LevelControl**, Descriptor — no media cluster | live `endpoint_type_cluster_dict`, added 2026-08-08 |
| **MediaPlayback** (0x0506) is a content transport — StartTime, Duration, SampledPosition, PlaybackSpeed, audio/text tracks — and ships on BasicVideoPlayer beside Channel/MediaInput/KeypadInput. `Pause` is mandatory | same |
| Matter defines no siren or annunciator device type; SmokeCOAlarm / RefrigeratorAlarm / DishwasherAlarm are alarm **states** a sensor expresses, not outputs | same |
| Every command lister filters on exactly one thing — `required_feature` against the cluster's live FeatureMap | `Endpoint.js:178`, `Node.js:295`, `Group.js:38`, `Routine.js:241,349`, `DeviceService.js:643` |
| `cluster_bit_dict` held **Matter rows only**; `active_features` is derived from attribute 65532 | live DB, `SyncService.js:1378` |
| IPCamera documents `volume [0-5]`, LockV2 `soundLevel [0-3]`; `SpeakerHub.playAudio` volume has **no documented range** | cached API docs |
| The SpeakerHub **has been sounded on real hardware** — Alert, Warn and Emergency tones all played, 2026-08-09 03:07–03:09 | live `system_log`, `YoLink.sendClusterCommand` |
| The hub answers `020104 Device is busy, try again later` when asked to play again too soon after a play | same, 03:07:08 |
| YoLink emitted attribute **65532 with no `attribute_dict` row** — six `MISSING_DATA` lines per boot since migration 2013; feature gating worked anyway on the raw-value fallback | live `system_log`, `SyncService.js:1378` |
| The universal cluster-0 attribute fan-out was **hardcoded to Matter** | `Dictionaries.js`, before migration 2017 |

---

## 2. The model

### 2.1 Everything that makes noise is a service with On/Off

Cluster 6 carries the state, and the state means **currently sounding**. That is
what makes a siren and a speaker interchangeable: a mixed Group can only work if
every member answers the same command, and `_executeCommandOnGroup` sends one
command with one params object to all of them.

**Revised while building (migration 2012).** The plan gave annunciators a
*second*, private Annunciator cluster for `Play`/`Stop` alongside cluster 6.
Building it showed that second cluster would have to carry an invented attribute
purely to exist — a cluster with no attributes is never indexed, so it could
never receive a command — and that attribute would duplicate the only state an
annunciator has. So **On/Off carries all of it**: `Play` is a command on cluster
6, and **Off is Stop**. The dictionaries are keyed by protocol, so adding a
command to cluster 6 for `Local` says nothing about Matter's On/Off and cannot
leak into it.

`On` is `Play` with everything defaulted — one behaviour with two spellings,
rather than two that have to be kept in agreement.

### 2.2 The sound argument is an URGENCY, not a file

> **SUPERSEDED for `Local` on 2026-08-10 — migration 2020.** A Pi annunciator now
> names the **file** it plays, chosen from the sounds directory. This section
> still holds in full for the SpeakerHub, which is where the reasoning below
> actually bites, and it is the reason the two adapters now declare *different*
> arguments. Read §2.9 for what changed and why it did not break the group case.

A per-endpoint file picklist cannot survive a group action: the Pi's option is
`alarm.wav`, the SpeakerHub's is `"Emergency"`, and one params object cannot
satisfy both. So the canonical argument names **what kind of noise this is**, and
each annunciator maps that to its own tone or file.

Vocabulary is `LEVEL` from `shared/Severity.js` — NOMINAL / NOTICE / SERIOUS /
EMERGENCY. YoLink's four tones (Tip / Warn / Alert / Emergency) map onto it
almost exactly, and coining a parallel set would be inventing synonyms for words
the product already owns.

**Consequence:** because urgency is a plain static enum, the existing arg editor
renders it with no client work. The endpoint-sourced picklist — an argument whose
options come from the adapter rather than a static enum — is **not needed for the
MVP**. It becomes the single-device override for "play this exact file", deferred
until something wants it. (It remains a good idea on its own: the same mechanism
would later serve "pick a Curve", "pick a Mode", "pick a Routine".)

### 2.3 Duration belongs to loopable sounds; everything else repeats

Loopability is a property of the **sound**, not of the command. A siren loops and
takes a duration; a chime plays N times, default 1.

This dissolves what looked like a Pi-vs-SpeakerHub mismatch. The SpeakerHub's
four tones are one-shot notification tones, so Duration never appears on a
SpeakerHub and its 0-10 repeat cap stops being a limitation. It was never a
mismatch between devices — it was a difference between kinds of sound.

`sound_library` therefore gains `is_loopable`. The two built-ins are already
exactly one of each.

### 2.4 The YoLink Siren is not an annunciator

It plays one noise. It stays cluster 6 On/Off with no sound picker and no repeat,
and its duration lives device-side in `alarmDuation`. This is consistent with
2.3 rather than an exception to it.

### 2.5 Duration and stop need no new concept

- A routine already expresses it: On → `delay` → Off.
- A manual tap wants the existing user-override **timer** — built, on/off-only,
  which is exactly this shape.

No `duration_seconds` column anywhere.

### 2.6 Two intents, one mechanism

A **command** is an act on a device: sound this, here, now, unconditionally. No
targeting, no quiet hours, no severity.

An **alert** is a reusable package about telling people: who, which channels,
what severity, quiet hours, plus the `system_key` ones the server fires by name.

The difference is real, not cosmetic. A routine that sounds a siren at 3am must
not be muted by quiet hours; an alert that speaks a reminder at 3am must be.
Policy belongs to the alert even though the mechanism is shared.

**The clunkiness this fixes:** today the *only* path to sound is the policy path,
so playing three sounds in one routine means inventing three notification
packages. The device path does not add a second way — it lets alerts go back to
being only what they should be.

**Decided:** alerts will delegate their audio to annunciators. One player owns the
speaker; the alert's audio action becomes a caller of it. Sequenced last, with a
fallback, because that path is load-bearing (audio-first when the network is
down).

### 2.7 Arbitration

One queue per output. Emergency preempts. Everything else queues. Stop always
wins.

### 2.8 The routine editor gains nothing

No new action type. You pick an annunciator the way you pick a light, and choose
`Play`. This is the strongest answer to "will the waters get muddied": nothing new
appears in the UI at all.

### 2.9 A Pi annunciator names the file — and the directory is the library

*Added 2026-08-10, migration 2020. Supersedes §2.2 for `Local` only.*

**What changed.** `Local`'s Play argument is `Sound`, a picklist of the `.wav`
files in `sounds_dir`. The `sound_library` table is gone, and with it the
`level` column and the urgency→file ladder (`_soundForLevel`).

**Why §2.2's objection stopped applying.** It was never wrong — it is still the
reason the SpeakerHub keeps `Urgency`. What changed is the realisation that the
two adapters do not have to declare the *same* argument for a group to work. A
group sends one params object; the hub finds no `Urgency` in one carrying a
`Sound`, reads the default rung, and sounds its own tone while the Pi plays the
named file. The graceful case needs a **default tone**, not a four-rung mapping,
and the hub already had one.

**Why the table went.** Its foreign key is the argument against it:
`alert_action.sound_id REFERENCES sound_library(sound_id) ON DELETE SET NULL`
protected against a library *row* vanishing — a hand-edit of the database — while
the failure that actually happens, someone deleting the *file*, passed straight
through. It guarded the impossible case and permitted the real one. Everything
else it held is derivable from the filename. Checked before deleting: 37
`alert_action` rows, **not one** had ever used `sound_id`.

**Loopability rides in the filename** (`siren_loop.wav`), so the fact travels with
the file when it is copied or backed up. The cost was accepted explicitly:
renaming `siren_loop.wav` breaks stored references *and* silently stops the
looping. It is the only filename rule in the system and nothing else may add one.
Note it reproduces the post-2019 truth exactly — neither shipped sound loops —
with no data migration for loopability at all.

**What this gives up, on purpose.** Urgency was a property of the *occasion*, not
of the waveform — the same klaxon is a smoke alarm at 3am and a doorbell test at
noon — so it stopped being something a user types per action. Consequence:
**nothing preempts any more.** Everything queues at SERIOUS and `preempts` is
live code with no caller that can reach EMERGENCY. `playParts` keeps a `level`
parameter as the seam an alert's own `priority` will come through — the §6
cleanup — and until that lands this is a real, recorded loss, not an oversight.

**Unchanged:** the YoLink SpeakerHub (four tones, `Urgency`, no filesystem) and
the YoLink Siren (one noise, no argument at all).

---

## 3. Phases

**Phase 0 — YoLink Siren.** `types/Siren.json` + migration 2010 seeding endpoint
type 61008 with clusters 6/47/54. No code changes to `YoLink.js`. Independent of
every other phase and of every open question below.

**Phase 1 — Extract the audio player.** `_playWav` and the Piper path move to
`AudioPlayer.js` unchanged, with Notification.js as a caller — a pure refactor, so
the load-bearing path is touched safely. Then add loop-to-deadline, repeat,
per-output queue, and cancel. Pure conversions go in `shared/` so they are
testable; `server/` is outside the test scope.

**Phase 2 — `sound_library` becomes the single source of sounds.** Add
`is_loopable`; seed the two built-ins as rows; the `chime`/`alarm` shorthand
resolves through the library instead of beside it.

**Phase 3 — Local adapter + annunciator service.** `classes/protocol/Local.js`:
fabric = this host, one node = the Pi, one endpoint per configured audio device,
and **no endpoints when there is no audio device** (no phantom siren on a headless
box). Always online — the "device" is the process, so `pingNode` is true by
construction. Migration 2012 seeds cluster 6, `Play`, the arg rows and the
urgency enum values.

**Named `Local`, not `Host`.** `App.Host` is already the privileged-command file
(reboot/shutdown), and adapter routing resolves `this.app[Endpoint.protocol]` —
so the protocol string *is* the App property name, and `Host` was not available
to take. Cids read `Local.host.server.<output>`.

**Endpoint ids are a frozen hash of the output's config id**, not its position in
`audio_devices`. Numbering by position means deleting one entry renumbers the
rest, so an operator editing config.json — a file that never mentions cids —
would silently re-aim every routine at a different speaker. See
`outputEndpointId` in `shared/Audio.js` and its golden-value test.

**Phase 4 — SpeakerHub. BUILT** (`types/SpeakerHub.json` + migration 2013 +
`_PARAM_BUILDERS.speaker_audio`). The second implementation, and the test of
whether the cluster is honest rather than a wrapper around `aplay`. It passed:
same cluster, same command, same urgency ladder, a different box making the noise.

Four things the plan did not anticipate:

**Matter was asked about the cluster, and agreed.** Its Speaker device type
(0x0022) is Identify + On/Off + **LevelControl** + Descriptor. MediaPlayback is a
content transport for video players — a playhead, a speed, track lists, and a
mandatory `Pause` — and an annunciator has none of that. So cluster 6 stands, and
the one thing Matter puts elsewhere is **volume**, which is why it is not a Play
argument here (below).

**A command is keyed by protocol and cluster, not by service type.** Adding Play
to YoLink's cluster 6 offered it on the Siren, Outlet, Dimmer, valve and garage
door as well. The gate is `required_feature` — the one filter every lister
already applies — so migration 2013 splits cluster 6 into `SW` (a switch: On, Off,
Toggle all mean something) and `ANN` (an annunciator: it can be told to make a
noise). **`SW` is the default, declared nowhere**: `YoLink.ONOFF_FEATURES_DEFAULT`
gives it to every cluster-6 endpoint, so the five existing definitions are
untouched and a forgotten line leaves a valve *with* its Off button rather than
silently taking it away. The adapter synthesizes the FeatureMap from the
definition's `features`, exactly as it synthesizes the rest of the tree.

**Not declaring `SW` is how the hub says it cannot be stopped.** YoLink documents
no stop, so `Off` and `Toggle` simply do not appear on a SpeakerHub — §5.3 stays
open, and until it closes there is no dead button.

**No Volume argument.** `playAudio` takes one with no documented range, and
YoLink's other scales run 0-3 and 0-5, so a percent could ask for 50 and get
maximum. Omitting it uses the hub's own global volume — the documented default,
and the only reading that cannot surprise a sleeping house. Volume arrives in
Phase 7 as LevelControl, where Matter puts it, with MinLevel/MaxLevel to state
the real scale.

Two things the plan did call, and both held: the canonical `Repeat` and YoLink's
`repeat` mean the same thing, and the hub
never reports whether it is sounding — so its OnOff is inferred from what we last
told it to do, `true` when the send is acked and `false` after
plays × `SPEAKER_TONE_MS`. (It took migration 2018 to make the first of those
true: the canonical field counted *plays* until then, so the adapter subtracted
one at its own edge. `Repeat` now counts repeats exactly as YoLink's does — `0`
sounds it once — which is both the honest reading of the word and the only one
that gives "just once" a spelling. `test/YoLink.test.js` pins the direction.)
That estimate is deliberately generous and can never
stick ON. Attributes marked `inferred` in a definition are skipped by
`_emitState` and `readEndpointState`, so a device report carrying no such field
cannot cancel a play we are still counting down.

**Phase 5 — UI. CLOSED 2026-08-13. There is no annunciator card, and that is
the answer.** The generic service card already renders sounding / silent and the
derived state buttons; every defect below was it telling the truth badly, not a
missing card. A purpose-built card was considered and declined — it would have
re-expressed what the generic one says, for one device type.

The last defect was the fifth of the same family, and it is worth reading as
one: **the button was disabled in the state it produces.** True for a lock,
false for a speaker — Play at a sounding speaker is another sound, which the
catalog already knew (`is_repeatable`, migration 2016, added when
`processClusterCommand` was dropping exactly that command as `already_in_state`).
The control never asked. So the SpeakerHub — one state, no Stop — greyed out its
only button the moment it sounded, and the one device that cannot be given a
Stop could not be re-sounded either. `getStateCommandsByAttribute` now carries
`is_repeatable` and `stateCommandPressable` states the rule once.

**Started early, because the hub going live exposed four defects rather than
missing features.** The first three are the same shape: a control was derived
from what an attribute IS — its facets, its count of states — and never asked
what could be DONE to it.

1. **A power switch was offered to something that cannot be switched off.**
   `pickToggleAttr` selected on facets alone (user-interactive, boolean,
   mapped), so the SpeakerHub — a real OnOff attribute with no stop — got a
   switch that turned it on and then threw `unsupported command Off` on the
   press meant to turn it off. It now also requires the attribute's
   `state_commands` to reach more than one distinct state. ⚠ An ABSENT
   `state_commands` KEEPS the switch: the list is derived only for a service's
   primary cluster, so reading absence as one-directional would strip the power
   button off every type with no `primary_cluster_id` seeded.
2. **Two buttons that did the same thing.** The state control offers the STATES
   a service can be put in, so two commands reaching one state are one button —
   and an annunciator has exactly that, since On and Play both sound it. The
   more SPECIFIC command wins: feature-gated over generic, ties to the higher
   command id. The hub's button reads "Play"; a light's still reads On/Off.
3. **A one-state service lost its only button.** Collapsing On and Play into one
   button (defect 2) left the SpeakerHub with exactly one state — and
   `pickStateCommandAttr` asked for *more than one*, a rule inherited from the
   lock that introduced it. The switch was correctly withheld and the state
   control now declined too, so the hub had no control at all. It is the EMPTY
   list, not the short one, that means there is nothing a person can do.
4. **A mapped attribute with no map.** Migration 2012 declared the Local
   annunciator's OnOff as `value_category = 'mapped'` and seeded no
   `cluster_adapter_dict` rows, so every sync logged `MISSING_DATA` twice and
   `_resolveMapped` fell through to the raw value — displaying the word "true",
   and returning `hot_value` and `is_active` as NULL. **`is_active` is the
   logical on/off the entire client switches on**, so a speaker could sound the
   house and still draw itself silent. Migration 2014 seeds the two rows YoLink
   already had. ★ Declaring an attribute mapped is a promise that its rows
   exist; nothing checks it, and the failure is silent everywhere but the log.

Also landed: a service's label can borrow a name the protocol already has
(`ProtocolAdapter.getServiceName`, shipped as `provided_name`, rendered as
`Type (Provided)`). Two speakers on one host are both an Annunciator with no
location, so they were separated only by an ordinal off a cid hash —
"Annunciator 1" and "Annunciator 2". They now read "Annunciator (Pi USB Audio)"
and "Annunciator (Monitor hdmi audio)". It is read live and stored NOWHERE:
`device_service.name` is user data and stays NULL until a human types one.

**Phase 6 — Alerts delegate audio. BUILT** (`_annunciatorFor` /
`_sendViaAnnunciator` + `ORIGIN.ALERT` + migration 2016). An alert's audio now
goes through the annunciator service instead of opening the sound device behind
its back, so the speaker's own OnOff says it is sounding, a Stop reaches it, and
the play takes its turn in the output's queue.

**No migration of alert rows at all.** The plan said existing audio actions would
be mapped to the default annunciator; they are **derived** instead. An audio
action already names its output (`audio_device_id`, else
`config.default_audio_device`) and the Local adapter derives each speaker's
endpoint from that same id — so the annunciator is a calculation, not a column to
fill in and get wrong. The fallback stayed exactly as planned: no Local adapter,
a raw ALSA override, no resolvable output, or an output not yet synced into a
service, and the direct path runs unchanged. **Every one of those must stay
audible** — this is the phase that can quietly silence a house.

> **⚠ SUPERSEDED 2026-08-14 (migration 2031) — `audio_device_id` is gone.**
> Deriving beat migrating right up until migration 2023 gave an alert a second
> way to say the same thing, and then the editor was showing two fields for one
> question. `audio_device_id` could only ever name a Pi output — never a
> SpeakerHub, never a group — and reached it by computing the very cid
> `target_cid` now holds. A boot-time reconcile wrote that cid onto each row
> (code, not SQL: the conversion is `outputEndpointId`, a hash inside the Local
> adapter, and migrations run before any adapter exists), then 2031 dropped the
> column. **One field names the speaker; the configured default is the only
> derivation left.** The `alsa_override` limb of the fallback described above was
> never real — it reads a column `alert_action` never had — and went with it.

Three things the plan did not anticipate, all found by building it:

**The Pi speaker could not speak.** Both protocols declare a `Message` argument
on Play; the SpeakerHub passes it to `playAudio.message` and Local built it into
the job as `message`, which nothing read. Every audio action in the live database
is `sound_type: 'tts'` with no sound, so delegating would have silenced all eight
— the exact risk in the table below. Fixed first, as its own commit.

**An urgency and a message are independent** (`playParts`). A message alone
speaks; if a message implied a sound, those eight alerts would each get a siren
in front of them. Consequently urgency is sent only when the action names a
sound, and the cost is stated rather than hidden: **a spoken alert arbitrates at
the default rung**, so an emergency that only speaks will not preempt a lesser
sound. Giving an alert a real urgency is the §6 cleanup, not a guess made here.

**A Play at a speaker that was already sounding was DROPPED.**
`processClusterCommand` skips a command when the service already reads the value
that command produces — right for a switch, silently wrong for an act. Play
declares result `static` → On because that is honestly what it leaves behind, so
the short-circuit answered "already_in_state" and never called the adapter: the
per-output queue §2.7 promises could not be reached. Migration 2016 adds
`cluster_command_dict.is_repeatable`, stated per command rather than derived — "a
static command that takes arguments cannot be judged by its state alone" is right
for Play and wrong for a LockDoor that takes a PIN.

**`ORIGIN.ALERT`, deliberately not an autonomous origin.** The user override
exists so routine control does not fight a user over a service's ongoing state.
An alert is not control of a device; it is the system telling someone what they
asked to be told, and it reaches them through one. Suppressing it would mean
whoever once silenced a speaker never hears the smoke alarm.

Still open in this phase: an explicit annunciator target on `alert_action`, which
is what would let an alert sound a **SpeakerHub** or a whole Group rather than
only a local output. The acceptance test also remains — the intruder routine is
still five steps with three alert actions (two of them the same alert twice), and
collapsing it is the user's edit to make, not a rewrite of their data.

**Phase 7 — Device settings. CLOSED 2026-08-13, not built — the question was
already answered.** Volume was the whole content of this phase, and volume
already had two spellings that work: a per-Play `Volume` argument (percent,
rendered as a slider) and `config.default_volume` beneath it. A routine that
wants a quiet 3am announcement sets the argument; nothing needed a second way
to say it, and a LevelControl attribute would have been a third. The
`SpeakerHub.setOption` half went with the §5 probes below — YoLink stays at
basic functionality by the user's call.

---

## 4. Risks

| Risk | Phase |
|---|---|
| A node with no protocol behind it — SyncService, HealthMonitor and the disable inventory all assume real, pingable devices | 3 |
| ~~The audio migration leaves someone silently silent~~ — it nearly did, twice: a speaker that could not speak, and a Play dropped as redundant. There is no migration of alert rows at all now, and the direct path remains the fallback | 6 |
| Mixed-member groups: one command, one params object, three device kinds | 3, 4 |
| Inferred state drifts — the SpeakerHub cannot report that it is sounding | 4 |
| A headless install showing a phantom annunciator that does nothing | 3 |

---

## 5. Open questions

> **✖ CLOSED 2026-08-13 — 5.1, 5.2, 5.3 and 5.4 are DECLINED, not pending.**
> The user's call: "basic functionality is fine for now for YoLink." So the
> Siren keeps On/Off/Toggle and gains no setter probe (5.1); the SpeakerHub
> keeps `ANN` only and **permanently has no Stop** (5.3) — which is now a
> designed-for end state rather than a placeholder; custom audio on the hub is
> dead because it requires uploading the file to YoLink's server first (5.2);
> and D2D verification leaves this design (5.4). The Siren/hub `Play` fork is
> declined with them, and carries two accepted consequences: the Siren never
> appears in the alert speaker picker, and a mixed Group of siren + Pi speakers
> cannot be sounded by one action. Read the rest of this section as history.


**5.1 Does the Siren accept undocumented settings?** The docs show no setter for
`soundLevel` / `alarmDuation`, but nine ad-hoc setter names exist across other
types and `Siren.setState` takes an *object* with one documented key. Probe order,
on real hardware, all non-destructive: `setState` with
`params.state = {alarm:false, soundLevel, alarmDuation}` (silent — `alarm:false`
is a no-op), then `setAttributes`, `setSettings`, `setDeviceAttributes`,
`setOption`. Confirm via the MQTT report, not the HTTP reply.

**5.2 Can the SpeakerHub play custom audio?** The user reports it can; the docs
show only four tones plus TTS. Same probe approach. Not designed around until
observed.

**5.3 Does the SpeakerHub have a stop?** Resolved for now the conservative way:
the hub declares only `ANN`, so `Off` and `Toggle` are not offered on it at all —
a button that silently does nothing is worse than an absent one. Reopening it is
one word in `SpeakerHub.json` (`"features": ["ANN", "SW"]`) plus an `Off` entry,
the moment a probe finds a real stop. The probe set, in order, all silent:

1. `playAudio` with `repeat: 0` and no `tone`/`message` — if a play request
   replaces the one in progress, this stops it and makes no noise of its own.
2. Guessed method names (`SpeakerHub.stopAudio`, `.stop`, `.setState`). An
   unknown method returns an error code and does nothing, so guessing costs
   nothing — YoLink already carries nine ad-hoc setter names across its types.
3. `setOption {mute:true}`. ⚠ Not a stop but a **persistent setting** — if it is
   used, the unmute must not depend on this process still being alive, or a
   restart mid-alarm leaves the hub permanently silent. That is a worse failure
   than not stopping, so this candidate ranks last despite being the documented one.

**5.7 Should an annunciator's states be named for sound? RESOLVED — yes**
(migration 2015). "Sounding" / "Silent" says more than On / Off, and the
mechanism is an endpoint-type override row in `cluster_adapter_dict`, exactly as
the valve reads Open/Closed.

**All three noisemakers at once**, including the Siren. §2.4 says the Siren is
not an annunciator, but that is a statement about its *commands*; its state is
the same state, and members of a mixed Group that disagreed about the word for
sounding would be worse off than sharing the generic one.

**The word is display; `is_active` is not.** It is derived from `inbound_value`,
never from `internal_value`, so renaming a state cannot change what the state
means — which is what keeps a sounding speaker's own card lit. That is defect 4's
failure shape, and `test/ValueResolver.test.js` now pins it.

**The confirmation path was traced first, and the gap was real** — not a hazard waiting
for this migration but a live defect on the garage door and the valve.
`resolveCommandExpectedValue` read the generic rows only, so a commanded garage
door stored `Open` and expected `On`: the already-in-state short-circuit could
never fire, an opt-in state verification could only time out, and the state
buttons could never show which state the service was in. The valve looked fine
because it renders a power switch, which reads `is_active` and never touches the
expected value.

Fixed at the root rather than worked around: `Dictionaries.adapterValues()` is
now the one place the override-over-generic fallback is written, and both halves
of that comparison — the resolver turning a report into a state, the command
layer working out where a command lands — read it.

**5.8 What does "Device is busy" mean, and how long does it last?** The hub
answered `020104 Device is busy, try again later` to a play sent shortly after
another (2026-08-09 03:07:08), then accepted every play from 03:07:46 on. So the
hub has *some* notion of being occupied — which is interesting for §5.3, because
a device that knows it is busy may well know how to stop. It is not yet known
whether the window is the length of the tone, a fixed cooldown, or a general
YoLink rate limit; the timestamps in `system_log` are the cheapest place to find
out, since the plays are already recorded. Worth knowing before an alert and a
routine can both aim at the hub: our own queue paces one output, and this is a
second pacing rule underneath it that we do not model.

**5.6 What scale is the SpeakerHub's volume?** `playAudio` and `setOption` both
take an Integer with no stated range. `getState` reports `options.volume`, so the
first sync after this ships will show a real value from a device the user has set
by hand — the cheapest constraint available, and silent. Needed before volume
becomes LevelControl in Phase 7.

**5.4 Is the Siren a valid D2D target?** Device-to-device linking is the only
thing that fires a YoLink siren during a cloud outage. It is configured in the
YoLink app, invisible to us (no report reaches us without the cloud), and dumb
(fixed pairs, no modes or conditions). Verification is an app-and-hardware
exercise, not a documentation one. See `project_yolink_d2d_selftest`.

**5.5 Nothing on the server reacts to an adapter going down.** `HealthMonitor`
announces it, but no routine or watch understands that its trigger source is
unavailable. A security routine that silently cannot fire is worse than one that
was never written, because it is believed in. Out of scope here; recorded because
this design is where it became visible.

**5.9 An annunciator that cannot sound still reads as online.** Two separate
gaps, reported by the user 2026-08-11.

*It is not in the system monitor.* `HealthMonitor.SUBSYSTEMS` lists seven keys —
network, database, bluetooth, matter, border_router, yolink, email — and none of
them is local audio. The status strip therefore has no dot for the one output
this whole design rests on: the speaker that still sounds when the fiber is cut.
Every cloud-bound thing beside it is monitored.

*Liveness is a NODE fact, and an annunciator's availability is an OUTPUT fact.*
`Local.pingNode()` returns true for the host by construction, and its comment is
right about why — "a missing sound card is not an offline NODE; it is an output
that fails when played, and marking the whole machine offline for it would hide
the machine's other speakers along with it." But the second half of that sentence
was never built. `_loadOutputs()` reads `config.audio_devices` and nothing else,
so an endpoint exists because the config names it, not because the hardware
answers. Unplug a USB speaker and its service card stays online, stays in the
picker, and stays selectable for an intruder routine, until a config patch or a
restart. `getNodeList()` already refuses to show a host with *no* audio devices
on exactly this reasoning — "silence has to look like absence, not like
readiness" — but that rule was only ever applied to a box configured with none,
never to an output that vanished after boot.

*The probe already exists.* `SYSTEM_APLAY_ENUMERATE` in
`client/command/SystemConfig.js` parses `aplay -l` into `hw:N,M`, the same string
`config.audio_devices[].alsa_device` holds. Presence is a membership test against
that list. It lives in a client command handler, so it would need to move
somewhere the adapter and HealthMonitor can both reach before either can use it.

*The fork, which is the user's call.* A `local` subsystem dot is per-HOST, and a
host can have three speakers — so a dot can only ever say "something is missing"
and not which. Endpoint-level availability is the honest answer, but the system
has no such concept today: `node.status` is the only liveness field there is, and
`enabled` beside it is user intent, not reachability (see `shared/Broken.js`,
which is the rule for how Offline / Broken / Disabled are told apart). Adding
per-endpoint reachability is a core-model change that reaches well past
annunciators, which is why it is recorded here rather than assumed.

The SpeakerHub half is different and smaller: node-level liveness genuinely
applies to it, and YoLink's `pingNode` works. What it lacks is a *prompt* — an
online→offline transition is noticed at sync time or by the post-sync
verification pass, so a hub that dies quietly between syncs reads online until
the next one.

---

## 6. Follow-up: `priority`, `is_emergency` and severity are the same idea

`shared/Severity.js` states that severity is derived and never stored. That is
already not enforced: `alert_.priority` stores `normal` | `urgent`, and
`alert_.is_emergency` stores a boolean beside it — so an alert carries **two**
stored urgency notions, which then shadow the derived `LEVEL` ladder of four.

Given that, storing an authored urgency in `routine_action.params` breaks no rule
that is currently held. **Decision: use the `LEVEL` words.**

**DONE 2026-08-13 — migration 2030.** `alert_.priority` and
`alert_.is_emergency` are one `alert_.level` holding a LEVEL;
`notification_pref.min_priority` and `notification_log.priority` came with it,
because the first was compared against the alert's priority through a private
rank table (`_PRIORITY_RANK`, now deleted — LEVEL is numeric precisely so that
comparison can be `level >= min_level`) and the second stamped the same idea on
what was sent.

The drift was not hypothetical: on the live database "Speaker Unavailable"
(`local_audio.unreachable`) carried `priority: 'urgent'` with `is_emergency: 0`,
so it read urgent in the list and bypassed nothing. `is_emergency` was the fact
delivery actually read, so it is the one that survived the migration — behaviour
is unchanged for all 17 rows and only that alert's WORD moved, to the one that
was always true of it.

Two rungs are offered, which is what the editor always offered: SERIOUS (2)
respects quiet hours and prefs, EMERGENCY (3) overrides them.

★ **And this is what un-froze arbitration.** §2.7 promised that EMERGENCY
preempts, and since migration 2020 nothing could reach that rung — urgency had
stopped being a Play argument, so everything queued at SERIOUS. The seam left
for it (`playParts({level})`) is now fed by the alert's own level:
`_sendViaAnnunciator` sends `Urgency`, and `Local._buildJobs` passes it through.
It is sent for a SPOKEN alert too, unlike Sound — a sound in front of "Network
restored" would wake a house, but an emergency that only speaks must still
interrupt. Urgency remains what it became in 2020: not a thing a user types.
