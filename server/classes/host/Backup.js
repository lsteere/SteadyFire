// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BACKUP
// ============================================================================
// Keeps an adopted removable disk as a bootable copy of this whole system.
// Mounted on App.Backup. Spec: design/Backup_Design.md.
//
// One run is, in order:
//   copy      Host.backup('live')  — or 'first', the full copy onto a new disk
//   settle    the database snapshot, every adapter held still, Host.backup('settle')
//   verify    Host.backup('verify') — read-only checks on the copy
// and ends with ONE event_log row (LOG_EVENT.BACKUP), which is also where the
// last outcome and the last good backup are read back from: nothing else is
// stored, and a restart loses only the stage of a run it interrupted.
//
// ★★ AN ADAPTER HELD STILL IS ALWAYS RESUMED. resume() runs in a finally, for
// every adapter whose quiesce was attempted, whatever failed in between. Every
// other way a backup can go wrong only means no backup; this one would leave
// Matter stopped. If resume itself fails, the run says so, and the protocol's
// own subsystem alert is what announces the outage — not a second notice here.
//
// ★★ CHOOSING A DISK STARTS NO BACKUP (user decision, 2026-12-21). adopt() erases
// it and gives it an id of its own, in seconds; the first copy is the next run,
// by hand or on schedule. config.backup.target holds what follows from that:
// chosen_at, because only runs since then were made to THIS disk, and
// needs_first_copy until that copy is on it. A target from before has neither.
//
// ★ ONE RUN AT A TIME. The root script also refuses a second caller (flock),
// but asking twice is answered here, before anything is spawned.
//
// SCHEDULE: config.backup.time_spec (BACKUP_TIME_SPEC_DEFAULT when absent),
// armed on the Timer with ScheduleDoEngine.nextMomentEdge — the same rule a Do
// source uses, so holidays, weekdays and sun anchors mean the same thing here.
// Re-armed after every edge, on save, and by App.rearmClockDriven when the
// location, the holiday sets or the special dates change. Nothing about the
// next run is stored; a missed edge is skipped.
//
// ★★ NO ON/OFF OF ITS OWN (user decision, 2026-12-20; there was a Features
// switch until then). Nothing runs until a person has set the tool up and
// chosen a disk, and a schedule with no day picked is how backups are PAUSED:
// the disk and the time are kept and Back up now still works. Being a choice,
// it is not a fault — health() reads it as not configured.
//
// NIGHTLY UPKEEP: each scheduled run starts the rest of the night's upkeep
// when it ends (_thenUpkeep, host/Upkeep.js) — the database's check, then the
// operating system's updates. A backup and an update never overlap: a backup
// waits for an update in progress, or refuses when started by hand.
//
// HEALTH: health() is the `backup` subsystem's probe, asked every health
// check, so it runs NOTHING — it reads the cached recent runs and tests that the
// disk's partitions exist under /dev/disk/by-partuuid. It is STATUS ONLY: the
// Monitor and Home read it, but it sends no notice (Subsystems.js).
//
// NOTICES: ★★ EVERY SCHEDULED RUN THAT FAILS SAYS SO, from here, with its
// reason (user decision, 2026-11-14) — the system routine backup.unreachable,
// "Backups Not Working". A disk that was not attached counts: on backup night
// it is still no backup. The first good scheduled run after a failure sends
// backup.reachable, "Backups Working Again". A run started BY HAND sends
// nothing either way — the person is on the Backup card watching it. A
// scheduled time that passed while the server was off leaves no run to fail,
// so start() records it as a failed run of its own (_noteMissed). So is a time
// the server reached long after it came, its clock corrected under it (_scheduled).
//
// ⚠ Do not hand these notices back to the health transition: a failure is not
// a transition, so it would say the first failure late (two in a row, then
// several checks) and never again until a good run.
//
// RESTORED: when the disk this system booted from IS the adopted backup disk,
// the server is running on its copy (design §9). Then there is no backup at all
// (the pip reads down), nothing is scheduled, and Home says so with the date
// the copy was made — read from the stamp settle writes onto every copy, since
// the copy's own database was snapshotted before that run's row existed.
//
// SETTING UP: the tool that copies is root's and erases disks, so only a server
// whose owner asked for backups has it. Asking is Set up backups on the card
// (setUp) or setup-backup.sh in a shell: one script either way. It takes
// seconds and running it again does no harm, so unlike a border router install
// nothing about it is stored — after a restart the tool is there or it is not.
//
// What this class does NOT decide: which disk is safe to write, whether it is
// big enough, which files may be copied as root. Those are the root script's,
// re-checked on every call, because a check made here and acted on there is a
// check on a different string than the one that runs.
// ============================================================================

