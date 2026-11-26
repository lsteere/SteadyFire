// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BROKEN
// ============================================================================
// The single definition of "what is wrong with this watch, routine or curve"
// for the whole product. Browser-safe — no Node.js dependencies — because BOTH
// sides now ask it and they must never disagree.
//
// Curves joined late and are the odd one out: they have no sources, nothing to
// run and no targets, so most of this file does not apply to them. They are
// here anyway because the alternative was a second, nearly-identical rule for
// the one thing that CAN be wrong with one — and two rules for "does this
// record work" is exactly the drift this module exists to prevent.
//
// This lived in client/src/utils/helpers.js while only cards asked the
// question. The System Monitor's Broken inventory made it a second caller, on
// the other side of the wire, and a rule with two callers on two sides is a
// rule that gets written twice. The alternative considered and rejected was a
// server-side SQL re-expression of the same conditions: cheaper to write once,
// and guaranteed to drift — the "only groups break" asymmetry in
// CidReferences.js is the standing example of what that costs.
//
// Three ways a record can be wrong, and they need three different fixes:
//
//   dangling      the target was DELETED. Permanent; needs a human edit.
//   unavailable   the target exists but its node is dark. Transient; self-heals.
//   does nothing  live, and has no effect. Reached STRUCTURALLY (a watch with
//                 no sources, nothing to run, a routine with no actions) or
//                 INERTLY (complete, but every part switched off one by one).
//
// ★ The first two are kept apart deliberately and must stay apart. Merging them
// was the last place the conflation survived: a device that is merely offline
// got reported as "missing", which is only true of one that has left the
// fabric, and sends the user to re-add a device sitting right there.
//
// What this file does NOT do: it says what is TRUE, never how bad it is.
// Severity comes from shared/Severity.js, which is what makes "does nothing"
// tunable from one place instead of hardcoded at each call site.
//
// ─── The shape it reads ─────────────────────────────────────────────────────
//
// Every function here takes a RECORD in either of the two projections the
// server already ships, and reads whichever it finds:
//
//   list   (WATCH_GET_ALL / ROUTINE_GET_ALL) — source_count, routine_count,
//          enabled_routine_count, action_count
//   detail (WATCH_GET / ROUTINE_GET)         — sources[], routines[], alerts[],
//          actions[]
//
// That is why the server can answer the inventory from a cheap counts query
// instead of loading every record in full: the counts projection is a first-
// class input here, not a degraded one.
// ============================================================================

import { nodeCidOf, baseCid, isProtocolCid, parseId, ENTITY } from './cid.js';
import { SITUATIONS, DEFAULT_RESPONSE, inheritResponse } from './Severity.js';
import { isEnabled } from './Utils.js';
import { blockStructure } from './RoutineBlocks.js';

/**
 * Reasons whose repair is NOT inside the record, and the System Settings card
 * that holds it.
 *
 * ★ Every other reason is fixed where it is read: a watch with no source needs
 * a source added, on the page the user is already looking at. These are
 * different — the record is built correctly and the missing piece is a
 * server-wide setting — so the record's own editor is the one page that cannot
 * repair them.
 *
 * Two things read this, and they must agree: the System Monitor gathers such
 * rows under the named setting and sends a click there, and the card's reason
 * line states the same sentence WITHOUT linking (a link inside an already-
 * tappable card fires both). One entry decides both behaviours.
 *
 * ⚠ The key is shared by every record type that can hit the same wall — a
 * schedule and a curve both report `broken.no_home_location` — because it is
 * one fault with one fix, and two keys would be two sentences waiting to drift.
 */
export const REASON_FIX = Object.freeze({
    'broken.no_home_location': 'location',
    // A Tell Someone step whose every channel needs something this server does
    // not have. Same shape as the location above — the record is built
    // correctly, one server-wide setting is missing, and the record's own editor
    // is the one page that cannot repair it.
    'broken.no_speaker':       'audio',
    'broken.no_tts':           'tts',
    'broken.no_email':         'email',
});

// The cids that impair a routine/watch, from BOTH causes, deduped.
//
// Transitivity is the same for both: a watch surfaces the causes of any routine
// it runs, because the watch isn't itself flagged when only a routine it
// executes is impaired (it still fires — the routine just skips the dead step).
// Pass `routines` (array or Map by routine_cid) to enable that.
export function brokenCauseCids(record, routines) {
    return [...new Set([
        ...danglingCauseCids(record, routines),
        ...unavailableCauseCids(record, routines),
    ])];
}

