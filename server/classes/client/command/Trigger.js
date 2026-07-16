import { CommandError, requireParams, _resolveEndpointAttrRows, _buildTriggerAttrs } from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { parseId, buildId } from '../../../../shared/cid.js';
import { buildUUID } from '../../../../shared/Utils.js';

// ============================================================================
// TRIGGER HANDLERS
// ============================================================================

export function triggerHandlers(app) {

    // Resolves the display_value for a single trigger_source row. Only device
    // sources (cluster/group) carry a mappable value; schedule/moment sources
    // have no value to resolve.
    async function resolveSourceDisplayValue(source) {
        if (source.fire_mode === 'schedule' ||
            (source.target_type && source.target_type !== 'cluster' && source.target_type !== 'group')) {
            return null;
        }
        if (!source.target_cid || source.internal_value == null) return source.internal_value;
        const { protocol, cluster_id, attribute_id, endpoint_cid } = parseId(source.target_cid);
        const epRow = await app.Database.get(
            `SELECT endpoint_type_id FROM endpoint WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        const endpoint_type_id = epRow?.endpoint_type_id ?? 0;
        const cadRow = await app.Database.get(
            `SELECT internal_value FROM cluster_adapter_dict
             WHERE protocol = ? AND cluster_id = ? AND attribute_id = ? AND internal_value = ?
               AND (endpoint_type_id = ? OR endpoint_type_id = 0)
             ORDER BY endpoint_type_id DESC
             LIMIT 1`,
            [protocol, cluster_id, attribute_id, source.internal_value, endpoint_type_id]
        );
        return cadRow?.internal_value ?? source.internal_value;
    }

    // Attach every modifier row to a trigger projection: mode_modifier (with
    // resolved names) and schedule_cids. Shared by GET and GET_ALL.
    async function attachTriggerMods(trigger, modeMap = null) {
        const rows = await app.Database.all(
            `SELECT modifier, value FROM trigger_mod WHERE trigger_cid = ?`,
            [trigger.trigger_cid]
        );

        trigger.mode_modifier = null;
        trigger.schedule_cids = null;

        for (const row of rows) {
            let value;
            try { value = JSON.parse(row.value); } catch { continue; }

            if (row.modifier === 'mode') {
                if (!modeMap) {
                    const allModes = app.Mode ? await app.Mode.getAllModes() : [];
                    modeMap = new Map(allModes.map(m => [m.mode_cid, m.name]));
                }
                trigger.mode_modifier = value.map(cid => ({ mode_cid: cid, name: modeMap.get(cid) ?? cid }));
            } else if (row.modifier === 'schedule') {
                trigger.schedule_cids = value;
            }
        }
    }

    // Attach the watch's headline next fire: the earliest armed edge across its
    // schedule sources (null if it has none). Per-source next fires are attached
    // alongside the source rows.
    async function attachScheduleTimes(trigger) {
        trigger.next_fire_at = app.ScheduleEngine?.nextFireAt(trigger.trigger_cid) ?? null;
    }

    // Enrich loaded trigger_source rows for the client: a display_value for
    // device sources, and the armed next_fire_at for schedule sources.
    async function projectSources(sourceRows) {
        return await Promise.all(sourceRows.map(async s => ({
            ...s,
            display_value: await resolveSourceDisplayValue(s),
            next_fire_at:  s.fire_mode === 'schedule'
                ? (app.ScheduleEngine?.nextFireForSource(s.source_cid) ?? null)
                : null,
        })));
    }

    // Attach per-source run-lists (the program-grid per-row Run) to an already
    // projected `trigger.sources`. Actions owned by a source_cid override the
    // watch default at fire time. Loaded in one query and split per source; a
    // source with no own rows gets `run: []`. Shared by TRIGGER_GET (single
    // detail) and TRIGGER_GET_ALL (so the device "Control this" reverse lens can
    // see schedule-program routines list-wide).
    async function attachSourceRuns(trigger) {
        const sourceCids = (trigger.sources || []).map(s => s.source_cid);
        if (sourceCids.length === 0) return;
        const ph      = sourceCids.map(() => '?').join(', ');
        const runRows = await app.Database.all(
            `SELECT a.owner_cid, a.action_cid, a.execution_order, a.enabled,
                    r.name AS routine_name, al.name AS alert_name
             FROM action a
             LEFT JOIN routine r  ON r.routine_cid = a.action_cid
             LEFT JOIN alert_ al  ON al.alert_id   = a.action_cid
             WHERE a.owner_cid IN (${ph})
             ORDER BY a.execution_order`,
            sourceCids
        );
        const runBySource = {};
        for (const row of runRows) {
            (runBySource[row.owner_cid] ??= []).push({
                action_cid:      row.action_cid,
                name:            row.routine_name ?? row.alert_name,
                kind:            row.routine_name != null ? 'routine' : 'alert',
                execution_order: row.execution_order,
                enabled:         row.enabled,
            });
        }
        for (const s of trigger.sources) s.run = runBySource[s.source_cid] ?? [];
    }

    // Replace a trigger's time-window / day-of-week modifier rows and schedule
    // fire times. Shared by CREATE and UPDATE; only acts on params that are
    // present, except schedule rows which are always cleared for non-schedule
    // types (a type switch must not leave stale fire times).
    // Insert an owner's linked actions in list order. Routines AND alerts share
    // the unified `action` table; the cid prefix carries the kind, so one INSERT
    // covers both. on_event is '' for triggers (the only owner that bulk-writes
    // here today). `actions` is an array of { id } in user order.
    async function insertOwnerActions(tx, owner_cid, actions, on_event = '') {
        // (owner_cid, action_cid, on_event) is unique — an owner never runs the
        // same action twice, so dedupe by id (keeping first order) rather than let
        // a duplicated list violate the constraint. Order stays contiguous.
        const seen = new Set();
        let order  = 0;
        for (const a of actions) {
            if (seen.has(a.id)) continue;
            seen.add(a.id);
            await tx.run(
                `INSERT INTO action (owner_cid, action_cid, on_event, execution_order, enabled)
                 VALUES (?, ?, ?, ?, ?)`,
                [owner_cid, a.id, on_event, ++order, a.enabled === 0 ? 0 : 1]
            );
        }
    }

    // Insert a watch's sources, each with a server-assigned surrogate source_cid
    // and its own per-source fire_mode:
    //   'change'   — device condition, fires on the rising edge (default)
    //   'hold'     — device condition held N seconds (hold_* params)
    //   'schedule' — a clock edge: an inline moment (target_type='moment',
    //                time_spec=<TimeSpec JSON>). A named reusable Schedule is a
    //                gating modifier, never a fire source.
    // A source may carry its own run-list (`actions`) — the program-grid per-row
    // Run — stored in `action` with owner_cid = source_cid (overrides the watch
    // default at fire time). Shared by CREATE and UPDATE.
    async function insertSources(tx, trigger_cid, sources, now) {
        for (let i = 0; i < (sources?.length ?? 0); i++) {
            const s          = sources[i];
            const source_cid = buildUUID('Tsrc');
            const fire_mode  = ['change', 'hold', 'schedule'].includes(s.fire_mode) ? s.fire_mode : 'change';
            const isHold     = fire_mode === 'hold';
            const isSchedule = fire_mode === 'schedule';
            const holdInt    = (v) => isHold && v != null ? parseInt(v, 10) : null;
            const time_spec  = s.time_spec == null ? null
                : (typeof s.time_spec === 'string' ? s.time_spec : JSON.stringify(s.time_spec));

            await tx.run(
                `INSERT INTO trigger_source
                       (source_cid, trigger_cid, target_cid, target_type, internal_value,
                        enabled, created_at, evaluation_order, comparison_operator, threshold_value,
                        fire_mode, hold_duration_seconds, recurring_interval_minutes, max_repeats,
                        time_spec)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    source_cid, trigger_cid,
                    s.target_cid ?? null,
                    s.target_type ?? (isSchedule ? 'moment' : 'cluster'),
                    isSchedule ? null : (s.internal_value ?? null),
                    s.enabled === 0 ? 0 : 1,
                    now, i + 1,
                    isSchedule ? null : (s.comparison_operator ?? 'eq'),
                    s.threshold_value ?? null,
                    fire_mode,
                    holdInt(s.hold_duration_seconds),
                    holdInt(s.recurring_interval_minutes),
                    holdInt(s.max_repeats),
                    isSchedule ? time_spec : null,
                ]
            );

            // Per-source run override (program-grid per-row Run).
            if (s.actions?.length) await insertOwnerActions(tx, source_cid, s.actions);
        }
    }

    return {

        // Returns all triggers enriched for the list view.
        // Includes routine_count, sources array (with display_value), and resolved mode_modifier (or null).
        // Order: broken last, then name ASC.
        [COMMANDS.TRIGGER_GET_ALL]: async (_params, _user) => {
            const triggers = await app.Database.all(
                `SELECT t.*,
                        (SELECT COUNT(*) FROM action a
                         WHERE a.owner_cid = t.trigger_cid
                            OR a.owner_cid IN (SELECT source_cid FROM trigger_source
                                               WHERE trigger_cid = t.trigger_cid)) AS routine_count
                 FROM trigger t
                 ORDER BY t.is_broken ASC, t.name ASC`
            );

            const allModes = app.Mode ? await app.Mode.getAllModes() : [];
            const modeMap  = new Map(allModes.map(m => [m.mode_cid, m.name]));

            for (const trigger of triggers) {
                await attachTriggerMods(trigger, modeMap);
                await attachScheduleTimes(trigger);

                const sourceRows = await app.Database.all(
                    `SELECT * FROM trigger_source WHERE trigger_cid = ? ORDER BY evaluation_order, created_at`,
                    [trigger.trigger_cid]
                );
                trigger.sources = await projectSources(sourceRows);
                await attachSourceRuns(trigger);

                const routineRows = await app.Database.all(
                    `SELECT a.action_cid AS routine_cid
                     FROM action a
                     JOIN routine r ON r.routine_cid = a.action_cid
                     WHERE a.owner_cid = ?`,
                    [trigger.trigger_cid]
                );
                trigger.routine_cids = routineRows.map(r => r.routine_cid);

                // Watch-default alerts (fired directly, no routine wrapper) —
                // mirror routine_cids so the behaviors lens can list them the
                // same way it lists routines.
                const alertRows = await app.Database.all(
                    `SELECT a.action_cid AS alert_id
                     FROM action a
                     JOIN alert_ al ON al.alert_id = a.action_cid
                     WHERE a.owner_cid = ?`,
                    [trigger.trigger_cid]
                );
                trigger.alert_ids = alertRows.map(r => r.alert_id);

                // Live hold-countdown state (source_cid/member/started_at/fire_at)
                // so the card can render running countdowns; empty if none held.
                trigger.active_holds = app.Timer?.getActiveHolds?.(trigger.trigger_cid) ?? [];
            }

            return { triggers };
        },

        // Returns a single trigger with full detail: routines and mode_modifier.
        [COMMANDS.TRIGGER_GET]: async (params, user) => {
            requireParams(params, ['trigger_cid']);

            const trigger = await app.Database.get(
                `SELECT * FROM trigger WHERE trigger_cid = ?`,
                [params.trigger_cid]
            );
            if (!trigger) throw new CommandError(ERRORS.TRIGGER_NOT_FOUND, `Trigger not found: ${params.trigger_cid}`);

            // Linked routines and alerts both live in the unified `action` table
            // (on_event '' for triggers); the INNER JOIN to each target table
            // splits them by kind without needing the cid prefix here.
            trigger.routines = await app.Database.all(
                `SELECT a.owner_cid AS trigger_cid, a.action_cid AS routine_cid,
                        r.name, a.execution_order, a.enabled
                 FROM action a
                 JOIN routine r ON r.routine_cid = a.action_cid
                 WHERE a.owner_cid = ?
                 ORDER BY a.execution_order`,
                [trigger.trigger_cid]
            );
            // Mirror TRIGGER_GET_ALL's flat routine_cids so every consumer (the
            // device "Control" reverse lens) sees one canonical shape regardless
            // of which endpoint fetched the trigger.
            trigger.routine_cids = trigger.routines.map(r => r.routine_cid);

            // Alerts fired directly by this watch (no routine wrapper).
            trigger.alerts = await app.Database.all(
                `SELECT a.action_cid AS alert_id, al.name, a.execution_order, a.enabled
                 FROM action a
                 JOIN alert_ al ON al.alert_id = a.action_cid
                 WHERE a.owner_cid = ?
                 ORDER BY a.execution_order`,
                [trigger.trigger_cid]
            );

            await attachTriggerMods(trigger);
            await attachScheduleTimes(trigger);

            const sourceRows = await app.Database.all(
                `SELECT * FROM trigger_source WHERE trigger_cid = ? ORDER BY evaluation_order, created_at`,
                [trigger.trigger_cid]
            );
            trigger.sources = await projectSources(sourceRows);
            await attachSourceRuns(trigger);

            trigger.active_holds = app.Timer?.getActiveHolds?.(trigger.trigger_cid) ?? [];

            return { trigger };
        },

        // Returns triggerable attribute+value pairs for an endpoint.
        // Drives from attribute_dict (not cluster_adapter_dict) so all supported
        // attributes appear, not just those with mapped values.
        // LEFT JOINs cluster_adapter_dict to add mapped display values where they exist.
        // Only includes attributes the device actually has in the in-memory index.
        [COMMANDS.TRIGGER_GET_ENDPOINT_ATTRS]: async (params, user) => {
            requireParams(params, ['endpoint_cid']);

            const { endpoint_cid } = params;
            const { protocol }     = parseId(endpoint_cid);

            // Look up endpoint_type_id from the persisted endpoint table
            const epRow = await app.Database.get(
                `SELECT endpoint_type_id FROM endpoint WHERE endpoint_cid = ?`,
                [endpoint_cid]
            );
            if (!epRow) return { attrs: [] };

            const { endpoint_type_id } = epRow;

            // Collect clusters for this endpoint from the in-memory index and build
            // a set of (cluster_id, attribute_id) pairs the device actually supports.
            const allClusters = app.DeviceService.getAllClusters();
            const epClusters  = Object.values(allClusters)
                .filter(cl => cl.cluster_cid.startsWith(endpoint_cid + '.'));

            if (epClusters.length === 0) return { attrs: [] };

            const supportedAttrs = new Set();
            for (const Cluster of epClusters) {
                for (const attr_id of Cluster.getAttributeIds()) {
                    supportedAttrs.add(`${Cluster.cluster_id}.${attr_id}`);
                }
            }

            const cluster_ids = epClusters.map(cl => cl.cluster_id);

            // One row per attribute+value combination (mapped → one row per
            // value; non-mapped → one row with null internal_value).
            const rows = await _resolveEndpointAttrRows(app, {
                endpoint_type_id, protocol, cluster_ids, kind: 'trigger', supportedAttrs,
            });
            const attrs = _buildTriggerAttrs(rows,
                row => buildId(endpoint_cid, row.cluster_id, row.attribute_id));

            return { attrs };
        },

        [COMMANDS.TRIGGER_GET_GROUP_ATTRS]: async (params, user) => {
            requireParams(params, ['cluster_group_cid']);

            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group || !group.members?.length) return { attrs: [] };

            const first_cid    = group.members[0];
            const { protocol, cluster_id, endpoint_cid } = parseId(first_cid);

            const epRow = await app.Database.get(
                `SELECT endpoint_type_id FROM endpoint WHERE endpoint_cid = ?`,
                [endpoint_cid]
            );
            if (!epRow) return { attrs: [] };

            const { endpoint_type_id } = epRow;

            // Use the first member's cluster to determine which attributes are supported
            const firstCluster = app.DeviceService.getCluster(first_cid);
            if (!firstCluster) return { attrs: [] };

            const supportedAttrs = new Set(
                firstCluster.getAttributeIds().map(attr_id => `${cluster_id}.${attr_id}`)
            );

            const rows = await _resolveEndpointAttrRows(app, {
                endpoint_type_id, protocol, cluster_ids: [cluster_id], kind: 'trigger', supportedAttrs,
            });
            const attrs = _buildTriggerAttrs(rows,
                row => `${params.cluster_group_cid}:${row.attribute_id}`);

            return { attrs };
        },

        // Create a trigger. trigger_cid is a server-assigned UUIDv7.
        // Optional sources array: [{ target_cid, internal_value }] — all saved in the same transaction.
        [COMMANDS.TRIGGER_CREATE]: async (params, user) => {
            requireParams(params, ['name']);

            const now         = new Date().toISOString();
            const trigger_cid = buildUUID('Trig');

            try {
                await app.Database.transaction(async (tx) => {

                    // A watch is name + enabled + source_logic + modifiers. Fire
                    // semantics (change/hold/schedule) live per source, not here.
                    await tx.run(
                        `INSERT INTO trigger (trigger_cid, name, description, enabled, created_at, is_broken, source_logic,
                                              auto_derived_name, auto_derived_description)
                         VALUES (?, ?, ?, 1, ?, 0, ?, ?, ?)`,
                        [
                            trigger_cid,
                            params.name.trim(),
                            params.description?.trim() || null,
                            now,
                            params.source_logic ?? 'or',
                            params.auto_derived_name        ? 1 : 0,
                            params.auto_derived_description ? 1 : 0,
                        ]
                    );

                    await insertSources(tx, trigger_cid, params.sources, now);

                    if (params.mode_cids?.length > 0) {
                        await tx.run(
                            `INSERT INTO trigger_mod (trigger_cid, modifier, value, created_at)
                             VALUES (?, 'mode', ?, ?)`,
                            [trigger_cid, JSON.stringify(params.mode_cids), now]
                        );
                    }

                    if (params.schedule_cids?.length > 0) {
                        await tx.run(
                            `INSERT INTO trigger_mod (trigger_cid, modifier, value, created_at)
                             VALUES (?, 'schedule', ?, ?)`,
                            [trigger_cid, JSON.stringify(params.schedule_cids), now]
                        );
                    }

                    // Linked actions — routines AND alerts in one ordered list.
                    // Falls back to routine_cids for older callers.
                    const actions = params.actions
                        ?? (params.routine_cids ?? []).map(id => ({ id }));
                    await insertOwnerActions(tx, trigger_cid, actions);
                });
            } catch (err) {
                if (err.code === '23505') {
                    throw new CommandError(ERRORS.CONFLICT, 'This source is already assigned to this trigger');
                }
                throw err;
            }

            // Arm the first occurrence of any schedule sources (no-op otherwise).
            await app.ScheduleEngine?.rearm(trigger_cid);

            return { trigger_cid };
        },

        // Update name, enabled, mode modifier, linked routines, and sources.
        // If sources is provided, existing sources are replaced entirely.
        [COMMANDS.TRIGGER_UPDATE]: async (params, user) => {
            requireParams(params, ['trigger_cid']);

            const { trigger_cid } = params;

            await app.Database.transaction(async (tx) => {
                if (params.name !== undefined || params.enabled !== undefined ||
                    params.description !== undefined || params.source_logic !== undefined ||
                    params.auto_derived_name !== undefined || params.auto_derived_description !== undefined) {
                    const existing = await tx.get(
                        `SELECT name, description, enabled, source_logic,
                                auto_derived_name, auto_derived_description
                         FROM trigger WHERE trigger_cid = ?`,
                        [trigger_cid]
                    );
                    if (!existing) throw new CommandError(ERRORS.TRIGGER_NOT_FOUND, `Trigger not found: ${trigger_cid}`);

                    await tx.run(
                        `UPDATE trigger SET name = ?, description = ?, enabled = ?, source_logic = ?,
                                            auto_derived_name = ?, auto_derived_description = ?
                         WHERE trigger_cid = ?`,
                        [
                            params.name         !== undefined ? params.name.trim()                   : existing.name,
                            params.description  !== undefined ? (params.description?.trim() || null)  : existing.description,
                            params.enabled      !== undefined ? (params.enabled === 1 ? 1 : 0)        : existing.enabled,
                            params.source_logic !== undefined ? params.source_logic                   : existing.source_logic,
                            params.auto_derived_name        !== undefined ? (params.auto_derived_name        ? 1 : 0) : existing.auto_derived_name,
                            params.auto_derived_description !== undefined ? (params.auto_derived_description ? 1 : 0) : existing.auto_derived_description,
                            trigger_cid,
                        ]
                    );
                }

                if (params.mode_cids !== undefined) {
                    await tx.run(
                        `DELETE FROM trigger_mod WHERE trigger_cid = ? AND modifier = 'mode'`,
                        [trigger_cid]
                    );
                    if (params.mode_cids.length > 0) {
                        await tx.run(
                            `INSERT INTO trigger_mod (trigger_cid, modifier, value, created_at)
                             VALUES (?, 'mode', ?, ?)`,
                            [trigger_cid, JSON.stringify(params.mode_cids), new Date().toISOString()]
                        );
                    }
                }

                if (params.schedule_cids !== undefined) {
                    await tx.run(
                        `DELETE FROM trigger_mod WHERE trigger_cid = ? AND modifier = 'schedule'`,
                        [trigger_cid]
                    );
                    if (params.schedule_cids.length > 0) {
                        await tx.run(
                            `INSERT INTO trigger_mod (trigger_cid, modifier, value, created_at)
                             VALUES (?, 'schedule', ?, ?)`,
                            [trigger_cid, JSON.stringify(params.schedule_cids), new Date().toISOString()]
                        );
                    }
                }

                if (params.actions !== undefined || params.routine_cids !== undefined) {
                    await tx.run(`DELETE FROM action WHERE owner_cid = ?`, [trigger_cid]);
                    const actions = params.actions
                        ?? (params.routine_cids ?? []).map(id => ({ id }));
                    await insertOwnerActions(tx, trigger_cid, actions);
                }

                if (params.sources !== undefined) {
                    // Sources are replaced wholesale and get fresh source_cids, so
                    // their per-source run rows (owner_cid = old source_cid) must be
                    // cleared first or they orphan.
                    await tx.run(
                        `DELETE FROM action WHERE owner_cid IN
                            (SELECT source_cid FROM trigger_source WHERE trigger_cid = ?)`,
                        [trigger_cid]
                    );
                    await tx.run(`DELETE FROM trigger_source WHERE trigger_cid = ?`, [trigger_cid]);
                    await insertSources(tx, trigger_cid, params.sources, new Date().toISOString());
                }

            });

            // Clear any in-progress hold countdowns — config/sources/enabled may
            // have changed. They re-arm on the next rising edge with fresh config.
            app.Timer?.cancelHoldsForTrigger?.(trigger_cid);

            // Recompute the armed occurrence — covers enable/disable, edited
            // fire times, and switches to/from the schedule type.
            await app.ScheduleEngine?.rearm(trigger_cid);

            return { trigger_cid };
        },

        // Delete a trigger and all its linked rows. Errors if not found.
        [COMMANDS.TRIGGER_DELETE]: async (params, user) => {
            requireParams(params, ['trigger_cid']);

            const { trigger_cid } = params;
            const force = params.force ?? true;

            if (!force) {
                const orphanRows = await app.Database.all(
                    `SELECT DISTINCT r.routine_cid, r.name
                     FROM routine r
                     JOIN action a ON a.action_cid = r.routine_cid
                     WHERE (a.owner_cid = ?
                            OR a.owner_cid IN (SELECT source_cid FROM trigger_source WHERE trigger_cid = ?))
                       AND (SELECT COUNT(*) FROM action a2
                            WHERE a2.action_cid = r.routine_cid) = 1`,
                    [trigger_cid, trigger_cid]
                );

                const routines = orphanRows.map(r => ({ routine_cid: r.routine_cid, name: r.name }));

                return {
                    confirm_required: routines.length > 0,
                    routines,
                };
            }

            await app.Database.transaction(async (tx) => {
                const existing = await tx.get(
                    `SELECT trigger_cid FROM trigger WHERE trigger_cid = ?`,
                    [trigger_cid]
                );
                if (!existing) throw new CommandError(ERRORS.TRIGGER_NOT_FOUND, `Trigger not found: ${trigger_cid}`);

                // Per-source run rows (owner_cid = source_cid) before the sources.
                await tx.run(
                    `DELETE FROM action WHERE owner_cid IN
                        (SELECT source_cid FROM trigger_source WHERE trigger_cid = ?)`,
                    [trigger_cid]
                );
                await tx.run(`DELETE FROM trigger_source   WHERE trigger_cid = ?`, [trigger_cid]);
                await tx.run(`DELETE FROM trigger_mod      WHERE trigger_cid = ?`, [trigger_cid]);
                await tx.run(`DELETE FROM action           WHERE owner_cid = ?`,   [trigger_cid]);
                await tx.run(`DELETE FROM trigger          WHERE trigger_cid = ?`, [trigger_cid]);
            });

            app.Timer?.cancelHoldsForTrigger?.(trigger_cid);
            app.ScheduleEngine?.cancel(trigger_cid);

            return { trigger_cid };
        },

        // Toggle enabled on a single trigger. No transaction needed.
        [COMMANDS.TRIGGER_TOGGLE]: async (params, user) => {
            requireParams(params, ['trigger_cid']);

            const { trigger_cid } = params;
            const row = await app.Database.get(
                'SELECT enabled FROM trigger WHERE trigger_cid=?', [trigger_cid]
            );
            if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'Trigger not found');
            const enabled = row.enabled ? 0 : 1;

            await app.Database.run(
                'UPDATE trigger SET enabled=? WHERE trigger_cid=?', [enabled, trigger_cid]
            );

            // A disabled trigger must not keep an in-progress hold countdown
            // alive; a schedule arms/disarms with its enabled state.
            app.Timer?.cancelHoldsForTrigger?.(trigger_cid);
            await app.ScheduleEngine?.rearm(trigger_cid);

            return { trigger_cid, enabled };
        },

        // Cancel an in-progress hold-watch countdown. The watch stays active and
        // re-arms on the next rising edge — same semantics as cancelling a watch.
        [COMMANDS.TRIGGER_HOLD_CANCEL]: async (params, user) => {
            requireParams(params, ['trigger_cid']);
            // Cancel across all of the watch's hold sources, optionally narrowed
            // to one member (a watch may now hold several sources independently).
            app.Timer?.cancelHoldsForTrigger?.(params.trigger_cid, params.member_cluster_cid ?? null);
            return { trigger_cid: params.trigger_cid, member_cluster_cid: params.member_cluster_cid ?? null };
        },

        // Add a source to an existing trigger.
        [COMMANDS.TRIGGER_SOURCE_ADD]: async (params, user) => {
            requireParams(params, ['trigger_cid', 'target_cid', 'internal_value']);

            const { trigger_cid, target_cid, internal_value } = params;
            const existing = await app.Database.get(
                'SELECT trigger_cid FROM trigger WHERE trigger_cid = ?', [trigger_cid]
            );
            if (!existing) throw new CommandError(ERRORS.TRIGGER_NOT_FOUND, `Trigger not found: ${trigger_cid}`);

            try {
                const countRow = await app.Database.get(
                    `SELECT COUNT(*) AS n FROM trigger_source WHERE trigger_cid = ?`, [trigger_cid]
                );
                const evaluation_order = (countRow?.n ?? 0) + 1;
                await app.Database.run(
                    `INSERT INTO trigger_source (source_cid, trigger_cid, target_cid, target_type, internal_value, enabled, created_at, evaluation_order, fire_mode)
                     VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'change')`,
                    [buildUUID('Tsrc'), trigger_cid, target_cid, params.target_type ?? 'cluster', internal_value, new Date().toISOString(), evaluation_order]
                );
            } catch (err) {
                if (err.code === '23505') {
                    throw new CommandError(ERRORS.CONFLICT, 'This source already exists on this trigger');
                }
                throw err;
            }

            return { trigger_cid, target_cid, internal_value };
        },

        // Remove a source from a trigger.
        [COMMANDS.TRIGGER_SOURCE_DELETE]: async (params, user) => {
            requireParams(params, ['trigger_cid', 'target_cid', 'internal_value']);

            const { trigger_cid, target_cid, internal_value } = params;
            // Clear the source's per-source run rows first (owner_cid = source_cid).
            await app.Database.run(
                `DELETE FROM action WHERE owner_cid IN
                    (SELECT source_cid FROM trigger_source
                     WHERE trigger_cid = ? AND target_cid = ? AND internal_value = ?)`,
                [trigger_cid, target_cid, internal_value]
            );
            const result = await app.Database.run(
                `DELETE FROM trigger_source WHERE trigger_cid = ? AND target_cid = ? AND internal_value = ?`,
                [trigger_cid, target_cid, internal_value]
            );
            if (result.changes === 0) throw new CommandError(ERRORS.NOT_FOUND, 'Source not found');

            return { trigger_cid, target_cid, internal_value };
        },

        // Reorder trigger sources. order is array of { old_order, new_order }.
        [COMMANDS.TRIGGER_SOURCE_REORDER]: async (params, user) => {
            requireParams(params, ['trigger_cid', 'order']);

            const offset = 10000;
            for (const item of params.order) {
                await app.Database.run(
                    `UPDATE trigger_source SET evaluation_order = ?
                     WHERE trigger_cid = ? AND evaluation_order = ?`,
                    [item.new_order + offset, params.trigger_cid, item.old_order]
                );
            }
            for (const item of params.order) {
                await app.Database.run(
                    `UPDATE trigger_source SET evaluation_order = ?
                     WHERE trigger_cid = ? AND evaluation_order = ?`,
                    [item.new_order, params.trigger_cid, item.new_order + offset]
                );
            }

            return { trigger_cid: params.trigger_cid };
        },

    };
}
