# Bootable Backup — Design

Status: **DONE 2026-10-21.** Steps 1–5 shipped in v0.5.4-alpha / v0.5.5-alpha;
step 6, the boot drill, was done by the user 2026-10-21. Drafted 2026-10-06.
§12: every question decided by the user, 2026-10-06.

Grounded against this box and source on 2026-10-06: root on
`/dev/nvme0n1p2`, `/boot/firmware` on `nvme0n1p1`, `BOOT_ORDER=0xf416`
(NVMe → SD → USB), `rpi-clone` at `/usr/local/sbin/rpi-clone` (geerlingguy fork),
the hand-run wrapper `rpi-clone-safe` beside it.

> **One sentence.** When a removable disk is attached that is big enough and is
> not the one the server is running from, the server can adopt it and, on a
> schedule the house chooses, keep it as a **bootable copy of the whole
> system**. Pull the main disk, or lose it, and the Pi boots the copy.

User decisions (2026-10-06): **any removable disk** (SD card, USB stick, USB
SSD), **on a schedule** the user sets, **behind a `config.json` feature switch**.

---

## 0. Why

The house runs on one disk. If it dies, recovery means a fresh install,
re-commissioning every Matter device, and rebuilding every routine, watch and
schedule by hand. A database export does not cover this, because most of what
is lost is not in the database: the Matter fabric (`matter_data/`), the Thread
border router's dataset, the systemd units, the sudoers rule, the TLS
certificate, `config.json`.

A whole-system clone covers all of it. It already exists **as a manual
procedure**: `sudo rpi-clone-safe sda`, run by hand, whenever someone remembers
to. That is how this box moved to NVMe (2026-07-11), and it is why the SD card in
the drawer is a backup from some time ago that has been drifting since. This
design turns that procedure into something the server does, on time, and reports
on.

### 0.1 What the manual procedure already taught us

Both lessons cost a broken clone to learn. The design keeps them:

1. **matter.js lock files must not be copied.** `matter_data/*/matter.lock` and
   `matter.pid` copied from a running matterjs-server make the clone crash-loop
   on boot when the recorded PID has been reused (memory
   `project_rpi_clone_matter_locks`). Luck of the draw, per boot.
2. **A SQLite file copied while it is being written can be inconsistent.**
   `rpi-clone-safe` handles this by asking the operator to stop the server first.
   §3 explains why the server cannot do that to itself.

---

## 1. Scope

**In:** Raspberry Pi with the stock boot layout (FAT `/boot/firmware` + ext4
root). Any removable target. A clone the Pi can boot without help.
Scheduled and on-demand runs. Status and notices.

**Out (v1):**
- **Restore *from* the backup inside the app.** Restoring means booting the
  copy. Nothing to build.
- **Non-Pi hosts.** "Bootable" depends on the Pi's boot setup: firmware partition,
  `cmdline.txt` `root=PARTUUID=`, EEPROM boot order. On any other host the
  feature says *why* it is not offered (§6) rather than going missing.
- **PostgreSQL installs.** See §4.3. The feature says it is unavailable rather
  than taking an inconsistent copy.
- **Multiple rotating targets** (two cards swapped weekly). One adopted disk at a
  time; §12 Q4.
- **Off-site / cloud copies.** A different feature.

---

## 2. When a disk is eligible

A disk is offered only if **all** of these hold. Each failure has a stated
reason the card shows (§6), because a disk silently left out of a list reads
like a broken detector.

| Test | How | Reason shown when it fails |
|---|---|---|
| Removable | `lsblk -J -b -o NAME,TYPE,TRAN,RM,SIZE,SERIAL,MODEL`: `TRAN` is `usb` or `mmc`, or `RM=1`, or the name is `mmcblk*` | (not listed) |
| Not the running system | no partition of it backs `/`, `/boot/firmware`, or swap (`findmnt`, `/proc/swaps`) | "This is the disk the server is running from." |
| Not mounted elsewhere | none of its partitions mounted | "In use: mounted at /media/…" |
| Big enough | `size ≥ used(/) + used(/boot/firmware) + headroom` | "Too small: needs X, has Y." |

