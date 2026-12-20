# SteadyFire

**One app for the household: it runs your home's Matter and YoLink devices, and keeps everyone's notes, to-do lists and calendar. It runs on a Raspberry Pi you own, and you use it from your phone.**

[![Latest release](https://img.shields.io/github/v/release/lsteere/SteadyFire)](https://github.com/lsteere/SteadyFire/releases/latest)
[![License: AGPL-3.0](https://img.shields.io/github/license/lsteere/SteadyFire)](LICENSE.md)

<p align="center">
  <img src=".github/screenshots/home.png" width="200" alt="Home: modes, devices, and what's coming up">
  <img src=".github/screenshots/device.png" width="200" alt="A device page">
  <img src=".github/screenshots/watch.png" width="200" alt="Editing a watch">
  <img src=".github/screenshots/organizer.png" width="200" alt="The Organizer: a shared to-do list">
</p>

SteadyFire is a smart-home server and a personal productivity app in one.

**The home half** puts your lights, locks, sensors, plugs, valves and thermostats in one place, and lets you decide what happens when something changes: *if the back door is left open for 10 minutes, tell me*; *at sunset, turn on the porch light*; *when the mode changes to Away, lock up*.

**The productivity half** is the household's notes, to-do lists and calendar. Each person keeps their own, and shares what they choose with everyone or with particular people.

Both are on the same Home screen, behind one sign-in, on your own server, with no Google or Apple account. You set it all up in the app, with no config files to edit. There's nothing to install on the phone either: the app runs in the browser, so you open your server's address and add it to your home screen. It works on a big screen too, but every page, the admin pages included, is designed for a phone first.

## Why SteadyFire

- **One app for the whole household.** Everyone gets their own sign-in. The app that turns on the porch light also holds the shopping list, the chores and the birthdays.
- **Made for people who aren't programmers.** Watches, routines, modes and schedules are built by choosing from plain-language lists.
- **Matter, directly.** The server pairs and controls Matter devices itself, over Wi-Fi or Thread, on your own network, with no cloud account in between. YoLink devices connect through your YoLink account.
- **Pair with your phone's Bluetooth.** The Pi's own Bluetooth only reaches about 3 m (10 ft). An Android phone held next to the device can do it instead.
- **Safety interlocks.** A rule can refuse a command that isn't safe right now (a door-and-lock kit won't lock while its door is open), whether a person or a routine sent it.
- **Thread you can see.** A map of your Thread network shows each device's path and signal to the border router. One script sets up a border router on the Pi with a USB Thread radio.
- **It looks after itself.** Firmware updates for Matter devices, an optional nightly bootable backup, a nightly database check, and operating system updates if you switch them on. SteadyFire itself updates from the app, and goes back by itself if the new version doesn't work. When something goes wrong, such as a device going offline, the network dropping, or a backup failing, it tells you.

Also: notifications in the app, by email, as a sound or spoken aloud; Ranges, which name the bands of any attribute ("Dry · Comfortable · Damp"), dew point included; brightness that follows the time of day; English and Spanish.

## More than devices: the Organizer

The Organizer is SteadyFire's personal productivity half.

- **Notes and to-do lists.** Each person's own, or shared with everyone or with the people you pick. To-dos can have a due date and be marked high priority.
- **A calendar of reminders.** They can be all-day, at a set time, or several days long, and can repeat every year for birthdays. Holidays and the server's special dates appear on the calendar too, the same ones your schedules use.
- **Coming Up on Home.** What's due shows on the Home screen, on the day or as many days ahead as you choose, beside your devices.
- **Works offline on the phone.** Edits made without a connection sync when it's back, and if two copies disagree, it shows you both.
- **Archived, never lost.** Slide a note or a finished to-do away and it's kept in the archive.

It works with no smart devices at all: Matter and YoLink both start switched off on a new install.

## Try it without moving your devices

A Matter device can be in more than one app at once. If yours are already in Apple Home, Google Home, SmartThings or Home Assistant, leave them there: in that app, choose the option to share or pair the device with another app, then type the code it gives you into SteadyFire's **Add Device → Enter Code**. Both apps control it from then on, so you can try SteadyFire on a spare Pi and take it away again without re-pairing anything.

## Before you start

**SteadyFire is beta software.** It's in daily use, but it's still changing quickly and may have bugs; see [Release status](DISCLAIMER.md#release-status).

> **⚠️ It is not a certified safety or security system.** Read the [Disclaimer](DISCLAIMER.md) before connecting locks, valves, sirens, or leak and smoke sensors.

## Requirements

| Component | Requirement |
|---|---|
| Hardware | Raspberry Pi 4/5 with 2+ GB of RAM, running headless, 4+ GB of RAM if running a UI. It will run on a Pi 3, but with 1 GB of RAM you will need to run it headless and limit optional features such as TTS. |
| OS | **Raspberry Pi OS, 64-bit only** — the only OS SteadyFire has been tested on. Other 64-bit Linux may work, but haven't been tested. The installer refuses to run on a 32-bit system. |
| Node.js | Nothing to do: the installer uses a Node.js 22 or newer that is already there, and otherwise installs its own copy (Node.js 24, kept apart from the rest of the system) |

> **⚠️ Read this one.** A Pi 3, 4, 5 or Zero 2 W is 64-bit *hardware* — but Raspberry Pi Imager will happily write the **32-bit** Raspberry Pi OS onto it, and then `uname -m` prints `armv7l` and SteadyFire won't install. Choose a **64-bit** image (in Raspberry Pi Imager, look under *Raspberry Pi OS (other)* if the 64-bit build isn't offered as the default). There is no way to convert an existing 32-bit install — it needs a fresh card.
>
> Older boards — the Pi 1, Pi 2, and the original Pi Zero and Zero W — are 32-bit hardware. They can't run a 64-bit OS, so SteadyFire can't be installed on them at all.

## Install

1. **Check the Pi is 64-bit.** This must print `aarch64` (see the warning above if it doesn't):

   ```bash
   uname -m
   ```

2. **Download the install script** from the latest release:

   ```bash
   curl -fsSL https://github.com/lsteere/SteadyFire/releases/latest/download/install.sh -o install.sh
   ```

3. **Run it:**

   ```bash
   sudo bash install.sh
   ```

   It checks the machine meets the requirements, installs the latest release to `/opt/steadyfire/`, creates the database, and starts the `steadyfire-server` service. Matter and YoLink are both installed and both start switched off: you switch on the ones you use, in the app (below).

4. **Note the setup code** printed at the end of the install. It proves you are the person who installed the server, so nobody else on your network can claim it first. Lost it? Run `sudo cat /opt/steadyfire/setup-code`; the file is deleted once the admin account exists.

6. **Open `http://<your-server-ip>:8443`** in a browser and create the admin account: enter your email and the setup code, then choose your password. Additional users are added later by invitation from **User Admin**. Home then shows **Getting Started** cards with the next steps: dismiss any you don't want. On an Android 17 or newer phone, the browser needs the **Nearby devices** permission to open this address: see [The app won't open on an Android phone](TROUBLESHOOTING.md#the-app-wont-open-on-an-android-phone).

### Running the server

```bash
# shut it down
sudo systemctl stop steadyfire-server

# start it again
sudo systemctl start steadyfire-server

# stop and start in one step
sudo systemctl restart steadyfire-server

# is it running?
systemctl status steadyfire-server
```

The service starts by itself at boot, so `stop` only lasts until the next restart. To keep it off across reboots, use `sudo systemctl disable --now steadyfire-server` instead.

To watch the server's log live (Ctrl+C to quit):

```bash
journalctl -u steadyfire-server -f -o cat
```

See [Reading the service logs](TROUBLESHOOTING.md#reading-the-service-logs) for more.

### Keep it on your home network

> **⚠️ Never port-forward SteadyFire to the internet.** The app is served over plain HTTP, so anything sent to it — passwords included — crosses the network unencrypted, and it controls devices such as locks and valves. It is built to be reached only from inside your home network.

To use the app away from home, connect to your home network through a VPN first — [Tailscale](https://tailscale.com) or [WireGuard](https://www.wireguard.com) are both free and simple to set up. To encrypt the connection inside the house too, see [Securing your install](SECURITY.md#securing-your-install).

## Updating

When a newer version is released, the admins get a notice on Home, and the **System Maintenance** page shows "Update available" next to the version. Nothing is installed until you do it, in either of two ways.

### From the app

As an admin, open **System Maintenance → Server Update** and press **Update now**. **What's new** there shows what has changed.

The update takes a few minutes. The server restarts partway through and can't be reached for about a minute: the app shows that it has lost its connection, and carries on when the server is back.

**If the new version doesn't work, the server goes back by itself.** The new version has ten minutes to start, keep running, and reconnect to Matter and YoLink if they were connected before. If it can't, or the power goes out partway through, the server returns to the version it had, with its database and settings as they were, and the admins get a notice saying why. Changes made in the app during the update may be undone when that happens.

**Version 0.15.1 and earlier don't have the Server Update card.** Update those from a terminal once; after that, you can update from the app. On a server that can't be updated from the app, the card says why.

### From a terminal

Run this on the server:

```bash
sudo bash /opt/steadyfire/current/deploy/update.sh
```

This installs the latest **published release** on GitHub. If you already have it, the script says "Already up to date" and changes nothing. If you installed somewhere other than `/opt/steadyfire` (with `--prefix`), run the `update.sh` inside that directory instead.

The update takes care of everything, including Matter, but unlike one from the app, it doesn't go back by itself if the new version has a problem.

A server that has missed several updates may need to pass through an intermediate release first. The script does this by itself, restarting once for each release in between; if a step can't be done (no internet connection, say), it stops on the last release it reached and prints the commands to finish by hand. **Update now** can't do this, and tells you to update from a terminal instead.

### Going back to an earlier version

Either way, the new version is unpacked next to the old one, and the database is backed up automatically before any schema migration. SteadyFire keeps the **3 most recent releases** and the **3 most recent database backups**, pruning anything older on each update.

To go back to the previous release, see [Rolling back an update](TROUBLESHOOTING.md#rolling-back-an-update).

## Matter devices

1. **Switch Matter on.** In the app, open **System Settings → Protocol Adapters → Matter**, switch on **Enable Matter**, and press **Save**. The server restarts.
2. **Wi-Fi devices only: enter your Wi-Fi details.** On the same page, under **Wi-Fi Credentials**, press **Set**, enter your network name and password, and save. A new Wi-Fi device is given these when it is added.
3. **Thread devices only: set up a Thread border router.** See [Thread devices](OPTIONAL-FEATURES.md#thread-devices-openthread-border-router).
4. **Put the device in pairing mode** (see its instructions). A new device is usually added over Bluetooth. The server's reaches about 3 m (10 ft). An Android phone can use its own instead, next to the device: in a browser that can do it, or with the small [SteadyFire Helper](#steadyfire-helper-for-android) app.
5. **Add it.** Press **+** (**Add Device**) on Home or on the Devices page, then scan the device's Matter QR code or type its setup code. A device that is found by itself shows up on Home under **Newly Discovered Devices** — press **Add** there instead. Most devices finish in under a minute; battery locks can take several.
6. **Name it.** The device appears on Home under **Newly Commissioned Devices**, where you give it a name and a location.

Scanning a QR code needs the camera, which a browser only allows over HTTPS; over plain HTTP, use **Enter Code**.

## SteadyFire Helper for Android

SteadyFire Helper is a small, optional Android app that lends a phone's Bluetooth to your server while you add a Matter device. The server's own Bluetooth reaches only about 3 m (10 ft); with the helper, you hold the phone next to the device instead. It does nothing the rest of the time.

A browser such as Chrome can lend the phone's Bluetooth without it, but only over HTTPS. The helper also works over plain HTTP, the way the app is normally reached, and with any browser, Firefox included.

It needs Android 8 or newer, and Matter switched on. There is no iPhone version.

> **⚠️ Read [the helper's section of the Disclaimer](DISCLAIMER.md#the-steadyfire-helper-app-for-android) first.** While it runs, your server can use the phone's Bluetooth to reach any nearby Bluetooth device, so only use it with a server you run yourself or fully trust.

1. **Open the install page on the phone:** `http://<your-server-ip>:8443/helper/en.html`, or in the app, **My Settings → How to install the SteadyFire Helper**. Your server offers the helper that matches its own release.
2. **Download and install it.** It does not come from an app store, so Android warns you about it and asks whether your browser may install apps. On a Samsung phone, Auto Blocker has to be off while you install it; turn it back on afterward. The page walks you through each step.
3. **Add a device with it.** In SteadyFire on that phone, press **+**, then **Search with this phone**. The helper opens and lists the devices nearby that are waiting to be added: choose one, type its code and press **Pair**. The first time, the helper asks you to accept its disclaimer, whether to help your server, and whether it may reach nearby devices. From then on, SteadyFire uses it on that phone by itself.

The helper does not update itself. When your server has a newer one, **My Settings** and **Add Device** say so: install it again from the same page, and it replaces the one you have.

## YoLink devices

1. **Get your YoLink credentials.** In the YoLink phone app, go to **Settings → Account → Advanced Settings → User Access Credentials** and create a set. Note the **User Access ID (UAID)** and the **Secret Key**.
2. **Open the YoLink page** in SteadyFire: **System Settings → Protocol Adapters → YoLink**.
3. **Switch on Enable YoLink.**
4. **Enter the UAID and the Secret Key** under **Account Credentials**.
5. **Press Save.** The server restarts and connects to your YoLink account.
6. **Name your devices.** Every device in your YoLink account appears on Home under **Newly Commissioned Devices**, where you give each one a name and a location. A device you add to the YoLink app later appears there after the server next restarts — press **Restart SteadyFire Service** on the **Power** card of the **System Maintenance** page, or run `sudo systemctl restart steadyfire-server`.

## Operating system updates

SteadyFire can also keep the operating system itself up to date, every package including the Raspberry Pi's kernel and firmware. Switch it on in **System Settings → Advanced Features → Server: Operating System Updates**; its card, with the time, the last run and **Update now**, is on the **System Maintenance** page, below Backup. It is off until you switch it on, on a fresh install too, since it changes the whole machine. With a bootable backup scheduled, the updates are installed as soon as each scheduled backup finishes, so the copy just made is the way back from a bad update; without one, they are installed at a time you choose (3:00 AM unless you change it). Services that need it are restarted, and the system restarts itself when an update needs that. The first run installs `unattended-upgrades` and `needrestart`; neither changes what `apt` does when you run it yourself.

This needs a system that installs its software with `apt`. Elsewhere the card says it is not available.

## Nightly upkeep

Each night SteadyFire looks after itself in one order: the bootable backup (if you have one scheduled), then the database, then the operating system updates (if switched on). The database step checks its consistency, counts what each log keeps, and compacts it, giving deleted rows' space back to the disk, but only once at least a quarter of the file, and 20 MB, is free space. With no backup scheduled, the upkeep runs at the operating system updates' time, or 3:00 AM. The results are on the **System** card of the **System Maintenance** page.

## Uninstall

The last line removes the database too — back it up first if you care.

```bash
sudo systemctl disable --now steadyfire-server
sudo systemctl disable --now steadyfire-wifi-reconnect.timer
sudo systemctl disable steadyfire-update-recover
sudo rm -f /etc/systemd/system/steadyfire-*.service /etc/systemd/system/steadyfire-*.timer
sudo rm -f /usr/local/sbin/steadyfire-* /etc/sudoers.d/steadyfire
sudo rm -f /etc/sysctl.d/60-thread-routes.conf /etc/systemd/journald.conf.d/60-steadyfire-persistent.conf
sudo rm -f /etc/needrestart/conf.d/50-steadyfire.conf
sudo rm -rf /usr/local/lib/steadyfire /var/lib/steadyfire
sudo systemctl daemon-reload
sudo rm -rf /opt/steadyfire
```

A message that a unit "does not exist" is fine: this server never had that one.

If you set up voice alerts or bootable backups, remove those too:

```bash
sudo systemctl disable --now piper-tts
sudo rm -f /etc/systemd/system/piper-tts.service /etc/sudoers.d/steadyfire-backup
sudo systemctl daemon-reload
```

A Thread border router you set up on this machine stays. Unless another app uses its Thread network, turn it off too:

```bash
sudo systemctl disable --now otbr-agent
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

SteadyFire is free software: you can redistribute it and/or modify it under the terms of the [GNU Affero General Public License](LICENSE.md) as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but **WITHOUT ANY WARRANTY** — without even the implied warranty of merchantability or fitness for a particular purpose. See the license for details.

The SteadyFire Helper, an Android app your server offers for download, is part of SteadyFire ([`helper/android/`](helper/android/)) and under the same license. Its own **Licenses** screen holds the license texts and the third-party notices.

Because SteadyFire is a network-facing application, AGPL section 13 applies: if you run a modified version and let others interact with it over a network, you must offer those users the corresponding source.

SteadyFire as a whole is AGPL-3.0-or-later. The only exceptions are three files under the [MIT License](licenses/MIT.txt), as their headers say: `server/classes/client/tunnel/Protocol.js` and `Acme.js` (the remote-access tunnel protocol and certificate client) and `shared/Brand.js`. The remote-access relay, a separate program, uses them. The MIT terms cover those three files only, never the rest of the project.

Third-party code, artwork, and data bundled with the project are attributed in [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md). See the [Disclaimer](DISCLAIMER.md) for suitability and liability terms beyond the license's own warranty disclaimer.
