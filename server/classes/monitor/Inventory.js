// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// THE SYSTEM MONITOR INVENTORY
// ============================================================================
// The three standing facts about this system that no other screen keeps:
//
//   OFFLINE    devices that are dark
//   BROKEN     watches and routines that cannot do what they say
//   DISABLED   things the user deliberately switched off
//
// One summary line, three sections, one module — because the three are read
// together, sized against each other ("2 broken, 7 switched off"), and every
// one of them is the same KIND of fact: a standing condition nobody is being
// alarmed about. Splitting them across three call sites is how the offline
// count and Home's Current Issues came to disagree about Ignore devices.
//
//   inventoryCounts   the summary line — three numbers, split by importance, on the SYSTEM_STATUS poll
//   inventoryList     the expansion — every row, on demand only
//
// Counts and rows come from ONE read (`_read`) so the number on the line can
// never disagree with the number of rows behind it.
//
// ─── The alarm / inventory split ────────────────────────────────────────────
//
// ★ This is NOT Home's Current Issues, and the difference decides every
// filtering question below. Current Issues is the ALARM: acknowledged things
// leave it, and it goes quiet. This is the INVENTORY: it stays until the thing
// is actually fixed. Ack-filter the inventory and it becomes a second ack, and
// the two will drift.
//
// What the two DO agree on is what is worth mentioning at all. A device set to
// "Ignore" is absent from both, because the user said that device going dark is
// not an event — and a rule the user set on the device must not be overruled by
// the screen reading it. Home has enforced that since severity was rebuilt
// (levelOfResponse(importance) > NOMINAL); the Monitor did not, which is why an
// Ignore device could sit in this list forever while Home stayed clean.
//
// ─── What is NOT counted twice ──────────────────────────────────────────────
//
// The counting rule is the same one Disableable.js states: ONE decision, ONE
// row. So:
//   • a DISABLED device is not offline. It is switched off, and it is counted
//     under Disabled.
//   • a DISABLED watch or routine is not broken. Whatever is wrong inside it is
//     downstream of the switch the user already threw, and switching it back on
//     is a single decision that restores all of it.
//   • a watch broken ONLY by an Ignore device is not broken here, for the same
//     reason the device itself is not offline here.
//
// ⚠ NOT COUNTED TWICE is not the same as NOT SHOWN. A Disabled row now carries
// the things its one switch silenced as CHILDREN — a bridge's bridged devices, a
// watch's own sub-rows — and the count is the top-level rows, so it still reads
// one per decision. Suppressing those children instead was the older reading of
// this same rule, and it answered "how many" correctly while refusing to answer
// "why is this dark", which is the question the list is opened for.
// ============================================================================

import { cidName, isEnabled } from '../../../shared/Utils.js';
import { nodeCidOf } from '../../../shared/cid.js';
import { LEVEL, SITUATIONS, levelOfResponse } from '../../../shared/Severity.js';
import { recordSituations } from '../../../shared/Broken.js';
import { repeatLimits, repeatsOverLimit } from '../../../shared/RoutineBlocks.js';
import { unavailableCids, buildUnavailableContext, WATCH_ROUTINE_COUNTS_SQL, notifyGap } from '../client/command/_shared.js';
import { listDisabled, classifyWatches, FUNCTION } from '../storage/Disableable.js';
import { attachNotifyRows } from '../routine/Steps.js';

// ============================================================================
// OFFLINE
// ============================================================================

