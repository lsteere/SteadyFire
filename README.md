# SteadyFire

What is SteadyFire? A home automation platform built on Node.js, React, and JavaScript that connects to and controls your smart-home devices: Matter and YoLink (Web). Why Matter and YoLink? Because those are the two we currently use in our home. Others may be added if enough people ask - the software architecture is deliberately protocol agnostic, so adding other protocols is relatively straightforward.

SteadyFire server is designed to run on a Raspberry Pi 4 or 5 — running the **64-bit** Raspberry Pi OS. The user interface is a phone-friendly web app - no install needed for the app since it uses a PWA architecture. Just point your browser at your SteadyFire server and you're good to go. The app also works well on larger screens but is designed and optimized for small, phone-sized screens - even the server admin features.

> **⚠️ Read the [Disclaimer](DISCLAIMER.md) before connecting anything safety- or security-related** (locks, valves, sirens, leak/smoke sensors). SteadyFire is not a certified life-safety or security system — see the disclaimer for what that means and why it matters.

## Requirements

| Component | Requirement |
|---|---|
| Hardware | Raspberry Pi 4/5 with 2+ GB of RAM, running headless, 4+ GB of RAM if running a UI. It will run on a Pi 3, but with 1 GB of RAM you will need to run it headless and limit optional features such as TTS. |
| OS | **Raspberry Pi OS, 64-bit only** — the only OS SteadyFire has been tested on. Other 64-bit Linux will probably work, but hasn't been tested. The installer refuses to run on a 32-bit system. |
| Node.js | **22+ required, 24.x recommended — install this before installing SteadyFire** |

Check your Pi before you start — this must print `aarch64`:

```bash
uname -m
```

> **⚠️ Raspberry Pi owners, read this one.** A Pi 3, 4, 5 or Zero 2 W is 64-bit *hardware* — but Raspberry Pi Imager will happily write the **32-bit** Raspberry Pi OS onto it, and then `uname -m` prints `armv7l` and SteadyFire won't install. Choose a **64-bit** image (in Raspberry Pi Imager, look under *Raspberry Pi OS (other)* if the 64-bit build isn't offered as the default). There is no way to convert an existing 32-bit install — it needs a fresh card.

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

The script checks your machine meets the requirements, downloads the latest release to `/opt/steadyfire/`, creates the SQLite database, and sets up and starts the `steadyfire-server` systemd service.

