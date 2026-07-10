# RapidFyer

A protocol-agnostic home automation platform built on Node.js. It connects to your smart-home devices (Matter and Yolink first, with other protocols planned), watches for events through **Watches**, and responds by running **Routines** — series of Actions you define. It runs on a Raspberry Pi 5 or any mainstream Linux machine.

> **Alpha software.** Expect rough edges. Please report problems via GitHub Issues and include the versions shown on the app's System card.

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

Everything else below is pulled in for you automatically:

- **matterjs-server** — the Matter protocol bridge. You do **not** need to install this yourself: the install script clones it straight from its own [Apache-2.0-licensed repo](https://github.com/matter-js/matter-server) and sets it up as a systemd service.
- OpenThread Border Router (`otbr-agent`) - Thread support requires a Thread radio attached to the server  — hardware-specific, not automated. See [Thread devices](#thread-devices-openthread-border-router) below.

## Install (recommended)

Download the install script from the latest release and run it:

```bash
curl -fsSL https://github.com/lsteere/RapidFyer/releases/latest/download/install.sh -o install.sh
sudo bash install.sh
```

The script:

1. checks your machine meets the requirements (and says exactly what's missing if not),
2. downloads the latest release to `/opt/rapidfyer/releases/<version>/`,
3. creates your `config.json` (SQLite database, stored in `/opt/rapidfyer/data/`),
4. sets up **matterjs-server**, the Matter middleware service,
5. creates and starts the `rapidfyer-server` and `matterjs-server` systemd services.

Then open `http://<your-server-ip>:8443` in a browser. **The first login creates the admin account** — enter the email and password you want to use. Additional users are added later by invitation from the Users page.

### Updating

The System card in the app shows a notice when a new release is available. To install it:

```bash
sudo bash /opt/rapidfyer/current/deploy/update.sh
```

Updates are safe by design: the new version is unpacked next to the old one, the database is backed up automatically before any schema migration, and the previous release stays on disk. To roll back, point the `current` symlink at the previous release directory, restore the matching `auto.db.bak-*` file from `/opt/rapidfyer/data/`, and restart the service.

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

### Thread devices: OpenThread Border Router

Matter-over-WiFi/Ethernet devices work out of the box. Matter-over-**Thread** devices additionally need a Thread border router with a Thread radio (USB dongle, e.g. nRF52840). Setting up OTBR is hardware-specific and not automated by the installer — follow the official guide at <https://openthread.io/guides/border-router> and make sure `otbr-agent` runs as a systemd service so it survives reboots and dongle re-plugs.

If you run a firewall, see [Running a firewall? Read this before anything else](#-running-a-firewall-read-this-before-anything-else) below — it affects Thread and quiet Wi-Fi devices.

### YoLink devices

Enable YoLink in `config.json` (`yolink.enabled: true`, plus your UAC ID) and put the UAC secret in `/opt/rapidfyer/.env` as `YOLINK_UAC_SECRET`. Credentials come from the YoLink app: Settings → Account → Advanced Settings → User Access Credentials.

### Uninstall

```bash
sudo systemctl disable --now rapidfyer-server matterjs-server
sudo rm /etc/systemd/system/rapidfyer-server.service /etc/systemd/system/matterjs-server.service
sudo systemctl daemon-reload
sudo rm -rf /opt/rapidfyer        # removes the database too — back it up first if you care
```

## Running from source (development)

1. Install Node.js (22+ required, 24.x recommended — see above) if you haven't already.
2. Copy `config.example.json` to `config.json` and edit it for your environment
   (SQLite is the default; a PostgreSQL example is included).
3. Make sure matterjs-server (and otbr-agent, if you use Thread devices) are running.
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
