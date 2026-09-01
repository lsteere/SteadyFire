// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CURVE
// ============================================================================
// A Curve is a first-class, reusable LOOKUP OVER TIME: "what value does this
// curve hold at instant T?" It is the value-space twin of Schedule (the
// predicate over time) — every consumer just holds a curve_cid and asks:
//
//   evaluate(cid, at) -> number | null     the curve's value right now
//
// A curve = an ordered set of rows, each { from: <TimeSpec>, value: 0-100 }.
// Values are PERCENT (device-neutral) so one curve is reusable across any
// level-controllable service; the consumer scales percent to the device's own
// range at apply time. The "0 = off" rule is a CONSUMER policy (how a light
// chooses to read a 0), never baked into the curve itself.
//
// Curve composes App.Sun for time anchors (fixed / sunrise / sunset ± offset)
// via the shared pure resolver in domain/Curve.js. It owns no timers and emits
// no events — it is a pure value source, loaded into memory at startup and
// cached, with the cache refreshed on every edit (mirrors how Dictionaries and
// the other in-memory managers behave).
//
// Mounted on App.Curve. (The pure row math lives in domain/Curve.js, the same
// split as routine/Schedule.js engine vs managers/Schedule.js entity.)
// ============================================================================

import { log, buildCid }   from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { evaluateCurveRows } from '../domain/Curve.js';

export class Curve {
    constructor(App) {
        this.App = App;
        // curve_cid -> { name, value_type, rows: [{ from, value }] }
        this.CURVES = {};
    }

    // ========================================================================
    // LOAD
    // ========================================================================

    /** Load every curve definition into memory at startup. */
    async load() {
        this.CURVES = {};

        let rows;
        try {
            rows = await this.App.Database.all(
                `SELECT curve_cid, name, value_type, rows, description FROM curve`
            );
        } catch (e) {
            // The curve table is created by the baseline migration, so this should
            // not happen. Degrade gracefully (no curves) rather than crash startup.
            log(this.App, 'WARN', 'Curve',
                `curve table not available (${e.message}); loading 0 curves`);
            return;
        }

        let loaded = 0;
        for (const row of rows) {
            const parsed = this._parseRows(row.rows, row.curve_cid);
            if (!parsed) continue;   // malformed — already logged
            this.CURVES[row.curve_cid] = {
                name:        row.name,
                value_type:  row.value_type,
                rows:        parsed,
                description: row.description ?? null,
            };
            loaded++;
        }
        log(this.App, 'INFO', 'Curve', `${loaded} curve(s) loaded`);
    }

    // ========================================================================
    // LOOKUP API
    // ========================================================================

    /**
     * The curve's value at `at`, as percent 0-100, or null when the curve is
     * unknown or no row resolves (e.g. sun anchors with no home location).
     *
     * @param {string} curve_cid
     * @param {Date}   [at=now]
     * @returns {number|null}
     */
    evaluate(curve_cid, at = new Date()) {
        const curve = this.CURVES[curve_cid];
        if (!curve) return null;
        const value = evaluateCurveRows(curve.rows, this.App.Sun, at);
        return (typeof value === 'number') ? value : null;
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    getAll() {
        return Object.entries(this.CURVES)
            .map(([curve_cid, c]) => ({ curve_cid, ...this._pojo(c) }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    getById(curve_cid) {
        const c = this.CURVES[curve_cid];
        return c ? { curve_cid, ...this._pojo(c) } : null;
    }

    /** The shape a curve leaves this class in — one place, two readers. */
    _pojo(c) {
        return { name: c.name, value_type: c.value_type, rows: c.rows, description: c.description ?? null };
    }

    // ★ THE DESCRIPTION IS THE USER'S, and no deriver writes it — see the ALLOW
    // SCHEDULE section of AutoName.js. A curve is nothing but its points, and
    // every surface that shows a curve already draws them, so a derived sentence
    // is the same facts twice. This column holds only what the points cannot
    // say.
    async create(name, rows = [], value_type = 'level_percent', description = null) {
        if (!name?.trim()) throw new Error('Curve name cannot be empty');
        this._validateRows(rows);

        const curve_cid = buildCid(ENTITY.CURVE);
        const now       = new Date().toISOString();
        await this.App.Database.run(
            `INSERT INTO curve (curve_cid, name, value_type, rows, description, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [curve_cid, name.trim(), value_type, JSON.stringify(rows),
             _note(description), now, now]
        );

        this.CURVES[curve_cid] = { name: name.trim(), value_type, rows, description: _note(description) };
        log(this.App, 'INFO', 'Curve', `Curve created: ${name}`);
        return this.getById(curve_cid);
    }

    async update(curve_cid, name, rows, value_type = 'level_percent', description = null) {
        if (!this.CURVES[curve_cid]) throw new Error(`Curve not found: ${curve_cid}`);
        if (!name?.trim()) throw new Error('Curve name cannot be empty');
        this._validateRows(rows);

        await this.App.Database.run(
            `UPDATE curve SET name = ?, value_type = ?, rows = ?, description = ?, updated_at = ?
              WHERE curve_cid = ?`,
            [name.trim(), value_type, JSON.stringify(rows),
             _note(description), new Date().toISOString(), curve_cid]
        );

        this.CURVES[curve_cid] = { name: name.trim(), value_type, rows, description: _note(description) };
        // Row times may have changed — re-arm the follower's next edge for it.
        this.App.CurveFollower?.rearm(curve_cid);
        log(this.App, 'INFO', 'Curve', `Curve updated: ${name}`);
        return this.getById(curve_cid);
    }

    async delete(curve_cid) {
        // Drop every reference before the curve itself so nothing is left
        // pointing at a curve that no longer exists.
        await this.App.DeviceService.clearCurveReferences(curve_cid);
        this.App.CurveFollower?.cancel(curve_cid);   // references gone → nothing to follow
        await this.App.Database.run(`DELETE FROM curve WHERE curve_cid = ?`, [curve_cid]);
        delete this.CURVES[curve_cid];
        log(this.App, 'INFO', 'Curve', `Curve deleted: ${curve_cid}`);
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    _validateRows(rows) {
        if (!Array.isArray(rows) || rows.length === 0) {
            throw new Error('Curve needs at least one row');
        }
        for (const r of rows) {
            if (!r || typeof r !== 'object' || r.from == null) {
                throw new Error('Curve row needs a "from" time-spec');
            }
            if (typeof r.value !== 'number' || r.value < 0 || r.value > 100) {
                throw new Error('Curve row value must be a percent 0-100');
            }
        }
    }

    _parseRows(json, curve_cid) {
        try {
            const v = JSON.parse(json);
            return Array.isArray(v) ? v : null;
        } catch {
            log(this.App, 'ERROR', 'Curve', `Invalid JSON in curve.rows for ${curve_cid}: ${json}`);
            return null;
        }
    }
}

// The user's note, or nothing. NULL rather than '' so "never written" and
// "cleared" are the same absence — nothing here reads them apart, and a column
// holding both spellings of empty grows a reader that eventually does.
function _note(text) {
    const trimmed = String(text ?? '').trim();
    return trimmed === '' ? null : trimmed;
}
