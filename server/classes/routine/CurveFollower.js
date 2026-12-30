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
// A curve is a STEP function (managers/CurveMath.js: the active row is the latest at or
// before now), so the only instants where anything changes are the row times.
// This engine arms a generic Timer countdown to the next row edge of each
// followed curve, applies on fire, then re-arms for the following edge — the same
// arming lifecycle as the Do engine (routine/ScheduleDoEngine.js), reusing
// App.Timer rather than polling.
//
// Division of labour:
//   ScheduleDoEngine.nextMomentEdge — when a row's TimeSpec (fixed / sunrise /
//                     sunset ± offset) next comes round: the one rule for that,
//                     shared with every Do moment and the backup schedule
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
// App.rearmClockDriven() re-arms all when the home location shifts sun edges.
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { clockLabel } from '../../../shared/Day.js';
import { normalizeSpec } from '../../../shared/TimeSpec.js';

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
        const followed = this._followed();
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
            `Curve ${curve_cid} armed (next row ${clockLabel(next)}) - fires at ${fire_at}`);
    }

    /** Cancel the armed countdown for a curve (edit/delete/unassign/pre-rearm). */
    cancel(curve_cid) {
        if (!this.ARMED.has(curve_cid)) return;
        this.app.Timer.cancelCountdown(this._key(curve_cid));
        this.ARMED.delete(curve_cid);
    }

    /**
     * Re-arm every followed curve. Called when the home location or region changes —
     * armed sun/holiday-relative edges were computed with old data, and so was the
     * value clients are showing.
     */
    reloadAll() {
        for (const curve_cid of [...this.ARMED]) this.cancel(curve_cid);
        this.load();
        for (const curve_cid of this._followed()) this.app.Curve.announce(curve_cid);
    }

    /** Nothing to tear down — Timer.shutdown() clears the countdowns. */
    shutdown() {
        this.ARMED.clear();
        log(this.app, 'INFO', 'CurveFollower', 'Curve follower stopped');
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    /** The curves at least one service follows. */
    _followed() {
        return new Set(Object.values(this.app.DeviceService.LEVEL_CURVE_CIDS ?? {}));
    }

    _key(curve_cid) {
        return `curve::${curve_cid}`;
    }

    /**
     * Countdown callback: apply the curve's now-current value to every service that
     * follows it, then re-arm for the following edge — also on failure, so one bad
     * fire doesn't silence the curve.
     *
     * ★ A LATE FIRE STILL APPLIES, unlike a Do moment's (Day.js isMissedEdge): it
     * sets the curve's value for NOW, which is the right level however late the
     * edge came — after a clock corrected at boot, it is what puts the light right.
     */
    async _fire(curve_cid) {
        // First, and whatever the devices do: the curve's value moved by the
        // clock, and a service that is off or held still shows it.
        this.app.Curve.announce(curve_cid);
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
     * Curve rows carry no weekday gate (unlike Do moments), so every row recurs
     * daily — and when one next comes round is the question a Do moment asks.
     *
     * ★ ASKED OF nextMomentEdge, NOT SCANNED HERE. This file had its own copy
     * of the day-by-day scan, identical today — and the copies of that scan
     * are what Day.js was written to stop, after they drifted once already.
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
            const at = this.app.ScheduleDoEngine?.nextMomentEdge(normalizeSpec(row.from), now)?.at ?? null;
            if (at && (!earliest || at < earliest)) earliest = at;
        }
        return earliest;
    }
}
