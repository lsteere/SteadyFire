// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// EVENT LOG
// ============================================================================
// Owns all writes to the event_log table. Nothing writes to event_log directly
// — all inserts go through this service.
//
// record() is fire-and-forget: callers never await it. Writes are deferred via
// setImmediate() so they never block the hot path. Errors are logged and
// swallowed — this service must never throw.
//
// TRANSITION COALESCING: attributes flagged coalesce_transitions (a dimmer
// ramp — CurrentLevel) arrive as bursts of many rows where only the SETTLED
// value carries audit meaning. recordAudit() holds a burst and writes a single
// row once the value stops moving (a quiet window). recordAnchor() overrides
// that when a mid-burst value tripped a Watch and must stay auditable.
// ============================================================================

import { log, buildCid } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';

// Fallback settle window (ms) when config omits event_log.coalesce_window_ms.
const DEFAULT_COALESCE_WINDOW_MS = 2000;

export class EventLog {
    constructor(app) {
        this.app = app;
        // Per-target burst buffer for transition coalescing.
        // target_cid -> { candidate, lastValue, timer }
        this._bursts = new Map();
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /**
     * Write an event to event_log. Fire-and-forget — never awaited.
     *
     * @param {object} entry
     * @param {string}  entry.event_id        - Unique event ID (generated if omitted)
     * @param {string|null}  entry.parent_event_id
     * @param {string}  entry.event_type      - 'attribute_change' | 'watch' | 'routine' | 'command' | 'user_action'
     * @param {string}  entry.source          - 'device' | 'user' | 'routine' | 'system'
     * @param {string|null}  entry.target_cid
     * @param {*|null}       entry.old_value
     * @param {*|null}       entry.new_value
     * @param {string}       entry.initiated_by    - origin actor: 'physical' | 'ui' | 'timer' | 'watch' | 'schedule_do' | 'mode' | 'routine' | 'device'; defaults to 'device'
     * @param {string|null}  entry.session_id
     * @param {string|null}  entry.ip_address
     * @param {object|null}  entry.metadata        - stored as JSON string
     */
    record(entry) {
        const timestamp = new Date().toISOString();
        setImmediate(() => this._write(entry, timestamp));
    }

    /**
     * Audit-write an attribute change, coalescing transition bursts when the
     * attribute is flagged for it.
     *
     * @param {object}  entry     Event entry (see record()).
     * @param {boolean} coalesce  True for a transition-burst attribute.
     * @returns {boolean} true if the change is durably written (or scheduled to
     *   write now); false if it was HELD in a burst and is not yet an anchor.
     */
    recordAudit(entry, coalesce) {
        if (!coalesce) {
            this.record(entry);
            return true;
        }
        this._coalesce(entry);
        return false;
    }

    /**
     * Force this exact change to be durably audited NOW — used when it tripped a
     * Watch and must anchor the resulting watch/routine rows, overriding
     * coalescing. Marks the target so the burst's settle does not re-emit this
     * same value. Safe to call when no burst is pending.
     *
     * @param {object} entry  Event entry (see record()).
     */
    recordAnchor(entry) {
        this.record(entry);
        const slot = this._bursts.get(entry.target_cid);
        // Mark the value as audited so an identical settle is not re-emitted.
        if (slot) slot.lastValue = String(entry.new_value);
    }

    /**
     * Flush every pending burst immediately — writes each target's settled value
     * without waiting out its window. Called on graceful shutdown so an
     * in-flight ramp's final value is not lost.
     */
    flushAll() {
        for (const target of [...this._bursts.keys()]) this._flushBurst(target);
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    _coalesceWindowMs() {
        const ms = this.app.config?.event_log?.coalesce_window_ms;
        return Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_COALESCE_WINDOW_MS;
    }

    // Hold entry as the target's latest candidate and (re)arm the settle timer.
    _coalesce(entry) {
        const target = entry.target_cid;
        let slot = this._bursts.get(target);
        if (!slot) {
            // First change of a burst carries the transition's IDENTITY: its
            // origin (the echo that claimed our command's origin stamp — curve,
            // ui, physical) and its starting value. The settled row inherits all
            // of that and keeps only the LAST value, so a curve-driven ramp stays
            // attributed to the curve (not the trailing stamp-less echoes) and
            // reads as a range (start → settled).
            slot = { firstEntry: entry, candidate: null, lastValue: undefined, timer: null };
            this._bursts.set(target, slot);
        }
        slot.candidate = entry;
        if (slot.timer) clearTimeout(slot.timer);
        slot.timer = setTimeout(() => this._flushBurst(target), this._coalesceWindowMs());
        // Never let a pending settle keep the process alive at shutdown.
        slot.timer.unref?.();
    }

    // Emit the settled value for a target and clear its burst.
    _flushBurst(target) {
        const slot = this._bursts.get(target);
        if (!slot) return;
        if (slot.timer) clearTimeout(slot.timer);
        this._bursts.delete(target);
        const candidate = slot.candidate;
        // Suppress a settle that only restates the value already anchored for
        // this target (e.g. a mid-ramp value that tripped a Watch was the last).
        if (candidate && String(candidate.new_value) !== slot.lastValue) {
            // Emit the burst's IDENTITY (origin, start value, audit links) with
            // only the settled value swapped in — so the row reads start →
            // settled and keeps the initiator's attribution. A FRESH event_id is
            // minted: the settled row is its own audit record, and reusing
            // firstEntry's id would collide if that first echo was already
            // written as a Watch anchor.
            this.record({ ...slot.firstEntry, event_id: buildCid(ENTITY.EVENT), new_value: candidate.new_value });
        }
    }

    async _write(entry, timestamp) {
        try {
            const {
                event_id        = buildCid(ENTITY.EVENT),
                parent_event_id = null,
                event_type,
                source,
                target_cid      = null,
                old_value       = null,
                new_value       = null,
                initiated_by    = 'device',
                session_id      = null,
                ip_address      = null,
                metadata        = null,
            } = entry;

            await this.app.Database.run(
                `INSERT INTO event_log
                     (event_id, parent_event_id, event_type, source,
                      target_cid, old_value, new_value, initiated_by,
                      session_id, ip_address, metadata, timestamp)
                 VALUES
                     (?, ?, ?,
                      ?, ?, ?,
                      ?, ?, ?,
                      ?, ?, ?)`,
                [
                    event_id, parent_event_id, event_type, source,
                    target_cid, old_value, new_value, initiated_by,
                    session_id, ip_address,
                    metadata !== null ? JSON.stringify(metadata) : null,
                    timestamp,
                ]
            );
        } catch (error) {
            log(this.app, 'ERROR', 'EventLog.record', error.message);
        }
    }
}