★ **The size test uses what the source *uses*, not the source disk's size.**
`rpi-clone` shrinks the last partition to fit, so a card smaller than the
source disk is fine as long as what's in use fits. Headroom is the larger of 25%
or 4 GB: the copy has to keep fitting as logs and telemetry grow, and §8 re-checks
it on every run.

★ **Caches that can be rebuilt are excluded, and "used" is measured without
them** (`rpi-clone --exclude`; the list lives in the script). Measured on this box
2026-10-06: `/` uses **50 GB**, but **13 GB** of that is `/var/cache/apt` and
about **11 GB** is developer caches under the home directory (`.cache`, `.npm`,
`.vscode-server`). The server itself is 1.8 GB. Without the exclusions this box
would refuse a 64 GB card. ★ v1 excludes `/var/cache/apt/archives` and the home
directory's `.cache` and `.npm`. A shipped install has none of the developer
tooling, so the list is mostly for the dev box; §12 Q8.

⚠ **The Pi's own SD slot reports `RM=0`.** Matching on `RM` alone would miss
the most obvious target. That is why the `mmcblk*` / `TRAN=mmc` row exists.

⚠ **An NVMe in a second M.2 slot is not removable** and is not offered. Correct
by the user's definition. Noted so nobody "fixes" it.

---

## 3. The core problem: the server cannot stop itself to clone itself

`rpi-clone-safe` gets a consistent copy by having the operator stop the server.
When the server *is* the operator, that is impossible: it would have to be
running to drive the clone and stopped to be cloned.

So a run is **two passes**:

1. **Live pass (minutes).** `rpi-clone` copies the whole system while
   everything keeps running. After the first full clone this is an incremental
   rsync that writes only what changed, which also keeps write wear on an SD
   card low. The database file and `matter_data/` are copied too, but those
   copies are not trusted.
2. **Settle pass (seconds).** The parts a live copy can get wrong are
   overwritten with consistent copies:
   - **Database.** The server writes a consistent snapshot of its own database
     (§4.3) to a staging file. The root script puts it on the clone in place of
     the live-copied file, and deletes the clone's `-wal` / `-shm`.
   - **`config.json`.** ★ The copy pass runs before an adopted disk has an
     id, so a first copy's `config.json` has no `backup.target`, and a system
     booted from it cannot tell it is running from its backup. Found on the
     remote Pi, 2026-10-06: no banner until a second backup. Settling it after
     the target is written fixes every copy, including the first.
   - **Protocol state.** Each adapter that holds on-disk state that must be
     quiesced does so for the length of one small rsync (§4.2). For Matter that
     means stopping matterjs-server, rsyncing `matter_data/`, starting it again,
     and leaving `matter.lock` / `matter.pid` off the clone.

Matter is down for the settle pass only, seconds rather than the whole clone.
YoLink is never touched. Routines keep running throughout. A Matter command
that lands in the gap fails the way it would during any matterjs-server
restart.

---

## 4. Where the code goes

### 4.1 The one privileged script

`deploy/backup-clone.sh`, installed root-owned to `/usr/local/sbin/` under the
brand's prefix (`Brand.js` / `_lib.sh`, the pair `Brand.test.js` keeps in step).
It **replaces** the hand-installed `rpi-clone-safe`. One script, one argv
shape, one sudoers line:

```
backup-clone <phase> <disk-identity> [args…]
  probe     <identity>                         → prints eligibility JSON (§2)
  adopt     <identity>                         → first full clone (rpi-clone -f -U)
  live      <identity>                         → incremental clone (rpi-clone -U)
  settle    <identity> <db-snapshot> <path>…   → overwrite these on the clone, sweep excludes
  verify    <identity>                         → §8 checks, prints JSON
```

★★ **The script resolves the identity to a device itself, as root, every
time.** Node passes a serial / PARTUUID, never `/dev/sdX`. Device names get
renumbered: this box's USB is a cascade of Genesys Logic hubs, and unplugging one
device renumbers its siblings (memory, 2026-07-17). A name checked in Node and
written in root is the `sudo -n -l` lesson again (Host.js): **a check that tests
a different string than the one you run is not a check.** The script runs §2's
"not the running system" test once more immediately before it writes. A
destructive tool must refuse the running disk on its own, whatever its caller
says.

