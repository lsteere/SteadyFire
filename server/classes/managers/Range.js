// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// RANGE — reusable bands over a reading, and which band each reading is in
// ============================================================================
// A Range says what a condition IS ("the crawl space is in Pipes sweating"); a
// watch says what to DO about it. A Range never tells anybody anything — a
// band change is an event, and the watch → routine → Tell Someone path does the
// telling (design/Ranges_Design.md §0).
//
// ★ THE SERVER DECIDES THE LIVE BAND, AND ONLY HERE. Settle and dwell depend on
// history — which band it was in, how long it has waited — so a client cannot
// work a band out from a value. shared/Ranges.js holds the rule; this class
// holds the state.
//
// Memory only, rebuilt at boot:
//   RANGES  range_cid → { range_cid, name, measures, unit, settle, description, bands }
//   ATTACH  value_cid → range_cid        (a reading wears at most one Range)
//   STATE   value_cid → { band_id, entered_at, pending: { band_id, since } | null }
//
// ★ A DWELL SURVIVES A RESTART. "Above 60% for 48 hours" would start again from
// zero at every restart if the wait lived only in memory, so at boot the wait
// is rebuilt from raw telemetry: how long has the value been continuously in
// that band? (Raw telemetry keeps about 14 days; a longer wait is timed from
// the oldest reading still on file.)
//
// ★ OFFLINE IS NO BAND, SILENTLY. A reading that cannot be read is in no band
// — never a stale "Good" — and leaving or regaining a band that way is not
// logged: the offline row already is.
//
// Mounted on App.Range.
// ============================================================================

import { log, buildCid } from '../../../shared/Utils.js';
import { ENTITY, parseId } from '../../../shared/cid.js';
import { EVENTS, LOG_EVENT, ORIGIN } from '../../../shared/Shared.js';
import { CALC_KINDS } from '../../../shared/Calc.js';
import {
    bandForValue, bandById, sortedBands, toRangeUnit, attachProblem, rangeProblem,
} from '../../../shared/Ranges.js';

const _countdownKey = value_cid => `range:${value_cid}`;

export class Range {
    constructor(App) {
        this.App    = App;
        this.RANGES = {};
        this.ATTACH = new Map();
        this.STATE  = new Map();
    }

    // ========================================================================
    // LOAD
    // ========================================================================

    async load() {
        this.RANGES = {};
        this.ATTACH = new Map();

        const ranges  = await this.App.Database.all(
            `SELECT range_cid, name, measures, unit, settle, description, created_at FROM range_`);
        const bands   = await this.App.Database.all(
            `SELECT range_cid, band_id, sort, name, level, lower_bound, dwell_seconds FROM range_band`);
        const attachs = await this.App.Database.all(
            `SELECT value_cid, range_cid FROM range_attach`);

        for (const r of ranges) this.RANGES[r.range_cid] = { ...r, bands: [] };
        for (const b of bands) this.RANGES[b.range_cid]?.bands.push(_band(b));
        for (const a of attachs) {
            if (this.RANGES[a.range_cid]) this.ATTACH.set(a.value_cid, a.range_cid);
        }
        log(this.App, 'INFO', 'Range',
            `${ranges.length} range(s) loaded, worn by ${this.ATTACH.size} reading(s)`);
    }

    /**
     * Put every attached reading in its band. Called once the adapters have
     * synced and the index holds current values — before that, every reading
     * would read as offline. Silent: nothing changed, the server just started.
     */
    async start() {
        for (const value_cid of this.ATTACH.keys()) {
            await this._establish(value_cid, { silent: true });
        }
    }

    /** Re-read everything — the cid sweep or a re-pair changed rows underneath. */
    async reload() {
        for (const value_cid of this.STATE.keys()) this.App.Timer?.cancelCountdown(_countdownKey(value_cid));
        this.STATE = new Map();
        await this.load();
        await this.start();
        this._announce();
    }

    // ========================================================================
    // READINGS
    // ========================================================================

