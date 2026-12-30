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
// via the shared pure resolver in CurveMath.js. It owns no timers — it is a
// value source, loaded into memory at startup and cached, with the cache
// refreshed on every edit (mirrors how Dictionaries and the other in-memory
// managers behave). It tells clients when a curve reads differently
// (announce); CurveFollower calls that as the clock reaches each point.
//
// Mounted on App.Curve. (The pure row math lives beside it, in CurveMath.js.)
// ============================================================================

import { log, buildCid }   from '../../../shared/Utils.js';
import { AutoName }        from './AutoName.js';
import { ENTITY } from '../../../shared/cid.js';
import { EVENTS } from '../../../shared/Shared.js';
import { evaluateCurveRows } from './CurveMath.js';
import { REMOVED_HOW } from './RemovedNames.js';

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

    /**
     * What a service that follows this curve says about it: which curve, its
     * name, and its value now as a percent (null when it cannot be worked out).
     * The service projection, an assignment and CURVE_CHANGED all send these.
     *
     * @param {string|null} curve_cid  null = follows no curve
     */
    serviceFields(curve_cid) {
        return {
            level_curve_cid:   curve_cid ?? null,
            level_curve_name:  this.CURVES[curve_cid]?.name ?? null,
            level_curve_value: this.evaluate(curve_cid),
        };
    }

    /** Tell clients what a curve reads now. A deleted one reads as no curve. */
    announce(curve_cid) {
        this.App.broadcastEvent?.(EVENTS.CURVE_CHANGED, {
            curve_cid,
            ...this.serviceFields(this.CURVES[curve_cid] ? curve_cid : null),
        });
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

    // ⚠ THE MEMORY MAP IS WRITTEN TWICE ON A SAVE, and it has to be. AutoName
    // reads the curve back through getById() to describe it, so the rows must
    // already be in the map before refresh() is called; refresh() then writes the
    // derived description to the DATABASE, and the map has to be told what it
    // now says. Describing from the row instead would mean parsing the rows a
    // second time, from the copy that is not the one the follower reads.
    //
    // ★ AutoName.pending() rather than a trim of our own: '' is a person saying
    // "this one has no description" and must survive as '', while NULL is "never
    // answered" and reads as auto (isAutoName / OPTIONAL_AUTO_FIELDS). A helper
    // here that folded both spellings of empty into NULL would make turning the
    // Auto toggle off impossible to keep.
    async create(name, rows = [], value_type = 'level_percent', description = null) {
        if (!name?.trim()) throw new Error('Curve name cannot be empty');
        this._validateRows(rows);

        const curve_cid = buildCid(ENTITY.CURVE);
        const now       = new Date().toISOString();
        await this.App.Database.run(
            `INSERT INTO curve (curve_cid, name, value_type, rows, description, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [curve_cid, name.trim(), value_type, JSON.stringify(rows),
             AutoName.pending(description, 'description'), now, now]
        );

        this.CURVES[curve_cid] = { name: name.trim(), value_type, rows };
        await this._describe(curve_cid);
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
             AutoName.pending(description, 'description'), new Date().toISOString(), curve_cid]
        );

        this.CURVES[curve_cid] = { name: name.trim(), value_type, rows };
        await this._describe(curve_cid);
        // Row times may have changed — re-arm the follower's next edge for it.
        this.App.CurveFollower?.rearm(curve_cid);
        this.announce(curve_cid);
        log(this.App, 'INFO', 'Curve', `Curve updated: ${name}`);
        return this.getById(curve_cid);
    }

    /**
     * Let AutoName rewrite the description if the user handed it over, and put
     * whatever the row now says back into the memory map — the map is what
     * getAll()/getById() answer from, so a derived description that only reached
     * the database would be invisible until the next restart.
     */
    async _describe(curve_cid) {
        const text = await this.App.AutoName?.refresh?.(ENTITY.CURVE, curve_cid);
        this.applyDescription(curve_cid, text?.description);
    }

    /**
     * What the description column now says, into the map that answers for it.
     *
     * Called from the save path above and from AutoName's SWEEP, which writes
     * the row directly — the map is what getAll()/getById() answer from, so a
     * write only one of the two hears about is a curve describing itself
     * differently depending on who asks.
     */
    applyDescription(curve_cid, description) {
        if (this.CURVES[curve_cid]) this.CURVES[curve_cid].description = description ?? null;
    }

    async delete(curve_cid) {
        // Drop every reference before the curve itself so nothing is left
        // pointing at a curve that no longer exists.
        await this.App.DeviceService.clearCurveReferences(curve_cid);
        this.App.CurveFollower?.cancel(curve_cid);   // references gone → nothing to follow
        await this.App.RemovedNames.record([curve_cid], REMOVED_HOW.DELETED);
        await this.App.Database.run(`DELETE FROM curve WHERE curve_cid = ?`, [curve_cid]);
        delete this.CURVES[curve_cid];
        this.announce(curve_cid);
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