// Walk a record and its transitively-run routines, collecting cids with `pick`.
// One traversal shared by both causes so they can never disagree about which
// records are in scope — only about which cids each contributes.
function _collectCauseCids(record, routines, pick) {
    const cids = [...pick(record)];
    if (record.watch_cid && routines && Array.isArray(record.routine_cids)) {
        const byCid = routines instanceof Map
            ? routines
            : new Map((routines || []).map(r => [r.routine_cid, r]));
        for (const rc of record.routine_cids) {
            const r = byCid.get(rc);
            if (r) cids.push(..._collectCauseCids(r, routines, pick));
        }
    }
    return cids;
}

// Targets that no longer exist. PERMANENT — needs a human edit.
export function danglingCauseCids(record, routines) {
    return [...new Set(_collectCauseCids(record, routines, r => {
        const cids = (r.actions || [])
            .filter(a => a.is_dangling && a.dangling_cid)
            .map(a => a.dangling_cid);
        if (r.is_dangling === 1 && r.dangling_cid) cids.push(r.dangling_cid);
        return cids;
    }))];
}

// Targets that exist but are offline. TRANSIENT — self-heals.
export function unavailableCauseCids(record, routines) {
    return [...new Set(_collectCauseCids(record, routines, r => r.unavailable_cids || []))];
}

// EVERY device this record points at, working or not — a watch's sources, a
// routine's action targets, and the same for any routine it runs.
//
// ★ This, not the broken subset, is what a record's importance is inherited
// from. inheritResponse() has always described the rule correctly — "the
// response a record INHERITS from the things it touches ... a watch that closes
// the water main is as loud as the water main" — but the only caller passed it
// the devices that had BROKEN the record. Two consequences, both of them bugs
// the UI showed for months:
//
//   • a record that does nothing (no routine attached, no actions) has no
//     broken device at all, so it inherited NOTHING and fell to the default. A
//     half-built watch on a critical sensor read the same as one on a lamp —
//     exactly the case where the user most needs telling, because a watch that
//     silently does nothing is invisible otherwise.
//   • the same record could report two different levels depending on which of
//     its devices happened to be offline at the time.
//
// Inherited from what it TOUCHES, once, for every situation. A record with no
// targets at all inherits nothing and falls to the default, which is honest:
// there is nothing for it to be as important as.
export function referencedCids(record, routines) {
    return [...new Set(_collectCauseCids(record, routines, r => [
        ...(r.target_cids || []),
        ...(r.sources || []).map(s => s.target_cid),
        ...(r.actions || []).map(a => a.target_cid),
        // An If READS its targets rather than acting on them, but a routine
        // that checks a Wake-me door before locking up is exactly as important
        // as that door.
        ...(r.actions || []).flatMap(a => (a.conditions || []).map(c => c.target_cid)),
    ].filter(Boolean)))];
}

/**
 * The response a record inherits from every device it touches.
 *
 * The ONE severity operand for a record, resolved once and used by every
 * situation it can be in — which is what stops the same record reading at two
 * levels on two screens.
 */
function _inheritedResponse(record, devices, routines) {
    const byNode = devices instanceof Map
        ? devices
        : new Map((devices || []).filter(d => !d.is_group && !d.is_kit).map(d => [d.node_cid, d]));

    const importances = [];
    for (const cid of referencedCids(record, routines)) {
        const d = byNode.get(nodeCidOf(cid));
        if (d) importances.push(d.importance);
    }
    return inheritResponse(importances);
}

// Which SITUATIONS a broken routine/watch is in.
//
// The RESPONSE is not decided here — see _inheritedResponse, which reads every
// device the record touches rather than only the ones that broke it. This
// function answers "what is wrong", and nothing else.
//
// `dangling` and `unavailable` ride back OUT separately so the reason line can
// both NAME what broke the record and say WHICH of the two things happened to it.
//
// @returns {{situations: string[], dangling: string[], unavailable: string[]}}
export function brokenSituations(record, devices, routines) {
    const dangling    = danglingCauseCids(record, routines);
    const unavailable = unavailableCauseCids(record, routines);

    const situations = new Set();

    // Each cause is decided by WHICH LIST the cid came from, not by probing the
    // device it resolves to. That probe was the old conflation surfacing in the
    // UI: one column meant both things, so the client had to guess which by
    // re-deriving it, and a deleted target that still had a device row read as
    // the wrong one.
    if (dangling.length    > 0) situations.add(SITUATIONS.RECORD_DANGLING);
    if (unavailable.length > 0) situations.add(SITUATIONS.TARGET_UNAVAILABLE);

    return { situations: [...situations], dangling, unavailable };
}