import os                  from 'os';
import path                from 'path';
import fs, { promises as fsp } from 'fs';
import { log, personName } from '../../../shared/Utils.js';
import { LOG_EVENT, ORIGIN, BACKUP_TIME_SPEC_DEFAULT,
         formatDurationWords } from '../../../shared/Shared.js';
import { isMissedEdge }    from '../../../shared/Day.js';
import { parseSpec }       from '../../../shared/TimeSpec.js';
import { SLUG }            from '../../../shared/Brand.js';
import { CONFIG_PATH }     from '../Config.js';
import { setupCommand }    from './_setupCommand.js';
import { followUnitRun }   from './Systemd.js';

/**
 * A moment as a sentence the server writes says it: "3:00 AM on Thursday,
 * Nov 19", in the server's clock (the process zone, config.location.timezone).
 * ⚠ 12-hour always: a notice is written once for everyone, so it cannot follow
 * each person's own time_format the way the card does (user decision, 2026-11-20).
 */
function _spokenTime(date) {
    const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const day  = date.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
    return `${time} on ${day}`;
}

// How many past runs the Backup card lists, and health() reads.
const _HISTORY_LIMIT = 10;

// The Timer countdown key for the next scheduled run.
const _TIMER_KEY = 'backup.schedule';

// How long past a scheduled time before it counts as missed. The run marks
// itself started the instant its edge fires; this only covers a health check
// landing in between. A run in progress is never overdue, however long it takes.
const _MISSED_GRACE_MS = 15 * 60_000;

// The one-time setup an operator runs to opt in, as a command for THIS install.
const _SETUP_COMMAND = setupCommand('setup-backup.sh');

// The setup downloads one small script, so it is watched more closely than the
// long runs are. Its unit's own TimeoutStartSec is 15 minutes.
const _SETUP_POLL_MS  = 1000;
const _SETUP_GRACE_MS = 60_000;
const _SETUP_MAX_MS   = 16 * 60_000;

// Where settle stamps each copy with the moment it was made (backup-clone.sh).
const _COPIED_AT_FILE = `/var/lib/${SLUG}/backup-copied-at`;

// A failure that is not the backup's fault and is reported on its own: the disk
// was simply not plugged in. It reads degraded and lets the overdue clock speak,
// rather than counting toward "two scheduled runs in a row failed".
const _NOT_ATTACHED = 'not_attached';

// A scheduled time that passed with no run at all — the server was off, or
// restarted in the middle of the run.
const _MISSED = 'missed';

export class Backup {
    constructor(app) {
        this.App = app;

        // The run in flight, if any, and what it is doing. Memory only.
        this._running    = null;
        this._kind       = null;   // 'first' | 'run'
        this._stage      = null;   // the script's STAGE: copying | settling | checking
        this._started_at = null;

        // Setting the backup tool up, and why the last try failed. Memory only.
        this._setting_up  = false;
        this._setup_error = null;

        // Newest first, as _history() returns them. Kept current by _record so
        // health() never has to read the database.
        this._Recent_  = [];
        this._last_good_at = null;
        this._next_at  = null;

        // The partition-table id of the disk this system booted from, and when
        // the copy it is running from was made. Read once: neither changes
        // while the process runs.
        this._boot_ptuuid = Backup._bootPtuuid();
        this._copied_at   = Backup._copiedAt();
    }

    // root=PARTUUID=<ptuuid>-<NN> on the kernel's command line, which is how a
    // Pi names its root, and how rpi-clone rewrites the copy's.
    static _bootPtuuid() {
        try {
            const m = fs.readFileSync('/proc/cmdline', 'utf8').match(/\broot=PARTUUID=([0-9a-fA-F]+)-\d+/);
            return m ? m[1].toLowerCase() : null;
        } catch {
            return null;
        }
    }

    static _copiedAt() {
        try {
            return fs.readFileSync(_COPIED_AT_FILE, 'utf8').trim() || null;
        } catch {
            return null;
        }
    }

    /**
     * Is this system running FROM the backup disk? Derived, so clearing the
     * target (Make this the main system) ends it at once.
     */
    get restored() {
        const ptuuid = this.target?.ptuuid?.toLowerCase();
        return !!ptuuid && ptuuid === this._boot_ptuuid;
    }

