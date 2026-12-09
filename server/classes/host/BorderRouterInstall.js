// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BORDER ROUTER INSTALL
// ============================================================================
// Installs the Thread border router (OpenThread Border Router) on this
// machine when a person presses Install on the Thread card — the same
// deploy/setup-otbr.sh a person can run from a shell. Mounted on
// App.BorderRouterInstall. design/Network_Radio_Design.md D19.
//
// THE RUN — OsUpdates' shape. The server never builds or installs anything
// itself: it starts ONE root-owned unit (Host.startBorderRouterInstall, put in
// place by deploy/_lib.sh ensure_otbr_install), then follows it: the unit's
// ActiveState says whether it is still going, and the file the script writes
// says how far it has got (its stage, and ninja's [n/N] while building) and
// how it ended.
//
// ★★ THE SERVER KEEPS RUNNING. The build gives way instead (setup-otbr.sh):
// one compile job per ~500 MB available, and the kernel's first choice to
// kill. Proven on a Pi 3 (spec Q13): ~30 minutes, the app slower now and then.
//
// ★ A UNIT, NEVER A CHILD: an update of ours restarts the server, and a child
// of the server would die with it, half-way through OTBR's own setup.
// event_log is the memory: a 'started' row when a person asks, an 'ok' /
// 'failed' row when it ends. start() finds a started row with nothing after it
// and picks the run back up, wherever it got to.
//
// NEVER WITH A BACKUP OR AN OS UPDATE. Install is refused while either runs;
// a scheduled backup waits for an install (Backup.js), and so does the nightly
// upkeep (Upkeep.js), so an OS update's restart cannot cut a build short.
//
// NO NOTICES. A person started it and the card shows it, as with OS Updates'
// Update now. HEALTH: while it runs, the border router reads "being installed"
// (MatterAdapter.borderRouterHealth), not down.
// ============================================================================

import { log, personName }    from '../../../shared/Utils.js';
import { LOG_EVENT, ORIGIN }  from '../../../shared/Shared.js';

// How often a run in progress is looked at.
const _POLL_MS = 10_000;

// A unit asked to start that has not been seen running by then never started.
const _START_GRACE_MS = 2 * 60_000;

// The unit's own TimeoutStartSec is 3 hours; past that it has been stopped.
const _MAX_RUN_MS = 3 * 60 * 60_000 + 10 * 60_000;

