# Sounds

Alert sounds played by Notification.js (`sound_type: 'chime' | 'alarm'`
resolve to `<sounds_dir>/chime.wav` / `<sounds_dir>/alarm.wav`).

Both files are **original synthesized audio created for this project**
(2026-07-06) — generated programmatically (additive synthesis), no
third-party recordings or samples. They carry the project license.

- `chime.wav` — two-strike bell (E5→C5) with inharmonic bell partials, 5.4s
- `alarm.wav` — two-tone 800/1000 Hz warble, 6s, loopable (continuous phase,
  edge fades)

TTS voices are NOT stored here — see `piper_model` in config.json and
download permissively-licensed voices only (check each voice's MODEL_CARD
on https://huggingface.co/rhasspy/piper-voices).
