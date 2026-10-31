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
//
// It also answers "has this attribute ever actually reported?" — see REPORTED
// below. A device DECLARING an attribute is not evidence it reports one, and
// the telemetry store is the only place that knows the difference.
//
// And it samples every answering battery once a day (start()). A reading is
// recorded when it CHANGES, and a battery can hold one level for months — a
// chart window with no change in it would be empty although the level is
// known, and a battery that never changed would have no history at all.
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { Periodic } from '../Periodic.js';

export class TelemetryLog {
    static BATTERY_SAMPLE_SECONDS = 86_400;

    constructor(app) {
        this.app = app;

        this._BatterySample = new Periodic(app, {
            name:            'Battery sample',
            run:             () => this._sampleBatteries(),
            default_seconds: TelemetryLog.BATTERY_SAMPLE_SECONDS,
            min_seconds:     TelemetryLog.BATTERY_SAMPLE_SECONDS,
        });

        // target_cids that have ever recorded a reading.
        //
        // ★ Most devices over-declare. A smart plug advertises sixteen
        // electrical measurements and honours three; the other thirteen sit at
        // zero forever. Declared-but-silent is exactly what renders an empty
        // chart and a chip stuck at 0, and it reads to the user as a broken
        // app rather than a lying device. This set is the evidence that
        // separates the two, so the UI can show what a device DOES rather than
        // what it CLAIMS.
        this.REPORTED = new Set();
    }

    // ========================================================================
    // STARTUP
    // ========================================================================

    /**
     * Load the set of target_cids that have ever recorded a reading.
     *
     * Both tables, because they cover different windows: raw telemetry is
     * pruned at 14 days and the hourly rollup kept ~2 years by default
     * (config.retention_days),
     * so their union is the full evidence horizon. A sensor that reported once
     * and went quiet keeps its chart for as long as any trace of it survives —
     * silence is only ever inferred from a total absence of history.
     */
    async load() {
        const rows = await this.app.Database.all(
            `SELECT DISTINCT target_cid FROM telemetry
             UNION
             SELECT DISTINCT target_cid FROM telemetry_rollup`,
            []
        );
        this.REPORTED = new Set(rows.map(r => r.target_cid));
        log(this.app, 'INFO', 'TelemetryLog',
            `${this.REPORTED.size} attribute(s) have reported telemetry`);
    }

    /**
     * Has this attribute ever actually reported a reading?
     *
     * @param {string} target_cid  cluster_cid.attribute_id
     * @returns {boolean}
     */
    hasReported(target_cid) {
        return this.REPORTED.has(target_cid);
    }

    /**
     * Begin the daily battery sample, with one pass now: started once every
     * adapter has filled the device index, so a battery that has not moved
     * since boot still has today's point.
     */
    start() {
        this._BatterySample.start({ immediate: true });
    }

    stop() {
        this._BatterySample.stop();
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
        // Marked reported NOW, not in _write: the insert is deferred and may
        // fail, but the device has demonstrably spoken either way, and that is
        // what the flag means.
        this.REPORTED.add(entry.target_cid);
        setImmediate(() => this._write(entry, recorded_at));
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    _sampleBatteries() {
        const Readings_ = this.app.DeviceService?.batteryReadings() ?? [];
        for (const Reading_ of Readings_) {
            if (Number.isFinite(Number(Reading_.value))) {
                this.record({ target_cid: Reading_.target_cid, value: Number(Reading_.value) });
            }
        }
        log(this.app, 'INFO', 'TelemetryLog', `Battery sample: ${Readings_.length} device(s)`);
    }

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
