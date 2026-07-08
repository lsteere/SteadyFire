// ============================================================================
// TRIGGER ENGINE
// ============================================================================
// Owns the full trigger evaluation pipeline:
//   1. Match incoming endpoint events to enabled triggers (direct or group)
//   2. Evaluate all modifiers (mode, schedule, endpoint_state)
//   3. Build rich context for downstream routine execution
//   4. Hand off to Routine for each trigger that passes
//
// Called exclusively by Event.onEndpointAttributeChange() after state has been
// updated and broadcast. Never called directly by protocol adapters or
// the command layer.
//
// Modifier logic:
//   - AND between modifier types  (mode AND schedule must both pass)
//   - OR  within a modifier type  (any listed mode passes; any schedule active)
//
// Does NOT know about:
//   - Protocol wire formats
//   - WebSocket clients or commands
//   - How routines are executed (delegates to this.app.Routine)
// ============================================================================

import { log, buildUUID }        from '../../../shared/Utils.js';
import { parseId }               from '../../../shared/cid.js';
import { formatDurationHMS } from '../../../shared/Shared.js';

export class Trigger {
    constructor(app) {
        this.app = app;
    }

    /** Fetch a trigger row by cid — used by the centralized cid name resolver. */
    async getById(trigger_cid) {
        return await this.app.Database.get(
            `SELECT trigger_cid, name FROM trigger WHERE trigger_cid = ?`, [trigger_cid]
        );
    }

    // ========================================================================
    // ENTRY POINT
    // ========================================================================