**Matter is included by default.** It runs inside the server, through the [@matter/main](https://github.com/matter-js/matter.js) library, so there is nothing else to install. If you only use YoLink, install with `sudo bash install.sh --no-matter`.

After the install completes, open `http://<your-server-ip>:8443` in a browser. **The first login creates the admin account** — enter your email and the **setup code** printed at the end of the install, then choose your password. The code proves you are the person who installed the server, so nobody else on your network can claim it first. Lost it? Run `sudo cat /opt/steadyfire/setup-code` on the server; the file is deleted once the account exists. Additional users are added later by invitation from **User Admin**.

### Keep it on your home network

> **⚠️ Never port-forward SteadyFire to the internet.** The app is served over plain HTTP, so anything sent to it — passwords included — crosses the network unencrypted, and it controls devices such as locks and valves. It is built to be reached only from inside your home network.

To use the app away from home, connect to your home network through a VPN first — [Tailscale](https://tailscale.com) or [WireGuard](https://www.wireguard.com) are both free and simple to set up. To encrypt the connection inside the house too, see [Securing your install](SECURITY.md#securing-your-install).

## YoLink devices

In the app: **System Settings → Protocol Adapters → YoLink** — switch on **Enable YoLink**, enter your **User Access ID (UAID)** and **Secret Key**, and save (the server restarts to connect). Credentials come from the YoLink app: Settings → Account → Advanced Settings → User Access Credentials.

## Updating

When a new release is available, the System card on the **System Maintenance** page shows an "Update available" badge next to the version. To install it, run this on the server:

```bash
sudo bash /opt/steadyfire/current/deploy/update.sh
```

This installs the latest **published release** on GitHub. If you already have it, the script says "Already up to date" and changes nothing. If you installed somewhere other than `/opt/steadyfire` (with `--prefix`), run the `update.sh` inside that directory instead.

The update takes care of everything, including Matter. The new version is unpacked next to the old one, the database is backed up automatically before any schema migration, and the previous release stays on disk. SteadyFire keeps the **3 most recent releases** and the **3 most recent database backups**, pruning anything older on each update.

A server that has missed several updates may need to pass through an intermediate release first. The update does this by itself, restarting once for each release in between; if a step can't be done (no internet connection, say), it stops on the last release it reached and prints the commands to finish by hand.

To go back to the previous release, see [Rolling back an update](TROUBLESHOOTING.md#rolling-back-an-update).

## Operating system updates

SteadyFire can also keep the operating system itself up to date, every package including the Raspberry Pi's kernel and firmware. Switch it on in **System Settings → User Interface → Features → Server: Operating System Updates**; its card, with the time, the last run and **Update now**, is on the **System Maintenance** page, below Backup. It is off until you switch it on, on a fresh install too, since it changes the whole machine. With a bootable backup scheduled, the updates are installed as soon as each scheduled backup finishes, so the copy just made is the way back from a bad update; without one, they are installed at a time you choose (3:00 AM unless you change it). Services that need it are restarted, and the system restarts itself when an update needs that. The first run installs `unattended-upgrades` and `needrestart`; neither changes what `apt` does when you run it yourself.

This needs a system that installs its software with `apt`. Elsewhere the card says it is not available.

## Nightly upkeep

Each night SteadyFire looks after itself in one order: the bootable backup (if you have one scheduled), then the database, then the operating system updates (if switched on). The database step checks its consistency, counts what each log keeps, and compacts it, giving deleted rows' space back to the disk, but only once at least a quarter of the file, and 20 MB, is free space. With no backup scheduled, the upkeep runs at the operating system updates' time, or 3:00 AM. The results are on the **System** card of the **System Maintenance** page.

## Uninstall

```bash
sudo systemctl disable --now steadyfire-server
sudo rm /etc/systemd/system/steadyfire-server.service /etc/sudoers.d/steadyfire
sudo rm -f /etc/systemd/system/steadyfire-os-update.service /usr/local/sbin/steadyfire-os-update
sudo rm -rf /var/lib/steadyfire
sudo systemctl daemon-reload
sudo rm -rf /opt/steadyfire        # removes the database too — back it up first if you care
```

If you set up voice alerts or bootable backups, remove those too:

```bash
sudo systemctl disable --now piper-tts
sudo rm -f /etc/systemd/system/piper-tts.service /etc/sudoers.d/steadyfire-backup /usr/local/sbin/steadyfire-backup
sudo rm -rf /usr/local/lib/steadyfire
sudo systemctl daemon-reload
```

## More

- **[Optional features](OPTIONAL-FEATURES.md)** — Thread border router, text-to-speech voice alerts, email notifications, bootable backups
- **[Troubleshooting](TROUBLESHOOTING.md)** — service logs, rolling back an update, and known problems whose symptoms point the wrong way: slow sensors, a Thread network that went dark, Bluetooth pairing that finds nothing, missing emails, backups
- **[Security](SECURITY.md)** — encrypting the connection, sign-in limits, and reporting a vulnerability

## Vocabulary

| Term | Meaning |
|---|---|
| **Device** | A physical product (a plug, a sensor, a bulb) - the thing you can hold in your hand, or, if it's a TV or washing machine, hug. |
| **Service** | One capability of a device (many devices offer more than one service) |
| **Watch** | A condition that fires when something happens (state change, time, mode, …). Not a "trigger", because what it does all day is watch. |
| **Routine** | A series of Actions executed when a Watch fires (or you can run them manually) |
| **Mode** | Mutually exclusive system states (e.g. Home / Away / Bed) |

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

Three files are under the [MIT License](LICENSE-MIT) instead, as their headers
say: `server/classes/client/tunnel/Protocol.js` and `Acme.js` (the remote-access
tunnel protocol and certificate client) and `shared/Brand.js`. The remote-access
relay, a separate program, uses them.

Third-party code, artwork, and data bundled with the project are attributed in
[`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md). See the
[Disclaimer](DISCLAIMER.md) for suitability and liability terms beyond the
license's own warranty disclaimer.