    /** For Home's banner, on system.status: { copied_at } while restored, else null. */
    restoredNotice() {
        return this.restored ? { copied_at: this._copied_at } : null;
    }

    /** Load the recent runs, then arm the schedule. Called once at boot. */
    async start() {
        try {
            this._Recent_      = await this._history();
            this._last_good_at = (await this._lastGood(this._Recent_))?.at ?? null;
            this._noteMissed();
        } catch (err) {
            log(this.App, 'ERROR', 'Backup', 'Could not read past backups', err);
        }
        this.rearm();
    }

    // The Timer arms only the NEXT time, so one that came while the server was
    // off is simply gone: no run, no row, nothing to fail. Recorded here as a
    // failed scheduled run, once — the row's own time is now, so the next boot
    // measures from it. With no run recorded for this disk, it measures from when
    // the disk was chosen.
    //
    // ★ THE ROW'S TIME IS WHEN THE MISS WAS NOTICED, NOT WHEN THE BACKUP WAS DUE.
    // Shown as "failed at" alone, a 3:00 AM backup missed while the machine was
    // off read as a run that failed at whatever hour it was switched back on, at
    // a time nothing was scheduled (2026-11-20). So the due time travels with
    // the row (`due_at`, which the card formats in each person's own clock), and
    // the notice's sentence names it in the server's clock.
    _noteMissed() {
        const since = this._Recent_[0]?.at ?? this.target?.chosen_at;
        if (!since) return;
        const due = this._edgeAfter(new Date(since));
        if (!due || due.getTime() > Date.now()) return;
        this._recordMissed(due, 'because the server was off');
    }

    /**
     * A scheduled time that passed with no run, recorded as a failed scheduled
     * run — the server was off (_noteMissed), or it reached the time long after
     * it came (_scheduled, Day.js isMissedEdge).
     *
     * @param {Date}   due  when the backup was due
     * @param {string} why  the end of the sentence: "because …"
     */
    _recordMissed(due, why) {
        if (!this.target || this.restored || !this.App.Database?.can_snapshot) return;
        log(this.App, 'WARN', 'Backup', `The backup due at ${due.toISOString()} did not run ${why}`);
        this._finish({ ok: false, kind: 'run', stage: null, duration_ms: 0, code: _MISSED,
                       due_at: due.toISOString(),
                       message: `The backup due at ${_spokenTime(due)} did not run ${why}.` }, null);
    }

    stop() {
        this.App.Timer?.cancelCountdown(_TIMER_KEY);
    }

    /** The schedule in force: the saved one, or the default. */
    get time_spec() {
        return parseSpec(this.App.config?.backup?.time_spec) ?? BACKUP_TIME_SPEC_DEFAULT;
    }

    /** No day is picked: backups run only by hand, because a person said so. */
    get paused() {
        const { days } = this.time_spec;
        return Array.isArray(days) && days.length === 0;
    }

    /**
     * Arm the next scheduled run, or nothing when backups are paused or there
     * is no disk. Safe to call any time: arming over the same key replaces it.
     */
    rearm() {
        this.App.Timer?.cancelCountdown(_TIMER_KEY);
        this._next_at = null;
        if (!this.target || this.restored || this.paused) return;

        const next = this.App.ScheduleDoEngine?.nextMomentEdge(this.time_spec, new Date());
        if (!next) {
            log(this.App, 'WARN', 'Backup', 'The backup schedule has no upcoming time — not armed');
            return;
        }
        this._next_at = this.App.Timer.startCountdown(_TIMER_KEY, next.at, Fire_ => this._scheduled(Fire_));
        log(this.App, 'INFO', 'Backup', `Next backup at ${this._next_at}`);
    }

