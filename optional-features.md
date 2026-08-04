# Optional Features

Everything here is opt-in — a fresh install runs happily with none of it.

**Almost all of it is configured in the app, no file editing required.** Open
**Server Config** from the menu and you'll find cards for Protocol Adapters
(Matter, YoLink), Email (SMTP), Voice / TTS, Audio Devices, and Network /
Ports. The app writes any secrets (passwords, API keys) to
`/opt/rapidfyer/.env` for you and restarts the server when a change needs it.

Editing `config.json` / `.env` by hand is only the fallback for headless or
scripted setups; the config-file equivalents are noted below for reference. If
you do edit a file directly, apply it with
`sudo systemctl restart rapidfyer-server`.

---

## Thread devices: OpenThread Border Router

Matter-over-WiFi/Ethernet devices work out of the box. Matter-over-**Thread**
devices additionally need a Thread border router with a Thread radio (USB
dongle, e.g. nRF52840). Setting up OTBR is hardware-specific and not automated
by the installer — follow the official guide at
<https://openthread.io/guides/border-router> and make sure `otbr-agent` runs as
a systemd service so it survives reboots and dongle re-plugs.

Once OTBR is running, the rest is in-app: **Server Config → Matter → Thread**
fetches the active dataset from the local border router (or paste one in).

If you run a firewall, read
[Slow or delayed device reports](troubleshooting.md#slow-or-delayed-device-reports-firewall)
in the troubleshooting guide first — it affects Thread and quiet Wi-Fi devices.

---

## Text-to-speech voice alerts (Piper)

Notifications can be spoken aloud through a connected speaker using
[Piper](https://github.com/rhasspy/piper), a local neural TTS engine. Only two
prerequisites aren't automated (they depend on your hardware and
voice-licensing choices):

1. **Install the Piper binary** on the server — RapidFyer looks for it at
   `/usr/local/bin/piper` by default (override with `"piper_bin"` in
   `config.json`). Builds: [Piper releases](https://github.com/OHF-Voice/piper1-gpl/releases).
2. **Download one or more voice models** (`.onnx` + `.onnx.json`) onto the
   server. Prefer a **permissively-licensed** voice — `en_US-ljspeech` is
   public domain. Check each voice's MODEL_CARD at
   <https://huggingface.co/rhasspy/piper-voices>, as some are research-only or
   non-commercial.

Everything after that is in the app under **Server Config → Voice / TTS**: pick
your installed voice, choose the output under **Audio Devices**, and hit the
built-in test phrase to confirm sound comes out. If Piper isn't installed,
audio alerts are simply skipped with a clear "Piper not installed" message —
nothing else breaks.

*Config-file equivalent:* `piper_model`, `piper_bin`, `sounds_dir` in `config.json`.

---

## Email notifications and invites

In the app: **Server Config → Email (SMTP)** — set host, port, TLS,
from-address, and the account password (stored in `.env` for you), then use
**Send test email** to verify. Email powers alert notifications and user-invite
/ password-reset links. Without a password set, the email channel is disabled
(logged warning) and everything else still works.

*Config-file equivalent:* `email.*` in `config.json`, `EMAIL_PASSWORD` in `.env`.
