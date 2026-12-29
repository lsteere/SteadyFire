// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// WATCH ENGINE
// ============================================================================
// Owns the full watch evaluation pipeline. Six ways in, one path out:
//   attribute change  Event.onEndpointAttributeChange → evaluateWatch
//   band change       Range._commit → onBandChange
//   held time         Event → onTimedValue arms it; its countdown → _heldDue
//   reminder          Timer → _remind, after a band or held fire
//   Do moment         ScheduleDoEngine → fireScheduleSource
//   cluster event     Event.onClusterEvent → evaluateClusterEvent
//   gate opened       Mode / an Allow opening → _payOwed, for a state When
//                     that came due while the modifiers were not met (OWED)
// Each finds the watches with a source on what happened, picks the sources
// that fire by the watch's ANY / ALL / EACH rule (_pickFiring), asks the
// modifiers, writes the audit row and runs the firing source's Run (THE FIRE
// TAIL). Never called by protocol adapters; the watch commands only tell it a
// watch changed (changed()).
//
// ★ A NUMBER IS WATCHED BY ITS BANDS (design/Ranges_Design.md §7). A Range
// says what a condition IS ("Pipes sweating"); a band source (target_type
// 'band') says what to DO when a reading enters one — or, with 'gte', enters
// it or anything worse. There is no numeric comparison on a reading: the
// threshold lives where every page can read it.
//
// ★ HOW LONG A STATE LASTS IS THE WATCH'S TO SAY (design/Time_In_State_Design.md
// §5): "is Open · for at least 10 minutes" is a state source with
// held_seconds — 10 minutes for a notice and an hour for the siren, on the
// same door, is one condition with two responses. See HELD SOURCES below.
//
// Modifier logic:
//   - AND between modifier types  (mode AND schedule must both pass)
//   - OR  within a modifier type  (any listed mode passes; any schedule active)
//   - one watch_mod ROW per named record; the OR-set is the rows of one type
//
// Does NOT know about:
//   - Protocol wire formats
//   - WebSocket clients or commands
//   - How routines are executed (delegates to this.app.Routine)
// ============================================================================

import { log, buildCid, isEnabled, isDebug } from '../../../shared/Utils.js';
import { parseId, baseCid, attrSuffixOf, withAttrSuffix, eventTargetCid, ENTITY,
         nodeCidOf } from '../../../shared/cid.js';
import { formatDurationWords, ORIGIN, LOG_EVENT } from '../../../shared/Shared.js';
import { matchesCondition, COMPARISON_OPERATORS } from '../../../shared/Severity.js';
import { isScheduleSql } from '../../../shared/WatchKind.js';
import { bandAnswers, bandById } from '../../../shared/Ranges.js';

/** Timer countdown key for one held source's stay ("<source_cid>|<member>"). */
const _heldCountdownKey = key => `held:${key}`;

/** Timer countdown key for an owed When's next Allow opening (same key shape). */
const _owedCountdownKey = key => `owed:${key}`;

export class Watch {
    constructor(app) {
        this.app  = app;
        this.HELD = new Map();   // "<source_cid>|<member attribute_cid>" → one stay being timed
        this.OWED = new Map();   // same key → a state When that came due with the gate shut
    }

    // ========================================================================
    // ATTRIBUTE CHANGES — Event.onEndpointAttributeChange
    // ========================================================================

    /**
     * Evaluate watches for an incoming attribute change.
     * Called by Event after DeviceService has updated state and broadcast.
     *
     * @param {string} attribute_cid       - Attribute-level composite ID (depth 6)
     * @param {*}      old_value           - Previous attribute value (null on first report)
     * @param {*}      new_value           - Converted value from ValueResolver
     * @param {number} user_initiated      - 1 if physical user interaction
     * @param {string} user_initiated_at   - ISO timestamp of user action
     * @param {string} attribute_event_id  - EventLog ID of the firing attribute change
     */
    async evaluateWatch(attribute_cid, old_value, new_value, user_initiated = 0, user_initiated_at = null, attribute_event_id = null) {
        const candidates = await this._findCandidateWatches(attribute_cid);

        if (candidates.length === 0) return false;

        // Execution mode is house-wide config (default 'parallel'):
        //   serial   — each matching watch runs to completion (routines and all)
        //              before the next starts. Deterministic last-writer ordering
        //              when watches touch the same device; one slow watch delays
        //              the rest.
        //   parallel — all matching watches dispatch concurrently. Independent
        //              watches don't wait on each other; watches on the same
        //              device may race.
        // Either way the return value reports whether ANY watch fired (passed
        // sources + modifiers and ran its actions) — lets the caller anchor a
        // telemetry reading in event_log only when it caused an action.
        const mode = this.app.config?.watches?.execution_mode ?? 'parallel';

        if (mode === 'parallel') {
            // detachActions: each watch returns once it has decided to fire and
            // kicked off its routines — it does NOT await routine completion. That
            // keeps the per-attribute FIFO (in Event) from being held across slow
            // routine work, so a follow-up change to the same attribute (e.g.
            // closing a switch right after opening) is processed promptly instead
            // of waiting for every open watch's routine to finish. The
            // ordering-critical work (the state commit) all happens before the
            // routine kickoff, so this is safe.
            // allSettled so one watch's failure can't abort the rest.
            const outcomes = await Promise.allSettled(
                candidates.map(({ watch, sources }) =>
                    this._handleAttributeChange(watch, sources, attribute_cid, old_value, new_value, user_initiated, user_initiated_at, attribute_event_id, true))
            );
            for (const o of outcomes) {
                if (o.status === 'rejected') {
                    log(this.app, 'ERROR', 'Watch', `Watch evaluation failed: ${o.reason?.message ?? o.reason}`);
                }
            }
            return outcomes.some(o => o.status === 'fulfilled' && o.value);
        }

        // Serial: isolate each watch so one failure can't abort the rest.
        let fired = false;
        for (const { watch, sources } of candidates) {
            try {
                if (await this._handleAttributeChange(watch, sources, attribute_cid, old_value, new_value, user_initiated, user_initiated_at, attribute_event_id)) {
                    fired = true;
                }
            } catch (err) {
                log(this.app, 'ERROR', 'Watch', `Watch evaluation failed`, err);
            }
        }
        return fired;
    }

    /**
     * One watch, one attribute change: which of its change sources rose, the
     * ANY/ALL/EACH rule, the modifiers, then one fire per firing source.
     */
    async _handleAttributeChange(watch, sources, attribute_cid, old_value, new_value, user_initiated, user_initiated_at, attribute_event_id, detachActions = false) {
        // A watch is a set of sources. An incoming attribute change is
        // dispatched to the device sources it touches:
        //
        //   change sources — fire the instant a rising edge passes the watch's
        //                    source_logic (ANY/ALL/EACH). Under EACH every
        //                    source that rose fires, each running its own Run.
        //   band sources   — never matched by an attribute change: the band is
        //                    the Range's to decide, and onBandChange is told.
        //                    Under ALL they are still ASKED, as siblings.
        //   schedule sources — never matched by a device attribute change; they
        //                    fire through ScheduleDoEngine → fireScheduleSource().
        const changeSources  = sources.filter(s => s.fire_mode === 'change');
        const firingSources  = this._evaluateSources(watch, changeSources, attribute_cid, old_value, new_value);

        if (firingSources.length === 0) {
            if (isDebug()) {
                log(this.app, 'DEBUG', 'Watch', `Watch "${watch.name}" did not fire: ` +
                    this._whyNot(changeSources, attribute_cid, old_value, new_value));
            }
            return false;
        }

        if (!await this._modifiersPass(watch, 'Watch', 'skipping')) return false;

        // One audit row and one run per source that fired: always exactly one
        // under ANY/ALL, and under EACH every When this change made true — each
        // is its own pair, so two thresholds crossed by one reading run two Runs.
        for (const firingSource of firingSources) {
            const watch_event_id = this._recordWatchFire(watch, {
                parent_event_id: attribute_event_id,
                source:          user_initiated ? 'user' : 'system',
                target_cid:      attribute_cid,
                new_value:       String(new_value),
                metadata:        user_initiated_at ? { user_initiated_at } : {},
            });

            const context = await this._buildContext(watch, watch_event_id, {
                cid: attribute_cid, value: new_value, source_group_cid: this._sourceGroupCid(firingSource),
                user_initiated, user_initiated_at,
            });

            await this._fireActions(watch, firingSource.source_cid, context,
                count => `Watch "${watch.name}" fired ${count} action(s)`, detachActions);
        }
        return true;
    }

    // ========================================================================
    // BAND SOURCES (target_type='band')
    // ========================================================================
    // A band source names a reading (target_cid — an attribute, a calculated
    // reading, or a group's "Group.<uuid>:<attr>"), a Range (range_cid) and one
    // of its bands (internal_value = band_id). 'eq' fires when the reading
    // ENTERS that band; 'gte' when it enters that band or a worse one from
    // below it — a rising edge by level, so "Left open → Left open long" does
    // not fire a "Left open or worse" source twice.
    //
    // ★ THE RANGE DECIDES; THE WATCH ONLY LISTENS. Range._commit calls
    // onBandChange on every band move, with a band event id only for a move it
    // logged that was not an edit — the one rule for what fires (§1.10): boot,
    // attach and offline are silent, and a crossing passed while the server was
    // down is logged late and fires once.
    //
    // ★ A GROUP SOURCE fires for any member whose band is in the named Range.
    // A member whose own Range for the same slot wins over the group's is in a
    // different Range, and is not covered.
    //
    // ★ OUT OF SERVICE FIRES NOTHING. A band change never passes Event's
    // out-of-service gate — the Range is told above it, so the band stays
    // honest on the card — so the band path asks the same question itself: a
    // reading switched out of service (its service, its device, or for a
    // calculated reading any input's) neither fires, nor answers an ALL
    // sibling, nor keeps reminding.

