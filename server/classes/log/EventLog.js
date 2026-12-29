// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// EVENT LOG
// ============================================================================
// Owns all writes to the event_log table. Nothing writes to event_log directly
// — all inserts go through this service. It also owns the one READ that is
// about the log's own structure rather than its contents: resolveCauseChains()
// walks the parent_event_id ancestry a write leaves behind.
//
// record() is fire-and-forget: callers never await it. Writes are deferred via
// setImmediate() so they never block the hot path. Errors are logged and
// swallowed — this service must never throw.
//
// TRANSITION COALESCING: attributes flagged coalesce_transitions (a dimmer
// ramp — CurrentLevel) arrive as bursts of many rows where only the SETTLED
// value carries audit meaning. recordAudit() holds a burst and writes a single
// row once the value stops moving (a quiet window). recordAnchor() overrides
// that when a mid-burst value tripped a Watch and must stay auditable.
//
// REPEAT LOOPS: a Repeat block in a routine logs TWO rows — started and
// finished — rather than a routine, command and change row per pass. Every
// entry written from inside a loop carries its `loop_event_id` and is dropped
// here, the one place every write passes through, so no caller decides it. The
// exception is a device's change caused by the loop, and the loop's own two
// rows belong to the ROUTINE, which no device timeline shows. So each attribute
// the loop changes gets ONE row on its own timeline when the loop ends —
// before → after, under the finished row, which its line quotes ("repeated 5
// times"). Written even when it ended where it began: "a loop ran on this
// light" is worth a line, and nothing else says it. Nothing is written while
// the loop runs (user decision, 2026-09-28: a start row beside the finish row
// read as two runs; the routine's Running banner says it is running).
// Only a change our own command claimed carries the id; one nobody claimed — a
// hand on the switch mid-blink — is logged like any other.
//
// THE CAUSAL CHAIN: parent_event_id links each row to the one that caused it,
// so a light turning on carries its whole story — motion reported → watch fired
// → routine ran → command sent → this change. Every row in that chain is
// written; none of it was ever READ, so the event timeline showed a single
// origin icon and inferred the rest from a table of assumptions. Reading the
// chain is what makes the timeline's cause-and-effect derived instead of
// asserted, so it lives here, next to the writes that form it.
// ============================================================================

import { log, buildCid, stripAutoName, answerName } from '../../../shared/Utils.js';
import { ENTITY, isProtocolCid, parseId } from '../../../shared/cid.js';
import { ORIGIN, isOrigin, RETIRED_ORIGINS, LOG_EVENT, REPEAT_LINK } from '../../../shared/Shared.js';
import { routineDisplayName } from '../../../shared/RoutineParam.js';

// Fallback settle window (ms) when config omits event_log.coalesce_window_ms.
const DEFAULT_COALESCE_WINDOW_MS = 2000;

// ⚠ THE LONGEST A BURST MAY BE HELD, however busy the attribute is. The settle
// timer is re-armed by every change, which is what makes it a settle — but on
// an attribute that reports faster than the window it also meant the timer
// never expired, the burst was held indefinitely and NOT ONE ROW was ever
// written for it. A debounce with no ceiling is a debounce that a fast enough
// source switches off entirely, and the failure is silent: the values are on
// the card, and only the audit log is missing them. Past this, the burst
// settles on what it has and a new one starts.
const MAX_BURST_HOLD_MS = 30_000;

// How far up the parent_event_id ancestry a cause chain is followed. Deep
// enough for the longest real chain (trigger → watch → routine → command →
// change, and a routine that runs another routine), bounded so a cycle from
// corrupt data can never spin.
const MAX_CAUSE_DEPTH = 8;

// Left out of an [EVENT] line: ids and links a reader has no use for.
const _UNSAID = ['cluster_event_id', 'sequence', 'depth', 'band_id', 'range_cid', 'command', 'user_initiated_at'];
const _MAX_DETAILS = 300;

