// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// WATCH ENGINE
// ============================================================================
// Owns the full watch evaluation pipeline:
//   1. Match incoming endpoint events to enabled watches (direct or group)
//   2. Evaluate all modifiers (mode, schedule)
//   3. Build rich context for downstream routine execution
//   4. Hand off to Routine for each watch that passes
//
// Called exclusively by Event.onEndpointAttributeChange() after state has been
// updated and broadcast. Never called directly by protocol adapters or
// the command layer.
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

import { log, buildCid, cidName, isEnabled } from '../../../shared/Utils.js';
import { parseId, baseCid, attrSuffixOf, splitAttrSuffix, eventTargetCid, ENTITY } from '../../../shared/cid.js';
import { formatDurationHMS, ORIGIN, LOG_EVENT } from '../../../shared/Shared.js';
import { matchesCondition, COMPARISON_OPERATORS } from '../../../shared/Severity.js';
import { isScheduleSql } from '../../../shared/WatchKind.js';

export class Watch {
    constructor(app) {
        this.app = app;
    }

    /** Fetch a watch row by cid — used by the centralized cid name resolver. */
    async getById(watch_cid) {
        return await this.app.Database.get(
            `SELECT watch_cid, name FROM watch WHERE watch_cid = ?`, [watch_cid]
        );
    }

    // ========================================================================
    // ENTRY POINT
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

        log(this.app, 'DEBUG', 'Watch', `Found ${candidates.length} candidate watch(s) for ${attribute_cid}`);

