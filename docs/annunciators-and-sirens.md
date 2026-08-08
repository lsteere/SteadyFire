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
| `sound_library` has **zero rows**; the built-ins resolve by path, beside the library | live DB, `Notification.js:479` |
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

**Phase 4 — SpeakerHub.** The second implementation, and the test of whether the
cluster is honest rather than a wrapper around `aplay`. Needs one new
`_PARAM_BUILDERS` entry in `YoLink.js` (Play's params are computed from several
args). Two things to get right: canonical `Repeat: 1` maps to YoLink `repeat: 0`,
and the SpeakerHub never reports whether it is sounding, so its OnOff is inferred
from what we last told it to do.

**Phase 5 — UI.** Minimal card: sounding / silent, with Stop while it sounds. No
routine editor changes. New strings in `en.json` only.

**Phase 6 — Alerts delegate audio.** `alert_action` gains an annunciator target.
Conservative migration: existing audio actions map to the default annunciator, and
if none resolves the direct path stays as a fallback so nobody goes silent. The
acceptance test is the intruder routine — it should end up as four steps and one
alert instead of three throwaway alerts.

**Phase 7 — Device settings.** `SpeakerHub.setOption` (volume / mute /
enableBeep) is the first *documented* customer for an adapter-owned settings
surface. The Siren's `soundLevel` / `alarmDuation` join only if a probe finds a
setter.

---

## 4. Risks

| Risk | Phase |
|---|---|
| A node with no protocol behind it — SyncService, HealthMonitor and the disable inventory all assume real, pingable devices | 3 |
| The audio migration leaves someone silently silent | 6 |
| Mixed-member groups: one command, one params object, three device kinds | 3, 4 |
| Inferred state drifts — the SpeakerHub cannot report that it is sounding | 4 |
| A headless install showing a phantom annunciator that does nothing | 3 |

---

## 5. Open questions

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

**5.3 Does the SpeakerHub have a stop?** `setOption mute:true` is the candidate.
If nothing works, `Stop` is simply not declared for that endpoint type — a button
that silently does nothing is worse than an absent one.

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

---

## 6. Follow-up: `priority`, `is_emergency` and severity are the same idea

`shared/Severity.js` states that severity is derived and never stored. That is
already not enforced: `alert_.priority` stores `normal` | `urgent`, and
`alert_.is_emergency` stores a boolean beside it — so an alert carries **two**
stored urgency notions, which then shadow the derived `LEVEL` ladder of four.

Given that, storing an authored urgency in `routine_action.params` breaks no rule
that is currently held. **Decision: use the `LEVEL` words.**

The real cleanup — collapsing `priority` and `is_emergency` onto the `LEVEL`
vocabulary so the system has one word for one idea — is a separate piece of work
touching notification routing, and is deliberately not attempted here.
