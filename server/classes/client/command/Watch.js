// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, _resolveEndpointAttrRows, _buildWatchAttrs, unavailableCids,
         resolveSourceDisplayValue, _buildWatchEvents,
} from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { parseId, buildId, ENTITY } from '../../../../shared/cid.js';
import { buildCid, AUTO_NAME_PREFIX } from '../../../../shared/Utils.js';
import { deriveWatchDangling } from '../../storage/CidReferences.js';
import { AutoName } from '../../managers/AutoName.js';

// ============================================================================
// WATCH HANDLERS
// ============================================================================

export function watchHandlers(app) {

    // Attach every modifier row to a watch projection: mode_modifier (with
    // resolved names) and schedule_allow_modifier. Shared by GET and GET_ALL.
    //
    // Reads readAllMods, not readMods: the editor has to show a switched-off
    // modifier as parked. Hand it the in-force set instead and a disabled mode
    // row reads as deleted, so the next save writes the user's parked rule out
    // of existence.
    async function attachWatchMods(watch, modeMap = null) {
        const Mods = await app.Watch.readAllMods(watch.watch_cid);

        const mode_rows           = Mods.get('mode')           ?? [];
        const schedule_allow_rows = Mods.get('schedule_allow') ?? [];

        // Both modifier types now project the SAME shape — rows carrying their
        // own switch — because both have one. Reading an Allow as a bare cid is
        // what let the editor send a parked row back as in-force; the read side
        // is where that has to be fixed, not the save.
        //
        // No name is resolved here, unlike modes: the client's Allow picker
        // already fetches the schedule list to populate its sheet, so a second
        // copy of the same names on this projection could only disagree.
        //
        // The WRITE param stays `schedule_allow_cids`, matching `mode_cids` —
        // read shape and write shape differ for the mode modifier too, and for
        // the same reason: replaceMods takes either a bare cid or {cid, enabled}.
        watch.schedule_allow_modifier = schedule_allow_rows.length > 0
            ? schedule_allow_rows.map(r => ({ schedule_allow_cid: r.ref_cid, enabled: r.enabled }))
            : null;
        watch.mode_modifier = null;

        if (mode_rows.length > 0) {
            if (!modeMap) {
                const allModes = app.Mode ? await app.Mode.getAllModes() : [];
                modeMap = new Map(allModes.map(m => [m.mode_cid, m.name]));
            }
            watch.mode_modifier = mode_rows.map(r => ({
                mode_cid: r.ref_cid,
                name:     modeMap.get(r.ref_cid) ?? r.ref_cid,
                enabled:  r.enabled,
            }));
        }
    }

    // Attach the watch's headline next fire: the earliest armed edge across its
    // Do sources (null if it has none). Per-source next fires are attached
    // alongside the source rows.
    async function attachScheduleTimes(watch) {
        watch.next_fire_at = app.ScheduleDoEngine?.nextFireAt(watch.watch_cid) ?? null;
    }

    // Enrich loaded watch_source rows for the client: a display_value for
    // device sources, and the armed next_fire_at for Do sources.
    async function projectSources(sourceRows) {
        // An event source's conditions, folded back into the OR-sets they were
        // stored as (rows sharing a field_id). The editor has to see them to
        // edit them, and WATCH_UPDATE now keeps an event source whose payload
        // arrives WITHOUT them — so a client that cannot read this cannot
        // silently widen a watch either.
        const eventCids = sourceRows.filter(s => s.target_type === 'event').map(s => s.source_cid);
        const fieldsBySource = new Map();
        if (eventCids.length > 0) {
            const ph   = eventCids.map(() => '?').join(', ');
            const rows = await app.Database.all(
                `SELECT source_cid, field_id, comparison_operator, internal_value
                   FROM watch_source_field
                  WHERE source_cid IN (${ph})
                  ORDER BY field_id`,
                eventCids
            );
            for (const r of rows) {
                const byField = fieldsBySource.get(r.source_cid)
                    ?? fieldsBySource.set(r.source_cid, new Map()).get(r.source_cid);
                const entry = byField.get(r.field_id)
                    ?? byField.set(r.field_id, {
                           field_id: r.field_id,
                           comparison_operator: r.comparison_operator,
                           values: [],
                       }).get(r.field_id);
                entry.values.push(r.internal_value);
            }
        }

        return await Promise.all(sourceRows.map(async s => ({
            ...s,
            display_value: await resolveSourceDisplayValue(app, s),
            fields:        [...(fieldsBySource.get(s.source_cid)?.values() ?? [])],
            next_fire_at:  s.fire_mode === 'schedule_do'
                ? (app.ScheduleDoEngine?.nextFireForSource(s.source_cid) ?? null)
                : null,
        })));
    }

    // Attach per-source run-lists (the Do-grid per-row Run) to an already
    // projected `watch.sources`. Actions owned by a source_cid override the
    // watch default at fire time. Loaded in one query and split per source; a
    // source with no own rows gets `run: []`. Shared by WATCH_GET (single
    // detail) and WATCH_GET_ALL (so the device "Control this" reverse lens can
    // see Do-schedule routines list-wide).
    async function attachSourceRuns(watch) {
        const sourceCids = (watch.sources || []).map(s => s.source_cid);
        if (sourceCids.length === 0) return;
        const ph      = sourceCids.map(() => '?').join(', ');
        const runRows = await app.Database.all(
            `SELECT a.owner_cid, a.action_cid, a.execution_order, a.enabled, a.params,
                    r.name AS routine_name
             FROM action a
             LEFT JOIN routine r  ON r.routine_cid = a.action_cid
             WHERE a.owner_cid IN (${ph})
             ORDER BY a.execution_order`,
            sourceCids
        );
        const runBySource = {};
        for (const row of runRows) {
            (runBySource[row.owner_cid] ??= []).push({
                action_cid:      row.action_cid,
                name:            row.routine_name,
                kind:            'routine',
                execution_order: row.execution_order,
                enabled:         row.enabled,
                // This time-frame's answer to a parameterized routine — what
                // makes 08:00 run "Cool To" at 72 and 11:30 run it at 73.
                params:          row.params,
            });
        }
        for (const s of watch.sources) s.run = runBySource[s.source_cid] ?? [];
    }

    // Replace a watch's time-window / day-of-week modifier rows and schedule
    // fire times. Shared by CREATE and UPDATE; only acts on params that are
    // present, except schedule rows which are always cleared for non-schedule
    // types (a type switch must not leave stale fire times).
    // Insert an owner's linked actions in list order. Routines AND alerts share
    // the unified `action` table; the cid prefix carries the kind, so one INSERT
    // covers both. on_event is '' for watches (the only owner that bulk-writes
    // here today). `actions` is an array of { id, enabled, params } in user order.
    async function insertOwnerActions(tx, owner_cid, actions, on_event = '') {
        // (owner_cid, action_cid, on_event) is unique — an owner never runs the
        // same action twice, so dedupe by id (keeping first order) rather than let
        // a duplicated list violate the constraint. Order stays contiguous.
        //
        // ⚠ That uniqueness is also the ceiling on parameterized routines: one
        // owner cannot run the SAME routine twice at two different values. Cool
        // and Heat are separate routines so a thermostat time-frame is
        // unaffected; lifting it would mean adding execution_order to the key.
        const seen = new Set();
        let order  = 0;
        for (const a of actions) {
            if (seen.has(a.id)) continue;
            seen.add(a.id);
            await tx.run(
                `INSERT INTO action (owner_cid, action_cid, on_event, execution_order, enabled, params)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [owner_cid, a.id, on_event, ++order, a.enabled === 0 ? 0 : 1, a.params ?? null]
            );
        }
    }

    // Replace one modifier type's rows wholesale — one row per referenced cid,
    // which is what watch_mod's primary key (watch_cid, modifier, ref_cid) has
    // always described. The wire still carries `mode_cids` / `schedule_allow_cids`
    // as an array; only the storage differs. Shared by CREATE and UPDATE so the
    // two paths cannot drift into writing different shapes.
    //
    // An entry is either a bare cid (in force — what any older client sends)
    // or `{ cid, enabled }` for a modifier the user has parked. Accepting both
    // is what lets one write path serve every caller without having to say
    // which kind it is; BOTH modifier types send the second shape now.
    //
    // ⚠ Wholesale replacement means a parked row survives a save ONLY if the
    // client sends its flag back. That is why attachWatchMods projects through
    // readAllMods — drop the flag on the read side and the very next save
    // silently re-enables every modifier the user switched off.
    async function replaceMods(tx, watch_cid, modifier, entries, now) {
        await tx.run(
            `DELETE FROM watch_mod WHERE watch_cid = ? AND modifier = ?`,
            [watch_cid, modifier]
        );
        for (const entry of entries ?? []) {
            const cid     = typeof entry === 'string' ? entry : entry?.cid;
            const enabled = typeof entry === 'string' ? 1 : (entry?.enabled === 0 ? 0 : 1);
            if (!cid) continue;
            await tx.run(
                `INSERT INTO watch_mod (watch_cid, modifier, ref_cid, created_at, enabled)
                 VALUES (?, ?, ?, ?, ?)`,
                [watch_cid, modifier, cid, now, enabled]
            );
        }
    }

    // Insert a watch's sources, each with a server-assigned surrogate source_cid
    // and its own per-source fire_mode:
    //   'change'      — device condition, fires on the rising edge (default)
    //   'hold'        — device condition held N seconds (hold_* params)
    //   'schedule_do' — a clock edge: an inline moment (target_type='moment',
    //                   time_spec=<TimeSpec JSON>). An Allow schedule is a gating
    //                   modifier, never a fire source.
    // A source may carry its own run-list (`actions`) — the Do grid per-row
    // Run — stored in `action` with owner_cid = source_cid (overrides the watch
    // default at fire time). Shared by CREATE and UPDATE.
    async function insertSources(tx, watch_cid, sources, now) {
        for (let i = 0; i < (sources?.length ?? 0); i++) {
            const s          = sources[i];
            const source_cid = buildCid(ENTITY.WATCH_SOURCE);
            const fire_mode  = ['change', 'hold', 'schedule_do'].includes(s.fire_mode) ? s.fire_mode : 'change';
            const isHold     = fire_mode === 'hold';
            const isSchedule = fire_mode === 'schedule_do';
            const isEvent    = s.target_type === 'event';

            // ★★ FAIL CLOSED: an event source is only created by a caller that
            // STATES its conditions, and the `fields` key is that statement —
            // an empty array is a deliberate "any occurrence of this event",
            // while an absent key is a caller that does not understand event
            // sources at all. Creating one from the second would silently mint
            // a source matching EVERY occurrence, which on a door lock means a
            // watch for "unlocked by a person" firing on a thumbturn. One
            // chokepoint, so create and update cannot disagree.
            if (isEvent && !Array.isArray(s.fields)) continue;
            const holdInt    = (v) => isHold && v != null ? parseInt(v, 10) : null;
            const time_spec  = s.time_spec == null ? null
                : (typeof s.time_spec === 'string' ? s.time_spec : JSON.stringify(s.time_spec));

            await tx.run(
                `INSERT INTO watch_source
                       (source_cid, watch_cid, target_cid, target_type, internal_value,
                        enabled, created_at, evaluation_order, comparison_operator, threshold_value,
                        fire_mode, hold_duration_seconds, recurring_interval_minutes, max_repeats,
                        time_spec)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    source_cid, watch_cid,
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

            // Per-source run override (Do-grid per-row Run).
            if (s.actions?.length) await insertOwnerActions(tx, source_cid, s.actions);

            // An EVENT source's conditions. ★ THE GROUPING IS THE LOGIC, the
            // same shape watch_mod uses: rows sharing a field_id are an OR-set,
            // separate field_ids are ANDed. That is what says "Unlock AND (by
            // keypad or fingerprint)" — an AND of an OR no per-watch flag can
            // express. Written here rather than in a second command so a source
            // and the conditions that qualify it land in ONE transaction:
            // a source that briefly exists without them matches EVERY
            // occurrence of its event.
            for (const f of (isEvent ? s.fields ?? [] : [])) {
                for (const value of (f.values ?? [])) {
                    await tx.run(
                        `INSERT INTO watch_source_field
                             (source_cid, field_id, comparison_operator, internal_value, created_at)
                         VALUES (?, ?, ?, ?, ?)`,
                        [source_cid, f.field_id, f.comparison_operator ?? 'eq', value, now]
                    );
                }
            }
        }

        // The watch's dangling flag is DERIVED from the sources just written, the
        // same way a routine action's is (see Routine.js _danglingFields). Same
        // derivation the sweep runs, so the write path and the periodic repair can
        // never disagree about whether a watch dangles.
        //
        // Saving is not the only way it heals — that would make the repair depend
        // on the user knowing to open and save the watch, which nothing tells them.
        // The sweep re-derives every watch at boot and every 6h.
        await deriveWatchDangling(app, watch_cid, tx);
    }

    return {

        // Returns all watches enriched for the list view.
        // Includes routine_count, sources array (with display_value), and resolved mode_modifier (or null).
        // Order: broken last, then name ASC.
        [COMMANDS.WATCH_GET_ALL]: async (_params, _user) => {
            const watches = await app.Database.all(
                // enabled_routine_count mirrors routine_count over the same
                // rows, restricted to the links that actually run (dispatch
                // filters a.enabled = 1). Equal-to-zero-while-routine_count-is-
                // not is the "fires but runs nothing" case the client flags.
                `SELECT t.*,
                        (SELECT COUNT(*) FROM action a
                         WHERE a.owner_cid = t.watch_cid
                            OR a.owner_cid IN (SELECT source_cid FROM watch_source
                                               WHERE watch_cid = t.watch_cid)) AS routine_count,
                        (SELECT COUNT(*) FROM action a
                         WHERE a.enabled = 1
                           AND (a.owner_cid = t.watch_cid
                            OR a.owner_cid IN (SELECT source_cid FROM watch_source
                                               WHERE watch_cid = t.watch_cid))) AS enabled_routine_count
                 FROM watch t
                 ORDER BY t.is_dangling ASC, LTRIM(t.name, ?) ASC`,
                [AUTO_NAME_PREFIX]
            );

            const allModes = app.Mode ? await app.Mode.getAllModes() : [];
            const modeMap  = new Map(allModes.map(m => [m.mode_cid, m.name]));

            // Sun-dependent schedules with nowhere to resolve against. Read once
            // for the whole list rather than per watch — it is one global fact.
            const needLocation = (await app.Sun?.watchesNeedingLocation()) ?? new Set();

            for (const watch of watches) {
                watch.needs_home_location = needLocation.has(watch.watch_cid) ? 1 : 0;
                await attachWatchMods(watch, modeMap);
                await attachScheduleTimes(watch);

                const sourceRows = await app.Database.all(
                    `SELECT * FROM watch_source WHERE watch_cid = ? ORDER BY evaluation_order, created_at`,
                    [watch.watch_cid]
                );
                watch.sources = await projectSources(sourceRows);
                await attachSourceRuns(watch);
                watch.unavailable_cids = await unavailableCids(
                    app, watch.sources.map(s => s.target_cid));

                const routineRows = await app.Database.all(
                    `SELECT a.action_cid AS routine_cid, a.params
                     FROM action a
                     JOIN routine r ON r.routine_cid = a.action_cid
                     WHERE a.owner_cid = ?`,
                    [watch.watch_cid]
                );
                // One query, two views of it. routine_runs carries each LINK —
                // including its answer to a parameterized routine, which is what
                // makes this watch's "Cool To" a different behavior from the next
                // watch's. routine_cids is the identity view every reachability
                // check already reads, derived here so the two cannot disagree.
                watch.routine_runs = routineRows;
                watch.routine_cids = routineRows.map(r => r.routine_cid);


                // Live hold-countdown state (source_cid/member/started_at/fire_at)
                // so the card can render running countdowns; empty if none held.
                watch.active_holds = app.Timer?.getActiveHolds?.(watch.watch_cid) ?? [];
            }

            return { watches };
        },

        // Returns a single watch with full detail: routines and mode_modifier.
        [COMMANDS.WATCH_GET]: async (params, user) => {
            requireParams(params, ['watch_cid']);

            const watch = await app.Database.get(
                `SELECT * FROM watch WHERE watch_cid = ?`,
                [params.watch_cid]
            );
            if (!watch) throw new CommandError(ERRORS.WATCH_NOT_FOUND, `Watch not found: ${params.watch_cid}`);

            // Linked routines and alerts both live in the unified `action` table
            // (on_event '' for watches); the INNER JOIN to each target table
            // splits them by kind without needing the cid prefix here.
            watch.routines = await app.Database.all(
                `SELECT a.owner_cid AS watch_cid, a.action_cid AS routine_cid,
                        r.name, a.execution_order, a.enabled, a.params
                 FROM action a
                 JOIN routine r ON r.routine_cid = a.action_cid
                 WHERE a.owner_cid = ?
                 ORDER BY a.execution_order`,
                [watch.watch_cid]
            );
            // Mirror WATCH_GET_ALL's flat routine_runs / routine_cids so every
            // consumer (the device "Control" reverse lens) sees one canonical
            // shape regardless of which endpoint fetched the watch.
            watch.routine_runs = watch.routines.map(r => ({ routine_cid: r.routine_cid, params: r.params }));
            watch.routine_cids = watch.routines.map(r => r.routine_cid);


            await attachWatchMods(watch);
            await attachScheduleTimes(watch);

            const sourceRows = await app.Database.all(
                `SELECT * FROM watch_source WHERE watch_cid = ? ORDER BY evaluation_order, created_at`,
                [watch.watch_cid]
            );
            watch.sources = await projectSources(sourceRows);
            await attachSourceRuns(watch);
            watch.unavailable_cids = await unavailableCids(
                app, watch.sources.map(s => s.target_cid));

            watch.active_holds = app.Timer?.getActiveHolds?.(watch.watch_cid) ?? [];

            return { watch };
        },

        // Returns watchable attribute+value pairs for an endpoint.
        // Drives from attribute_dict (not cluster_adapter_dict) so all supported
        // attributes appear, not just those with mapped values.
        // LEFT JOINs cluster_adapter_dict to add mapped display values where they exist.
        // Only includes attributes the device actually has in the in-memory index.
        [COMMANDS.WATCH_GET_ENDPOINT_ATTRS]: async (params, user) => {
            requireParams(params, ['endpoint_cid']);

            const { endpoint_cid } = params;
            const { protocol }     = parseId(endpoint_cid);

            // Endpoint type comes from the in-memory index (flat DeviceService index)
            const Ep = app.DeviceService.getEndpoint(endpoint_cid);
            if (!Ep) return { attrs: [] };

            const { endpoint_type_id } = Ep;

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
                endpoint_type_id, protocol, cluster_ids, kind: 'watch', supportedAttrs,
            });
            const attrs = _buildWatchAttrs(rows,
                row => buildId(endpoint_cid, row.cluster_id, row.attribute_id));

            // Events ride the same round trip as the attributes: they are the
            // other half of one question — "what about this service can be
            // watched" — and a second command would mean a second load path in
            // the editor for the same picker.
            const events = _buildWatchEvents(app, endpoint_cid, protocol, epClusters);

            return { attrs, events };
        },

        // What a GROUP can be watched for.
        //
        // ⚠ EVERY MEMBER, NOT THE FIRST ONE. A group source fires on whichever
        // member reports, so the only honest list is what ALL of them can
        // report — but this read the protocol, endpoint type and attribute set
        // of members[0] and offered its vocabulary to the whole group. A group
        // holding a Matter occupancy sensor and a YoLink motion sensor offered
        // 'Occupied' or 'Motion' depending purely on which member sorted first,
        // and every member speaking the other name was silently deaf: the
        // string compare in Watch._checkCondition never matched, with no error
        // anywhere. Migration 2072 unified those two names — this stops the
        // NEXT pair from being decided by sort order, and also drops attributes
        // that only some members actually have.
        //
        // Resolved once per distinct (protocol, endpoint_type_id) in the group,
        // because that pair is what _resolveEndpointAttrRows is keyed on, then
        // intersected. Same rows, same query, same shape as the endpoint list —
        // a second resolution path would be a second thing to keep in step.
        [COMMANDS.WATCH_GET_GROUP_ATTRS]: async (params, user) => {
            requireParams(params, ['cluster_group_cid']);

            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group || !group.members?.length) return { attrs: [] };

            const Variants_ = new Map();
            for (const member_cid of group.members) {
                const { protocol, cluster_id, endpoint_cid } = parseId(member_cid);
                const Ep      = app.DeviceService.getEndpoint(endpoint_cid);
                const Cluster = app.DeviceService.getCluster(member_cid);

                // A member missing from the index cannot say what it supports.
                // Skipping it offers the remaining members' shared list rather
                // than emptying the picker every time a device is offline.
                if (!Ep || !Cluster) continue;

                const key = `${protocol}|${Ep.endpoint_type_id}`;
                if (!Variants_.has(key)) {
                    Variants_.set(key, {
                        protocol, endpoint_type_id: Ep.endpoint_type_id,
                        cluster_ids: new Set(), supportedAttrs: new Set(),
                    });
                }
                const Variant_ = Variants_.get(key);
                Variant_.cluster_ids.add(cluster_id);
                for (const attr_id of Cluster.getAttributeIds()) {
                    Variant_.supportedAttrs.add(`${cluster_id}.${attr_id}`);
                }
            }
            if (Variants_.size === 0) return { attrs: [] };

            const Row_sets = [];
            for (const Variant_ of Variants_.values()) {
                Row_sets.push(await _resolveEndpointAttrRows(app, {
                    endpoint_type_id: Variant_.endpoint_type_id,
                    protocol:         Variant_.protocol,
                    cluster_ids:      [...Variant_.cluster_ids],
                    kind:             'watch',
                    supportedAttrs:   Variant_.supportedAttrs,
                }));
            }

            // Intersect down to (cluster, attribute, value). The value belongs
            // in the key: two members can share an attribute and still name its
            // states differently — an endpoint type may override them, and a
            // protocol may have drifted — and a value only one member can
            // report is a condition that only fires for some of the group.
            // A numeric attribute has one row with a null internal_value, so it
            // intersects on the attribute alone, as it should.
            const keyOf = row => `${row.cluster_id}.${row.attribute_id}.${row.internal_value ?? ''}`;
            const Shared_ = Row_sets.slice(1).reduce((Keep_, Rows_) => {
                const Have_ = new Set(Rows_.map(keyOf));
                return Keep_.filter(row => Have_.has(keyOf(row)));
            }, Row_sets[0]);

            const attrs = _buildWatchAttrs(Shared_,
                row => `${params.cluster_group_cid}:${row.attribute_id}`);

            return { attrs };
        },

        // Create a watch. watch_cid is a server-assigned UUIDv7.
        // Optional sources array: [{ target_cid, internal_value }] — all saved in the same transaction.
        [COMMANDS.WATCH_CREATE]: async (params, user) => {
            // No required name: an absent, blank or marked name means the
            // server derives it (shared/Utils.js AUTO_NAME_PREFIX).

            const now         = new Date().toISOString();
            const watch_cid = buildCid(ENTITY.WATCH);

            try {
                await app.Database.transaction(async (tx) => {

                    // A watch is name + enabled + source_logic + modifiers. Fire
                    // semantics (change/hold/schedule) live per source, not here.
                    // A marked or blank field is stored as a bare marker and
                    // filled in by AutoName after the transaction commits — the
                    // sources it derives from are written below, so there is
                    // nothing to read from yet.
                    await tx.run(
                        `INSERT INTO watch (watch_cid, name, description, enabled, created_at, is_dangling, source_logic)
                         VALUES (?, ?, ?, 1, ?, 0, ?)`,
                        [
                            watch_cid,
                            AutoName.pending(params.name),
                            AutoName.pending(params.description, 'description'),
                            now,
                            params.source_logic ?? 'or',
                        ]
                    );

                    await insertSources(tx, watch_cid, params.sources, now);

                    await replaceMods(tx, watch_cid, 'mode',           params.mode_cids,           now);
                    await replaceMods(tx, watch_cid, 'schedule_allow', params.schedule_allow_cids, now);

                    // Linked actions — routines AND alerts in one ordered list.
                    // Falls back to routine_cids for older callers.
                    const actions = params.actions
                        ?? (params.routine_cids ?? []).map(id => ({ id }));
                    await insertOwnerActions(tx, watch_cid, actions);
                });
            } catch (err) {
                if (err.code === '23505') {
                    throw new CommandError(ERRORS.CONFLICT, 'This source is already assigned to this watch');
                }
                throw err;
            }

            // Arm the first occurrence of any schedule sources (no-op otherwise).
            await app.ScheduleDoEngine?.rearm(watch_cid);

            // Now the sources and run-list exist, so an auto field can describe
            // them. The derived text comes back so the client shows what was
            // stored rather than guessing at it.
            const text = await app.AutoName.refresh(ENTITY.WATCH, watch_cid);

            return { watch_cid, ...text };
        },

        // Update name, enabled, mode modifier, linked routines, and sources.
        // If sources is provided, existing sources are replaced entirely.
        [COMMANDS.WATCH_UPDATE]: async (params, user) => {
            requireParams(params, ['watch_cid']);

            const { watch_cid } = params;

            await app.Database.transaction(async (tx) => {
                if (params.name !== undefined || params.enabled !== undefined ||
                    params.description !== undefined || params.source_logic !== undefined) {
                    const existing = await tx.get(
                        `SELECT name, description, enabled, source_logic
                         FROM watch WHERE watch_cid = ?`,
                        [watch_cid]
                    );
                    if (!existing) throw new CommandError(ERRORS.WATCH_NOT_FOUND, `Watch not found: ${watch_cid}`);

                    // A field the caller left out keeps whatever it has —
                    // including its marker if it was auto. One the caller sent
                    // is normalized to a bare marker when marked or blank, then
                    // derived below.
                    await tx.run(
                        `UPDATE watch SET name = ?, description = ?, enabled = ?, source_logic = ?
                         WHERE watch_cid = ?`,
                        [
                            params.name         !== undefined ? AutoName.pending(params.name)        : existing.name,
                            params.description  !== undefined ? AutoName.pending(params.description, 'description') : existing.description,
                            params.enabled      !== undefined ? (params.enabled === 1 ? 1 : 0)        : existing.enabled,
                            params.source_logic !== undefined ? params.source_logic                   : existing.source_logic,
                            watch_cid,
                        ]
                    );
                }

                if (params.mode_cids !== undefined) {
                    await replaceMods(tx, watch_cid, 'mode', params.mode_cids, new Date().toISOString());
                }

                if (params.schedule_allow_cids !== undefined) {
                    await replaceMods(tx, watch_cid, 'schedule_allow', params.schedule_allow_cids, new Date().toISOString());
                }

                if (params.actions !== undefined || params.routine_cids !== undefined) {
                    await tx.run(`DELETE FROM action WHERE owner_cid = ?`, [watch_cid]);
                    const actions = params.actions
                        ?? (params.routine_cids ?? []).map(id => ({ id }));
                    await insertOwnerActions(tx, watch_cid, actions);
                }

                if (params.sources !== undefined) {
                    // ★★ AN EVENT SOURCE IS REPLACED ONLY BY A CALLER THAT CAN
                    // STATE ITS CONDITIONS. They live in watch_source_field
                    // keyed by source_cid, so a wholesale replace mints a fresh
                    // source_cid and orphans them — and a source with NO
                    // conditions matches ANY occurrence of its event, so a lock
                    // watch meant for "unlocked by a person" would start firing
                    // on a thumbturn. Widening on save, silently, is the one
                    // direction a safety watch must never move.
                    //
                    // So an incoming event source is honoured when it carries
                    // its conditions and IGNORED when it does not — the stored
                    // row is kept instead. That keeps an older client, or any
                    // caller that round-trips a source it cannot render, from
                    // deleting what it never understood.
                    //
                    // ⚠ Matched by CID, not by the target_type the payload
                    // CLAIMS: an editor that loads an event source into an
                    // attribute picker sends the same cid back labelled
                    // 'cluster', which would slip past a type-only test.
                    const stated = new Set(
                        (params.sources ?? [])
                            .filter(s => s.target_type === 'event' && Array.isArray(s.fields))
                            .map(s => s.target_cid)
                    );
                    const storedEvents = await tx.all(
                        `SELECT source_cid, target_cid FROM watch_source
                          WHERE watch_cid = ? AND COALESCE(target_type, '') = 'event'`,
                        [watch_cid]
                    );
                    const keptCids  = new Set(storedEvents.filter(r => !stated.has(r.target_cid))
                                                          .map(r => r.target_cid));
                    const doomedIds = storedEvents.filter(r => stated.has(r.target_cid))
                                                  .map(r => r.source_cid);

                    const replaceable = (params.sources ?? []).filter(
                        s => !keptCids.has(s.target_cid) &&
                             (s.target_type !== 'event' || stated.has(s.target_cid))
                    );

                    // Sources are replaced wholesale and get fresh source_cids, so
                    // their per-source run rows (owner_cid = old source_cid) and
                    // field conditions must be cleared first or they orphan.
                    const ph     = doomedIds.map(() => '?').join(', ');
                    const doomed = `SELECT source_cid FROM watch_source
                                     WHERE watch_cid = ?
                                       AND (COALESCE(target_type, '') <> 'event'
                                            ${doomedIds.length ? `OR source_cid IN (${ph})` : ''})`;
                    const args   = [watch_cid, ...doomedIds];
                    await tx.run(`DELETE FROM action             WHERE owner_cid  IN (${doomed})`, args);
                    await tx.run(`DELETE FROM watch_source_field WHERE source_cid IN (${doomed})`, args);
                    await tx.run(`DELETE FROM watch_source       WHERE source_cid IN (${doomed})`, args);
                    await insertSources(tx, watch_cid, replaceable, new Date().toISOString());
                }

            });

            // Clear any in-progress hold countdowns — config/sources/enabled may
            // have changed. They re-arm on the next rising edge with fresh config.
            app.Timer?.cancelHoldsForWatch?.(watch_cid);

            // Recompute the armed occurrence — covers enable/disable, edited
            // fire times, and switches to/from the schedule type.
            await app.ScheduleDoEngine?.rearm(watch_cid);

            // Sources/modes/runs may have been replaced wholesale above, so
            // re-derive from what is now stored rather than from what was sent.
            const text = await app.AutoName.refresh(ENTITY.WATCH, watch_cid);

            return { watch_cid, ...text };
        },

        // Delete a watch and all its linked rows. Errors if not found.
        [COMMANDS.WATCH_DELETE]: async (params, user) => {
            requireParams(params, ['watch_cid']);

            const { watch_cid } = params;
            const force = params.force ?? true;

            if (!force) {
                const orphanRows = await app.Database.all(
                    `SELECT DISTINCT r.routine_cid, r.name
                     FROM routine r
                     JOIN action a ON a.action_cid = r.routine_cid
                     WHERE (a.owner_cid = ?
                            OR a.owner_cid IN (SELECT source_cid FROM watch_source WHERE watch_cid = ?))
                       AND (SELECT COUNT(*) FROM action a2
                            WHERE a2.action_cid = r.routine_cid) = 1`,
                    [watch_cid, watch_cid]
                );

                const routines = orphanRows.map(r => ({ routine_cid: r.routine_cid, name: r.name }));

                return {
                    confirm_required: routines.length > 0,
                    routines,
                };
            }

            await app.Database.transaction(async (tx) => {
                const existing = await tx.get(
                    `SELECT watch_cid FROM watch WHERE watch_cid = ?`,
                    [watch_cid]
                );
                if (!existing) throw new CommandError(ERRORS.WATCH_NOT_FOUND, `Watch not found: ${watch_cid}`);

                // Per-source run rows (owner_cid = source_cid) and per-source
                // field conditions before the sources they hang off.
                await tx.run(
                    `DELETE FROM action WHERE owner_cid IN
                        (SELECT source_cid FROM watch_source WHERE watch_cid = ?)`,
                    [watch_cid]
                );
                await tx.run(
                    `DELETE FROM watch_source_field WHERE source_cid IN
                        (SELECT source_cid FROM watch_source WHERE watch_cid = ?)`,
                    [watch_cid]
                );
                await tx.run(`DELETE FROM watch_source   WHERE watch_cid = ?`, [watch_cid]);
                await tx.run(`DELETE FROM watch_mod      WHERE watch_cid = ?`, [watch_cid]);
                await tx.run(`DELETE FROM action           WHERE owner_cid = ?`,   [watch_cid]);
                await tx.run(`DELETE FROM watch          WHERE watch_cid = ?`, [watch_cid]);
            });

            app.Timer?.cancelHoldsForWatch?.(watch_cid);
            app.ScheduleDoEngine?.cancel(watch_cid);

            return { watch_cid };
        },

        // Toggle enabled on a single watch. No transaction needed.
        [COMMANDS.WATCH_TOGGLE]: async (params, user) => {
            requireParams(params, ['watch_cid']);

            const { watch_cid } = params;
            const row = await app.Database.get(
                'SELECT enabled FROM watch WHERE watch_cid=?', [watch_cid]
            );
            if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'Watch not found');
            const enabled = row.enabled ? 0 : 1;

            await app.Database.run(
                'UPDATE watch SET enabled=? WHERE watch_cid=?', [enabled, watch_cid]
            );

            // A disabled watch must not keep an in-progress hold countdown
            // alive; a schedule arms/disarms with its enabled state.
            app.Timer?.cancelHoldsForWatch?.(watch_cid);
            await app.ScheduleDoEngine?.rearm(watch_cid);

            return { watch_cid, enabled };
        },

        // Cancel an in-progress hold-watch countdown. The watch stays active and
        // re-arms on the next rising edge — same semantics as cancelling a watch.
        [COMMANDS.WATCH_HOLD_CANCEL]: async (params, user) => {
            requireParams(params, ['watch_cid']);
            // Cancel across all of the watch's hold sources, optionally narrowed
            // to one member (a watch may now hold several sources independently).
            app.Timer?.cancelHoldsForWatch?.(params.watch_cid, params.member_cluster_cid ?? null);
            return { watch_cid: params.watch_cid, member_cluster_cid: params.member_cluster_cid ?? null };
        },

        // Add a source to an existing watch.
        [COMMANDS.WATCH_SOURCE_ADD]: async (params, user) => {
            requireParams(params, ['watch_cid', 'target_cid', 'internal_value']);

            const { watch_cid, target_cid, internal_value } = params;
            const existing = await app.Database.get(
                'SELECT watch_cid FROM watch WHERE watch_cid = ?', [watch_cid]
            );
            if (!existing) throw new CommandError(ERRORS.WATCH_NOT_FOUND, `Watch not found: ${watch_cid}`);

            try {
                const countRow = await app.Database.get(
                    `SELECT COUNT(*) AS n FROM watch_source WHERE watch_cid = ?`, [watch_cid]
                );
                const evaluation_order = (countRow?.n ?? 0) + 1;
                await app.Database.run(
                    `INSERT INTO watch_source (source_cid, watch_cid, target_cid, target_type, internal_value, enabled, created_at, evaluation_order, fire_mode)
                     VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'change')`,
                    [buildCid(ENTITY.WATCH_SOURCE), watch_cid, target_cid, params.target_type ?? 'cluster', internal_value, new Date().toISOString(), evaluation_order]
                );
            } catch (err) {
                if (err.code === '23505') {
                    throw new CommandError(ERRORS.CONFLICT, 'This source already exists on this watch');
                }
                throw err;
            }

            return { watch_cid, target_cid, internal_value };
        },

        // Remove a source from a watch.
        [COMMANDS.WATCH_SOURCE_DELETE]: async (params, user) => {
            requireParams(params, ['watch_cid', 'target_cid', 'internal_value']);

            const { watch_cid, target_cid, internal_value } = params;
            // Clear the source's per-source run rows and field conditions first
            // (both keyed by source_cid).
            const owned = `SELECT source_cid FROM watch_source
                            WHERE watch_cid = ? AND target_cid = ? AND internal_value = ?`;
            await app.Database.run(`DELETE FROM action             WHERE owner_cid  IN (${owned})`,
                                   [watch_cid, target_cid, internal_value]);
            await app.Database.run(`DELETE FROM watch_source_field WHERE source_cid IN (${owned})`,
                                   [watch_cid, target_cid, internal_value]);
            const result = await app.Database.run(
                `DELETE FROM watch_source WHERE watch_cid = ? AND target_cid = ? AND internal_value = ?`,
                [watch_cid, target_cid, internal_value]
            );
            if (result.changes === 0) throw new CommandError(ERRORS.NOT_FOUND, 'Source not found');

            return { watch_cid, target_cid, internal_value };
        },

        // Reorder watch sources. order is array of { old_order, new_order }.
        [COMMANDS.WATCH_SOURCE_REORDER]: async (params, user) => {
            requireParams(params, ['watch_cid', 'order']);

            const offset = 10000;
            for (const item of params.order) {
                await app.Database.run(
                    `UPDATE watch_source SET evaluation_order = ?
                     WHERE watch_cid = ? AND evaluation_order = ?`,
                    [item.new_order + offset, params.watch_cid, item.old_order]
                );
            }
            for (const item of params.order) {
                await app.Database.run(
                    `UPDATE watch_source SET evaluation_order = ?
                     WHERE watch_cid = ? AND evaluation_order = ?`,
                    [item.new_order, params.watch_cid, item.new_order + offset]
                );
            }

            return { watch_cid: params.watch_cid };
        },

    };
}