    /**
     * A reading moved between bands (Range._commit). `event_id` is the band row
     * when this move may fire watches, else null — then only reminders the new
     * band no longer answers are stopped.
     *
     * @returns {Promise<boolean>} whether any watch fired
     */
    async onBandChange(value_cid, { Range_, Old_, New_, event_id }) {
        this.app.Timer?.pruneReminders(value_cid);
        this._pruneOwed(value_cid);
        if (!event_id || !Range_ || !Old_ || !New_) return false;
        if (this._outOfService(value_cid)) {
            log(this.app, 'DEBUG', 'Watch', `${value_cid} is out of service — its band change fires nothing`);
            return false;
        }

        const candidates = await this._findBandWatches(value_cid, Range_.range_cid);
        const was = { range_cid: Range_.range_cid, band_id: Old_.band_id, level: Old_.level };
        const now = { range_cid: Range_.range_cid, band_id: New_.band_id, level: New_.level };

        let fired = false;
        for (const { watch, sources } of candidates) {
            try {
                const changeSources = sources.filter(s => s.fire_mode === 'change');
                const changed = changeSources.filter(s =>
                    s.target_type === 'band' && this._readingsOf(s).includes(value_cid));
                const rising  = changed.filter(s => !bandAnswers(s, was, Range_) && bandAnswers(s, now, Range_));
                const firing  = this._pickFiring(watch, changeSources, rising);
                if (firing.length === 0) continue;
                if (!await this._modifiersPass(watch, 'Watch', 'owed until they are')) {
                    for (const source of firing) {
                        await this._owe(watch, source, value_cid,
                            { parent_event_id: event_id, band_previous: Old_.name });
                    }
                    continue;
                }

                for (const source of firing) {
                    // ★★ ARMED BEFORE THE ROUTINES RUN, NOT AFTER: the fire
                    // waits for them, and a routine that never finished would
                    // end the reminders for good ("garage still open" went quiet
                    // with the garage still open).
                    this._armReminder(watch, source, value_cid, 0, Old_.name);
                    await this._fireBandSource(watch, source, value_cid,
                        { parent_event_id: event_id, band_previous: Old_.name });
                }
                fired = true;
            } catch (err) {
                log(this.app, 'ERROR', 'Watch', `Band watch "${watch.name}" failed`, err);
            }
        }
        return fired;
    }

    /**
     * The enabled watches with a band source on this reading — itself, or a
     * group it is a member of — in this Range, each with all its sources.
     */
    async _findBandWatches(value_cid, range_cid) {
        const targets = this._targetsOf(value_cid);
        return this._watchesWithSource(
            `target_type = 'band' AND range_cid = ? AND target_cid IN (${targets.map(() => '?').join(', ')})`,
            [range_cid, ...targets]);
    }

    /** Does the reading's band, right now, answer this source? Never while it is out of service. */
    _bandAnswersNow(source, value_cid) {
        if (this._outOfService(value_cid)) return false;
        return bandAnswers(source, this.app.Range?.bandNow(value_cid) ?? null,
            this.app.Range?.rangeOf(source.range_cid) ?? null);
    }

    /** Is the reading switched out of service — its service or device, or any input of a calculated one? */
    _outOfService(value_cid) {
        const cids = parseId(value_cid).type_id === ENTITY.CALC
            ? (this.app.Calc?.inputsOf(value_cid) ?? [])
            : [value_cid];
        return cids.some(cid => this.app.DeviceService?.isMuted(cid));
    }

    /**
     * Write the audit row and run a band source's Run, with the band's own
     * tokens on the context: {band}, {band_previous}, {value}, {duration}.
     *
     * @param {object} opts
     * @param {string} [opts.parent_event_id]  the band row behind a first fire
     * @param {string} [opts.band_previous]    the band it came from
     * @param {number} [opts.reminder]         which reminder this is (1, 2, …)
     */
    async _fireBandSource(watch, source, value_cid, { parent_event_id = null, band_previous = null, reminder = 0 } = {}) {
        const Band_  = this.app.Range?.bandNow(value_cid) ?? null;
        const since  = this.app.Range?.bandSince(value_cid) ?? null;

        const watch_event_id = this._recordWatchFire(watch, {
            parent_event_id,
            source:     'system',
            target_cid: value_cid,
            new_value:  Band_?.name ?? null,
            metadata:   { range_cid: source.range_cid, band_id: Band_?.band_id ?? null,
                          ...(reminder ? { reminder } : {}) },
        });

        const context = {
            ...await this._buildContext(watch, watch_event_id, {
                cid: value_cid, value: Band_?.name ?? null, source_group_cid: this._sourceGroupCid(source),
            }),
            band:            Band_?.name ?? null,
            band_previous,
            value:           this._readingText(value_cid),
            ...this._durationTokens(since),
        };

        await this._fireActions(watch, source.source_cid, context, count =>
            `Watch "${watch.name}" fired ${count} action(s) on ${Band_?.name ?? 'a band'}` +
            `${reminder ? ` (reminder ${reminder})` : ''} for ${value_cid}`);
    }

    /**
     * The reading as a person reads it, for {value}: the number with its unit —
     * in the SYSTEM's units, like every reading the server writes.
     */
    _readingText(value_cid) {
        if (parseId(value_cid).type_id === ENTITY.CALC) {
            const value = this.app.Calc?.valueOf(value_cid);
            // Every calculated reading is a temperature or a temperature
            // difference (shared/Calc.js), in °C like a stored attribute.
            return value == null ? null : `${Number(value).toFixed(1)}°C`;
        }
        const value = this.app.DeviceService?.readNumber(value_cid);
        return value == null ? null : (this.app.ValueResolver?.displayAt(value_cid, value) ?? String(value));
    }

    // ========================================================================
    // HELD SOURCES (held_seconds > 0)
    // ========================================================================
    // "Back door · is Open · for at least 10 minutes": a state source that
    // fires once the state has lasted held_seconds (design/Time_In_State_
    // Design.md §5). It replaces watching an "Open for" duration's bands —
    // which needed a Range built first, and a band per time limit.
    //
    // ★ TIMED BY App.StateClock, so a restart does not forget when the door
    // opened: the stay is timed from its last logged change.
    //
    // ★ COUNTED ABOVE THE ECHO GATE. Event calls onTimedValue beside the Range,
    // before the routine-echo and out-of-service gates: a lock a routine
    // unlocked has been unlocked all the same. The FIRE is fail-closed
    // (readConditionValue): out of service, offline or not reporting is not
    // "still open".
    //
    // One countdown per source and member reading, and it fires ONCE per stay;
    // reminders follow the fire, as on a band. A save, a toggle or a member
    // joining re-arms WITHOUT firing — a time that passed before the watch said
    // so was not missed. Boot and back online fire a time that passed while
    // nobody was looking ONCE, late, unless the log shows it already fired.

    /** Does this source wait on how long its state lasts? */
    _isHeld(source) {
        return Number(source.held_seconds) > 0;
    }

    /** Is the member in the source's state, and has it been for long enough? */
    _heldNow(source, member_cid) {
        const reading = this.app.DeviceService.readConditionValue(member_cid);
        if (!('value' in reading) || !this._checkCondition(source, reading.value)) return false;
        const since = this.app.StateClock?.since(member_cid, String(source.internal_value)) ?? null;
        return since != null && Date.now() - since >= Number(source.held_seconds) * 1000;
    }

    /**
     * A timeable attribute reported (Event, above the gates): every held
     * source on it — directly or through a group — starts, keeps or stops
     * counting.
     */
    async onTimedValue(attribute_cid) {
        if (!this.app.StateClock?.times(attribute_cid)) return;
        const targets = this._targetsOf(attribute_cid);
        const candidates = await this._watchesWithSource(
            `held_seconds > 0 AND target_cid IN (${targets.map(() => '?').join(', ')})`, targets);
        for (const { watch, sources } of candidates) {
            for (const source of sources) {
                if (this._isHeld(source) && this._readingsOf(source).includes(attribute_cid)) {
                    await this._armHeld(watch, source, attribute_cid);
                }
            }
        }
    }

    /**
     * Time one member's stay for a held source: into the state → a countdown
     * to since + held_seconds; out of it → nothing counting, and its reminders
     * end. The same stay already armed is left alone.
     *
     * @param {boolean} [opts.recover]  boot or back online: a time that passed
     *        while nobody was looking fires now, once
     */
    async _armHeld(watch, source, member_cid, { recover = false } = {}) {
        const key   = `${source.source_cid}|${member_cid}`;
        const since = this.app.StateClock?.since(member_cid, String(source.internal_value)) ?? null;
        if (since == null) {
            if (this.HELD.has(key)) this._dropHeld(key);
            this.app.Timer?.pruneReminders(member_cid);
            return;
        }
        if (this.HELD.get(key)?.since === since) return;

        const due = since + Number(source.held_seconds) * 1000;
        this._dropOwed(key);    // a new stay: what the last one was owed went with it
        this.HELD.set(key, { watch_cid: watch.watch_cid, since });
        if (due > Date.now()) {
            this.app.Timer?.startCountdown(_heldCountdownKey(key), new Date(due),
                () => this._heldDue(watch.watch_cid, source.source_cid, member_cid, since));
            return;
        }
        if (!recover) return;
        if (await this._firedThisStay(source, member_cid, since)) {
            // It fired before the restart: its reminders carry on, without firing now.
            if (!this.app.Timer?.hasReminder(watch.watch_cid, source.source_cid, member_cid)) {
                this._armReminder(watch, source, member_cid, 0, null);
            }
            return;
        }
        await this._heldDue(watch.watch_cid, source.source_cid, member_cid, since, { late: true });
    }

    /**
     * A held source's time came: the watch is read again (it may have been
     * edited or switched off), the state asked live, and the ANY/ALL/EACH rule
     * applied with this source as the one that rose.
     */
    async _heldDue(watch_cid, source_cid, member_cid, since, { late = false } = {}) {
        if (this.HELD.get(`${source_cid}|${member_cid}`)?.since !== since) return;
        try {
            const [Loaded_] = await this._loadWatchSources([watch_cid]);
            const source    = Loaded_?.sources.find(s => s.source_cid === source_cid);
            if (!source || !this._isHeld(source) || !this._heldNow(source, member_cid)) return;
            const { watch, sources } = Loaded_;
            if (!this._restAllows(watch, sources, source)) return;
            if (!await this._modifiersPass(watch, 'Watch', 'owed until they are')) {
                await this._owe(watch, source, member_cid, { since });
                return;
            }
            // Armed before the routines run, as on a band (see onBandChange).
            this._armReminder(watch, source, member_cid, 0, null);
            await this._fireHeldSource(watch, source, member_cid, { late });
        } catch (err) {
            log(this.app, 'ERROR', 'Watch', `Held source ${source_cid} on ${member_cid} failed`, err);
        }
    }