    /**
     * Evaluate triggers for an incoming attribute change.
     * Called by Event after DeviceService has updated state and broadcast.
     *
     * @param {string} attribute_cid       - Attribute-level composite ID (depth 6)
     * @param {*}      old_value           - Previous attribute value (null on first report)
     * @param {*}      new_value           - Converted value from ValueResolver
     * @param {number} user_initiated      - 1 if physical user interaction
     * @param {string} user_initiated_at   - ISO timestamp of user action
     * @param {string} attribute_event_id  - EventLog ID of the triggering attribute change
     */
    async evaluateTrigger(attribute_cid, old_value, new_value, user_initiated = 0, user_initiated_at = null, attribute_event_id = null) {
        const candidates = await this._findCandidateTriggers(attribute_cid);

        if (candidates.length === 0) return false;

        log(this.app, 'DEBUG', 'Trigger', `Found ${candidates.length} candidate trigger(s) for ${attribute_cid}`);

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
        const mode = this.app.config?.watches?.execution_mode ?? 'serial';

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
                candidates.map(({ trigger, sources }) =>
                    this._handleEventTrigger(trigger, sources, attribute_cid, old_value, new_value, user_initiated, user_initiated_at, attribute_event_id, true))
            );
            for (const o of outcomes) {
                if (o.status === 'rejected') {
                    log(this.app, 'ERROR', 'Trigger', `Watch evaluation failed: ${o.reason?.message ?? o.reason}`);
                }
            }
            return outcomes.some(o => o.status === 'fulfilled' && o.value);
        }

        // Serial: isolate each watch so one failure can't abort the rest.
        let fired = false;
        for (const { trigger, sources } of candidates) {
            try {
                if (await this._handleEventTrigger(trigger, sources, attribute_cid, old_value, new_value, user_initiated, user_initiated_at, attribute_event_id)) {
                    fired = true;
                }
            } catch (err) {
                log(this.app, 'ERROR', 'Trigger', `Watch evaluation failed: ${err?.message ?? err}`);
            }
        }
        return fired;
    }

    // ── Event trigger handler (original evaluateTrigger loop body) ────────────

    async _handleEventTrigger(trigger, sources, attribute_cid, old_value, new_value, user_initiated, user_initiated_at, attribute_event_id, detachActions = false) {
        // A watch is a set of sources, each with its own fire_mode. An incoming
        // attribute change is dispatched per affected source:
        //
        //   hold sources   — don't fire on the rising edge; they start a per-source
        //                    countdown and fire once the condition has been held
        //                    for hold_duration_seconds (Timer drives the countdown).
        //                    Each hold source runs its own countdown independently.
        //   change sources — fire the instant a rising edge passes the watch's
        //                    source_logic (AND/OR applies among change sources only).
        //   schedule sources — never matched by a device attribute change; they
        //                    fire through ScheduleEngine → fireScheduleSource().
        const changedHoldSources = sources.filter(s =>
            s.fire_mode === 'hold' && this._sourceMatchesAttribute(s, attribute_cid));
        for (const source of changedHoldSources) {
            await this._handleHoldSource(trigger, source, attribute_cid, old_value, new_value);
        }

        const changeSources = sources.filter(s => s.fire_mode === 'change');
        const firingSource  = this._evaluateSources(trigger, changeSources, attribute_cid, old_value, new_value);

        if (!firingSource) {
            // No change source fired now (a hold edge may still have been handled
            // above). Stay quiet unless there were change sources to consider.
            if (changeSources.length > 0) {
                log(this.app, 'DEBUG', 'Trigger',
                    `Trigger "${trigger.name}" change sources not met (no rising edge or AND conditions unmet) — skipping`);
            }
            return false;
        }

        const conditionsMet = await this._evaluateModifiers(trigger.trigger_cid);

        if (!conditionsMet) {
            log(this.app, 'DEBUG', 'Trigger',
                `Trigger "${trigger.name}" modifiers not met — skipping`);
            return false;
        }

        const trigger_event_id = buildUUID('Event');

        this.app.EventLog.record({
            event_id:        trigger_event_id,
            parent_event_id: attribute_event_id,
            event_type:      'trigger',
            source:          user_initiated ? 'user' : 'system',
            target_cid:      attribute_cid,
            new_value:       String(new_value),
            initiated_by:    'trigger',
            metadata:        user_initiated_at
                ? { trigger_name: trigger.name, user_initiated_at }
                : { trigger_name: trigger.name },
        });

        // The firing source's group_cid (if any) is recorded in context for
        // downstream alert template resolution.
        const triggering_group_cid = this._sourceGroupCid(firingSource);

        const context = {
            ...await this._buildContext(trigger, attribute_cid, new_value, user_initiated, user_initiated_at, triggering_group_cid),
            parent_event_id: trigger_event_id,
        };

        // Parallel mode: kick off the routines but don't await them, so the
        // caller (and the per-attribute FIFO above it) isn't held across slow
        // device commands. The watch has already "fired" — its action count is
        // logged when the routines settle.
        if (detachActions) {
            this._runActions(firingSource.source_cid, trigger.trigger_cid, context)
                .then(count => log(this.app, 'INFO', 'Trigger', `Trigger "${trigger.name}" fired ${count} action(s)`))
                .catch(err => log(this.app, 'ERROR', 'Trigger', `Trigger "${trigger.name}" actions failed: ${err?.message ?? err}`));
            return true;
        }

        const count = await this._runActions(firingSource.source_cid, trigger.trigger_cid, context);
        log(this.app, 'INFO', 'Trigger', `Trigger "${trigger.name}" fired ${count} action(s)`);
        return true;
    }

    // ========================================================================
    // CONTEXT BUILDER
    // ========================================================================

    /**
     * Build the execution context that flows through the full routine chain.
     *
     * This is the authoritative context builder for all trigger-driven execution.
     * Routine._buildDefaultContext() is only used for manual invocation.
     *
     * Context shape:
     *   routine_cid              — populated by Routine as it executes each one
     *   triggered_by             — trigger_cid that fired (e.g. "trigger.5")
     *   triggering_cluster_cid   — the cluster whose attribute change matched
     *   triggering_attribute_id  — the specific attribute that changed
     *   triggering_value         — the value that matched the trigger
     *   triggering_device_name   — user-assigned name of the device that fired
     *   triggering_group_cid     — group_cid if triggered via a group source, else null
     *   triggering_group_name    — display name of the group, else null
     *   depth                    — recursion counter, starts at 0
     *   dry_run                  — always false for trigger-driven execution
     *   started_at               — ISO timestamp for log correlation
     *
     * @param {object} trigger               - triggers row
     * @param {string} attribute_cid         - Attribute-level composite ID
     * @param {*}      new_value             - Resolved value that matched
     * @param {number} user_initiated
     * @param {string} user_initiated_at
     * @param {string} triggering_group_cid  - group_cid if this fired via a group source
     * @returns {Promise<object>}
     */
    async _buildContext(trigger, attribute_cid, new_value, user_initiated = 0, user_initiated_at = null, triggering_group_cid = null) {
        // attribute_cid: protocol.fabricId.nodeId.endpointId.clusterId.attributeId
        const parts        = attribute_cid.split('.');
        const cluster_cid  = parts.slice(0, -1).join('.');
        const endpoint_cid = parts.slice(0, -2).join('.');

        // Resolve the owning device's name via the centralized Device API.
        let triggering_device_name = endpoint_cid;
        try {
            triggering_device_name = (await this.app.Device.getName({ endpoint_cid })) || endpoint_cid;
        } catch { /* leave fallback */ }

        // Resolve group name from in-memory index (no DB query needed).
        const triggering_group_name = triggering_group_cid
            ? (this.app.Group.getGroup(triggering_group_cid)?.name ?? null)
            : null;

        return {
            routine_cid:             null,             // set by Routine as each one runs
            origin:                  'trigger',        // origin actor → recorded as initiated_by
            triggered_by:            trigger.trigger_cid,
            triggering_cluster_cid:  cluster_cid,
            triggering_attribute_id: parts[parts.length - 1],
            triggering_value:        new_value,
            triggering_device_name,
            triggering_group_cid,
            triggering_group_name,
            depth:                   0,
            dry_run:                 false,
            started_at:              new Date().toISOString(),
            user_initiated,
            user_initiated_at,
        };
    }

    /**
     * The group_cid a source targets, or null for a direct cluster source.
     * A group source's target_cid is "group_cid:attribute_id".
     *
     * @param {object} source - trigger_source row
     * @returns {string|null}
     */
    _sourceGroupCid(source) {
        return source.target_type === 'group'
            ? source.target_cid.slice(0, source.target_cid.indexOf(':'))
            : null;
    }

    // ========================================================================
    // TRIGGER MATCHING
    // ========================================================================

    /**
     * Find all enabled, non-broken triggers that have at least one source
     * whose target_cid matches the changed attribute. Returns ALL sources
     * for each matched trigger so _evaluateSources can apply AND/OR logic
     * against current in-memory state.
     *
     * Column aliases on trigger_source prevent name collisions with trigger columns.
     *
     * @param {string} attribute_cid
     * @returns {Promise<Array<{trigger: object, sources: object[]}>>}
     */
    async _findCandidateTriggers(attribute_cid) {
        const candidateTriggerCids = new Set();

        // 1. Direct cluster source match (existing path)
        const directRows = await this.app.Database.all(
            `SELECT trigger_cid FROM trigger_source
             WHERE target_cid = ? AND enabled = 1`,
            [attribute_cid]
        );
        for (const row of directRows) candidateTriggerCids.add(row.trigger_cid);

        // 2. Group source match — find groups containing the fired cluster
        const parts              = attribute_cid.split('.');
        const fired_cluster_cid  = parts.slice(0, -1).join('.');
        const fired_attribute_id = parts[parts.length - 1];

        const containingGroups = this.app.Group.getGroupsContaining(fired_cluster_cid);

        if (containingGroups.length > 0) {
            const groupTargetCids = containingGroups.map(g =>
                `${g.cluster_group_cid}:${fired_attribute_id}`
            );
            const placeholders = groupTargetCids.map(() => '?').join(', ');
            const groupRows = await this.app.Database.all(
                `SELECT DISTINCT trigger_cid FROM trigger_source
                 WHERE target_type = 'group'
                   AND target_cid IN (${placeholders})
                   AND enabled = 1`,
                groupTargetCids
            );
            for (const row of groupRows) candidateTriggerCids.add(row.trigger_cid);
        }

        if (candidateTriggerCids.size === 0) return [];

        // 3. Load triggers + all their sources in one query
        const cidList      = [...candidateTriggerCids];
        const placeholders = cidList.map(() => '?').join(', ');

        const rows = await this.app.Database.all(
            `SELECT t.trigger_cid, t.name, t.enabled, t.is_broken, t.source_logic,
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
             FROM trigger t
             JOIN trigger_source ts ON ts.trigger_cid = t.trigger_cid
             WHERE t.trigger_cid IN (${placeholders})
               AND t.enabled   = 1
               AND t.is_broken = 0
               AND ts.enabled  = 1
             ORDER BY t.trigger_cid, ts.evaluation_order`,
            cidList
        );

        // Group rows into { trigger, sources[] } pairs
        const triggerMap = new Map();
        for (const row of rows) {
            if (!triggerMap.has(row.trigger_cid)) {
                triggerMap.set(row.trigger_cid, {
                    trigger: {
                        trigger_cid:  row.trigger_cid,
                        name:         row.name,
                        enabled:      row.enabled,
                        is_broken:    row.is_broken,
                        source_logic: row.source_logic ?? 'or',
                    },
                    sources: [],
                });
            }
            triggerMap.get(row.trigger_cid).sources.push({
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

        return [...triggerMap.values()];
    }

    /**
     * Evaluate a watch's CHANGE sources for the given attribute change, using OR
     * or AND logic as specified by source_logic, and return the source that
     * fired (so its own run-list can override the watch default), or null.
     *
     * OR logic  — fires if any change source whose target matches attribute_cid
     *             has a rising edge (condition became true this change).
     *
     * AND logic — fires if a matching change source has a rising edge AND every
     *             other change source is currently satisfied in memory.
     *
     * @param {object}   trigger        - Trigger row with source_logic field
     * @param {object[]} sources        - the watch's CHANGE-mode sources
     * @param {string}   attribute_cid  - The attribute that just changed
     * @param {*}        old_value      - Previous attribute value
     * @param {*}        new_value      - Current attribute value
     * @returns {object|null} the firing source, or null if none fired
     */
    _evaluateSources(trigger, sources, attribute_cid, old_value, new_value) {
        const logic = trigger.source_logic ?? 'or';

        const changedSources = sources.filter(s => this._sourceMatchesAttribute(s, attribute_cid));

        const firingSource = changedSources.find(s => this._isRisingEdge(s, old_value, new_value));

        if (!firingSource) return null;

        if (logic === 'or') return firingSource;

        if (logic === 'and') {
            const otherSources = sources.filter(s => !changedSources.includes(s));
            const allMet = otherSources.every(s =>
                this._checkCondition(s, this._getCurrentValue(s.target_cid, s.target_type)));
            return allMet ? firingSource : null;
        }

        log(this.app, 'WARN', 'Trigger', `Unknown source_logic "${logic}" on trigger "${trigger.name}" — treating as or`);
        return firingSource;
    }

    /**
     * Returns true only when the condition transitions from false → true.
     * Never fires on first report (old_value null) to avoid spurious triggers
     * on device reconnect.
     *
     * @param {object} source     - trigger_source row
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
     * @param {object} source     - trigger_source row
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
     * @param {object} source        - trigger_source row
     * @param {string} attribute_cid - The attribute that just changed (depth 6)
     * @returns {boolean}
     */
    _sourceMatchesAttribute(source, attribute_cid) {
        if (!source.target_type || source.target_type === 'cluster') {
            return source.target_cid === attribute_cid;
        }
        if (source.target_type === 'group') {
            const parts              = attribute_cid.split('.');
            const fired_cluster_cid  = parts.slice(0, -1).join('.');
            const fired_attribute_id = parts[parts.length - 1];
            const colon     = source.target_cid.indexOf(':');
            const group_cid = source.target_cid.slice(0, colon);
            const attr_id   = source.target_cid.slice(colon + 1);
            return attr_id === fired_attribute_id &&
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
     * @param {object} source - trigger_source row with comparison_operator,
     *                          internal_value, threshold_value
     * @param {*}      value  - Value to test
     * @returns {boolean}
     */
    _checkCondition(source, value) {
        if (value === null || value === undefined) return false;

        const op = source.comparison_operator ?? 'eq';

        if (op === 'eq') {
            return String(value) === String(source.internal_value);
        }

        const v  = parseFloat(value);
        const lo = parseFloat(source.internal_value);

        switch (op) {
            case 'gt':  return v > lo;
            case 'gte': return v >= lo;
            case 'lt':  return v < lo;
            case 'lte': return v <= lo;

            case 'between': {
                const hi = parseFloat(source.threshold_value);
                return v >= lo && v <= hi;
            }

            case 'outside': {
                const hi = parseFloat(source.threshold_value);
                return v < lo || v > hi;
            }

            default:
                log(this.app, 'WARN', 'Trigger',
                    `Unknown comparison_operator "${op}" on source ${source.target_cid} — returning false`);
                return false;
        }
    }

    /**
     * Read the current in-memory value of an attribute.
     * Used by AND logic to check whether non-changed sources are satisfied.
     *
     * @param {string} attribute_cid - Full attribute-level composite ID (depth 6)
     * @returns {*} Current attribute value, or null if not found
     */
    _getCurrentValue(target_cid, target_type) {
        if (target_type === 'group') {
            // target_cid format: "cluster_group_cid:attribute_id"
            const colon    = target_cid.indexOf(':');
            const group_cid = target_cid.slice(0, colon);
            const attr_id   = parseInt(target_cid.slice(colon + 1), 10);
            const group     = this.app.Group.getGroup(group_cid);
            if (!group?.members?.length) return null;
            // Use the first member as a representative for AND-logic checks
            return this.app.DeviceService.CLUSTERS[group.members[0]]?.getAttribute(attr_id) ?? null;
        }
        const { parent_id, attribute_id } = parseId(target_cid);
        return this.app.DeviceService.CLUSTERS[parent_id]?.getAttribute(attribute_id) ?? null;
    }

    // ========================================================================
    // HOLD SOURCES (fire_mode='hold')
    // ========================================================================
    // A hold source fires only after its condition has been held for
    // hold_duration_seconds. Trigger owns all edge detection; the generic Timer
    // scheduler owns the countdown. On the rising edge a countdown starts; on the
    // falling edge it is cancelled; on expiry executeHeldSource runs the watch's
    // modifiers + the source's run-list and decides whether to re-arm. A watch
    // may carry several hold sources — each runs its own countdown independently
    // (keyed in Timer by source_cid + member).
    //
    // Group holds are monitored per member: the firing member's cluster_cid is
    // part of the countdown key AND the context's triggering_cluster_cid, so a
    // routine action targeting '@trigger' acts on exactly the member that held.

    /**
     * Handle an attribute change for one hold source: start the countdown on a
     * rising edge, cancel it on a falling edge.
     *
     * @param {object} trigger        - candidate trigger
     * @param {object} source         - the hold source (with fire_mode='hold' + hold fields)
     * @param {string} attribute_cid  - the attribute that changed (depth 6)
     * @param {*}      old_value
     * @param {*}      new_value
     */
    async _handleHoldSource(trigger, source, attribute_cid, old_value, new_value) {
        // The member that fired — the specific cluster for both cluster and group
        // sources. Doubles as the per-member countdown key and the '@trigger' target.
        const member_cluster_cid = attribute_cid.split('.').slice(0, -1).join('.');

        if (this._isRisingEdge(source, old_value, new_value)) {
            // Don't start the countdown unless the watch's modifiers (mode/time/day/
            // other-device state) are met right now — otherwise an "On stay" source
            // counts down even when its conditions are false. The fire-time check in
            // executeHeldSource stays as a safety net for conditions that change
            // during the hold.
            const conditionsMet = await this._evaluateModifiers(trigger.trigger_cid);
            if (!conditionsMet) {
                log(this.app, 'DEBUG', 'Trigger',
                    `Hold source on "${trigger.name}" rising edge ignored — modifiers not met`);
                return;
            }

            const duration = source.hold_duration_seconds ?? 0;
            this.app.Timer.startHold(
                trigger.trigger_cid,
                source.source_cid,
                member_cluster_cid,
                duration,
                () => this.executeHeldSource(trigger, source, member_cluster_cid, 0)
            );
            log(this.app, 'DEBUG', 'Trigger',
                `Hold source on "${trigger.name}" started countdown for ${member_cluster_cid}`);
            return;
        }

        if (this._isFallingEdge(source, old_value, new_value)) {
            this.app.Timer.cancelHold(trigger.trigger_cid, source.source_cid, member_cluster_cid);
        }
    }

    /**
     * Fire a hold source once its countdown has elapsed (the Timer onFire callback).
     * Evaluates modifiers at fire time, runs the source's run-list, then re-arms if
     * the source is recurring, the condition still holds, and the repeat cap is
     * not yet reached.
     *
     * @param {object} trigger             - candidate trigger
     * @param {object} source              - the hold source (with hold fields)
     * @param {string} member_cluster_cid  - the member that held the condition
     * @param {number} fire_count          - alerts already fired this episode
     */
    async executeHeldSource(trigger, source, member_cluster_cid, fire_count) {
        const attribute_id         = this._holdAttributeId(source);
        const member_attribute_cid = `${member_cluster_cid}.${attribute_id}`;

        // Modifiers gate whether routines run this cycle (evaluated at fire time).
        const conditionsMet = await this._evaluateModifiers(trigger.trigger_cid);

        if (conditionsMet) {
            const triggering_group_cid = this._sourceGroupCid(source);

            const trigger_event_id = buildUUID('Event');
            this.app.EventLog.record({
                event_id:        trigger_event_id,
                parent_event_id: null,
                event_type:      'trigger',
                source:          'system',
                target_cid:      member_attribute_cid,
                new_value:       String(source.internal_value),
                initiated_by:    'trigger',
                metadata:        { trigger_name: trigger.name, hold_duration_seconds: source.hold_duration_seconds },
            });

            const duration_seconds = source.hold_duration_seconds ?? 0;
            const context = {
                ...await this._buildContext(trigger, member_attribute_cid, source.internal_value, 0, null, triggering_group_cid),
                parent_event_id:  trigger_event_id,
                // Hold-specific context for alert templates
                // ("{triggering_device_name} has been open for {duration}").
                duration_seconds,
                duration:         formatDurationHMS(duration_seconds),
            };

            const count = await this._runActions(source.source_cid, trigger.trigger_cid, context);
            log(this.app, 'INFO', 'Trigger',
                `Hold source on "${trigger.name}" fired ${count} action(s) for ${member_cluster_cid}`);
        } else {
            log(this.app, 'DEBUG', 'Trigger',
                `Hold source on "${trigger.name}" modifiers not met — skipping routines this cycle`);
        }

        // Re-arm: recurring interval set, condition still holds, cap not reached.
        // max_repeats is the TOTAL fires allowed per episode (counting this one);
        // null = unlimited.
        const next_count   = fire_count + 1;
        const cap_reached  = source.max_repeats != null && next_count >= source.max_repeats;

        if (source.recurring_interval_minutes
            && this._holdConditionHolds(source, member_cluster_cid)
            && !cap_reached) {
            const interval_seconds = source.recurring_interval_minutes * 60;
            this.app.Timer.startHold(
                trigger.trigger_cid,
                source.source_cid,
                member_cluster_cid,
                interval_seconds,
                () => this.executeHeldSource(trigger, source, member_cluster_cid, next_count)
            );
            log(this.app, 'INFO', 'Trigger',
                `Hold source on "${trigger.name}" re-armed for ${member_cluster_cid} — next fire in ${source.recurring_interval_minutes} min`);
        }
    }

    /**
     * Extract the numeric/string attribute_id segment from a hold source.
     * Cluster source: last segment of the attribute_cid.
     * Group source ("group_cid:attribute_id"): the part after the colon.
     *
     * @param {object} source - trigger_source row
     * @returns {string}
     */
    _holdAttributeId(source) {
        if (source.target_type === 'group') {
            return source.target_cid.slice(source.target_cid.indexOf(':') + 1);
        }
        return source.target_cid.split('.').pop();
    }

    /**
     * Whether a hold source's condition currently holds for a given member,
     * read from live in-memory state. Used before re-arming a recurring hold so
     * a falling edge that landed while routines were awaited is honoured instead
     * of clobbered by an unconditional re-arm.
     *
     * @param {object} source             - trigger_source row
     * @param {string} member_cluster_cid - cluster owning the condition attribute
     * @returns {boolean}
     */
    _holdConditionHolds(source, member_cluster_cid) {
        const attribute_id = Number(this._holdAttributeId(source));
        const current = this.app.DeviceService.getCluster(member_cluster_cid)?.getAttribute(attribute_id) ?? null;
        return this._checkCondition(source, current);
    }

    // ========================================================================
    // SCHEDULE SOURCES (fire_mode='schedule')
    // ========================================================================
    // Clock-driven sources with no device condition. ScheduleEngine owns
    // occurrence computation and arming (per schedule source); it calls this on
    // each fire. Modifiers are evaluated at fire time, so the mode / schedule
    // modifiers gate which occurrences actually run — one code path with
    // change/hold sources. A schedule source carries its own run-list (the
    // program-grid per-row Run), which overrides the watch default.

    /**
     * Fire a schedule source (ScheduleEngine's onFire callback).
     *
     * @param {object} trigger     - the owning trigger row
     * @param {object} source      - the schedule source (fire_mode='schedule')
     * @param {string} fired_label - human label of the occurrence ("21:30",
     *                               "sunset -30m") for the event log
     * @returns {Promise<boolean>} true if actions ran (modifiers passed)
     */
    async fireScheduleSource(trigger, source, fired_label = null) {
        const conditionsMet = await this._evaluateModifiers(trigger.trigger_cid);

        if (!conditionsMet) {
            log(this.app, 'DEBUG', 'Trigger',
                `Schedule source on "${trigger.name}" modifiers not met — skipping this occurrence`);
            return false;
        }

        const trigger_event_id = buildUUID('Event');
        this.app.EventLog.record({
            event_id:        trigger_event_id,
            parent_event_id: null,
            event_type:      'trigger',
            source:          'system',
            target_cid:      source.source_cid,
            new_value:       fired_label,
            initiated_by:    'trigger',
            metadata:        { trigger_name: trigger.name, schedule: fired_label },
        });

        // No triggering device/attribute exists for a schedule, so the context
        // is built inline rather than via _buildContext (which needs one). A
        // schedule program acts on its target set via groups, not '@trigger'.
        const context = {
            routine_cid:             null,
            origin:                  'trigger',
            triggered_by:            trigger.trigger_cid,
            triggering_cluster_cid:  null,
            triggering_attribute_id: null,
            triggering_value:        null,
            triggering_device_name:  trigger.name,
            triggering_group_cid:    null,
            triggering_group_name:   null,
            depth:                   0,
            dry_run:                 false,
            started_at:              new Date().toISOString(),
            user_initiated:          0,
            user_initiated_at:       null,
            parent_event_id:         trigger_event_id,
        };

        const count = await this._runActions(source.source_cid, trigger.trigger_cid, context);
        log(this.app, 'INFO', 'Trigger',
            `Schedule source on "${trigger.name}" fired ${count} action(s)${fired_label ? ` (${fired_label})` : ''}`);
        return true;
    }

    // ========================================================================
    // MODIFIER EVALUATION
    // ========================================================================

    /**
     * Evaluate every modifier row for a trigger.
     * All modifier types must pass (AND logic between types).
     * Within a single type, OR logic applies (any entry passing is sufficient).
     *
     * Supported modifier types:
     *   'mode'           — active mode must be one of the listed mode_cids/names
     *   'schedule'       — now must be inside one of the listed reusable Schedules
     *   'endpoint_state' — at least one listed endpoint must match the condition
     *
     * Unknown modifier types log a warning but do NOT block the trigger,
     * keeping the system forward-compatible as new types are added.
     *
     * @param {string} trigger_cid
     * @returns {Promise<boolean>} true if all modifiers pass (or none exist)
     */
    async _evaluateModifiers(trigger_cid) {
        const mods = await this.app.Database.all(
            `SELECT modifier, value FROM trigger_mod WHERE trigger_cid = ?`,
            [trigger_cid]
        );

        if (mods.length === 0) return true;

        for (const mod of mods) {
            let values;
            try {
                values = JSON.parse(mod.value);
            } catch {
                log(this.app, 'ERROR', 'Trigger',
                    `Invalid JSON in trigger_mod for ${trigger_cid}: ${mod.value}`);
                continue;  // Malformed modifier — don't block
            }

            let passed = false;

            switch (mod.modifier) {
                case 'mode':
                    passed = await this._checkModeMod(values);
                    break;

                case 'schedule':
                    passed = await this._checkScheduleMod(values);
                    break;

                case 'endpoint_state':
                    passed = this._checkEndpointStateMod(values);
                    break;

                default:
                    log(this.app, 'WARN', 'Trigger',
                        `Unknown modifier type: "${mod.modifier}" on trigger ${trigger_cid} — ignoring`);
                    passed = true;  // Unknown types don't block — forward-compatible
            }

            if (!passed) return false;
        }

        return true;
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
     * Schedule modifier: pass if the current time is inside at least one of the
     * referenced reusable Schedules (App.Schedule predicate). OR logic — any
     * listed schedule being active is sufficient.
     *
     * @param {string[]} scheduleCids
     * @returns {Promise<boolean>}
     */
    async _checkScheduleMod(scheduleCids) {
        if (!Array.isArray(scheduleCids) || scheduleCids.length === 0) return false;
        for (const cid of scheduleCids) {
            if (await this.app.Schedule?.isActive(cid)) return true;
        }
        return false;
    }

    /**
     * Endpoint-state modifier: pass if at least one listed endpoint currently
     * has the specified attribute value. OR logic across conditions.
     *
     * @param {Array<{endpoint_cid: string, attribute: string, value: *}>} conditions
     * @returns {boolean}
     */
    _checkEndpointStateMod(conditions) {
        for (const condition of conditions) {
            const ep = this.app.DeviceService.getEndpoint(condition.endpoint_cid);
            if (!ep) continue;

            if (String(ep.state[condition.attribute]) === String(condition.value)) {
                return true;
            }
        }

        return false;
    }

    // ========================================================================
    // BROKEN FLAG MANAGEMENT
    // ========================================================================

    /**
     * Set is_broken = 1 on all trigger records that reference clusters or groups
     * belonging to the given node.
     *
     * @param {object} db       - Database or transaction object
     * @param {string} node_cid
     */
    async flagBrokenByNode(db, node_cid) {
        await db.run(
            `UPDATE trigger
             SET is_broken = 1, broken_cid = ts.target_cid
             FROM trigger_source ts
             WHERE ts.trigger_cid = trigger.trigger_cid
               AND ts.target_cid LIKE ?
               AND ts.target_type = 'cluster'`,
            [`${node_cid}.%`]
        );

        await db.run(
            `UPDATE trigger
             SET is_broken = 1, broken_cid = cgm.cluster_cid
             FROM trigger_source ts
             INNER JOIN cluster_group_member cgm ON cgm.cluster_group_cid = ts.target_cid
             WHERE ts.trigger_cid = trigger.trigger_cid
               AND ts.target_type = 'group'
               AND cgm.cluster_cid LIKE ?`,
            [`${node_cid}.%`]
        );
    }

    /**
     * Clear is_broken on all trigger records that were flagged due to this node.
     *
     * @param {object} db       - Database or transaction object
     * @param {string} node_cid
     */
    async clearBrokenByNode(db, node_cid) {
        await db.run(
            `UPDATE trigger
             SET is_broken = 0, broken_cid = NULL
             WHERE broken_cid LIKE ?`,
            [`${node_cid}.%`]
        );
    }

    // ========================================================================
    // ACTION EXECUTION
    // ========================================================================

    /**
     * Run the actions — routines AND alerts — for the source that fired, in the
     * single order the user arranged them. Per-source runs override the watch
     * default: if the firing source owns action rows (owner_cid = source_cid),
     * those run; otherwise the watch-level default (owner_cid = trigger_cid).
     * Actions are stored with on_event '' in the unified `action` table; dispatch
     * lives on Routine.runActions so triggers and modes share one execution path.
     *
     * @param {string} source_cid    the firing source (null for legacy callers)
     * @param {string} trigger_cid   the owning watch (the default run-list)
     * @param {object} context       execution context passed to each action
     * @returns {Promise<number>} number of actions run
     */
    async _runActions(source_cid, trigger_cid, context) {
        const own = source_cid && await this.app.Database.get(
            `SELECT 1 AS present FROM action WHERE owner_cid = ? LIMIT 1`, [source_cid]);
        const owner_cid = own ? source_cid : trigger_cid;
        return await this.app.Routine.runActions(owner_cid, '', context);
    }
}