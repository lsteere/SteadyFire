// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, ERRORS, retentionDays } from '../../../../shared/Shared.js';
import { parseId } from '../../../../shared/cid.js';
import { shownValue } from '../../../../shared/ShownValue.js';
import { log } from '../../../../shared/Utils.js';

// ============================================================================
// TIMER HANDLERS — standalone timer management
// ============================================================================

// A page of changes: enough to fill a screen a few times over, never the
// ~19,000 a busy sensor writes in a week.
const _READINGS_PAGE_DEFAULT = 200;
const _READINGS_PAGE_MAX     = 500;
// Raw rows read per query while looking for changes.
const _READINGS_SCAN_BATCH   = 2000;

export function timerHandlers(app) {
    // The unit a reading is drawn in — from the in-memory dict, through
    // ValueResolver so the history names the one the card does. Null for a
    // reading no attribute defines (a calculated one names its own).
    const unitOf = (target_cid) => {
        const { protocol, cluster_id, attribute_id, cluster_cid } = parseId(target_cid);
        const attrDef = app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id];
        return { attrDef, unit: attrDef ? app.ValueResolver.unitOf(attrDef, cluster_cid) : null };
    };

    return {

        // Create a new ad-hoc one-shot timer.
        //
        // Requires target_cid, action ('on'|'off'), and either duration_seconds
        // (converted to fire_at = now + duration) or an explicit fire_at ISO
        // timestamp. Hold watches are watches now — created via WATCH_CREATE.
        [COMMANDS.TIMER_SET]: async (params, user) => {
            requireParams(params, ['target_cid', 'action']);

            const { target_cid, action } = params;
            const target_type = params.target_type ?? 'cluster';

            if (!['on', 'off'].includes(action)) {
                throw new CommandError(ERRORS.INVALID_REQUEST,
                    `Invalid action "${action}" — must be 'on' or 'off'`);
            }

            if (!params.duration_seconds && !params.fire_at) {
                throw new CommandError(ERRORS.MISSING_PARAMS,
                    'Ad-hoc timers require duration_seconds or fire_at');
            }

            const fire_at = params.fire_at
                ? params.fire_at
                : new Date(Date.now() + parseInt(params.duration_seconds, 10) * 1000).toISOString();

            const result = await app.Timer.add({ timer_type: 'adhoc', target_cid, target_type, action, fire_at });

            if (!result.success) {
                if (result.error === 'CONFLICT') {
                    throw new CommandError(ERRORS.CONFLICT, result.message);
                }
                throw new CommandError(ERRORS.INVALID_REQUEST, result.error ?? 'Failed to create timer');
            }

            log(app, 'INFO', 'Commands', `Timer created: ${result.timer.timer_cid} (adhoc) → ${target_cid}`);

            return { timer: app.Timer.projectForClient(result.timer) };
        },

        // Cancel an active ad-hoc timer by timer_cid (fully removes it).
        [COMMANDS.TIMER_CANCEL]: async (params, user) => {
            requireParams(params, ['timer_cid']);

            const cancelled = await app.Timer.cancel(params.timer_cid, 'user');

            if (!cancelled) {
                throw new CommandError(ERRORS.NOT_FOUND,
                    `Timer not found or already inactive: ${params.timer_cid}`);
            }

            return { timer_cid: params.timer_cid };
        },

        // Return active timers. If target_cid is provided, scopes to that target only.
        // Strips the internal _timeout_handle; includes all fields relevant to the client.
        [COMMANDS.TIMER_LIST]: async (params, user) => {
            let raw_timers;

            if (params.target_cid) {
                raw_timers = app.Timer.getActive(params.target_cid);
            } else {
                raw_timers = Object.values(app.Timer.TIMER_MAP);
            }

            const timers = raw_timers.map(t => app.Timer.projectForClient(t));

            // Manual (toggle) holds ride the same home-screen card but aren't timer
            // rows — fold them into the same response so the home screen reads both
            // from one fetch. Scoped to target_cid when given.
            let manual_holds = app.UserOverride.listManualHolds();
            if (params.target_cid) {
                manual_holds = manual_holds.filter(h => h.cluster_cid === params.target_cid);
            }

            return { timers, count: timers.length, manual_holds };
        },

        // Manually release an active toggle hold from the home screen.
        [COMMANDS.OVERRIDE_HOLD_RELEASE]: async (params, _user) => {
            requireParams(params, ['cluster_cid']);
            const released = await app.UserOverride.releaseHold(params.cluster_cid, 'user');
            return { success: released };
        },

        // ----------------------------------------------------------------
        // Telemetry — time-series sensor history for charts. Completed hours
        // come from telemetry_rollup; the in-progress hour is aggregated live
        // from raw so "now" appears on the chart.
        // ----------------------------------------------------------------
        [COMMANDS.TELEMETRY_GET_SERIES]: async (params, _user) => {
            requireParams(params, ['target_cid']);
            const { target_cid } = params;

            const to   = params.to   || new Date().toISOString();
            const from = params.from || new Date(Date.now() - 7 * 86_400_000).toISOString();

            // Resolution scales with the range so any timeframe stays chartable.
            // Stored rollup is hourly; coarser units (day/week/month/year) are
            // re-aggregated on the fly — min/max/avg/count are composable, so the
            // cascade is exact (count-weighted mean). granularity may be requested
            // explicitly, or is derived from the span to cap the point count.
            const VALID = new Set(['hour', 'day', 'week', 'month', 'year']);

            let granularity = params.granularity;
            if (!VALID.has(granularity)) {
                const hours = (Date.parse(to) - Date.parse(from)) / 3_600_000;
                granularity = hours <= 14  * 24 ? 'hour'
                            : hours <= 120 * 24 ? 'day'
                            : hours <= 730 * 24 ? 'week'
                            : 'month';
            }

            // Bucket label is resolved per-dialect by the adapter. granularity is
            // whitelisted above (and re-checked in bucketExpr), so there is no
            // identifier injection despite the dynamic resolution.
            //
            // Source selection:
            //   hour → raw `telemetry`, aggregated on the fly, for every hour raw
            //         still holds in full. Reading it directly means every point —
            //         including the in-progress hour — is visible immediately,
            //         with NO dependency on the hourly rollup (which only lands
            //         every few hours via the maintenance sweep, and is empty on a
            //         freshly-started server). This is what makes recent charts
            //         populate at all.
            //         ★ Raw keeps only config.retention_days.telemetry days, which
            //         the server can set below the 14-day span that picks 'hour'.
            //         Hours older than that come from the rollup instead — every
            //         one was rolled before it was pruned, so the chart has no
            //         hole. The split is the first WHOLE hour raw still holds.
            //   coarser (> 14 days) → the hourly `telemetry_rollup`, re-aggregated
            //         up (min/max/avg/count are composable, so the cascade is
            //         exact). The rollup is the only long-term source here.
            let series;
            if (granularity === 'hour') {
                const rawDays  = retentionDays(app.config?.retention_days).telemetry;
                const rawSince = new Date(Date.now() - rawDays * 86_400_000);
                rawSince.setUTCMinutes(60, 0, 0);   // up to the next whole hour
                const split = rawSince.toISOString();

                const older = from >= split ? [] : await app.Database.all(
                    `SELECT bucket, min_value, max_value, avg_value, sample_count
                     FROM telemetry_rollup
                     WHERE target_cid = ? AND granularity = 'hour'
                       AND bucket >= ? AND bucket < ? AND bucket <= ?
                     ORDER BY 1`,
                    [target_cid, from, split, to]
                );
                const hourBucket = app.Database.bucketExpr('hour', 'recorded_at');
                const recent = await app.Database.all(
                    `SELECT ${hourBucket} AS bucket,
                            min(value) AS min_value,
                            max(value) AS max_value,
                            avg(value) AS avg_value,
                            count(*)   AS sample_count
                     FROM telemetry
                     WHERE target_cid = ? AND recorded_at >= ? AND recorded_at <= ?
                     GROUP BY 1
                     ORDER BY 1`,
                    [target_cid, from > split ? from : split, to]
                );
                series = [...older, ...recent];
            } else {
                const bucketExpr = app.Database.bucketExpr(granularity, 'bucket');
                series = await app.Database.all(
                    `SELECT ${bucketExpr} AS bucket,
                            min(min_value) AS min_value,
                            max(max_value) AS max_value,
                            sum(avg_value * sample_count) / NULLIF(sum(sample_count), 0) AS avg_value,
                            sum(sample_count) AS sample_count
                     FROM telemetry_rollup
                     WHERE target_cid = ? AND granularity = 'hour'
                       AND bucket >= ? AND bucket <= ?
                     GROUP BY 1
                     ORDER BY 1`,
                    [target_cid, from, to]
                );
            }

            // pg returns numeric/bigint aggregates as strings — coerce to numbers.
            for (const row of series) {
                row.min_value    = Number(row.min_value);
                row.max_value    = Number(row.max_value);
                row.avg_value    = Number(row.avg_value);
                row.sample_count = Number(row.sample_count);
            }

            const { attrDef, unit } = unitOf(target_cid);
            return {
                target_cid,
                from,
                to,
                granularity,
                unit,
                name: attrDef?.name ?? null,
                series,
            };
        },

        // ----------------------------------------------------------------
        // Telemetry readings — Sensor History's table: each time the value
        // CHANGED in the range, NEWEST FIRST, one page at a time. The next
        // page passes the oldest `recorded_at` it holds as `before`.
        //
        // ★ A change is judged on the value AS SHOWN (shared/ShownValue.js),
        // in the asking user's °F/°C — a sensor repeating 20.7 every 30 s, or
        // a calculated attribute moving in its fifth decimal, lists once.
        // `type` comes from the client because it decides only how the value
        // is rounded, and the client prints it with that same type.
        // The oldest change in the range is always listed: it is the value at
        // the start, and a steady sensor would otherwise list nothing.
        //
        // ★ Filtered here, not in the client, so a page holds `limit` CHANGES
        // rather than `limit` reports that might collapse to none. Raw rows
        // are read newest-first in batches until the page is full; a steady
        // sensor reads its whole retention, a seek on (target_cid, recorded_at).
        //
        // ★ Raw readings are kept only config.retention_days.telemetry days;
        // older hours survive only as the rollup's low/average/high. So a
        // range longer than that lists what raw still holds and stops —
        // `kept_days` lets the table say why it ends there.
        // ----------------------------------------------------------------
        [COMMANDS.TELEMETRY_GET_READINGS]: async (params, _user) => {
            requireParams(params, ['target_cid', 'from']);
            const { target_cid, from } = params;
            const asked  = parseInt(params.limit, 10);
            const limit  = Math.min(Number.isInteger(asked) && asked > 0 ? asked : _READINGS_PAGE_DEFAULT,
                                    _READINGS_PAGE_MAX);
            const shown  = v => shownValue(v, params.type ?? null, params.temperature);

            // `pending` is the newest row not yet decided: it is a change only
            // if the row older than it shows differently.
            const readings = [];
            let cursor  = params.before || params.to || new Date().toISOString();
            let pending = null;
            let more    = false;
            scan: for (;;) {
                const batch = await app.Database.all(
                    `SELECT recorded_at, value
                     FROM telemetry
                     WHERE target_cid = ? AND recorded_at >= ? AND recorded_at < ?
                     ORDER BY recorded_at DESC
                     LIMIT ?`,
                    [target_cid, from, cursor, _READINGS_SCAN_BATCH]
                );
                for (const row of batch) {
                    const value = Number(row.value);
                    if (pending && shown(pending.value) !== shown(value)) {
                        readings.push(pending);
                        if (readings.length === limit) { more = true; pending = null; break scan; }
                    }
                    pending = { recorded_at: row.recorded_at, value };
                }
                if (batch.length < _READINGS_SCAN_BATCH) break;
                cursor = batch[batch.length - 1].recorded_at;
            }
            if (pending) readings.push(pending);   // the value at the start of the range

            return {
                target_cid,
                unit:      unitOf(target_cid).unit,
                kept_days: retentionDays(app.config?.retention_days).telemetry,
                readings,
                more,
            };
        },

        // ----------------------------------------------------------------
        // Telemetry range — the recorded low/high for a single reading over a
        // trailing window (default 30 days). Used to scale a relative gauge
        // (e.g. the thermometer mercury) to each service's own history rather
        // than a fixed band. Reads the hourly rollup (indexed by PK); the live,
        // not-yet-rolled-up hour is folded in by the client against its current
        // value, so a fresh extreme never overflows the gauge.
        // ----------------------------------------------------------------
        [COMMANDS.TELEMETRY_GET_RANGE]: async (params, _user) => {
            requireParams(params, ['target_cid']);
            const { target_cid } = params;

            const days = Number.isFinite(params.days) ? params.days : 30;
            const from = new Date(Date.now() - days * 86_400_000).toISOString();

            const row = await app.Database.get(
                `SELECT min(min_value) AS lo, max(max_value) AS hi,
                        sum(sample_count) AS sample_count
                 FROM telemetry_rollup
                 WHERE target_cid = ? AND granularity = 'hour' AND bucket >= ?`,
                [target_cid, from]
            );

            const sample_count = row ? Number(row.sample_count) : 0;
            return {
                target_cid,
                from,
                lo: sample_count > 0 ? Number(row.lo) : null,
                hi: sample_count > 0 ? Number(row.hi) : null,
                sample_count,
            };
        },

    };
}
