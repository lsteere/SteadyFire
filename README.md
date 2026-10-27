# SteadyFire

What is SteadyFire? A home automation platform built on Node.js, React, and Javascript that connects to and controls your smart-home devices - Matter and YoLink(Web), Why Matter and Yolink? Because those are the two we currently use in our home. Others will be added if enough people ask - the software architecture is deliberatly protocol agnostic so adding other protocols is relatively straight-forward . As a bonus SteadyFire also comes with a notes page which allows you to create and use to-do lists and notes with the same app you use to control your home. That tool was created and integrated into the SteadyFire app to track this project during development, so we figured, why not leave it in.

SteadyFire server runs on a Raspberry Pi 4 or 5 — running the **64-bit** Raspberry Pi OS — or any mainstream 64-bit Linux machine. The user interface is a phone-friendly web app - no install needed for the app since it uses a PWA architecture. Just point your browser at your SteadyFire server and you're good to go. The app also works well on larger screens but is designed and optimized for the small screen - even the server admin features. 

Beyond basic on/off, it gives you:

- **Modes** (Home / Away / Sleep / Whatever you want…) that change how devices behave based on the current setting - eg. use motion sensors to turn on lights while you are home, and fire off an alarm while you are away.
- **Schedules** that run routines at specified times.
- **Time-Curves** for values that follow the clock - a light that dims through the evening on its own for example.

- Ad-Hoc timers that turn devices on and off based on your needs at the moment. 
- **User Override**, Flip a light on or off using its light switch and it will automatically override automations for a period of time - you control which devices use this feature and how long the override lasts - so the server doesn't fight you.
- **Groups and Kits** to control related devices together - mixing devices on different protocols is not a problem.
- **Alerts and notifications** - in-app, email, or spoken aloud using TTS - Free open-source add-on need for TTS.

- Automatic naming of routines and watches (alpha stage - but shows promise) - I hate naming stuff!
> **Alpha software!!** Expect quite a few rough edges. Please report problems via GitHub Issues and include the versions shown on the app's System card.

> **⚠️ Read the [Disclaimer](DISCLAIMER.md) before connecting anything safety- or security-related** (locks, valves, sirens, leak/smoke sensors). SteadyFire is not a certified life-safety or security system — see the disclaimer for what that means and why it matters.

## Requirements

| | |
|---|---|
| **Architecture** | **64-bit only** — `aarch64` (arm64) or `x86_64`. 32-bit is not supported and the installer will refuse to run |
| OS | Raspberry Pi OS (64-bit), Debian 12+, Ubuntu 22.04+ (other systemd Linux likely works) — no Docker required or supported |
| Node.js | **22+ required, 24.x recommended — install this before installing SteadyFire** |
| Hardware | Raspberry Pi 4/5 or any comparable box |

Check your machine before you start — this must print `aarch64` or `x86_64`:

```bash
uname -m
```

> **⚠️ Raspberry Pi owners, read this one.** A Pi 3, 4, 5 or Zero 2 W is 64-bit *hardware* — but Raspberry Pi Imager will happily write the **32-bit** Raspberry Pi OS onto it, and then `uname -m` prints `armv7l` and SteadyFire won't install. Choose a **64-bit** image (in Raspberry Pi Imager, look under *Raspberry Pi OS (other)* if the 64-bit build isn't offered as the default). There is no way to convert an existing 32-bit install — it needs a fresh card. The Pi 1, Pi 2 and original Pi Zero are 32-bit only and cannot run SteadyFire at all.

This isn't an arbitrary limit: Node.js ships no 32-bit Linux build for Intel at
any version, and dropped 32-bit ARM after Node 22 — so a 32-bit install would be
stranded on a Node release already heading for end-of-life. The installer checks
`uname -m` up front and stops with an explanation rather than failing halfway
through.

