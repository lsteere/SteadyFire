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
//   RANGES  range_cid → { range_cid, kind, name, measures, unit, settle, timed_value, description, bands }
//   ATTACH  value_cid → [range_cid]      (one reading Range, or one time Range
//           per timed state — a door's Open and its Closed each their own)
//   STATE   value_cid → { range_cid, band_id, entered_at, machine }
//           (range_cid: the Range IN FORCE, whose band it is; machine: the waiting rule's
//           runs per edge — see _newMachine below — or, for a time Range,
//           { since }; null until rebuilt)
//
// ★ A GROUP WEARS A RANGE FOR ITS MEMBERS, LIVE (decided 2026-10-16). Its
// attachment is stored against the group's reading, "Group.<uuid>:<attr_id>"
// (cid.js withAttrSuffix — the shape a watch source on a group uses), and every
// member's reading INHERITS it: a member added later wears it, a member taken
// out stops. A member's OWN Range for the same slot wins over the group's. A
// Range fits a group only when it fits every member, so a group of door and
// leak sensors has no state to time. INHERIT (member reading → [group reading])
// is rebuilt from ATTACH and App.Group whenever either changes (_index).
//
// ★ ONE RANGE IN FORCE AT A TIME. A reading Range is always in force; a time
// Range only while the reading is in the state it times. A door is in one
// state at a time, so whichever of its time Ranges times that state is the one
// counting, and the reading has one band (_inForce).
//
// ★ A TIME RANGE (§6.3) bands how long a state has lasted. Into the state →
// its first band, and one countdown to the next edge; each edge → the next
// band; out of it → no band. Only the NEXT edge is ever armed. After a restart
// or a return from offline the state is timed from when it really began — its
// last logged change (_stateSince) — and an edge that passed while nobody was
// looking is logged LATE, once.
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
import { ENTITY, parseId, nodeCidOf, baseCid, splitAttrSuffix, attrSuffixOf } from '../../../shared/cid.js';
import { EVENTS, LOG_EVENT, ORIGIN } from '../../../shared/Shared.js';
import { CALC_KINDS } from '../../../shared/Calc.js';
import {
    bandForValue, bandById, sortedBands, toRangeUnit, attachProblem, rangeProblem, settleBelow,
    isTimeRange, RANGE_KIND,
} from '../../../shared/Ranges.js';

const _countdownKey = value_cid => `range:${value_cid}`;

export class Range {
    constructor(App) {
        this.App    = App;
        this.RANGES = {};
        this.ATTACH = new Map();
        this.STATE  = new Map();
        this.INHERIT = new Map();         // member reading cid → [group reading cid]
        this._establishing = new Set();   // readings whose history is being replayed
    }

    // ========================================================================
    // LOAD
    // ========================================================================

    async load() {
        this.RANGES = {};
        this.ATTACH = new Map();

        const ranges  = await this.App.Database.all(
            `SELECT range_cid, kind, name, measures, unit, settle, timed_value, description, created_at FROM range_`);
        const bands   = await this.App.Database.all(
            `SELECT range_cid, band_id, sort, name, level, lower_bound, dwell_seconds FROM range_band`);
        const attachs = await this.App.Database.all(
            `SELECT value_cid, range_cid FROM range_attach`);

        for (const r of ranges) this.RANGES[r.range_cid] = { ...r, bands: [] };
        for (const b of bands) this.RANGES[b.range_cid]?.bands.push(_band(b));
        for (const a of attachs) {
            if (this.RANGES[a.range_cid]) this._wear(a.value_cid, a.range_cid);
        }
        this._index();
        log(this.App, 'INFO', 'Range',
            `${ranges.length} range(s) loaded, worn by ${this.ATTACH.size} reading(s)`);
    }