const _sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export class BorderRouterInstall {
    constructor(app) {
        this.App = app;

        // The run in flight, if any. Memory only: event_log carries it across
        // a restart.
        this._running      = null;
        this._requested_at = null;
        this._by           = null;
        // The last run that ended, as _last() reads it.
        this._Last = null;
    }

    /** Read the last run, and pick up a run a restart interrupted. Once, at boot. */
    async start() {
        try {
            this._Last = await this._last();
            const Open_ = await this._unfinished();
            if (Open_) {
                log(this.App, 'INFO', 'BorderRouterInstall', 'A border router install was in progress when the server stopped — following it');
                this._follow(Open_.requested_at, { resumed: true, by: Open_.by });
            }
        } catch (err) {
            log(this.App, 'ERROR', 'BorderRouterInstall', 'Could not read past border router installs', err);
        }
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /** Has the installer put the unit in place? On every machine with systemd. */
    get available() {
        return !!this.App.Host?.borderRouterInstallAvailable();
    }

    /** Is an install in progress? Backup.js and Upkeep.js ask. */
    get running() {
        return !!this._running;
    }

    /** Resolves when no install is in progress. */
    whenIdle() {
        return this._running ? this._running.then(() => {}, () => {}) : Promise.resolve();
    }

    /**
     * Start installing. The caller has checked that no border router is
     * installed here (the adapter that owns the Thread card).
     */
    begin(actor) {
        if (!this.available) {
            throw this._error('unavailable', 'This server cannot install a border router from the app. Run the command shown on the card instead.');
        }
        if (this.running)             throw this._error('busy', 'The border router is already being installed.');
        if (this.App.Backup?.running) throw this._error('backup_running', 'A backup is running. Try again when it finishes.');
        if (this.App.OsUpdates?.busy) throw this._error('os_updating', 'The system is installing updates. Try again when they finish.');

        const requested_at = new Date().toISOString();
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.BORDER_ROUTER_INSTALL,
            source:       'system',
            target_cid:   null,
            new_value:    'started',
            initiated_by: ORIGIN.UI,
            metadata:     { requested_at, by: personName(actor) },
        });
        log(this.App, 'INFO', 'BorderRouterInstall',
            `Border router install requested by ${actor?.email || actor?.user_id || 'unknown'}`);
        this._follow(requested_at, { by: personName(actor) });
        return { started: true };
    }

    /**
     * For the Thread card, cheap enough to poll while an install runs:
     *   running    an install is in progress
     *   stage      checking | fetching | tools | building | installing | starting
     *   step, steps  ninja's [n/N] while building
     *   stage_at   when that stage began (the card's time left is built from it)
     *   last       the last install that ended: { ok, message, finished_at }
     */
    /** Home's In progress (monitor/Jobs.js): the install running, or null. */
    async job() {
        if (!this.running) return null;
        const { stage, step, steps, stage_at } = await this.status();
        return { kind: 'border_router_install', subsystem: 'border_router', started_at: this._requested_at,
                 by: this._by, stage, step, steps, stage_at };
    }

    async status() {
        const Out_ = { running: this.running, stage: null, step: 0, steps: 0, stage_at: null, last: this._Last };
        if (!this.running) return Out_;
        const Res_ = await this.App.Host?.readBorderRouterInstall();
        if (this._answers(Res_) && !Res_.finished_at) {
            Out_.stage      = Res_.stage ?? null;
            Out_.step       = Number(Res_.step) || 0;
            Out_.steps      = Number(Res_.steps) || 0;
            Out_.stage_at   = Res_.stage_at ?? null;
        }
        return Out_;
    }

    // ========================================================================
    // THE RUN
    // ========================================================================

    _follow(requested_at, { resumed = false, by = null }) {
        this._requested_at = requested_at;
        this._by           = by;
        this._running = (async () => {
            let Result_;
            try {
                Result_ = await this._run(requested_at, { resumed });
            } catch (err) {
                Result_ = { ok: false, message: err.message };
            }
            this._record(Result_, requested_at);
        })().catch(err => log(this.App, 'ERROR', 'BorderRouterInstall', 'Border router install ended badly', err))
            .finally(() => {
                this._running      = null;
                this._requested_at = null;
                this._by           = null;
            });
    }

    // The script's answer to THIS request: a status file whose run began at
    // or after it (the script writes whole seconds).
    _answers(Res_) {
        if (!Res_?.started_at || !this._requested_at) return false;
        return Date.parse(Res_.started_at) >= Math.floor(Date.parse(this._requested_at) / 1000) * 1000;
    }

    // Start the unit (unless picking a run back up), then wait for its answer.
    async _run(requested_at, { resumed }) {
        const Host     = this.App.Host;
        const asked_ms = Date.parse(requested_at);

        if (!resumed) await Host.startBorderRouterInstall();

        let seen_running = resumed;
        while (Date.now() - asked_ms < _MAX_RUN_MS) {
            const Res_ = await Host.readBorderRouterInstall();
            if (this._answers(Res_) && Res_.finished_at) return Res_;

            const state = await Host.borderRouterInstallUnitState();
            if (state === 'activating' || state === 'active' || state === 'reloading') {
                seen_running = true;
            } else if (seen_running || Date.now() - asked_ms > _START_GRACE_MS) {
                // The unit has stopped (or never started): one last look for its answer.
                const Last_ = await Host.readBorderRouterInstall();
                if (this._answers(Last_) && Last_.finished_at) return Last_;
                return { ok: false, message: 'The install stopped without saying how it went. Its log is in the system journal.' };
            }
            await _sleep(_POLL_MS);
        }
        return { ok: false, message: 'The install did not finish within three hours.' };
    }

    // ========================================================================
    // RECORD — event_log is the only memory of past installs
    // ========================================================================

    _record(Res_, requested_at) {
        const ok = Res_.ok === true;
        const Meta_ = {
            requested_at,
            started_at:  Res_.started_at ?? null,
            finished_at: Res_.finished_at ?? new Date().toISOString(),
            stage:       Res_.stage ?? null,
            message:     Res_.message ?? null,
        };
        this._Last = { ok, ...Meta_ };
        log(this.App, ok ? 'INFO' : 'WARN', 'BorderRouterInstall', ok
            ? `Border router installed: ${Meta_.message ?? ''}`
            : `Border router install failed at ${Meta_.stage ?? 'the start'}: ${Meta_.message ?? ''}`);
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.BORDER_ROUTER_INSTALL,
            source:       'system',
            target_cid:   null,
            new_value:    ok ? 'ok' : 'failed',
            initiated_by: ORIGIN.UI,
            metadata:     Meta_,
        });
    }

    async _last() {
        const Row = await this.App.Database.get(
            `SELECT new_value, metadata FROM event_log
              WHERE event_type = ? AND new_value IN ('ok', 'failed')
              ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.BORDER_ROUTER_INSTALL]);
        return Row ? { ok: Row.new_value === 'ok', ...BorderRouterInstall._meta(Row.metadata) } : null;
    }

    // The newest row, when it is a 'started' one: an install asked for and
    // never recorded as ended, because the server stopped in the middle of it.
    async _unfinished() {
        const Row = await this.App.Database.get(
            `SELECT new_value, metadata FROM event_log
              WHERE event_type = ? ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.BORDER_ROUTER_INSTALL]);
        if (Row?.new_value !== 'started') return null;
        const Meta_ = BorderRouterInstall._meta(Row.metadata);
        return Meta_.requested_at ? { requested_at: Meta_.requested_at, by: Meta_.by ?? null } : null;
    }

    static _meta(text) {
        try { return JSON.parse(text ?? '{}') ?? {}; } catch { return {}; }
    }

    _error(code, message) {
        const err = new Error(message);
        err.code  = code;
        return err;
    }
}