Install Node.js 24 if you don't have it (Debian-family):

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs git curl
```

## Install

Download the install script from the latest release and run it:

```bash
curl -fsSL https://github.com/lsteere/SteadyFire/releases/latest/download/install.sh -o install.sh
sudo bash install.sh
```

The script checks your machine meets the requirements, downloads the latest release to `/opt/steadyfire/`, creates the SQLite database, and sets up and starts the `steadyfire-server` and `matterjs-server` systemd services.

**Matter is included by default.** The installer clones and sets up [matterjs-server](https://github.com/matter-js/matterjs-server) (the Matter protocol bridge) for you — you don't need to install it yourself. If you only use YoLink, install with `sudo bash install.sh --no-matter` to skip the whole Matter stack; it then shows as "not configured" rather than down. To add Matter later, re-run the installer *without* that flag, then turn Matter on under **Server Config → Matter** — the in-app toggle alone won't work if the middleware was never installed.

After the install completes, open `http://<your-server-ip>:8443` in a browser. **The first login creates the admin account** — enter your email and the **setup code** printed at the end of the install, then choose your password. The code proves you are the person who installed the server, so nobody else on your network can claim it first. Lost it? Run `sudo cat /opt/steadyfire/setup-code` on the server; the file is deleted once the account exists. Additional users are added later by invitation from the Users page.

### Keep it on your home network

> **⚠️ Never port-forward SteadyFire to the internet.** The app is served over plain HTTP, so anything sent to it — passwords included — crosses the network unencrypted, and it controls devices such as locks and valves. It is built to be reached only from inside your home network.