    // Armed first, so neither a failed run nor one that never finishes can
    // silence the schedule.
    //
    // ★ A TIME REACHED LONG AFTER IT CAME IS MISSED, NOT RUN LATE (Day.js
    // isMissedEdge). Booted with a stale clock, the server armed 3:00 from it
    // and reached it at breakfast once NTP put the clock right — a run then
    // stops Matter for minutes in the middle of the day. Said like a run
    // missed while the server was off.
    //
    // ★ NEVER DURING AN OPERATING-SYSTEM UPDATE (OsUpdates.js): a copy taken
    // mid-upgrade is inconsistent. It waits for the update to end. Should the
    // update then restart the machine, this run is lost, and start() records it
    // as missed after the restart.
    _scheduled({ late_ms = 0 } = {}) {
        const due_at = this._next_at;   // the time this fire was armed for; rearm replaces it
        this.rearm();
        if (isMissedEdge(late_ms) && due_at) {
            this._recordMissed(new Date(due_at),
                `because the server reached that time ${formatDurationWords(Math.round(late_ms / 60000) * 60)} late`);
            return;
        }
        const Updates = this.App.OsUpdates;
        if (Updates?.busy) {
            log(this.App, 'INFO', 'Backup', 'Scheduled backup waiting for the operating system updates in progress');
            Updates.whenIdle().then(() => {
                if (Updates.busy) {
                    log(this.App, 'WARN', 'Backup', 'Scheduled backup skipped — the machine is restarting to finish updates');
                    return;
                }
                this._runScheduled();
            });
            return;
        }
        this._runScheduled();
    }

    _runScheduled() {
        // ★ NOR DURING A SERVER UPDATE (ServerUpdate.js): it waits. The update
        // restarts the server, so this run is usually lost, and start() records
        // it as missed after the restart, as after an OS update's reboot.
        const Update = this.App.ServerUpdate;
        if (Update?.busy) {
            log(this.App, 'INFO', 'Backup', 'Scheduled backup waiting for the server update in progress');
            Update.whenIdle().then(() => this._runScheduled());
            return;
        }
        // ★ NOR DURING A BORDER ROUTER INSTALL (BorderRouterInstall.js): it
        // waits, and runs once the install has ended.
        const Install = this.App.BorderRouterInstall;
        if (Install?.running) {
            log(this.App, 'INFO', 'Backup', 'Scheduled backup waiting for the border router install in progress');
            Install.whenIdle().then(() => this._runScheduled());
            return;
        }
        if (this._running) {
            log(this.App, 'WARN', 'Backup', 'Scheduled backup skipped — one is already running');
            // The run in progress stands in for this one, so the upkeep follows it.
            this._thenUpkeep();
            return;
        }
        try {
            this._requireStartable();
        } catch (err) {
            log(this.App, 'INFO', 'Backup', `Scheduled backup skipped — ${err.message}`);
            return;
        }
        if (!this.target) return;
        this._start(null);
        this._thenUpkeep();
    }

    // ★★ The rest of the nightly upkeep — the database, then the operating
    // system's updates — follows each SCHEDULED backup, whatever its outcome
    // (user decision, 2026-11-25; host/Upkeep.js). After the run's own finally,
    // so nothing after it sees a backup running. A missed run, and one started
    // by hand, never get here.
    _thenUpkeep() {
        this._running?.then(() => this.App.Upkeep?.afterBackup());
    }

    // ========================================================================
    // HEALTH — the `backup` subsystem
    // ========================================================================

    /**
     * { reachable, gaps } for HealthMonitor: reachable null = not configured
     * (no disk, or paused), false = down, true = up (degraded when gaps are present). gaps are codes,
     * shown as monitor.gap_<code>, first one first.
     *
     *   down      backup_overdue  — two scheduled runs have passed since the last
     *                               good backup, or since the disk was chosen
     *             backup_failing  — the last two SCHEDULED runs both failed
     *   degraded  backup_unscheduled — days are picked but no time comes round
     *                               (a sunset time with no home location set)
     *             backup_low_space, backup_last_failed, backup_disk_missing
     *
     * ★ OVERDUE IS MEASURED IN THE SCHEDULE'S OWN RUNS, not in days. A fixed
     * window alarmed every Wednesday on a Sundays-only schedule. Two missed, as
     * backup_failing counts two failed: one bad night is degraded.
     * ★ PAUSED (no day picked) is a choice, so it warns of nothing — not even
     * of a disk that is away or of old runs that failed. The card says it.
     */
    health() {
        if (!this.target || !this.App.Database?.can_snapshot) {
            return { reachable: null, gaps: [] };
        }
        // The backup disk is the running system: there is no backup.
        if (this.restored) return { reachable: false, gaps: ['backup_restored'] };
        if (this.paused)   return { reachable: null, gaps: [] };

        const Scheduled_ = this._Recent_.filter(Row => !Row.by_hand && Row.code !== _NOT_ATTACHED);

        if (!this._running && this._overdue()) {
            return { reachable: false, gaps: ['backup_overdue'] };
        }
        if (Scheduled_.length >= 2 && !Scheduled_[0].ok && !Scheduled_[1].ok) {
            return { reachable: false, gaps: ['backup_failing'] };
        }

        const gaps = [];
        if (!this._edgeAfter(new Date())) gaps.push('backup_unscheduled');
        const Last_ = this._Recent_[0];
        if (Last_ && !Last_.ok && Last_.code !== _NOT_ATTACHED) {
            const low = (Last_.checks ?? []).some(Check => Check.name === 'space' && !Check.ok);
            gaps.push(low ? 'backup_low_space' : 'backup_last_failed');
        }
        // Not during a first copy: the disk already has its new id, which the tool
        // reports only when the copy ends. If it is unplugged, the run says so.
        if (this._kind !== 'first' && !this._diskPresent()) gaps.push('backup_disk_missing');
        return { reachable: true, gaps };
    }

