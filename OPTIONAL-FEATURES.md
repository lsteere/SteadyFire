# Optional Features

Everything here is opt-in — a fresh install runs happily with none of it.

**Almost all of it is configured in the app, no file editing required.** Open
**System Settings** from the menu and you'll find cards for Protocol Adapters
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
devices additionally need a Thread border router, either on this machine or on
another machine on the same network.

**On this machine.** You need a USB Thread radio running OpenThread RCP
firmware. Plug it in, then run:

```bash
sudo bash /opt/steadyfire/current/deploy/setup-otbr.sh
```

The **Thread Network** card shows this same line while the server has no
border router of its own.

The script downloads OpenThread Border Router, a pinned release that this
project builds from upstream's source (`scripts/build-otbr.sh`, run on GitHub
Actions by `.github/workflows/otbr.yml`). It checks the download against a
checksum the release pins (`deploy/otbr-release`), installs it, and runs it as `otbr-agent.service`,
which systemd restarts if it stops. Nothing is compiled on the server: it takes
about a minute and a few MB, on 64-bit ARM (`aarch64`) and x86-64.

It isn't part of the installer because it changes the machine's networking:
IPv6 forwarding, router advertisements, firewall and NAT rules (upstream's own
setup scripts, shipped with the build, do that part, and it installs `iptables`
and `ipset` if they are missing). A server that uses another machine's border
router needs none of that.

It finds the radio by itself when the radio is the only USB serial device
plugged in. Otherwise, or for a radio that runs at a different speed:

| Option | What it sets |
|---|---|
| `--radio PATH` | The radio. Use its `/dev/serial/by-id/…` path, which survives a replug. |
| `--baud N` | The radio's speed (default 460800). |
| `--infra IF` | The LAN interface (default: the one with the default route). |
| `--no-start` | Install, but leave the border router off. |

Running it again reinstalls only if the pinned version has changed, so it is also
how you switch to a different radio, or start the border router after plugging
a radio in. If the radio doesn't answer within 30 seconds, the script leaves the
border router off and prints its log. The usual causes are the wrong firmware
or the wrong `--baud`.

**Updates.** A border router this script installed moves to the version a new
release pins by itself, after a **Server Update** has finished and passed its
checks. It never goes to an older version. Until then, and after a failed try,
the **Thread Network** card offers **Update border router**. A border router
built by an earlier version of this script (from source) moves to the
downloaded build only by that button; its source tree is removed once the new
one is running. A border router built by hand is never updated by the app on
its own: the card says it was built by hand and offers **Switch to SteadyFire's
build**. After the switch it updates like one this script installed. Its
source is left where it is, so going back is installing it again the way it
was built. The update keeps the radio, the settings and whether it is switched
on; if the new version doesn't reach the radio within 30 seconds, the old one
is put back. By hand: `sudo bash /opt/steadyfire/current/deploy/setup-otbr.sh --update`.

When it finishes, open **System Settings → Protocol Adapters → Matter → Thread
Network**:

- **A new radio** is running with no network yet. Press **Start a new Thread
  network**, then **Join this network** beside it so new devices are paired
  onto it.
- **To move it onto a network you already have**, press **Join this network**
  beside that network, then **Switch border router**. Devices already paired
  stay on their old network until you **Move** them, and the border router
  can't switch while any of them still need it.
- **A radio that was already in use here** comes back on the network it was
  on, since that network's settings are kept on this machine, not in the radio.

**On another machine.** No radio or OTBR is needed here. On the same page, press
**Join this network** beside that border router's network and paste its
credentials. If that machine also runs this server, **Copy credentials** on its
Thread Network card gives you them. Apple, Google and Amazon don't share theirs;
pair the device in their app first, then add it here.

Your Thread devices then depend on that machine, or on another border router on
the same Thread network, so the System Monitor reports Thread down if none can
be heard.

If the System Monitor says this server has no route to the Thread network,
check that it is taking the route the border router advertises. Replace `wlan0`
with your network interface; the route may take several minutes to appear:

```bash
sudo sysctl -w net.ipv6.conf.wlan0.accept_ra_rt_info_max_plen=64
ip -6 route show | grep '^fd'
```

Installs and updates set this for you. If it is already 64 and the route still
doesn't appear, IPv6 forwarding may be on with `accept_ra` at 1, which makes
Linux ignore advertisements altogether.

If you run a firewall, read
[Slow or delayed device reports](TROUBLESHOOTING.md#slow-or-delayed-device-reports-firewall)
in the troubleshooting guide first — it affects Thread and quiet Wi-Fi devices.

---

## Text-to-speech voice alerts (Piper)

Notifications can be spoken aloud through a connected speaker using
[piper1-gpl](https://github.com/OHF-Voice/piper1-gpl), a local neural TTS
engine. Nothing leaves the machine — synthesis is entirely on-device.

It isn't installed by default. A headless server may have no audio output at
all, and Piper is heavy for what it does: a Python environment with a
neural-network runtime and a voice model, about 260MB of disk, and a service
that holds around 200MB of memory the whole time it runs.

**You may not need it.** A notification can play a sound instead, including a
message you record yourself in the app: open a speaker's device page, then
**Sounds → Record** (up to 30 seconds). For an announcement whose words never
change, such as "The garage door is open", a recording does the same job with
nothing to install. Piper is worth it only when the words change from one
alert to the next, such as a device's name or a temperature.

One command sets up Piper if you want TTS;

```bash
sudo bash /opt/steadyfire/current/deploy/setup-tts.sh
```

That creates a Python venv, installs `piper-tts` from upstream, downloads the
`en_US-ljspeech-medium` voice, and starts **`piper-tts.service`**.

Pass `--voice NAME` to fetch a different voice. Prefer a
**permissively-licensed** one — `en_US-ljspeech` is public domain — and check
each voice's MODEL_CARD at <https://huggingface.co/rhasspy/piper-voices>, as
some are research-only or non-commercial. Voices are two files, `<name>.onnx`
and `<name>.onnx.json`, and must sit in `<prefix>/voices` for the service to
find them by name.

Everything after that is in the app under **System Settings → Voice / TTS**: pick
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

In the app: **System Settings → Email (SMTP)** — set host, port, TLS,
from-address, and the account password (stored in `.env` for you), then use
**Send test email** to verify. Email powers alert notifications and user-invite
/ password-reset links. Without a password set, the email channel is disabled
(logged warning) and everything else still works.

*Config-file equivalent:* `email.*` in `config.json`, `EMAIL_PASSWORD` in `.env`.

---

## Bootable backups to removable disks

On a Raspberry Pi, the server can keep an SD card, USB stick or USB SSD as a
**complete, bootable copy of the whole system**: the database, the Matter
fabric, the Thread settings, the configuration, the certificates, everything.
If the main disk dies, the Pi boots the copy and the server carries on as it was
at the last backup. No re-pairing devices, no rebuilding routines.

**What you need:**

- A Raspberry Pi with the standard Raspberry Pi OS disk layout. On other
  machines the feature says it is unavailable and why.
- A removable disk that is **not** the one the Pi is running from, with room
  for what the system uses plus a margin (25%, at least 4GB). The Backup page
  tells you how much that is. It does not have to be as large as the main
  disk: package and tool caches the system can download again are left out.
- The default SQLite database. Installs on PostgreSQL cannot take a consistent
  bootable copy, and the feature says so.

**Setting it up, once:** open **System Maintenance**, tap **Backup**, and
press **Set Up Backups**. The backup tool isn't installed by default, because
it runs as root and erases disks, and only a server whose owner asked for backups
should have one. It takes a few seconds and needs the internet. To do it from a
shell instead:

```bash
sudo bash /opt/steadyfire/current/deploy/setup-backup.sh
```

Either way installs the backup tool (`/usr/local/sbin/steadyfire-backup`), a pinned,
checksummed copy of [rpi-clone](https://github.com/geerlingguy/rpi-clone) in
`/usr/local/lib/steadyfire/`, and a sudoers file
(`/etc/sudoers.d/steadyfire-backup`) that lets the server run that one tool.
Updates keep them current. To remove backups, delete those three.

**Add a Disk** then lists the removable disks it can see, leaving out the one the
system runs from. A disk that can't be used says why (too small, or mounted
somewhere).

**Choosing a disk erases it.** **Use for Backups** warns you if the disk is not
empty and asks you to type a confirmation word. The first backup,
at the next scheduled time or when you press **Back Up Now**, takes a while,
because it copies everything. After that, backups run on the schedule you set on the page (default **3:00 AM daily**) and
copy only what changed, usually a few minutes. **Back up now** runs one
immediately; it's worth doing before you pair a new device.

The server only ever writes to disks you chose. It recognizes each one by
an ID written onto it when you chose it, so a different card put in the same
slot or reader is never written to without you choosing it. A disk can stay
plugged in all the time. Desktop auto-mounting is handled.

**Keeping more than one backup.** Press **Add a Disk** to add another. Each
disk is given a name, a word such as *Mango*. Write it on the disk: two cards of
the same make look identical. Tap the disk to rename it, see its own
backups, or remove it from the list. Each backup goes to one disk that is plugged in. To rotate, swap
disks whenever a backup isn't running; there is nothing to press. If several are
plugged in, they take turns, so one always holds an older copy. A disk that isn't
plugged in keeps its last copy and is only as fresh as the last time you swapped
it in. Keep one somewhere else: disks left plugged in can all be lost at once.

A USB reader that holds several cards works if it shows every card at once; some
show only one at a time. Add the cards one by one, with only the new card in the
reader, so there is no doubt which one is erased.

**While a backup runs** the server keeps working. Matter devices pause for a few
seconds near the end while their pairing data is copied in a consistent state;
YoLink devices are not affected.

**Is it working?** The **System Monitor** has a *Backup* pip:

- **grey**: no disk has been chosen, or no backup day is picked;
- **up**: the last good backup is less than 3 days old;
- **amber (degraded)**: last night's run failed, no backup disk is plugged in, or
  it is nearly full, but a recent good copy still exists;
- **red (down)**: no good backup for 3 days, or two scheduled runs in a row
  failed. This sends a notification, and another when backups recover.

Tapping the pip opens the Backup page, which shows when the last backup ran and
to which disk, where the next one goes, how long each took, and the result of the checks it runs on the copy. Those checks
confirm the copy's file systems are clean and that it is wired to boot from
itself, but they can't prove it boots. **Test that once:** shut the Pi down,
remove the main disk, power it on, check your devices respond, then put the
main disk back.

**Restoring.** Boot from the backup disk. A Pi 5 with the default boot order
tries NVMe, then the SD card, then USB, so a dead NVMe falls through to the
backup on its own. Running from the copy, the app shows a banner saying so, with
the date of the copy; anything changed after that date is not on it. Backups to
your other disks stop, so a good copy is not overwritten. If several backup disks
are plugged in, leave in only the one you want, because the Pi picks which one it
boots. Once new hardware is in place, **Make This the Main System** takes the disk
off the backup list, and backups to the others start again.

> **Never run the copy and the original at the same time** (for example by
> putting the card in a second Pi). Both would control the same devices with
> the same identity, and every routine would run twice.

> **The backup disk holds everything needed to control your house**: Wi-Fi
> and account passwords, the Matter fabric keys, the certificates. It is not
> encrypted, because an encrypted disk can't boot unattended. Store it like a
> house key.

**Pausing.** Unpick every day in the Schedule. Nothing runs until you pick one again,
your chosen disk is remembered, and **Back Up Now** still works.

*Config-file equivalent:* `backup.disks` and `backup.time_spec` in `config.json`
(`"days": []` is paused).
