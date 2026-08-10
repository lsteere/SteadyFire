# Sounds

**This directory IS the sound library.** Every `.wav` in it is offered wherever a
sound is chosen — a Pi annunciator's `Play`, an alert's audio action — and adding
one is exactly copying it in. There is no table, no import step and no id: the
filename is the name the system stores and the name the user sees. (Before
migration 2020 there was a `sound_library` table; see
`docs/annunciators-and-sirens.md` §2.9 for why it went.)

Two rules, both enforced in `shared/Audio.js`:

- **`.wav` only.** The player parses RIFF/WAVE itself, so an `.mp3` here is a
  sound this system cannot play and is not offered. Dotfiles are skipped.
- **A `_loop` suffix means the sound loops seamlessly** — `siren_loop.wav`. Only
  such a sound is offered a Duration; everything else sounds a whole number of
  times via Repeat. ⚠ The marker is load-bearing: renaming `siren_loop.wav` to
  `siren.wav` breaks every routine that stored the old name *and* silently stops
  the looping.

The name shown in a picker is the filename without its extension or marker, so
`front_door_loop.wav` reads as "Front door".

Both files are **original synthesized audio created for this project**
(2026-07-06) — generated programmatically (additive synthesis), no
third-party recordings or samples. They carry the project license.

- `chime.wav` — two-strike bell (E5→C5) with inharmonic bell partials, 5.4s
- `alarm.wav` — klaxon: ONE 283→735 Hz rising sweep and a rest, 1s, three
  detuned voices through a soft saturation, deliberately shrill (harmonics fall
  off slowly, so there is real energy past 8 kHz by the top of the sweep).
  **Not loopable** — it is one call,
  and sounding for longer means Repeat (more calls), not a longer siren. It
  still begins and ends in silence, because a repeat joins the clip to itself.

`synth.mjs` regenerates `alarm.wav` — `node server/sounds/synth.mjs` — which is
what makes the "generated programmatically" claim above checkable rather than
merely asserted, and what the sound is re-tuned through. It is a build tool, not
part of the server: nothing imports it and it runs by hand.

The klaxon is deliberately in the tradition of the alert sirens of television
and film — that whoop-and-rest shape is why it reads as an emergency before
anyone has thought about it — but it is built from oscillators in `synth.mjs`
and contains no recording or sample of anything.

TTS voices are NOT stored here — see `piper_model` in config.json and
download permissively-licensed voices only (check each voice's MODEL_CARD
on https://huggingface.co/rhasspy/piper-voices).
