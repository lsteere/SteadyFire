# Home Automation Server

A protocol-agnostic home automation platform built on Node.js. It connects to your smart-home devices (Matter and Yolink first, with other protocols planned), watches for events through **Watches**, and responds by running **Routines** — series of Actions you define. It runs on a Raspberry Pi 5 or any mainstream Linux machine.

## Requirements

- Linux (Raspberry Pi OS, Debian, Ubuntu, or similar — no Docker required or supported)
- Node.js

- For Matter - [matterjs-server](https://github.com/matter-js/matter-server) running as a service (the Matter protocol bridge)
- For Thread devices: an OpenThread Border Router (otbr-agent) with a Thread radio dongle

## Install (recommended)

Install from the latest release — this sets up everything, including the
matterjs-server middleware and systemd services:

```bash
curl -fsSL https://github.com/lsteere/RapidFyer/releases/latest/download/install.sh -o install.sh
sudo bash install.sh
```

Then open `http://<your-server-ip>:8443` — the first login creates the admin
account. Full details, updating, and troubleshooting: [deploy/INSTALL.md](deploy/INSTALL.md).

## Running from source (development)

1. Copy `config.example.json` to `config.json` and edit it for your environment
   (SQLite is the default; a PostgreSQL example is included).
2. Make sure matterjs-server (and otbr-agent, if you use Thread devices) are running.
3. Start the server — the database schema is created/migrated automatically:
   ```
   node server/Server.js
   ```
4. Build or serve the client from `client/` (`npm run build` or `npm run dev`).
5. Open the web client in your browser and commission your devices.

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