// True when `list` has items and EVERY one is individually disabled — the
// record is switched on, but nothing inside it can run. An empty or absent list
// is false: "nothing there at all" is the structural case, not this one, and an
// absent array must never be read as "all disabled".
function _allDisabled(list) {
    return Array.isArray(list) && list.length > 0 && list.every(x => !isEnabled(x.enabled));
}

// Whether every routine a watch runs is disabled, across both payload
// shapes: the list projection (WATCH_GET_ALL) carries the counts, the detail
// projection (WATCH_GET) carries the arrays. Per-source runs are folded into
// the counts server-side, so the list shape covers Do schedules too.
function _watchRunsAllDisabled(record) {
    if (typeof record.enabled_routine_count === 'number')
        return (record.routine_count ?? 0) > 0 && record.enabled_routine_count === 0;
    return _allDisabled(record.routines || []);
}

// Whether every source of a watch is individually disabled, across both payload
// shapes — the counts mirror `sources[]` the same way the run counts mirror the
// routine list. Without the counts branch a watch read from the LIST projection
// could never be found inert, which is exactly the projection the inventory
// uses.
function _watchSourcesAllDisabled(record) {
    if (typeof record.enabled_source_count === 'number')
        return (record.source_count ?? 0) > 0 && record.enabled_source_count === 0;
    return _allDisabled(record.sources);
}

// Same question for a routine's own action list.
function _routineActionsAllDisabled(record) {
    if (typeof record.enabled_action_count === 'number')
        return (record.action_count ?? 0) > 0 && record.enabled_action_count === 0;
    return _allDisabled(record.actions);
}

