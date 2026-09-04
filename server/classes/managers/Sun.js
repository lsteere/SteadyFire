// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SUN
// ============================================================================
// Local sunrise/sunset calculation — the NOAA "Almanac for Computers"
// algorithm, accurate to ±2 minutes — plus the shared time-spec resolver used
// by the Schedule predicate's segment windows (managers/Schedule.js). Pure
// math: no network calls, no third-party packages.
//
// Home coordinates come from config.location.{latitude,longitude}, set on the
// Server Config page. Until they are set, sun-relative specs resolve to null
// and callers skip them (fixed-time specs always work).
//
// Time spec — the shared vocabulary between client and server:
//   "HH:MM"                                    — fixed time (legacy string form)
//   { type: 'fixed',   time: 'HH:MM' }         — fixed wall-clock time
//   { type: 'sunrise', offset_minutes: -30 }   — 30 min before sunrise
//   { type: 'sunset',  offset_minutes: 15 }    — 15 min after sunset
//
// Mounted on App.Sun. No initialize() — methods are called on demand.
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { needsSun, parseSpec, curveNeedsSun } from '../../../shared/TimeSpec.js';

// Official sunrise/sunset zenith: sun center 50 arcmin below the horizon.
const _ZENITH = 90.833;
const _RAD    = Math.PI / 180;