    /**
     * Write the audit row and run a held source's Run. {value} is the state and
     * {duration} how long it has lasted, in words. The first fire hangs off the
     * change that began the stay; `source_cid` in the row is what a restart
     * reads to tell whether this stay already fired.
     */
    async _fireHeldSource(watch, source, member_cid, { reminder = 0, late = false } = {}) {
        const state = String(source.internal_value);
        const since = this.app.StateClock?.since(member_cid, state) ?? null;
        const began = reminder ? null : await this.app.Database.get(
            `SELECT event_id FROM event_log
              WHERE event_type = ? AND target_cid = ? AND new_value = ?
              ORDER BY timestamp DESC LIMIT 1`,
            [LOG_EVENT.ATTRIBUTE_CHANGE, member_cid, state]);

        const watch_event_id = this._recordWatchFire(watch, {
            parent_event_id: began?.event_id ?? null,
            source:     'system',
            target_cid: member_cid,
            new_value:  state,
            metadata:   { source_cid: source.source_cid, held_seconds: Number(source.held_seconds),
                          ...(reminder ? { reminder } : {}), ...(late ? { late: true } : {}) },
        });

        const context = {
            ...await this._buildContext(watch, watch_event_id, {
                cid: member_cid, value: state, source_group_cid: this._sourceGroupCid(source),
            }),
            value:           this.app.ValueResolver?.displayAt(member_cid, state) ?? state,
            ...this._durationTokens(since),
        };

        await this._fireActions(watch, source.source_cid, context, count =>
            `Watch "${watch.name}" fired ${count} action(s) on ${state} for ${formatDurationWords(Number(source.held_seconds))}` +
            `${reminder ? ` (reminder ${reminder})` : ''}${late ? ' (late)' : ''} for ${member_cid}`);
    }

    /** Is there a watch row for this source and member since the stay began? */
    async _firedThisStay(source, member_cid, since) {
        const rows = await this.app.Database.all(
            `SELECT metadata FROM event_log
              WHERE event_type = ? AND target_cid = ? AND timestamp >= ?`,
            [LOG_EVENT.WATCH, member_cid, new Date(since).toISOString()]);
        return rows.some(row => {
            try { return JSON.parse(row.metadata ?? 'null')?.source_cid === source.source_cid; }
            catch { return false; }
        });
    }

    _dropHeld(key) {
        this.app.Timer?.cancelCountdown(_heldCountdownKey(key));
        this.HELD.delete(key);
        this._dropOwed(key);
    }

    /**
     * Arm a watch's held sources afresh — saved, switched on or off, deleted,
     * or its group's members changed. Nothing fires for a time already passed:
     * the watch did not say so then. A member a group source no longer covers
     * stops reminding.
     */
    async rearmHeld(watch_cid) {
        for (const [key, Held_] of [...this.HELD]) if (Held_.watch_cid === watch_cid) this._dropHeld(key);
        const [Loaded_] = await this._loadWatchSources([watch_cid]);
        const held      = (Loaded_?.sources ?? []).filter(s => this._isHeld(s));
        const covered   = new Set();
        for (const source of held) {
            for (const member_cid of this._readingsOf(source)) {
                covered.add(`${source.source_cid}|${member_cid}`);
                await this.app.StateClock?.establish(member_cid);
                await this._armHeld(Loaded_.watch, source, member_cid);
            }
        }
        for (const Reminder_ of this.app.Timer?.getActiveReminders(watch_cid) ?? []) {
            if (held.some(s => s.source_cid === Reminder_.source_cid)
                && !covered.has(`${Reminder_.source_cid}|${Reminder_.member_cid}`)) {
                this.app.Timer.cancelReminder(watch_cid, Reminder_.source_cid, Reminder_.member_cid);
            }
        }
    }

    /** A group's members changed: the watches timing it by a group source re-arm. */
    async groupChanged(group_cid) {
        const rows = await this.app.Database.all(
            `SELECT DISTINCT watch_cid FROM watch_source
              WHERE held_seconds > 0 AND target_type = 'group' AND target_cid LIKE ?`, [`${group_cid}:%`]);
        for (const row of rows) await this.rearmHeld(row.watch_cid);
    }

    /**
     * Boot (every held source) or a device going offline or coming back (its
     * members only): each stay timed again from the clock, which reads the
     * log — a time that passed while nobody was looking fires once, late.
     *
     * @param {string|null} [node_cid]
     * @param {boolean} [opts.keep]  leave a stay already being timed as it is —
     *        a device read again with nothing having gone offline
     */
    async refreshHeld(node_cid = null, { keep = false } = {}) {
        for (const { watch, sources } of await this._watchesWithSource('held_seconds > 0')) {
            for (const source of sources) {
                if (!this._isHeld(source)) continue;
                for (const member_cid of this._readingsOf(source)) {
                    if (node_cid && nodeCidOf(member_cid) !== node_cid) continue;
                    try {
                        if (!keep) this._dropHeld(`${source.source_cid}|${member_cid}`);
                        await this.app.StateClock?.establish(member_cid);
                        await this._armHeld(watch, source, member_cid, { recover: true });
                    } catch (err) {
                        log(this.app, 'ERROR', 'Watch', `Could not time ${member_cid} for "${watch.name}"`, err);
                    }
                }
            }
        }
    }

    // ========================================================================
    // DO SOURCES (fire_mode='schedule_do')
    // ========================================================================
    // Clock-driven sources with no device condition. ScheduleDoEngine owns
    // occurrence computation and arming (per Do source); it calls this on each
    // fire. Modifiers are evaluated at fire time, so the mode / Allow-schedule
    // modifiers gate which occurrences actually run — one code path with
    // device sources. A Do source carries its own run-list (the Do-grid
    // per-row Run), like every source.

    /**
     * Fire a Do source (ScheduleDoEngine's onFire callback).
     *
     * @param {object} watch     - the owning watch row
     * @param {object} source      - the Do source (fire_mode='schedule_do')
     * @param {string} fired_label - human label of the occurrence ("21:30",
     *                               "sunset -30m") for the event log
     * @returns {Promise<boolean>} true if actions ran (modifiers passed)
     */
    async fireScheduleSource(watch, source, fired_label = null) {
        if (!await this._modifiersPass(watch, 'Schedule source on', 'skipping this occurrence')) {
            return false;
        }

        const watch_event_id = this._recordWatchFire(watch, {
            source:     'system',
            target_cid: source.source_cid,
            new_value:  fired_label,
            // A clock-driven fire is attributed to SCHEDULE_DO (not WATCH), so
            // the event log shows the schedule icon on the routine's device
            // changes. It is an autonomous origin — UserOverride._AUTONOMOUS_ORIGINS.
            initiated_by: ORIGIN.SCHEDULE_DO,
            metadata:     { schedule: fired_label },
        });

        // No device behind a Do moment: the context names nothing that fired.
        const context = await this._buildContext(watch, watch_event_id, { origin: ORIGIN.SCHEDULE_DO });

        await this._fireActions(watch, source.source_cid, context, count =>
            `Schedule source on "${watch.name}" fired ${count} action(s)${fired_label ? ` (${fired_label})` : ''}`);
        return true;
    }

    // ========================================================================
    // CLUSTER EVENT SOURCES (target_type='event')
    // ========================================================================
    // A cluster event is a thing a device DID, not a value it now holds, and
    // that difference drives everything below.
    //
    //   No edge detection. An attribute source fires on a rising edge because an
    //   attribute has a before and an after. An event has neither — its ARRIVAL
    //   is the edge — so there is nothing to compare against and no first-report
    //   suppression to apply.
    //
    //   No fire_mode, and no "for at least". `schedule_do` is clock-driven,
    //   and held_seconds times a state that lasts, which an instant cannot
    //   have. The column is therefore not consulted on this path — the mode is derived
    //   from target_type rather than adding a value that only means "not the
    //   others".
    //
    //   ALL means "this happened WHILE the rest is true". The arrival is the
    //   one source that rose, and every other When is asked live through
    //   _pickFiring — the rule every other way in uses — so "keypad unlock"
    //   ALL "door is Closed" fires on an unlock with the door closed, and on
    //   nothing else. An event has no current value, so it never answers as a
    //   sibling: the door closing is not an unlock, and Whens on two
    //   different events under ALL never fire. The combining WITHIN one event is
    //   between the FIELDS of its payload, which watch_source_field holds.
    //
    // Everything after the match — modifiers, event log, context, run-list — is
    // the same path an attribute change takes.