// Which SITUATIONS a WATCH or ROUTINE is currently in, plus the importance it
// inherits and the plain-language reason to show.
//
// This is DETECTION only — it says what is true, never how bad it is. The level
// comes from the severity resolver (useSeverity), which is what makes "does
// nothing" tunable from one place instead of hardcoded at this call site.
//
// Structural and inert share ONE situation key because they are the same fact —
// live, no effect — and the matrix priced them identically at every importance
// (see the note on SITUATIONS.RECORD_NOT_CONFIGURED). What they do not share is
// the reason line, which stays specific: "add a condition" and "every condition
// is disabled" are different repairs.
//
// Precedence for the REASON LINE is structural → broken → inert ("add content"
// and "a device vanished" are both wrong in a way inert isn't, so they claim the
// explanation). Precedence for the LEVEL is none — every detected situation goes
// to the resolver and the worst one wins, which is order-independent.
//
// `causeCids` names the targets behind a BROKEN reason line (empty for every
// other situation, which references nothing that can be listed). Resolving those
// cids to labels is the caller's job — see SeverityContext.forRecord().
//
// `reasonParts` is set only when targets are GONE: one clause per way they went
// ("A kit this routine uses was deleted", "a device it uses is missing"), each
// with the noun for what its cids are and the cids themselves, deleted first.
// `howOf` (cid → 'deleted' | 'missing' | null) is the removed-records ledger; a
// caller without one gets every gone target as missing. causeCids is in the
// same order, so the names listed under the sentence follow its clauses.
//
// @returns {{situations: string[], response: object, reasonKey: string|null, causeCids: string[], reasonParts: ?object[]}}
export function recordSituations(record, devices, routines, howOf = null) {
    // ★ ONE response for the record, resolved before any branch below, from
    // every device it touches. Each branch used to answer this for itself —
    // _doesNothing() with a hardcoded default, brokenSituations() from the
    // offending devices only — so the SAME record reported different levels
    // depending on which way it happened to be wrong. It is one property of the
    // record, so it is computed once.
    const response = _inheritedResponse(record, devices, routines);

    if (record.watch_cid) {
        const sourceCount = record.source_count ?? (record.sources || []).length;
        if (sourceCount === 0) return _doesNothing('watch.broken_no_source', response);
        const actionCount = record.routine_count ?? (record.routines || []).length;
        if (actionCount === 0) return _doesNothing('watch.broken_no_routine', response);

        // A schedule that fires on sunrise or sunset cannot resolve a time until
        // the home location is set, so it never fires at all. The server decides
        // this — see Inventory/Watch — because it is a fact about one global
        // setting, not about the record, and a per-record copy of "are we
        // configured" is a copy that goes stale.
        //
        // ★ It sits ABOVE dangling/unavailable deliberately: those mean the
        // record RUNS and one step of it is dead, while this means it does not
        // run at all. The more total failure claims the reason line.
        if (record.needs_home_location === 1 || record.needs_home_location === true)
            return _doesNothing('broken.no_home_location', response);

        // A band When that names no band the Ranges hold: none chosen yet (a
        // hold or a numeric comparison converted by migration 3046), its Range
        // deleted, or its band taken out of the Range. It can never fire, and
        // the fix is in the watch — choose a band. Server-decided, like the
        // location above: it is a fact about the Ranges, not the record.
        if (record.needs_band === 1 || record.needs_band === true)
            return _doesNothing('watch.broken_needs_band', response);
    } else if (record.routine_cid) {
        const actionCount = record.action_count ?? (record.actions || []).length;
        if (actionCount === 0) return _doesNothing('cardroutine.broken_no_action', response);

        // An If with no End, an Else outside any If, an If with nothing to
        // test, or a Repeat with nothing inside it. The engine refuses to run such a list at all — guessing where a
        // block ends is guessing which steps a security routine skips — so it
        // does nothing, and says why. Same rule the save refuses with.
        if (record.actions) {
            const { problem } = blockStructure(record.actions);
            if (problem === 'empty_if') return _doesNothing('cardroutine.broken_empty_if', response);
            if (problem === 'empty_repeat') return _doesNothing('cardroutine.broken_empty_repeat', response);
            if (problem) return _doesNothing('cardroutine.broken_blocks', response);
        }

        // A routine gated on an Allow schedule anchored to sunrise or sunset
        // cannot resolve that time either, and the Allow is a REQUIREMENT — so
        // failing to place it closes the gate rather than opening it and the
        // routine never runs on its own. Same reason line, same server-decides
        // rule, as the watch branch above.
        if (record.needs_home_location === 1 || record.needs_home_location === true)
            return _doesNothing('broken.no_home_location', response);

        // A Tell Someone step every one of whose channels needs something this
        // server has not got — no speaker, no speech service, no SMTP. The
        // routine runs, the step is skipped, and NOBODY hears it.
        //
        // ★★ THE TEST IS "REACHES NOBODY", NOT "A CHANNEL IS MISSING", and the
        // difference is the whole reason this is safe to report. Every system
        // routine the product ships also carries app_notification, so a fresh
        // install with no speaker, no Piper and no SMTP reports ZERO of them —
        // the sentence still lands on every screen in the house, which is what
        // the user needed. Flagging those would re-create the exact fault
        // `2f1d586` was written to remove: "not set up" read as BROKEN.
        //
        // ★ The server decides it, like needs_home_location above and for the
        // same reason: it is a fact about the SERVER's settings, not about the
        // record, and a per-record copy of "are we configured" goes stale. See
        // notifyGap for which card the token names.
        //
        // ★ BELOW the home location, by this file's own precedence rule: the
        // more TOTAL failure claims the reason line. An unplaceable Allow means
        // the routine never runs at all; this means it runs and one step of it
        // says nothing.
        if (record.notify_gap) return _doesNothing(`broken.no_${record.notify_gap}`, response);

        // A Repeat set higher than the server's limit, lowered since it was
        // saved. It still runs — capped — so it sits below every reason the
        // routine does not run at all. Server-decided, like notify_gap: the
        // limit is a server setting, not a fact about the record.
        if (record.repeat_over_limit === 1 || record.repeat_over_limit === true)
            return _doesNothing('cardroutine.repeat_over_limit', response);

        // A step plays a sound whose file is gone from the disk. It still runs
        // — the default sound plays instead — so it sits beside the Repeat
        // above. Server-decided (Sound.routinesWithMissingSound): the files are
        // the server's to see.
        if (record.sound_missing === 1 || record.sound_missing === true)
            return _doesNothing('cardroutine.sound_missing', response);
    } else if (record.curve_cid) {
        // A curve is neither a watch nor a routine: it has no sources, nothing
        // to run, and no targets of its own — it is a shape that something else
        // follows. So the only two things that can be wrong with one are that it
        // is empty, or that a point in it cannot be placed on the clock.
        const rowCount = record.row_count ?? (record.rows || []).length;
        if (rowCount === 0) return _doesNothing('cardcurve.broken_no_rows', response);
        if (record.needs_home_location === 1 || record.needs_home_location === true)
            return _doesNothing('broken.no_home_location', response);
    } else if (record.calc_cid) {
        // A calculated reading whose input SERVICE was deleted. It is kept
        // (CidReferences: calc_input.source_cid is `keep`) and reads as no
        // reading, the same as while an input is offline — but offline heals
        // and this does not, so only this one is reported. The server supplies
        // `lost_input_cids`: existence is the device_service table's question.
        const lost = record.lost_input_cids || [];
        if (lost.length > 0) {
            return {
                situations: [SITUATIONS.RECORD_DANGLING],
                response,
                reasonKey:  'calc.broken_orphaned',
                causeCids:  lost,
            };
        }
        return { situations: [], response, reasonKey: null, causeCids: [] };
    }

    const { situations, dangling, unavailable } = brokenSituations(record, devices, routines);
    if (situations.length) {
        // MISSING and OFFLINE are different sentences, and the cids named must be
        // the ones the sentence is about — listing an offline device under "is
        // missing" tells the user to go re-add a device that is sitting right
        // there. Dangling claims the line when a record has both: it is the
        // permanent one, and the only one that needs a human edit.
        const prefix = record.watch_cid ? 'watch' : 'cardroutine';
        if (dangling.length > 0) {
            const reasonParts = _goneParts(dangling, prefix, howOf);
            return {
                situations,
                response,
                reasonKey:  reasonParts[0].reasonKey,
                causeCids:  reasonParts.flatMap(Part_ => Part_.cids),
                reasonParts,
            };
        }
        return {
            situations,
            response,
            reasonKey: `${prefix}.broken_offline`,
            causeCids: unavailable,
        };
    }

    // A record disabled as a WHOLE is excluded from the inert check: that is
    // deliberate, and already shown as a disable rather than a fault.
    if (isEnabled(record.enabled)) {
        if (record.watch_cid) {
            if (_watchSourcesAllDisabled(record)) return _doesNothing('watch.inert_sources', response);
            if (_watchRunsAllDisabled(record))    return _doesNothing('watch.inert_routines', response);
        } else if (record.routine_cid && _routineActionsAllDisabled(record)) {
            return _doesNothing('cardroutine.inert_actions', response);
        }
    }

    return { situations: [], response, reasonKey: null, causeCids: [] };
}

