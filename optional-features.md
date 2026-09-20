# Optional Features

Everything here is opt-in — a fresh install runs happily with none of it.

**Almost all of it is configured in the app, no file editing required.** Open
**Server Config** from the menu and you'll find cards for Protocol Adapters
(Matter, YoLink), Email (SMTP), Voice / TTS, Audio Devices, and Network /
Ports. The app writes any secrets (passwords, API keys) to
`/opt/steadyfire/.env` for you and restarts the server when a change needs it.

Editing `config.json` / `.env` by hand is only the fallback for headless or
scripted setups; the config-file equivalents are noted below for reference. If
you do edit a file directly, apply it with
`sudo systemctl restart steadyfire-server`.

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
[piper1-gpl](https://github.com/OHF-Voice/piper1-gpl), a local neural TTS
engine. Nothing leaves the machine — synthesis is entirely on-device.

It isn't installed by default, because a headless server may have no audio
output at all. One command sets it up:

```bash
sudo bash /opt/steadyfire/current/deploy/setup-tts.sh
```

That creates a Python venv, installs `piper-tts` from upstream, downloads the
`en_US-ljspeech-medium` voice, and starts **`piper-tts.service`**. Budget about
190MB of disk and 220MB of RAM.

Pass `--voice NAME` to fetch a different voice. Prefer a
**permissively-licensed** one — `en_US-ljspeech` is public domain — and check
each voice's MODEL_CARD at <https://huggingface.co/rhasspy/piper-voices>, as
some are research-only or non-commercial. Voices are two files, `<name>.onnx`
and `<name>.onnx.json`, and must sit in `<prefix>/voices` for the service to
find them by name.

Everything after that is in the app under **Server Config → Voice / TTS**: pick
your installed voice, choose the output under **Audio Devices**, and hit the
built-in test phrase to confirm sound comes out. Changing the voice there takes
effect on the next sentence — no restart.

The **System Monitor** carries a *Voice* pip beside *Speakers*, so you can see at
a glance which state you are in: grey means TTS was never installed (the normal
state on a fresh box — nothing is wrong), and red means it was installed and has
stopped answering. Tapping the pip opens this card.

If the service isn't set up, spoken alerts are skipped and the skip is recorded
against the announcement with the reason; nothing else breaks. A step that asks
for a chime *and* a spoken line still plays the chime. A step that can reach
nobody at all — one whose every channel needs something this server hasn't got —
is reported in the Monitor's **Broken** list, under the setting that would fix
it.

**Why it runs as a service.** Loading a voice costs about 0.9s and synthesizing
a sentence only about 0.5s, so a process started per sentence pays the expensive
half every time. Measured on a Raspberry Pi 5, a one-sentence announcement took
~1.5s to first audio when spawning a standalone binary and ~0.48s through the
resident service. The service listens on **127.0.0.1 only** — it is not exposed
to your network.

*Config-file equivalent:* `piper_model`, `piper_voices_dir`, `piper_url`,
`sounds_dir` in `config.json`.

> Upgrading from the old standalone binary? It was `rhasspy/piper`, now
> unmaintained and archived. Remove `/usr/local/bin/piper` and its libraries
> (`libespeak-ng.so*`, `libpiper_phonemize.so*`, `libonnxruntime.so*` in
> `/usr/local/lib`) after `setup-tts.sh` succeeds; your existing voice files are
> unchanged and keep working.

---

## Email notifications and invites

In the app: **Server Config → Email (SMTP)** — set host, port, TLS,
from-address, and the account password (stored in `.env` for you), then use
**Send test email** to verify. Email powers alert notifications and user-invite
/ password-reset links. Without a password set, the email channel is disabled
(logged warning) and everything else still works.

*Config-file equivalent:* `email.*` in `config.json`, `EMAIL_PASSWORD` in `.env`.