    /**
     * Evaluate watches for an incoming cluster event.
     * Called by Event.onClusterEvent as soon as the adapter has named the
     * payload — deliberately BEFORE cluster_event_dict.log_changes is consulted,
     * because whether an event is worth AUDITING and whether it can fire a WATCH
     * are two questions and one flag answers one question.
     *
     * @param {string}   cluster_cid          - Cluster-level composite ID (depth 5)
     * @param {number}   cluster_event_id     - The event's id within that cluster
     * @param {object[]} fields               - Resolved fields: {field_id, name, value, display}
     * @param {string}   event_name           - Catalog name, e.g. "LockOperation"
     * @param {string}   cluster_event_log_id - event_log id of the cluster_event row, if one was written
     * @returns {Promise<boolean>} true if any watch fired
     */
    async evaluateClusterEvent(cluster_cid, cluster_event_id, fields = [], event_name = null, cluster_event_log_id = null) {
        const target_cid = eventTargetCid(cluster_cid, cluster_event_id);
        const candidates = await this._watchesWithSource(`target_type = 'event' AND target_cid = ?`, [target_cid]);

        if (candidates.length === 0) return false;

        const isThisEvent = s => s.target_type === 'event' && s.target_cid === target_cid;
        const conditionsOf = await this.eventConditions(
            candidates.flatMap(c => c.sources).filter(isThisEvent).map(s => s.source_cid));

        // Serial and awaited, unlike the attribute path's configurable
        // parallel/serial dispatch. onClusterEvent is already dispatched
        // fire-and-forget by ProtocolAdapter (`safe(...)`, never awaited), so
        // nothing upstream is being held while these run, and the driving case
        // wants the mode actually SET before this returns.
        // ★ ONE WATCH, ONE RUN — unless it is an EACH watch. Two event Whens on
        // one ANY watch can both match a payload (Button1 in one, "any button"
        // in another); _pickFiring fires the first, the way it does for two
        // attribute Whens one change made true. Under EACH every match fires.
        let fired = false;
        for (const { watch, sources } of candidates) {
            try {
                const changeSources = sources.filter(s => s.fire_mode === 'change');
                const matching = changeSources.filter(s =>
                    isThisEvent(s) && this._eventFieldsMatch(conditionsOf.get(s.source_cid) ?? [], fields));
                const firing = this._pickFiring(watch, changeSources, matching);
                if (firing.length === 0) {
                    log(this.app, 'DEBUG', 'Watch',
                        `Watch "${watch.name}" event field conditions or ALL siblings not met — skipping`);
                    continue;
                }
                if (!await this._modifiersPass(watch, 'Watch', 'skipping')) continue;

                for (const source of firing) {
                    await this._fireEventSource(watch, source, conditionsOf.get(source.source_cid) ?? [],
                                                cluster_cid, fields, event_name, cluster_event_log_id);
                }
                fired = true;
            } catch (err) {
                log(this.app, 'ERROR', 'Watch',
                    `Event watch evaluation failed: ${err?.message ?? err}`);
            }
        }
        return fired;
    }

    /**
     * Each event source's field conditions — watch_source_field rows, in
     * field order — keyed by source_cid. A source with none is absent.
     *
     * @param {string[]} source_cids
     * @returns {Promise<Map<string, object[]>>}
     */
    async eventConditions(source_cids) {
        const bySource = new Map();
        if (source_cids.length === 0) return bySource;
        const conditionRows = await this.app.Database.all(
            `SELECT source_cid, field_id, comparison_operator, internal_value, threshold_value
               FROM watch_source_field
              WHERE source_cid IN (${source_cids.map(() => '?').join(', ')})
              ORDER BY field_id`,
            source_cids
        );
        for (const c of conditionRows) {
            if (!bySource.has(c.source_cid)) bySource.set(c.source_cid, []);
            bySource.get(c.source_cid).push(c);
        }
        return bySource;
    }

    /**
     * Whether one event payload satisfies a source's field conditions.
     *
     * ★ THE GROUPING IS THE LOGIC, exactly as it is for watch_mod: rows sharing
     * a field_id are an OR-set (any one of these values), and separate field_ids
     * are ANDed (all of these fields must be right). That is what lets a single
     * source say "Unlock, by any of keypad / fingerprint / app" — an AND of an
     * OR, which no single per-watch flag can express.
     *
     * ★ A SOURCE WITH NO CONDITIONS MATCHES ANY OCCURRENCE of its event. That is
     * the honest reading of "watch for this event" and it is safe here only
     * because the conditions are not individually switchable — see migration
     * 2055 on why watch_source_field has no `enabled` column. If one is ever
     * added, an all-disabled source must NOT silently widen to fire on
     * everything.
     *
     * Matching is against the field's resolved DISPLAY name ("Unlock",
     * "Biometric") so a stored condition reads like every other watch source
     * ("Open", "Motion"), falling back to the raw value when the catalog has no
     * name for it — a numeric field like UserIndex has no display and is
     * compared as the number it is.
     *
     * @param {object[]} conditions - watch_source_field rows for one source
     * @param {object[]} fields     - resolved payload fields
     * @returns {boolean}
     */
    _eventFieldsMatch(conditions, fields) {
        if (conditions.length === 0) return true;

        const byField = new Map();
        for (const c of conditions) {
            if (!byField.has(c.field_id)) byField.set(c.field_id, []);
            byField.get(c.field_id).push(c);
        }

        for (const [field_id, orSet] of byField) {
            const field = fields.find(f => f.field_id === Number(field_id));
            // A condition on a field the device did not send can never be met.
            // Optional fields are omitted from the payload entirely, so this is
            // a real case, not a defensive one — and failing closed is the only
            // safe reading when the condition exists to EXCLUDE something.
            if (!field) return false;

            const value = field.display ?? field.value;
            if (!orSet.some(c => this._checkCondition(c, value))) return false;
        }
        return true;
    }

    /**
     * Write the audit row and run an event source's Run — matched, and the
     * watch's modifiers passed, by evaluateClusterEvent.
     */
    async _fireEventSource(watch, source, conditions, cluster_cid, fields, event_name, cluster_event_log_id) {
        // The event's own summary, so the audit row says WHAT fired rather than
        // just naming the event: "LockOperation (Unlock, Biometric)".
        const matched = this._eventSummary(conditions, fields);

        const watch_event_id = this._recordWatchFire(watch, {
            // Parented to the cluster_event row when there is one, so the
            // timeline reads unlock → watch → routine. There is not always one:
            // firing does not require log_changes.
            parent_event_id: cluster_event_log_id,
            source:          'device',
            target_cid:      source.target_cid,
            new_value:       matched ? `${event_name} (${matched})` : event_name,
            metadata:        { event_name },
        });

        // A cluster event has a real device behind it, so the full context
        // builder applies — {device_name} and {location} name the lock, exactly
        // as they would for an attribute change.
        const context = await this._buildContext(watch, watch_event_id, { cid: cluster_cid, value: event_name });

        await this._fireActions(watch, source.source_cid, context, count =>
            `Watch "${watch.name}" fired ${count} action(s) on ${event_name}${matched ? ` (${matched})` : ''}`);
    }

    /**
     * The matched fields, rendered for a log line: "Unlock, Biometric".
     * Only the fields the source actually asked about — the rest of the payload
     * is in the cluster_event row and repeating it here says nothing.
     */
    _eventSummary(conditions, fields) {
        const asked = new Set(conditions.map(c => Number(c.field_id)));
        return fields
            .filter(f => asked.has(f.field_id))
            .map(f => f.display ?? f.value)
            .join(', ');
    }

    // ========================================================================
    // FINDING WATCHES — the watches with a source on what happened
    // ========================================================================
    // Every way in asks the same two things: which watches have a source on
    // this, and — for a group — which member readings a source covers.

    /**
     * The watches with a source on the changed attribute — itself, or a group
     * it is a member of — each with ALL its sources, so _evaluateSources can
     * apply the ANY/ALL/EACH rule against current state. Not a band source:
     * its reading changing is the Range's to judge.
     *
     * @param {string} attribute_cid
     * @returns {Promise<Array<{watch: object, sources: object[]}>>}
     */
    async _findCandidateWatches(attribute_cid) {
        const targets = this._targetsOf(attribute_cid);
        return this._watchesWithSource(
            `COALESCE(target_type, '') <> 'band' AND target_cid IN (${targets.map(() => '?').join(', ')})`,
            targets);
    }

    /**
     * The target_cids a source on this reading can carry: the reading itself,
     * and "Group.<uuid>:<attr>" for every group its cluster is in.
     */
    _targetsOf(value_cid) {
        const targets = [value_cid];
        const { cluster_cid, attribute_id } = parseId(value_cid);
        if (cluster_cid && attribute_id != null) {
            for (const g of this.app.Group.getGroupsContaining(cluster_cid)) {
                targets.push(withAttrSuffix(g.cluster_group_cid, attribute_id));
            }
        }
        return targets;
    }

    /**
     * The enabled, non-broken watches with an enabled source matching `where`
     * (a condition on watch_source), each with all its sources.
     */
    async _watchesWithSource(where, args = []) {
        const rows = await this.app.Database.all(
            `SELECT DISTINCT watch_cid FROM watch_source WHERE enabled = 1 AND ${where}`, args);
        return this._loadWatchSources(rows.map(r => r.watch_cid));
    }

    /**
     * Enabled, non-broken watches among `cidList`, each with ALL its enabled
     * sources — the ones that did not just change are what ALL logic asks.
     *
     * @param {string[]} cidList
     * @returns {Promise<Array<{watch: object, sources: object[]}>>}
     */
    async _loadWatchSources(cidList) {
        if (cidList.length === 0) return [];
        const placeholders = cidList.map(() => '?').join(', ');

        const rows = await this.app.Database.all(
            `SELECT t.watch_cid, t.name, t.enabled, t.is_dangling, t.source_logic,
                    ts.source_cid          AS src_source_cid,
                    ts.target_cid          AS src_target_cid,
                    ts.target_type         AS src_target_type,
                    ts.internal_value      AS src_internal_value,
                    ts.enabled             AS src_enabled,
                    ts.evaluation_order    AS src_evaluation_order,
                    ts.comparison_operator AS src_comparison_operator,
                    ts.threshold_value     AS src_threshold_value,
                    ts.range_cid           AS src_range_cid,
                    ts.held_seconds        AS src_held_seconds,
                    ts.fire_mode                  AS src_fire_mode,
                    ts.recurring_interval_minutes AS src_recurring_interval_minutes,
                    ts.max_repeats                AS src_max_repeats
             FROM watch t
             JOIN watch_source ts ON ts.watch_cid = t.watch_cid
             WHERE t.watch_cid IN (${placeholders})
               AND t.enabled   = 1
               AND t.is_dangling = 0
               AND ts.enabled  = 1
             ORDER BY t.watch_cid, ts.evaluation_order`,
            cidList
        );

        // Group rows into { watch, sources[] } pairs
        const watchMap = new Map();
        for (const row of rows) {
            if (!watchMap.has(row.watch_cid)) {
                watchMap.set(row.watch_cid, {
                    watch: {
                        watch_cid:  row.watch_cid,
                        name:         row.name,
                        enabled:      row.enabled,
                        is_dangling:  row.is_dangling,
                        source_logic: row.source_logic ?? 'or',
                    },
                    sources: [],
                });
            }
            watchMap.get(row.watch_cid).sources.push({
                source_cid:                 row.src_source_cid,
                target_cid:                 row.src_target_cid,
                target_type:                row.src_target_type,
                internal_value:             row.src_internal_value,
                enabled:                    row.src_enabled,
                evaluation_order:           row.src_evaluation_order,
                comparison_operator:        row.src_comparison_operator ?? 'eq',
                threshold_value:            row.src_threshold_value ?? null,
                range_cid:                  row.src_range_cid ?? null,
                held_seconds:               row.src_held_seconds ?? null,
                fire_mode:                  row.src_fire_mode ?? 'change',
                recurring_interval_minutes: row.src_recurring_interval_minutes ?? null,
                max_repeats:                row.src_max_repeats                ?? null,
            });
        }

        return [...watchMap.values()];
    }