        // Execution mode is house-wide config (default 'serial'):
        //   serial   — each matching watch runs to completion (routines and all)
        //              before the next starts. Deterministic last-writer ordering
        //              when watches touch the same device; one slow watch delays
        //              the rest.
        //   parallel — all matching watches dispatch concurrently. Independent
        //              watches don't wait on each other, and a hold watch's
        //              countdown is scheduled promptly rather than behind other
        //              watches' actions; watches on the same device may race.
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
            // ordering-critical work (state commit, hold start/cancel) all happens
            // before the routine kickoff, so this is safe.
            // allSettled so one watch's failure can't abort the rest.
            const outcomes = await Promise.allSettled(
                candidates.map(({ watch, sources }) =>
                    this._handleEventWatch(watch, sources, attribute_cid, old_value, new_value, user_initiated, user_initiated_at, attribute_event_id, true))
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
                if (await this._handleEventWatch(watch, sources, attribute_cid, old_value, new_value, user_initiated, user_initiated_at, attribute_event_id)) {
                    fired = true;
                }
            } catch (err) {
                log(this.app, 'ERROR', 'Watch', `Watch evaluation failed: ${err?.message ?? err}`);
            }
        }
        return fired;
    }

    // ── Event watch handler (original evaluateWatch loop body) ────────────

    async _handleEventWatch(watch, sources, attribute_cid, old_value, new_value, user_initiated, user_initiated_at, attribute_event_id, detachActions = false) {
        // A watch is a set of sources, each with its own fire_mode. An incoming
        // attribute change is dispatched per affected source:
        //
        //   hold sources   — don't fire on the rising edge; they start a per-source
        //                    countdown and fire once the condition has been held
        //                    for hold_duration_seconds (Timer drives the countdown).
        //                    Each hold source runs its own countdown independently.
        //   change sources — fire the instant a rising edge passes the watch's
        //                    source_logic (ANY/ALL/EACH applies among change
        //                    sources only). Under EACH every source that rose
        //                    fires, each running its own Run.
        //   schedule sources — never matched by a device attribute change; they
        //                    fire through ScheduleDoEngine → fireScheduleSource().
        const changedHoldSources = sources.filter(s =>
            s.fire_mode === 'hold' && this._sourceMatchesAttribute(s, attribute_cid));
        for (const source of changedHoldSources) {
            await this._handleHoldSource(watch, source, attribute_cid, old_value, new_value);
        }

        const changeSources  = sources.filter(s => s.fire_mode === 'change');
        const firingSources  = this._evaluateSources(watch, changeSources, attribute_cid, old_value, new_value);

        if (firingSources.length === 0) {
            // No change source fired now (a hold edge may still have been handled
            // above). Stay quiet unless there were change sources to consider.
            if (changeSources.length > 0) {
                log(this.app, 'DEBUG', 'Watch',
                    `Watch "${watch.name}" change sources not met (no rising edge or AND conditions unmet) — skipping`);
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

            // The firing source's group_cid (if any) is recorded in context for
            // downstream alert template resolution.
            const source_group_cid = this._sourceGroupCid(firingSource);

            const context = {
                ...await this._buildContext(watch, attribute_cid, new_value, user_initiated, user_initiated_at, source_group_cid),
                parent_event_id: watch_event_id,
            };

            await this._fireActions(watch, firingSource.source_cid, context,
                count => `Watch "${watch.name}" fired ${count} action(s)`, detachActions);
        }
        return true;
    }

    // ========================================================================
    // CONTEXT BUILDER
    // ========================================================================

    /**
     * Build the execution context that flows through the full routine chain.
     *
     * This is the authoritative context builder for all watch-driven execution.
     * Routine._buildDefaultContext() is only used for manual invocation.
     *
     * Context shape:
     *   routine_cid              — populated by Routine as it executes each one
     *   run_by             — watch_cid that fired (e.g. "watch.5")
     *   source_cluster_cid   — the cluster whose attribute change matched
     *   source_attribute_id  — the specific attribute that changed
     *   source_value         — the value that matched the watch
     *   source_device_name   — user-assigned name of the device that fired
     *   source_group_cid     — group_cid if fired via a group source, else null
     *   source_group_name    — display name of the group, else null
     *   depth                    — recursion counter, starts at 0
     *   dry_run                  — always false for watch-driven execution
     *   started_at               — ISO timestamp for log correlation
     *
     * @param {object} watch               - watches row
     * @param {string} attribute_cid         - Attribute-level composite ID
     * @param {*}      new_value             - Resolved value that matched
     * @param {number} user_initiated
     * @param {string} user_initiated_at
     * @param {string} source_group_cid  - group_cid if this fired via a group source
     * @returns {Promise<object>}
     */
    async _buildContext(watch, attribute_cid, new_value, user_initiated = 0, user_initiated_at = null, source_group_cid = null) {
        // attribute_cid: protocol.fabricId.nodeId.endpointId.clusterId.attributeId
        const { cluster_cid, endpoint_cid, attribute_id } = parseId(attribute_cid);

        // The name that goes into every alert, email, spoken line and push
        // notification, via {source_device_name}. cidName, NOT Device.getName:
        // getName returns the bare `device_service.name` column, and a name
        // reaching a PERSON has to carry its location.
        //
        // ⚠ THIS WAS RIGHT BY ACCIDENT UNTIL SERVICES STARTED NAMING THEMSELVES.
        // The column was NULL by design, so the `|| endpoint_cid` fallback fired
        // and _renderText's scrubCids resolved the cid to "Door Sensor (Back
        // Door)". Auto-naming filled the column, the fallback stopped firing, and
        // the location silently left every alert in the house — which is only
        // visible if you know five services here are called "Door Sensor".
        // Resolving it here means the message never depends on that fallback.
        let source_device_name = endpoint_cid;
        try {
            source_device_name = await cidName(this.app, endpoint_cid);
        } catch { /* leave fallback — scrubCids resolves it downstream */ }

        // Resolve group name from in-memory index (no DB query needed).
        const source_group_name = source_group_cid
            ? (this.app.Group.getGroup(source_group_cid)?.name ?? null)
            : null;

        return {
            routine_cid:             null,             // set by Routine as each one runs
            origin:                  ORIGIN.WATCH,   // origin actor → recorded as initiated_by
            run_by:            watch.watch_cid,
            source_cluster_cid:  cluster_cid,
            // A cluster EVENT is addressed at the cluster, so there is no
            // attribute in the cid — null says that, where String(undefined)
            // would have put the word "undefined" into every alert template.
            source_attribute_id: attribute_id == null ? null : String(attribute_id),
            // Printed, not raw: this reaches a person only as text.
            source_value:        this.app.ValueResolver?.displayAt(attribute_cid, new_value) ?? new_value,
            source_device_name,
            source_group_cid,
            source_group_name,
            depth:                   0,
            dry_run:                 false,
            started_at:              new Date().toISOString(),
            user_initiated,
            user_initiated_at,
        };
    }

    /**
     * The group_cid a source targets, or null for a direct cluster source.
     * A group source's target_cid is "group_cid:attribute_id" (see baseCid).
     *
     * @param {object} source - watch_source row
     * @returns {string|null}
     */
    _sourceGroupCid(source) {
        return source.target_type === 'group' ? baseCid(source.target_cid) : null;
    }

    // ========================================================================
    // WATCH MATCHING
    // ========================================================================

    /**
     * Find all enabled, non-broken fires that have at least one source
     * whose target_cid matches the changed attribute. Returns ALL sources
     * for each matched watch so _evaluateSources can apply AND/OR logic
     * against current in-memory state.
     *
     * Column aliases on watch_source prevent name collisions with watch columns.
     *
     * @param {string} attribute_cid
     * @returns {Promise<Array<{watch: object, sources: object[]}>>}
     */
    async _findCandidateWatches(attribute_cid) {
        const candidateWatchCids = new Set();

        // 1. Direct cluster source match (existing path)
        const directRows = await this.app.Database.all(
            `SELECT watch_cid FROM watch_source
             WHERE target_cid = ? AND enabled = 1`,
            [attribute_cid]
        );
        for (const row of directRows) candidateWatchCids.add(row.watch_cid);

        // 2. Group source match — find groups containing the fired cluster
        const { cluster_cid: fired_cluster_cid, attribute_id: fired_attribute_id } = parseId(attribute_cid);

        const containingGroups = this.app.Group.getGroupsContaining(fired_cluster_cid);

        if (containingGroups.length > 0) {
            const groupTargetCids = containingGroups.map(g =>
                `${g.cluster_group_cid}:${fired_attribute_id}`
            );
            const placeholders = groupTargetCids.map(() => '?').join(', ');
            const groupRows = await this.app.Database.all(
                `SELECT DISTINCT watch_cid FROM watch_source
                 WHERE target_type = 'group'
                   AND target_cid IN (${placeholders})
                   AND enabled = 1`,
                groupTargetCids
            );
            for (const row of groupRows) candidateWatchCids.add(row.watch_cid);
        }

        if (candidateWatchCids.size === 0) return [];

        // 3. Load watches + all their sources in one query
        const cidList      = [...candidateWatchCids];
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
                    ts.fire_mode                  AS src_fire_mode,
                    ts.hold_duration_seconds      AS src_hold_duration_seconds,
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
                fire_mode:                  row.src_fire_mode ?? 'change',
                hold_duration_seconds:      row.src_hold_duration_seconds      ?? null,
                recurring_interval_minutes: row.src_recurring_interval_minutes ?? null,
                max_repeats:                row.src_max_repeats                ?? null,
            });
        }

        return [...watchMap.values()];
    }

    /**
     * Evaluate a watch's CHANGE sources for the given attribute change, using
     * the watch's source_logic, and return the sources that fired (each one's
     * own run-list is what runs) — empty when none did.
     *
     * ANY  ('or')   — the first matching change source with a rising edge
     *                 (condition became true this change). One Run, so one fire.
     *
     * ALL  ('and')  — as ANY, but only when every other change source is
     *                 currently satisfied in memory.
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
        const logic = watch.source_logic ?? 'or';

        const changedSources = sources.filter(s => this._sourceMatchesAttribute(s, attribute_cid));

        const rising = changedSources.filter(s => this._isRisingEdge(s, old_value, new_value));

        if (rising.length === 0) return [];

        if (logic === 'each') return rising;

        if (logic === 'or') return [rising[0]];

        if (logic === 'and') {
            const otherSources = sources.filter(s => !changedSources.includes(s));
            const allMet = otherSources.every(s => this._isSatisfiedNow(s));
            return allMet ? [rising[0]] : [];
        }

        log(this.app, 'WARN', 'Watch', `Unknown source_logic "${logic}" on watch "${watch.name}" — treating as or`);
        return [rising[0]];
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
     * Returns true only when the condition transitions from true → false.
     * Never fires on first report (old_value null). Used by hold watches to
     * cancel an in-progress countdown when the held condition is released.
     *
     * @param {object} source     - watch_source row
     * @param {*}      old_value  - Previous attribute value
     * @param {*}      new_value  - Current attribute value
     * @returns {boolean}
     */
    _isFallingEdge(source, old_value, new_value) {
        if (old_value === null || old_value === undefined) return false;
        return this._checkCondition(source, old_value) && !this._checkCondition(source, new_value);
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
        if (!source.target_type || source.target_type === 'cluster') {
            return source.target_cid === attribute_cid;
        }
        if (source.target_type === 'group') {
            const { cluster_cid: fired_cluster_cid, attribute_id: fired_attribute_id } = parseId(attribute_cid);
            const { cid: group_cid, attribute_id: attr_id } = splitAttrSuffix(source.target_cid);
            // target_cid's attr_id is a string; parseId's attribute_id is numeric — compare as strings.
            return String(attr_id) === String(fired_attribute_id) &&
                (this.app.Group.getGroup(group_cid)?.members ?? []).includes(fired_cluster_cid);
        }
        return false;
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
     * Is this source's condition true RIGHT NOW? Used by AND logic to check the
     * sources that did not just change.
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
        return this.app.DeviceService.readConditionValues(source.target_cid, source.target_type)
            .some(reading => 'value' in reading && this._checkCondition(source, reading.value));
    }

    // ========================================================================
    // HOLD SOURCES (fire_mode='hold')
    // ========================================================================
    // A hold source fires only after its condition has been held for
    // hold_duration_seconds. Watch owns all edge detection; the generic Timer
    // scheduler owns the countdown. On the rising edge a countdown starts; on the
    // falling edge it is cancelled; on expiry executeHeldSource runs the watch's
    // modifiers + the source's run-list and decides whether to re-arm. A watch
    // may carry several hold sources — each runs its own countdown independently
    // (keyed in Timer by source_cid + member).
    //
    // Group holds are monitored per member: the firing member's cluster_cid is
    // part of the countdown key AND the context's source_cluster_cid, so a
    // routine action targeting '@watch' acts on exactly the member that held.

    /**
     * Handle an attribute change for one hold source: start the countdown on a
     * rising edge, cancel it on a falling edge.
     *
     * @param {object} watch        - candidate watch
     * @param {object} source         - the hold source (with fire_mode='hold' + hold fields)
     * @param {string} attribute_cid  - the attribute that changed (depth 6)
     * @param {*}      old_value
     * @param {*}      new_value
     */
    async _handleHoldSource(watch, source, attribute_cid, old_value, new_value) {
        // The member that fired — the specific cluster for both cluster and group
        // sources. Doubles as the per-member countdown key and the '@watch' target.
        const member_cluster_cid = parseId(attribute_cid).cluster_cid;

        if (this._isRisingEdge(source, old_value, new_value)) {
            // Don't start the countdown unless the watch's modifiers (mode/time/day/
            // other-device state) are met right now — otherwise an "On stay" source
            // counts down even when its conditions are false. The fire-time check in
            // executeHeldSource stays as a safety net for conditions that change
            // during the hold.
            if (!await this._modifiersPass(watch, 'Hold source on',
                                           'rising edge ignored')) return;

            const duration = source.hold_duration_seconds ?? 0;
            this.app.Timer.startHold(
                watch.watch_cid,
                source.source_cid,
                member_cluster_cid,
                duration,
                () => this.executeHeldSource(watch, source, member_cluster_cid, 0)
            );
            log(this.app, 'DEBUG', 'Watch',
                `Hold source on "${watch.name}" started countdown for ${member_cluster_cid}`);
            return;
        }

        if (this._isFallingEdge(source, old_value, new_value)) {
            this.app.Timer.cancelHold(watch.watch_cid, source.source_cid, member_cluster_cid);
        }
    }

    /**
     * Fire a hold source once its countdown has elapsed (the Timer onFire callback).
     * Re-arms first if the source is recurring, the condition still holds, and
     * the repeat cap is not yet reached; then evaluates modifiers at fire time
     * and runs the source's run-list.
     *
     * @param {object} watch             - candidate watch
     * @param {object} source              - the hold source (with hold fields)
     * @param {string} member_cluster_cid  - the member that held the condition
     * @param {number} fire_count          - alerts already fired this episode
     */
    async executeHeldSource(watch, source, member_cluster_cid, fire_count) {
        const attribute_id         = this._holdAttributeId(source);
        const member_attribute_cid = `${member_cluster_cid}.${attribute_id}`;

        // ★★ RE-ARMED BEFORE THE ROUTINES RUN, NOT AFTER. The fire below waits
        // for them, so a routine that never finished ended the reminders for
        // good — "garage still open" went quiet with the garage still open. A
        // routine that clears the condition itself still ends the episode: its
        // falling edge cancels the re-armed hold like any other.
        this._rearmHeldSource(watch, source, member_cluster_cid, fire_count);

        // Modifiers gate whether routines run this cycle (evaluated at fire
        // time). A blocked cycle has already re-armed above — the episode is
        // not over just because this occurrence did not run.
        if (await this._modifiersPass(watch, 'Hold source on', 'skipping routines this cycle')) {
            const source_group_cid = this._sourceGroupCid(source);

            const watch_event_id = this._recordWatchFire(watch, {
                source:      'system',
                target_cid:  member_attribute_cid,
                new_value:   String(source.internal_value),
                metadata:    { hold_duration_seconds: source.hold_duration_seconds },
            });

            const duration_seconds = source.hold_duration_seconds ?? 0;
            const context = {
                ...await this._buildContext(watch, member_attribute_cid, source.internal_value, 0, null, source_group_cid),
                parent_event_id:  watch_event_id,
                // Hold-specific context for alert templates
                // ("{source_device_name} has been open for {duration}").
                duration_seconds,
                duration:         formatDurationHMS(duration_seconds),
            };

            await this._fireActions(watch, source.source_cid, context, count =>
                `Hold source on "${watch.name}" fired ${count} action(s) for ${member_cluster_cid}`);
        }
    }

    /**
     * Arm the next reminder of a recurring hold source: recurring interval set,
     * condition still holds, cap not reached. max_repeats is the TOTAL fires
     * allowed per episode (counting this one); null = unlimited.
     */
    _rearmHeldSource(watch, source, member_cluster_cid, fire_count) {
        const next_count   = fire_count + 1;
        const cap_reached  = source.max_repeats != null && next_count >= source.max_repeats;

        if (source.recurring_interval_minutes
            && this._holdConditionHolds(source, member_cluster_cid)
            && !cap_reached) {
            const interval_seconds = source.recurring_interval_minutes * 60;
            this.app.Timer.startHold(
                watch.watch_cid,
                source.source_cid,
                member_cluster_cid,
                interval_seconds,
                () => this.executeHeldSource(watch, source, member_cluster_cid, next_count)
            );
            log(this.app, 'INFO', 'Watch',
                `Hold source on "${watch.name}" re-armed for ${member_cluster_cid} — next fire in ${source.recurring_interval_minutes} min`);
        }
    }

    /**
     * Extract the numeric/string attribute_id segment from a hold source.
     * Cluster source: last segment of the attribute_cid.
     * Group source ("group_cid:attribute_id"): the part after the colon.
     *
     * @param {object} source - watch_source row
     * @returns {string}
     */
    _holdAttributeId(source) {
        if (source.target_type === 'group') {
            return attrSuffixOf(source.target_cid) ?? '';
        }
        // Cluster hold sources store the attribute_cid (depth 6) as target_cid.
        return String(parseId(source.target_cid).attribute_id);
    }

    /**
     * Whether a hold source's condition currently holds for a given member,
     * read from live in-memory state. Used before re-arming a recurring hold so
     * a falling edge that landed while routines were awaited is honoured instead
     * of clobbered by an unconditional re-arm.
     *
     * @param {object} source             - watch_source row
     * @param {string} member_cluster_cid - cluster owning the condition attribute
     * @returns {boolean}
     */
    _holdConditionHolds(source, member_cluster_cid) {
        const attribute_id = Number(this._holdAttributeId(source));
        const current = this.app.DeviceService.getCluster(member_cluster_cid)?.getAttribute(attribute_id) ?? null;
        return this._checkCondition(source, current);
    }

    // ========================================================================
    // DO SOURCES (fire_mode='schedule_do')
    // ========================================================================
    // Clock-driven sources with no device condition. ScheduleDoEngine owns
    // occurrence computation and arming (per Do source); it calls this on each
    // fire. Modifiers are evaluated at fire time, so the mode / Allow-schedule
    // modifiers gate which occurrences actually run — one code path with
    // change/hold sources. A Do source carries its own run-list (the Do-grid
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
            // changes. It is an autonomous origin — DeviceService._AUTONOMOUS_ORIGINS.
            initiated_by: ORIGIN.SCHEDULE_DO,
            metadata:     { schedule: fired_label },
        });

        // No firing device/attribute exists for a Do source, so the context
        // is built inline rather than via _buildContext (which needs one). A
        // Do schedule acts on its target set via groups, not '@watch'.
        const context = {
            routine_cid:             null,
            origin:                  ORIGIN.SCHEDULE_DO,
            run_by:            watch.watch_cid,
            source_cluster_cid:  null,
            source_attribute_id: null,
            source_value:        null,
            source_device_name:  watch.name,
            source_group_cid:    null,
            source_group_name:   null,
            depth:                   0,
            dry_run:                 false,
            started_at:              new Date().toISOString(),
            user_initiated:          0,
            user_initiated_at:       null,
            parent_event_id:         watch_event_id,
        };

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
    //   No fire_mode. `hold` asks "has this stayed true for N seconds", which an
    //   instant cannot answer; `recurring` and `schedule_do` are clock-driven.
    //   The column is therefore not consulted on this path — the mode is derived
    //   from target_type rather than adding a value that only means "not the
    //   others".
    //
    //   No AND across sources. _evaluateSources resolves an AND-sibling by
    //   reading its CURRENT value, and an event has no current value to read.
    //   The combining an event needs is between the FIELDS of one payload, and
    //   that is what watch_source_field holds.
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
        const candidates = await this._findCandidateEventWatches(target_cid);

        if (candidates.length === 0) return false;

        log(this.app, 'DEBUG', 'Watch',
            `Found ${candidates.length} candidate watch(s) for event ${target_cid}`);

        // Serial and awaited, unlike the attribute path's configurable
        // parallel/serial dispatch. onClusterEvent is already dispatched
        // fire-and-forget by ProtocolAdapter (`safe(...)`, never awaited), so
        // nothing upstream is being held while these run, and the driving case
        // wants the mode actually SET before this returns.
        // ★ ONE WATCH, ONE RUN — unless it is an EACH watch. Two event Whens on
        // one ANY watch can both match a payload (Button1 in one, "any button"
        // in another), and each used to fire the watch's single Run again.
        // Under EACH they are separate pairs, so every match fires its own.
        let fired = false;
        const firedWatches = new Set();
        for (const { watch, source, conditions } of candidates) {
            if (watch.source_logic !== 'each' && firedWatches.has(watch.watch_cid)) continue;
            try {
                if (await this._fireEventSource(watch, source, conditions, cluster_cid,
                                                fields, event_name, cluster_event_log_id)) {
                    fired = true;
                    firedWatches.add(watch.watch_cid);
                }
            } catch (err) {
                log(this.app, 'ERROR', 'Watch',
                    `Event watch evaluation failed: ${err?.message ?? err}`);
            }
        }
        return fired;
    }

    /**
     * Enabled, non-dangling watches with an event source aimed at this event,
     * each with its own field conditions.
     *
     * @param {string} target_cid - "<cluster_cid>:<cluster_event_id>"
     * @returns {Promise<Array<{watch: object, source: object, conditions: object[]}>>}
     */
    async _findCandidateEventWatches(target_cid) {
        const rows = await this.app.Database.all(
            `SELECT t.watch_cid, t.name, t.source_logic,
                    ts.source_cid AS src_source_cid
               FROM watch t
               JOIN watch_source ts ON ts.watch_cid = t.watch_cid
              WHERE ts.target_type = 'event'
                AND ts.target_cid  = ?
                AND t.enabled      = 1
                AND t.is_dangling  = 0
                AND ts.enabled     = 1
              ORDER BY t.watch_cid, ts.evaluation_order`,
            [target_cid]
        );

        if (rows.length === 0) return [];

        const placeholders = rows.map(() => '?').join(', ');
        const conditionRows = await this.app.Database.all(
            `SELECT source_cid, field_id, comparison_operator, internal_value, threshold_value
               FROM watch_source_field
              WHERE source_cid IN (${placeholders})
              ORDER BY field_id`,
            rows.map(r => r.src_source_cid)
        );

        const bySource = new Map();
        for (const c of conditionRows) {
            if (!bySource.has(c.source_cid)) bySource.set(c.source_cid, []);
            bySource.get(c.source_cid).push(c);
        }

        return rows.map(row => ({
            watch:      { watch_cid: row.watch_cid, name: row.name, source_logic: row.source_logic ?? 'or' },
            source:     { source_cid: row.src_source_cid, target_cid, target_type: 'event' },
            conditions: bySource.get(row.src_source_cid) ?? [],
        }));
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
     * Match one event source against the payload and, if it matches and the
     * watch's modifiers pass, run its actions.
     *
     * @returns {Promise<boolean>} true if the watch fired
     */
    async _fireEventSource(watch, source, conditions, cluster_cid, fields, event_name, cluster_event_log_id) {
        if (!this._eventFieldsMatch(conditions, fields)) {
            log(this.app, 'DEBUG', 'Watch',
                `Watch "${watch.name}" event field conditions not met — skipping`);
            return false;
        }

        if (!await this._modifiersPass(watch, 'Watch', 'skipping')) return false;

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
        // builder applies — {source_device_name} resolves to the lock, with its
        // location, exactly as it would for an attribute change.
        const context = {
            ...await this._buildContext(watch, cluster_cid, event_name, 0, null, null),
            parent_event_id: watch_event_id,
        };

        await this._fireActions(watch, source.source_cid, context, count =>
            `Watch "${watch.name}" fired ${count} action(s) on ${event_name}${matched ? ` (${matched})` : ''}`);
        return true;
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
    // MODIFIER EVALUATION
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
     * @returns {Promise<boolean>} true if all modifiers pass (or none exist)
     */
    async _evaluateModifiers(watch_cid) {
        const Mods = await this.readMods(watch_cid);

        if (Mods.size === 0) return true;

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

            if (!passed) return false;
        }

        return true;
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

    // ========== Individual modifier checks ==================================

    /**
     * Mode modifier: pass if the active mode's cid or name is in the list.
     * OR logic — any listed mode being active is sufficient.
     *
     * @param {string[]} modeIdentifiers - Array of mode_cid or mode name strings
     * @returns {Promise<boolean>}
     */
    async _checkModeMod(modeIdentifiers) {
        const activeMode = await this.app.Mode?.getActiveMode();

        if (!activeMode) return false;  // Mode modifier present but none is active

        return modeIdentifiers.includes(activeMode.mode_cid) ||
               modeIdentifiers.includes(activeMode.name);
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
    // DANGLING FLAG MANAGEMENT
    // ========================================================================
    // Only REMOVAL writes these — see the matching note on Routine. There is no
    // clear-by-node counterpart any more: it matched on the cid column alone,
    // so an unrelated node coming back online could reset a watch that was
    // dangling for an entirely different reason.

    /**
     * Flag every watch that references clusters or groups belonging to a node
     * that has been REMOVED.
     *
     * @param {object} db       - Database or transaction object
     * @param {string} node_cid
     */
    async flagDanglingByNode(db, node_cid) {
        await db.run(
            `UPDATE watch
             SET is_dangling = 1, dangling_cid = ts.target_cid
             FROM watch_source ts
             WHERE ts.watch_cid = watch.watch_cid
               AND ts.target_cid LIKE ?
               AND ts.target_type = 'cluster'`,
            [`${node_cid}.%`]
        );

        // A group source stores "Group.<uuid>:<attribute_id>", so the join has to
        // accept the suffixed form as well as the bare cid — matching on equality
        // alone silently never matched, and removing a node left every group-based
        // watch pointing at services that no longer existed. Written as a portable
        // OR + LIKE rather than a substring-index call, which spells differently on
        // every SQL server.
        await db.run(
            `UPDATE watch
             SET is_dangling = 1, dangling_cid = cgm.cluster_cid
             FROM watch_source ts
             INNER JOIN cluster_group_member cgm
                     ON cgm.cluster_group_cid = ts.target_cid
                     OR ts.target_cid LIKE cgm.cluster_group_cid || ':%'
             WHERE ts.watch_cid = watch.watch_cid
               AND ts.target_type = 'group'
               AND cgm.cluster_cid LIKE ?`,
            [`${node_cid}.%`]
        );
    }

    // ========================================================================
    // ACTION EXECUTION
    // ========================================================================

    /**
     * Run the routines for the source that fired, in the single order the user
     * arranged them — the rows it owns (owner_cid = source_cid). Actions are
     * stored with on_event '' in the unified `action` table; dispatch lives on
     * Routine.runActions so watches and modes share one execution path.
     *
     * @param {string} source_cid    the firing source
     * @param {object} context       execution context passed to each action
     * @returns {Promise<number>} number of actions run
     */
    // ========================================================================
    // THE FIRE TAIL — one gate, one audit row, one dispatch
    // ========================================================================
    // Every way a watch can fire ends the same three steps: ask the modifiers,
    // write the `watch` audit row, run the run-list. There are four ways in —
    // an attribute change, a hold elapsing, a Do schedule, a cluster event —
    // and each one had its own copy of all three.
    //
    // ★★ THE GATE IS THE REASON THIS IS FACTORED OUT. A modifier is only as
    // wide as the dispatch path it sits on: a gate added to three of four
    // entries applies to three quarters of the product and reports nothing
    // about the quarter it missed. Mode and Allow already ride here, and the
    // next one does too, because there is one place to add it.
    //
    // ⚠ NOT FUSED INTO A SINGLE CALL, deliberately. executeHeldSource re-arms
    // its countdown whether or not the modifiers passed, and the attribute path
    // can detach its actions; a single _fire() would have to grow a flag for
    // each. Three small steps compose; one big one only accumulates parameters.

    /**
     * The modifier gate. False means this occurrence does not run.
     *
     * @param {object} watch
     * @param {string} subject  what is being gated ('Watch', 'Hold source on')
     * @param {string} skipped  what not running is called, for the log line
     */
    async _modifiersPass(watch, subject, skipped) {
        if (await this._evaluateModifiers(watch.watch_cid)) return true;
        log(this.app, 'DEBUG', 'Watch',
            `${subject} "${watch.name}" modifiers not met — ${skipped}`);
        return false;
    }

    /**
     * Write the `watch` audit row and return its event_id, which every caller
     * then hangs its context's parent_event_id on so the timeline reads
     * change → watch → routine.
     *
     * initiated_by defaults to ORIGIN.WATCH; a Do source overrides it with
     * SCHEDULE_DO so the log shows the schedule icon on the resulting device
     * changes (an autonomous origin — see DeviceService._AUTONOMOUS_ORIGINS).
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

    // ★ THE SOURCE THAT FIRED OWNS THE RUN (3009). There is no watch-level list
    // to fall back to: each When carries its own Run, and a watch whose Whens
    // must all be true carries its one Run on every source — so whichever
    // source completed the set runs the same list.
    async _runActions(source_cid, context) {
        return await this.app.Routine.runActions(source_cid, '', context);
    }
}