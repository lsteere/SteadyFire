# RapidFyer

A protocol-agnostic home automation platform built on Node.js. It connects to your smart-home devices (Matter and YoLink first, with other protocols possible), watches for events through **Watches**, and responds by running **Routines** — a series of Actions you define. It runs on a Raspberry Pi 5 or any mainstream Linux machine.

> **Alpha software.** Expect rough edges. Please report problems via GitHub Issues and include the versions shown on the app's System card.

> **⚠️ Read the [Disclaimer](DISCLAIMER.md) before connecting anything safety- or security-related** (locks, valves, sirens, leak/smoke sensors). RapidFyer is not a certified life-safety or security system — see the disclaimer for what that means and why it matters.

## Requirements

| | |
|---|---|
| OS | Raspberry Pi OS (64-bit), Debian 12+, Ubuntu 22.04+ (other systemd Linux likely works) — no Docker required or supported |
| Architecture | arm64, x86_64 |
| Node.js | **22+ required, 24.x recommended — install this before installing RapidFyer** |
| Hardware | Raspberry Pi 4/5 or any comparable box |

Install Node.js 24 if you don't have it (Debian-family):

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs git curl
```

## Install

Download the install script from the latest release and run it:

```bash
curl -fsSL https://github.com/lsteere/RapidFyer/releases/latest/download/install.sh -o install.sh
sudo bash install.sh
```

The script checks your machine meets the requirements, downloads the latest release to `/opt/rapidfyer/`, creates the SQLite database, and sets up and starts the `rapidfyer-server` and `matterjs-server` systemd services.

**Matter is included by default.** The installer clones and sets up [matterjs-server](https://github.com/matter-js/matterjs-server) (the Matter protocol bridge) for you — you don't need to install it yourself. If you only use YoLink, install with `sudo bash install.sh --no-matter` to skip the whole Matter stack; it then shows as "not configured" rather than down. To add Matter later, re-run the installer *without* that flag, then turn Matter on under **Server Config → Matter** — the in-app toggle alone won't work if the middleware was never installed.

After the install completes, open `http://<your-server-ip>:8443` in a browser. **The first login creates the admin account** — enter the email and password you want to use. Additional users are added later by invitation from the Users page.

Service logs, if you need them:

```bash
journalctl -u rapidfyer-server -f
journalctl -u matterjs-server -f
```

## YoLink devices

In the app: **Server Config → Protocol Adapters → YoLink** — switch Enable on, enter your UAC ID and secret, and save (the server restarts to connect). Credentials come from the YoLink app: Settings → Account → Advanced Settings → User Access Credentials.

## Updating

The System card in the app shows a notice when a new release is available. To install it:

```bash
sudo bash /opt/rapidfyer/current/deploy/update.sh
```

Updates are safe by design: the new version is unpacked next to the old one, the database is backed up automatically before any schema migration, and the previous release stays on disk. To roll back, point the `current` symlink at the previous release directory, restore the matching `auto.db.bak-*` file from `/opt/rapidfyer/data/`, and restart the service.

Disk cleanup is automatic — RapidFyer keeps the **3 most recent releases** and the **3 most recent database backups**, pruning anything older on each update.

## Uninstall

```bash
sudo systemctl disable --now rapidfyer-server matterjs-server
sudo rm /etc/systemd/system/rapidfyer-server.service /etc/systemd/system/matterjs-server.service
sudo systemctl daemon-reload
sudo rm -rf /opt/rapidfyer        # removes the database too — back it up first if you care
```

## More

- **[Optional features](optional-features.md)** — Thread border router, text-to-speech voice alerts, email notifications
- **[Troubleshooting](troubleshooting.md)** — start here if devices report slowly or you run a firewall
- **[Developer guide](Developer.md)** — architecture, running from a clone, adding device types

## Vocabulary

| Term | Meaning |
|---|---|
| **Device** | A physical product (a plug, a sensor, a bulb) |
| **Service** | One capability of a device (a multi-sensor exposes several services) |
| **Watch** | A condition that fires when something happens (state change, time, mode, …) |
| **Routine** | A series of Actions executed when a Watch fires (or run manually) |
| **Mode** | Mutually exclusive system states (e.g. Home / Away / Night); Watches can be tied to Modes |

## License

RapidFyer is licensed under [AGPL-3.0-or-later](LICENSE). Third-party code,
artwork, and data bundled with the project are attributed in
[`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md). See the
[Disclaimer](DISCLAIMER.md) for suitability and liability terms beyond the
license's own warranty disclaimer.
