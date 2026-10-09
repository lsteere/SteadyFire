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
//   STATE   value_cid → { band_id, entered_at, machine }   (machine: the waiting rule's
//           runs per edge — see _newMachine below; null until rebuilt)
//
// ★ A WAIT COUNTS "AT THIS BAND OR BEYOND" — in the direction the VALUE moves,
// so a two-sided Range (too dry · good · too damp) waits the same way on both
// sides. See the waiting rule above _newMachine.
//
// ★ A DWELL SURVIVES A RESTART. "Above 60% for 48 hours" would start again from
// zero at every restart if the wait lived only in memory, so at boot, at attach
// and after an edit, the reading's raw telemetry is replayed through the
// waiting rule: the band is the one it has earned, and a wait in progress keeps
// the time already served. (Raw telemetry keeps about 14 days; a longer wait is
// timed from the oldest reading still on file.)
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
    bandForValue, bandById, sortedBands, toRangeUnit, attachProblem, rangeProblem, settleBelow,
} from '../../../shared/Ranges.js';

const _countdownKey = value_cid => `range:${value_cid}`;

export class Range {
    constructor(App) {
        this.App    = App;
        this.RANGES = {};
        this.ATTACH = new Map();
        this.STATE  = new Map();
        this._establishing = new Set();   // readings whose history is being replayed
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
        const State_ = this.STATE.get(value_cid);
        const value  = toRangeUnit(this._valueNow(value_cid), this.readingOf(value_cid), Range_.unit);

        if (value == null) { this._offline(value_cid); return; }

        // No machine yet (offline, just attached, Range edited): rebuilt from
        // history, once — the replay is a telemetry read, not a per-value cost.
        if (!State_?.machine) {
            if (!this._establishing.has(value_cid)) this._establish(value_cid, { silent: true });
            return;
        }
        const now = Date.now();
        _observe(Range_, State_.machine, value, now);
        State_.machine.band = _decide(Range_, State_.machine, now);
        this._settle(value_cid, Range_, State_.machine);
    }

    /**
     * Put one reading in its band from scratch. A Range with waits replays the
     * reading's raw telemetry through the waiting rule, oldest first, so the
     * band is the one it has EARNED and every wait in progress keeps the time
     * already served (design/Ranges_Design.md §6). A Range with no waits needs
     * no history: the value now, settled from the band it was in.
     *
     * @param {object}  opts
     * @param {boolean} opts.silent   no event row (boot, attach, back online)
     * @param {boolean} opts.by_edit  the Range was edited (logged, marked so)
     */
    async _establish(value_cid, { silent = false, by_edit = false } = {}) {
        const Range_ = this.RANGES[this.ATTACH.get(value_cid)];
        if (!Range_) return;
        const reading = this.readingOf(value_cid);
        const value   = toRangeUnit(this._valueNow(value_cid), reading, Range_.unit);
        if (value == null) { this._offline(value_cid); return; }

        this._establishing.add(value_cid);
        try {
            let M_;
            if (_waits(Range_)) {
                M_ = _newMachine(null);
                const rows = await this.App.Database.all(
                    `SELECT value, recorded_at FROM telemetry WHERE target_cid = ? ORDER BY recorded_at ASC`,
                    [value_cid]);
                for (const row of rows) {
                    const v = toRangeUnit(Number(row.value), reading, Range_.unit);
                    if (v == null) continue;
                    const t = new Date(row.recorded_at).getTime();
                    _observe(Range_, M_, v, t);
                    M_.band = _decide(Range_, M_, t);
                }
            } else {
                const was = sortedBands(Range_).findIndex(b => b.band_id === this.STATE.get(value_cid)?.band_id);
                M_ = _newMachine(was >= 0 ? was : null);
            }
            // The Range may have come off, or been edited, during the read.
            if (this.RANGES[this.ATTACH.get(value_cid)] !== Range_) return;
            const now = Date.now();
            _observe(Range_, M_, value, now);
            M_.band = _decide(Range_, M_, now);
            this._settle(value_cid, Range_, M_, { silent, by_edit });
        } finally {
            this._establishing.delete(value_cid);
        }
    }