export class Sun {
    constructor(App) {
        this.App = App;
        // True once the "not configured" warning has been logged, so a year-long
        // edge scan emits it once rather than once per day. Reset when a sun time
        // resolves successfully (i.e. the location was configured again).
        this._warnedUnconfigured = false;
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /** True when home coordinates are configured. */
    isConfigured() {
        const loc = this.App.config?.location;
        return Number.isFinite(loc?.latitude) && Number.isFinite(loc?.longitude);
    }

    /**
     * The watch_cids that name a sun event somewhere and therefore CANNOT fire
     * until the home location is set.
     *
     * ★ Why this lives here rather than in the inventory query: it is the sun's
     * own question. `isConfigured()` and the rows that depend on it are one
     * fact, and the moment they are answered in two places one of them starts
     * lying — which is exactly how a schedule came to sit on a screen looking
     * perfectly healthy while never firing once.
     *
     * ★ Returns an EMPTY set when the location IS configured. Nothing is broken
     * then, and a caller must never have to remember to check that itself.
     *
     * Covers both scheduler substrates, because both resolve through
     * resolveSpecToDate() and both go dead the same way:
     *   Do    — watch_source.time_spec on schedule_do rows
     *   Allow — schedule_allow_segment.start_spec / end_spec, reached through
     *           the watch_mod row that points a watch at the schedule
     *
     * Disabled rows are excluded: a switched-off source cannot fire whatever the
     * sun does, and reporting it here would file one user decision under two
     * headings (see Inventory's note on the same rule). That covers BOTH levels
     * of the Allow branch — a held attachment and a held segment are each a
     * decision already counted elsewhere, and neither can go dark on the sun.
     *
     * @returns {Promise<Set<string>>} watch_cids, empty when configured
     */
    async watchesNeedingLocation() {
        if (this.isConfigured()) return new Set();

        const out = new Set();

        const doRows = await this.App.Database.all(
            `SELECT watch_cid, time_spec FROM watch_source
              WHERE fire_mode = 'schedule_do' AND enabled = 1`
        );
        for (const row of doRows) {
            if (needsSun(parseSpec(row.time_spec))) out.add(row.watch_cid);
        }

        const allowRows = await this.App.Database.all(
            `SELECT m.watch_cid, s.start_spec, s.end_spec
               FROM watch_mod m
               JOIN schedule_allow_segment s
                 ON s.schedule_allow_cid = m.ref_cid
              WHERE m.modifier = 'schedule_allow' AND m.enabled = 1 AND s.enabled = 1`
        );
        for (const row of allowRows) {
            if (needsSun(parseSpec(row.start_spec)) || needsSun(parseSpec(row.end_spec)))
                out.add(row.watch_cid);
        }

        return out;
    }

    /**
     * The routine_cids gated on an Allow schedule that cannot be placed on the
     * clock until the home location is set.
     *
     * The twin of watchesNeedingLocation above and dead in exactly the same way,
     * one record type across: a routine gated on "after sunset" with no location
     * to resolve sunset against never runs, and every screen shows it as a
     * perfectly healthy routine with a schedule attached. The Allow is a
     * REQUIREMENT, so failing to resolve it does not widen the gate — it closes
     * it — which is the safe direction and the silent one.
     *
     * ★ Returns an EMPTY set when the location IS configured, same contract as
     * its twin: nothing is broken then, and no caller should have to remember to
     * check that itself.
     *
     * @returns {Promise<Set<string>>} routine_cids, empty when configured
     */
    async routinesNeedingLocation() {
        if (this.isConfigured()) return new Set();

        const out = new Set();

        const rows = await this.App.Database.all(
            `SELECT m.routine_cid, s.start_spec, s.end_spec
               FROM routine_mod m
               JOIN schedule_allow_segment s
                 ON s.schedule_allow_cid = m.ref_cid
              WHERE m.modifier = 'schedule_allow' AND m.enabled = 1 AND s.enabled = 1`
        );
        for (const row of rows) {
            if (needsSun(parseSpec(row.start_spec)) || needsSun(parseSpec(row.end_spec)))
                out.add(row.routine_cid);
        }

        return out;
    }

    /**
     * The curve_cids holding at least one sun-based point, which therefore
     * cannot be evaluated as authored until the home location is set.
     *
     * ★ ANY point is enough, not all of them. evaluateCurveRows() DROPS a row
     * it cannot resolve and carries on with the rest, so a four-point curve
     * with one sunset point quietly becomes a three-point curve and returns the
     * WRONG value rather than none. That is worse than a dead schedule, not
     * better: nothing looks broken and the light simply sits at the wrong
     * level.
     *
     * @returns {Promise<Set<string>>} curve_cids, empty when configured
     */
    async curvesNeedingLocation() {
        if (this.isConfigured()) return new Set();

        const rows = await this.App.Database.all(`SELECT curve_cid, rows FROM curve`);
        const out  = new Set();
        for (const row of rows) {
            // The stored shape is a JSON array of { from, value }. A curve whose
            // rows will not parse is malformed — its own defect, already logged
            // by Curve._parseRows — and must not be reported as a location
            // problem the user cannot fix from the Home Location card.
            let parsed;
            try { parsed = JSON.parse(row.rows); } catch { continue; }
            if (!Array.isArray(parsed)) continue;
            if (curveNeedsSun(parsed)) out.add(row.curve_cid);
        }
        return out;
    }

    /**
     * Sunrise and sunset for the given local calendar day.
     *
     * @param {Date} [date]  any time on the wanted local day
     * @returns {{sunrise: Date|null, sunset: Date|null}}  null when coordinates
     *          are not configured or the sun never rises/sets (polar edge case)
     */
    getSunTimes(date = new Date()) {
        return {
            sunrise: this._sunEvent(date, true),
            sunset:  this._sunEvent(date, false),
        };
    }

    /**
     * Resolve a time spec to an absolute Date on the given local calendar day.
     *
     * @param {string|object} spec   "HH:MM" or { type, time?, offset_minutes? }
     * @param {Date}          [date] any time on the wanted local day
     * @returns {Date|null}  null for malformed specs or unresolvable sun times
     */
    resolveSpecToDate(spec, date = new Date()) {
        if (!spec) return null;
        if (typeof spec === 'string') spec = { type: 'fixed', time: spec };

        if (spec.type === 'sunrise' || spec.type === 'sunset') {
            const base = this._sunEvent(date, spec.type === 'sunrise');
            if (!base) {
                if (!this.isConfigured() && !this._warnedUnconfigured) {
                    this._warnedUnconfigured = true;
                    log(this.App, 'WARN', 'Sun',
                        `Cannot resolve "${spec.type}" — home location not configured`);
                }
                return null;
            }
            this._warnedUnconfigured = false;
            return new Date(base.getTime() + (spec.offset_minutes ?? 0) * 60000);
        }

        // Fixed time ('fixed' or legacy bare { time })
        const match = /^(\d{1,2}):(\d{2})$/.exec(spec.time ?? '');
        if (!match) return null;
        return new Date(date.getFullYear(), date.getMonth(), date.getDate(),
            Number(match[1]), Number(match[2]), 0, 0);
    }

    // ========================================================================
    // PRIVATE: NOAA SUNRISE/SUNSET
    // ========================================================================

    /**
     * Compute the sunrise (rising=true) or sunset Date for the local calendar
     * day of `date`, or null when unconfigured / polar day / polar night.
     *
     * @param {Date}    date
     * @param {boolean} rising
     * @returns {Date|null}
     */
    _sunEvent(date, rising) {
        if (!this.isConfigured()) return null;
        const { latitude: lat, longitude: lng } = this.App.config.location;

        const year  = date.getFullYear();
        const month = date.getMonth();
        const day   = date.getDate();

        // Day of the year (local calendar)
        const N = Math.floor((Date.UTC(year, month, day) - Date.UTC(year, 0, 0)) / 86400000);

        // Approximate event time and the sun's mean anomaly
        const lngHour = lng / 15;
        const t = N + (((rising ? 6 : 18) - lngHour) / 24);
        const M = (0.9856 * t) - 3.289;

        // Sun's true longitude
        let L = M + (1.916 * Math.sin(M * _RAD)) + (0.020 * Math.sin(2 * M * _RAD)) + 282.634;
        L = ((L % 360) + 360) % 360;

        // Right ascension, adjusted into the same quadrant as L, in hours
        let RA = Math.atan(0.91764 * Math.tan(L * _RAD)) / _RAD;
        RA = ((RA % 360) + 360) % 360;
        RA = (RA + (Math.floor(L / 90) * 90) - (Math.floor(RA / 90) * 90)) / 15;

        // Declination and local hour angle
        const sinDec = 0.39782 * Math.sin(L * _RAD);
        const cosDec = Math.cos(Math.asin(sinDec));
        const cosH   = (Math.cos(_ZENITH * _RAD) - (sinDec * Math.sin(lat * _RAD)))
                     / (cosDec * Math.cos(lat * _RAD));

        // Sun never rises (polar night) or never sets (polar day) on this date
        if (cosH > 1 || cosH < -1) return null;

        let H = rising
            ? 360 - (Math.acos(cosH) / _RAD)
            : Math.acos(cosH) / _RAD;
        H = H / 15;

        // Local mean time → UTC hours
        const T = H + RA - (0.06571 * t) - 6.622;
        const UT = (((T - lngHour) % 24) + 24) % 24;

        // The mod-24 wrap can land the instant on the wrong local calendar day
        // (e.g. a US-east sunset is past midnight UTC). Snap to the requested
        // local day; a ±24h shift moves the true sun time by under 2 minutes,
        // within this algorithm's tolerance.
        const when = new Date(Date.UTC(year, month, day) + UT * 3600000);
        for (const shift of [-1, 0, 1]) {
            const candidate = new Date(when.getTime() + shift * 86400000);
            if (candidate.getFullYear() === year && candidate.getMonth() === month
                && candidate.getDate() === day) return candidate;
        }
        return when;
    }
}
