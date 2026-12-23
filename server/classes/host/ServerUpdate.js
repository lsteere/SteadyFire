// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SERVER UPDATE — install the latest release from System Maintenance, and go
// back by itself when it does not work
// ============================================================================
// Mounted on App.ServerUpdate. design/Server_Update_Design.md §12.
//
// THE RUN — OsUpdates' shape (D3). The server never installs anything. It
// writes its request beside config.json (<prefix>/update-request.json: an id
// and the protocols connected now), starts ONE root-owned unit
// (Host.startServerUpdate → deploy/server-update.sh) and follows it: the
// unit's ActiveState says whether it is going, status.json how far it has got
// and how it ended. What it installs is GitHub's latest release, chosen by the
// root-owned runner, never by anything written here (§11).
//
// ★★ THE RUN STOPS THIS SERVER, CERTAINLY. Whichever server comes up next picks
// it up from event_log: the new version after a success, the old one after it
// went back. The 'started' row is written before the stop, so it is in the new
// version's database AND in the copy the old one is put back on. start() finds
// it with nothing after it and follows until status.json answers with THIS
// run's id — an id, not a time, because the server reading it may be either
// version, on a database restored from before the answer existed. That server
// records 'ok' or 'failed'; only one of them is ever running.
//
// ★★ A ROLLBACK ALWAYS SAYS SO (D14), even when a person pressed the button:
// the minutes it takes are long enough to put the phone down. The system
// routine server.update_failed, to admins. A success sends nothing, and nor
// does a run that stopped before anything changed: the person is watching.
//
// ★ NEVER BY ITSELF (D15): no schedule and no retry. Update now is offered only
// when App.UpdateCheck knows of a newer release (§17 Q5), and only where this
// server can update itself (unavailableReason).
//
// BUSY (§12.3): while a run is unfinished, everything a restart would cut short
// is refused (refuseWhileBusy), and the scheduled backup and the nightly upkeep
// wait (whenIdle). runNow refuses while any of them is running (_blocker).
// ============================================================================

import fs                  from 'fs';
import path                from 'path';
import crypto              from 'crypto';
import { log, personName } from '../../../shared/Utils.js';
import { LOG_EVENT, ORIGIN } from '../../../shared/Shared.js';
import { installRoot }     from '../Config.js';
import { followUnitRun }   from './Systemd.js';

// How many past runs the card lists.
const _HISTORY_LIMIT = 10;

// Read by the runner as the server's account; the name is its contract.
const _REQUEST_FILE = 'update-request.json';

// The sudo probe costs a process; the card polls while a run is going.
const _PERMISSION_TTL_MS = 60_000;

// The unit's own limits — 90 minutes to run, 60 for ExecStopPost to finish
// one — and a margin. Past that systemd has stopped it.
const _RUN_MAX_MS = (90 + 60 + 10) * 60_000;

// Why this server cannot update itself from the app, in words for the log and
// the refusal; the card has its own (step 4).
const _UNAVAILABLE = Object.freeze({
    not_installed:       'This server cannot be updated from the app. Update it from a terminal.',
    not_ours:            'This server is not running an installed release, so it is updated another way.',
    database_not_sqlite: 'This server\'s database is not SQLite, so it is updated from a terminal.',
    not_permitted:       'The server is not allowed to start its update. Update it from a terminal.',
});

export class ServerUpdate {
    constructor(app) {
        this.App = app;

        // The follow in flight, and the run it follows. Memory only: event_log
        // carries a run across the restart it causes.
        this._running = null;
        this._Run_    = null;

        // Finished runs, newest first, as _history() returns them.
        this._Recent_ = [];

        // The last sudo probe: { ok, at }.
        this._Permitted_ = null;
    }