    /**
     * The machine has decided: keep the band or change it, then arm the timer
     * for the moment the next band would be earned if the value holds still —
     * a steady reading sends no new value to step the machine.
     */
    _settle(value_cid, Range_, M_, opts = {}) {
        const band_id = M_.band != null ? sortedBands(Range_)[M_.band].band_id : null;
        const State_  = this.STATE.get(value_cid);
        if (State_ && State_.band_id === band_id) this.STATE.set(value_cid, { ...State_, machine: M_ });
        else this._commit(value_cid, band_id, { ...opts, machine: M_ });

        const at = _nextEarn(Range_, M_, Date.now());
        if (at == null) this.App.Timer?.cancelCountdown(_countdownKey(value_cid));
        else this.App.Timer?.startCountdown(_countdownKey(value_cid), new Date(at), async () => this.onValue(value_cid));
    }

    /** No value: no band, every wait dropped — silently, the offline row says it. */
    _offline(value_cid) {
        this.App.Timer?.cancelCountdown(_countdownKey(value_cid));
        const State_ = this.STATE.get(value_cid);
        if (State_?.band_id != null) this._commit(value_cid, null, { silent: true });
        else this.STATE.set(value_cid, { band_id: null, entered_at: null, machine: null });
    }

    /**
     * The one way a reading changes band. Logged only when it moves between two
     * real bands — entering or leaving "no band" is offline, attach or boot, and
     * says nothing about the reading.
     */
    _commit(value_cid, band_id, { silent = false, by_edit = false, machine = null } = {}) {
        const old    = this.STATE.get(value_cid);
        const Range_ = this.RANGES[this.ATTACH.get(value_cid)] ?? null;
        this.STATE.set(value_cid, { band_id, entered_at: new Date().toISOString(), machine });

        this._announceBand(value_cid);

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

    /**
     * Tell every client which Range this reading wears and the band it is in.
     * Sent on every band change AND whenever a Range goes on: a reading still
     * waiting to earn its first band has a Range all the same, and a page that
     * never hears so shows no Range — the picker reads "None", the chart draws
     * no lines.
     */
    _announceBand(value_cid) {
        this.App.broadcastEvent?.(EVENTS.BAND_CHANGED, { value_cid, ...(this.bandOf(value_cid) ?? _noBand()) });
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
     *
     * `Fields_.value_cids`, when given, is the whole list of readings that wear
     * it after the save — the editor's "Used by" — written in the same
     * transaction, so the bands and who wears them never land half-saved. A
     * reading added from another Range moves off that one. Absent: unchanged.
     */
    async update(range_cid, Fields_) {
        const Old_ = this.RANGES[range_cid];
        if (!Old_) throw new RangeProblem('range.problem_unknown');
        // What it measures is fixed: the readings wearing it were fitted to it.
        const R_ = _normalize({ ...Fields_, range_cid, measures: Old_.measures });
        const problem = rangeProblem(R_);
        if (problem) throw new RangeProblem(problem);
        const wearing = this.wornBy(range_cid);
        const after   = Array.isArray(Fields_.value_cids) ? [...new Set(Fields_.value_cids)] : wearing;
        const added   = after.filter(v => !wearing.includes(v));
        const removed = wearing.filter(v => !after.includes(v));
        // Every reading wearing it afterwards must fit — a unit change included.
        for (const value_cid of after) {
            const problem = attachProblem(R_, this.readingOf(value_cid));
            if (problem) throw new RangeProblem(wearing.includes(value_cid) ? 'range.problem_unit_in_use' : problem);
        }

        await this.App.Database.transaction(async (tx) => {
            await tx.run(
                `UPDATE range_ SET name = ?, unit = ?, settle = ?, description = ? WHERE range_cid = ?`,
                [R_.name, R_.unit, R_.settle, R_.description, range_cid]);
            await tx.run(`DELETE FROM range_band WHERE range_cid = ?`, [range_cid]);
            await _writeBands(tx, range_cid, R_.bands);
            await _writeAttach(tx, removed, null);
            await _writeAttach(tx, added, range_cid);
        });
        this.RANGES[range_cid] = { ...R_, created_at: Old_.created_at };

        for (const value_cid of removed) this._forgetState(value_cid);
        for (const value_cid of added) {
            this._forgetState(value_cid);
            this.ATTACH.set(value_cid, range_cid);
            await this._establish(value_cid, { silent: true });
            this._announceBand(value_cid);
        }
        for (const value_cid of after) {
            if (added.includes(value_cid)) continue;
            // The machine counted the OLD edges; a band that no longer exists is
            // no band to settle from.
            const State_ = this.STATE.get(value_cid);
            if (State_) {
                this.STATE.set(value_cid, { ...State_, machine: null,
                    band_id: bandById(R_, State_.band_id) ? State_.band_id : null });
            }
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
        await this.App.Database.transaction(tx => _writeAttach(tx, value_cids, R_ ? range_cid : null));
        for (const value_cid of value_cids) {
            this._forgetState(value_cid);
            if (R_) {
                this.ATTACH.set(value_cid, range_cid);
                await this._establish(value_cid, { silent: true });
                this._announceBand(value_cid);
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

/** Put one Range — or none — on these readings' rows; each wears at most one. */
async function _writeAttach(tx, value_cids, range_cid) {
    const now = new Date().toISOString();
    for (const value_cid of value_cids) {
        await tx.run(`DELETE FROM range_attach WHERE value_cid = ?`, [value_cid]);
        if (range_cid) {
            await tx.run(`INSERT INTO range_attach (value_cid, range_cid, created_at) VALUES (?, ?, ?)`,
                [value_cid, range_cid, now]);
        }
    }
}

/**
 * ★ THE WAITING RULE: A WAIT COUNTS "AT THIS BAND OR BEYOND".
 *
 * Going up, a band is earned once the reading has stayed at or above that
 * band's start for its wait; going down, once it has stayed below the next
 * band's start for its wait — less settle only when it has no wait
 * (settleBelow: the two kinds of hysteresis never stack). "Above 50% for a day" is Damp
 * however many bands above 50 the reading crossed meanwhile — a reading
 * wobbling across 60 does not restart the wait for 50, which under a wait per
 * exact band kept a damp room in Good for days. The furthest band earned in
 * the direction of travel wins. A band with no wait is earned at once, which
 * makes this bandForValue exactly.
 *
 * A machine is { band, first, above[e], below[e] }: the band's place in value
 * order (null: none earned yet), when the reading was first seen, and for each
 * edge e (the start of band e) when the current unbroken run above it — and
 * below it, less settle — began. Times in ms.
 */
function _newMachine(band) {
    return { band, first: null, above: [], below: [] };
}

function _waits(Range_) {
    return sortedBands(Range_).some(b => b.dwell_seconds > 0);
}

/** One value at time t: extend or break each edge's runs. */
function _observe(Range_, M_, value, t) {
    const bands = sortedBands(Range_);
    if (M_.first == null) M_.first = t;
    for (let e = 1; e < bands.length; e++) {
        const edge = bands[e].lower_bound;
        M_.above[e] = value >= edge ? (M_.above[e] ?? t) : null;
        M_.below[e] = value < edge - settleBelow(Range_, e) ? (M_.below[e] ?? t) : null;
    }
}

// Each band the reading could move to, nearest first, with when its run began:
// up from the band it is in (from below the first, when it is in none), and —
// only while it is in a band — down from it. A run that is broken ends the walk.
function _candidates(Range_, M_) {
    const bands = sortedBands(Range_);
    const out   = { up: [], down: [] };
    for (let j = (M_.band ?? -1) + 1; j < bands.length; j++) {
        const since = j === 0 ? M_.first : M_.above[j];
        if (since == null) break;
        out.up.push({ j, since, wait: (bands[j].dwell_seconds || 0) * 1000 });
    }
    if (M_.band != null) {
        for (let j = M_.band - 1; j >= 0; j--) {
            const since = M_.below[j + 1];
            if (since == null) break;
            out.down.push({ j, since, wait: (bands[j].dwell_seconds || 0) * 1000 });
        }
    }
    return out;
}

/** The band earned at time t: the furthest in the direction of travel. */
function _decide(Range_, M_, t) {
    const { up, down } = _candidates(Range_, M_);
    const earned = list => list.filter(c => t - c.since >= c.wait).at(-1)?.j;
    return earned(up) ?? earned(down) ?? M_.band;
}

/** When the next band will be earned if the value holds still; null: none waiting. */
function _nextEarn(Range_, M_, t) {
    const { up, down } = _candidates(Range_, M_);
    let next = null;
    for (const c of [...up, ...down]) {
        const at = c.since + c.wait;
        if (at > t && (next == null || at < next)) next = at;
    }
    return next;
}
