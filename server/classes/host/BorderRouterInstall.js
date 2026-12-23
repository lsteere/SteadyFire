// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BORDER ROUTER INSTALL
// ============================================================================
// Installs the Thread border router (OpenThread Border Router) on this
// machine when a person presses Install on the Thread card, and UPDATES one
// we installed — from Update on the card, and by itself after a Server
// Update that worked. The same deploy/setup-otbr.sh a person can run from a
// shell. Mounted on App.BorderRouterInstall. design/Network_Radio_Design.md
// D19, Q14b.
//
// THE RUN — OsUpdates' shape. The server never installs anything itself: it
// starts ONE root-owned unit (Host.startBorderRouterInstall, put in place by
// deploy/_lib.sh ensure_otbr_install), then follows it: the unit's ActiveState
// says whether it is still going, and the file the script writes says how far
// it has got (its stage) and how it ended. Two units, one script: the install
// unit, and the update unit, which runs it with --update — nothing changes
// but the programs: the radio, the settings and whether it is on stay.
//
// ★ NOTHING IS BUILT HERE. The script downloads the border router this project
// builds (scripts/build-otbr.sh), checks it against the sha256 the release
// pins (deploy/otbr-release), and installs it: about a minute, beside a server
// that keeps running.
//
// ★★ UPDATED BY ITSELF ONLY WHERE WE INSTALLED A BUILD, and only
// forward (updateOffer). A border router compiled here before 0.17 is offered
// Update on the card, never moved by itself: its source is deleted once it is
// replaced, so that first move cannot be undone. One built by hand (prd, the
// dev box) is offered a SWITCH to ours, by a press only, never by itself: the
// card says what it runs and that we do not update it. Its source is not ours
// and is left where it is, so going back is installing it again the way it
// was built. Once switched it is ours, and updates by itself. The trigger is
// a Server Update that WORKED (ServerUpdate._conclude), never one that went
// back, and never a schedule: the release that pins the newer version is the
// one that asks.
// ★ The script puts the previous programs back when the new ones do not reach
// a radio the old ones did, and says it failed.
//
// ★ A UNIT, NEVER A CHILD: an update of ours restarts the server, and a child
// of the server would die with it, half-way through OTBR's own setup.
// event_log is the memory: a 'started' row when it is asked for, an 'ok' /
// 'failed' row when it ends. start() finds a started row with nothing after it
// and picks the run back up, wherever it got to.
//
// NEVER WITH A BACKUP OR AN OS UPDATE. A press is refused while either runs;
// the update after a Server Update waits for them. A scheduled backup waits for
// a run (Backup.js), and so does the nightly upkeep (Upkeep.js), so an OS
// update's restart cannot cut one short.
//
// NOTICES: only when an update nobody pressed fails (border_router.
// update_failed, admins) — that one nobody is watching. A press is shown on the
// card, as with OS Updates' Update now. HEALTH: while it runs, the border
// router reads "being installed" (MatterAdapter.borderRouterHealth), not down.
// ============================================================================

import { log, personName }    from '../../../shared/Utils.js';
import { LOG_EVENT, ORIGIN }  from '../../../shared/Shared.js';
import { isNewerVersion }     from '../../../shared/Version.js';
import { followUnitRun }      from './Systemd.js';



export class BorderRouterInstall {
    constructor(app) {
        this.App = app;

        // The run in flight, if any. Memory only: event_log carries it across
        // a restart.
        this._running = null;
        this._Run_    = null;   // { requested_at, by, mode, automatic, from_version, to_version }
        // The last run that ended, as _last() reads it.
        this._Last = null;
    }