    /** The readings a source covers: its own, or each member's of a group (App.Group). */
    _readingsOf(source) {
        return this.app.Group.memberReadings(source.target_cid) ?? [source.target_cid];
    }

    // ========================================================================
    // THE FIRING RULE — ANY / ALL / EACH, one rule for every way in
    // ========================================================================

    /**
     * Evaluate a watch's CHANGE sources for the given attribute change, using
     * the watch's source_logic, and return the sources that fired (each one's
     * own run-list is what runs) — empty when none did.
     *
     * ANY  ('or')   — the first matching change source with a rising edge
     *                 (condition became true this change). One Run, so one fire.
     *
     * ALL  ('and')  — as ANY, but only when every other change source is
     *                 satisfied now — including one this same change touched
     *                 without making it rise.
     *
     * EACH ('each') — EVERY matching source with a rising edge: each When is
     *                 its own pair with its own Run.
     *
     * @param {object}   watch        - Watch row with source_logic field
     * @param {object[]} sources        - the watch's CHANGE-mode sources
     * @param {string}   attribute_cid  - The attribute that just changed
     * @param {*}        old_value      - Previous attribute value
     * @param {*}        new_value      - Current attribute value
     * @returns {object[]} the firing sources
     */
    _evaluateSources(watch, sources, attribute_cid, old_value, new_value) {
        const changedSources = sources.filter(s => this._sourceMatchesAttribute(s, attribute_cid));
        // A held source never fires on the edge itself: its countdown does.
        const rising = changedSources.filter(s => !this._isHeld(s) && this._isRisingEdge(s, old_value, new_value));
        return this._pickFiring(watch, sources, rising);
    }

    /**
     * The source_logic rule, given which of a watch's sources just rose. One
     * rule for an attribute change, a band change and a held time.
     *
     * ★ UNDER ALL, EVERY SOURCE BUT THE ONES THAT ROSE IS ASKED — not every
     * source the change left alone. A source the same change touched without
     * making it rise ("Door X is Closed", when Door X opening made its group's
     * "is Open" rise) is false now, and skipping it fired the watch anyway.
     * State is committed before any of this runs, so asking it live is right.
     */
    _pickFiring(watch, sources, rising) {
        const logic = watch.source_logic ?? 'or';
        if (rising.length === 0) return [];

        if (logic === 'each') return rising;

        if (logic === 'or') return [rising[0]];

        if (logic === 'and') {
            const allMet = sources.filter(s => !rising.includes(s)).every(s => this._isSatisfiedNow(s));
            return allMet ? [rising[0]] : [];
        }

        log(this.app, 'WARN', 'Watch', `Unknown source_logic "${logic}" on watch "${watch.name}" — treating as or`);
        return [rising[0]];
    }

    /**
     * With `source` as the one that rose, does the rest of the watch let it
     * fire — every other When, under ALL? For a time coming due (a held state,
     * a reminder) rather than a change: the source_logic rule, with nothing
     * else rising.
     */
    _restAllows(watch, sources, source) {
        return this._pickFiring(watch, sources.filter(s => s.fire_mode === 'change'), [source]).length > 0;
    }

    /**
     * Returns true only when the condition transitions from false → true.
     * Never fires on first report (old_value null) to avoid spurious watches
     * on device reconnect.
     *
     * @param {object} source     - watch_source row
     * @param {*}      old_value  - Previous attribute value
     * @param {*}      new_value  - Current attribute value
     * @returns {boolean}
     */
    _isRisingEdge(source, old_value, new_value) {
        if (old_value === null || old_value === undefined) return false;
        return !this._checkCondition(source, old_value) && this._checkCondition(source, new_value);
    }

    /**
     * Whether a changed attribute affects a given source.
     * A cluster source matches when its target_cid equals the attribute_cid.
     * A group source ("group_cid:attribute_id") matches when the attribute_id
     * lines up and the group contains the fired cluster.
     *
     * @param {object} source        - watch_source row
     * @param {string} attribute_cid - The attribute that just changed (depth 6)
     * @returns {boolean}
     */
    _sourceMatchesAttribute(source, attribute_cid) {
        const type = source.target_type ?? 'cluster';
        if (type !== 'cluster' && type !== 'group') return false;
        return this._readingsOf(source).includes(attribute_cid);
    }

    /**
     * Check whether a single value satisfies a source's condition.
     *
     * Supports operators: eq, gt, gte, lt, lte, between, outside.
     * For between/outside, internal_value is the lower bound and
     * threshold_value is the upper bound (both inclusive for between).
     *
     * @param {object} source - watch_source row with comparison_operator,
     *                          internal_value, threshold_value
     * @param {*}      value  - Value to test
     * @returns {boolean}
     */
    _checkCondition(source, value) {
        const op = source.comparison_operator ?? 'eq';
        if (!COMPARISON_OPERATORS.has(op)) {
            log(this.app, 'WARN', 'Watch',
                `Unknown comparison_operator "${op}" on source ${source.target_cid} — returning false`);
            return false;
        }
        // The comparison itself lives in shared/Severity.js because condition
        // rules ask the identical question of the identical column names. Two
        // copies would be two chances to disagree about what `between` includes.
        return matchesCondition(source, value);
    }

    /**
     * Is this source's condition true RIGHT NOW? Used by ALL logic to check
     * every source but the ones that just rose.
     *
     * ★★ UNKNOWN IS NOT SATISFIED. This read the raw index, so an AND sibling
     * whose sensor had gone offline kept passing on the last value it reported
     * — "the door is closed" from a sensor dead for a week. It now goes through
     * DeviceService.readConditionValues, the same fail-closed reader the safety
     * interlocks use, so offline, out of service and never reported all fail.
     *
     * ★ A GROUP IS SATISFIED WHEN ANY MEMBER IS. It used members[0] as a
     * representative, so which member decided depended on sort order. "Any"
     * is what a group source already means on a watch: it fires when any
     * member changes.
     *
     * @param {object} source - watch_source row
     * @returns {boolean}
     */
    _isSatisfiedNow(source) {
        // An event is a moment, not a value: nothing about it is true "now".
        if (source.target_type === 'event') return false;
        if (this._isHeld(source)) {
            return this._readingsOf(source).some(member_cid => this._heldNow(source, member_cid));
        }
        if (source.target_type === 'band') {
            return this._readingsOf(source).some(value_cid => this._bandAnswersNow(source, value_cid));
        }
        return this.app.DeviceService.readConditionValues(source.target_cid, source.target_type)
            .some(reading => 'value' in reading && this._checkCondition(source, reading.value));
    }

    // ========================================================================
    // MODIFIERS
    // ========================================================================

    /**
     * Every modifier ROW a watch owns, in storage order, flags included.
     *
     * The single place that knows watch_mod's shape. One row holds ONE
     * referenced cid — the table's primary key (watch_cid, modifier, ref_cid)
     * has always said so — and since 0029 it also carries `enabled`.
     *
     * Private because a raw row list is the wrong thing for every caller: what
     * they actually want is one of the two questions below, and which one they
     * want is never a detail to leave to a boolean argument.
     *
     * @param {string} watch_cid
     * @param {object} [db] - transaction to read inside, when there is one
     * @returns {Promise<Array<{modifier: string, ref_cid: string, enabled: number}>>}
     */
    async _readModRows(watch_cid, db = this.app.Database) {
        return await db.all(
            `SELECT modifier, ref_cid, enabled FROM watch_mod
              WHERE watch_cid = ? ORDER BY modifier, ref_cid`,
            [watch_cid]
        );
    }

    /**
     * The modifiers that are IN FORCE, grouped by type — what the watch is
     * actually constrained by right now. Switched-off rows are absent, not
     * merely marked, so no caller can forget to check the flag.
     *
     * Grouping is what turns rows back into the OR-set a modifier check takes.
     *
     * ★ Note what falls out when the LAST enabled row of a type goes: the type
     * disappears from the map entirely, so evaluateModifiers never asks about
     * it and the watch becomes unconstrained by mode. That is the intended
     * reading of "switch the mode modifier off" — suspend the constraint — and
     * it is deliberately the same end state as deleting the rows would produce.
     * The difference is that this one is visible and reversible: the rows are
     * still there, the editor still shows them (parked), and the System Monitor
     * counts them. 0029's header has the long version of why that difference
     * matters — an empty mode set reads as "fires in every mode", and a user
     * must be able to see that they caused it.
     *
     * @param {string} watch_cid
     * @param {object} [db] - transaction to read inside, when there is one
     * @returns {Promise<Map<string, string[]>>} modifier type → the cids it names
     */
    async readMods(watch_cid, db = this.app.Database) {
        const rows = await this._readModRows(watch_cid, db);

        const Mods = new Map();
        for (const row of rows) {
            if (!isEnabled(row.enabled)) continue;
            if (!Mods.has(row.modifier)) Mods.set(row.modifier, []);
            Mods.get(row.modifier).push(row.ref_cid);
        }
        return Mods;
    }