    /** Read past runs, and pick up the run this server's restart was part of. Once, at boot. */
    async start() {
        try {
            this._Recent_ = await this._history();
            const Open_ = await this._unfinished();
            if (Open_) {
                log(this.App, 'INFO', 'ServerUpdate', 'An update was in progress when the server started — following it');
                this._follow(Open_, { resumed: true });
            }
        } catch (err) {
            log(this.App, 'ERROR', 'ServerUpdate', 'Could not read past updates', err);
        }
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /** Is a run unfinished? The jobs a restart would cut short ask (refuseWhileBusy). */
    get busy() {
        return !!this._running;
    }

    /**
     * Throw while an update is under way. Back up now, OS Update now, the border
     * router Install, Restart, Reboot, Shut down and a save that restarts each
     * call this before they start: the update restarts the server, and a restart
     * of theirs would cut the update short.
     */
    refuseWhileBusy() {
        if (this.busy) throw this._error('server_updating', 'The server is being updated. Try again when it finishes.');
    }

    /** Resolves when no run is in progress. A run that restarts this server never resolves here. */
    whenIdle() {
        return this._running ? this._running.then(() => {}, () => {}) : Promise.resolve();
    }

    /** Home's In progress (monitor/Jobs.js): the run in progress, or null. */
    async job() {
        if (!this._Run_) return null;
        const Live_ = await this._liveStatus();
        return { kind: 'server_update', subsystem: 'server_update', started_at: this._Run_.requested_at,
                 by: this._Run_.by, phase: Live_?.phase ?? null };
    }

    /**
     * Why this server cannot update itself from the app, or null when it can
     * (§12.1). A working checkout is asked first: it has no update tool either,
     * and "install the tool from a terminal" would be the wrong advice for it.
     */
    async unavailableReason() {
        if (!this._runsInstalledRelease())             return 'not_ours';
        if (!this.App.Host?.serverUpdateInstalled()) return 'not_installed';
        if (!String(this.App.config?.db?.type || 'sqlite').toLowerCase().startsWith('sqlite')) {
            return 'database_not_sqlite';
        }
        if (!(await this._permitted())) return 'not_permitted';
        return null;
    }

    /** Install the latest release now. Answers once the unit is started; the run takes minutes. */
    async runNow(actor) {
        const reason = await this.unavailableReason();
        if (reason) throw this._error(reason, _UNAVAILABLE[reason]);
        if (this.busy) throw this._error('busy', 'The server is already being updated.');

        const Check = this.App.UpdateCheck;
        if (!Check?.enabled) {
            throw this._error('check_off', 'Checking for new versions is switched off in System Settings → Features.');
        }
        if (!Check.update_available) {
            throw this._error('up_to_date', `No version newer than ${this.App.version} is known.`);
        }
        const Blocker_ = this._blocker();
        if (Blocker_) throw this._error(Blocker_.code, Blocker_.message);

        await this._begin(actor);
        return { started: true };
    }

    /** Everything the card shows, cheap enough to poll while a run is going (§12.4). */
    async getStatus() {
        const reason = await this.unavailableReason();
        const Check  = this.App.UpdateCheck;
        const Live_  = await this._liveStatus();
        const Blocker_ = this._running ? null : this._blocker();
        return {
            available:          !reason,
            unavailable_reason: reason,
            running_version:    this.App.version,
            // Where the installer put it, for the command the card shows instead.
            install_root:       installRoot(),
            check_enabled:      !!Check?.enabled,
            latest:             Check?.latest ?? null,
            update_available:   !!Check?.update_available,
            // Why GitHub gave no answer the last time: { code, status, retry_at }.
            check_failed:       Check?.failure ?? null,
            // What would refuse Update now at this moment: { code, message }.
            blocked:            Blocker_,
            running:            !!this._running,
            phase:              Live_?.phase ?? null,
            phases_done:        Live_?.phases_done ?? [],
            from_version:       Live_?.from_version ?? this._Run_?.from_version ?? null,
            to_version:         Live_?.to_version ?? null,
            started_at:         this._Run_?.requested_at ?? null,
            by:                 this._Run_?.by ?? null,
            last:               this._Recent_[0] ?? null,
            history:            this._Recent_,
        };
    }

    /**
     * The journal of the version the last update went back from, or null. Long,
     * so the card asks for it only when Details is opened.
     */
    async failureLog() {
        if (!this._Recent_[0]?.failure_log) return null;
        return this.App.Host?.readServerUpdateFailureLog() ?? null;
    }

    // ========================================================================
    // AVAILABILITY
    // ========================================================================

    // The service runs a release under this prefix — not a working checkout,
    // which is updated another way and which the runner refuses anyway.
    _runsInstalledRelease() {
        try {
            const cwd      = fs.realpathSync(process.cwd());
            const releases = path.join(fs.realpathSync(installRoot()), 'releases') + path.sep;
            return cwd.startsWith(releases);
        } catch {
            return false;
        }
    }

    async _permitted() {
        const now = Date.now();
        if (this._Permitted_ && now - this._Permitted_.at < _PERMISSION_TTL_MS) return this._Permitted_.ok;
        const ok = !!(await this.App.Host?.serverUpdatePermitted());
        this._Permitted_ = { ok, at: now };
        return ok;
    }

    // What a restart would cut short now, as { code, message }, or null. A
    // backup, an OS update, a border router install and the nightly upkeep each
    // refuse to start during an update; these are the ones that may be running
    // when a person presses it.
    _blocker() {
        const App = this.App;
        const later = 'Try again when it finishes.';
        if (App.Backup?.running)              return { code: 'backup_running',           message: `A backup is running. ${later}` };
        if (App.OsUpdates?.busy)              return { code: 'os_updating',              message: `The system is installing updates. ${later}` };
        if (App.BorderRouterInstall?.running) return { code: 'border_router_installing', message: `The border router is being installed. ${later}` };
        if (App.Upkeep?.running)              return { code: 'upkeep_running',           message: `The nightly upkeep is running. ${later}` };
        if (App.Pairing?.active)              return { code: 'pairing',                  message: `A device is being paired. ${later}` };
        if (App.Firmware?.jobs()?.length)     return { code: 'firmware_updating',        message: `A device is updating its firmware. ${later}` };
        for (const Adapter of App.Adapters ?? []) {
            const [first] = Adapter.restartBlockers?.() ?? [];
            if (first) return { code: 'protocol_busy', message: `${first} ${later}` };
        }
        return null;
    }

    // The protocols connected now: the new version must connect each again (D6).
    _connectedProtocols() {
        const names = [];
        for (const Adapter of this.App.Adapters ?? []) {
            let connected = false;
            try { connected = !!Adapter.isConnected(); } catch { /* not connected */ }
            if (connected) names.push(Adapter.protocol);
        }
        return names;
    }

    // ========================================================================
    // THE RUN
    // ========================================================================

    async _begin(actor) {
        const Run_ = {
            id:               crypto.randomUUID(),
            requested_at:     new Date().toISOString(),
            from_version:     this.App.version,
            latest_seen:      this.App.UpdateCheck?.latest ?? null,
            expect_protocols: this._connectedProtocols(),
            by:               personName(actor),
        };
        // Written before anything is recorded or started: a request that could
        // not be written is a refusal, not a run.
        await this._writeRequest(Run_);
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.SERVER_UPDATE,
            source:       'system',
            target_cid:   null,
            new_value:    'started',
            initiated_by: ORIGIN.UI,
            metadata:     Run_,
        });
        log(this.App, 'INFO', 'ServerUpdate',
            `Update from ${Run_.from_version} to ${Run_.latest_seen ?? 'the latest release'} requested by ${Run_.by ?? 'unknown'}`);
        this._follow(Run_, { resumed: false });
    }

    // The runner reads it as this server's account, checks every field, and
    // removes it when the run ends. Written whole and renamed into place.
    async _writeRequest(Run_) {
        const file = path.join(installRoot(), _REQUEST_FILE);
        const tmp  = `${file}.tmp-${process.pid}`;
        const body = JSON.stringify({ id: Run_.id, requested_at: Run_.requested_at,
                                      expect_protocols: Run_.expect_protocols }, null, 2);
        try {
            await fs.promises.writeFile(tmp, body, { mode: 0o600 });
            await fs.promises.rename(tmp, file);
        } catch (err) {
            await fs.promises.rm(tmp, { force: true }).catch(() => {});
            throw this._error('request_failed', `Could not write the update request: ${err.message}`);
        }
    }

    // The runner removes the request when it ends. One it never read — sudo
    // refused the start, or this server stopped before starting it — is
    // removed here once the run is over, so a later hand start of the unit
    // cannot act on it. Only this run's: the id is checked first.
    async _removeRequest(id) {
        const file = path.join(installRoot(), _REQUEST_FILE);
        try {
            const Req_ = JSON.parse(await fs.promises.readFile(file, 'utf8'));
            if (Req_?.id === id) await fs.promises.rm(file, { force: true });
        } catch { /* none, or not ours to judge */ }
    }

    _follow(Run_, { resumed }) {
        this._Run_ = Run_;
        this._running = (async () => {
            let Res_;
            try {
                Res_ = await this._run(Run_, { resumed });
            } catch (err) {
                Res_ = { ok: false, code: err.code ?? 'error', message: err.message };
            }
            this._conclude(Run_, Res_);
        })().catch(err => log(this.App, 'ERROR', 'ServerUpdate', 'Following the update ended badly', err))
            .finally(() => {
                this._running = null;
                this._Run_    = null;
            });
    }

    // Start the unit (unless picking a run back up), then wait for status.json
    // to answer with THIS run's id.
    async _run(Run_, { resumed }) {
        const Host     = this.App.Host;
        const isAnswer = (Res_) => !!Res_?.finished_at && Res_.id === Run_.id;

        if (resumed) {
            // An answer written while no server was up to read it — a rollback
            // that could not finish, put right by hand the next day — is read
            // now, before the follow's time limit can call it a timeout.
            const Done_ = await Host.readServerUpdateStatus();
            if (isAnswer(Done_)) return Done_;
        } else {
            try {
                await Host.startServerUpdate();
            } catch (err) {
                if (err.code !== 'PERMISSION_DENIED') throw err;
                // sudo said no after the probe said yes: ask again next time.
                this._Permitted_ = null;
                throw this._error('not_permitted', _UNAVAILABLE.not_permitted);
            }
        }

        const Followed_ = await followUnitRun({
            unitState:  () => Host.serverUpdateUnitState(),
            readAnswer: () => Host.readServerUpdateStatus(),
            isAnswer,
            asked_ms:   Date.parse(Run_.requested_at),
            resumed,
            max_ms:     _RUN_MAX_MS,
        });
        if (Followed_.answer) return Followed_.answer;
        return Followed_.ended === 'timeout'
            ? { ok: false, code: 'timeout', message: 'The update did not finish in the time it is allowed.' }
            : { ok: false, code: 'no_result',
                message: 'The update stopped without saying how it went. Its log is in the system journal.' };
    }

    // Record how it ended, and tell the admins when the server went back.
    _conclude(Run_, Res_) {
        const ok = Res_.ok === true;
        const Meta_ = {
            id:                Run_.id,
            requested_at:      Run_.requested_at,
            by:                Run_.by ?? null,
            from_version:      Res_.from_version ?? Run_.from_version ?? null,
            to_version:        Res_.to_version ?? null,
            started_at:        Res_.started_at ?? null,
            finished_at:       Res_.finished_at ?? new Date().toISOString(),
            code:              Res_.code ?? (ok ? 'ok' : 'error'),
            message:           Res_.message ?? '',
            cause:             Res_.cause ?? null,
            cause_message:     Res_.cause_message ?? null,
            rolled_back:       Res_.rolled_back === true,
            restarts_seen:     Number.isInteger(Res_.restarts_seen) ? Res_.restarts_seen : 0,
            protocols_missing: Array.isArray(Res_.protocols_missing) ? Res_.protocols_missing : [],
            failure_log:       Res_.failure_log === true,
        };
        this._record(ok, Meta_);
        this._removeRequest(Run_.id);
        log(this.App, ok ? 'INFO' : 'WARN', 'ServerUpdate', ok
            ? `Update finished (${Meta_.code}): ${Meta_.message}`
            : `Update failed (${Meta_.code}): ${Meta_.message}`);

        // ★ A version that WORKED moves the border router we installed
        // to the version it pins (BorderRouterInstall.afterServerUpdate): never
        // a version that went back, and never inside this run, whose rollback
        // knows nothing of the border router.
        if (ok) {
            this.App.BorderRouterInstall?.afterServerUpdate()
                .catch(err => log(this.App, 'ERROR', 'ServerUpdate', 'Could not update the border router after the server update', err));
        }

        if (!ok && Meta_.rolled_back) {
            this.App.Notification?.fireSystem('server.update_failed', {
                to_version:   Meta_.to_version ?? 'the new version',
                from_version: Meta_.from_version ?? this.App.version,
                reason:       Meta_.cause_message ?? '',
            }).catch(err => log(this.App, 'ERROR', 'ServerUpdate', 'Could not send the server.update_failed notice', err));
        }
    }

    // What the runner has written for the run being followed, or null.
    async _liveStatus() {
        if (!this._Run_) return null;
        const Res_ = await this.App.Host?.readServerUpdateStatus();
        return Res_?.id === this._Run_.id ? Res_ : null;
    }

    // ========================================================================
    // RECORD — event_log is the only memory of past runs
    // ========================================================================

    _record(ok, Meta_) {
        // The cache the card reads, updated now: EventLog.record defers the row.
        const Row = ServerUpdate._row({
            timestamp: new Date().toISOString(),
            new_value: ok ? 'ok' : 'failed',
            metadata:  JSON.stringify(Meta_),
        });
        this._Recent_ = [Row, ...this._Recent_].slice(0, _HISTORY_LIMIT);

        this.App.EventLog?.record({
            event_type:   LOG_EVENT.SERVER_UPDATE,
            source:       'system',
            target_cid:   null,
            new_value:    ok ? 'ok' : 'failed',
            initiated_by: ORIGIN.UI,
            metadata:     Meta_,
        });
    }

    async _history() {
        const Rows_ = await this.App.Database.all(
            `SELECT timestamp, new_value, metadata FROM event_log
              WHERE event_type = ? AND new_value IN ('ok', 'failed')
              ORDER BY timestamp DESC LIMIT ?`,
            [LOG_EVENT.SERVER_UPDATE, _HISTORY_LIMIT]);
        return Rows_.map(ServerUpdate._row);
    }

    // The newest row, when it is a 'started' one: the run this server's own
    // restart was part of, not yet recorded as ended.
    async _unfinished() {
        const Row = await this.App.Database.get(
            `SELECT new_value, metadata FROM event_log
              WHERE event_type = ? ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.SERVER_UPDATE]);
        if (Row?.new_value !== 'started') return null;
        const Meta_ = ServerUpdate._meta(Row.metadata);
        return Meta_.id && Meta_.requested_at ? Meta_ : null;
    }

    static _meta(text) {
        try { return JSON.parse(text ?? '{}') ?? {}; } catch { return {}; }
    }

    static _row(Row) {
        return { at: Row.timestamp, ok: Row.new_value === 'ok', ...ServerUpdate._meta(Row.metadata) };
    }

    _error(code, message) {
        const err = new Error(message);
        err.code  = code;
        return err;
    }
}
