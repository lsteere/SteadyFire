# Alert Delivery on an Unconfigured Server, and Disable Provenance

Design record for two entangled problems found on 2026-08-07:

1. A fresh install ships alerts whose only wake-capable channel is audio, on
   hardware with no audio output — and nothing anywhere says so.
2. Explaining *why* something is switched off has no home, because `enabled`
   records no actor.

Written as decisions plus rationale. Open questions are marked and are genuinely
open — do not treat this document as complete design.

---

## 1. What was verified

Everything in this section was read from the live DB or the source, not assumed.

| Fact | Where |
|---|---|
| All 15 seeded system alerts already carry an `app_notification` action | live `alert_` / `alert_action` |
| `app_notification` writes a `notification_log` row and broadcasts `NOTIFICATION_POSTED` — nothing else | `Notification.postAppNotification` |
| No Web Push anywhere in the tree (no `pushManager`, no VAPID, no `showNotification`) | grep over `client/`, `server/` |
| Audio dispatch with zero configured devices logs a WARN and writes **no outcome row at all** | `Notification.js:692-695` |
| `channelUnavailable` handles `email` and `sms`; audio always returns "available" | `shared/ChannelAvailability.js` |
| `HealthMonitor.SUBSYSTEMS` has `email`, has no `audio` | `HealthMonitor.js:81` |
| The System Monitor strip is on Home, opt-in, defaulting **on** for new accounts | `pageHome.jsx:599` |
| `REASON_FIX` already routes a broken row to a named Server Config card | `shared/Broken.js:79` |
| `alert_action.enabled` is already in the disable registry as Alert → Actions | `Disableable.js:302` |
| Ten `enabled` columns exist; **none** records who set it | live schema |
| `event_log` carries `initiated_by`, `target_cid`, `old_value`, `new_value`, `metadata`, `session_id`, `ip_address`, `parent_event_id` | live schema |
| `event_log` default retention is 90 days | `retention_policy` |
| `retention_policy` already exempts live rows from age-based purge (`retain-timer-active`, 36500 days, priority 10) | `retention_policy` |

**The consequence that matters:** because audio silently does nothing and email
is unconfigured, a fresh install delivers every alert through
`app_notification` alone — which reaches only clients that are already
connected with the app open. So **"Wake me" and "Notify me" are the same thing
on a new box**, and the system reports no fault while that is true.

---

## 2. Decisions

### D1 — Audio becomes a HealthMonitor subsystem