/**
 * Devices that are dark and worth mentioning.
 *
 * EXISTENCE comes from the node table; STATUS comes from the index. Those are
 * two different questions and they have two different best answers, which is
 * why this reads both instead of picking one:
 *
 *   • The index is what the adapters keep current, so it holds the freshest
 *     status — a row the database has not caught up on yet would report a
 *     device as dark seconds after it came back.
 *   • But the index only holds what the adapter still REPORTS. Enumerating it
 *     meant a node the adapter had stopped listing was counted by nothing at
 *     all: _syncNodes re-hydrates only the leftovers whose row still reads
 *     ONLINE, so from the second sync after a device leaves a vendor account
 *     onwards it is indexed nowhere — and this list went QUIET about exactly
 *     the devices that were most broken, while every card still showed them
 *     dark. Four dark devices reported as one, with no way to tell from here
 *     that the other three existed.
 *
 * ⚠ Absent from the index therefore reads as DARK, the same rule the device
 * card applies (`node?.status ?? 2`) — with one tolerance the card does not
 * need. A full sync CLEARS its fabric from the index before rebuilding it, and
 * this list rides a 12s poll, so that window is reachable: without the
 * isSyncingProtocol() check every device on the fabric would read dark for the
 * seconds a restart takes. Inside that window the table's status is the honest
 * answer, because index absence proves nothing while the index is being rebuilt.
 *
 * Two exclusions, both of them the user's own instruction:
 *   `enabled = 0`     out of service is not offline (counted under Disabled)
 *   importance Ignore the user said this one going dark is not an event
 *
 * ⚠ The acknowledged SUBSET used to be counted here and reported beside the
 * offline number. It is gone by request, not by oversight: this list is the
 * inventory, and an inventory says what is true, not what has been noticed. The
 * per-device ack (migration 0007) is untouched — it still silences the ALARM,
 * which is the surface that ack was built for.
 */
async function _offline(App) {
    // status IN (1, 2) — a REMOVED row is not a device that has gone dark, and
    // it is the same pair _reconcileIndexStatus treats as "live rows". One
    // query: importance rides along with the enumeration instead of being
    // fetched for the survivors afterwards.
    const rows = await App.Database.all(
        `SELECT node_cid, protocol, status, enabled, importance FROM node WHERE status IN (1, 2)`
    );

    const Svc = App.DeviceService;
    const dark = rows.filter(row => {
        const Node = Svc?.getNode?.(row.node_cid);
        // Index first (freshest), then the row, and only then the assumption
        // that an unindexed node is dark — see the ⚠ above for why the middle
        // case exists at all.
        const status  = Node ? Node.status
                      : App.SyncService?.isSyncingProtocol?.(row.protocol) ? row.status
                      : 2;
        const enabled = Node ? Node.enabled : row.enabled;
        return isEnabled(enabled) && status !== 1;
    });

    const services = await _offlineServices(App, new Set(dark.map(r => r.node_cid)));
    if (dark.length === 0) return services;

    // ★ The Ignore filter, and the whole of change (1). Testing the LEVEL rather
    // than a literal means the list tracks the setting instead of disagreeing
    // with it: Ignore (0) is absent, everything from "Just show it" (1) up is
    // present, which is what those words promise. Home's Current Issues has
    // tested exactly this since severity was rebuilt.
    const listed = dark.filter(r => levelOfResponse(r.importance) > LEVEL.NOMINAL);

    // Named HERE, through cidName — the app's one cid→readable chokepoint, and
    // the same call the offline ALERT uses to name the very same device.
    //
    // Not resolved on the client: a node cid is depth 3, and deviceFromCid()
    // returns null below depth 4 (it is built to resolve a SERVICE), so every
    // client-side attempt falls through to printing the raw cid.
    //
    // `importance` rides along as a FACT, not a level — the same contract the
    // device list uses: the server never stamps a severity, so a policy edit
    // costs a client re-render rather than a rebroadcast. The strip resolves it
    // through the shared resolver, so this list cannot drift from the color the
    // device's own card shows.
    const out = await Promise.all(listed.map(async r => ({
        id:         r.node_cid,
        owner:      r.node_cid,
        label:      await cidName(App, r.node_cid),
        importance: r.importance ?? null,
    })));

    return [...out, ...services];
}

/**
 * SERVICES that are dark while their device is not.
 *
 * ★ WHY THIS IS A SEPARATE PASS. The list above reads the node index, and that
 * was the whole of "offline" for as long as a service could only go dark by way
 * of its device. A Pi speaker broke that: the host node IS the server process
 * and can never be offline, so an unplugged USB speaker was invisible to every
 * count on this screen while its card sat there reading ready. Reachability now
 * has two levels (DeviceService.isTargetAvailable) and so does this list.
 *
 * ⚠ ONE DECISION, ONE ROW — the counting rule this whole module states. A
 * service belonging to a device already listed above is NOT repeated here: the
 * device being dark is the one fact, and its services are downstream of it.
 * That is what `darkNodes` is for.
 *
 * The three exclusions are the node list's own, applied one level down:
 *   node `enabled = 0`   out of service is not offline (counted under Disabled)
 *   service disabled     same decision, at the service level (migration 2009)
 *   importance Ignore    the user said this device going dark is not an event —
 *                        read from the NODE, because importance is a device
 *                        setting and a service has none of its own
 *
 * `owner` is the ENDPOINT cid, not the node's: navigateToCid resolves an
 * endpoint-deep cid straight to that service, which is where the fix is (plug
 * it back in, or take the entry out of the audio devices card). Sending the user
 * to the device would land them on a card whose other services are all fine.
 */
