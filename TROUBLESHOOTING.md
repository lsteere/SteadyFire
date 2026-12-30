# Troubleshooting

Problems that are known to happen, where the symptom tends to point at the wrong
culprit. Each entry says what you'll see, what is really going on, and what to
do about it.

**Opening the app**
- [The app won't open on an Android phone](#the-app-wont-open-on-an-android-phone)

**Devices and Thread**
- [Sensors and buttons report late; plugs and bulbs are instant](#slow-or-delayed-device-reports-firewall)
- [Every Thread device went offline after the USB radio was unplugged or bumped](#the-whole-thread-network-went-dark-after-the-usb-radio-was-unplugged)
- [One sleepy Thread sensor stays offline after a border-router outage](#a-sleepy-thread-sensor-stays-offline-after-an-outage)
- [A device you deleted in the YoLink app is still listed](#a-device-deleted-in-the-yolink-app-is-still-listed)

**Adding devices**
- [Bluetooth is on, but adding a device finds nothing](#bluetooth-is-on-but-adding-a-device-finds-nothing)
- [Adding a lock seems to hang](#adding-a-lock-seems-to-hang)

**Email**
- [Invite and password-reset emails never arrive](#invite-and-password-reset-emails-never-arrive)

**Server**
- [Reading the service logs](#reading-the-service-logs)
- [Rolling back an update](#rolling-back-an-update)
- [Reboot or Shut Down says it is not permitted](#reboot-or-shut-down-says-it-is-not-permitted)

**Backups**
- [The Backup page asks for a one-time setup](#the-backup-page-asks-for-a-one-time-setup)
- [A disk is listed but can't be used](#a-disk-is-listed-but-cant-be-used)
- [Booted from the backup disk, but no "running from the backup" notice](#booted-from-the-backup-disk-but-no-running-from-the-backup-notice)
- [Matter devices don't respond for a minute during a backup](#matter-devices-dont-respond-for-a-minute-during-a-backup)

---

## Opening the app

### The app won't open on an Android phone

**Symptom:** on a phone with Android 17 or newer, the browser can't open
`http://<your-server-ip>:8443`. The page usually loads for a while and then
times out. The same address works on a computer, and ordinary websites work on
the phone.

**Cause:** Android 17 makes an app get permission before it can reach anything
on your home network, and your server is on your home network. The browser is
the app that needs it, so it is stopped before SteadyFire can load or show a
message. Android calls the permission **Nearby devices**, the same one it uses
for Bluetooth, so it can look as if SteadyFire is asking for Bluetooth. It
isn't: opening the app doesn't use Bluetooth.

**Fix:** on the phone, go to **Settings → Apps →** your browser **→ Permissions
→ Nearby devices** and choose **Allow**, then open the address again. The
wording can differ a little from phone to phone. Do this once for each browser
you use, on each phone.

If **Nearby devices** isn't listed there, update the browser and look again. If
it is allowed and the address still doesn't open, check that the phone is on
your home Wi-Fi.

---

## Devices and Thread

### Slow or delayed device reports (firewall)

**Symptom:** battery-powered or "sleepy" devices (motion/presence sensors,
buttons, door sensors — especially Thread devices) take **30 seconds to
several minutes** to report changes, while "plugged-in" devices respond
instantly. No errors appear in any log. Commands *to* the slow device work
fine; it's only the device's own reports that lag.

Troubleshooting these symptoms may point convincingly at the Thread network,
the device, or the Matter stack, and every one of them may be innocent.

**Cause:** the Matter controller listens on a **random UDP port** that changes
every restart, so a firewall in its default configuration (e.g. `ufw` with
"deny incoming") has no rule that admits device messages. Devices only get
through while the firewall's connection tracking still remembers recent
outbound traffic to them — a window of roughly **2 minutes**. Devices that chat
constantly (plugs, bulbs, switches) keep that window open forever and work
perfectly. Devices that stay quiet to save battery often miss the window, and
the kernel **silently discards their reports** — including their periodic
subscription keepalives and even their attempts to re-establish a secure
session. SteadyFire logs nothing about it, because the Matter software never
receives the packets.

The delayed response you *do* eventually get comes from the controller's own
timeout cycle: when a device's subscription expires (look for
`Subscription … timed out after 5m 39s` repeating in the server's logs —
that line repeating every cycle is the telltale sign of this problem), the
controller reaches out itself, and the device's stale report rides in on that
exchange.

**Fix:** allow inbound traffic from your devices. Which rule you need for
Thread devices depends on whether this server runs its own Thread border
router. `ip link show wpan0` tells you: it lists the interface if it does, and
says it does not exist if it doesn't.

*With its own border router*, the simplest safe rule is to accept everything
arriving on the Thread radio interface — only your own commissioned, encrypted
Thread mesh exists on it:

```
sudo ufw allow in on wpan0
```

(For firewalld: add `wpan0` to a trusted zone. For raw nftables/iptables:
accept input on `wpan0`.)

*Without one*, Thread messages reach this server through another border router
on your network, so they arrive on the regular network interface and the
`wpan0` rule does nothing. This also happens to a server that **used to** have
a Thread radio: the symptom starts when the radio is removed or switched off.
Allow Matter messages from local (`fd…`) addresses instead, with your own
interface name in place of `wlan0` (`eth0` on a wired server):

```
sudo ufw allow in on wlan0 proto udp from fd00::/8 port 5540 to any
```

(5540 is the port the devices send *from*, which doesn't change.)

To see whether `ufw` is dropping device messages, look for them in the kernel
log. Any lines here from your devices' addresses confirm it:

```
sudo journalctl -k | grep "UFW BLOCK" | grep "SPT=5540"
```

If you have quiet **Wi-Fi** Matter devices showing the same symptom, you will
also need to allow inbound UDP from your LAN subnet, since their traffic
arrives on your regular network interface and the `fd…` rule above may not
match their addresses. A rule for the controller's own port is impossible,
because that port is ephemeral.

### The whole Thread network went dark after the USB radio was unplugged

**Symptom:** every Thread device goes offline at once after the Thread USB
radio (dongle) was unplugged, bumped, or the USB bus reset. Plugging it back in
doesn't bring them back, and restarting SteadyFire doesn't either. The System Monitor's **Thread** pip reads down.

**Cause:** the Thread network is run by the border-router program, `otbr-agent`,
which talks to the dongle. When the dongle disappears, `otbr-agent` exits. Many
border-router installs start it with an old-style init script that nothing
watches, so it is never started again. With no `otbr-agent` running, the radio
has no driver at all. Restarting SteadyFire can't help, because SteadyFire
doesn't own that program.

To confirm: `sudo ot-ctl state` answers `Connection refused`, and
`journalctl -u otbr-agent` shows `RCP device disconnected`.

**Fix:** run `otbr-agent` as a systemd service that restarts itself. Create
`/etc/systemd/system/otbr-agent.service`:

```
[Unit]
Description=OpenThread Border Router Agent
After=network.target

[Service]
Type=simple
EnvironmentFile=-/etc/default/otbr-agent
ExecStart=/usr/sbin/otbr-agent -v $OTBR_AGENT_OPTS
Restart=always
RestartSec=3
StartLimitIntervalSec=0

[Install]
WantedBy=multi-user.target
```

Then in `/etc/default/otbr-agent`, point the radio at its **stable** name under
`/dev/serial/by-id/` (list them with `ls /dev/serial/by-id/`) instead of
`/dev/ttyUSB0`, which can change when the USB bus re-enumerates. Finally:

```
sudo systemctl daemon-reload
sudo systemctl enable --now otbr-agent
```

From then on, an unplugged radio brings the network back within seconds of
being plugged in again.

### A sleepy Thread sensor stays offline after an outage

**Symptom:** after the border router or its radio was down for a while (an hour
or more), most Thread devices come back on their own, but one or two
battery-powered sensors stay offline even though the Thread pip is up again.

**Cause:** battery devices spend most of their time asleep and give up looking
for their network after a while. Separately, the server may have stopped
retrying a device it marked unavailable during the outage. Either way, nothing
is wrong with the device or its pairing.

**Fix:** power-cycle the sensor (take the battery out for a few seconds, or
press its reset/wake button briefly — **not** a long press, which factory-resets
many devices). If it still doesn't appear within a few minutes, restart the
server so it reconnects to every device:

```
sudo systemctl restart steadyfire-server
```

### A device deleted in the YoLink app is still listed

**Symptom:** you removed a device in the YoLink app, but SteadyFire still lists
it. Until the server next restarts it may even show its last state as if
nothing happened; after a restart it shows as offline.

**Cause:** SteadyFire keeps a device's record (its name, room, watches, group
memberships) until you remove it, so that a device which merely loses its
connection doesn't lose its setup. A device deleted at YoLink simply stops
being reported, and SteadyFire reads YoLink's device list only when it starts.

**Fix:** open the device and use **Remove** — no restart needed. SteadyFire
first asks YoLink whether it still has the device:

- **YoLink no longer has it:** it is removed here, and any watch that pointed
  at it is flagged so you can point it at something else.
- **YoLink still has it:** you're told to remove it in the YoLink app first.
- **YoLink can't be reached right now:** nothing is removed, and you're asked
  to try again in a minute.

---

## Adding devices

### Bluetooth is on, but adding a device finds nothing

**Symptom:** adding a Matter device fails with "No commissionable device was
discovered", even though Bluetooth is switched on, the device is in pairing
mode and right next to the server. Often it worked before.

**Cause:** pairing a new Matter device uses Bluetooth, and the Matter middleware
runs as an ordinary user. Linux only lets an ordinary program use the Bluetooth
radio directly if the Node.js program file carries a special permission. The
installer grants it, but **upgrading Node.js** (for example with
`sudo apt upgrade`) replaces that file, and the new one doesn't have the
permission. Nothing reports an error: the scan just finds nothing.

**Fix:** the **Bluetooth** card on **System Settings** shows a warning when this
has happened, with the two commands that fix it and **Copy** buttons. They are:

```
sudo setcap cap_net_raw,cap_net_admin+eip "$(readlink -f "$(command -v node)")"
sudo systemctl restart steadyfire-server
```

The first gives the permission back to the Node.js program; the second restarts
the middleware so it picks the permission up. Updating SteadyFire to a new
release also re-grants it.

### Adding a lock seems to hang

**Symptom:** adding a Matter lock sits on the progress screen for many minutes.
If you cancel and try again, it fails, yet the lock sometimes appears later
anyway.

**Cause:** some locks take a long time to pair (one tested lock takes about
6½ minutes), because they set up security credentials slowly on a small
battery-powered chip. The first attempt was working. Cancelling and retrying
starts a second pairing on top of the first, and the two get in each other's
way.

**Fix:** start once and wait. The app waits up to 15 minutes and finishes when
the lock actually arrives. If it really fails, wait for that failure before
trying again.

---

## Email

### Invite and password-reset emails never arrive

**Symptom:** **Send test email** on the Email card succeeds, but invites and
password resets never show up, or land in spam.

**Cause:** "sent" only means your mail server accepted the message. Whether the
recipient's mail service believes it is a different question: it checks that
the sending domain (the part of the From address after `@`) has published DNS
records saying your mail provider may send for it. Those records are **SPF**
(which servers may send), **DKIM** (a signature proving the mail wasn't altered)
and **DMARC** (what to do with mail that fails). If they're missing or don't
include your provider, the message is quietly dropped or junked. A test email to
yourself often gets through anyway, which is what makes this confusing.

**Fix:** in your domain's DNS settings (at your registrar or DNS host), add the
SPF, DKIM and DMARC records your **mail provider** documents for custom domains.
Your provider's help pages give the exact values. Then send an invite again. To
check, open a delivered message's headers and look for `spf=pass` and
`dkim=pass`.

---

## Server

### Reading the service logs

To follow each service's log live:

```bash
journalctl -u steadyfire-server -f -o cat
```

`-o cat` drops journald's own date/host/pid prefix — each service already
stamps its own lines, so without it every line carries the time twice.

Lines marked `[EVENT]` are the event history as it happens. To follow only
those:

```bash
journalctl -u steadyfire-server -f -o cat | grep --line-buffered '\[EVENT\]'
```

Add `-v` after `grep` for everything but those. They name people, for example
when someone signs in, so read what you copy before posting it.

### Rolling back an update

An update started with **Update now** on the **System Maintenance** page goes back by itself when the new version does not work. These steps are for an update run from a terminal, or for a problem that shows up later.

Going back puts the server as it was just before the update. Anything changed in the app since (new routines, settings, devices) is lost.

A server cannot go back past v0.7.0-alpha, the release that moved Matter into the server: the release after it removes the old Matter server and its settings.

An update started from the app keeps a copy of the server's files. See whether there is one, which version it is from, and when it was made:

```bash
sudo cat /opt/steadyfire/update-snapshot/VERSION
sudo stat -c 'Copied %y' /opt/steadyfire/update-snapshot/COMPLETE
ls /opt/steadyfire/releases/
```

If it was made by the update you want to undo, and its version is in the list of releases, follow [Going back with the server's own copy](#going-back-with-the-servers-own-copy). If there is no copy, or it is from an earlier update, follow [Going back with a database backup](#going-back-with-a-database-backup).

#### Going back with the server's own copy

Stop the server and point `current` back at the version the copy is from:

```bash
sudo systemctl stop steadyfire-server
sudo ln -sfn /opt/steadyfire/releases/<version> /opt/steadyfire/current
```

Put its files back. Paste this as one piece; it ends by saying where it put the files the newer version was using:

```bash
sudo -u "$(stat -c %U /opt/steadyfire/data)" bash -c '
umask 077
cd /opt/steadyfire || exit 1
aside=after-update-$(date +%Y%m%d-%H%M%S)
mkdir -p "$aside/data" || exit 1
for f in data/auto.db data/auto.db-wal data/auto.db-shm config.json .env matter_data remote_access; do
    [ ! -e "$f" ] || mv "$f" "$aside/$f" || exit 1
    [ ! -e "update-snapshot/$f" ] || cp -a "update-snapshot/$f" "$f" || exit 1
done
echo "The files are back. The newer ones are in /opt/steadyfire/$aside"'
```

If it stops with an error instead, fix what it names (a full disk, say) and paste it again before going on.

Let the older version set up the machine its own way, then start it. If the update changed Node.js, this downloads the older one again:

```bash
sudo bash -c '. /opt/steadyfire/current/deploy/_lib.sh; PREFIX=/opt/steadyfire; converge_host /opt/steadyfire/current'
sudo systemctl start steadyfire-server
```

When you no longer need the newer version's files, delete the `after-update-` folder. It holds the server's passwords and keys.

#### Going back with a database backup

Stop the server, list the versions still on disk, and point `current` back at the previous release:

```bash
sudo systemctl stop steadyfire-server
ls /opt/steadyfire/releases/
sudo ln -sfn /opt/steadyfire/releases/<previous-version> /opt/steadyfire/current
```

If the update changed the database schema, you must also restore the backup taken just before it — an older server refuses to start against a newer database. The backup is named for the schema version it was taken *before* migrating to, e.g. `auto.db.bak-v3004-<timestamp>`. Use the newest one. If several with the same version number were taken within minutes of each other, the update failed part-way and was tried again: use the **earliest** of those. If there is no backup from the update's date, the update did not touch the database and you can skip this step.

The `rm` line deletes the database's stale side files, which would corrupt the restore.

```bash
sudo ls -l /opt/steadyfire/data/
sudo rm -f /opt/steadyfire/data/auto.db-wal /opt/steadyfire/data/auto.db-shm
sudo cp /opt/steadyfire/data/auto.db.bak-v<NNNN>-<timestamp> /opt/steadyfire/data/auto.db
```

Then start it again:

```bash
sudo systemctl start steadyfire-server
```

### Reboot or Shut Down says it is not permitted

**Symptom:** **Reboot** or **Shut Down** on the **System Maintenance** page's **Power** card shows an
error saying the server is not allowed, with a long command underneath.

**Cause:** the server deliberately runs without administrator rights. A small
rule file (`/etc/sudoers.d/steadyfire`) grants it exactly the few privileged
commands it needs, such as rebooting. The installer writes that file; if it is
missing or out of date (for example after moving the install or changing the
user it runs as), the request is refused.

**Fix:** tap **Copy** on the command shown under the error, run it once in a
terminal on the server, and try again. The command is written by the server
itself, so it grants exactly what that server asks for and nothing more.

---

## Backups

These apply to bootable backups (see `OPTIONAL-FEATURES.md`).

### The Backup page asks for a one-time setup

**Symptom:** the **Backup** page (System Maintenance → Backup) shows "Bootable backups need a one-time setup",
with a **Set Up Backups** button or a command, instead of a list of disks.

**Cause:** backups need a tool that runs as administrator and erases disks, so
it is only installed on servers whose owner asks for it. The same message
appears if the tool is installed but its permission file was removed.

**Fix:** press **Set Up Backups**. If it says the setup didn't finish, the reason
follows; most often the server couldn't reach github.com. Press it again once
that is put right.

If the page shows a command instead, this server can't start the setup itself.
Run the command once on the server, then tap **Look Again**. It is:

```
sudo bash /opt/steadyfire/current/deploy/setup-backup.sh
```

### A disk is listed but can't be used

**Symptom:** **Add a Disk** on the Backup page lists your SD card or USB drive, with a reason
instead of **Use for Backups**.

**Cause and fix**, by reason:

- **"it is mounted (in use)"** — the disk was mounted somewhere on purpose (in
  `/etc/fstab`, or by hand). Disks the desktop mounts automatically when you
  insert them are fine and are handled for you; anything else must be unmounted
  first (`sudo umount /mnt/whatever`) and taken out of `/etc/fstab` if it is
  there.
- **"can't be read"** — the server can see the disk, but reading it fails or
  takes too long. This is usually the connection, not the disk: plug it straight
  into the Pi instead of through a hub, or try another card reader. The disk is
  not offered until it can be read, because it may hold a backup you want to keep.
  A backup disk with this trouble shows as "Not plugged in".
- **"too small"** — a backup disk must hold what the system currently uses, plus
  room to grow: 25% more, and at least 4 GB more. The page shows the size it
  needs. It doesn't count package downloads and other caches the system can
  fetch again, so the figure can be well below what `df` reports as used.

The disk the server is running from isn't listed at all, because it can't back
itself up.

A disk that is already one of your backup disks isn't listed either: it is shown
under its name in the page's list of backup disks.

### Booted from the backup disk, but no "running from the backup" notice

**Symptom:** you started the server from its backup disk and everything works,
but Home shows no notice that it is running from the backup.

**Cause:** in releases 0.5.4 and 0.5.5, the **first** copy made to a newly
chosen disk did not record which disk was the backup disk. Every later backup
did. So a disk that has only had its first copy doesn't know it is a backup.
Fixed in later releases.

**Fix:** if you are on 0.5.4 or 0.5.5, run **Back Up Now** once more after
choosing a disk, before relying on it. A copy made by a later release needs
nothing.

### Matter devices don't respond for a minute during a backup

**Symptom:** around the end of each backup (3:00 AM by default), Matter devices
briefly ignore commands, and some may take up to a minute to report again.

**Cause:** to copy the Matter pairing data consistently, the backup pauses the
Matter middleware for a couple of seconds. SteadyFire then reconnects (about 10
seconds) and checks each Matter device is still there before trusting it,
which for quiet battery devices can take up to a minute. Nothing is marked
offline and no notices are sent. YoLink devices are not affected.

**Fix:** nothing to fix. If it matters, move the backup to a time when nobody
needs the server to respond, in the Backup page's **Schedule**.