    // When the schedule next comes round after `at`, by the same rule that
    // arms it — or null when it never does (no day picked, or a sun time with
    // no home location).
    _edgeAfter(at) {
        return this.App.ScheduleDoEngine?.nextMomentEdge(this.time_spec, at)?.at ?? null;
    }

    // The second scheduled run after the last good backup has come and gone. A
    // disk with no backup yet counts from when it was chosen.
    _overdue() {
        const since = this._last_good_at ?? this.target?.chosen_at;
        if (!since) return true;
        const first  = this._edgeAfter(new Date(since));
        const second = first && this._edgeAfter(first);
        return !!second && Date.now() > second.getTime() + _MISSED_GRACE_MS;
    }

    // The adopted disk's partitions are named <ptuuid>-NN under by-partuuid on
    // an MBR disk, which is what rpi-clone writes. A directory listing: no
    // privilege, no process.
    _diskPresent() {
        try {
            const prefix = `${this.target.ptuuid}-`;
            return fs.readdirSync('/dev/disk/by-partuuid').some(name => name.startsWith(prefix));
        } catch {
            return false;
        }
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /** The adopted disk: { ptuuid, label, size, chosen_at, needs_first_copy }, or null. */
    get target() {
        return this.App.config?.backup?.target ?? null;
    }

    /** Is a backup running? OsUpdates.js asks, so an update never overlaps one. */
    get running() {
        return !!this._running;
    }

    /** Home's In progress (monitor/Jobs.js): the backup running, or null. */
    job() {
        if (!this._running) return null;
        return { kind: 'backup', subsystem: 'backup', started_at: this._started_at, by: this._by, stage: this._stage };
    }

    /** Resolves when no backup is running. */
    whenIdle() {
        return this._running ? this._running.then(() => {}, () => {}) : Promise.resolve();
    }

    /**
     * When the next scheduled backup will start, or null when none will — no
     * disk, running from the backup disk, a database it cannot copy, or no
     * day picked. While it is a time, the operating system's updates follow
     * each scheduled backup rather than keeping a time of their own.
     */
    nextScheduledAt() {
        if (!this.target || this.restored || !this.App.Database?.can_snapshot) return null;
        return this._edgeAfter(new Date());
    }

    /**
     * Everything the Backup card shows, cheap enough to poll while a run is in
     * progress: no root call, two indexed reads of event_log.
     */
    async getStatus() {
        const History_ = await this._history();
        const last_good = await this._lastGood(History_);
        return {
            db_supported: !!this.App.Database?.can_snapshot,
            supported:     !!this.App.Host?.backupSupported(),
            set_up:        !!this.App.Host?.backupInstalled(),
            can_set_up:    !!this.App.Host?.backupSetupAvailable(),
            setting_up:    this._setting_up,
            setup_error:   this._setup_error,
            setup_command: _SETUP_COMMAND,
            target:       this.target,
            time_spec:    this.time_spec,
            next_at:      this._next_at,
            restored:     this.restoredNotice(),
            running:      !!this._running,
            kind:         this._kind,
            stage:        this._stage,
            started_at:   this._started_at,
            last:         History_[0] ?? null,
            last_good_at: last_good?.at ?? null,
            history:      History_,
        };
    }

    /**
     * Install the backup tool and the permission to run it, or put either back.
     * Answers once the setup has started; getStatus() follows it. Nothing is
     * copied or erased: that waits for a disk to be chosen.
     */
    async setUp(actor) {
        if (this._setting_up) throw this._error('busy', 'Backups are already being set up.');
        this._requireStartable();
        const Host = this.App.Host;
        if (!Host.backupSupported())      throw this._error('not_pi', 'Bootable backups need a Raspberry Pi.');
        if (!Host.backupSetupAvailable()) throw this._error('unavailable', 'This server cannot set up backups from the app. Run the command shown on the card instead.');

        this._setting_up  = true;
        this._setup_error = null;
        const asked_ms = Date.now();
        try {
            await Host.startBackupSetup();
        } catch (err) {
            this._setting_up = false;
            throw err;
        }
        log(this.App, 'INFO', 'Backup', `Backup setup started (${actor?.email || actor?.user_id || 'unknown'})`);
        this._followSetup(asked_ms);
        return { started: true };
    }

    /**
     * What the root script sees: whether this host can do bootable backups at
     * all, how big a disk must be, and every removable disk with a verdict.
     */
    async listDisks() {
        this._requireIdle();
        const Report_ = await this.App.Host.backup('probe', this.target ? [this.target.ptuuid] : []);
        if (!Report_.ok) throw this._error(Report_.code, Report_.message);
        this._setup_error = null;   // the tool answered, so it is set up now
        return { host: Report_.host, disks: Report_.disks };
    }

    /**
     * ERASE a disk and make it the backup disk. Copies nothing: the first
     * backup is the next run. Answers when the disk is ready, in seconds.
     *
     * `serial` and `size` are what the person was shown. The root script
     * refuses if the device no longer matches them.
     */
    async adopt({ dev, serial, size, label }, actor) {
        this._requireStartable();
        const Report_ = await this.App.Host.backup('mark', [dev, serial || '-', String(size)]);
        if (!Report_.ok) throw this._error(Report_.code, Report_.message);

        await this.App.Config.write({ backup: { target: {
            ptuuid:           Report_.adopted,
            label:            label || dev,
            size:             Number(size),
            chosen_at:        new Date().toISOString(),
            needs_first_copy: true,
        } } });
        // Past runs were made to another disk.
        this._Recent_      = [];
        this._last_good_at = null;
        this.rearm();
        log(this.App, 'INFO', 'Backup', `Backup disk chosen: ${label || dev} (${actor?.email || actor?.user_id || 'unknown'})`);
        return { success: true };
    }

    /** Copy to the adopted disk now. */
    runNow(actor) {
        this._requireStartable();
        if (!this.target) throw this._error('no_target', 'No backup disk has been chosen.');
        if (this.restored) throw this._error('restored', 'This system is running from the backup disk. Make it the main system, then choose a new backup disk.');
        return this._start(actor);
    }

    /**
     * Stop using the adopted disk. Nothing is erased: it keeps the last copy,
     * which still boots. Allowed with the feature switched off, so a disk is
     * never stuck adopted.
     */
    async forget() {
        this._requireIdle();
        await this.App.Config.write({ backup: { target: null } });
        this.rearm();
        return { success: true };
    }

    // ========================================================================
    // THE SETUP
    // ========================================================================

    // Wait for the setup to end and keep why it failed, for the card. The
    // script writes whole seconds, so this press's answer is one that finished
    // at or after the second it was asked in.
    async _followSetup(asked_ms) {
        const Host = this.App.Host;
        try {
            const Run_ = await followUnitRun({
                unitState:  () => Host.backupSetupUnitState(),
                readAnswer: () => Host.readBackupSetup(),
                isAnswer:   Res_ => Date.parse(Res_?.finished_at) >= Math.floor(asked_ms / 1000) * 1000,
                asked_ms, resumed: false,
                poll_ms: _SETUP_POLL_MS, grace_ms: _SETUP_GRACE_MS, max_ms: _SETUP_MAX_MS,
            });
            if (!Run_.answer) {
                this._setup_error = Run_.ended === 'timeout'
                    ? 'It did not finish in the time it is allowed.'
                    : 'It stopped without saying how it went. Its log is in the system journal.';
            } else if (!Run_.answer.ok) {
                this._setup_error = Run_.answer.message || 'It stopped without saying why.';
            }
        } catch (err) {
            this._setup_error = err.message;
        } finally {
            this._setting_up = false;
        }
        log(this.App, this._setup_error ? 'WARN' : 'INFO', 'Backup', this._setup_error
            ? `Backup setup failed: ${this._setup_error}`
            : 'Backup setup finished');
    }

    // ========================================================================
    // THE RUN
    // ========================================================================

    _start(actor) {
        const kind       = this.target.needs_first_copy ? 'first' : 'run';
        this._kind       = kind;
        this._stage      = 'copying';
        this._started_at = new Date().toISOString();
        this._by         = personName(actor);
        this._setup_error = null;
        const started_ms = Date.now();
        const who        = actor?.email || actor?.user_id || 'system';

        log(this.App, 'INFO', 'Backup', `${kind === 'first' ? 'First backup to this disk started' : 'Backup started'} (${who})`);

        this._running = (async () => {
            let Outcome_;
            try {
                Outcome_ = await this._sequence(kind);
            } catch (err) {
                Outcome_ = { ok: false, code: err.code ?? 'error', message: err.message };
            }
            Outcome_ = { ...Outcome_, kind, stage: this._stage, duration_ms: Date.now() - started_ms };
            this._finish(Outcome_, actor);

            log(this.App, Outcome_.ok ? 'INFO' : 'WARN', 'Backup', Outcome_.ok
                ? `Backup finished in ${Math.round(Outcome_.duration_ms / 1000)}s`
                : `Backup failed while ${this._stage}: ${Outcome_.message}`);
        })().finally(() => {
            this._running    = null;
            this._kind       = null;
            this._stage      = null;
            this._started_at = null;
            this._by         = null;
        });

        return { started: true, kind };
    }

    async _sequence(kind) {
        const Host    = this.App.Host;
        const onStage = (stage) => { this._stage = stage; };
        let ptuuid    = this.target.ptuuid;

        // ── Copy ────────────────────────────────────────────────────────────
        if (kind === 'first') {
            const Report_ = await Host.backup('first', [ptuuid], onStage);
            if (!Report_.ok) return this._failed(Report_);
            // The copy gave the disk a new id. Kept now, even if a later step
            // fails: the next run finishes the job.
            ptuuid = Report_.adopted;
            await this.App.Config.write({ backup: { target: { ptuuid, needs_first_copy: false } } });
        } else {
            const Report_ = await Host.backup('live', [ptuuid], onStage);
            if (!Report_.ok) return this._failed(Report_);
        }

        // ── Settle ──────────────────────────────────────────────────────────
        this._stage = 'settling';
        const snapshot_path = path.join(os.tmpdir(), `${SLUG}-backup-snapshot.db`);
        try {
            const { snapshot, source } = await this.App.Database.snapshotTo(snapshot_path);
            const Specs_ = (await Promise.all(this.App.Adapters.map(Adapter => Adapter.backupSettle())))
                .filter(Boolean);
            // ★ config.json is settled too. A disk's first copy gives it a new
            // id, so without this that copy carries the old one in
            // backup.target — and a system booted from it cannot tell it is
            // running from its backup (found on the remote Pi, 2026-10-06: no
            // banner until a second backup). Its REAL path: on a release
            // install it is reached through a symlink, which settle refuses.
            const args = [
                ptuuid, '--db', snapshot, source,
                '--path', fs.realpathSync(CONFIG_PATH),
                ...Specs_.flatMap(Spec => Spec.paths.flatMap(p => ['--path', p])),
                ...Specs_.flatMap(Spec => Spec.exclude.flatMap(n => ['--exclude', n])),
            ];

            const Attempted_ = [];
            let Report_;
            let resume_error = null;
            try {
                for (const Spec of Specs_) {
                    Attempted_.push(Spec);
                    await Spec.quiesce();
                }
                Report_ = await Host.backup('settle', args, onStage);
            } finally {
                for (const Spec of Attempted_) {
                    try {
                        await Spec.resume();
                    } catch (err) {
                        resume_error = err;
                        log(this.App, 'ERROR', 'Backup', 'Could not restart a protocol after the backup', err);
                    }
                }
            }
            if (resume_error) {
                throw this._error('resume_failed', `A protocol could not be restarted after the copy: ${resume_error.message}`);
            }
            if (!Report_.ok) return this._failed(Report_);
        } finally {
            await fsp.rm(snapshot_path, { force: true }).catch(() => {});
        }

        // ── Verify ──────────────────────────────────────────────────────────
        const Report_ = await Host.backup('verify', [ptuuid], onStage);
        if (!Report_.ok) return { ...this._failed(Report_), checks: Report_.checks };
        return { ok: true, checks: Report_.checks };
    }

    _failed(Report_) {
        return { ok: false, code: Report_.code, message: Report_.message };
    }

    // ========================================================================
    // RECORD — event_log is the only memory of past runs
    // ========================================================================

    // Record a run, then say so if it was scheduled. Whether the server last said
    // backups are failing is read BEFORE the row joins the cache.
    _finish(Outcome_, actor) {
        const Prior_ = this._Recent_.find(Row => !Row.by_hand);
        this._record(Outcome_, actor);
        if (actor) return;

        const key = !Outcome_.ok ? 'backup.unreachable'
                  : Prior_ && !Prior_.ok ? 'backup.reachable'
                  : null;
        if (!key) return;
        this.App.Notification?.fireSystem(key, Outcome_.ok ? {} : { message: Outcome_.message ?? '' })
            .catch(err => log(this.App, 'ERROR', 'Backup', `Could not send the ${key} notice`, err));
    }

    _record(Outcome_, actor) {
        // ONE metadata object for the row and for the cache: the cache used to
        // carry a smaller copy, so a failure's message was missing from the card
        // until the next restart read the row back.
        const Meta_ = {
            kind:        Outcome_.kind,
            stage:       Outcome_.ok ? null : Outcome_.stage,
            code:        Outcome_.ok ? null : Outcome_.code,
            message:     Outcome_.ok ? null : Outcome_.message,
            due_at:      Outcome_.due_at ?? null,   // a missed run: when it was due (_noteMissed)
            duration_ms: Outcome_.duration_ms,
            checks:      Outcome_.checks ?? [],
            target:      this.target?.label ?? null,
        };

        // The cache health() reads, updated now: the row itself is written
        // later (EventLog.record defers), and the next health check must not
        // see the run as not having happened.
        const Row = Backup._row({
            timestamp:    new Date().toISOString(),
            new_value:    Outcome_.ok ? 'ok' : 'failed',
            initiated_by: actor ? ORIGIN.UI : ORIGIN.TIMER,
            metadata:     JSON.stringify(Meta_),
        });
        this._Recent_ = [Row, ...this._Recent_].slice(0, _HISTORY_LIMIT);
        if (Row.ok) this._last_good_at = Row.at;

        this.App.EventLog?.record({
            event_type:   LOG_EVENT.BACKUP,
            source:       'system',
            target_cid:   null,
            new_value:    Outcome_.ok ? 'ok' : 'failed',
            initiated_by: actor ? ORIGIN.UI : ORIGIN.TIMER,
            metadata:     Meta_,
        });
    }

    // The recent runs made to the disk in use now: those since it was chosen.
    async _history() {
        const Rows_ = await this.App.Database.all(
            `SELECT timestamp, new_value, initiated_by, metadata FROM event_log
              WHERE event_type = ? ORDER BY timestamp DESC LIMIT ?`,
            [LOG_EVENT.BACKUP, _HISTORY_LIMIT]);
        return Rows_.map(Backup._row).filter(Row => this._toThisDisk(Row));
    }

    _toThisDisk(Row) {
        const chosen_at = this.target?.chosen_at;
        return !chosen_at || new Date(Row.at) >= new Date(chosen_at);
    }

    // The last good backup to this disk, which can be older than the history
    // window `History_` covers.
    async _lastGood(History_) {
        const Recent_ = History_.find(Row => Row.ok);
        if (Recent_) return Recent_;
        const Row = await this.App.Database.get(
            `SELECT timestamp, new_value, initiated_by, metadata FROM event_log
              WHERE event_type = ? AND new_value = 'ok' ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.BACKUP]);
        const Good_ = Row ? Backup._row(Row) : null;
        return Good_ && this._toThisDisk(Good_) ? Good_ : null;
    }

    static _row(Row) {
        let Meta_ = {};
        try { Meta_ = JSON.parse(Row.metadata ?? '{}') ?? {}; } catch { /* unreadable: show the verdict alone */ }
        return { at: Row.timestamp, ok: Row.new_value === 'ok', by_hand: Row.initiated_by === ORIGIN.UI, ...Meta_ };
    }

    // ========================================================================
    // GUARDS
    // ========================================================================

    _requireIdle() {
        if (this._running) throw this._error('busy', 'A backup is already running.');
    }

    _requireStartable() {
        this._requireIdle();
        this.App.ServerUpdate?.refuseWhileBusy();
        if (this.App.OsUpdates?.busy) {
            throw this._error('os_updating', 'The system is installing updates. Try again when they finish.');
        }
        if (this.App.BorderRouterInstall?.running) {
            throw this._error('border_router_installing', 'The border router is being installed. Try again when it finishes.');
        }
        if (!this.App.Database?.can_snapshot) {
            throw this._error('unsupported', 'This database cannot be included in a bootable backup.');
        }
    }

    _error(code, message) {
        const err = new Error(message);
        err.code  = code;
        return err;
    }
}