async function _offlineServices(App, darkNodes) {
    const Svc = App.DeviceService;
    const endpoints = Object.values(Svc?.getAllEndpoints?.() ?? {});
    if (endpoints.length === 0) return [];

    // An Endpoint carries its parts but not its node_cid, so resolve it the way
    // everything else does rather than re-joining the pieces here.
    const missing = endpoints
        .map(ep => ({ ep, node_cid: nodeCidOf(ep.endpoint_cid) }))
        .filter(({ ep, node_cid }) =>
               node_cid
            && !darkNodes.has(node_cid)
            && isEnabled(Svc.getNode(node_cid)?.enabled)
            && !Svc.isServiceDisabled(ep.endpoint_cid)
            && Svc.isServiceAvailable(ep.endpoint_cid) === false);
    if (missing.length === 0) return [];

    const node_cids = [...new Set(missing.map(m => m.node_cid))];
    const rows = await App.Database.all(
        `SELECT node_cid, importance FROM node WHERE node_cid IN (${node_cids.map(() => '?').join(',')})`,
        node_cids
    );
    const importance = new Map(rows.map(r => [r.node_cid, r.importance]));

    return (await Promise.all(missing.map(async ({ ep, node_cid }) => {
        const imp = importance.get(node_cid) ?? null;
        if (levelOfResponse(imp) <= LEVEL.NOMINAL) return null;
        return {
            id:         ep.endpoint_cid,
            owner:      ep.endpoint_cid,
            label:      await cidName(App, ep.endpoint_cid),
            importance: imp,
        };
    }))).filter(Boolean);
}

// ============================================================================
// BROKEN
// ============================================================================

/**
 * Watches and routines that cannot do what they say.
 *
 * ★ The rule is NOT written here. `recordSituations` in shared/Broken.js is the
 * one definition of what "broken" means, and it is the same call the cards make
 * — which is the entire reason it moved to shared/. Re-expressing those
 * conditions in SQL would be cheaper to write once and guaranteed to drift; the
 * "only groups break" asymmetry in CidReferences.js is what that costs.
 *
 * What this function does is BUILD THE SHAPE that rule reads. It is the counts
 * projection (source_count / enabled_source_count / …), which the rule already
 * accepts as a first-class input, gathered in a fixed number of set-based
 * queries rather than per record — this rides a 12s poll.
 */