To use the app away from home, connect to your home network through a VPN first — [Tailscale](https://tailscale.com) or [WireGuard](https://www.wireguard.com) are both free and simple to set up — and open the same `http://<your-server-ip>:8443` address as you would at home.

**Inside the house the connection is not encrypted.** That is a deliberate default: a browser only trusts a certificate for a name it can check, and a home server reached by its IP address has none, so a self-signed certificate would just put a warning on every phone (and stop the app working offline). The cost is that someone already on your Wi-Fi with the right tools could read what the app sends, passwords included — so keep the Wi-Fi password to people you trust. To encrypt it:

- **Tailscale (recommended):** run `sudo tailscale serve --bg http://localhost:8443` on the server and open `https://<server-name>.<your-tailnet>.ts.net` instead. The certificate is a real one, so there's no warning and offline notes keep working.
- **Your own certificate:** if you have one for a name that points at the server, add `"tls": { "cert_path": "/path/fullchain.pem", "key_path": "/path/privkey.pem" }` to `config.json`, set `invite.public_url` to `https://<that-name>:8443`, and restart. A certificate the server can't read is logged and the app falls back to plain HTTP rather than not starting.

After 5 failed sign-in attempts within 15 minutes, sign-in is paused for 15 minutes for that email and for that computer or phone. A server restart clears it. The limits are set in the `login` section of `config.json`.

Service logs, if you need them:

```bash
journalctl -u steadyfire-server -f -o cat
journalctl -u matterjs-server -f -o cat
```

`-o cat` drops journald's own date/host/pid prefix — each service already
stamps its own lines, so without it every line carries the time twice.

## YoLink devices

In the app: **Server Config → Protocol Adapters → YoLink** — switch Enable on, enter your UAC ID and secret, and save (the server restarts to connect). Credentials come from the YoLink app: Settings → Account → Advanced Settings → User Access Credentials.

## Updating

When a new release is available, **Server Config → System** shows an "Update available" badge next to the version. To install it, run this on the server:

```bash
sudo bash /opt/steadyfire/current/deploy/update.sh
```

This installs the latest **published release** on GitHub — not the newest code on the `main` branch. If you already have it, the script says "Already up to date" and changes nothing.

If you installed somewhere other than `/opt/steadyfire` (with `--prefix`), run the `update.sh` inside that directory instead: `sudo bash <your-prefix>/current/deploy/update.sh`.

The update takes care of everything, including Matter: matterjs-server is brought to the version this release was tested with, so there is no separate step for it.

Updates are safe by design: the new version is unpacked next to the old one, the database is backed up automatically before any schema migration, and the previous release stays on disk. Disk cleanup is automatic — SteadyFire keeps the **3 most recent releases** and the **3 most recent database backups**, pruning anything older on each update.

### A server that missed several updates

Now and then a release tidies up the database files it ships, and a server that has missed several updates can no longer reach it in one step. The update handles this by itself: it installs the release it needs first (for example `v0.6.0-alpha`), lets it update the database, then carries on to the latest. It takes longer, and the server restarts once for each release in between.

If one of those steps cannot be done — no internet connection, say — the update stops, the server keeps running the last release it reached, and the update prints the commands to finish by hand. For `v0.6.0-alpha`, they are:

```bash
curl -fL -o /tmp/steadyfire-0.6.0-alpha.tar.gz https://github.com/lsteere/SteadyFire/releases/download/v0.6.0-alpha/steadyfire-0.6.0-alpha.tar.gz
sudo bash /opt/steadyfire/current/deploy/update.sh --tarball /tmp/steadyfire-0.6.0-alpha.tar.gz
```

Wait about a minute for it to start, then update as usual:

```bash
sudo bash /opt/steadyfire/current/deploy/update.sh
```

### Rolling back

Stop the server and point `current` back at the previous release:

```bash
sudo systemctl stop steadyfire-server
ls /opt/steadyfire/releases/                     # the versions still on disk
sudo ln -sfn /opt/steadyfire/releases/<previous-version> /opt/steadyfire/current
```

If the update changed the database schema, you must also restore the backup taken just before it — an older server refuses to start against a newer database. The backup is named for the schema version it was taken *before* migrating to, e.g. `auto.db.bak-v3004-<timestamp>`; use the newest one. If there is no backup from the update's date, the update did not touch the database and you can skip this step.

```bash
ls -l /opt/steadyfire/data/auto.db.bak-*
sudo rm -f /opt/steadyfire/data/auto.db-wal /opt/steadyfire/data/auto.db-shm   # stale side files would corrupt the restore
sudo cp /opt/steadyfire/data/auto.db.bak-v<NNNN>-<timestamp> /opt/steadyfire/data/auto.db
```

Then start it again:

```bash
sudo systemctl start steadyfire-server
```

Anything changed in the app after the update (new routines, settings, devices) is lost when you restore the backup.

## Uninstall

```bash
sudo systemctl disable --now steadyfire-server matterjs-server
sudo rm /etc/systemd/system/steadyfire-server.service /etc/systemd/system/matterjs-server.service /etc/sudoers.d/steadyfire
sudo systemctl daemon-reload
sudo rm -rf /opt/steadyfire        # removes the database too — back it up first if you care
```

## More

- **[Optional features](OPTIONAL-FEATURES.md)** — Thread border router, text-to-speech voice alerts, email notifications, bootable backups
- **[Troubleshooting](TROUBLESHOOTING.md)** — known problems whose symptoms point the wrong way: slow sensors, a Thread network that went dark, Bluetooth pairing that finds nothing, missing emails, backups

## Vocabulary

| Term | Meaning |
|---|---|
| **Device** | A physical product (a plug, a sensor, a bulb) - the thing you can hold in your hand, or, if it's a TV or washing machine, hug. |
| **Service** | One capability of a device (many devices offer more than one service) |
| **Watch** | A condition that fires when something happens (state change, time, mode, …) Why call them watches instead of triggers? We call them watches because that is what they are doing, 24 hours a day, watching for a specific condition, and then they spend a fraction of a second firing a trigger.   |
| **Routine** | A series of Actions executed when a Watch fires (or you can run them manually) |
| **Mode** | Mutually exclusive system states (e.g. Home / Away / Bed); Watches can be tied to Modes |
| **Time-Curve** | A value that follows the time of day — e.g. brightness that dims through the evening. Assign one to a dimmable service and it automatically updates the brightness over time based on your settings. |
| **User Override** | Operating a device manually prevents Routines and Schedules from changing it — for a set number of minutes, or until you switch it back - your choice. |

## License

Copyright © 2026 Larry Steere.

SteadyFire is free software: you can redistribute it and/or modify it under the
terms of the [GNU Affero General Public License](LICENSE) as published by the
Free Software Foundation, either version 3 of the License, or (at your option)
any later version. It is distributed in the hope that it will be useful, but
**WITHOUT ANY WARRANTY** — without even the implied warranty of merchantability
or fitness for a particular purpose. See the license for details.

Because SteadyFire is a network-facing application, AGPL section 13 applies: if
you run a modified version and let others interact with it over a network, you
must offer those users the corresponding source.

Third-party code, artwork, and data bundled with the project are attributed in
[`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md). See the
[Disclaimer](DISCLAIMER.md) for suitability and liability terms beyond the
license's own warranty disclaimer.
