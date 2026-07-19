// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// TELEMETRY LOG
// ============================================================================
// Owns all writes to the telemetry table — the time-series store for continuous
// numeric sensor readings (illuminance, temperature, current level, …). Nothing
// writes to telemetry directly; all inserts go through this service.
//
// Continuous readings are split out of event_log (where one illuminance sensor
// was ~66% of all rows) so the audit log stays sparse and meaningful while the
// high-volume numeric stream lands in a dense table built for rollup + charts.
//
// record() is fire-and-forget, mirroring EventLog: deferred via setImmediate so
// it never blocks the hot path; errors are logged and swallowed — never throws.
// ============================================================================

import { log } from '../../../shared/Utils.js';

export class TelemetryLog {
    constructor(app) {
        this.app = app;
    }

    // ========================================================================
    // CLASSIFICATION
    // ========================================================================

    /**
     * Is this attribute continuous telemetry (a sensed measurement worth
     * charting) rather than a discrete state, a setpoint, or static metadata?
     *
     * Driven by the explicit attribute_dict.is_telemetry flag (see
     * add_attribute_is_telemetry.sql). The earlier heuristic
     * (value_category='numeric' AND is_writable=0) was too broad — it also
     * matched infrastructure/diagnostic clusters and capability constants, since
     * no dict flag cleanly separates measurements from node infrastructure.
     *
     * @param {object} attrDef  In-memory attribute_dict entry (ATTRIBUTE_DICT)
     * @returns {boolean}
     */
    isTelemetry(attrDef) {
        return attrDef?.is_telemetry === 1;
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /**
     * Record a numeric reading. Fire-and-forget — never awaited.
     *
     * @param {object} entry
     * @param {string} entry.target_cid  cluster_cid.attribute_id
     * @param {number} entry.value       resolved numeric value
     */
    record(entry) {
        const recorded_at = new Date().toISOString();
        setImmediate(() => this._write(entry, recorded_at));
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    async _write(entry, recorded_at) {
        try {
            const { target_cid, value } = entry;
            await this.app.Database.run(
                `INSERT INTO telemetry (target_cid, value, recorded_at)
                 VALUES (?, ?, ?)`,
                [target_cid, value, recorded_at]
            );
        } catch (error) {
            log(this.app, 'ERROR', 'TelemetryLog.record', error.message);
        }
    }
}
