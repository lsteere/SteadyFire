# Installing RapidFyer (Alpha)

RapidFyer is a self-hosted home automation server for Matter and YoLink
devices. This guide installs it on a dedicated Linux box — a Raspberry Pi 5
running 64-bit Raspberry Pi OS is the reference setup.

> **Alpha software.** Expect rough edges. Please report problems via GitHub
> Issues and include the versions shown on the app's System card.

## Supported environment

| | Tested / supported |
|---|---|
| OS | Raspberry Pi OS (64-bit), Debian 12+, Ubuntu 22.04+ (other systemd Linux likely works) |
| Architecture | arm64, x86_64 |
| Node.js | 22+ required, **24.x recommended** |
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

The script:

1. checks your machine meets the requirements (and says exactly what's missing if not),
2. downloads the latest release to `/opt/rapidfyer/releases/<version>/`,
3. creates your `config.json` (SQLite database, stored in `/opt/rapidfyer/data/`),
4. sets up **matterjs-server**, the Matter middleware service,
5. creates and starts the `rapidfyer-server` and `matterjs-server` systemd services.

Then open `http://<your-server-ip>:8443` in a browser. **The first login
creates the admin account** — enter the email and password you want to use.
Additional users are added later by invitation from the Users page.

### While the repo is private (pre-publication testing)

Release assets on a private repo need a GitHub token. Set `GITHUB_TOKEN`
(a PAT with repo read access, or `gh auth token`) and pass it through sudo:

```bash
sudo GITHUB_TOKEN=ghp_yourtoken bash install.sh
```

`update.sh` accepts the same variable. Once the repo is public, no token
is needed and this section disappears.

## Updating

The System card in the app shows a notice when a new release is available.
To install it:

```bash
sudo bash /opt/rapidfyer/current/deploy/update.sh
```

Updates are safe by design: the new version is unpacked next to the old one,
the database is backed up automatically before any schema migration, and the
previous release stays on disk. To roll back, point the `current` symlink at
the previous release directory, restore the matching `auto.db.bak-*` file
from `/opt/rapidfyer/data/`, and restart the service.

## Where things live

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

Service logs: `journalctl -u rapidfyer-server -f` and
`journalctl -u matterjs-server -f`.

## Thread devices: OpenThread Border Router

Matter-over-WiFi/Ethernet devices work out of the box. Matter-over-**Thread**
devices additionally need a Thread border router with a Thread radio (USB
dongle, e.g. nRF52840). Setting up OTBR is hardware-specific and not automated
by the installer — follow the official guide at
<https://openthread.io/guides/border-router> and make sure `otbr-agent` runs as
a systemd service so it survives reboots and dongle re-plugs.

If your firewall runs `ufw`, allow the Matter/Thread UDP traffic — otherwise
sleepy Thread devices can appear to respond slowly after idle periods.

## YoLink devices

Enable YoLink in `config.json` (`yolink.enabled: true`, plus your UAC ID) and
put the UAC secret in `/opt/rapidfyer/.env` as `YOLINK_UAC_SECRET`. Credentials
come from the YoLink app: Settings → Account → Advanced Settings → User Access
Credentials.

## Uninstall

```bash
sudo systemctl disable --now rapidfyer-server matterjs-server
sudo rm /etc/systemd/system/rapidfyer-server.service /etc/systemd/system/matterjs-server.service
sudo systemctl daemon-reload
sudo rm -rf /opt/rapidfyer        # removes the database too — back it up first if you care
```