    /** Read the last run, and pick up a run a restart interrupted. Once, at boot. */
    async start() {
        try {
            this._Last = await this._last();
            const Open_ = await this._unfinished();
            if (Open_) {
                log(this.App, 'INFO', 'BorderRouterInstall', `A border router ${Open_.mode} was in progress when the server stopped — following it`);
                this._follow(Open_, { resumed: true });
            }
        } catch (err) {
            log(this.App, 'ERROR', 'BorderRouterInstall', 'Could not read past border router installs', err);
        }
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /** Has the installer put the install unit in place? On every machine with systemd. */
    get available() {
        return !!this.App.Host?.borderRouterInstallAvailable('install');
    }

    /** And the update unit? */
    get updateAvailable() {
        return !!this.App.Host?.borderRouterInstallAvailable('update');
    }

    /** Is a run in progress? Backup.js and Upkeep.js ask. */
    get running() {
        return !!this._running;
    }

    /** Resolves when no run is in progress. */
    whenIdle() {
        return this._running ? this._running.then(() => {}, () => {}) : Promise.resolve();
    }

    /**
     * A border router to put in place of the one installed here, or null:
     *   from        the version installed, or null for one compiled here
     *   to          the version this release installs
     *   automatic   moved by itself after a Server Update (a build we
     *               installed; one compiled here moves by a press, once)
     *   by_hand     the one here was built by hand: a switch to ours, by a
     *               press. `from` is what it reports, which says nothing of
     *               whether it is older, so it is never called newer.
     * Null where none is installed, and where the one we installed is this
     * release's or newer (never back, by itself or not).
     */
    async updateOffer() {
        const V_ = await this.App.Host?.readBorderRouterVersions();
        if (!V_?.pinned) return null;
        if (V_.installed) {
            return isNewerVersion(V_.installed, V_.pinned)
                ? { from: V_.installed, to: V_.pinned, automatic: true } : null;
        }
        if (V_.source_build) return { from: null, to: V_.pinned, automatic: false };
        return V_.by_hand ? { from: V_.by_hand, to: V_.pinned, automatic: false, by_hand: true } : null;
    }

    /**
     * Start installing (no border router here: the caller, the adapter that owns
     * the Thread card, has checked) or updating (`mode: 'update'`, refused
     * without an updateOffer). `actor` null: by itself, after a Server Update.
     */
    async begin(actor, { mode = 'install' } = {}) {
        const updating = mode === 'update';
        if (!(updating ? this.updateAvailable : this.available)) {
            throw this._error('unavailable', updating
                ? 'This server cannot update its border router from the app. Run the command shown on the card instead.'
                : 'This server cannot install a border router from the app. Run the command shown on the card instead.');
        }
        if (this.running)             throw this._error('busy', 'The border router is already being installed.');
        if (this.App.Backup?.running) throw this._error('backup_running', 'A backup is running. Try again when it finishes.');
        if (this.App.OsUpdates?.busy) throw this._error('os_updating', 'The system is installing updates. Try again when they finish.');
        this.App.ServerUpdate?.refuseWhileBusy();

        const Offer_ = updating ? await this.updateOffer() : null;
        if (updating && !Offer_) throw this._error('no_update', 'There is no border router to update to on this server.');
        // The await above let another press in.
        if (this.running) throw this._error('busy', 'The border router is already being installed.');

        const Run_ = {
            requested_at: new Date().toISOString(),
            by:           personName(actor),
            mode,
            automatic:    !actor,
            from_version: Offer_?.from ?? null,
            to_version:   Offer_?.to ?? null,
        };
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.BORDER_ROUTER_INSTALL,
            source:       'system',
            target_cid:   null,
            new_value:    'started',
            initiated_by: actor ? ORIGIN.UI : ORIGIN.TIMER,
            metadata:     Run_,
        });
        log(this.App, 'INFO', 'BorderRouterInstall', actor
            ? `Border router ${mode} requested by ${actor.email || actor.user_id || 'unknown'}`
            : `Border router update to ${Run_.to_version} after the server update`);
        this._follow(Run_, {});
        return { started: true };
    }

    /**
     * A Server Update has worked: move a border router we installed to
     * the version this release pins (updateOffer's `automatic`). Waits for the
     * update's own follow to end, and for a backup or an OS update running;
     * anything else that stops it is logged, and the card's Update stays.
     * ★ initiated_by stays UI: a person's press of Update now is the cause.
     */
    async afterServerUpdate() {
        await this.App.ServerUpdate?.whenIdle();
        await this.App.Backup?.whenIdle();
        await this.App.OsUpdates?.whenIdle();
        const Offer_ = await this.updateOffer();
        if (!Offer_?.automatic || !this.updateAvailable) return;
        try {
            await this.begin(null, { mode: 'update' });
        } catch (err) {
            log(this.App, 'WARN', 'BorderRouterInstall', `Could not start the border router update after the server update: ${err.message}`);
        }
    }

    /** Home's In progress (monitor/Jobs.js): the run in progress, or null. */
    async job() {
        const Run_ = this._Run_;
        if (!this.running || !Run_) return null;
        const { stage, stage_at } = await this.status();
        return { kind: 'border_router_install', subsystem: 'border_router', started_at: Run_.requested_at,
                 by: Run_.by, mode: Run_.mode, stage, stage_at };
    }

    /**
     * For the Thread card, cheap enough to poll while a run is going:
     *   running    a run is in progress
     *   mode       'install' | 'update', while it runs
     *   stage      checking | fetching | installing | starting | restoring
     *   stage_at   when that stage began
     *   last       the last run that ended: { ok, mode, message, finished_at, … }
     */
    async status() {
        const Out_ = { running: this.running, mode: this._Run_?.mode ?? null, stage: null, stage_at: null, last: this._Last };
        if (!this.running) return Out_;
        const Res_ = await this.App.Host?.readBorderRouterInstall();
        if (this._answers(Res_) && !Res_.finished_at) {
            Out_.stage      = Res_.stage ?? null;
            Out_.stage_at   = Res_.stage_at ?? null;
        }
        return Out_;
    }

    // ========================================================================
    // THE RUN
    // ========================================================================

    _follow(Run_, { resumed = false }) {
        this._Run_ = Run_;
        this._running = (async () => {
            let Result_;
            try {
                Result_ = await this._run(Run_, { resumed });
            } catch (err) {
                Result_ = { ok: false, message: err.message };
            }
            this._record(Result_, Run_);
        })().catch(err => log(this.App, 'ERROR', 'BorderRouterInstall', 'Border router install ended badly', err))
            .finally(() => {
                this._running = null;
                this._Run_    = null;
            });
    }

    // The status file, as it bears on THIS request: unfinished, it is the run
    // in progress; finished, it answers only if it finished at or after the
    // request (the script writes whole seconds) — an older one is the last run's.
    // ★ By when it FINISHED, never when it began: a press while a run is going
    // joins that run (systemd starts a oneshot once), and its answer began
    // before the press. Matched by its start, it read as nobody's answer, and
    // the run that installed the border router was recorded as failed (tst,
    // 2026-12-09, a run the server had stopped following).
    _answers(Res_) {
        if (!Res_?.started_at || !this._Run_) return false;
        if (!Res_.finished_at) return true;
        return Date.parse(Res_.finished_at) >= Math.floor(Date.parse(this._Run_.requested_at) / 1000) * 1000;
    }

    // Start the unit (unless picking a run back up), then wait for its answer.
    async _run(Run_, { resumed }) {
        const Host     = this.App.Host;
        const asked_ms = Date.parse(Run_.requested_at);

        if (!resumed) await Host.startBorderRouterInstall(Run_.mode);

        const Done_ = await followUnitRun({
            unitState:  () => Host.borderRouterInstallUnitState(Run_.mode),
            readAnswer: () => Host.readBorderRouterInstall(),
            isAnswer:   Res_ => this._answers(Res_) && !!Res_.finished_at,
            asked_ms, resumed,
        });
        if (Done_.answer) return Done_.answer;
        return Done_.ended === 'timeout'
            ? { ok: false, message: 'It did not finish within three hours.' }
            : { ok: false, message: 'It stopped without saying how it went. Its log is in the system journal.' };
    }

    // ========================================================================
    // RECORD — event_log is the only memory of past runs
    // ========================================================================

    _record(Res_, Run_) {
        const ok = Res_.ok === true;
        const Meta_ = {
            requested_at: Run_.requested_at,
            mode:         Run_.mode,
            automatic:    Run_.automatic,
            from_version: Run_.from_version,
            to_version:   Run_.to_version,
            started_at:   Res_.started_at ?? null,
            finished_at:  Res_.finished_at ?? new Date().toISOString(),
            stage:        Res_.stage ?? null,
            message:      Res_.message ?? null,
        };
        this._Last = { ok, ...Meta_ };
        log(this.App, ok ? 'INFO' : 'WARN', 'BorderRouterInstall', ok
            ? `Border router ${Run_.mode} done: ${Meta_.message ?? ''}`
            : `Border router ${Run_.mode} failed at ${Meta_.stage ?? 'the start'}: ${Meta_.message ?? ''}`);
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.BORDER_ROUTER_INSTALL,
            source:       'system',
            target_cid:   null,
            new_value:    ok ? 'ok' : 'failed',
            initiated_by: Run_.automatic ? ORIGIN.TIMER : ORIGIN.UI,
            metadata:     Meta_,
        });

        if (!ok && Run_.automatic) {
            this.App.Notification?.fireSystem('border_router.update_failed', {
                to_version: Run_.to_version ?? 'the new version',
                message:    Meta_.message ?? '',
            }).catch(err => log(this.App, 'ERROR', 'BorderRouterInstall', 'Could not send the border_router.update_failed notice', err));
        }
    }

    async _last() {
        const Row = await this.App.Database.get(
            `SELECT new_value, metadata FROM event_log
              WHERE event_type = ? AND new_value IN ('ok', 'failed')
              ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.BORDER_ROUTER_INSTALL]);
        if (!Row) return null;
        const Meta_ = BorderRouterInstall._meta(Row.metadata);
        return { ok: Row.new_value === 'ok', ...Meta_, mode: Meta_.mode === 'update' ? 'update' : 'install' };
    }

    // The newest row, when it is a 'started' one: a run asked for and never
    // recorded as ended, because the server stopped in the middle of it. A row
    // from before updates existed is an install.
    async _unfinished() {
        const Row = await this.App.Database.get(
            `SELECT new_value, metadata FROM event_log
              WHERE event_type = ? ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.BORDER_ROUTER_INSTALL]);
        if (Row?.new_value !== 'started') return null;
        const Meta_ = BorderRouterInstall._meta(Row.metadata);
        if (!Meta_.requested_at) return null;
        return {
            requested_at: Meta_.requested_at,
            by:           Meta_.by ?? null,
            mode:         Meta_.mode === 'update' ? 'update' : 'install',
            automatic:    Meta_.automatic === true,
            from_version: Meta_.from_version ?? null,
            to_version:   Meta_.to_version ?? null,
        };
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