export class EventLog {
    constructor(app) {
        this.app = app;
        // Per-target burst buffer for transition coalescing.
        // target_cid -> { candidate, lastValue, timer }
        this._bursts = new Map();
        // Repeat loops being logged, and the changes each is holding.
        // loop_event_id -> { finished_event_id, targets: Map<target_cid, {firstEntry, candidate}>,
        //                    closing: boolean, timer }
        this._loops = new Map();
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /**
     * Write an event to event_log. Fire-and-forget — never awaited.
     *
     * @param {object} entry
     * @param {string}  entry.event_id        - Unique event ID (generated if omitted)
     * @param {string|null}  entry.parent_event_id
     * @param {string}  entry.event_type      - 'attribute_change' | 'watch' | 'routine' | 'command' | 'user_action'
     * @param {string}  entry.source          - 'device' | 'user' | 'routine' | 'system'
     * @param {string|null}  entry.target_cid
     * @param {*|null}       entry.old_value
     * @param {*|null}       entry.new_value
     * @param {string}       entry.initiated_by    - origin actor, an ORIGIN value (shared/Shared.js); defaults to ORIGIN.DEVICE
     * @param {string|null}  entry.session_id
     * @param {string|null}  entry.ip_address
     * @param {object|null}  entry.metadata        - stored as JSON string
     */
    record(entry) {
        // Written from inside a Repeat: the loop's own two rows stand for it.
        if (entry.loop_event_id) return;
        const timestamp = new Date().toISOString();
        setImmediate(() => this._write(entry, timestamp));
    }

    /**
     * A Repeat started: hold the changes it causes until closeLoop.
     *
     * @param {string} loop_event_id     - the loop's started row
     * @param {string} finished_event_id - its finished row, the parent of the
     *   settled rows (minted up front so they can be parented before it exists)
     */
    openLoop(loop_event_id, finished_event_id) {
        this._loops.set(loop_event_id, {
            finished_event_id, targets: new Map(), closing: false, timer: null,
        });
    }

    /**
     * A Repeat ended: write each attribute it changed once, before → after,
     * after the settle window — a device reports a change after the command,
     * so the value at the moment the loop ends may not have landed yet. Every
     * late echo re-arms the window, the same way a burst settles.
     */
    closeLoop(loop_event_id) {
        const Loop_ = this._loops.get(loop_event_id);
        if (!Loop_) return;
        Loop_.closing = true;
        this._armLoopSettle(loop_event_id, Loop_);
    }

    /**
     * Audit-write an attribute change, coalescing transition bursts when the
     * attribute is flagged for it.
     *
     * @param {object}  entry     Event entry (see record()).
     * @param {boolean} coalesce  True for a transition-burst attribute.
     * @returns {boolean} true if the change is durably written (or scheduled to
     *   write now); false if it was HELD in a burst and is not yet an anchor.
     */
    recordAudit(entry, coalesce) {
        if (entry.loop_event_id) {
            this._holdForLoop(entry);
            return false;
        }
        if (!coalesce) {
            this.record(entry);
            return true;
        }
        this._coalesce(entry);
        return false;
    }

    /**
     * Force this exact change to be durably audited NOW — used when it tripped a
     * Watch and must anchor the resulting watch/routine rows, overriding
     * coalescing. Marks the target so the burst's settle does not re-emit this
     * same value. Safe to call when no burst is pending.
     *
     * @param {object} entry  Event entry (see record()).
     */
    recordAnchor(entry) {
        this.record(entry);
        const slot = this._bursts.get(entry.target_cid);
        // Mark the value as audited so an identical settle is not re-emitted.
        if (slot) slot.lastValue = String(entry.new_value);
    }

    /**
     * Attach each row's CAUSE CHAIN: the ordered actors that led to it, oldest
     * first, read from the parent_event_id ancestry rather than guessed from
     * the row's origin.
     *
     *   rows[i].cause = [{ origin, name }, …]
     *
     * Each link is an ORIGIN value plus the actor's name as it stood WHEN IT
     * ACTED (from that ancestor's metadata — an audit trail reports the name
     * that was used, not a name edited since, and a since-deleted watch still
     * says who it was). The chain always has at least one link: a change nobody
     * caused is a one-link chain naming the device itself.
     *
     * Batched — one query per ancestry LEVEL, not per row, so a page of events
     * costs a handful of queries no matter how many rows it holds.
     *
     * @param {Array<object>} rows  event_log rows (mutated in place)
     * @returns {Promise<Array<object>>} the same rows
     */
    async resolveCauseChains(rows) {
        if (!Array.isArray(rows) || rows.length === 0) return rows;

        // Walk up a level at a time, fetching each level's rows in one query.
        const ancestors = new Map();                                  // event_id -> row
        let frontier = [...new Set(rows.map(r => r.parent_event_id).filter(Boolean))];

        for (let depth = 0; frontier.length > 0 && depth < MAX_CAUSE_DEPTH; depth++) {
            const placeholders = frontier.map(() => '?').join(', ');
            const fetched = await this.app.Database.all(
                `SELECT event_id, parent_event_id, event_type, initiated_by, metadata, new_value
                   FROM event_log
                  WHERE event_id IN (${placeholders})`,
                frontier
            );
            const next = [];
            for (const row of fetched) {
                ancestors.set(row.event_id, row);
                // Already-seen parents are skipped, so a cycle cannot re-queue.
                if (row.parent_event_id && !ancestors.has(row.parent_event_id)) next.push(row.parent_event_id);
            }
            frontier = [...new Set(next)];
        }

        for (const row of rows) row.cause = this._causeChain(row, ancestors);
        await this._answerLinks(rows.flatMap(r => r.cause));
        return rows;
    }

    /**
     * Attach each row's EFFECT CHAIN: the ordered actors that ran BECAUSE of it,
     * newest last, read from the same parent_event_id links the cause chain
     * walks — in the other direction.
     *
     *   rows[i].effect = [{ origin, name, under }, …]   (under: see _effectChain)
     *
     * ★ WHY BOTH DIRECTIONS EXIST. A cause chain answers "why did this happen",
     * which is the question a row asks when something ACTED on the device. The
     * row that STARTED a chain has no ancestors at all — a lock reporting that
     * it was unlocked is the root of its story — so its timeline said nothing
     * about the watch, the routine and the mode switch hanging beneath it. The
     * links were always written; only one end of them was ever read.
     *
     * ⚠ EFFECTS BRANCH, CAUSES DO NOT. A row has one parent but any number of
     * children — one watch can run several routines. The chain is therefore
     * flattened in time order. It is sent WHOLE (bounded only by
     * MAX_CAUSE_DEPTH): the icon strip on the row caps what it draws, because
     * it has a line's width to protect; the words a tap opens have none, and a
     * cap here cut them too.
     *
     * Batched by level, like the cause walk: a page of events costs a handful of
     * queries however many rows it holds.
     *
     * @param {Array<object>} rows  event_log rows (mutated in place)
     * @returns {Promise<Array<object>>} the same rows
     */
    async resolveEffectChains(rows) {
        if (!Array.isArray(rows) || rows.length === 0) return rows;

        // A row folded from two log rows (a lock's operation event and the state
        // change it explains) seeds from BOTH ids — the watch hung off the half
        // that the fold dropped.
        const seedsOf  = (r) => [r.event_id, ...(r.folded_event_ids ?? [])].filter(Boolean);
        const byParent = new Map();                    // parent_event_id -> child rows
        const visited  = new Set(rows.flatMap(seedsOf));
        let frontier   = [...visited];

        for (let depth = 0; frontier.length > 0 && depth < MAX_CAUSE_DEPTH; depth++) {
            const placeholders = frontier.map(() => '?').join(', ');
            const fetched = await this.app.Database.all(
                `SELECT event_id, parent_event_id, event_type, initiated_by, metadata,
                        target_cid, new_value, timestamp
                   FROM event_log
                  WHERE parent_event_id IN (${placeholders})
                  ORDER BY timestamp`,
                frontier
            );
            const next = [];
            for (const row of fetched) {
                // A row recorded as its own parent would otherwise be its own
                // child forever; `visited` also stops any longer cycle.
                if (row.event_id === row.parent_event_id) continue;
                if (!byParent.has(row.parent_event_id)) byParent.set(row.parent_event_id, []);
                byParent.get(row.parent_event_id).push(row);
                if (!visited.has(row.event_id)) { visited.add(row.event_id); next.push(row.event_id); }
            }
            frontier = next;
        }

        for (const row of rows) {
            row.effect = this._effectChain(seedsOf(row), byParent);
            delete row.folded_event_ids;    // an internal seed, not wire data
        }
        await this._answerLinks(rows.flatMap(r => r.effect));
        return rows;
    }

    /**
     * Flush every pending burst immediately — writes each target's settled value
     * without waiting out its window. Called on graceful shutdown so an
     * in-flight ramp's final value is not lost.
     */
    flushAll() {
        for (const target of [...this._bursts.keys()]) this._flushBurst(target);
        for (const loop_event_id of [...this._loops.keys()]) this._flushLoop(loop_event_id);
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    /**
     * The link a row stands for in a chain — read the same walking up (cause)
     * or down (effect) — or null when it is plumbing.
     *
     * Three kinds of row are links: a watch row (who noticed), a routine row
     * (who acted) and a MODE SWITCH (the server changing state, named by the
     * mode it arrived at — a mode's routines are its children, so it stands
     * between whatever switched it and what it ran). A Repeat's finished row
     * is not an actor but says HOW the routine acted — ten times, not once —
     * so it is a link too. A command row is HOW the actor reached the device
     * and an attribute_change is the reading that started it — neither is a
     * someone, so neither earns an icon.
     *
     * The link's KIND comes from event_type, never from initiated_by: a
     * routine run by a mode change is a routine row carrying initiated_by
     * 'mode', and reading the origin there would call the routine a mode.
     */
    static _actorOf(row) {
        let meta = {};
        try { meta = row.metadata ? JSON.parse(row.metadata) : {}; } catch { /* unreadable metadata → unnamed actor */ }

        if (row.event_type === LOG_EVENT.MODE_CHANGE) {
            return { origin: ORIGIN.MODE, name: row.new_value ?? null };
        }
        if (row.event_type === LOG_EVENT.WATCH) {
            // A clock-driven Do source is a watch row too — its own origin says
            // whether it was noticed or scheduled.
            const origin = row.initiated_by === ORIGIN.SCHEDULE_DO ? ORIGIN.SCHEDULE_DO : ORIGIN.WATCH;
            return { origin, name: stripAutoName(meta.watch_name) || null };
        }
        if (row.event_type === LOG_EVENT.ROUTINE) {
            // The run's value answers the "?" here for the same reason it is
            // recorded at all (Routine.js): without it every run of one
            // parameterized routine reads "Cool To ?" — five identical lines for
            // five different temperatures.
            // The name is left bare here and answered by _answerLinks, because
            // an answer can be a cid that only an async lookup can name.
            return {
                origin: ORIGIN.ROUTINE,
                name:   stripAutoName(meta.routine_name) || null,
                // Who pressed Run (or switched the mode that ran it).
                by:     meta.by?.name ?? null,
                ...(meta.param_value !== undefined ? { answer: meta.param_value } : {}),
            };
        }
        // A Repeat, by its finished row: how many passes, over how long. The
        // started row adds nothing the finished one does not already say.
        if (row.event_type === LOG_EVENT.LOOP) {
            if (meta.phase !== 'finished') return null;
            return { origin: REPEAT_LINK, name: null,
                     passes: meta.passes ?? null, elapsed_ms: meta.elapsed_ms ?? null };
        }
        return null;
    }

    /**
     * Answer each parameterized routine link's "?" with what its run was given:
     * "Cool To ?=72", "Change mode: ?=Sleep". The answer is named through
     * answerName — a mode answer is a cid, and a cid never reaches the screen.
     * Memoised per call: a page of rows repeats the same few answers.
     */
    async _answerLinks(links) {
        const named = new Map();
        for (const link of links) {
            if (!link || !('answer' in link)) continue;
            if (!named.has(link.answer)) named.set(link.answer, await answerName(this.app, link.answer));
            if (link.name) link.name = routineDisplayName(link.name, true, named.get(link.answer));
            delete link.answer;             // internal, not wire data
        }
    }

    /** The person a row records (metadata.by — see actingPerson), or null. */
    static _byOf(row) {
        try {
            const meta = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
            return meta?.by?.name ? meta.by : null;
        } catch { return null; }
    }

    // One row's descendants, flattened oldest-first. Breadth-first so a fan-out
    // reads across before it reads down: a watch's three routines are three
    // links at the same level, not a path through the first of them.
    //
    // ★ THE TREE RIDES ALONG (user, 2026-12-06): each link's `under` is the
    // index, in this same list, of the link it ran beneath — -1 for the row
    // itself. Flat order keeps the icon strip as it was; `under` is what lets a
    // tapped row draw the branches (watch → A and B, A → C) that flattening
    // would otherwise lose. A row that is not an actor (plumbing: a command, a
    // state change) passes its own parent's index down, so its children hang
    // from the nearest link that IS drawn.
    _effectChain(seeds, byParent) {
        const links  = [];
        const linkAt = new Map(seeds.map(id => [id, -1]));     // event_id -> index of its nearest drawn link
        let frontier = seeds;

        for (let depth = 0; frontier.length > 0 && depth < MAX_CAUSE_DEPTH; depth++) {
            const next = [];
            for (const id of frontier) {
                const under = linkAt.get(id) ?? -1;
                for (const child of byParent.get(id) ?? []) {
                    const link = EventLog._actorOf(child);
                    if (link) {
                        linkAt.set(child.event_id, links.length);
                        links.push({ ...link, under });
                    } else {
                        linkAt.set(child.event_id, under);
                    }
                    next.push(child.event_id);
                }
            }
            frontier = next;
        }
        return links;
    }

    // Build one row's chain from the ancestors already fetched.
    //
    // ★ IT ALSO SETS row.person: the nearest person on the way up — the row's
    // own `by`, or the first ancestor's (the command someone pressed, the
    // routine they ran, the mode they switched). The walk that finds the
    // actors is the walk that finds them.
    _causeChain(row, ancestors) {
        const chain = [];
        let headOrigin = null;      // initiated_by of the OLDEST actor in the chain
        let cur = row;
        let by  = EventLog._byOf(row);

        for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
            const parent = cur.parent_event_id ? ancestors.get(cur.parent_event_id) : null;
            if (!parent) break;
            by ??= EventLog._byOf(parent);
            const actor = EventLog._actorOf(parent);
            if (actor) {
                chain.unshift(actor);                 // ancestors are older — cause first
                headOrigin = parent.initiated_by;     // walking up, so the last one set is the oldest
            }
            cur = parent;
        }
        row.person = by?.name ?? null;

        // Two origins the actors may not cover, each added only when no link
        // already stands for it — an origin is one link, wherever it sits:
        //
        //   HEAD — what started the OLDEST actor (its initiated_by): the app
        //          a person used to switch the mode or press Run, a timer, or
        //          a mode whose switch row was never written (stopped part-way).
        //          It caused everything, so it goes first. A watch row's origin
        //          is the watch itself, so a watch-started chain adds nothing.
        //   OWN  — the row's own origin. A curve set the brightness on the
        //          command a routine had already issued: it acted LAST, so it
        //          reads last. A device row reached through a mode switch says
        //          'mode', and the switch is in the chain already.
        //
        // The app link names the person who used it.
        const linkOf = (origin) => ({ origin, name: origin === ORIGIN.UI ? (by?.name ?? null) : null });
        const has    = (origin) => chain.some(link => link.origin === origin);
        if (headOrigin && !has(headOrigin)) chain.unshift(linkOf(headOrigin));
        const origin = row.initiated_by ?? ORIGIN.DEVICE;
        if (!has(origin)) chain.push(linkOf(origin));
        return chain;
    }

    _coalesceWindowMs() {
        const ms = this.app.config?.event_log?.coalesce_window_ms;
        return Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_COALESCE_WINDOW_MS;
    }

    // Hold entry as the target's latest candidate and (re)arm the settle timer.
    _coalesce(entry) {
        const target = entry.target_cid;
        let slot = this._bursts.get(target);

        // Held longer than a burst is allowed to run: settle what is there and
        // let this change open a fresh one, so a continuously-reporting
        // attribute produces a row every MAX_BURST_HOLD_MS instead of never.
        if (slot && Date.now() - slot.started_at >= MAX_BURST_HOLD_MS) {
            this._flushBurst(target);
            slot = undefined;
        }

        if (!slot) {
            // First change of a burst carries the transition's IDENTITY: its
            // origin (the echo that claimed our command's origin stamp — curve,
            // ui, physical) and its starting value. The settled row inherits all
            // of that and keeps only the LAST value, so a curve-driven ramp stays
            // attributed to the curve (not the trailing stamp-less echoes) and
            // reads as a range (start → settled).
            slot = { firstEntry: entry, candidate: null, lastValue: undefined, timer: null, started_at: Date.now() };
            this._bursts.set(target, slot);
        }
        slot.candidate = entry;
        if (slot.timer) clearTimeout(slot.timer);
        slot.timer = setTimeout(() => this._flushBurst(target), this._coalesceWindowMs());
        // Never let a pending settle keep the process alive at shutdown.
        slot.timer.unref?.();
    }

    // True when a burst settled on the value it started from. The start is
    // firstEntry.old_value — the reading before the transition began — so this
    // asks the only question that matters of a finished transition: did anything
    // actually move? A burst with no prior reading (old_value null) is a first
    // sighting, which IS a change and is kept.
    _isNetUnchanged(slot, candidate) {
        const started_at = slot.firstEntry?.old_value;
        return started_at != null && String(candidate.new_value) === String(started_at);
    }

    // Emit the settled value for a target and clear its burst.
    _flushBurst(target) {
        const slot = this._bursts.get(target);
        if (!slot) return;
        if (slot.timer) clearTimeout(slot.timer);
        this._bursts.delete(target);
        const candidate = slot.candidate;
        // Suppress a settle that only restates the value already anchored for
        // this target (e.g. a mid-ramp value that tripped a Watch was the last),
        // and one that lands back where the burst started. A transition that
        // returns to its own starting value changed nothing — a dimmable light
        // ramps CurrentLevel down and back as part of going off, so every Off
        // used to leave a "50 → 50" row behind. The row is not a change, and the
        // audit log records changes.
        if (candidate && String(candidate.new_value) !== slot.lastValue
                      && !this._isNetUnchanged(slot, candidate)) {
            // Emit the burst's IDENTITY (origin, start value, audit links) with
            // only the settled value swapped in — so the row reads start →
            // settled and keeps the initiator's attribution. A FRESH event_id is
            // minted: the settled row is its own audit record, and reusing
            // firstEntry's id would collide if that first echo was already
            // written as a Watch anchor.
            this.record({ ...slot.firstEntry, event_id: buildCid(ENTITY.EVENT), new_value: candidate.new_value });
        }
    }

    // Hold a loop-caused change as its target's latest value. The FIRST one
    // keeps the value before the loop touched it.
    _holdForLoop(entry) {
        const Loop_ = this._loops.get(entry.loop_event_id);
        if (!Loop_) {
            // A report that outlived its loop's settle window. Still a real
            // change — written as an ordinary row rather than lost.
            this.record({ ...entry, loop_event_id: undefined });
            return;
        }
        const Slot_ = Loop_.targets.get(entry.target_cid);
        if (Slot_) Slot_.candidate = entry;
        else Loop_.targets.set(entry.target_cid, { firstEntry: entry, candidate: entry });
        if (Loop_.closing) this._armLoopSettle(entry.loop_event_id, Loop_);
    }

    _armLoopSettle(loop_event_id, Loop_) {
        if (Loop_.timer) clearTimeout(Loop_.timer);
        Loop_.timer = setTimeout(() => this._flushLoop(loop_event_id), this._coalesceWindowMs());
        Loop_.timer.unref?.();
    }

    // Write each held target's finish row and forget the loop. Written even
    // when it ended where it started — see the header: unlike a dimmer settling
    // back after an Off, a loop that ran is news. The timeline shows just the
    // value when before and after agree.
    _flushLoop(loop_event_id) {
        const Loop_ = this._loops.get(loop_event_id);
        if (!Loop_) return;
        if (Loop_.timer) clearTimeout(Loop_.timer);
        this._loops.delete(loop_event_id);
        for (const { firstEntry, candidate } of Loop_.targets.values()) {
            this.record({
                ...firstEntry,
                loop_event_id:   undefined,
                event_id:        buildCid(ENTITY.EVENT),
                parent_event_id: Loop_.finished_event_id,
                new_value:       candidate.new_value,
            });
        }
    }

    /**
     * Say a written row in the server's live log, marked [EVENT], so the two can
     * be followed together (`journalctl -f`). Printed only: the row is stored.
     * What View Events hides by default is left out here too.
     */
    _announce(entry) {
        if (this._hiddenByDefault(entry)) return;
        const { by, name, watch_name, routine_name, command_name, params, fields, ...Rest_ } = entry.metadata ?? {};
        for (const key of _UNSAID) delete Rest_[key];

        const say = value => (typeof value === 'object' ? JSON.stringify(value) : String(value));
        const details = [
            ...(params != null ? [say(params)] : []),
            // A device's event names its fields; a person's change says what moved.
            ...(Array.isArray(fields) ? fields.map(F_ => (F_.field
                ? ('to' in F_ ? `${F_.field} ${say(F_.from ?? 'none')} → ${say(F_.to ?? 'none')}` : F_.field)
                : `${F_.name}=${say(F_.display ?? F_.value)}`)) : []),
            ...Object.entries(Rest_).filter(([, value]) => value != null && !Array.isArray(value)).map(([key, value]) => `${key}=${say(value)}`),
        ].join(', ');

        const { target_cid, old_value = null, new_value = null } = entry;
        // A name kept in the row outlives the record; a device's is looked up.
        const subject = routine_name ?? (isProtocolCid(target_cid ?? '') ? target_cid : name ?? target_cid);
        const said    = command_name ?? [old_value, new_value].filter(value => value !== null).join(' → ');
        const text    = [subject, said].filter(Boolean).join(': ')
            + (watch_name ? ` fired "${stripAutoName(watch_name)}"` : '')
            + (details    ? ` (${details.slice(0, _MAX_DETAILS)})` : '')
            + (by?.name   ? ` by ${by.name}` : '');
        // One event, one line, whatever a name holds.
        log(this.app, 'EVENT', entry.event_type, text.replace(/\s+/g, ' '));
    }

    _hiddenByDefault({ event_type, target_cid, metadata }) {
        const { protocol, cluster_id, attribute_id } = parseId(target_cid ?? '');
        const Dict = this.app.Dictionaries;
        if (event_type === LOG_EVENT.ATTRIBUTE_CHANGE) {
            return !!Dict?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id]?.hide_by_default;
        }
        if (event_type === LOG_EVENT.CLUSTER_EVENT) {
            return !!Dict?.CLUSTER_EVENT_DICT?.[protocol]?.[cluster_id]?.[metadata?.cluster_event_id]?.hide_by_default;
        }
        return false;
    }

