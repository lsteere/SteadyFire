# RapidFyer

A protocol-agnostic home automation platform built on Node.js. It connects to your smart-home devices (Matter and Yolink first, with other protocols possible), watches for events through **Watches**, and responds by running **Routines** — a series of Actions you define. It runs on a Raspberry Pi 5 or any mainstream Linux machine.

> **Alpha software.** Expect rough edges. Please report problems via GitHub Issues and include the versions shown on the app's System card.

> **⚠️ Read the [Disclaimer](DISCLAIMER.md) before connecting anything safety- or security-related** (locks, valves, sirens, leak/smoke sensors). RapidFyer is not a certified life-safety or security system — see the disclaimer for what that means and why it matters.

## Requirements

| | |
|---|---|
| OS | Raspberry Pi OS (64-bit), Debian 12+, Ubuntu 22.04+ (other systemd Linux likely works) — no Docker required or supported |
| Architecture | arm64, x86_64 |
| Node.js | **22+ required, 24.x recommended — install this before installing RapidFyer** |
| Hardware | Raspberry Pi 4/5 or any comparable  box |

Install Node.js 24 if you don't have it (Debian-family):

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs git curl
```

By default the installer also pulls in everything needed for **Matter**, the primary protocol:

- **matterjs-server** — the Matter protocol bridge. You do **not** need to install this yourself: the install script clones it straight from its own [Apache-2.0-licensed repo](https://github.com/matter-js/matterjs-server) and sets it up as a systemd service. **Matter is optional** — if you only use YoLink (or another protocol), install with `--no-matter` to skip the whole Matter stack, or turn it off later in the app under **Server Config → Matter**. A disabled Matter simply shows as "not configured".
- OpenThread Border Router (`otbr-agent`) — only for Matter-over-**Thread** devices, and only if you attach a Thread radio to the server. Hardware-specific and **not** automated. See [Thread devices](#thread-devices-openthread-border-router) below.

Several features are optional add-ons you turn on only if you want them — Thread, YoLink, text-to-speech voice alerts, and email. See [Optional features](#optional-features) below.

## Install (recommended)

Download the install script from the latest release and run it:

```bash
curl -fsSL https://github.com/lsteere/RapidFyer/releases/latest/download/install.sh -o install.sh
sudo bash install.sh
```

The script:

1. checks that your machine meets the requirements,
2. downloads the latest release to `/opt/rapidfyer/releases/<version>/`,
3. creates the database - auto.db (SQLite) stored in `/opt/rapidfyer/data/`,
4. creates and starts the `matterjs-server`  systemd service (the Matter middleware) unless `--no-matter`is used,
5. creates and starts the `rapidfyer-server` systemd services.

After the install completes, open `http://<your-server-ip>:8443` in a browser. **The first login creates the admin account** — enter the email and password you want to use. Additional users are added later by invitation from the Users page.

### Install options

Pass these to `install.sh` (e.g. `sudo bash install.sh --no-matter`):

| Flag | Purpose |
|---|---|
| `--no-matter` | Skip the matterjs-server middleware entirely and boot with Matter **disabled** (for YoLink-only or other protocol-only installs). The slow middleware download/build is skipped. To add Matter later you must first install the middleware — re-run `install.sh` *without* this flag — then turn Matter on in the app under **Server Config → Matter**. The app toggle alone won't do it if the middleware was never installed. |
| `--matter-ref REF` | Install a specific matterjs-server git ref instead of `main`. |
| `--prefix DIR` | Install root (default `/opt/rapidfyer`). |
| `--user NAME` | User the services run as (default: the invoking user). |
| `--repo OWNER/NAME` | GitHub repo to fetch releases from. |
| `--tarball FILE` | Install from a local release tarball instead of downloading. |
| `--no-systemd` | Install files only — don't create/start systemd units (also skips the root check). |
| `--no-start` | Create the systemd units but don't enable/start them. |

### Updating

The System card in the app shows a notice when a new release is available. To install it:

```bash
sudo bash /opt/rapidfyer/current/deploy/update.sh
```

Updates are safe by design: the new version is unpacked next to the old one, the database is backed up automatically before any schema migration, and the previous release stays on disk. To roll back, point the `current` symlink at the previous release directory, restore the matching `auto.db.bak-*` file from `/opt/rapidfyer/data/`, and restart the service.

Disk cleanup is automatic — RapidFyer keeps the **3 most recent releases** and the **3 most recent database backups**, pruning anything older on each update. You never have to clear these out by hand.

### Where things live

```
/opt/rapidfyer/
├── current -> releases/<version>   the running version (symlink)
├── releases/<version>/             installed versions (last 3 kept)
├── config.json                     your configuration  ─┐
├── .env                            your secrets         ├─ survive updates
├── data/                           database + backups   ┘
├── logs/  certs/  matter_data/     shared runtime dirs
└── matterjs-server/                Matter middleware
```