    /**
     * Every modifier row INCLUDING the switched-off ones, grouped by type with
     * each entry's flag intact — what an editor needs to render a parked
     * modifier as parked rather than as gone.
     *
     * Only the client projection wants this. Evaluation and auto-naming both
     * want readMods(): a modifier that is switched off constrains nothing, so
     * a name derived from it would describe a rule the watch is not following.
     *
     * @param {string} watch_cid
     * @returns {Promise<Map<string, Array<{ref_cid: string, enabled: number}>>>}
     */
    async readAllMods(watch_cid) {
        const rows = await this._readModRows(watch_cid);

        const Mods = new Map();
        for (const row of rows) {
            if (!Mods.has(row.modifier)) Mods.set(row.modifier, []);
            Mods.get(row.modifier).push({ ref_cid: row.ref_cid, enabled: row.enabled });
        }
        return Mods;
    }

    /**
     * Evaluate every modifier a watch owns.
     * All modifier types must pass (AND logic between types).
     * Within a single type, OR logic applies (any entry passing is sufficient).
     *
     * Both halves of that come from the grouping: the AND is the loop over
     * types, the OR is inside each check. Iterating raw rows instead would
     * silently AND the entries of a single type together — four mode rows
     * would demand four simultaneously-active modes, and the watch could never
     * fire.
     *
     * Supported modifier types:
     *   'mode'           — active mode must be one of the listed mode cids/names
     *   'schedule_allow' — now must be inside one of the listed Allow schedules
     *
     * Every type names a record by cid, which is what lets ONE registry entry
     * police the whole column. A future modifier that needs more than a cid to
     * express itself — "state of another device" needs an endpoint, an
     * attribute and a value — belongs in its own storage, not smuggled into
     * this one as JSON. There was such a type here ('endpoint_state'); nothing
     * could ever create one, and its second payload shape is what kept the
     * column invisible to the boot audit. Migration 0024 removed it.
     *
     * Unknown modifier types log a warning but do NOT block the watch,
     * keeping the system forward-compatible as new types are added.
     *
     * @param {string} watch_cid
     * @returns {Promise<{modifier: string, cids: string[]}|null>} the first that
     *          does not pass; null if all do (or none exist)
     */
    async _blockingModifier(watch_cid) {
        const Mods = await this.readMods(watch_cid);

        for (const [modifier, cids] of Mods) {
            let passed = false;

            switch (modifier) {
                case 'mode':
                    passed = await this._checkModeMod(cids);
                    break;

                case 'schedule_allow':
                    passed = await this._checkScheduleAllowMod(cids);
                    break;

                default:
                    log(this.app, 'WARN', 'Watch',
                        `Unknown modifier type: "${modifier}" on watch ${watch_cid} — ignoring`);
                    passed = true;  // Unknown types don't block — forward-compatible
            }

            if (!passed) return { modifier, cids };
        }

        return null;
    }

    // ========== Individual modifier checks ==================================

    /**
     * Mode modifier: pass if the active mode is one of the listed modes.
     * OR logic — any listed mode being active is sufficient. By cid alone, as
     * a routine's mode If compares: a name would stop matching on a rename,
     * and migration 5014 pointed the last rows holding one at their cid.
     *
     * @param {string[]} mode_cids
     * @returns {Promise<boolean>}
     */
    async _checkModeMod(mode_cids) {
        const activeMode = await this.app.Mode?.getActiveMode();

        if (!activeMode) return false;  // Mode modifier present but none is active

        return mode_cids.includes(activeMode.mode_cid);
    }

    /**
     * Allow-schedule modifier: pass if the current time is inside at least one
     * of the referenced Allow schedules. OR logic — any listed Allow schedule
     * being active is sufficient.
     *
     * The rule itself is ScheduleAllow.anyActive(), because a routine gates on
     * Allow schedules too (migration 2079) and the two must never drift.
     *
     * @param {string[]} scheduleAllowCids
     * @returns {Promise<boolean>}
     */
    async _checkScheduleAllowMod(scheduleAllowCids) {
        return await this.app.ScheduleAllow?.anyActive(scheduleAllowCids) ?? false;
    }

    // ========================================================================
    // CONTEXT — what a fire hands its routines
    // ========================================================================

    /**
     * Build the execution context that flows through the full routine chain —
     * the one builder for every way a watch fires. Routine.buildDefaultContext()
     * is the hand-run's.
     *
     * Context shape:
     *   routine_cid          — populated by Routine as it executes each one
     *   origin               — origin actor, recorded as initiated_by
     *   run_by               — watch_cid that fired
     *   source_cluster_cid   — the cluster whose attribute change matched
     *   source_attribute_id  — the specific attribute that changed
     *   source_value         — the value that matched the watch, printed
     *   subjects             — [{ device_name, service_name, location }] of what fired
     *   source_group_cid     — group_cid if fired via a group source, else null
     *   source_group_name    — display name of the group, else null
     *   depth                — recursion counter, starts at 0
     *   started_at           — ISO timestamp for log correlation
     *   parent_event_id      — the watch's own audit row
     *
     * @param {object} watch
     * @param {string} parent_event_id  the `watch` row _recordWatchFire wrote
     * @param {object} [opts]
     * @param {string} [opts.cid]       what fired: an attribute, a calculated
     *        reading, or a cluster for an event. None for a Do moment, which
     *        has no device behind it and acts through groups, not '@watch'.
     * @param {*}      [opts.value]     the value that matched
     * @param {string} [opts.source_group_cid]  the group, when fired through one
     * @param {string} [opts.origin]    ORIGIN.WATCH, or SCHEDULE_DO for a Do
     * @returns {Promise<object>}
     */
    async _buildContext(watch, parent_event_id, { cid = null, value = null, source_group_cid = null,
                                                  user_initiated = 0, user_initiated_at = null,
                                                  origin = ORIGIN.WATCH } = {}) {
        const { cluster_cid, endpoint_cid, attribute_id } = cid ? parseId(cid) : {};

        // The names every alert, email, spoken line and push notification
        // quotes — {device_name}, {service_name}, {location} — read ONCE here
        // as one subject (see fillTemplate). A calculated reading has no
        // endpoint: nameParts names it through whatever hosts it.
        let Subject_ = null;
        if (cid) {
            try {
                Subject_ = await this.app.Device.nameParts(endpoint_cid ?? cid);
            } catch { /* names render blank; the run still goes ahead */ }
        }

        return {
            routine_cid:         null,             // set by Routine as each one runs
            origin,
            run_by:              watch.watch_cid,
            source_cluster_cid:  cluster_cid ?? null,
            // A cluster EVENT is addressed at the cluster, so there is no
            // attribute in the cid — null says that, where String(undefined)
            // would have put the word "undefined" into every alert template.
            source_attribute_id: attribute_id == null ? null : String(attribute_id),
            // Printed, not raw: this reaches a person only as text.
            source_value:        cid ? (this.app.ValueResolver?.displayAt(cid, value) ?? value) : null,
            subjects:            Subject_ ? [Subject_] : [],
            source_group_cid,
            source_group_name:   source_group_cid ? (this.app.Group.getGroup(source_group_cid)?.name ?? null) : null,
            depth:               0,
            started_at:          new Date().toISOString(),
            user_initiated,
            user_initiated_at,
            parent_event_id,
        };
    }

    /** {duration_seconds} and {duration} (in words) for a stay that began at `since` (ms). */
    _durationTokens(since) {
        const duration_seconds = since != null ? Math.max(0, Math.round((Date.now() - since) / 1000)) : null;
        return { duration_seconds, duration: duration_seconds != null ? formatDurationWords(duration_seconds) : null };
    }

    /**
     * The group_cid a source targets, or null for a direct cluster source.
     * A group source's target_cid is "group_cid:attribute_id" (see baseCid).
     *
     * @param {object} source - watch_source row
     * @returns {string|null}
     */
    _sourceGroupCid(source) {
        if (source.target_type === 'group') return baseCid(source.target_cid);
        // A band source on a group's reading ("Group.<uuid>:<attr>").
        if (source.target_type === 'band' && attrSuffixOf(source.target_cid) != null) return baseCid(source.target_cid);
        return null;
    }

    // ========================================================================
    // THE FIRE TAIL — one gate, one audit row, one dispatch
    // ========================================================================
    // Every way a watch can fire ends the same three steps: ask the modifiers,
    // write the `watch` audit row, run the run-list. There are six ways in —
    // an attribute change, a band change, a held time, a reminder, a Do
    // moment, a cluster event — and each one had its own copy of all three.
    //
    // ★★ THE GATE IS THE REASON THIS IS FACTORED OUT. A modifier is only as
    // wide as the dispatch path it sits on: a gate added to three of four
    // entries applies to three quarters of the product and reports nothing
    // about the quarter it missed. Mode and Allow already ride here, and the
    // next one does too, because there is one place to add it.
    //
    // ⚠ NOT FUSED INTO A SINGLE CALL, deliberately. A reminder re-arms its
    // countdown whether or not the modifiers passed, and the attribute path
    // can detach its actions; a single _fire() would have to grow a flag for
    // each. Three small steps compose; one big one only accumulates parameters.

    /**
     * The modifier gate. False means this occurrence does not run.
     *
     * @param {object} watch
     * @param {string} subject  what is being gated ('Watch', 'Reminder on')
     * @param {string} skipped  what not running is called, for the log line
     */
    async _modifiersPass(watch, subject, skipped) {
        const Blocked_ = await this._blockingModifier(watch.watch_cid);
        if (!Blocked_) return true;
        if (isDebug()) {
            const cids = Blocked_.cids.join(', ');
            const why  = Blocked_.modifier === 'mode'
                ? `the mode is ${(await this.app.Mode?.getActiveMode())?.name ?? 'none'}, and it needs ${cids}`
                : `it is outside ${cids}`;
            log(this.app, 'DEBUG', 'Watch', `${subject} "${watch.name}" — ${why}; ${skipped}`);
        }
        return false;
    }