    async _write(entry, timestamp) {
        try {
            const {
                event_id        = buildCid(ENTITY.EVENT),
                parent_event_id = null,
                event_type,
                source,
                target_cid      = null,
                old_value       = null,
                new_value       = null,
                initiated_by    = ORIGIN.DEVICE,
                session_id      = null,
                ip_address      = null,
                metadata        = null,
            } = entry;

            // An origin the registry doesn't know still gets written — an audit
            // row is never worth losing — but it is called out HERE, at the one
            // place every row passes through, so a spelling that drifted away
            // from ORIGIN is caught in the log instead of on a timeline weeks
            // later. The row will render as an unknown origin in the UI.
            if (!isOrigin(initiated_by)) {
                const retired = RETIRED_ORIGINS.includes(initiated_by);
                log(this.app, 'WARN', 'EventLog.record',
                    retired
                        ? `Retired initiated_by '${initiated_by}' written on ${event_type} — the caller is using a spelling that was migrated away`
                        : `Unregistered initiated_by '${initiated_by}' on ${event_type} — add it to ORIGIN or fix the caller`);
            }

            await this.app.Database.run(
                `INSERT INTO event_log
                     (event_id, parent_event_id, event_type, source,
                      target_cid, old_value, new_value, initiated_by,
                      session_id, ip_address, metadata, timestamp)
                 VALUES
                     (?, ?, ?,
                      ?, ?, ?,
                      ?, ?, ?,
                      ?, ?, ?)`,
                [
                    event_id, parent_event_id, event_type, source,
                    target_cid, old_value, new_value, initiated_by,
                    session_id, ip_address,
                    metadata !== null ? JSON.stringify(metadata) : null,
                    timestamp,
                ]
            );
            this._announce(entry);
        } catch (error) {
            log(this.app, 'ERROR', 'EventLog.record', error.message);
        }
    }
}