Service logs: `journalctl -u rapidfyer-server -f` and `journalctl -u matterjs-server -f`.

## Optional features

Everything below is opt-in — a fresh install runs happily with none of it. **Almost all of it is configured in the app, no file editing required:** open **Server Config** from the menu and you'll find cards for Protocol Adapters (Matter, YoLink), Email (SMTP), Voice / TTS, Audio Devices, and Network / Ports. The app writes any secrets (passwords, API keys) to `/opt/rapidfyer/.env` for you and restarts the server when a change needs it.

Editing `config.json` / `.env` by hand is only the fallback for headless or scripted setups; the config-file equivalents are noted below for reference. If you do edit a file directly, apply it with `sudo systemctl restart rapidfyer-server`.

### Thread devices: OpenThread Border Router

Matter-over-WiFi/Ethernet devices work out of the box. Matter-over-**Thread** devices additionally need a Thread border router with a Thread radio (USB dongle, e.g. nRF52840). Setting up OTBR is hardware-specific and not automated by the installer — follow the official guide at <https://openthread.io/guides/border-router> and make sure `otbr-agent` runs as a systemd service so it survives reboots and dongle re-plugs.

Once OTBR is running, the rest is in-app: **Server Config → Matter → Thread** fetches the active dataset from the local border router (or paste one in).