- `Host.js` stays the only file that runs a privileged command. It gains
  `backup(phase, identity, …)` built on the existing `_sudo(argv)` /
  `_sudoAllows(argv)` pair. It first checks the tool EXISTS: sudo refuses a
  missing command exactly as it refuses a forbidden one, and "not allowed" sent
  the first remote tester to fix a permission for a tool that was never there.
- ★★ **OPT-IN, NOT INSTALLED BY `install.sh`** (user decision 2026-10-06, the
  TTS precedent). `deploy/setup-backup.sh`, run once by the operator, installs
  the root script, the pinned `rpi-clone` and **its own sudoers file**
  (`/etc/sudoers.d/<slug>-backup`), so a root tool that erases disks exists only
  on boxes that asked for it. `update.sh` refreshes them only where the script is
  already present. The Backup card shows the setup command until it has run.
  (0.5.4 shipped them in install/update instead; the remote tester's update ran
  0.5.3's `update.sh`, which had no such step, so nothing was installed.)
- Progress: the script prints one `STAGE <name>` line per step on stdout. Host
  streams it through, so the card can say "Copying… / Settling… / Checking…"
  rather than spin for ten minutes.
- `rpi-clone` stays a dependency installed by `setup-backup.sh`, pinned to a
  commit and checksum, not vendored. It is one BSD-licensed bash script (add it to the license
  audit). It already knows how to fix the clone's `cmdline.txt` / `fstab`
  PARTUUIDs, which is the part that makes the copy *bootable*, and its behaviour
  on Bookworm is already proven on this box. The geerlingguy fork, pinned by
  commit (§12 Q5).

### 4.2 Protocol state: adapters contribute, Backup knows no protocol

Stopping matterjs-server and knowing its lock-file names is Matter knowledge, so
it lives in `Matter.js`. `ProtocolAdapter` gains one hook with a no-op default:

```js
// What this adapter needs from the settle pass. null = nothing.
backupSettle() {
    return null;
    // Matter returns:
    // { paths:   ['<matter_data>'],                 // re-copy these, quiesced
    //   exclude: ['matter.lock', 'matter.pid'],     // never on the clone
    //   quiesce: () => stop matterjs-server,         // via its existing sudoCommands()
    //   resume:  () => start matterjs-server }
}
```

★ `resume` runs in a `finally`. A settle pass that fails must never leave
Matter stopped. Of every way this feature can fail, that is the one that
breaks the house; every other failure only means no backup.

★★ **Thread has NO settle hook, by decision (2026-10-06).** Checked on the dev
Pi: `/var/lib/thread` is root-owned and otbr-agent runs as root, so it could not
use this hook as written anyway (settle copies only files the calling account
owns). More to the point, it does not need one. The live pass already copies the
directory, which holds two files of 32 and 275 bytes that otbr-agent rewrites
rarely (the larger was last written over an hour before that night's copies).
A file that small is read in one gulp, so the chance of copying it mid-write is
negligible. Holding it still would mean stopping otbr-agent, which takes the
WHOLE Thread mesh down every night and makes every device re-attach (sleepy
ones slowly). Do not add a Thread settle hook without weighing that cost.

What is NOT settled: a restored border router starts from the settings saved at
backup time, including its security counters, and whether neighbours accept it
at once is unproven. The boot drill (§8) must check Thread devices explicitly.

### 4.3 The database snapshot is an adapter method

Database-neutral rule: `SqlAdapter` gains `snapshotTo(path)`.

- **SQLite:** `VACUUM INTO ?`. Consistent under WAL, and the database memory
  already names it as the safe copy on this box.
- **PostgreSQL:** throws "not supported". The cluster lives under
  `/var/lib/postgresql`, a live file copy of it is not a database, and
  `pg_dump` produces something that needs restoring, which is not a bootable
  system. The card says why it is unavailable (§6). §12 Q6.

The staging file goes in a directory owned by the server's own user. Root reads
it from there; the server never writes anywhere root-owned.

### 4.4 `App.Backup`

`server/classes/managers/Backup.js`. Owns: the adopted identity, the schedule,
run state (`idle | copying | settling | checking`), the last outcome, and the
arming. Single flight, like `Firmware.sweep()`: a second request while a run is
in progress joins that run instead of starting a second clone.

Platform detection (Pi or not) lives here as a single `_bootable()` check:
`/boot/firmware/config.txt` exists and `/proc/device-tree/model` begins with
"Raspberry Pi". That is the only Pi-specific test, and it decides only whether
the feature is offered.

---

## 5. Scheduling

**Considered and rejected: a routine step "Back up" plus an *On a schedule*
watch.** That route reuses the most UI, so it is the first thing to rule out
(the don't-layer-over-existing rule). It fails on four counts:

- **Nothing schedules it unless the user builds it.** We never seed routines
  or watches, so an adopted disk would get no backups until someone built a
  watch. Then the status pip would have to tell "no backups because nothing asked"
  apart from "no backups because they fail".
- **A run lasts minutes.** That runs into the per-step stuck detector, and
  **Stop** is defined to end the whole chain. Stopping during the settle pass is
  exactly the window in which `resume` must happen.
- **An Allow on that routine could switch backups off** without anything
  saying so: the system-routine protection rule, from the other side.
- **The schedule belongs with the disk.** Both describe one host fact: this
  card, at this time.

★ **Adopted: the schedule is a server setting** beside the adopted disk, in
`config.json` → `backup`:

```json
"backup": {
    "target":    { "serial": "…", "partuuid": "…", "label": "SanDisk 64GB" },
    "time_spec": { "...": "TimeSpec — same shape a schedule source uses" }
}
```

★ **No `enabled` key.** Whether backups run is answered once, by the feature
switch (§6). A second on/off here would be two flags for one question, and they
could disagree.

- The time is a **TimeSpec** (`shared/TimeSpec.js`), resolved to the next
  instant by **`App.Sun`**, armed with **`Timer.startCountdown`**: the same three
  pieces `ScheduleDoEngine` uses, so weekdays, a fixed time, and the server
  timezone all behave the way they do everywhere else. The editor is the
  existing moment picker. ★ Default when adopted: **03:00 daily.** Sun-relative
  times are offered because the picker offers them, not because anyone needs
  them.
- Nothing about the next run is stored. On restart it is recomputed, and a
  run missed while the server was down is skipped (the Do engine's rule). The
  subsystem going **down** (§7) is what catches a run of misses.
- ★ **Why `config.json` and not a table:** the target is a fact about the
  hardware in this box, like `location` and the timezone, and the clone carries
  `config.json` with it. §9 uses exactly that.

---

## 6. UI

**Server Config → Backup card** (admin):

- **No eligible disk:** says so, and lists each disk it *did* see with §2's
  reason, so a too-small card is not a mystery. Also covers "not a Raspberry
  Pi" and "not available with PostgreSQL".
- **Eligible, not adopted:** model, size, and **Use for backups**. Adopting
  erases the disk, so it is behind a **typed confirm word** (`ModalConfirm
  confirmWord`, the Shutdown precedent). Erasing is the other action here a
  mis-tap cannot undo. The dialog names the disk by model and size and says
  "Everything on it will be erased."
- **Adopted:** schedule (moment picker), **Back up now**, and the last
  outcome: when it ran, how long it took, what was checked, how much space is
  left. While a run is in progress it shows the current stage. **Stop using
  this disk** forgets the target; it does not wipe the disk.
- **Adopted disk not present:** "SanDisk 64GB is not attached." This is not a
  failure on the night it happens, but the pip reads degraded, and it counts toward down (§7).
- **A *different* eligible disk inserted:** offered for adoption like any
  other. ★★ **Never written to without being adopted.** A nightly job that
  erases whatever card is in the slot would be the worst bug this feature could
  have.

**Status pip:** Backup is a **subsystem** (§7) with a pip on the **host** card of
the status strip, beside Network, Database, Email and TTS. Tapping it opens the
Backup card, the way the Matter and YoLink chips open their pages. There is
**no separate System Monitor line**; the pip is that surface. New glyph
(`hard-drive`) through `scripts/normalize-icons.mjs`.

**Feature switch `backup`** (`config.features`, `FEATURES` in
`shared/Shared.js`, Server Config → Features) is **the** on/off. ★★ User
decision 2026-10-06: **off means "no more backups"**. No scheduled runs, no
notices, and the Backup card is hidden. The pip reads **not configured**
(grey), like every other subsystem with nothing set up, so it never brings the
card onto Home (user decision 2026-10-06: consistency over hiding the icon). The adopted
target and schedule stay in `config.json`, so switching it back on resumes
without adopting the disk again (and the next run is incremental).

★ This is a deliberate exception to the switch rule ("removes ADD, never
REACH"). That rule protects **records** (a group, a kit, a curve) from
disappearing. A backup is not a record you open; it is something the server
keeps doing, and switching off a running activity is what the switch is for.
Do not "restore" the rule here.

All strings in `en.json` **and** `es.json`, same edit.

---

## 7. Failure and notices: Backup is an alerting subsystem

★★ User decision 2026-10-06. Backup is an entry in `shared/Subsystems.js`:

```js
{ key: 'backup', label: 'Backup', i18n: 'serverconfig.sub_backup', alerting: true, group: 'host' },
```

What that gives without new machinery: the pip and its "only when needed" view
on Home; the down/recovered notice through `HealthMonitor._fire` →
`Notification.fireSubsystem`; an If test in the routine editor ("If Backup is
down"), because that editor reads the same shared list.

Its probe in `HealthMonitor._probe` reads `App.Backup`'s state from memory. It
runs nothing and costs nothing on the 30-second check. The states:

| State | When |
|---|---|
| **not configured** | Switch off, or switch on with no disk adopted. Same as Email without SMTP. |
| **up** | No more than one scheduled run has passed since the last good backup. |
| **degraded** | The last run failed, the adopted disk is not attached, free space on it is below the headroom floor (§2), or **no backup day is picked** — but a good backup still exists. |
| **down** | **Two scheduled runs have passed since the last good backup** (or there never was one), **or two scheduled runs in a row failed**, **or** the server is running from the backup disk (§9): at that point no backup exists. |

★ **A single failed night does not notify you** (user decision 2026-10-06).
It reads degraded; yesterday's copy is still good. Two failures in a row means
something is wrong that will not fix itself (full disk, dying card), so it
counts as down.

★ **Overdue is counted in the schedule's own runs, not in days** (user
decision 2026-10-06). A fixed 3-day window alarmed every Wednesday on a
Sundays-only schedule. The runs are found with the same
`ScheduleDoEngine.nextMomentEdge` that arms the schedule, with a 15-minute
grace so a health check landing just before a run starts does not read it as
missed.

★ **No days picked pauses scheduled backups, and says so.** Back Up Now still
works. It reads degraded with the reason "no backup days are picked", which
never notifies (it was chosen) but keeps the Subsystem Status card on Home, so
a pause is not forgotten. With no good backup at all it is down, as ever.

The `degraded` and `down` reasons above are not the probe's usual
true/false/null. `HealthMonitor` derives `degraded` from its debounce counter,
so the probe needs a way to report degraded and down directly. That is the one
real change to `HealthMonitor`, and it is an implementation question, not a
design one.

**Notices:** a confirmed down fires `backup.unreachable`, recovery fires
`backup.reachable` (the key shape `fireSubsystem` builds). The migration seeds
the two system routines for those keys, like the other alerting subsystems,
with backup wording ("No recent backup: <reason>" / "Backups are working
again"). There are **no** backup-specific notice keys. One outage, one notice.

The Backup card always shows the last outcome (when, how long, what was
checked, why it failed), so a person who looks learns more than the notice says.

Runs land in `system_log` as INFO (start, stages, outcome) and WARN on failure.

---

## 8. What "verified" means

A real proof means booting the copy, which needs a reboot and is not something
to do at 3 a.m. What the `verify` phase can check without rebooting, all
read-only:

1. `fsck -n` on both clone partitions.
2. The clone's `cmdline.txt` `root=PARTUUID=` and its `fstab` name the
   **clone's own** PARTUUIDs, not the source's. That is the property that makes
   it boot.
3. The copied database opens and passes `PRAGMA integrity_check`.
4. No `exclude` file from any adapter (§4.2) exists on the clone.
5. Free space on the clone's root is above the headroom floor (§2); otherwise
   warn now rather than fail next month.

The card states plainly: **"Checked, not boot-tested."** A **How to test this
backup** note gives the manual drill: shut down, remove the NVMe or change the
boot order, boot, confirm devices respond, put it back. ★ Do this drill once
before v1 is called done (§12 Q3), and check **Matter-over-Thread devices
separately** from Wi-Fi ones: the restored border router's settings and Matter's
stored counters are both rolled back to backup time (§4.2), and only a real boot
shows whether the mesh accepts them straight away.

---

## 9. Two servers on one fabric

The copy contains the same Matter operational identity, the same Thread
dataset, and the same YoLink credentials. With `BOOT_ORDER=0xf416` the copy only
boots if the NVMe is missing or dead, which is exactly when it should. But
plugged into a **second** Pi while the first is still running, two controllers
share one fabric, every routine runs twice, and YoLink commands come from two
places.

★ **The clone knows it is a clone, for free.** `config.json` travels with it,
naming the backup target. On boot, if the disk the server is running from **is
the adopted target**, this system is a restored backup. The server then:

- logs it and shows a banner on Home: "Running from the backup disk (last
  copied <date>). Anything changed after that is not here.";
- does **not** run backups (§2 already refuses, because the target is the
  running disk);
- offers **Make this the main system**, which clears the adopted target so
  the user can adopt a new card.

★★ User decision 2026-10-06: **banner only; routines and watches are not
held.** A hold would be safer in the second-Pi case, but a house that rebooted
onto its backup at 2 a.m. would stay dark until someone noticed. The boot-order case
is the common one, and an unreachable house is the bigger harm.

---

## 10. Authz

Migration adds `authz_command` rows, one per command so a role can see status
without being able to erase a disk:

| Command | What |
|---|---|
| `system.backupStatus` | read state for the card (the pip comes from `SYSTEM_STATUS`) |
| `system.backupDisks` | run the `probe` phase |
| `system.backupAdopt` | adopt / forget a target (erases) |
| `system.backupConfigure` | schedule |
| `system.backupNow` | start a run |

Without the rows they fail closed to `system.admin`, which is correct but
hidden, so the migration is not optional.

---

## 11. Build order

1. `backup-clone.sh` + `install.sh` / `update.sh` / sudoers, run by hand
   from a shell to reproduce what `rpi-clone-safe` does today. ★ Test it in the
   daemon's own privilege context (`systemd-run --uid=…`), not a login shell
   (Host.js lesson #2).
2. `SqlAdapter.snapshotTo`, `ProtocolAdapter.backupSettle` + Matter's override.
3. `App.Backup` with **Back up now** only, and the card.
4. The `backup` subsystem (pip, probe, two system routines), schedule
   (TimeSpec / Sun / Timer), feature
   switch, authz migration.
5. Restored-system detection (§9).
6. The manual boot drill (§8).

---

## 12. Open questions

1. ✅ **Feature switch off: stop the schedule too?** DECIDED: **yes**; the
   switch is the only on/off (§6).
2. ✅ **Hold routines on a restored system?** DECIDED: **no**, banner only (§9).
3. ✅ **Boot drill before release?** DECIDED: Yes, once, on this box, with the SD slot.
4. ✅ **Rotating targets** (two cards, alternate weeks, one kept off-site)? DECIDED: Not
   in v1. The identity is a single object now; making it a list later is
   additive.
5. ✅ **Which rpi-clone?** The geerlingguy fork. Checked 2026-10-06: the copy
   installed on this box is **byte-identical to the fork's master** already; both
   it and the abandoned billw2 original (last commit 2020) say `version=2.0.27`,
   so the version string cannot tell them apart. `setup-backup.sh` pins a fork
   commit, not a version number.
6. ✅ **PostgreSQL:** stay unavailable, or stop Postgres during settle and copy
   the cluster directory? DECIDED: Unavailable for v1. Stopping the database means
   stopping the server.
7. ✅ **Encryption.** DECIDED: **do not encrypt.** The copy holds the TLS key, YoLink credentials, Wi-Fi
   passwords and the Matter fabric's keys: everything needed to control the
   house. A card lost from the drawer carries all of it. Encrypting the root
   (LUKS) would break the unattended boot that is the point of the copy. Say
   so in plain words on the card's adopt dialog.
8. ✅ **Exclude list: fixed in the script, or editable?** DECIDED: Fixed. Every entry
   must be something the system rebuilds by itself, and that is code knowledge,
   not a house choice.