    /**
     * Put every attached reading in its band. Called once the adapters have
     * synced and the index holds current values — before that, every reading
     * would read as offline. Silent: nothing changed, the server just started.
     */
    async start() {
        for (const value_cid of this._readings()) {
            await this._establish(value_cid, { silent: true, recover: true });
            await this.App.Watch?.resumeReminders(value_cid);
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

    /**
     * A device went offline or came back. An offline node's clusters leave the
     * index, so each reading on it is in no band; back online, each is put in
     * its band again from scratch — a door that stayed open is timed from when
     * it opened, not from now. Nothing else would tell a reading: a door sends
     * no value while it stays open.
     */
    async refreshNode(node_cid) {
        for (const value_cid of this._readings()) {
            if (nodeCidOf(value_cid) !== node_cid) continue;
            const State_ = this.STATE.get(value_cid);
            if (State_) this.STATE.set(value_cid, { ...State_, machine: null });
            // Called from the sync path: one reading's trouble must not stop it.
            try {
                await this._establish(value_cid, { silent: true, recover: true });
                await this.App.Watch?.resumeReminders(value_cid);
            } catch (error) {
                log(this.App, 'ERROR', 'Range', `Could not re-establish ${value_cid}`, error);
            }
        }
    }

    // ========================================================================
    // READINGS
    // ========================================================================

    // ── Groups ──────────────────────────────────────────────────────────────

    /** "Group.<uuid>:<attr_id>" — a group's reading, which its members inherit. */
    _isGroup(value_cid) {
        return parseId(baseCid(value_cid)).type_id === ENTITY.GROUP;
    }

    /** The member readings a group's reading stands for. */
    _membersOf(group_value_cid) {
        const { cid, attribute_id } = splitAttrSuffix(group_value_cid);
        return (this.App.Group?.getGroup(cid)?.members ?? []).map(cluster_cid => `${cluster_cid}.${attribute_id}`);
    }

    /** Rebuild which member readings inherit which group's Ranges. */
    _index() {
        this.INHERIT = new Map();
        for (const value_cid of this.ATTACH.keys()) {
            if (!this._isGroup(value_cid)) continue;
            for (const member of this._membersOf(value_cid)) {
                this.INHERIT.set(member, [...(this.INHERIT.get(member) ?? []), value_cid]);
            }
        }
    }

    /** Every reading that wears a Range, its own or a group's. */
    _readings() {
        return [...new Set([...[...this.ATTACH.keys()].filter(v => !this._isGroup(v)), ...this.INHERIT.keys()])];
    }

    _wears(value_cid) {
        return this.INHERIT.has(value_cid) || (this.ATTACH.has(value_cid) && !this._isGroup(value_cid));
    }

    /**
     * A group's membership changed (App.Group): what its members inherit is
     * worked out again, and the member that came or went is put in its band
     * from scratch.
     */
    async groupChanged(group_cid, cluster_cid) {
        const before = new Set(this._readings());
        this._index();
        for (const value_cid of [...this.ATTACH.keys()]) {
            if (baseCid(value_cid) !== group_cid) continue;
            const member = `${cluster_cid}.${attrSuffixOf(value_cid)}`;
            if (before.has(member) || this._wears(member)) await this._refit(member);
        }
    }

    /**
     * What a reading measures, in what unit, of what type — the description a
     * Range is fitted against. Null when the cid names nothing we know.
     *
     * A GROUP's reading is what all of its members share: one measurement, the
     * unit they all report in (none when they differ), and only the states
     * every one of them can be in. Null with no members — nothing to fit.
     */
    readingOf(value_cid) {
        if (this._isGroup(value_cid)) {
            const members = this._membersOf(value_cid).map(m => this.readingOf(m));
            if (members.length === 0 || members.some(m => !m)) return null;
            const [first] = members;
            if (members.some(m => m.measures !== first.measures)) return null;
            const states = members.every(m => m.states)
                ? first.states.filter(s => members.every(m => m.states.includes(s)))
                : null;
            return {
                measures: first.measures,
                unit:     members.every(m => m.unit === first.unit) ? first.unit : null,
                type:     members.every(m => m.type === first.type) ? first.type : null,
                states,
            };
        }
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
            states:   this.App.DeviceService?.timedStates(value_cid) ?? null,
        };
    }

    _valueNow(value_cid) {
        return parseId(value_cid).type_id === ENTITY.CALC
            ? this.App.Calc?.valueOf(value_cid) ?? null
            : this.App.DeviceService?.readNumber(value_cid) ?? null;
    }

    /** The Ranges a reading — or a group's reading — wears ITSELF. */
    _own(value_cid) {
        return (this.ATTACH.get(value_cid) ?? []).map(r => this.RANGES[r]).filter(Boolean);
    }

    /**
     * Every Range a reading wears, each with where it comes from: its own,
     * then each group's for a slot its own Ranges leave empty — a member's own
     * Range for the same slot wins over the group's.
     *
     * @returns {{ Range_: object, group_cid: ?string }[]}
     */
    _wornFrom(value_cid) {
        const own = this._own(value_cid);
        const out = own.map(Range_ => ({ Range_, group_cid: null }));
        if (this._isGroup(value_cid)) return out;
        for (const group_value_cid of this.INHERIT.get(value_cid) ?? []) {
            for (const Range_ of this._own(group_value_cid)) {
                if (out.some(w => _slotOf(w.Range_) === _slotOf(Range_))) continue;
                out.push({ Range_, group_cid: baseCid(group_value_cid) });
            }
        }
        return out;
    }

    /** The Ranges a reading wears, its own and its groups'. */
    _worn(value_cid) {
        return this._wornFrom(value_cid).map(w => w.Range_);
    }

    /**
     * The Range in force on a reading right now: its reading Range, or the time
     * Range that times the state it is in. Null when it wears none, or is in no
     * state any of its time Ranges times (a door that is Closed wearing only an
     * Open Range).
     */
    _inForce(value_cid) {
        const worn = this._worn(value_cid);
        const reading = worn.find(R_ => !isTimeRange(R_));
        if (reading) return reading;
        if (worn.length === 0) return null;
        const state = this.App.DeviceService?.readState(value_cid) ?? null;
        return worn.find(R_ => R_.timed_value === state) ?? null;
    }

    /**
     * The Ranges already on this reading that `Range_` would replace: any
     * other reading Range, or the time Range timing the same state. A reading
     * wears one reading Range, or one time Range per state.
     */
    _sameSlot(value_cid, Range_) {
        return this._own(value_cid)
            .filter(R_ => R_.range_cid !== Range_.range_cid && _slotOf(R_) === _slotOf(Range_))
            .map(R_ => R_.range_cid);
    }

    /** The readings a change to this cid's Ranges reaches: a group's members, or itself. */
    _reach(value_cid) {
        return this._isGroup(value_cid) ? this._membersOf(value_cid) : [value_cid];
    }

    _wear(value_cid, range_cid) {
        const list = this.ATTACH.get(value_cid) ?? [];
        if (!list.includes(range_cid)) this.ATTACH.set(value_cid, [...list, range_cid]);
    }

    // ========================================================================
    // LIVE
    // ========================================================================

    /**
     * A reading reported. Called from Event for every attribute change and from
     * Calc for every calculated value; a reading with no Range costs one lookup.
     */
    onValue(value_cid) {
        if (!this._wears(value_cid)) return;
        const Range_ = this._inForce(value_cid);
        const State_ = this.STATE.get(value_cid);
        if (!Range_ || isTimeRange(Range_)) { this._onState(value_cid, Range_, State_); return; }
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
     * @param {boolean} opts.recover  boot or back online: a time band reached
     *                                while nobody was looking is logged late
     */
    async _establish(value_cid, { silent = false, by_edit = false, recover = false } = {}) {
        if (!this._wears(value_cid)) return;
        const Range_ = this._inForce(value_cid);
        if (!Range_ || isTimeRange(Range_)) return this._establishTime(value_cid, Range_, { silent, by_edit, recover });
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
            if (this._inForce(value_cid) !== Range_) return;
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
        if (State_ && State_.range_cid === Range_.range_cid && State_.band_id === band_id) {
            this.STATE.set(value_cid, { ...State_, machine: M_ });
        } else {
            this._commit(value_cid, Range_.range_cid, band_id, { ...opts, machine: M_ });
        }

        const at = _nextEarn(Range_, M_, Date.now());
        if (at == null) this.App.Timer?.cancelCountdown(_countdownKey(value_cid));
        else this.App.Timer?.startCountdown(_countdownKey(value_cid), new Date(at), async () => this.onValue(value_cid));
    }

    // ── Time ranges ─────────────────────────────────────────────────────────

    /**
     * A timed reading reported, or its next edge came due. `Range_` is the time
     * Range timing the state it is in now, or null when none times it.
     */
    _onState(value_cid, Range_, State_) {
        const state = this.App.DeviceService?.readState(value_cid) ?? null;
        if (state == null) { this._offline(value_cid); return; }
        if (!State_?.machine) {
            if (!this._establishing.has(value_cid)) this._establish(value_cid, { silent: true });
            return;
        }
        // Still in the same state: keep timing from when it began. Into another
        // state: its own Range, if any, starts now.
        const same  = !!Range_ && State_.range_cid === Range_.range_cid;
        const since = !Range_ ? null : same ? (State_.machine.since ?? Date.now()) : Date.now();
        this._settleTime(value_cid, Range_, { since });
    }

    /**
     * Put a timed reading in its band from scratch: in the state → timed from
     * its last logged change into it. At boot or back online (`recover`), a
     * band past the first was reached while nobody was looking — logged LATE,
     * unless that crossing is already in the log. Attaching a Range is not
     * that: nothing was missed, the Range was not there.
     */
    async _establishTime(value_cid, Range_, { silent, by_edit, recover }) {
        const state = this.App.DeviceService?.readState(value_cid) ?? null;
        if (state == null) { this._offline(value_cid); return; }
        if (!Range_) {
            this._settleTime(value_cid, null, { since: null }, { silent, by_edit });
            return;
        }
        let moved = false;
        this._establishing.add(value_cid);
        try {
            let since = await this._stateSince(value_cid, Range_.timed_value);
            if (since == null) {
                since = Date.now();
                log(this.App, 'INFO', 'Range',
                    `${value_cid}: no logged change into ${Range_.timed_value} — timing it from now`);
            }
            // The state changed, or the Range came off, during the read — the
            // report that said so was skipped while this ran, so start again.
            if (this._inForce(value_cid) !== Range_) { moved = true; return; }
            const late = recover && await this._crossedUnseen(value_cid, Range_, since);
            this._settleTime(value_cid, Range_, { since }, { silent: silent && !late, by_edit, late });
        } finally {
            this._establishing.delete(value_cid);
            if (moved) await this._establish(value_cid, { silent: true });
        }
    }

    /**
     * When the reading entered `state`, from the attribute's logged changes:
     * the newest unbroken run of rows into it, back to the one that came from
     * somewhere else. Null when the log has no such row, or its newest row
     * says the reading is in some other state.
     */
    async _stateSince(value_cid, state) {
        const rows = await this.App.Database.all(
            `SELECT old_value, new_value, timestamp FROM event_log
              WHERE event_type = ? AND target_cid = ?
              ORDER BY timestamp DESC LIMIT 20`,
            [LOG_EVENT.ATTRIBUTE_CHANGE, value_cid]);
        let since = null;
        for (const row of rows) {
            if (row.new_value !== state) break;
            since = new Date(row.timestamp).getTime();
            if (row.old_value !== state) break;
        }
        return since;
    }

    /** Is the band this reading has reached past its first, and not yet logged? */
    async _crossedUnseen(value_cid, Range_, since) {
        const band_id = bandForValue(Range_, (Date.now() - since) / 1000);
        if (band_id == null || band_id === sortedBands(Range_)[0]?.band_id) return false;
        const row = await this.App.Database.get(
            `SELECT metadata FROM event_log
              WHERE event_type = ? AND target_cid = ? AND timestamp >= ?
              ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.BAND, value_cid, new Date(since).toISOString()]);
        let logged = null;
        try { logged = row?.metadata ? JSON.parse(row.metadata) : null; } catch { /* unreadable: log it again */ }
        return logged?.range_cid !== Range_.range_cid || logged?.band_id !== band_id;
    }

    /**
     * The band from the time spent in the state — bandForValue of the seconds
     * elapsed — and one countdown to the next edge.
     */
    _settleTime(value_cid, Range_, M_, opts = {}) {
        const now       = Date.now();
        const range_cid = Range_?.range_cid ?? null;
        const band_id   = !Range_ || M_.since == null ? null : bandForValue(Range_, (now - M_.since) / 1000);
        const State_    = this.STATE.get(value_cid);
        if (State_ && State_.range_cid === range_cid && State_.band_id === band_id) {
            this.STATE.set(value_cid, { ...State_, machine: M_ });
        } else {
            this._commit(value_cid, range_cid, band_id, { ...opts, machine: M_ });
        }

        const next = !Range_ || M_.since == null ? null
            : sortedBands(Range_).find(b => b.lower_bound != null && M_.since + b.lower_bound * 1000 > now);
        if (!next) this.App.Timer?.cancelCountdown(_countdownKey(value_cid));
        else this.App.Timer?.startCountdown(_countdownKey(value_cid),
            new Date(M_.since + next.lower_bound * 1000), async () => this.onValue(value_cid));
    }

    /** No value: no band, every wait dropped — silently, the offline row says it. */
    _offline(value_cid) {
        this.App.Timer?.cancelCountdown(_countdownKey(value_cid));
        const State_ = this.STATE.get(value_cid);
        if (State_?.band_id != null) this._commit(value_cid, null, null, { silent: true });
        else this.STATE.set(value_cid, { range_cid: null, band_id: null, entered_at: null, machine: null });
    }

    /**
     * The one way a reading changes band. Logged only when it moves between two
     * real bands OF ONE RANGE — entering or leaving "no band" is offline, attach
     * or boot, and a door going from its Open Range to its Closed one is a state
     * change, already logged as one.
     */
    _commit(value_cid, range_cid, band_id, { silent = false, by_edit = false, late = false, machine = null } = {}) {
        const old    = this.STATE.get(value_cid);
        const Range_ = this.RANGES[range_cid] ?? null;
        this.STATE.set(value_cid, { range_cid, band_id, entered_at: new Date().toISOString(), machine });

        this._announceBand(value_cid);

        const New_ = band_id != null ? bandById(Range_, band_id) : null;
        // A late crossing was seen by nobody: it moved from the band before it.
        const Old_ = old?.band_id != null && old.range_cid === range_cid ? bandById(Range_, old.band_id)
            : late && New_ ? sortedBands(Range_)[sortedBands(Range_).findIndex(b => b.band_id === band_id) - 1] ?? null
            : null;
        const logged = !silent && !!Old_ && !!New_ && Old_.band_id !== New_.band_id;
        let event_id = null;
        if (logged) {
            // A time Range quotes how long the state has lasted; a reading Range,
            // the value in the SYSTEM's unit, like every other logged reading, so
            // the timeline formats it the way it formats the reading itself.
            const quote = isTimeRange(Range_)
                ? { elapsed_seconds: machine?.since != null ? Math.round((Date.now() - machine.since) / 1000) : null }
                : { value: this._valueNow(value_cid) };
            event_id = buildCid(ENTITY.EVENT);
            this.App.EventLog?.record({
                event_id,
                event_type:   LOG_EVENT.BAND,
                source:       'system',
                target_cid:   value_cid,
                old_value:    Old_.name,
                new_value:    New_.name,
                initiated_by: ORIGIN.DEVICE,
                metadata:     { range_cid: Range_.range_cid, band_id, level: New_.level, ...quote,
                                ...(by_edit ? { by_edit: true } : {}),
                                ...(late ? { late: true } : {}) },
            });
        }

        // ★ WATCHES FIRE ON EXACTLY THE ROWS LOGGED ABOVE, minus an edit's
        // (design/Ranges_Design.md §1.10): moving a boundary is not the crawl
        // space getting wetter, and boot, attach and offline are silent. Told of
        // EVERY move all the same — a reminder the new band no longer answers
        // stops here.
        this.App.Watch?.onBandChange(value_cid, {
            Range_, Old_, New_,
            event_id: logged && !by_edit ? event_id : null,
        })?.catch(error => log(this.App, 'ERROR', 'Range', `Band watches failed for ${value_cid}`, error));
    }

    /**
     * The band a reading is in now, in the Range in force — what a band watch
     * compares. Null when it is in none.
     */
    bandNow(value_cid) {
        const State_ = this.STATE.get(value_cid);
        const Range_ = this.RANGES[State_?.range_cid] ?? null;
        const Band_  = Range_ && State_.band_id != null ? bandById(Range_, State_.band_id) : null;
        return Band_ ? { range_cid: Range_.range_cid, band_id: Band_.band_id, level: Band_.level, name: Band_.name } : null;
    }

    /**
     * Since when the reading has been in its band (ms): on a time Range, when
     * the state it times BEGAN — "open for 23m" — and otherwise when it entered
     * the band. A restart re-enters a reading Range's band at boot.
     */
    bandSince(value_cid) {
        const State_ = this.STATE.get(value_cid);
        if (State_?.band_id == null) return null;
        if (isTimeRange(this.RANGES[State_.range_cid])) return State_.machine?.since ?? null;
        return State_.entered_at ? new Date(State_.entered_at).getTime() : null;
    }

    /** A Range as the engine holds it, or null. */
    rangeOf(range_cid) {
        return this.RANGES[range_cid] ?? null;
    }

    /** The Ranges a reading wears — its own, and its groups' — as the client lists them. */
    wornRanges(value_cid) {
        return this._worn(value_cid).map(R_ => this._pojo(R_));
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
     * Range. `range_cid` is the Range IN FORCE — null on a state reading in a
     * state none of its time Ranges times; `time_ranges` says which Range times
     * which state, whatever state it is in.
     */
    bandOf(value_cid) {
        const worn = this._wornFrom(value_cid);
        if (worn.length === 0) return null;
        const State_  = this.STATE.get(value_cid);
        const From_   = State_?.range_cid ? worn.find(w => w.Range_.range_cid === State_.range_cid) ?? null
            : worn.find(w => !isTimeRange(w.Range_)) ?? null;
        const Range_  = From_?.Range_ ?? null;
        const band_id = State_?.band_id ?? null;
        const Band_   = Range_ && band_id != null ? bandById(Range_, band_id) : null;
        const since   = Band_ && isTimeRange(Range_) ? State_?.machine?.since ?? null : null;
        return {
            range_cid:   Range_?.range_cid ?? null,
            range_name:  Range_?.name ?? null,
            // The group it comes from, when it is a group's and not its own.
            group_cid:   From_?.group_cid ?? null,
            band_id:     Band_?.band_id ?? null,
            name:        Band_?.name ?? null,
            level:       Band_?.level ?? null,
            // A time Range: when the state it times began — the live counter.
            since:       since != null ? new Date(since).toISOString() : null,
            time_ranges: worn.filter(w => isTimeRange(w.Range_))
                .map(w => ({ timed_value: w.Range_.timed_value, range_cid: w.Range_.range_cid,
                             range_name: w.Range_.name, group_cid: w.group_cid })),
        };
    }

    getAll() {
        const used = new Map();
        for (const list of this.ATTACH.values()) {
            for (const range_cid of list) used.set(range_cid, (used.get(range_cid) ?? 0) + 1);
        }
        return Object.values(this.RANGES)
            .map(R_ => ({ ...this._pojo(R_), used_by: used.get(R_.range_cid) ?? 0 }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    getById(range_cid) {
        const R_ = this.RANGES[range_cid];
        if (!R_) return null;
        const value_cids = this.wornBy(range_cid);
        return { ...this._pojo(R_), value_cids, used_by: value_cids.length };
    }

    _pojo(R_) {
        return {
            range_cid:   R_.range_cid,
            kind:        R_.kind,
            name:        R_.name,
            measures:    R_.measures,
            unit:        R_.unit,
            settle:      R_.settle,
            timed_value: R_.timed_value,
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
                `INSERT INTO range_ (range_cid, kind, name, measures, unit, settle, timed_value, description, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [range_cid, R_.kind, R_.name, R_.measures, R_.unit, R_.settle, R_.timed_value, R_.description,
                 new Date().toISOString()]);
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
        // What it measures — and, for a time Range, the state it times — is
        // fixed: the readings wearing it were fitted to it.
        const R_ = _normalize({ ...Fields_, range_cid, kind: Old_.kind, measures: Old_.measures,
                                timed_value: Old_.timed_value });
        const problem = rangeProblem(R_);
        if (problem) throw new RangeProblem(problem);
        const wearing = this.wornBy(range_cid);
        const after   = Array.isArray(Fields_.value_cids) ? [...new Set(Fields_.value_cids)] : wearing;
        const added   = after.filter(v => !wearing.includes(v));
        const removed = wearing.filter(v => !after.includes(v));
        // Every reading wearing it afterwards must fit — a unit change included.
        for (const value_cid of after) {
            // A group emptied since has nothing to fit, and stops nobody saving.
            if (this._isGroup(value_cid) && this._membersOf(value_cid).length === 0) continue;
            const problem = attachProblem(R_, this.readingOf(value_cid));
            if (problem) throw new RangeProblem(wearing.includes(value_cid) ? 'range.problem_unit_in_use' : problem);
        }

        // A reading added here comes off whatever Range held the same slot.
        const replaced = new Map(added.map(v => [v, this._sameSlot(v, R_)]));
        await this.App.Database.transaction(async (tx) => {
            await tx.run(
                `UPDATE range_ SET name = ?, unit = ?, settle = ?, description = ? WHERE range_cid = ?`,
                [R_.name, R_.unit, R_.settle, R_.description, range_cid]);
            await tx.run(`DELETE FROM range_band WHERE range_cid = ?`, [range_cid]);
            await _writeBands(tx, range_cid, R_.bands);
            for (const value_cid of removed) await _takeOff(tx, value_cid, [range_cid]);
            for (const value_cid of added) {
                await _takeOff(tx, value_cid, replaced.get(value_cid));
                await _putOn(tx, value_cid, range_cid);
            }
        });
        this.RANGES[range_cid] = { ...R_, created_at: Old_.created_at };

        for (const value_cid of removed) {
            this._unwear(value_cid, [range_cid]);
            await this._refit(value_cid);
        }
        for (const value_cid of added) {
            this._unwear(value_cid, replaced.get(value_cid));
            this._wear(value_cid, range_cid);
            await this._refit(value_cid);
        }
        for (const value_cid of after.filter(v => !added.includes(v)).flatMap(v => this._reach(v))) {
            // The machine counted the OLD edges; a band that no longer exists is
            // no band to settle from.
            const State_ = this.STATE.get(value_cid);
            if (State_) {
                const kept = State_.range_cid !== range_cid || bandById(R_, State_.band_id);
                this.STATE.set(value_cid, { ...State_, machine: null, band_id: kept ? State_.band_id : null });
            }
            await this._establish(value_cid, { by_edit: true });
        }
        log(this.App, 'INFO', 'Range', `Range updated: ${R_.name}`);
        this._announce();
        return this.getById(range_cid);
    }

    /** What deleting it would take off: the readings wearing it. */
    wornBy(range_cid) {
        return [...this.ATTACH].filter(([, list]) => list.includes(range_cid)).map(([v]) => v);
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
        delete this.RANGES[range_cid];
        for (const value_cid of worn) {
            this._unwear(value_cid, [range_cid]);
            await this._refit(value_cid);
        }
        log(this.App, 'INFO', 'Range', `Range deleted: ${R_.name}`);
        this._announce();
    }

    async duplicate(range_cid, name) {
        const R_ = this.RANGES[range_cid];
        if (!R_) throw new RangeProblem('range.problem_unknown');
        return this.create({ ...this._pojo(R_), name });
    }

    /**
     * Put a Range on a list of readings, replacing whichever Range held the same
     * slot (its reading Range, or its time Range for that state) — or, with no
     * Range, take one off: the time Range timing `timed_value`, or with no state
     * named, every Range it wears. Every reading is fitted first, and one that
     * does not fit refuses the whole call by name: half an attach is a list the
     * user cannot see the edge of.
     */
    async attach(value_cids, range_cid, timed_value = null) {
        const R_ = range_cid ? this.RANGES[range_cid] : null;
        if (range_cid && !R_) throw new RangeProblem('range.problem_unknown');
        if (R_) {
            for (const value_cid of value_cids) {
                // An empty group has nothing to fit a Range to.
                if (this._isGroup(value_cid) && this._membersOf(value_cid).length === 0) {
                    throw new RangeProblem('range.problem_group_empty');
                }
                const problem = attachProblem(R_, this.readingOf(value_cid));
                if (problem) throw new RangeProblem(problem);
            }
        }
        // What comes off each reading: the same slot's Range, or what was named.
        const off = new Map(value_cids.map(v => [v, R_ ? this._sameSlot(v, R_)
            : this._own(v).filter(W_ => timed_value == null || W_.timed_value === timed_value)
                .map(W_ => W_.range_cid)]));
        await this.App.Database.transaction(async (tx) => {
            for (const value_cid of value_cids) {
                await _takeOff(tx, value_cid, off.get(value_cid));
                if (R_) await _putOn(tx, value_cid, range_cid);
            }
        });
        for (const value_cid of value_cids) {
            this._unwear(value_cid, off.get(value_cid));
            if (R_) this._wear(value_cid, range_cid);
            await this._refit(value_cid);
        }
        this._announce();
    }

    /** A reading is gone (a calculated reading deleted): its Ranges come off. */
    async forget(value_cid) {
        if (!this.ATTACH.has(value_cid)) return;
        await this.App.Database.run(`DELETE FROM range_attach WHERE value_cid = ?`, [value_cid]);
        this.ATTACH.delete(value_cid);
        await this._refit(value_cid);
    }

    _unwear(value_cid, range_cids) {
        const list = (this.ATTACH.get(value_cid) ?? []).filter(r => !range_cids.includes(r));
        if (list.length) this.ATTACH.set(value_cid, list);
        else this.ATTACH.delete(value_cid);
    }

    /**
     * What a reading wears has changed: start it over — in its band again from
     * scratch, and every client told, including when it now wears nothing.
     */
    async _refit(value_cid) {
        // A group's reading: what its members inherit has changed, so each of
        // them starts over — and the group's page hears what it wears.
        if (this._isGroup(value_cid)) {
            const before = this._membersOf(value_cid);
            this._index();
            for (const member of before) await this._refit(member);
            this._announceBand(value_cid);
            return;
        }
        this.App.Timer?.cancelCountdown(_countdownKey(value_cid));
        this.STATE.delete(value_cid);
        if (!this._wears(value_cid)) {
            this.App.broadcastEvent?.(EVENTS.BAND_CHANGED, { value_cid, ..._noBand() });
            return;
        }
        await this._establish(value_cid, { silent: true });
        this._announceBand(value_cid);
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

/** A reading's slot for one Range: its one reading Range, or its time Range for a state. */
function _slotOf(Range_) {
    return isTimeRange(Range_) ? `time:${Range_.timed_value}` : 'reading';
}

function _noBand() {
    return { range_cid: null, range_name: null, group_cid: null, band_id: null, name: null, level: null,
             since: null, time_ranges: [] };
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
    const time  = F_.kind === RANGE_KIND.TIME;
    // A time band starts a whole number of seconds in, and never waits.
    const given = (F_.bands || []).map(_band)
        .map(b => time ? { ...b, dwell_seconds: null } : b);
    let next_id = Math.max(0, ...given.filter(b => Number.isInteger(b.band_id)).map(b => b.band_id)) + 1;
    const bands = given
        .map(b => ({ ...b, band_id: Number.isInteger(b.band_id) && b.band_id > 0 ? b.band_id : next_id++ }))
        .sort((a, b) => (a.lower_bound ?? -Infinity) - (b.lower_bound ?? -Infinity))
        .map((b, i) => ({ ...b, sort: i + 1, lower_bound: i === 0 ? null : b.lower_bound,
                          name: (b.name ?? '').trim() }));
    return {
        range_cid:   F_.range_cid,
        kind:        time ? RANGE_KIND.TIME : RANGE_KIND.READING,
        name:        (F_.name ?? '').trim(),
        measures:    F_.measures,
        unit:        time ? null : F_.unit ?? null,
        settle:      time ? 0 : Number(F_.settle) || 0,
        timed_value: time ? F_.timed_value ?? null : null,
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

/** Take these Ranges off a reading's rows. */
async function _takeOff(tx, value_cid, range_cids) {
    for (const range_cid of range_cids) {
        await tx.run(`DELETE FROM range_attach WHERE value_cid = ? AND range_cid = ?`, [value_cid, range_cid]);
    }
}

/** Put a Range on a reading's rows (once). */
async function _putOn(tx, value_cid, range_cid) {
    await _takeOff(tx, value_cid, [range_cid]);
    await tx.run(`INSERT INTO range_attach (value_cid, range_cid, created_at) VALUES (?, ?, ?)`,
        [value_cid, range_cid, new Date().toISOString()]);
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