If you run a firewall, see [Running a firewall? Read this before anything else](#-running-a-firewall-read-this-before-anything-else) below — it affects Thread and quiet Wi-Fi devices.

### YoLink devices

In the app: **Server Config → Protocol Adapters → YoLink** — switch Enable on, enter your UAC ID and secret, and save (the server restarts to connect). Credentials come from the YoLink app: Settings → Account → Advanced Settings → User Access Credentials.

*Config-file equivalent:* `yolink.enabled` / `yolink.uac_id` in `config.json`, `YOLINK_UAC_SECRET` in `.env`.

### Text-to-speech voice alerts (Piper)

Notifications can be spoken aloud through a connected speaker using [Piper](https://github.com/rhasspy/piper), a local neural TTS engine. Only two prerequisites aren't automated (they depend on your hardware and voice-licensing choices):

1. **Install the Piper binary** on the server — RapidFyer looks for it at `/usr/local/bin/piper` by default (override with `"piper_bin"` in `config.json`). Builds: [Piper releases](https://github.com/rhasspy/piper/releases).
2. **Download one or more voice models** (`.onnx` + `.onnx.json`) onto the server. Prefer a **permissively-licensed** voice — `en_US-ljspeech` is public domain; check each MODEL_CARD at <https://huggingface.co/rhasspy/piper-voices>, as some are research-only or non-commercial.

Everything after that is in the app under **Server Config → Voice / TTS**: pick your installed voice, choose the output under **Audio Devices**, and hit the built-in test phrase to confirm sound comes out. If Piper isn't installed, audio alerts are simply skipped with a clear "Piper not installed" message — nothing else breaks.

### Email notifications and invites

In the app: **Server Config → Email (SMTP)** — set host, port, TLS, from-address, and the account password (stored in `.env` for you), then use **Send test email** to verify. Email powers alert notifications and user-invite / password-reset links. Without a password set, the email channel is disabled (logged warning) and everything else still works.

*Config-file equivalent:* `email.*` in `config.json`, `EMAIL_PASSWORD` in `.env`.

## Connect a local AI agent (MCP)

RapidFyer is built to be driven by **local, agentic AI** — not just chatted with in a browser. It exposes its command bus over the **Model Context Protocol (MCP)**, so an AI agent running on (or with access to) your server can read state and act through the same commands the app uses. The tool list is generated from the server's command **manifests** — nothing is hand-exposed — and everything runs under a constrained `ai-agent` identity, so the model only ever sees what it's been granted.

Why local agents rather than a cloud chatbot? A browser chatbot lives in a sandbox in someone else's data center — it has no hands on your machine and no door into your home. A **local agent** (Claude Code, Cursor, Cline, and the growing field of others) runs with your privileges on your box, so it can genuinely *do* things: investigate, connect itself, and operate RapidFyer on your behalf. It's the simplest model to support and the most capable — and because access is explicit and scoped, it stays safe.

**How it works.** A small stdio MCP server ([`mcp-bridge/`](mcp-bridge/)) connects to the running home server as an ordinary WebSocket client under the `ai-agent` user and forwards MCP tool calls to the command bus. Because it's **stdio**, the agent must run **on the same machine** (directly or over SSH). Point your agent at the bridge with the standard `mcpServers` entry:

```json
{
  "mcpServers": {
    "rapidfyer": {
      "command": "node",
      "args": ["--env-file=/opt/rapidfyer/.env", "/opt/rapidfyer/current/mcp-bridge/server.js"]
    }
  }
}
```

**Safety by design.** The `ai-agent` identity is denied every elevated command by a central check in the command bus, and device-control tools are not advertised — v1 exposes a deliberately small, safe set (read flagged notes, read/post the notes chat). You widen what an agent can do explicitly, never by default.

> **Status — advanced / evolving.** Today this is a **self-hosted / source setup**: you provision the `ai-agent` identity and a bridge token by hand and run `npm install` in `mcp-bridge/`. The packaged installer does **not** yet set this up for you, and the bridge is not bundled into `/opt/rapidfyer` releases. See [`mcp-bridge/README.md`](mcp-bridge/README.md) for the current setup steps. On the roadmap: installer provisioning (so the snippet above works out of the box), a broader device-control toolset, and a remote/authenticated endpoint for agents on a *different* machine.

## Uninstall

```bash
sudo systemctl disable --now rapidfyer-server matterjs-server
sudo rm /etc/systemd/system/rapidfyer-server.service /etc/systemd/system/matterjs-server.service
sudo systemctl daemon-reload
sudo rm -rf /opt/rapidfyer        # removes the database too — back it up first if you care
```

## Running from source (development)

1. Install Node.js (22+ required, 24.x recommended — see above) if you haven't already.
2. Copy `config.example.json` to `config.json` and edit it for your environment
   (SQLite is the default).
3. If you use Matter, make sure matterjs-server (and otbr-agent, for Thread devices) are running; otherwise set `"matter": { "enabled": false }` in `config.json`. Optional features (YoLink, Piper TTS, email) are configured the same way as in [Optional features](#optional-features) above.
4. Start the server — the database schema is created/migrated automatically:
   ```
   node server/Server.js
   ```
5. Build or serve the client from `client/` (`npm run build` or `npm run dev`).
6. Open the web client in your browser and commission your devices.

---

## ⚠️ Running a firewall? Read this before anything else


**Symptom:** battery-powered or "sleepy" devices (motion/presence sensors, buttons, door sensors — especially Thread devices) take **30 seconds to several minutes** to report changes, while "plugged-in" devices respond instantly. No errors appear in any log. Commands *to* the slow device work fine; it's only the device's own reports that lag.

Troubleshooting the above symptoms may point convincingly at the Thread network, the device, or the Matter stack, and every one of them may be innocent.

**Cause:** the Matter controller listens on a **random UDP port** that changes every restart, so a firewall in its default configuration (e.g. `ufw` with "deny incoming") has no rule that admits device messages. Devices only get through while the firewall's connection tracking still remembers recent outbound traffic to them — a window of roughly **2 minutes**. Devices that chat constantly (plugs, bulbs, switches) keep that window open forever and work perfectly. Devices that stay quiet to save battery often miss the window, and the kernel **silently discards their reports** — including their periodic subscription keepalives and even their attempts to re-establish a secure session. Nothing is ever logged anywhere, because the Matter software never receives the packets.

The delayed response you *do* eventually get comes from the controller's own timeout cycle: when a device's subscription expires (look for `Subscription … timed out after 5m 39s` repeating in the matterjs-server logs — that line repeating every cycle is the telltale sign of this problem), the controller reaches out itself, and the device's stale report rides in on that exchange.

**Fix:** allow inbound traffic from your devices. For Thread devices, the simplest safe rule is to accept everything arriving on the Thread radio interface — only your own commissioned, encrypted Thread mesh exists on it:

```
sudo ufw allow in on wpan0
```

(For firewalld: add `wpan0` to a trusted zone. For raw nftables/iptables: accept input on `wpan0`.)

If you have quiet **Wi-Fi** Matter devices showing the same symptom, you will also need to allow inbound UDP from your LAN subnet, since their traffic arrives on your regular network interface and a port-based rule is impossible (the controller's port is ephemeral).

---

## Vocabulary

| Term | Meaning |
|---|---|
| **Device** | A physical product (a plug, a sensor, a bulb) |
| **Service** | One capability of a device (a multi-sensor exposes several services) |
| **Watch** | A condition that fires when something happens (state change, time, mode, …) |
| **Routine** | A series of Actions executed when a Trigger fires (or run manually/by Scene) |
| **Mode** | Mutually exclusive system states (e.g. Home / Away / Night); Triggers can be tied to Modes |
   NOTE: Scenes are NOT-SUPPORTED - instead you can favorite routines and they will appear on the home page for you to run whenever you desire.

## Architecture at a glance

- `server/` — the Node.js server (protocol adapters, device index, Trigger matching, Routine engine, WebSocket API)
- `client/` — the web client (PWA)
- `shared/` — message/command definitions shared by server and client
- All Matter-specific logic lives in `server/classes/protocol/Matter.js`; the rest of the system is protocol-neutral
- Configuration and dictionaries live in the database — there are no hardcoded device tables

## License

RapidFyer is licensed under [AGPL-3.0-or-later](LICENSE). Third-party code,
artwork, and data bundled with the project are attributed in
[`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md). See the
[Disclaimer](DISCLAIMER.md) for suitability and liability terms beyond the
license's own warranty disclaimer.