    /**
     * What a reading measures, in what unit, of what type — the description a
     * Range is fitted against. Null when the cid names nothing we know.
     */
    readingOf(value_cid) {
        const { type_id } = parseId(value_cid);
        if (type_id === ENTITY.CALC) {
            const Calc_ = this.App.Calc?.CALCS?.[value_cid];
            if (!Calc_) return null;
            return { measures: `calc.${Calc_.kind}`, unit: '°C', type: CALC_KINDS[Calc_.kind]?.type ?? null };
        }
        const { protocol, cluster_id, attribute_id, cluster_cid } = parseId(value_cid);
        const Attr_ = this.App.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id];
        if (!Attr_) return null;
        return {
            measures: `${cluster_id}.${attribute_id}`,
            unit:     this.App.ValueResolver?.unitOf(Attr_, cluster_cid) ?? null,
            type:     Attr_.type ?? null,
        };
    }

    _valueNow(value_cid) {
        return parseId(value_cid).type_id === ENTITY.CALC
            ? this.App.Calc?.valueOf(value_cid) ?? null
            : this.App.DeviceService?.readNumber(value_cid) ?? null;
    }

    // ========================================================================
    // LIVE
    // ========================================================================

    /**
     * A reading reported. Called from Event for every attribute change and from
     * Calc for every calculated value; a reading with no Range costs one lookup.
     */
    onValue(value_cid) {
        const range_cid = this.ATTACH.get(value_cid);
        if (!range_cid) return;
        const Range_ = this.RANGES[range_cid];
        const State_ = this.STATE.get(value_cid) ?? { band_id: null, entered_at: null, pending: null };
        const value  = toRangeUnit(this._valueNow(value_cid), this.readingOf(value_cid), Range_.unit);

        if (value == null) {
            this._cancelPending(value_cid, State_);
            if (State_.band_id != null) this._commit(value_cid, null, { silent: true });
            return;
        }

        // Back from no band (offline, just attached): re-established silently,
        // dwell rebuilt from history like at boot.
        if (State_.band_id == null) {
            this._establish(value_cid, { silent: true });
            return;
        }

        const candidate = bandForValue(Range_, value, State_.band_id);
        if (candidate === State_.band_id) {
            this._cancelPending(value_cid, State_);
            return;
        }
        const Band_ = bandById(Range_, candidate);
        if (!Band_?.dwell_seconds) {
            this._cancelPending(value_cid, State_);
            this._commit(value_cid, candidate);
            return;
        }
        if (State_.pending?.band_id === candidate) return;   // already waiting for it
        this._wait(value_cid, State_, candidate, new Date(), Band_.dwell_seconds);
    }

    /**
     * Put one reading in its band from scratch: the value now, and — for a band
     * that must be waited in — how long the history says it has already waited.
     *
     * @param {object}  opts
     * @param {boolean} opts.silent   no event row (boot, attach, back online)
     * @param {boolean} opts.by_edit  the Range was edited (logged, marked so)
     */
    async _establish(value_cid, { silent = false, by_edit = false } = {}) {
        const Range_ = this.RANGES[this.ATTACH.get(value_cid)];
        if (!Range_) return;
        const reading = this.readingOf(value_cid);
        const State_  = this.STATE.get(value_cid) ?? { band_id: null, entered_at: null, pending: null };
        this._cancelPending(value_cid, State_);

        const value = toRangeUnit(this._valueNow(value_cid), reading, Range_.unit);
        if (value == null) {
            if (State_.band_id != null) this._commit(value_cid, null, { silent: true });
            return;
        }

        const candidate = bandForValue(Range_, value, State_.band_id);
        if (candidate === State_.band_id) return;
        const Band_     = bandById(Range_, candidate);
        if (!Band_?.dwell_seconds) {
            this._commit(value_cid, candidate, { silent, by_edit });
            return;
        }

        const since   = await this._inBandSince(value_cid, Range_, reading, candidate);
        const elapsed = (Date.now() - since.getTime()) / 1000;
        if (elapsed >= Band_.dwell_seconds) {
            this._commit(value_cid, candidate, { silent, by_edit });
            return;
        }
        // Still waiting. Until it has waited long enough it is in the band it
        // would be in without the waiting bands — or the one it was in.
        const holding = State_.band_id ?? _bandIgnoringDwell(Range_, value);
        if (holding !== State_.band_id) this._commit(value_cid, holding, { silent, by_edit });
        this._wait(value_cid, this.STATE.get(value_cid), candidate, since, Band_.dwell_seconds);
    }

    /**
     * When the value last came into `band_id` and stayed — read backwards from
     * raw telemetry, the newest row first, stopping at the first that is out.
     */
    async _inBandSince(value_cid, Range_, reading, band_id) {
        const rows = await this.App.Database.all(
            `SELECT value, recorded_at FROM telemetry WHERE target_cid = ? ORDER BY recorded_at DESC`,
            [value_cid]);
        let since = new Date();
        for (const row of rows) {
            const v = toRangeUnit(Number(row.value), reading, Range_.unit);
            if (bandForValue(Range_, v, band_id) !== band_id) break;
            since = new Date(row.recorded_at);
        }
        return since;
    }

    _wait(value_cid, State_, band_id, since, dwell_seconds) {
        const Next_ = { ...(State_ ?? { band_id: null, entered_at: null }), pending: { band_id, since: since.toISOString() } };
        this.STATE.set(value_cid, Next_);
        const fire_at = new Date(since.getTime() + dwell_seconds * 1000);
        this.App.Timer?.startCountdown(_countdownKey(value_cid), fire_at, async () => {
            // Still the band it is waiting for? The value may have moved on
            // inside the band set without ever leaving this candidate.
            const Now_ = this.STATE.get(value_cid);
            if (Now_?.pending?.band_id !== band_id) return;
            const Range_ = this.RANGES[this.ATTACH.get(value_cid)];
            const value  = toRangeUnit(this._valueNow(value_cid), this.readingOf(value_cid), Range_?.unit);
            if (!Range_ || bandForValue(Range_, value, Now_.band_id) !== band_id) return;
            this._commit(value_cid, band_id);
        });
    }

    _cancelPending(value_cid, State_) {
        if (!State_?.pending) return;
        this.App.Timer?.cancelCountdown(_countdownKey(value_cid));
        this.STATE.set(value_cid, { ...State_, pending: null });
    }

    /**
     * The one way a reading changes band. Logged only when it moves between two
     * real bands — entering or leaving "no band" is offline, attach or boot, and
     * says nothing about the reading.
     */
    _commit(value_cid, band_id, { silent = false, by_edit = false } = {}) {
        const old    = this.STATE.get(value_cid);
        const Range_ = this.RANGES[this.ATTACH.get(value_cid)] ?? null;
        this.STATE.set(value_cid, { band_id, entered_at: new Date().toISOString(), pending: null });
        this.App.Timer?.cancelCountdown(_countdownKey(value_cid));

        this.App.broadcastEvent?.(EVENTS.BAND_CHANGED, { value_cid, ...(this.bandOf(value_cid) ?? _noBand()) });

        const Old_ = old?.band_id != null ? bandById(Range_, old.band_id) : null;
        const New_ = band_id != null ? bandById(Range_, band_id) : null;
        if (silent || !Old_ || !New_ || Old_.band_id === New_.band_id) return;
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.BAND,
            source:       'system',
            target_cid:   value_cid,
            old_value:    Old_.name,
            new_value:    New_.name,
            initiated_by: ORIGIN.DEVICE,
            // The value in the SYSTEM's unit, like every other logged reading,
            // so the timeline formats it the way it formats the reading itself.
            metadata:     { range_cid: Range_.range_cid, band_id, level: New_.level,
                            value: this._valueNow(value_cid),
                            ...(by_edit ? { by_edit: true } : {}) },
        });
    }

    // ========================================================================
    // PROJECTION
    // ========================================================================

    /**
     * The band a reading is in, as the client draws it, or null when it wears no
     * Range or is in no band right now.
     */
    bandOf(value_cid) {
        const range_cid = this.ATTACH.get(value_cid);
        if (!range_cid) return null;
        const band_id = this.STATE.get(value_cid)?.band_id ?? null;
        const Band_   = band_id != null ? bandById(this.RANGES[range_cid], band_id) : null;
        return {
            range_cid,
            range_name: this.RANGES[range_cid].name,
            band_id:    Band_?.band_id ?? null,
            name:       Band_?.name ?? null,
            level:      Band_?.level ?? null,
        };
    }

    getAll() {
        const used = new Map();
        for (const range_cid of this.ATTACH.values()) used.set(range_cid, (used.get(range_cid) ?? 0) + 1);
        return Object.values(this.RANGES)
            .map(R_ => ({ ...this._pojo(R_), used_by: used.get(R_.range_cid) ?? 0 }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    getById(range_cid) {
        const R_ = this.RANGES[range_cid];
        if (!R_) return null;
        const value_cids = [...this.ATTACH].filter(([, r]) => r === range_cid).map(([v]) => v);
        return { ...this._pojo(R_), value_cids, used_by: value_cids.length };
    }

    _pojo(R_) {
        return {
            range_cid:   R_.range_cid,
            name:        R_.name,
            measures:    R_.measures,
            unit:        R_.unit,
            settle:      R_.settle,
            description: R_.description,
            bands:       sortedBands(R_),
        };
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    async create(Fields_) {
        const range_cid = buildCid(ENTITY.RANGE);
        const R_ = _normalize({ ...Fields_, range_cid });
        const problem = rangeProblem(R_);
        if (problem) throw new RangeProblem(problem);

        await this.App.Database.transaction(async (tx) => {
            await tx.run(
                `INSERT INTO range_ (range_cid, name, measures, unit, settle, description, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [range_cid, R_.name, R_.measures, R_.unit, R_.settle, R_.description, new Date().toISOString()]);
            await _writeBands(tx, range_cid, R_.bands);
        });
        this.RANGES[range_cid] = R_;
        log(this.App, 'INFO', 'Range', `Range created: ${R_.name}`);
        this._announce();
        return this.getById(range_cid);
    }

    /**
     * Rewrite a Range whole. Everything wearing it is put in its band again at
     * once — logged, marked as caused by the edit, and (once watches read bands)
     * firing nothing: moving a boundary is not the crawl space getting wetter.
     */
    async update(range_cid, Fields_) {
        const Old_ = this.RANGES[range_cid];
        if (!Old_) throw new RangeProblem('range.problem_unknown');
        // What it measures is fixed: the readings wearing it were fitted to it.
        const R_ = _normalize({ ...Fields_, range_cid, measures: Old_.measures });
        const problem = rangeProblem(R_);
        if (problem) throw new RangeProblem(problem);
        // A unit change must still fit every reading wearing it.
        for (const [value_cid, r] of this.ATTACH) {
            if (r !== range_cid) continue;
            if (attachProblem(R_, this.readingOf(value_cid))) throw new RangeProblem('range.problem_unit_in_use');
        }

        await this.App.Database.transaction(async (tx) => {
            await tx.run(
                `UPDATE range_ SET name = ?, unit = ?, settle = ?, description = ? WHERE range_cid = ?`,
                [R_.name, R_.unit, R_.settle, R_.description, range_cid]);
            await tx.run(`DELETE FROM range_band WHERE range_cid = ?`, [range_cid]);
            await _writeBands(tx, range_cid, R_.bands);
        });
        this.RANGES[range_cid] = { ...R_, created_at: Old_.created_at };

        for (const [value_cid, r] of this.ATTACH) {
            if (r !== range_cid) continue;
            // A band that no longer exists is no band to settle from.
            const State_ = this.STATE.get(value_cid);
            if (State_ && !bandById(R_, State_.band_id)) this.STATE.set(value_cid, { ...State_, band_id: null });
            await this._establish(value_cid, { by_edit: true });
        }
        log(this.App, 'INFO', 'Range', `Range updated: ${R_.name}`);
        this._announce();
        return this.getById(range_cid);
    }

    /** What deleting it would take off: the readings wearing it. */
    wornBy(range_cid) {
        return [...this.ATTACH].filter(([, r]) => r === range_cid).map(([v]) => v);
    }

    async delete(range_cid) {
        const R_ = this.RANGES[range_cid];
        if (!R_) return;
        const worn = this.wornBy(range_cid);
        await this.App.Database.transaction(async (tx) => {
            await tx.run(`DELETE FROM range_attach WHERE range_cid = ?`, [range_cid]);
            await tx.run(`DELETE FROM range_band WHERE range_cid = ?`, [range_cid]);
            await tx.run(`DELETE FROM range_ WHERE range_cid = ?`, [range_cid]);
        });
        for (const value_cid of worn) this._forgetState(value_cid);
        delete this.RANGES[range_cid];
        log(this.App, 'INFO', 'Range', `Range deleted: ${R_.name}`);
        this._announce();
    }

    async duplicate(range_cid, name) {
        const R_ = this.RANGES[range_cid];
        if (!R_) throw new RangeProblem('range.problem_unknown');
        return this.create({ ...this._pojo(R_), name });
    }

    /**
     * Put one Range — or none — on a list of readings. Every reading is fitted
     * first, and one that does not fit refuses the whole call by name: half an
     * attach is a list the user cannot see the edge of.
     */
    async attach(value_cids, range_cid) {
        const R_ = range_cid ? this.RANGES[range_cid] : null;
        if (range_cid && !R_) throw new RangeProblem('range.problem_unknown');
        if (R_) {
            for (const value_cid of value_cids) {
                const problem = attachProblem(R_, this.readingOf(value_cid));
                if (problem) throw new RangeProblem(problem);
            }
        }
        const now = new Date().toISOString();
        await this.App.Database.transaction(async (tx) => {
            for (const value_cid of value_cids) {
                await tx.run(`DELETE FROM range_attach WHERE value_cid = ?`, [value_cid]);
                if (R_) {
                    await tx.run(`INSERT INTO range_attach (value_cid, range_cid, created_at) VALUES (?, ?, ?)`,
                        [value_cid, range_cid, now]);
                }
            }
        });
        for (const value_cid of value_cids) {
            this._forgetState(value_cid);
            if (R_) {
                this.ATTACH.set(value_cid, range_cid);
                await this._establish(value_cid, { silent: true });
            }
        }
        this._announce();
    }

    /** A reading is gone (a calculated reading deleted): its Range comes off. */
    async forget(value_cid) {
        if (!this.ATTACH.has(value_cid)) return;
        await this.App.Database.run(`DELETE FROM range_attach WHERE value_cid = ?`, [value_cid]);
        this._forgetState(value_cid);
    }

    _forgetState(value_cid) {
        this.App.Timer?.cancelCountdown(_countdownKey(value_cid));
        const had = this.ATTACH.has(value_cid);
        this.ATTACH.delete(value_cid);
        this.STATE.delete(value_cid);
        if (had) this.App.broadcastEvent?.(EVENTS.BAND_CHANGED, { value_cid, ..._noBand() });
    }

    // The library and every reading's Range picker read the list.
    _announce() {
        this.App.broadcastEvent?.(EVENTS.RANGES_CHANGED, {});
    }
}

/** An error whose message is an i18n key — the client says it in its own words. */
export class RangeProblem extends Error {
    constructor(key) { super(key); this.i18n_key = key; }
}

function _noBand() {
    return { range_cid: null, range_name: null, band_id: null, name: null, level: null };
}

function _band(b) {
    return {
        band_id:       Number(b.band_id),
        sort:          Number(b.sort),
        name:          b.name,
        level:         Number(b.level),
        lower_bound:   b.lower_bound == null ? null : Number(b.lower_bound),
        dwell_seconds: b.dwell_seconds == null ? null : Number(b.dwell_seconds),
    };
}

/**
 * A Range as the client sent it, made exact: bands in value order with their
 * sort rewritten, the first band's lower edge removed, ids kept where given and
 * minted where not.
 */
function _normalize(F_) {
    const given = (F_.bands || []).map(_band);
    let next_id = Math.max(0, ...given.filter(b => Number.isInteger(b.band_id)).map(b => b.band_id)) + 1;
    const bands = given
        .map(b => ({ ...b, band_id: Number.isInteger(b.band_id) && b.band_id > 0 ? b.band_id : next_id++ }))
        .sort((a, b) => (a.lower_bound ?? -Infinity) - (b.lower_bound ?? -Infinity))
        .map((b, i) => ({ ...b, sort: i + 1, lower_bound: i === 0 ? null : b.lower_bound,
                          name: (b.name ?? '').trim() }));
    return {
        range_cid:   F_.range_cid,
        name:        (F_.name ?? '').trim(),
        measures:    F_.measures,
        unit:        F_.unit ?? null,
        settle:      Number(F_.settle) || 0,
        description: F_.description?.trim() || null,
        bands,
    };
}

async function _writeBands(tx, range_cid, bands) {
    for (const b of bands) {
        await tx.run(
            `INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [range_cid, b.band_id, b.sort, b.name, b.level, b.lower_bound, b.dwell_seconds]);
    }
}

/**
 * The band a value is in counting only bands that need no waiting: the highest
 * such band it has reached, or — when every band below it waits (a bottom band
 * like "Condensing, for an hour") — the lowest band that does not.
 */
function _bandIgnoringDwell(Range_, value) {
    const open = sortedBands(Range_).filter(b => !b.dwell_seconds);
    let found = open[0]?.band_id ?? null;
    for (const B_ of open) {
        if (B_.lower_bound == null || value >= B_.lower_bound) found = B_.band_id;
    }
    return found;
}