`{ key: 'audio', alerting: false }`, placed after `email` in `SUBSYSTEMS`
(the registry order is the strip's display order).

`_isAudioReady()` mirrors `_isEmailReady()` exactly:

```js
_isAudioReady() {
    const N = this.App.Notification;
    if (!N || N.channelUnavailable('audio')) return null;   // → not_configured
    return N.audioHealthy();
}
```

**`alerting: false` is not a style choice.** An alerting audio subsystem would
attempt to announce its own failure through the channel that just failed — the
same reason `database` is status-only. Announcement of an audio problem must
travel over something that is not audio.

**Health comes from real playback, never from a probe.** Copy the email rule
verbatim: `audioHealthy()` is `true` unless we hold positive evidence of
failure, set from `aplay` exit status recorded in `_sendToDevice`, `null` until
something has actually played. Do **not** poll — a test tone every 30 seconds is
not an option, and this is the same reasoning that keeps SMTP verification off
the poll path.

**⚠ `configured` is not `audible`, and no probe can close that gap.** `aplay -l`
enumerates `vc4-hdmi-0` whether or not anything is plugged into the port, so a
green audio pip on a headless Pi can be true and useless at the same time. The
Test button is the only real confirmation. Write this into the header comment
rather than letting a future reader assume the pip means sound.

While in the file: the header comment at `HealthMonitor.js:44` asserts that the
local speaker announces network-down. That claim is what started this whole
review and it needs correcting.

### D2 — `channelUnavailable` learns audio, and must see `sound_type`

Two distinct unavailability facts, and they route to two different repairs:

| Condition | Reason sentence | Repair card |
|---|---|---|
| No entry in `config.audio_devices` | Audio output is not configured on this server | Audio Devices |
| `sound_type: 'tts'`, Piper binary or voice model absent | Text-to-speech is not set up on this server | Voice / TTS |

**The second one cannot be answered from `action_type` alone.** "Is audio
available" is a channel fact; "is TTS available" depends on the action's
`sound_type`. Since the whole point of D5 is sending the user to the *correct*
card, the rule has to see it — pass `sound_type` through `Facts`, or pass the
action. This is the one signature change the design requires.

The existing split holds and is why this lives in `shared/`: **Notification owns
the facts, ChannelAvailability owns the rule.** Same reason given in that file's
header — `make-release.sh` runs the suite against a staged archive with no
`node_modules`, and `Notification.js` imports `nodemailer` at module top, so a
rule that must be testable at release time cannot live there.

### D3 — A no-device audio dispatch records `skipped`

Today: WARN, empty loop, no row. The outcome log is silent about an alert that
made no sound — the worst of the three possible behaviours, because it is
indistinguishable in the record from a delivery that worked.

`skipped` is already the word for "we did not even try, and that is correct."
Once D2 lands this happens automatically, because `_dispatch` checks
availability before reaching the sender.

### D4 — Piper-missing moves from `failed` to `skipped`

`_playTts` throws when the binary or voice model is absent; `_dispatch` catches
it and writes `failed`. Piper is a documented-optional operator install, so this
is the identical false-failure bug that `channelUnavailable` was created to fix,
one layer down. **A channel that was never set up has not failed.**

### D5 — `REASON_FIX` gains email, audio and TTS

```js
'broken.no_email_configured': 'email',
'broken.no_audio_device':     'audio',
'broken.no_tts_voice':        'tts',
```

The `fix` values resolve to `CollapseCard` `persistKey` suffixes that already
exist (`serverconfig.email`, `serverconfig.audio`, `serverconfig.tts`), so the
grouping, the heading, and the deep link all work with no new plumbing.

This is the mechanism that states the useful sentence — quoting `Broken.js`:
*"one thing is unset, here is everything it has stopped, fix it once."* It is
the reason the fresh-install case does not become a wall of scattered red rows:
`REASON_FIX` collapses them into a single group headed by the reason.

⚠ The reason key is shared across every record type that hits the same wall, by
the same rule already documented for `broken.no_home_location` — one fault, one
fix, one sentence.

### D6 — Disable provenance lives in `event_log`, not in new columns

**Rejected:** `disabled_by` / `disabled_reason` columns on the ten tables
carrying `enabled`.

**Chosen:** log every enable/disable transition as an event.

`event_log` is already shaped for it — `initiated_by` (who), `target_cid`
(what), `old_value`/`new_value` (1→0), `session_id`/`ip_address` (by what
route), `metadata` (why). Not one new column is required.

The reason this is affordable: **the server never has to act on provenance.**
Per D11 nothing auto-enables, so provenance is only ever *displayed*. A query at
display time is adequate for that. This would be a different decision if the
server had to make a control-flow choice from it.

It also gives history a column cannot: a record disabled, re-enabled, and
disabled again has a story, and the quarantine case (D10) will need that story
to be diagnosable.

### D7 — "who" is shared; "how" and "why" are not

The Matter DoorLock case and the disable case share exactly one field:
`initiated_by`. They do not share the next one.

`OperationSource` is a closed protocol enum (keypad, RFID, manual, remote). A
disable reason is an open internal cause. One column holding both means every
reader must know the event type before it can interpret the value — a
polymorphic column, which is what `Disableable.js` carries a ⚠⚠ about for
`action`, noting that every attempt to pretend otherwise produced the same bug.

**So:** `initiated_by` shared, everything else in `metadata`, with each event
type documenting its own keys.

### D8 — Disable events are retained past the 90-day window

`event_log` purges at 90 days; a disable can outlive that by years. Follow the
`retain-timer-active` precedent — a `retention_policy` row matching the disable
event type at `retain_days: 36500`, `priority: 10`. One seed row, existing
machinery, and the precedent exists because a still-live row must not be purged
as old history.

**⚠ Known limitation, accepted:** the timer policy matches on `status = 'active'`,
a mutable column on the row itself. Event rows are immutable, so there is no way
to mark a superseded disable as no longer operative. Every disable event is
retained forever, not only the current ones. Growth is real but slow — disables
are rare — and no cheaper option preserves correctness.

### D9 — "Provenance unknown" is a supported state, and never licenses re-enabling

Ten `enabled` columns exist today with no events behind them; a restore, a
migration, or a direct SQL edit produces the same gap afterwards. The inventory
must render "switched off, we don't know by whom."

**⚠ Unknown must be treated as *possibly human* for any write decision.** The one
irreversible mistake here is turning back on something a person deliberately
turned off. Absence of evidence is not evidence of a system disable — the same
principle as reading `LoadState` rather than `is-active`, and the same one that
made `emailHealthy()` true-unless-disproven.

### D10 — The human-only disable invariant is relaxed

`Disableable.js` currently states: *"Disabled here means ONE thing: the user
deliberately switched this off."*

That was never a philosophical claim — it was load-bearing for one optimization,
stated in the same paragraph: *"That is why this registry needs no 'does it
count?' flag."* The rule was standing in for a column that did not exist. With
D6 supplying provenance, the rule can relax and the registry keeps working
unchanged: `enabled` still means switched off, and `is_active` still means
anything else.

This unblocks the intended direction — a server that can quarantine a device
that is flooding the event bus or otherwise causing harm, without waiting for a
human.

**Three constraints on any future autonomous disable** (the feature itself is
out of scope here, see §5):

1. **It must announce itself.** A human disable needs no notification; the person
   who did it was present. A silent autonomous one is the dangerous kind — a
   device stops working and nothing states why. This is alert-worthy, not merely
   inventory-worthy.
2. **The user's hand must win.** Server quarantines → user re-enables → server
   re-quarantines is the obvious failure loop. Reuse the precedence shape already
   built for user override (timer plus latch) rather than inventing a second
   rule for the same question.
3. **A system disable and a human disable must not read at the same severity.**
   "Switched off because unconfigured" is benign; "switched off because it
   flooded us" is a fault report. D6 is what makes stating the difference
   possible at all.

### D11 — Nothing auto-enables

Whether a channel's actions run is the user's call, always. The server may
disable; only a person may re-enable. This is what makes D6 affordable and D9
safe, and it is a deliberate cost: a user who configures SMTP will not receive
email until they switch those actions back on.

### D12 — The unconfigured-channel reason is derived, never stored

"Is email configured" is true or false *right now*, cheaply. A stored copy is a
copy that goes stale — the rule already written into `Broken.js` for
`needs_home_location`: *"it is a fact about one global setting, not about the
record, and a per-record copy of 'are we configured' is a copy that goes stale."*

Log the transition for audit (D6), but derive the *displayed* reason live. This
leaves the log carrying only the cases with genuine history that cannot be
recomputed — quarantine being the real one.

---

## 3. Still open

These were discussed and deliberately left undecided.

### O1 — Seeded-disabled, or enabled-with-derived-unavailability? ★ the live one

Does a fresh install ship system alerts with their email and audio actions
already switched off (visible immediately in the Disabled inventory, user
enables them once configured), or enabled with their unavailability derived and
displayed?

Arguments made for seeding disabled:
- Puts the full blast radius on Home immediately, in a list the user already
  checks — not something to stumble across on the alert page later.
- Honest about a state we already know: those actions cannot work out of the box.
- Leaves the user in complete control of the outcome.

Arguments made against:
- The reason can go stale where a derived one cannot (D12).
- It is a second reading of a fact the subsystem strip already states, and
  `Disableable.js` explicitly excludes `config.json` switches for that reason:
  *"A second reading of the same fact could only disagree with the first."*
- It writes a decision at install time on the user's behalf.

**D6 substantially weakened the case against.** The strongest objection was that
seeded-disabled and user-disabled would be the same unanswerable bit; provenance
in the event log answers it. What remains is duplication and staleness, not
incoherence.

### O2 — Which inventory section carries "cannot deliver because unconfigured"

Three sections, and the fact fits none cleanly:

- **Broken** — accurate by the definition ("cannot do what it says"), but a new
  install reading **Broken 8** is alarming about a box where nothing is wrong.
- **Disabled** — the correct register (benign, actionable, user-owned), which is
  the real attraction of O1's approach.
- **Offline** — not applicable.

Unresolved by every option considered so far.

### O3 — The threshold for calling an alert broken

Any action on an unavailable channel, or only when *no* action can deliver?

Under "no action can deliver," no seeded system alert would ever be broken —
they all carry `app_notification`, which always works. That is arguably correct
and it means the feature protects user-created alerts (a "Water leak detected"
alert with only an email action on a box with no SMTP) rather than appearing on
a fresh install at all.

### O4 — Where blast radius is shown

Floated but not adopted: hang the affected actions off the *subsystem* row
rather than the service inventory — tapping "Email — not configured" expands to
what it has stopped. Keeps counts truthful and puts cause next to consequence,
but is a new surface rather than free reuse of `REASON_FIX`.

### O5 — Alerts as a fourth record type in the Broken inventory

`Inventory.js` walks routines, watches and curves. Alerts would need a branch in
`recordSituations`. `FUNCTION.ALERT` and `LEVEL.ACTIONS` already exist, so the
grouping vocabulary is in place. Contingent on O1/O3.

---

## 4. Where I would still argue for a different approach

Recorded because it was asked for, not because the decisions above are in doubt.

**★ None of this makes anything audible.** This is the most important line in the
document. Every decision above makes the *absence* of an audible path visible,
truthful, and repairable. Not one of them gives a fresh install a way to wake
someone. The thread opened with "we are shipping alerts that are broken on a
fresh install," and the agreed work makes that honest rather than fixed. If the
goal is that a new install can actually raise an alarm, that requires §5 —
specifically Web Push for away-from-home, and client-side link-loss detection
for the network case, since the server is the one component that by definition
cannot report its own network being down.

**I still lean derived over seeded (O1),** on duplication grounds: the subsystem
strip is already on Home and already renders a line of words under any non-green
pip, so the cause is stated there without seeding anything. But this is now a
preference about where one sentence lives, not an objection to correctness. The
gap between the two options narrowed a lot with D6.

**D6 costs a scan where a column costs a read.** Current provenance from a log
means finding the latest disable with no later enable, per row, for every row in
the inventory. Correct and adequate at this scale — but if a future feature ever
needs the server to *decide* something from provenance rather than display it,
revisit D6 rather than bolting a cache onto it. Two places holding one truth is
the pattern this codebase keeps having to undo.

**D8 grows without bound.** Accepted knowingly, and small — but it is the first
retention policy in the system with no expiry and no live-row predicate to
bound it. Worth a look in a year.

**O2 has no good answer yet.** Shipping either "Broken 8" or a lying disable
flag on a brand-new install is a real cost, and it is worth another pass before
building whichever one O1 selects.

---

## 5. Explicitly out of scope

Named so they are not silently assumed done:

- **Web Push** — the real answer to "wake someone," needs trusted HTTPS
  (already tracked separately) and **cannot cover network-down**, since reaching
  FCM/APNs requires the internet that just failed.
- **Client-side link-loss detection** — the phone already knows the socket
  dropped; announcing that locally needs neither a Pi speaker nor the internet.
  Architecturally the right owner for a connectivity alarm. Not built; `App.jsx`
  has reconnect handling but nothing that raises an alarm.
- **Autonomous quarantine / flood detection** — D10 opens the door; the detector
  itself is a separate project.
- **Bluetooth speaker support** — works today via a `bluealsa` PCM, but only by
  hand-editing `config.json`: the picker scans `aplay -l`, which lists hardware
  cards and never a plugin PCM. A BT sink also needs a `plug` wrapper, because
  TTS is piped in at mono 16/22.05 kHz and A2DP wants 44.1/48 kHz stereo, and
  `_resolveDevice` only adds `plug` for `hw:`. Not recommended as the default
  alarm path regardless — it sleeps, it drops, and its absence is invisible.

---

## 6. Test obligations

Per the project convention — a fix ships with the assertion that would have
caught it, and each assertion must be shown to fail when the property is broken.

- `channelUnavailable('audio', …)` returns a reason with no configured device,
  and `null` with one.
- TTS with no Piper resolves to the **TTS** repair card; no audio device
  resolves to the **Audio** card. (The bug this prevents is one sentence sending
  a user to the wrong page.)
- An audio dispatch with zero devices writes exactly one `skipped` outcome row —
  the current behaviour writes none, which is what made the failure invisible.
- An indeterminate audio probe never alerts, for parity with the existing
  exhaustive subsystem invariant.
- Unknown provenance is never treated as a system disable (D9) — assert the
  write path refuses, not just that the display reads "unknown".