async function _broken(App) {
    const fnForWatch = await classifyWatches(App);

    // Devices, for the importance a record inherits from what it touches. A Map
    // skips the group/kit filtering the rule would otherwise do on an array.
    const deviceRows = await App.Database.all(`SELECT node_cid, importance FROM node`);
    const byNode     = new Map(deviceRows.map(r => [r.node_cid, r]));

    // ★ The Ignore rule is NOT applied here. It lives inside unavailableCids(),
    // the one implementation, which is what makes this list and the cards agree
    // about the same device. A private copy of it here is precisely the bug this
    // module last shipped: the Monitor went quiet about an ignored device while
    // every card still reported it as offline.
    const unavailableCtx = await buildUnavailableContext(App);

    // ── Routines ────────────────────────────────────────────────────────────
    // Switched-off records are excluded in SQL: whatever is wrong inside one is
    // downstream of the switch the user already threw, and it is already counted
    // under Disabled.
    const routines = await App.Database.all(
        `SELECT r.routine_cid, r.name, r.enabled,
                (SELECT COUNT(*) FROM routine_action ra
                  WHERE ra.routine_cid = r.routine_cid) AS action_count,
                (SELECT COUNT(*) FROM routine_action ra
                  WHERE ra.routine_cid = r.routine_cid AND ra.enabled = 1) AS enabled_action_count
           FROM routine r
          WHERE r.enabled = 1`
    );

    // One query for every action row the rule needs to see, grouped in JS. The
    // rule reads `actions[].is_dangling` for deleted targets and needs the
    // target cids to decide which are merely offline.
    // repeat_times / repeat_seconds are for repeatsOverLimit below.
    // `action_type`, `annunciator_cid` and the channels ride along for notifyGap — a Tell Someone
    // step has to be read to know which channels it uses, and reading them in
    // the same sweep keeps this at one query per table rather than one per routine.
    const actionRows = await App.Database.all(
        `SELECT routine_cid, execution_order, enabled, is_dangling, dangling_cid, target_cid,
                action_type, annunciator_cid, repeat_times, repeat_seconds
           FROM routine_action`
    );
    await attachNotifyRows(App.Database, actionRows);
    const actionsByRoutine = new Map();
    for (const row of actionRows) {
        if (!actionsByRoutine.has(row.routine_cid)) actionsByRoutine.set(row.routine_cid, []);
        actionsByRoutine.get(row.routine_cid).push(row);
    }

    // Which routines are gated on an Allow schedule naming a sun event with no
    // home location to resolve it against. Empty when the location is set, so
    // the loop below costs nothing on a configured box — same contract, and the
    // same failure, as the watch pass further down.
    const needRoutineLocation = (await App.Sun?.routinesNeedingLocation()) ?? new Set();
    const soundMissing        = (await App.Sound?.routinesWithMissingSound()) ?? new Set();

    for (const routine of routines) {
        routine.actions = actionsByRoutine.get(routine.routine_cid) ?? [];
        // See the note on watch.target_cids below — every device it touches, so a
        // routine that does nothing still knows how important it would have been.
        routine.target_cids = routine.actions.map(a => a.target_cid).filter(Boolean);
        routine.unavailable_cids = await unavailableCids(App, routine.target_cids, unavailableCtx);
        routine.needs_home_location = needRoutineLocation.has(routine.routine_cid) ? 1 : 0;
        // The same computer the routine's own card uses — see notifyGap.
        routine.notify_gap = notifyGap(App, routine.actions);
        routine.repeat_over_limit = repeatsOverLimit(routine.actions, repeatLimits(App.config?.routines)) ? 1 : 0;
        routine.sound_missing = soundMissing.has(routine.routine_cid) ? 1 : 0;
    }
    const routineByCid = new Map(routines.map(r => [r.routine_cid, r]));

    // ── Watches (and Schedules) ─────────────────────────────────────────────
    // The routine counts ARE WATCH_GET_ALL's — literally the same SQL — so the
    // rule sees the same numbers here as it does behind a card.
    // `enabled_source_count` is the one this projection adds: without it a watch
    // read from a counts projection could never be found inert, and inert is the
    // case no other screen reports at all.
    const watches = await App.Database.all(
        `SELECT t.watch_cid, t.name, t.enabled, t.is_dangling, t.dangling_cid,
                (SELECT COUNT(*) FROM watch_source s
                  WHERE s.watch_cid = t.watch_cid) AS source_count,
                (SELECT COUNT(*) FROM watch_source s
                  WHERE s.watch_cid = t.watch_cid AND s.enabled = 1) AS enabled_source_count,
                ${WATCH_ROUTINE_COUNTS_SQL}
           FROM watch t
          WHERE t.enabled = 1`
    );

    const sourceRows = await App.Database.all(
        `SELECT watch_cid, target_cid FROM watch_source`);
    const targetsByWatch = new Map();
    for (const row of sourceRows) {
        if (!targetsByWatch.has(row.watch_cid)) targetsByWatch.set(row.watch_cid, []);
        targetsByWatch.get(row.watch_cid).push(row.target_cid);
    }

    // The routines a watch runs directly — the rule walks these so a watch
    // surfaces the breakage of what it runs (it isn't flagged itself when only a
    // routine it executes is impaired). Matches WATCH_GET_ALL's routine_cids:
    // read through the SOURCES, which own every run row (3009). Keyed by the
    // watch alone this never saw a Do schedule's per-row routines at all.
    const runRows = await App.Database.all(
        `SELECT DISTINCT s.watch_cid, a.action_cid
           FROM action a
           JOIN watch_source s ON s.source_cid = a.owner_cid
           JOIN routine r      ON r.routine_cid = a.action_cid`);
    const runsByWatch = new Map();
    for (const row of runRows) {
        if (!runsByWatch.has(row.watch_cid)) runsByWatch.set(row.watch_cid, []);
        runsByWatch.get(row.watch_cid).push(row.action_cid);
    }

    // Which watches name a sun event with no home location to resolve it
    // against. Empty when the location is set, so the loop below costs nothing
    // on a configured box.
    const needLocation = (await App.Sun?.watchesNeedingLocation()) ?? new Set();
    // Which watches have a band When naming no band — the same answer the
    // watch card reads (Watch.watchesNeedingBand).
    const needBand = (await App.Watch?.watchesNeedingBand()) ?? new Set();

    for (const watch of watches) {
        watch.needs_home_location = needLocation.has(watch.watch_cid) ? 1 : 0;
        watch.needs_band          = needBand.has(watch.watch_cid) ? 1 : 0;
        watch.routine_cids     = runsByWatch.get(watch.watch_cid) ?? [];
        // `target_cids` is what a record's INHERITED response is read from — every
        // device it touches, working or not — so it must be supplied even when
        // nothing is wrong. Without it a watch that merely does nothing has no
        // device to be as important as.
        watch.target_cids      = targetsByWatch.get(watch.watch_cid) ?? [];
        watch.unavailable_cids = await unavailableCids(App, watch.target_cids, unavailableCtx);
    }

    // ── Ask the one rule ────────────────────────────────────────────────────
    const out = [];
    const consider = (record, fn, id, label) => {
        const { situations, response, reasonKey } = recordSituations(record, byNode, routineByCid);
        if (situations.length === 0) return;
        out.push({
            function:   fn,
            situation:  _worstSituation(situations),
            // ★ The situation alone cannot group these rows. Several distinct
            // faults share `record.not_configured` — a half-built watch and a
            // schedule waiting on the home location are both "live, does
            // nothing" — so the REASON is what tells them apart, and it is also
            // what decides where the row should send the user (REASON_FIX).
            reason:     reasonKey,
            id,
            owner:      id,
            label,
            importance: response,
        });
    };

    for (const routine of routines) {
        consider(routine, FUNCTION.ROUTINE, routine.routine_cid, routine.name);
    }
    for (const watch of watches) {
        // ★ Through fnForWatch, never a constant. `watch` holds both Watches and
        // Schedules; hardcoding WATCH here files every broken Schedule under the
        // wrong heading, which is the single most repeated mistake in this area.
        consider(watch, fnForWatch(watch.watch_cid), watch.watch_cid, watch.name);
    }

    // ── Curves ──────────────────────────────────────────────────────────────
    // A curve has no enable switch and nothing to run, so the only two ways it
    // can be wrong are empty and unplaceable-on-the-clock. It earns a place here
    // because a curve with a sunset point silently drops that point and returns
    // the WRONG level — a failure with no symptom anywhere else.
    const needCurveLocation = (await App.Sun?.curvesNeedingLocation()) ?? new Set();

    // ⚠ THE TABLE, NOT App.Curve.getAll(), AND THAT IS THE WHOLE POINT. Curve
    // .load() DROPS a curve whose rows will not parse, so the memory map is a
    // subset of the table — read the map here and a malformed curve would stop
    // being reported at the exact moment it became broken. This list exists to
    // show things that are wrong; reading it from the index that skips them
    // would be the inventory agreeing with the bug. A curve that will not parse
    // arrives below as row_count 0 and is reported as empty, which is the
    // nearest true thing this screen can say about it.
    const curves = await App.Database.all(
        `SELECT curve_cid, name, rows FROM curve`);
    for (const curve of curves) {
        let rowCount = 0;
        try {
            const parsed = JSON.parse(curve.rows);
            rowCount = Array.isArray(parsed) ? parsed.length : 0;
        } catch { rowCount = 0; }

        consider({
            curve_cid:           curve.curve_cid,
            row_count:           rowCount,
            needs_home_location: needCurveLocation.has(curve.curve_cid) ? 1 : 0,
        }, FUNCTION.CURVE, curve.curve_cid, curve.name);
    }

    // ── Calculated readings ─────────────────────────────────────────────────
    // From the tables, not App.Calc, for the reason the curve note above gives.
    // An input is lost when its service row is gone; an input that is merely
    // offline is not reported, because it heals by itself.
    const calcInputs = await App.Database.all(
        `SELECT c.calc_cid, c.name, i.source_cid,
                (SELECT COUNT(*) FROM device_service ds
                  WHERE i.source_cid LIKE ds.endpoint_cid || '.%') AS present
           FROM calc_reading c JOIN calc_input i ON i.calc_cid = c.calc_cid`);
    const calcs = new Map();
    for (const row of calcInputs) {
        if (!calcs.has(row.calc_cid)) {
            calcs.set(row.calc_cid, { calc_cid: row.calc_cid, name: row.name, target_cids: [], lost_input_cids: [] });
        }
        const Calc_ = calcs.get(row.calc_cid);
        Calc_.target_cids.push(row.source_cid);
        if (!row.present) Calc_.lost_input_cids.push(row.source_cid);
    }
    for (const Calc_ of calcs.values()) {
        consider(Calc_, FUNCTION.CALC, Calc_.calc_cid, Calc_.name);
    }

    return out;
}

