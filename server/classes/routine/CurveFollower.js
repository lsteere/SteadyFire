// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CURVE FOLLOWER (clock-driven curve re-assertion)
// ============================================================================
// Makes an assigned level curve FOLLOW the clock while a service is already on:
// as the curve steps into a new row, every on service that follows that curve is
// re-set to the row's brightness (and turned off when the row is 0%). This is the
// standing counterpart to the one-shot activation swap in DeviceService — that
// resolves the curve the moment a light comes on; this keeps it tracking after.
//
// A curve is a STEP function (domain/Curve.js: the active row is the latest at or
// before now), so the only instants where anything changes are the row times.
// This engine arms a generic Timer countdown to the next row edge of each
// followed curve, applies on fire, then re-arms for the following edge — the same
// arming lifecycle as the schedule-source engine (routine/Schedule.js), reusing
// App.Timer and App.Sun rather than polling.
//
// Division of labour:
//   App.Sun         — resolves a row's TimeSpec (fixed / sunrise / sunset ± offset)
//   CurveFollower   — arming lifecycle, per CURVE
//   Timer           — pure countdown scheduling (startCountdown/cancelCountdown)
//   DeviceService   — owns the follow POLICY (applyLevelCurveFollow): what to send,
//                     0 = off, never self-on, and override always wins
//
// Nothing is persisted — the next edge is always recomputed, so a restart re-derives
// and edges missed while down are simply skipped (only future edges are armed).
//
// Mounted on App.CurveFollower. Curve.update() re-arms the edited curve; the
// service-settings command re-arms when a service's curve assignment changes;
// Config.reloadAll() re-arms all when the home location/region shifts sun edges.
// ============================================================================

import { log } from '../../../shared/Utils.js';

const _LOOKAHEAD_DAYS = 366;   // matches App.ScheduleAllow: resolve up to a year out

export class CurveFollower {
    constructor(app) {
        this.app = app;
        // curve_cids that currently have an armed countdown.
        this.ARMED = new Set();
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /** Arm every curve that at least one service follows. Called once at startup. */
    load() {
        const followed = new Set(Object.values(this.app.DeviceService.LEVEL_CURVE_CIDS ?? {}));
        for (const curve_cid of followed) this.rearm(curve_cid);
        log(this.app, 'INFO', 'CurveFollower', `${followed.size} followed curve(s) armed`);
    }

    /**
     * Recompute and arm the next row edge for one curve, replacing any armed
     * countdown. A curve nothing follows, or one with no upcoming edge, ends up
     * unarmed. Safe to call after any curve edit or assignment change.
     *
     * @param {string} curve_cid
     */
    rearm(curve_cid) {
        this.cancel(curve_cid);
        if (!curve_cid) return;

        // Only worth a timer when a service actually follows this curve.
        if (this.app.DeviceService.endpointsForLevelCurve(curve_cid).length === 0) return;

        const next = this._nextEdge(curve_cid);
        if (!next) {
            log(this.app, 'WARN', 'CurveFollower',
                `Curve ${curve_cid} has no upcoming row edge (empty/unresolvable) — not armed`);
            return;
        }

        const fire_at = this.app.Timer.startCountdown(
            this._key(curve_cid), next, () => this._fire(curve_cid)
        );
        this.ARMED.add(curve_cid);

        log(this.app, 'INFO', 'CurveFollower',
            `Curve ${curve_cid} armed (next row ${this._label(next)}) - fires at ${fire_at}`);
    }

    /** Cancel the armed countdown for a curve (edit/delete/unassign/pre-rearm). */
    cancel(curve_cid) {
        if (!this.ARMED.has(curve_cid)) return;
        this.app.Timer.cancelCountdown(this._key(curve_cid));
        this.ARMED.delete(curve_cid);
    }

    /**
     * Re-arm every followed curve. Called when the home location or region changes —
     * armed sun/holiday-relative edges were computed with old data.
     */
    reloadAll() {
        for (const curve_cid of [...this.ARMED]) this.cancel(curve_cid);
        this.load();
    }

    /** Nothing to tear down — Timer.shutdown() clears the countdowns. */
    shutdown() {
        this.ARMED.clear();
        log(this.app, 'INFO', 'CurveFollower', 'Curve follower stopped');
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    _key(curve_cid) {
        return `curve::${curve_cid}`;
    }

    /**
     * Countdown callback: apply the curve's now-current value to every service that
     * follows it, then re-arm for the following edge — also on failure, so one bad
     * fire doesn't silence the curve.
     */
    async _fire(curve_cid) {
        const endpoints = this.app.DeviceService.endpointsForLevelCurve(curve_cid);
        for (const endpoint_cid of endpoints) {
            try {
                await this.app.DeviceService.applyLevelCurveFollow(endpoint_cid);
            } catch (error) {
                log(this.app, 'ERROR', 'CurveFollower',
                    `Curve follow failed for ${endpoint_cid}: ${error.message}`);
            }
        }
        this.rearm(curve_cid);
    }

    /**
     * The next row-time edge of a curve, across all its rows, strictly after now.
     * Curve rows carry no weekday gate (unlike schedule sources), so every row
     * recurs daily.
     *
     * @param {string} curve_cid
     * @returns {Date|null}
     */
    _nextEdge(curve_cid) {
        const curve = this.app.Curve.getById(curve_cid);
        if (!curve?.rows?.length) return null;

        const now = new Date();
        let earliest = null;
        for (const row of curve.rows) {
            const at = this._nextRowTime(row.from, now);
            if (at && (!earliest || at < earliest)) earliest = at;
        }
        return earliest;
    }

    /** Next occurrence of a single row's TimeSpec after `after`. */
    _nextRowTime(spec, after) {
        if (spec == null) return null;
        const base = this._startOfDay(after);
        for (let d = 0; d <= _LOOKAHEAD_DAYS; d++) {
            const day = this._addDays(base, d);
            const at  = this.app.Sun.resolveSpecToDate(spec, day);
            if (at && at > after) return at;
        }
        return null;
    }

    /** Human label for a fire instant ("21:30") — logs. */
    _label(date) {
        const hh = String(date.getHours()).padStart(2, '0');
        const mm = String(date.getMinutes()).padStart(2, '0');
        return `${hh}:${mm}`;
    }

    _startOfDay(d) {
        return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
    }

    _addDays(d, n) {
        return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 0, 0, 0, 0);
    }
}
