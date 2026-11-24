// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, answerFields, _resolveEndpointAttrRows, clusterSupport, _buildWatchAttrs, watchEventField, kitMemberName,
         unavailableCids, buildUnavailableContext, resolveSourceDisplayValue, _buildWatchEvents,
         replaceMods,
         WATCH_ROUTINE_COUNTS_SQL,
} from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { isLevelPicture, isRatingAttr } from '../../../../shared/ImageStates.js';
import { KIT_PROTOCOL } from '../../../../shared/KitTypes.js';
import { parseId, buildId, ENTITY, subjectsOf, splitAttrSuffix } from '../../../../shared/cid.js';
import { MAX_WAIT_HOURS } from '../../../../shared/Ranges.js';
import { momentSpec, momentColumns } from '../../../../shared/TimeSpec.js';
import { buildCid, AUTO_NAME_PREFIX, enabledFlag, isEnabled } from '../../../../shared/Utils.js';
import { answerOf, runKey } from '../../../../shared/RoutineParam.js';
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
                `SELECT source_cid, field_id, comparison_operator, internal_value, threshold_value
                   FROM watch_source_field
                  WHERE source_cid IN (${ph})
                  ORDER BY field_id`,
                eventCids
            );
            // Each condition carries its field as the editor offers it —
            // name, kind, the device's own choices — through the same
            // watchEventField the event list uses, so a stored "2" reads back as
            // "2 presses" and a number names the field it compares.
            const eventCidOf = new Map(sourceRows.map(s => [s.source_cid, s.target_cid]));
            const describe = (source_cid, field_id) => {
                const { cid, attribute_id: event_id } = splitAttrSuffix(eventCidOf.get(source_cid) ?? '');
                return watchEventField(app, cid, event_id, field_id);
            };
            for (const r of rows) {
                const byField = fieldsBySource.get(r.source_cid)
                    ?? fieldsBySource.set(r.source_cid, new Map()).get(r.source_cid);
                let entry = byField.get(r.field_id);
                if (!entry) {
                    const Field_ = describe(r.source_cid, r.field_id);
                    entry = {
                        field_id:            r.field_id,
                        comparison_operator: r.comparison_operator,
                        threshold_value:     r.threshold_value ?? null,
                        name:                Field_?.name ?? null,
                        numeric:             Field_?.numeric ?? false,
                        choices:             Field_?.choices ?? null,
                        values:              [],
                    };
                    byField.set(r.field_id, entry);
                }
                entry.values.push(r.internal_value);
            }
        }

        // A moment's spec as the editor reads it, its special date named by
        // what that date is called NOW.
        const momentOf = s => {
            const spec = momentSpec(s);
            if (spec?.special_date) spec.special_date.name = app.Calendar?.nameOf(spec.special_date.special_date_cid) ?? null;
            return spec;
        };

        return await Promise.all(sourceRows.map(async s => ({
            ...s,
            ...(s.fire_mode === 'schedule_do' ? { time_spec: momentOf(s) } : {}),
            display_value: await resolveSourceDisplayValue(app, s),
            // A band When's band, for the editor to word in its own language;
            // null when it names none the Ranges hold.
            ...(s.target_type === 'band' ? { band: app.Watch.bandOfSource(s) } : {}),
            fields:        [...(fieldsBySource.get(s.source_cid)?.values() ?? [])],
            next_fire_at:  s.fire_mode === 'schedule_do'
                ? (app.ScheduleDoEngine?.nextFireForSource(s.source_cid) ?? null)
                : null,
        })));
    }

    // Attach each source's run-list to an already projected `watch.sources`.
    // ★ A SOURCE IS THE ONLY OWNER OF A RUN (3009): every When carries its own
    // Run, the way every Do row always has — there is no watch-level list to
    // fall back to. Loaded in one query and split per source; a source with no
    // rows gets `run: []`. Shared by WATCH_GET and WATCH_GET_ALL (so the device
    // "Control this" reverse lens sees every routine list-wide).
    async function attachSourceRuns(watch) {
        const sourceCids = (watch.sources || []).map(s => s.source_cid);
        if (sourceCids.length === 0) return;
        const ph      = sourceCids.map(() => '?').join(', ');
        const runRows = await app.Database.all(
            `SELECT a.owner_cid, a.action_cid, a.execution_order, a.enabled,
                    a.answer, a.answer_type, r.name AS routine_name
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
                answer:          answerOf(row),
            });
        }
        for (const s of watch.sources) s.run = runBySource[s.source_cid] ?? [];
    }

    // Replace a watch's time-window / day-of-week modifier rows and schedule
    // fire times. Shared by CREATE and UPDATE; only acts on params that are
    // present, except schedule rows which are always cleared for non-schedule
    // types (a type switch must not leave stale fire times).
    // Insert a source's run-list in list order. on_event is '' for watch
    // sources (the only owner that bulk-writes here today). `actions` is an
    // array of { id, enabled, answer } in user order.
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
            const { answer, answer_type } = answerFields(a);
            await tx.run(
                `INSERT INTO action (owner_cid, action_cid, on_event, execution_order, enabled,
                                     answer, answer_type)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [owner_cid, a.id, on_event, ++order, enabledFlag(a.enabled), answer, answer_type]
            );
        }
    }

    // watch_mod's half of the shared modifier writer. The table and owner column
    // are the only things that differ from routine_mod's; everything else — the
    // wholesale replace, the dual entry shape, the "undefined means not
    // mentioned" rule — lives in _shared.js so the siblings cannot diverge.
    const writeWatchMods = (tx, watch_cid, modifier, entries, now) =>
        replaceMods(tx, { table: 'watch_mod', owner_column: 'watch_cid',
                          owner_cid: watch_cid, modifier, entries, now });

    // Insert a watch's sources, each with a server-assigned surrogate source_cid
    // and its own per-source fire_mode:
    //   'change'      — a device condition, fires on the rising edge (default).
    //                   A STATE is compared for equality, and may wait on how
    //                   long it lasts (held_seconds — "for at least 10
    //                   minutes"); a NUMBER is watched by its bands
    //                   (target_type 'band', range_cid + band_id, 'eq' or
    //                   'gte'). Both may remind while they stay.
    //   'schedule_do' — a clock edge: an inline moment (target_type='moment',
    //                   time_spec=<TimeSpec JSON>). An Allow schedule is a gating
    //                   modifier, never a fire source.
    // Each source carries its own run-list (`actions`) — stored in `action` with
    // owner_cid = source_cid, the one place a watch's Run lives. A watch whose
    // Whens must ALL be true has one Run, sent on every source. Shared by CREATE
    // and UPDATE.
    //
    // `positions` (source → evaluation_order) is for a caller inserting only
    // PART of the saved list — UPDATE keeps some event rows in place — so the
    // order is the source's place in the whole list, not in this slice.
    async function insertSources(tx, watch_cid, sources, now, positions = null) {
        for (let i = 0; i < (sources?.length ?? 0); i++) {
            const s          = sources[i];
            const source_cid = buildCid(ENTITY.WATCH_SOURCE);
            refuseRetiredSource(s);
            const fire_mode  = s.fire_mode === 'schedule_do' ? 'schedule_do' : 'change';
            const isSchedule = fire_mode === 'schedule_do';
            const isEvent    = s.target_type === 'event';
            const isBand     = s.target_type === 'band';

            // ★★ FAIL CLOSED: an event source is only created by a caller that
            // STATES its conditions, and the `fields` key is that statement —
            // an empty array is a deliberate "any occurrence of this event",
            // while an absent key is a caller that does not understand event
            // sources at all. Creating one from the second would silently mint
            // a source matching EVERY occurrence, which on a door lock means a
            // watch for "unlocked by a person" firing on a thumbturn. One
            // chokepoint, so create and update cannot disagree.
            if (isEvent && !Array.isArray(s.fields)) continue;
            const held_seconds = heldSecondsOf(s);
            // Reminders belong to a band or a held state: "while it stays"
            // needs something to stay in.
            const remindInt  = (v) => (isBand || held_seconds) && v != null ? (parseInt(v, 10) || null) : null;
            // A moment's special date goes to its own columns (momentColumns).
            const Moment_    = isSchedule ? momentColumns(s.time_spec) : null;

            await tx.run(
                `INSERT INTO watch_source
                       (source_cid, watch_cid, target_cid, target_type, internal_value,
                        enabled, created_at, evaluation_order, comparison_operator, threshold_value,
                        range_cid, held_seconds, fire_mode, recurring_interval_minutes, max_repeats,
                        time_spec, special_date_cid, special_offset_days)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    source_cid, watch_cid,
                    s.target_cid ?? null,
                    s.target_type ?? (isSchedule ? 'moment' : 'cluster'),
                    isSchedule ? null : (s.internal_value ?? null),
                    enabledFlag(s.enabled),
                    now, positions?.get(s) ?? i + 1,
                    isSchedule ? null : (s.comparison_operator ?? 'eq'),
                    s.threshold_value ?? null,
                    isBand ? (s.range_cid ?? null) : null,
                    held_seconds,
                    fire_mode,
                    remindInt(s.recurring_interval_minutes),
                    remindInt(s.recurring_interval_minutes) ? remindInt(s.max_repeats) : null,
                    Moment_?.time_spec ?? null,
                    Moment_?.special_date_cid ?? null,
                    Moment_?.special_offset_days ?? null,
                ]
            );

            // This When's Run.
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
                             (source_cid, field_id, comparison_operator, internal_value, threshold_value, created_at)
                         VALUES (?, ?, ?, ?, ?, ?)`,
                        [source_cid, f.field_id, f.comparison_operator ?? 'eq', value, f.threshold_value ?? null, now]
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

    // ── The one watch projection ─────────────────────────────────────────────
    //
    // WATCH_GET and WATCH_GET_ALL had written this out twice, and the pair had
    // already drifted: the list set `needs_home_location` and the detail did
    // not, so a watch that can never fire (a sunrise Do with no home location)
    // graded itself nominal everywhere the DETAIL projection reached — including
    // the object pageWatchEdit hands back on save, whose own comment claims it
    // is "exactly what WATCH_GET_ALL yields".
    //
    // ★ THAT FIELD IS WHY THIS IS ONE FUNCTION AND NOT TWO. It has a single
    // reader — shared/Broken.js, the rule deciding whether a record does
    // anything at all — and asking Sun for it costs nothing when the location IS
    // configured (watchesNeedingLocation short-circuits to an empty set before
    // any query). There was never a reason for the two projections to disagree
    // about it; there was only an opportunity, which is what a second copy is.
    //
    // `ctx` is the same optional bulk-prefetch shape unavailableCids takes: the
    // list builds it once, a single-watch read passes nothing and pays two
    // narrow queries instead of two full-table ones.
    async function enrichWatch(watch, ctx = null) {
        const needLocation = ctx?.needLocation ?? (await app.Sun?.watchesNeedingLocation()) ?? new Set();
        watch.needs_home_location = needLocation.has(watch.watch_cid) ? 1 : 0;
        // A band When naming no band the Ranges hold — read by shared/Broken.js
        // the same way, decided here for the same reason: it is a fact about
        // the Ranges, not about the record.
        const needBand = ctx?.needBand ?? (await app.Watch.watchesNeedingBand());
        watch.needs_band = needBand.has(watch.watch_cid) ? 1 : 0;

        await attachWatchMods(watch, ctx?.modeMap ?? null);
        await attachScheduleTimes(watch);

        const sourceRows = await app.Database.all(
            `SELECT * FROM watch_source WHERE watch_cid = ? ORDER BY evaluation_order, created_at`,
            [watch.watch_cid]
        );
        watch.sources = await projectSources(sourceRows);
        await attachSourceRuns(watch);
        watch.unavailable_cids = await unavailableCids(
            app, watch.sources.map(s => s.target_cid), ctx?.unavailable ?? null);

        // Armed reminders (source_cid/member_cid/started_at/fire_at) so the card
        // and Home can show the next one; empty when none is armed.
        watch.active_reminders = app.Timer?.getActiveReminders?.(watch.watch_cid) ?? [];
        return watch;
    }

    // The facts that are the same for every watch in a list, read once. Skipped
    // entirely by the single-watch path — buildUnavailableContext reads two whole
    // tables, which is the cheap answer for many watches and the expensive one
    // for exactly one.
    async function watchListContext() {
        const allModes = app.Mode ? await app.Mode.getAllModes() : [];
        return {
            modeMap:      new Map(allModes.map(m => [m.mode_cid, m.name])),
            needLocation: (await app.Sun?.watchesNeedingLocation()) ?? new Set(),
            needBand:     await app.Watch.watchesNeedingBand(),
            unavailable:  await buildUnavailableContext(app),
        };
    }

    // The routines a watch runs, one query and two views of it.
    //
    // routine_runs carries each LINK — including its answer to a parameterized
    // routine, which is what makes this watch's "Cool To" a different behavior
    // from the next watch's. routine_cids is the identity view every
    // reachability check reads. Both are derived here so they cannot disagree.
    //
    // Read across the SOURCES, which own every run row (3009), and de-duplicated:
    // an all-of watch holds its one Run once per source, and a fob watch may run
    // the same routine from two buttons — each is one thing the watch runs.
    async function attachRoutineLinks(watch) {
        const rows = await app.Database.all(
            `SELECT a.action_cid AS routine_cid, a.answer, a.answer_type
             FROM action a
             JOIN watch_source s ON s.source_cid = a.owner_cid
             JOIN routine r      ON r.routine_cid = a.action_cid
             WHERE s.watch_cid = ?
             ORDER BY s.evaluation_order, a.execution_order`,
            [watch.watch_cid]
        );
        const links = new Map();
        for (const r of rows) {
            const answer = answerOf(r);
            const key    = runKey(r.routine_cid, answer);
            if (!links.has(key)) links.set(key, { routine_cid: r.routine_cid, answer });
        }
        watch.routine_runs = [...links.values()];
        watch.routine_cids = [...new Set(rows.map(r => r.routine_cid))];
    }

    // ★ A WATCH-LEVEL RUN LIST NO LONGER EXISTS (3009) — each source carries
    // its own. A caller still sending one is a client from before that change
    // (a PWA the service worker has not refreshed yet); taking its sources and
    // dropping its list would save the watch with NOTHING to run, silently. So
    // it is refused, and a reload fixes it.
    // How a watch's Whens relate: ANY ('or') or ALL ('and') of them fire one
    // Run; EACH ('each') makes every When its own pair with its own Run. The
    // engine reads an unknown value as ANY, so one is refused here rather than
    // stored and quietly reinterpreted.
    const SOURCE_LOGICS = ['or', 'and', 'each'];
    function checkSourceLogic(params) {
        if (params.source_logic !== undefined && !SOURCE_LOGICS.includes(params.source_logic)) {
            throw new CommandError(ERRORS.INVALID_REQUEST,
                `Unknown source_logic: ${params.source_logic}`);
        }
    }

    // ★ WHAT EACH KIND OF WATCH MAY HOLD. Checked on what the transaction
    // STORED, so a create, a sources replace and a logic-only switch are all
    // one test; throwing rolls it back.
    //   EACH     — one device's values, each with its own Run, never several
    //              devices.
    //   ANY, ALL — ONE Run, stored as identical copies on every When (3009).
    //              The engine runs the copy on whichever When rose, so copies
    //              that differ would make what runs depend on which When it
    //              was. The editor never writes them (it locks the tabs out of
    //              EACH while the pairs differ); this holds for every caller.
    async function refuseLogicBreaks(tx, watch_cid) {
        const watch = await tx.get(`SELECT source_logic FROM watch WHERE watch_cid = ?`, [watch_cid]);
        if (!watch) return;
        const rows = await tx.all(
            `SELECT source_cid, target_cid, fire_mode FROM watch_source WHERE watch_cid = ?`, [watch_cid]);

        if (watch.source_logic === 'each') {
            // A kit is one subject; a calculated attribute is its host's (cid.js).
            const Lookup_ = {
                kitOf:    endpoint_cid => app.Kit?.kitOf(endpoint_cid)?.kit_cid ?? null,
                calcHost: calc_cid     => app.Calc?.CALCS?.[calc_cid]?.host_cid ?? null,
            };
            if (subjectsOf(rows, Lookup_).size > 1) {
                throw new CommandError(ERRORS.INVALID_REQUEST,
                    'An Each watch watches one device — these Whens use several.');
            }
            return;
        }

        // A Do schedule's rows each run their own (08:00 at 72, 11:30 at 73):
        // one Run is a condition watch's rule.
        const whens = rows.filter(r => r.fire_mode !== 'schedule_do').map(r => r.source_cid);
        if (whens.length < 2) return;
        const links = await tx.all(
            `SELECT owner_cid, action_cid, enabled, answer, answer_type FROM action
              WHERE owner_cid IN (${whens.map(() => '?').join(', ')})
              ORDER BY execution_order`, whens);
        const runOf = new Map(whens.map(cid => [cid, []]));
        for (const a of links) {
            runOf.get(a.owner_cid).push([a.action_cid, enabledFlag(a.enabled), a.answer ?? null, a.answer_type ?? null]);
        }
        if (new Set([...runOf.values()].map(run => JSON.stringify(run))).size > 1) {
            throw new CommandError(ERRORS.INVALID_REQUEST,
                'An Any or All watch runs one thing — these Whens run different things.');
        }
    }

    // ★ A READING IS WATCHED BY ITS BANDS (migration 3046). A hold or a
    // numeric comparison on a device source is refused, not reinterpreted: read
    // as a plain change it would fire the instant the door opened, where the
    // watch was written to wait. An out-of-date client is the only sender.
    function refuseRetiredSource(s) {
        const device = s.target_type === 'cluster' || s.target_type === 'group' || s.target_type == null;
        if (s.fire_mode === 'hold' || (device && (s.comparison_operator ?? 'eq') !== 'eq')) {
            throw new CommandError(ERRORS.INVALID_REQUEST,
                'This app is out of date — reload it and save again.');
        }
        if (s.target_type === 'band' && !['eq', 'gte'].includes(s.comparison_operator ?? 'eq')) {
            throw new CommandError(ERRORS.INVALID_REQUEST,
                `A band watch enters a band or worse, not "${s.comparison_operator}".`);
        }
    }

    // "Is Open · for at least 10 minutes": seconds a state must last before its
    // When fires, or null. Only on a device source's state the catalog can time
    // (StateClock.times — a group answers for its members' attribute).
    function heldSecondsOf(s) {
        if (s.held_seconds == null || s.held_seconds === '' || Number(s.held_seconds) === 0) return null;
        const held = Number(s.held_seconds);
        if (!Number.isInteger(held) || held < 0 || held > MAX_WAIT_HOURS * 3600) {
            throw new CommandError(ERRORS.INVALID_REQUEST,
                `A When can wait at most ${MAX_WAIT_HOURS} hours.`);
        }
        const isGroup = s.target_type === 'group';
        let attribute_cid = s.target_cid;
        if (isGroup) {
            const { cid, attribute_id } = splitAttrSuffix(s.target_cid ?? '');
            const member = app.Group?.getGroup(cid)?.members?.[0];
            attribute_cid = member ? `${member}.${attribute_id}` : null;
        }
        if ((!isGroup && s.target_type != null && s.target_type !== 'cluster')
            || !attribute_cid || !app.StateClock?.times(attribute_cid)) {
            throw new CommandError(ERRORS.INVALID_REQUEST, 'How long this lasts cannot be timed.');
        }
        return held;
    }

    function refuseWatchLevelRun(params) {
        if (params.actions !== undefined || params.routine_cids !== undefined) {
            throw new CommandError(ERRORS.INVALID_REQUEST,
                'This app is out of date — reload it and save again.');
        }
    }

    // ★ WHAT A READING CAN BE WATCHED FOR IS THE BANDS IT WEARS, so the picker
    // is handed the Ranges per reading — its own and its groups', the engine's
    // answer (Range.wornRanges), not a second resolution here.
    function wornRanges(attrs) {
        const out = {};
        for (const cid of new Set(attrs.map(a => a.attribute_cid))) {
            const list = app.Range?.wornRanges(cid) ?? [];
            if (list.length) out[cid] = list;
        }
        return out;
    }

    // A device's own RATING of a value (CO₂ LevelValue rates MeasuredValue,
    // migration 3054) is not offered once that value wears a Range: the Range is
    // how the house grades it now, and two gradings of one value is one too
    // many to choose between. Filters what may be ADDED only — `keep_cid`, the
    // source being edited, is always offered (see _resolveEndpointAttrRows).
    function withoutSupersededRatings(rows, cidFor, keep_cid) {
        return rows.filter(row => {
            if (row.rates_attribute_id == null) return true;
            const cid = cidFor(row);
            if (cid === keep_cid) return true;
            const rated = cidFor({ ...row, attribute_id: row.rates_attribute_id });
            return !(app.Range?.wornRanges(rated)?.length);
        });
    }

    // ★ On a LEVEL picture (air quality), the device's OWN overall rating — what
    // the picture follows until a Range is attached (shared/ImageStates.js
    // isRatingAttr) — is not offered once any of the subject's readings wears
    // one: the Ranges grade it now, the same reasoning as above for a single
    // value's rating. `rows` are the subject's type's image rules — the
    // service's, or a kit's for all its members. `keep_cid` is always offered.
    function withoutSupersededOverall(attrs, rows, keep_cid) {
        if (!isLevelPicture(rows)) return attrs;
        if (!attrs.some(a => app.Range?.wornRanges(a.attribute_cid)?.length)) return attrs;
        return attrs.filter(a => a.attribute_cid === keep_cid || a.attribute_id == null
            || !isRatingAttr(rows, { cluster_id: parseId(a.attribute_cid).cluster_id, attribute_id: a.attribute_id }));
    }

    // A state its service's headline can be TIMED in offers "for at least" on
    // its When ("is Open · for at least 10 minutes", design/Time_In_State_
    // Design.md §5) — DeviceService.timedStates.
    function markTimeable(attrs, statesOf) {
        return attrs.map(a => a.internal_value != null && !a.calc_cid
            && statesOf(a.attribute_cid)?.includes(String(a.internal_value)) ? { ...a, timeable: true } : a);
    }

    // Calculated attributes (dew point, dew point gap) as watchable rows,
    // watched — like every number — by the bands of their Range.
    function calcAttrs(host_cid) {
        return (app.Calc?.forHost(host_cid) ?? []).map(Calc_ => ({
            attribute_cid:  Calc_.calc_cid,
            calc_cid:       Calc_.calc_cid,
            attribute_id:   null,
            cluster_name:   null,
            attribute_name: Calc_.name,
            internal_value: null,
            display_name:   null,
            value_category: 'numeric',
        }));
    }

    // What ONE service can be watched for: its attribute+value pairs (a state
    // marked when it can be timed), its calculated attributes and its events.
    //
    // Driven from attribute_dict (not cluster_adapter_dict) so every supported
    // attribute appears, not just those with mapped values, and narrowed to the
    // attributes the device actually has in the in-memory index.
    async function serviceWatchables(endpoint_cid, keep_cid) {
        const { protocol } = parseId(endpoint_cid);
        const Ep = app.DeviceService.getEndpoint(endpoint_cid);
        if (!Ep) return { attrs: [], events: [] };

        const epClusters = app.DeviceService.getClustersByEndpoint(endpoint_cid);
        if (epClusters.length === 0) return { attrs: [], events: [] };

        // What this unit actually exposes, which is not what its type declares.
        const { cluster_ids, supportedAttrs } = clusterSupport(epClusters);

        // One row per attribute+value combination (mapped → one row per
        // value; non-mapped → one row with null internal_value).
        const cidFor = row => buildId(endpoint_cid, row.cluster_id, row.attribute_id);
        const rows = withoutSupersededRatings(_resolveEndpointAttrRows(app, {
            endpoint_type_id: Ep.endpoint_type_id, protocol, cluster_ids, kind: 'watch', supportedAttrs,
        }), cidFor, keep_cid);
        const attrs = [
            ...markTimeable(_buildWatchAttrs(rows, cidFor), cid => app.DeviceService.timedStates(cid)),
            ...calcAttrs(endpoint_cid),
        ];
        const rated = withoutSupersededOverall(attrs,
            app.Dictionaries.imageStatesOf(protocol, Ep.endpoint_type_id), keep_cid);

        // Events ride the same round trip as the attributes: they are the
        // other half of one question — "what about this service can be
        // watched" — and a second command would mean a second load path in
        // the editor for the same picker.
        return { attrs: rated, events: _buildWatchEvents(app, endpoint_cid, protocol, epClusters) };
    }

    // What a KIT can be watched for: every member's, then the kit's own
    // calculated attributes. ★ Each row keeps its MEMBER's cid (§5.5, option
    // A) — the reading is the member's, so a watch on it survives the member
    // leaving the kit. A row two members share (an air thermometer and a pipe
    // probe both read Temperature) carries the member's own service name, the
    // way the kit's card names it (managers/Device.js), so the two can be told
    // apart.
    async function kitWatchables(kit_cid, keep_cid) {
        const Kit_  = app.Kit.getKit(kit_cid);
        const parts = [];
        for (const member_cid of Kit_.members ?? []) {
            parts.push({ member_cid, ...(await serviceWatchables(member_cid, keep_cid)) });
        }
        // What a row IS within its member: its cid below the member's, or a
        // calculated attribute's name.
        const slotOf = (row, member_cid) => {
            const cid = row.attribute_cid ?? row.event_cid;
            return cid.startsWith(member_cid + '.') ? cid.slice(member_cid.length) : row.attribute_name;
        };
        const counts = new Map();
        for (const { member_cid, attrs, events } of parts) {
            for (const slot of new Set([...attrs, ...events].map(r => slotOf(r, member_cid)))) {
                counts.set(slot, (counts.get(slot) ?? 0) + 1);
            }
        }
        const attrs = [], events = [];
        for (const { member_cid, attrs: A_, events: E_ } of parts) {
            const shared = [...A_, ...E_].some(r => counts.get(slotOf(r, member_cid)) > 1);
            const member_name = shared ? await kitMemberName(app, member_cid) : null;
            const name = r => counts.get(slotOf(r, member_cid)) > 1 ? { ...r, member_name } : r;
            attrs.push(...A_.map(name));
            events.push(...E_.map(name));
        }
        attrs.push(...calcAttrs(kit_cid));
        return {
            attrs: withoutSupersededOverall(attrs,
                app.Dictionaries.imageStatesOf(KIT_PROTOCOL, Kit_.endpoint_type_id), keep_cid),
            events,
        };
    }

    // Named, because `duplicate` below is create fed by get — the two handlers
    // that already know what a watch is made of.
    const handlers = {

        // Returns all watches enriched for the list view.
        // Includes routine_count, sources array (with display_value), and resolved mode_modifier (or null).
        // Order: broken last, then name ASC.
        [COMMANDS.WATCH_GET_ALL]: async (_params, _user) => {
            const watches = await app.Database.all(
                `SELECT t.*, ${WATCH_ROUTINE_COUNTS_SQL}
                 FROM watch t
                 ORDER BY t.is_dangling ASC, LTRIM(t.name, ?) ASC`,
                [AUTO_NAME_PREFIX]
            );

            const ctx = await watchListContext();
            for (const watch of watches) {
                await enrichWatch(watch, ctx);
                await attachRoutineLinks(watch);
            }

            return { watches };
        },

        // Returns a single watch with full detail: sources (each with its Run)
        // and mode_modifier.
        [COMMANDS.WATCH_GET]: async (params, user) => {
            requireParams(params, ['watch_cid']);

            // The same count columns as the list: the editor hands this object
            // back to App on save, and shared/Broken.js grades a watch from them.
            const watch = await app.Database.get(
                `SELECT t.*, ${WATCH_ROUTINE_COUNTS_SQL} FROM watch t WHERE t.watch_cid = ?`,
                [params.watch_cid]
            );
            if (!watch) throw new CommandError(ERRORS.WATCH_NOT_FOUND, `Watch not found: ${params.watch_cid}`);

            await enrichWatch(watch);
            await attachRoutineLinks(watch);

            return { watch };
        },

        // What a SERVICE can be watched for — or a KIT, which is a service
        // everywhere a service is (design/Ranges_Design.md §5.5).
        [COMMANDS.WATCH_GET_ENDPOINT_ATTRS]: async (params, user) => {
            requireParams(params, ['endpoint_cid']);
            const { attrs, events } = app.Kit?.getKit(params.endpoint_cid)
                ? await kitWatchables(params.endpoint_cid, params.keep_cid)
                : await serviceWatchables(params.endpoint_cid, params.keep_cid);
            return { attrs, events, ranges: wornRanges(attrs) };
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
                Row_sets.push(_resolveEndpointAttrRows(app, {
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

            const cidFor = row => `${params.cluster_group_cid}:${row.attribute_id}`;
            // A state is timed on a group only where every member can time it —
            // of the members the index holds, as for the attributes above.
            const indexed = group.members.filter(member_cid => app.DeviceService.getCluster(member_cid));
            const timedByAll = group_attr_cid => {
                const attribute_id = splitAttrSuffix(group_attr_cid).attribute_id;
                const lists = indexed.map(member_cid =>
                    app.DeviceService.timedStates(`${member_cid}.${attribute_id}`) ?? []);
                return (lists[0] ?? []).filter(state => lists.every(l => l.includes(state)));
            };
            const attrs  = markTimeable(_buildWatchAttrs(
                withoutSupersededRatings(Shared_, cidFor, params.keep_cid), cidFor), timedByAll);

            // The group's own Ranges — the ones every member inherits.
            return { attrs, ranges: wornRanges(attrs) };
        },

        // Create a watch. watch_cid is a server-assigned UUIDv7.
        // Optional sources array: [{ target_cid, internal_value }] — all saved in the same transaction.
        [COMMANDS.WATCH_CREATE]: async (params, user) => {
            // No required name: an absent, blank or marked name means the
            // server derives it (shared/Utils.js AUTO_NAME_PREFIX).

            refuseWatchLevelRun(params);
            checkSourceLogic(params);

            const now         = new Date().toISOString();
            const watch_cid = buildCid(ENTITY.WATCH);

            try {
                await app.Database.transaction(async (tx) => {

                    // A watch is name + enabled + source_logic + modifiers. Fire
                    // semantics (change/band/schedule) live per source, not here.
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

                    await writeWatchMods(tx, watch_cid, 'mode',           params.mode_cids,           now);
                    await writeWatchMods(tx, watch_cid, 'schedule_allow', params.schedule_allow_cids, now);
                    await refuseLogicBreaks(tx, watch_cid);
                });
            } catch (err) {
                if (err.code === '23505') {
                    throw new CommandError(ERRORS.CONFLICT, 'This source is already assigned to this watch');
                }
                throw err;
            }

            // Arm the first occurrence of any schedule sources (no-op otherwise),
            // and start timing any When that waits on a state.
            await app.ScheduleDoEngine?.rearm(watch_cid);
            await app.Watch.rearmHeld(watch_cid);

            // Now the sources and their Runs exist, so an auto field can describe
            // them. The derived text comes back so the client shows what was
            // stored rather than guessing at it.
            const text = await app.AutoName.refresh(ENTITY.WATCH, watch_cid);

            return { watch_cid, ...text };
        },

        // Update name, enabled, mode modifier, and sources (each with its Run).
        // If sources is provided, existing sources are replaced entirely.
        [COMMANDS.WATCH_UPDATE]: async (params, user) => {
            requireParams(params, ['watch_cid']);
            refuseWatchLevelRun(params);
            checkSourceLogic(params);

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
                            params.enabled      !== undefined ? enabledFlag(params.enabled)          : existing.enabled,
                            params.source_logic !== undefined ? params.source_logic                   : existing.source_logic,
                            watch_cid,
                        ]
                    );
                }

                // No `!== undefined` guard here any more: "not mentioned" is the
                // writer's own rule now, stated once for both sibling tables.
                await writeWatchMods(tx, watch_cid, 'mode',           params.mode_cids);
                await writeWatchMods(tx, watch_cid, 'schedule_allow', params.schedule_allow_cids);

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
                    //
                    // ★★ KEPT MEANS *SENT* WITHOUT CONDITIONS — never merely
                    // absent. A stored source the payload leaves out is one the
                    // user deleted (or edited into a different event), and it
                    // goes. Keeping every stored source that was not restated
                    // made an event source impossible to delete from the editor:
                    // the deleted row survived the save and came back beside its
                    // replacement.
                    const sent   = params.sources ?? [];
                    const stated = new Set(
                        sent.filter(s => s.target_type === 'event' && Array.isArray(s.fields))
                            .map(s => s.target_cid)
                    );
                    const sentCids = new Set(sent.map(s => s.target_cid));
                    const storedEvents = await tx.all(
                        `SELECT source_cid, target_cid FROM watch_source
                          WHERE watch_cid = ? AND COALESCE(target_type, '') = 'event'
                          ORDER BY evaluation_order, created_at`,
                        [watch_cid]
                    );
                    const keptCids  = new Set(storedEvents
                        .filter(r => sentCids.has(r.target_cid) && !stated.has(r.target_cid))
                        .map(r => r.target_cid));
                    const keptRows  = storedEvents.filter(r => keptCids.has(r.target_cid));
                    const doomedIds = storedEvents.filter(r => !keptCids.has(r.target_cid))
                                                  .map(r => r.source_cid);

                    const replaceable = sent.filter(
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

                    // ★ ONE NUMBERING FOR KEPT AND NEW ROWS: each source's place
                    // in the list as saved. Numbering only the inserted rows
                    // restarts at 1 and collides with a kept row — two "1:"
                    // lines on one watch. A kept row claims the first unclaimed
                    // entry naming its cid; one with no entry left goes after
                    // the end, so no two rows can share a number.
                    const positions = new Map(sent.map((s, i) => [s, i + 1]));
                    const places    = sent.filter(s => keptCids.has(s.target_cid));
                    let   extra     = sent.length;
                    for (const r of keptRows) {
                        const i     = places.findIndex(s => s.target_cid === r.target_cid);
                        const entry = i >= 0 ? places.splice(i, 1)[0] : null;
                        const order = entry ? positions.get(entry) : ++extra;
                        await tx.run(`UPDATE watch_source SET evaluation_order = ? WHERE source_cid = ?`,
                                     [order, r.source_cid]);
                        // Its conditions are kept, but its Run is still the
                        // caller's to set — the row keeps its cid, so replace
                        // the run rows in place.
                        if (Array.isArray(entry?.actions)) {
                            await tx.run(`DELETE FROM action WHERE owner_cid = ?`, [r.source_cid]);
                            await insertOwnerActions(tx, r.source_cid, entry.actions);
                        }
                    }
                    await insertSources(tx, watch_cid, replaceable, new Date().toISOString(), positions);
                }

                await refuseLogicBreaks(tx, watch_cid);
            });

            // Clear any armed reminders — sources/enabled may have changed. They
            // re-arm on the next band entered or state held, with the fresh config.
            app.Timer?.cancelRemindersForWatch?.(watch_cid);

            // Recompute the armed occurrence — covers enable/disable, edited
            // fire times, and switches to/from the schedule type — and time
            // the held states again with the fresh config.
            await app.ScheduleDoEngine?.rearm(watch_cid);
            await app.Watch.rearmHeld(watch_cid);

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
                     WHERE a.owner_cid IN (SELECT source_cid FROM watch_source WHERE watch_cid = ?)
                       AND NOT EXISTS (SELECT 1 FROM action a2
                                        WHERE a2.action_cid = r.routine_cid
                                          AND a2.owner_cid NOT IN (SELECT source_cid FROM watch_source
                                                                    WHERE watch_cid = ?))`,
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

                // Each source's run rows (owner_cid = source_cid) and per-source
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
                await tx.run(`DELETE FROM watch          WHERE watch_cid = ?`, [watch_cid]);
            });

            app.Timer?.cancelRemindersForWatch?.(watch_cid);
            app.ScheduleDoEngine?.cancel(watch_cid);
            await app.Watch.rearmHeld(watch_cid);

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
            const enabled = isEnabled(row.enabled) ? 0 : 1;

            await app.Database.run(
                'UPDATE watch SET enabled=? WHERE watch_cid=?', [enabled, watch_cid]
            );

            // A disabled watch must not keep a reminder armed; a schedule
            // arms/disarms with its enabled state.
            app.Timer?.cancelRemindersForWatch?.(watch_cid);
            await app.ScheduleDoEngine?.rearm(watch_cid);
            await app.Watch.rearmHeld(watch_cid);

            return { watch_cid, enabled };
        },

        // Stop a watch's reminders — "I know, the garage is open". The watch
        // stays active and reminds again the next time the band is entered.
        [COMMANDS.WATCH_REMINDER_CANCEL]: async (params, user) => {
            requireParams(params, ['watch_cid']);
            // Across all of the watch's sources, optionally narrowed to one
            // reading (a group watch reminds per member).
            app.Timer?.cancelRemindersForWatch?.(params.watch_cid, params.member_cid ?? null);
            return { watch_cid: params.watch_cid, member_cid: params.member_cid ?? null };
        },

        // ⚠ A COPY IS MADE WHERE THE RECORD LIVES. The card used to read the
        // watch back and re-state the create payload field by field — a third
        // statement of what a watch is made of, after the editor's save and
        // create itself. Twice it lost something and said nothing: an event
        // source's conditions (insertSources refuses a source that states none,
        // so those sources vanished from the copy — and before that it widened
        // them, which was worse), and each source's `enabled`, so a held source
        // came back switched on.
        //
        // The NAME comes from the caller: "Copy of {name}" is a translated
        // string and translations live on the client.
        [COMMANDS.WATCH_DUPLICATE]: async (params, user) => {
            requireParams(params, ['watch_cid', 'name']);

            const { watch } = await handlers[COMMANDS.WATCH_GET](
                { watch_cid: params.watch_cid }, user);

            // Each source carries every field insertSources reads; only its own
            // run list is named differently on the way in. ⚠ `params` and
            // `enabled` travel WITH each link: dropping them made a copied
            // thermostat schedule forget its 72 and its 73, and switched a held
            // Run back on.
            const sources = (watch.sources ?? []).map(s => ({
                ...s,
                actions: (s.run ?? []).map(r => ({ id: r.action_cid, enabled: r.enabled, answer: r.answer })),
            }));

            const { watch_cid } = await handlers[COMMANDS.WATCH_CREATE]({
                name:         params.name,
                description:  watch.description ?? null,
                source_logic: watch.source_logic ?? 'or',
                mode_cids:    (watch.mode_modifier ?? [])
                    .map(m => ({ cid: m.mode_cid, enabled: m.enabled })),
                schedule_allow_cids: (watch.schedule_allow_modifier ?? [])
                    .map(a => ({ cid: a.schedule_allow_cid, enabled: a.enabled })),
                sources,
            }, user);

            // Answered in the shape the LIST speaks, so the caller appends the
            // record rather than assembling a second one by hand. Not WATCH_GET:
            // the detail projection lacks the count columns GET_ALL adds in SQL,
            // and shared/Broken.js grades a record from exactly those — a copy
            // appended without them would read as broken until the next refetch.
            const created = await app.Database.get(
                `SELECT t.*, ${WATCH_ROUTINE_COUNTS_SQL} FROM watch t WHERE t.watch_cid = ?`,
                [watch_cid]
            );
            await enrichWatch(created);
            await attachRoutineLinks(created);
            return { watch: created };
        },

    };

    return handlers;
}