// A record is in at most two situations, and the row can show one. Deleted
// outranks offline for the same reason the reason line prefers it: it is the
// permanent one, and the only one that needs a human edit.
function _worstSituation(situations) {
    if (situations.includes(SITUATIONS.RECORD_DANGLING))       return SITUATIONS.RECORD_DANGLING;
    if (situations.includes(SITUATIONS.TARGET_UNAVAILABLE))    return SITUATIONS.TARGET_UNAVAILABLE;
    return SITUATIONS.RECORD_NOT_CONFIGURED;
}

// ============================================================================
// THE INVENTORY
// ============================================================================

/**
 * Every inventory row, in all three sections, from one read.
 *
 * Counts and detail both come through here so the number on the summary line
 * can never disagree with the number of rows behind it — the failure mode a
 * separately-computed count always eventually finds.
 */
async function _read(App) {
    const [offline, broken, disabled] = await Promise.all([
        _offline(App),
        _broken(App),
        listDisabled(App),
    ]);

    // No row carries its own section name: the three arrays ARE the sections,
    // and a field repeating the key it is filed under is a second copy of the
    // same fact.
    return { offline, broken, disabled };
}

/**
 * The summary line: three numbers, each split by the FACTS its level is read
 * from. Rides SYSTEM_STATUS, which the strip already polls every 12s.
 *
 * The DETAIL is deliberately not here — it is fetched on expand. A list of every
 * switched-off record has no business on a 12s loop.
 *
 * ★ `tally` carries facts, never levels — the same contract as the rows. The
 * client turns each entry into a level with the very rule it uses for a detail
 * row (_rowInventory.js `inventoryLevel`), so the pills on the summary line
 * cannot disagree with the rows under them. A tally entry carries the row's own
 * field names for that reason: one function reads both.
 *   offline, disabled   { importance, count }
 *   broken              { situation, importance, count }
 *
 * @returns {Promise<{offline: {count: number, tally: object[]}, broken: {count: number, tally: object[]}, disabled: {count: number, tally: object[]}}>}
 */