    /** Which When held back a watch this change touched, for the debug log. */
    _whyNot(sources, attribute_cid, old_value, new_value) {
        const wants = s => `${s.target_cid} ${s.comparison_operator ?? 'eq'} ${s.internal_value}`
            + (s.threshold_value != null ? `..${s.threshold_value}` : '');
        const Rose_ = [];
        const whys  = [];
        for (const source of sources.filter(s => this._sourceMatchesAttribute(s, attribute_cid))) {
            if (this._isHeld(source))                              whys.push(`${wants(source)} counts its time first`);
            else if (this._isRisingEdge(source, old_value, new_value)) Rose_.push(source);
            else if (old_value == null)                            whys.push(`${attribute_cid} had no value before ${new_value}`);
            else if (this._checkCondition(source, new_value))      whys.push(`${wants(source)} was already met at ${old_value}`);
            else                                                   whys.push(`${wants(source)} is not met by ${new_value}`);
        }
        // One rose, so it was the others that were asked (ALL).
        if (Rose_.length > 0) {
            whys.length = 0;
            for (const s of sources) if (!Rose_.includes(s) && !this._isSatisfiedNow(s)) whys.push(`${wants(s)} is not met now`);
        }
        return whys.join('; ') || 'none of its Whens is about this';
    }

    /**
     * Write the `watch` audit row and return its event_id, which every caller
     * then hangs its context's parent_event_id on so the timeline reads
     * change → watch → routine.
     *
     * initiated_by defaults to ORIGIN.WATCH; a Do source overrides it with
     * SCHEDULE_DO so the log shows the schedule icon on the resulting device
     * changes (an autonomous origin — see UserOverride._AUTONOMOUS_ORIGINS).
     */
    _recordWatchFire(watch, { parent_event_id = null, source, target_cid, new_value,
                              initiated_by = ORIGIN.WATCH, metadata = {} }) {
        const watch_event_id = buildCid(ENTITY.EVENT);
        this.app.EventLog.record({
            event_id:   watch_event_id,
            parent_event_id,
            event_type: LOG_EVENT.WATCH,
            source,
            target_cid,
            new_value,
            initiated_by,
            metadata:   { watch_name: watch.name, ...metadata },
        });
        return watch_event_id;
    }

    /**
     * Run a source's run-list and say so.
     *
     * @param {object}   watch
     * @param {string}   source_cid
     * @param {object}   context
     * @param {Function} describe  count → the INFO line
     * @param {boolean}  [detach]  start the routines without awaiting them, so
     *        the caller (and the per-attribute FIFO above it) is not held across
     *        slow device commands. The watch has already fired either way; only
     *        the action count arrives late.
     */
    async _fireActions(watch, source_cid, context, describe, detach = false) {
        if (detach) {
            this._runActions(source_cid, context)
                .then(count => log(this.app, 'INFO', 'Watch', describe(count)))
                .catch(err => log(this.app, 'ERROR', 'Watch',
                    `Watch "${watch.name}" actions failed: ${err?.message ?? err}`));
            return;
        }
        const count = await this._runActions(source_cid, context);
        log(this.app, 'INFO', 'Watch', describe(count));
    }

    /**
     * Run the firing source's routines, in the single order the user
     * arranged them — the rows it owns (owner_cid = source_cid). Dispatch
     * lives on Routine.runActions so watches and modes share one execution
     * path.
     *
     * ★ THE SOURCE THAT FIRED OWNS THE RUN (3009). There is no watch-level
     * list to fall back to: each When carries its own Run, and a watch whose
     * Whens must all be true carries its one Run on every source — so
     * whichever source completed the set runs the same list.
     *
     * @returns {Promise<number>} number of actions run
     */
    async _runActions(source_cid, context) {
        return await this.app.Routine.runActions(source_cid, '', context);
    }

    // ========================================================================
    // REMINDERS — "remind every N minutes while it stays"
    // ========================================================================
    // A band or held source may remind while it stays — every N minutes, at
    // most max_repeats fires in all — armed per source and per member reading
    // once it has fired. A band move the source no longer answers ends them
    // (Timer.pruneReminders), and so does the reading going offline, which is
    // no band; a held state ending does the same (_armHeld). A restart or a
    // return from offline resumes them without firing (resumeReminders for a
    // band, refreshHeld for a held state): "remind every 5 minutes" must not go
    // quiet because the server restarted with the garage still open. The count
    // starts over then — what fired before is not known.

    /**
     * Arm the next reminder: the source reminds, the cap is not reached, and
     * it still answers — its band, or its state held long enough. max_repeats
     * is the TOTAL fires allowed while it stays (counting the first); null =
     * unlimited.
     *
     * @param {number} fire_count  the fire this follows — 0 for the first
     */
    _armReminder(watch, source, value_cid, fire_count, band_previous) {
        const minutes = Number(source.recurring_interval_minutes) || 0;
        if (minutes <= 0) return;
        const next = fire_count + 1;
        if (source.max_repeats != null && next >= source.max_repeats) return;
        if (!this._answersNow(source, value_cid)) return;
        this.app.Timer?.startReminder(watch.watch_cid, source.source_cid, value_cid, minutes * 60,
            () => this._remind(watch.watch_cid, source.source_cid, value_cid, next, band_previous),
            () => this._answersNow(source, value_cid));
    }

    /**
     * A reminder came due. ★ THE WATCH IS READ AGAIN, as on a held time: it
     * may have been switched off, edited or flagged broken since it was armed.
     * The source is asked live — one that no longer answers ends its reminders
     * here, because not every way a condition ends prunes them (switching a
     * device out of service tells nothing). Otherwise the next is armed FIRST,
     * then this one runs if the rest of the watch lets it: every other When
     * under ALL, and the modifiers. A blocked cycle has already re-armed — the
     * source still answers; this occurrence just did not run.
     */
    async _remind(watch_cid, source_cid, value_cid, fire_count, band_previous) {
        try {
            const [Loaded_] = await this._loadWatchSources([watch_cid]);
            const source    = Loaded_?.sources.find(s => s.source_cid === source_cid);
            if (!source || !this._answersNow(source, value_cid)) return;
            const { watch, sources } = Loaded_;
            this._armReminder(watch, source, value_cid, fire_count, band_previous);
            if (!this._restAllows(watch, sources, source)) {
                log(this.app, 'DEBUG', 'Watch',
                    `Reminder on "${watch.name}" — its other Whens are not met, skipping this cycle`);
                return;
            }
            if (!await this._modifiersPass(watch, 'Reminder on', 'skipping routines this cycle')) return;
            if (this._isHeld(source)) await this._fireHeldSource(watch, source, value_cid, { reminder: fire_count });
            else await this._fireBandSource(watch, source, value_cid, { band_previous, reminder: fire_count });
        } catch (err) {
            log(this.app, 'ERROR', 'Watch', `Reminder for ${source_cid} on ${value_cid} failed`, err);
        }
    }

    /** Does a reminding source still answer — its band, or its state held long enough? */
    _answersNow(source, value_cid) {
        return this._isHeld(source) ? this._heldNow(source, value_cid) : this._bandAnswersNow(source, value_cid);
    }

    /**
     * The reading was put in its band again after a restart or a return from
     * offline: every source that reminds, and whose band it is still in, gets
     * its next reminder — without firing now. One already armed (a late
     * crossing that fired) is left alone, and so is one whose watch would not
     * fire now: an ALL watch whose other Whens do not hold never fired for
     * this stay, and its first reminder would have read as if it had.
     */
    async resumeReminders(value_cid) {
        const Band_ = this.app.Range?.bandNow(value_cid);
        if (!Band_) return;
        const candidates = await this._findBandWatches(value_cid, Band_.range_cid);
        for (const { watch, sources } of candidates) {
            for (const source of sources) {
                if (source.target_type !== 'band' || !source.recurring_interval_minutes) continue;
                if (!this._readingsOf(source).includes(value_cid)) continue;
                if (this.app.Timer?.hasReminder(watch.watch_cid, source.source_cid, value_cid)) continue;
                if (!this._restAllows(watch, sources, source)) continue;
                this._armReminder(watch, source, value_cid, 0, null);
            }
        }
    }

    // ========================================================================
    // OWED — a state When that came due while the gate was shut
    // ========================================================================
    // "Garage open for 30 minutes, only at night": opened at 20:00, it comes
    // due at 20:30 with the Allow shut. An INSTANT outside the gate is simply
    // skipped — motion at 8:30 does not turn the porch light on at 9:00 — but
    // a STATE is still true when the gate opens, and "tell me if it's open at
    // night" means telling at 21:00. So a held or band When that came due and
    // was stopped ONLY by the modifiers is owed: it fires once, as its first
    // fire, when the gate opens while its state still holds, and its reminders
    // start from there (user decision, 2026-11-24).
    //
    // ★ ASKED AGAIN WHEN THE GATE CAN CHANGE, never on a poll: after a mode
    // switch (Mode), at the next opening of an Allow the watch names (a
    // countdown, ScheduleAllow.nextOpening), and when an Allow is edited or
    // the clock's inputs move (App.rearmClockDriven) — gateMayHaveOpened().
    //
    // Let go, unfired, when its state ends, its band moves to one it does not
    // answer, its other Whens under ALL stop holding, or the watch is saved,
    // switched or deleted (a save never fires a time already passed). Memory
    // only: after a restart a held one is owed again through refreshHeld; a
    // band one is not — boot is silent for bands — and resumes its reminders.

    /**
     * Owe a state When its first fire.
     *
     * @param {object} fire  what the fire will need: a held stay's `since`, a
     *        band's `parent_event_id` and `band_previous`
     */
    async _owe(watch, source, member_cid, fire) {
        const key = `${source.source_cid}|${member_cid}`;
        this.OWED.set(key, { watch_cid: watch.watch_cid, source, member_cid, fire });
        log(this.app, 'INFO', 'Watch',
            `Watch "${watch.name}" came due while its modifiers were not met — owed until they are`,
            { member_cid });
        await this._timeOwed(key);
    }