// The gone targets of a record as one clause per way they went — deleted by a
// person first, then missing — each naming what its cids ARE, so a deleted kit
// is not called "a device". Mixed kinds in one clause fall to the general noun.
function _goneParts(cids, prefix, howOf) {
    const byHow = { deleted: [], missing: [] };
    for (const cid of cids) byHow[howOf?.(cid) === 'deleted' ? 'deleted' : 'missing'].push(cid);
    return Object.entries(byHow).filter(([, list]) => list.length > 0).map(([how, list]) => {
        const kinds = new Set(list.map(_goneKind));
        return {
            reasonKey: `${prefix}.broken_${how}`,
            thingKey:  `broken.thing_${kinds.size === 1 ? [...kinds][0] : 'thing'}`,
            cids:      list,
        };
    });
}

// The noun for what a target cid is. A protocol cid and a Device cid are both
// what the user calls a device; anything unlisted is the general "thing".
const _GONE_KINDS = {
    [ENTITY.DEVICE]:         'device',
    [ENTITY.KIT]:            'kit',
    [ENTITY.GROUP]:          'group',
    [ENTITY.MODE]:           'mode',
    [ENTITY.ROUTINE]:        'routine',
    [ENTITY.SPECIAL_DATE]:   'date',
    [ENTITY.SCHEDULE_ALLOW]: 'schedule',
    [ENTITY.RANGE]:          'range',
    [ENTITY.CALC]:           'attribute',
    [ENTITY.CURVE]:          'curve',
    [ENTITY.USER]:           'person',
};
function _goneKind(cid) {
    const key = baseCid(cid);
    if (isProtocolCid(key)) return 'device';
    return _GONE_KINDS[parseId(key).type_id] ?? 'thing';
}

// A record that does nothing is as loud as the devices it was BUILT to act on —
// that is the whole point of reporting it. A watch wired to a critical sensor
// but with no routine attached is silently doing nothing, which is precisely the
// failure a user cannot notice on their own; one on a lamp can wait.
//
// `response` is the record's own inherited response, passed in rather than
// re-derived. A record that truly references nothing (a watch with no sources)
// inherits nothing and arrives here at the default — honest, because there is
// nothing for it to be as important as.
function _doesNothing(reasonKey, response = DEFAULT_RESPONSE) {
    return { situations: [SITUATIONS.RECORD_NOT_CONFIGURED], response, reasonKey, causeCids: [] };
}
