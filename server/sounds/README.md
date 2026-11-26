# Sounds

**This directory holds the shipped sound files.** The sound *library* is the
`sound` table (migration 5021, `server/classes/managers/Sound.js`): one row
per sound, with a cid. What a routine stores is the cid, so a sound's name can
change and nothing that plays it breaks. The file is storage.

- **A sound shipped here needs its row in a migration** — its fixed cid, name,
  heading and whether it loops — so every install gives it the same cid. A
  file found with no row is still registered at boot (with a cid of its own,
  and a WARN naming the omission).
- **`.wav` only.** The player parses RIFF/WAVE itself, so an `.mp3` is a sound
  this system cannot play and is not offered. Dotfiles are skipped.
- **Files sit one folder deep.** The folders (`10_attention`, …) and the
  `_loop` suffix are for whoever browses the files, and for a file registered
  at boot: its heading is taken from its folder (the number is dropped) and
  its looping from the suffix, once. After that the row decides both.
- **A row whose file is gone stays, marked missing.** It is listed dimmed in
  the Sound picker, anything that plays it plays the default sound with a
  WARN, and every routine that uses it says so (Broken.js) until the file is
  back or the step is changed. A file moved to another folder by hand is
  re-linked to its row by filename.

## The house's own sounds

Sounds a house adds go in **`<prefix>/sounds`** (`/opt/steadyfire/sounds`), not
here. This directory is inside the release, and every update unpacks a new
release — a sound copied in here stays behind in the old one. The installer
links each release's `server/house_sounds` to that folder. A `.wav` copied
into it by hand is registered at boot like any other: its name from the
filename, its heading from its folder ("My sounds" at the top level). In a
working checkout `server/house_sounds/` is a plain, git-ignored folder.

## What ships

Every file here is **original synthesized audio created for this project** —
generated programmatically, no third-party recordings or samples. They carry
the project license. `synth.mjs` regenerates every one of them except
`door_bell.wav`, which predates it — `node server/sounds/synth.mjs`, or pass one
filename for just that one. It is a build tool, not part of the server: nothing
imports it and it runs by hand. The first three it built (chime, alarm, siren)
are stereo; everything since is mono, which is what the speakers are.

| Heading | Sound | What it is |
|---|---|---|
| Attention | `chime.wav` | one tap on a small high bar (G6), ringing 2s; built with no drive — heard without being minded |
| | `ping.wav` | one pure ping, C7 |
| | `two_note_up.wav` / `two_note_down.wav` | two bar notes, E6↔A6 |
| | `marimba.wav` | two marimba taps, G5→C6 |
| | `soft_bell.wav` | one bell, C5, ringing 3s |
| Arrival | `door_bell.wav` | two-strike bell (E5→C5), 5.4s |
| | `ding_dong.wav` | two tubular chimes, B5→G5 |
| | `three_note_doorbell.wav` | three tubular chimes falling, G5 E5 C5 |
| | `westminster.wav` | the Westminster quarters (Crotch, 1793 — public domain), E C D G · G D E C |
| Confirmation | `done.wav` | three marimba notes rising |
| | `failed.wav` | two dull tones falling |
| | `beep.wav` / `double_beep.wav` | one or two 1 kHz beeps |
| | `triple_beep.wav` | three short beeps **rising** (C6 E6 G6) |
| Reminder | `pulse_loop.wav` | a soft pulse every 1.5s — **loopable** |
| | `tick_loop.wav` | tick, tock, once a second — **loopable** |
| Warning | `low_horn.wav` | one low horn, G3 |
| | `buzzer.wav` | one hard 150 Hz buzz |
| | `pulsed_tone.wav` | four pulses **alternating** 1175/880 Hz |
| Emergency | `alarm.wav` | klaxon: ONE 283→735 Hz rising whoop and a rest, deliberately shrill. **Not loopable** — sounding longer means Repeat |
| | `siren_loop.wav` | a 950⇅2150 Hz wail, nearly three passes a second — **loopable** |
| | `yelp_loop.wav` | a fast yelp, 800⇅1700 Hz — **loopable** |
| | `hi_lo_loop.wav` | a two-tone siren, 960/770 Hz — **loopable** |
| Wake up | `rising_tones_loop.wav` | four soft tones rising, every 3s — **loopable** |
| | `soft_bells_loop.wav` | three bells falling, every 4.5s — **loopable** |

A one-shot begins and ends in true silence, because a Repeat joins the file to
itself and any level left at an edge is a click at every join. A continuous loop
(the sirens) does the opposite — it never reaches silence and its phase is
aligned so the join is inaudible; a loop with gaps in it (a reminder, a wake-up)
begins and ends in silence, which joins just as cleanly. See `synth.mjs`.

⚠ **Nothing here imitates a smoke or CO alarm.** Those sound standard patterns
(three beeps then a pause; four then a longer one), and a copy could be taken
for the real alarm — or teach somebody to shrug at it. No sound repeats one
pitch in threes or fours: the triple beep rises, the pulsed warning alternates.
Keep it that way when adding one.

The klaxon is deliberately in the tradition of the alert sirens of television
and film — that whoop-and-rest shape is why it reads as an emergency before
anyone has thought about it — but it is built from oscillators and contains no
recording or sample of anything.

TTS voices are NOT stored here — see `piper_model` in config.json and download
permissively-licensed voices only (check each voice's MODEL_CARD on
https://huggingface.co/rhasspy/piper-voices).