    /** Arm an owed When's countdown to the next opening of an Allow its watch names, if any. */
    async _timeOwed(key) {
        const Owed_ = this.OWED.get(key);
        if (!Owed_) return;
        this.app.Timer?.cancelCountdown(_owedCountdownKey(key));
        const allow_cids = (await this.readMods(Owed_.watch_cid)).get('schedule_allow') ?? [];
        const at = await this.app.ScheduleAllow?.nextOpening(allow_cids);
        if (at) this.app.Timer?.startCountdown(_owedCountdownKey(key), at, () => this._payOwed(key));
    }

    /**
     * Something a gate reads may have changed — the mode, an Allow, the clock's
     * inputs: every owed When is asked again, and one still shut out waits for
     * its next opening.
     */
    async gateMayHaveOpened() {
        for (const key of [...this.OWED.keys()]) await this._payOwed(key);
    }

    /**
     * Ask one owed When again: the watch read afresh, its state asked live, the
     * rest of the watch and then the modifiers. Fires as the first fire would
     * have — reminders armed first, as on a band — and is owed no more.
     */
    async _payOwed(key) {
        const Owed_ = this.OWED.get(key);
        if (!Owed_) return;
        try {
            const [Loaded_] = await this._loadWatchSources([Owed_.watch_cid]);
            const source    = Loaded_?.sources.find(s => s.source_cid === Owed_.source.source_cid);
            const held      = !!source && this._isHeld(source);
            // A held When is owed for ONE stay: the one timed from this start.
            const sameStay  = !held || this.HELD.get(key)?.since === Owed_.fire.since;
            if (!source || !sameStay || !this._answersNow(source, Owed_.member_cid)
                || !this._restAllows(Loaded_.watch, Loaded_.sources, source)) {
                this._dropOwed(key);
                return;
            }
            if (await this._blockingModifier(Owed_.watch_cid)) {
                await this._timeOwed(key);
                return;
            }

            this._dropOwed(key);
            const { watch } = Loaded_;
            log(this.app, 'INFO', 'Watch',
                `Watch "${watch.name}" — its modifiers are met now and the When it owed still holds`,
                { member_cid: Owed_.member_cid });
            this._armReminder(watch, source, Owed_.member_cid, 0, Owed_.fire.band_previous ?? null);
            if (held) {
                await this._fireHeldSource(watch, source, Owed_.member_cid, { late: true });
            } else {
                await this._fireBandSource(watch, source, Owed_.member_cid, {
                    parent_event_id: Owed_.fire.parent_event_id ?? null,
                    band_previous:   Owed_.fire.band_previous ?? null,
                });
            }
        } catch (err) {
            log(this.app, 'ERROR', 'Watch', `Owed When ${key} failed`, err);
        }
    }

    _dropOwed(key) {
        if (!this.OWED.delete(key)) return;
        this.app.Timer?.cancelCountdown(_owedCountdownKey(key));
    }

    _dropOwedForWatch(watch_cid) {
        for (const [key, Owed_] of [...this.OWED]) if (Owed_.watch_cid === watch_cid) this._dropOwed(key);
    }

    /** A reading's band moved: an owed When its band no longer answers is let go. */
    _pruneOwed(member_cid) {
        for (const [key, Owed_] of [...this.OWED]) {
            if (Owed_.member_cid === member_cid && !this._answersNow(Owed_.source, member_cid)) {
                this._dropOwed(key);
            }
        }
    }

    // ========================================================================
    // WHEN A WATCH CHANGES
    // ========================================================================

    /**
     * A watch was created, saved, switched on or off, or deleted: everything
     * armed for it is dropped and armed again from what is stored now. Its
     * reminders end — they re-arm on the next band entered or state held,
     * with the fresh config — and its Do moments and held Whens are timed
     * afresh (a deleted watch arms nothing). What it owed is let go, unfired,
     * as a save never fires a time already passed. The one call every watch
     * command makes, so a new way to change a watch cannot forget one of them.
     */
    async changed(watch_cid) {
        this.app.Timer?.cancelRemindersForWatch(watch_cid);
        this._dropOwedForWatch(watch_cid);
        await this.app.ScheduleDoEngine?.rearm(watch_cid);
        await this.rearmHeld(watch_cid);
    }

    // ========================================================================
    // QUERIES OTHER PARTS ASK — names, delete probes, Broken.js, the Range manager
    // ========================================================================

    /**
     * Every watch with a source on this node — on one of its readings or
     * events, or on a group one of its clusters is in — whatever its state.
     * What a re-pair has to re-derive and re-arm (RemapService).
     *
     * @param {string} node_cid
     * @returns {Promise<string[]>}
     */
    async watchesReaching(node_cid) {
        const groups = Object.values(this.app.Group.getAllGroups())
            .filter(G_ => G_.members.some(cluster_cid => nodeCidOf(cluster_cid) === node_cid))
            .map(G_ => G_.cluster_group_cid);
        const rows = await this.app.Database.all(
            `SELECT DISTINCT watch_cid FROM watch_source
              WHERE target_cid = ? OR target_cid LIKE ?
                    ${groups.map(() => 'OR target_cid LIKE ?').join(' ')}`,
            [node_cid, `${node_cid}.%`, ...groups.map(group_cid => `${group_cid}:%`)]);
        return rows.map(row => row.watch_cid);
    }

    /** Fetch a watch row by cid — used by the centralized cid name resolver. */
    async getById(watch_cid) {
        return await this.app.Database.get(
            `SELECT watch_cid, name FROM watch WHERE watch_cid = ?`, [watch_cid]
        );
    }

    /**
     * Which watches reference `cid` as a modifier of `modifier` type, and would
     * deleting it silence them outright.
     *
     * `sole` is the whole point: a watch that lists four modes keeps firing in
     * the other three, and telling the user it will be "permanently suppressed"
     * is simply false. Only the watch whose entire OR-set is this one value
     * goes quiet. Asking that took a normalized column — over a JSON array the
     * best available question was LIKE '%cid%', which cannot tell the two
     * apart, and both delete dialogs claimed the harsher answer for everything.
     *
     * `kind` is what the USER calls each record. A watch whose every source is
     * clock-driven is a Do Schedule — it lives on the Schedule Manager and the
     * word "watch" never appears on it — so a dialog listing one under "these
     * watches" is naming something the user has never seen called that. The
     * rule mirrors watchFireMode() in client/src/utils/helpers.js (all sources
     * 'schedule_do' ⇒ schedule_do); it is asked in SQL here because the delete
     * dialog has nothing but this result to render from.
     *
     * @param {string} modifier - 'mode' | 'schedule_allow'
     * @param {string} cid      - the referenced cid about to be deleted
     * @returns {Promise<Array<{watch_cid, name, sole: boolean, kind: 'watch'|'schedule_do'}>>}
     */
    async watchesReferencingMod(modifier, cid) {
        const rows = await this.app.Database.all(
            `SELECT w.watch_cid, w.name,
                    (SELECT COUNT(*) FROM watch_mod m2
                      WHERE m2.watch_cid = w.watch_cid AND m2.modifier = ?) AS mod_count,
                    ${isScheduleSql('w')} AS is_schedule
               FROM watch w
               JOIN watch_mod m ON m.watch_cid = w.watch_cid
              WHERE m.modifier = ? AND m.ref_cid = ?
              ORDER BY w.name`,
            [modifier, modifier, cid]
        );

        return rows.map(row => ({
            watch_cid: row.watch_cid,
            name:      row.name,
            sole:      Number(row.mod_count) === 1,
            // Asked through the shared rule rather than a COUNT comparison
            // spelled out here. The hand-rolled version was correct, but being
            // correct in two places is what let a third consumer never learn
            // the rule at all — see shared/WatchKind.js.
            kind:      Number(row.is_schedule) === 1 ? 'schedule_do' : 'watch',
        }));
    }

    /**
     * Which watches have a band source that names no band the Ranges hold —
     * none chosen (a hold or numeric source converted by migration 3046), its
     * Range deleted, or its band taken out of the Range. Such a When can never
     * fire, and the watch says so (shared/Broken.js `needs_band`).
     *
     * @returns {Promise<Set<string>>}
     */
    async watchesNeedingBand() {
        const rows = await this.app.Database.all(
            `SELECT watch_cid, range_cid, internal_value FROM watch_source
              WHERE target_type = 'band' AND enabled = 1`);
        return new Set(rows.filter(row => !this.bandOfSource(row)).map(row => row.watch_cid));
    }

    /**
     * The band a band source names — { range_cid, range_name, band_id, name,
     * level } — or null when the Ranges hold no such band.
     */
    bandOfSource(source) {
        const Range_ = this.app.Range?.rangeOf(source.range_cid);
        const Band_  = Range_ ? bandById(Range_, Number(source.internal_value)) : null;
        return Band_ ? { range_cid: Range_.range_cid, range_name: Range_.name, band_id: Band_.band_id,
                         name: Band_.name, level: Band_.level } : null;
    }

    /**
     * Every Range a watch fires on, whatever its state — half of what keeps a
     * Range in sight with the Ranges switch off (Range.getAll `in_use`).
     *
     * @returns {Promise<Set<string>>}
     */
    async watchedRanges() {
        const rows = await this.app.Database.all(
            `SELECT DISTINCT range_cid FROM watch_source
              WHERE target_type = 'band' AND range_cid IS NOT NULL`);
        return new Set(rows.map(row => row.range_cid));
    }

    /**
     * The watches that fire on a band of this Range — what deleting it, or
     * taking a band out of it, leaves needing a band. With `band_ids`, only
     * those using one of them.
     *
     * @returns {Promise<Array<{watch_cid: string, name: string}>>}
     */
    async watchesOnRange(range_cid, band_ids = null) {
        const rows = await this.app.Database.all(
            `SELECT DISTINCT w.watch_cid, w.name, s.internal_value
               FROM watch w JOIN watch_source s ON s.watch_cid = w.watch_cid
              WHERE s.target_type = 'band' AND s.range_cid = ?
              ORDER BY w.name`, [range_cid]);
        const seen = new Map();
        for (const row of rows) {
            if (band_ids && !band_ids.includes(Number(row.internal_value))) continue;
            seen.set(row.watch_cid, { watch_cid: row.watch_cid, name: row.name });
        }
        return [...seen.values()];
    }
}