export async function inventoryCounts(App) {
    const { offline, broken, disabled } = await _read(App);

    return {
        offline:  { count: offline.length,  tally: _tally(offline,  ['importance']) },
        broken:   { count: broken.length,   tally: _tally(broken,   ['situation', 'importance']) },
        disabled: { count: disabled.length, tally: _tally(disabled, ['importance']) },
    };
}

// Rows → one entry per distinct combination of `fields`, with how many share it.
function _tally(rows, fields) {
    const byKey = new Map();
    for (const row of rows) {
        const key = fields.map(f => row[f] ?? '').join('\u0000');
        let Entry_ = byKey.get(key);
        if (!Entry_) {
            Entry_ = { count: 0 };
            for (const f of fields) Entry_[f] = row[f] ?? null;
            byKey.set(key, Entry_);
        }
        Entry_.count++;
    }
    return [...byKey.values()];
}

/**
 * The expansion: every row of all three sections, each carrying the owner cid
 * its link should open.
 *
 * One call rather than one per group. The summary line is a single expander now,
 * so opening it needs everything at once — and a request per group would put N
 * round trips behind one tap.
 *
 * Disabled rows keep their `function` and `level` so the expansion can still
 * sub-head them ("Watch · When"); Broken rows carry `function` and `situation`
 * for the same purpose.
 *
 * @returns {Promise<{offline: object[], broken: object[], disabled: object[]}>}
 */
export async function inventoryList(App) {
    return await _read(App);
}
