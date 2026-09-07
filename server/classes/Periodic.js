// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PERIODIC
// ============================================================================
// One repeating background pass, with the three properties every repeating pass
// in this server needs and that four of them each had to remember separately.
// Mounted nowhere — each owner holds one (see HealthMonitor, Discovery,
// Maintenance, TelemetryPoller, SyncService).
//
// ★★ A CADENCE THAT COMES FROM CONFIG IS UNTRUSTED INPUT. Every one of these
// intervals is editable from the settings page, and `setInterval(fn, 0)` is not
// "off" — Node clamps it to 1ms. `interval_hours: 0` therefore turned the
// retention sweep (48 full-table scans) into a permanent hot loop, and
// `health.poll_seconds: 0` did the same to a pass that shells out. Neither one
// errors, both persist to disk, and the settings page that would undo it is
// served by the process they peg — so the bad value survives the restart that
// looks like the fix. A non-numeric value was worse: NaN also clamps to 1ms.
// The floor lives here so no caller can forget it, and it is the same doctrine
// Config.write() already applies to ports and the timezone.
//
// ★★ A PASS CAN NEVER OVERLAP ITSELF. These were setInterval, which asks again
// on a fixed clock whether or not the last pass came back. A verification sweep
// of many nodes, each with a ping timeout, outlives a 30s interval — and every
// tick past that point stacks another one. Re-arming AFTER the pass settles
// makes overlap structurally impossible rather than something each pass has to
// defend against, so the cadence means "gap between passes" and a slow pass
// simply runs less often. Firmware already worked this way; this is that shape,
// factored out.
//
// ★ THE TIMER NEVER HOLDS THE PROCESS OPEN (unref), so a pending pass cannot be
// the reason a shutting-down server lingers.
// ============================================================================

import { log } from '../../shared/Utils.js';

export class Periodic {
    /**
     * @param {object}   app
     * @param {object}   Spec
     * @param {string}   Spec.name          - label for log lines
     * @param {Function} Spec.run           - the pass; may be async, may throw
     * @param {number}   Spec.default_seconds - cadence when config says nothing
     * @param {number}   Spec.min_seconds   - the floor a config value cannot go below
     */
    constructor(app, { name, run, default_seconds, min_seconds }) {
        this.App = app;

        this._name            = name;
        this._run             = run;
        this._default_seconds = default_seconds;
        this._min_seconds     = min_seconds;

        this._seconds = default_seconds;
        this._timer   = null;
        this._started = 0;
    }

    /** The cadence actually in force, in seconds (already floored). */
    get seconds() {
        return this._seconds;
    }

    /** Whether the loop is armed. A pass may still be in flight after stop(). */
    get is_running() {
        return !!this._started;
    }

    /**
     * Adopt a cadence from config. Anything that is not a finite positive number
     * — 0, negative, NaN from a typed string, null — falls back to the default
     * rather than to 1ms, and the result is floored. Safe to call while running;
     * the new cadence applies from the next re-arm.
     *
     * @param {*} seconds - straight from config, unvalidated
     */
    setSeconds(seconds) {
        const asked = Number(seconds);
        const wanted = Number.isFinite(asked) && asked > 0 ? asked : this._default_seconds;

        this._seconds = Math.max(this._min_seconds, wanted);

        if (this._seconds !== asked && seconds != null) {
            log(this.App, 'WARN', 'Periodic',
                `${this._name}: cadence ${JSON.stringify(seconds)} is not usable — ` +
                `running every ${this._seconds}s instead`);
        }
        return this._seconds;
    }

    /**
     * Begin repeating. Idempotent — a second call while running is a no-op, so
     * a caller that starts on both boot and reload cannot end up with two loops.
     *
     * @param {object}  [Options]
     * @param {boolean} [Options.immediate] - run one pass now rather than waiting
     *                                        out the first interval
     */
    start({ immediate = false } = {}) {
        if (this._started) return;
        this._started = 1;

        if (immediate) {
            this._pass();
            return;
        }
        this._arm();
    }

    /**
     * Stop repeating. A pass already in flight is allowed to finish — it holds
     * no lock and cancelling it mid-way would leave its work half-done — but it
     * will not re-arm, because _started is what the re-arm checks.
     */
    stop() {
        this._started = 0;
        if (this._timer) {
            clearTimeout(this._timer);
            this._timer = null;
        }
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    _arm() {
        if (!this._started) return;
        this._timer = setTimeout(() => this._pass(), this._seconds * 1000);
        this._timer.unref?.();
    }

    async _pass() {
        this._timer = null;
        try {
            await this._run();
        } catch (error) {
            log(this.App, 'ERROR', 'Periodic',
                `${this._name} pass failed: ${error?.message ?? error}`);
        } finally {
            this._arm();
        }
    }
}
