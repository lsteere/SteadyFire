// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// behavior.js
// ============================================================================
// What a watch or a routine ACTS ON, and what runs it — the relationship lenses
// shared by the device page's Behaviors card and the behaviors page, so the two
// can never disagree about which things touch a service. Pure matchers over
// already-loaded watches / routines / groups.
//
// ★ "Runs" is TRANSITIVE. A routine can run another routine, so what a watch or
// a mode reaches is not what it links to — see expandRuns, which every
// reachability question here goes through.
// ============================================================================

import { baseCid, splitAttrSuffix, parseId, ENTITY, TARGET } from '../../../shared/cid.js';
import { BLOCK, STEP } from '../../../shared/RoutineBlocks.js';
import { isEnabled } from '../../../shared/Utils.js';
import { watchKindOf, WATCH_KIND, SCHEDULE_FIRE_MODE } from '../../../shared/WatchKind.js';
import { PARAM_MARK, runKey } from '../../../shared/RoutineParam.js';
import { formatPascalCase } from '../../../shared/Shared.js';

// The watch's overall "type" derived from its sources' per-source fire_mode.
// (The server dissolved the watch-level watch_type into per-source fire_mode;
// this is the client's single point of truth for the legacy single-type view —
// 'schedule_do' if all sources are clock-driven, else 'change'.)
//
// The Watch-vs-Schedule half is DELEGATED to shared/WatchKind.js rather than
// restated here. It used to be spelled out inline, and a second copy in the
// server's SQL, which is how a third consumer came to file every schedule under
// "Watch" — see that file's header. Deciding what the user is looking at now
// has exactly one implementation on either side of the wire.
export function watchFireMode(watch) {
    const sources = watch?.sources || [];
    if (watchKindOf(sources) === WATCH_KIND.SCHEDULE) return SCHEDULE_FIRE_MODE;
    return 'change';
}

// ── What KIND of record a row is, in the word the user reads ────────────────
// For any list where several kinds of record share one column: a watch, a Do
// schedule, a mode and a routine all "run" things, and a name alone cannot say
// which one a row is — the same word can name two of them, and a record that
// never chose an icon draws no glyph to tell them apart either. So the row says
// it.
//
// ★ A WATCH WHOSE SOURCES ARE ALL CLOCK EDGES IS A *SCHEDULE* — calling it a
// watch names something that appears nowhere in the UI. That split is made here
// (watchKindLabelKey), once, rather than by each list that renders one.
export const KIND_LABEL_KEY = {
    watch:       'common.kind_watch',
    schedule_do: 'common.kind_schedule',
    mode:        'common.kind_mode',
    routine:     'common.kind_routine',
};

// The label key for an actual watch record — the one kind that is derived from
// the record rather than declared by whoever built the row.
export function watchKindLabelKey(watch) {
    return KIND_LABEL_KEY[watchFireMode(watch) === SCHEDULE_FIRE_MODE ? 'schedule_do' : 'watch'];
}

// ── Device-page behavior lenses (SLICE 2C) ──────────────────────────────────
// The two directions of a behavior-edge for a given service (its endpoint):
//   • "When this changes" — the service is a SOURCE  (outbound edge)
//   • "Control this"      — the service is a TARGET  (inbound edge)
// Both are pure matchers over already-loaded watches/routines/groups so the
// device page and the manager page share one definition of each relationship.

// True if `watch` has a device source reading any of `epCids`. Do sources have
// no device target, so they never match here. This is the "When this changes"
// lens.
//
// ★ EVERY device source kind counts: an attribute condition (target_type
// 'cluster'), a cluster EVENT ('event') and a BAND of a reading's Range
// ('band'). Testing for 'cluster' alone made a lock watched on its Lock
// Operation event invisible on the lock's own Behaviors page — and an event is
// the only way to watch some things at all, so the lens was blind exactly where
// it was the only answer. Group sources are the other lens (watchWatchesGroup)
// and the clock is 'moment'.
export function watchWatchesEndpoint(watch, epCids) {
    return (watch.sources || []).some(s => sourceWatchesEndpoint(s, epCids));
}
function sourceWatchesEndpoint(s, epCids) {
    const target = s.target_cid || '';
    return (s.fire_mode ?? 'change') !== 'schedule_do'
        && ['cluster', 'event', 'band'].includes(s.target_type ?? 'cluster')
        // A calculated attribute is its own cid, not one below the service's.
        && epCids.some(ep => target === ep || target.startsWith(ep + '.'));
}

/**
 * The cids a service's watches can read — what its Behaviors lenses are
 * asked about: the service itself and its calculated attributes; for a KIT,
 * the kit itself (its Open / Close steps aim at it), each member and the
 * kit's calculated attributes (a kit is a service everywhere a service is,
 * design/Ranges_Design.md §5.5).
 *
 * @param {object}   svc     - service POJO
 * @param {object[]} devices - device list, to find a kit's members
 * @returns {string[]}
 */
export function serviceReadCids(svc, devices) {
    if (!svc?.endpoint_cid) return [];
    const kit = (devices || []).find(d => d.is_kit && d.device_cid === svc.endpoint_cid);
    return [
        svc.endpoint_cid,
        ...(kit ? (kit.members || []).map(m => m.endpoint_cid) : []),
        ...(svc.calc_readings || []).map(c => c.calc_cid),
    ];
}

// True if `watch` has a source on a group covering `cluster_group_cid`.
export function watchWatchesGroup(watch, cluster_group_cid) {
    return (watch.sources || []).some(s => sourceGroupCid(s) === cluster_group_cid);
}

// The group a watch source watches — a group source, or a band source on a
// group's reading — or null. Both target "<cluster_group_cid>:<attribute_id>";
// a group source may also be stored bare (baseCid takes either), a band
// source never is.
export function sourceGroupCid(s) {
    if (s?.target_type === 'group') return baseCid(s.target_cid ?? '') || null;
    if (s?.target_type !== 'band') return null;
    const { cid, attribute_id } = splitAttrSuffix(s.target_cid ?? '');
    return attribute_id != null && parseId(cid).type_id === ENTITY.GROUP ? cid : null;
}

// ── What an owner RUNS ───────────────────────────────────────────────────────
// One link as the behavior it is: the routine plus the value this link supplies
// to its "?" — keyed so that the same routine at two values stays two things.
// A routine's value belongs to the LINK, so "run this routine" is not a
// complete answer to what an owner does; this is.
function routineRun(routine_cid, value) {
    return { key: runKey(routine_cid, value), routine_cid, value };
}

// The routine links an owner holds directly. A payload carries either the links
// (routine_runs) or the identity list alone (routine_cids, which the inventory
// and older callers build) — with only cids nothing is answered, which is what
// an unparameterized link supplies anyway. Watches and modes carry the same
// pair of fields, so they are read the same way.
export function linkedRoutineRuns(owner) {
    const links = owner?.routine_runs
        ?? (owner?.routine_cids || []).map(routine_cid => ({ routine_cid }));
    return links.filter(l => l.routine_cid).map(l => routineRun(l.routine_cid, l.answer));
}

// Everything a watch runs: every When's own Run (a source is the only owner of
// a Run — migration 3009), read from the sources when the payload carries them
// and from the server's de-duplicated routine_runs when it does not (the
// inventory's list). De-duped by routine AND value — one Do
// schedule running "Cool To" at 67 in the morning and at 72 at noon runs it
// twice, and collapsing those to one would name a value half the schedule does
// not use.
export function watchRoutineRuns(watch) {
    const runs = new Map();   // runKey → run
    const add  = (run) => { if (!runs.has(run.key)) runs.set(run.key, run); };
    for (const r of linkedRoutineRuns(watch)) add(r);
    for (const s of (watch.sources || [])) {
        for (const r of (s.run || [])) {
            if (r.kind === 'routine' && r.action_cid) add(routineRun(r.action_cid, r.answer));
        }
    }
    return [...runs.values()];
}

// The Runs a watch starts when THIS service fires it — read from the sources on
// the service itself or on a group it is in (memberGroupCids), each source's own
// Run (an Each watch's other Whens run other things). Under one of these, an
// action on '@watch' acts on this service: see routineActsOnFirer.
export function watchRunsFiredBy(watch, epCids, memberGroupCids) {
    const runs = new Map();
    for (const s of (watch.sources || [])) {
        if (!sourceWatchesEndpoint(s, epCids)
            && !(memberGroupCids || []).includes(sourceGroupCid(s))) continue;
        for (const r of (s.run || [])) {
            if (r.kind !== 'routine' || !r.action_cid) continue;
            const run = routineRun(r.action_cid, r.answer);
            if (!runs.has(run.key)) runs.set(run.key, run);
        }
    }
    return [...runs.values()];
}

// True if ONE routine acts on whatever fired it ('@watch'). Run by a watch this
// service fired — directly or down a Run Routine chain, which inherits the
// firing source — that is an action on this service: "if it's left on, turn IT
// off". The server's override arming gate (DeviceService._serviceHasRoutineTarget)
// asks the same question; change both.
export function routineActsOnFirer(routine) {
    return (routine?.actions || []).some(a => a.target_cid === TARGET.WATCH);
}

// THE rule for "does this run act on the subject": it touches the subject
// itself, or it sits under a Run the subject's own source starts (`fired`) and
// acts on '@watch'. The Controls lens and the device-page count both ask it.
export function runActsOnSubject(routine, hitsSubject, fired) {
    return !!routine && (hitsSubject(routine) || (!!fired && routineActsOnFirer(routine)));
}

// The routine_cids a watch runs — the identity view of watchRoutineRuns, for the
// reachability questions ("does this watch touch that service?") where the value
// is beside the point. Derived rather than walked a second time: two traversals
// of the same wiring are two chances to disagree about what a watch runs.
export function watchRoutineCids(watch) {
    return [...new Set(watchRoutineRuns(watch).map(r => r.routine_cid))];
}

// ── Following the chain: a routine is an INVOKER too ─────────────────────────
// A watch or a mode names the first routine only. That routine may run another
// through a `run_routine` action, and that one another — which is how a door
// sensor ends up blinking a light three hops away. Walking only the direct
// links answered "what runs this?" with "nothing", and the lenses then filed
// every routine down the chain under "Manual only": run-by-a-routine is not
// run-by-hand, and reachable is not the same as directly linked. Every
// reachability question below goes through this walk so there is one answer to
// "what does this owner reach".

// The routines ONE routine runs itself, in execution order. A run_routine step
// carries an `answer` like any link, so a nested routine's "?" is answered
// here exactly the way a watch answers one.
export function nestedRoutineRuns(routine) {
    return (routine?.actions || [])
        .filter(a => a.action_type === STEP.RUN_ROUTINE && a.target_routine_cid)
        .map(a => routineRun(a.target_routine_cid, a.answer));
}

// Everything a set of links REACHES, each run tagged with its `depth` — 0 for
// the ones the owner names, +1 for each run_routine hop. Depth-first, so the
// list reads as the tree it is: a run is immediately followed by what it runs.
// Cycle-safe by construction — a run key is expanded at most once, which also
// keeps a routine reached by two paths to a single row at its first depth.
//   routineMap — Map(routine_cid → routine{actions})
export function expandRuns(runs, routineMap) {
    const out  = [];
    const seen = new Set();
    const walk = (list, depth) => {
        for (const run of (list || [])) {
            if (seen.has(run.key)) continue;
            seen.add(run.key);
            out.push({ ...run, depth });
            walk(nestedRoutineRuns(routineMap?.get?.(run.routine_cid)), depth + 1);
        }
    };
    walk(runs, 0);
    return out;
}

// The identity view of the walk: every routine_cid these cids reach, themselves
// included. This is what the "does X touch that service?" questions ask, where
// the value a link supplies is beside the point.
export function reachableRoutineCids(routineCids, routineMap) {
    return [...new Set(expandRuns((routineCids || []).map(cid => routineRun(cid, null)), routineMap)
        .map(r => r.routine_cid))];
}

// Trim an expanded list to the branches that END somewhere interesting: a run is
// kept when `acts(run)` is true, or when one of its descendants is. The rows
// kept for a descendant's sake are the PATH — they explain how the owner reaches
// the thing that acts, and callers show them muted.
//
// In a depth-first list a run's descendants are exactly the rows that follow it
// while the depth stays greater, so ancestry needs no tree: walking from the
// deepest row upward, a row is an ancestor of something already kept when its
// depth is less than the shallowest depth still looking for one.
export function pruneRunsToActing(runs, acts) {
    const list = runs || [];
    const keep = new Array(list.length).fill(false);
    let need = -1;                       // shallowest kept depth still wanting a parent
    for (let i = list.length - 1; i >= 0; i--) {
        if (!acts(list[i]) && !(need >= 0 && list[i].depth < need)) continue;
        keep[i] = true;
        need = list[i].depth;
    }
    return list.filter((_, i) => keep[i]);
}

// True if ONE routine has an action that acts on a cluster of `epCids` —
// directly, or via a group whose members include such a cluster — or on one
// of `epCids` itself (a kit's Open / Close is aimed at the kit), the same
// rule sourceWatchesEndpoint keeps. The '@watch'
// sentinel resolves to whatever fired (the source), not a fixed service, so it
// is skipped here — it controls this service only under a watch this service
// fires, which watchRunsFiredBy + routineActsOnFirer answer.
//   groups — group list ({cluster_group_cid, members:[cluster_cid]})
export function routineControlsEndpoint(routine, epCids, groups) {
    const onEp = (cid) => !!cid && cid !== '@watch' && epCids.some(ep => cid === ep || cid.startsWith(ep + '.'));
    const groupHitsEp = (cid) => {
        const g = (groups || []).find(g => g.cluster_group_cid === cid);
        return !!g && (g.members || []).some(m => epCids.some(ep => m.startsWith(ep + '.')));
    };
    return (routine?.actions || []).some(a => onEp(a.target_cid) || groupHitsEp(a.target_cid));
}

// True if ONE routine has an action that targets the GROUP directly
// (action target_cid === group_cid).
export function routineControlsGroup(routine, cluster_group_cid) {
    if (!cluster_group_cid) return false;
    return (routine?.actions || []).some(a => a.target_cid === cluster_group_cid);
}

// True if ONE routine's If steps would actually READ `subject_cid` (an endpoint
// or group cid, as a used-by row names it) — the routine is on and at least
// one If testing the subject is not held. A held If skips its whole block
// unread (Routine.executeRoutine), so it is a parked check, drawn dimmed like
// a disabled watch.
export function routineChecksSubject(routine, subject_cid) {
    if (!routine || !isEnabled(routine.enabled) || !subject_cid) return false;
    const hits = (cid) => {
        const base = baseCid(cid || '');
        return base === subject_cid || base.startsWith(subject_cid + '.');
    };
    return (routine.actions || []).some(a => a.action_type === BLOCK.IF && isEnabled(a.enabled)
        && (a.conditions || []).some(c => hits(c.target_cid)));
}

// An "atomic command" routine does exactly ONE thing: fire `command` on
// `cluster_cid` with no arguments — the shape the run-picker's quick actions
// create and then REUSE, so a service's commands live in one routine instead of
// a fresh duplicate each time. `command` may be the MARK, which is how a
// service's whole askable set comes to be one parameterized routine.
// Returns the matching routine (with its .actions) or null.
//   routines — the full routine list, each carrying its .actions
export function findAtomicCommandRoutine(routines, cluster_cid, command) {
    const noArgs = (args) => !args || Object.keys(args).length === 0;
    return (routines || []).find(r => {
        const acts = r.actions || [];
        if (acts.length !== 1) return false;
        const a = acts[0];
        return a.action_type === STEP.COMMAND
            && a.target_cid === cluster_cid
            && a.command === command
            && noArgs(a.args);
    }) ?? null;
}

// ── Which commands a CALLER may be asked to name ─────────────────────────────
// `is_askable` is the server's answer (ROUTINE_GET_ENDPOINT_ACTIONS) and is
// exactly the option list a "?" will offer, so these two lenses are the client
// side of one rule and live together. Both the routine editor's mark and the
// run picker's "?" quick action read them; a second copy of the predicate is
// how the two surfaces come to offer marks over different command sets.
//
// ⚠ NOT "REACHES A STATE", which this tested before by asking `state_value !=
// null`. Toggle reaches no fixed state and is still a perfectly good answer.
const isAskableCommand = (a) => a?.kind === 'command' && !!a.is_askable;

// The askable commands on ONE cluster. The first stands in for the row while
// the choice is open.
export function askableCommandsOn(actions, cluster_cid) {
    return (actions || []).filter(a => isAskableCommand(a) && a.cluster_cid === cluster_cid);
}

/**
 * Which of a target's clusters can be asked about at all.
 *
 * ⚠ ANSWERED FROM THE LIST, NOT FROM THE PICKED COMMAND. The mark MEANS "no one
 * command is chosen here", so gating it on having picked one made the user
 * choose the very thing the mark exists to leave open — and then threw that
 * choice away the moment the mark went on. The cluster still has to be known,
 * because the row is stored as target_cid + "?" and the server describes the
 * option list from that cluster: a mark with no cluster is a step with nothing
 * to send. So one qualifying cluster is offered before any pick, and the rare
 * target with two falls back to picking a command first — a second askable
 * cluster on one endpoint is a genuinely ambiguous question, not a missing
 * shortcut.
 *
 * Two or more is what makes "let the caller choose" a real question: one
 * askable command is a picklist with a single row.
 */
export function askableClusters(actions) {
    const Counts_ = new Map();
    for (const a of actions || []) {
        if (!isAskableCommand(a)) continue;
        Counts_.set(a.cluster_cid, (Counts_.get(a.cluster_cid) ?? 0) + 1);
    }
    return [...Counts_].filter(([, n]) => n > 1).map(([cid]) => cid);
}

/**
 * The run picker's one-tap rows for a targeted service — what it can be told to
 * do, before any routine exists to do it.
 *
 * ★★ ONE "?" ROW STANDS IN FOR THE COMMANDS IT CAN BE ANSWERED WITH. An askable
 * cluster used to contribute a row per command — "Lamp — On", "— Off",
 * "— Toggle" — and picking each one minted its own routine, so a house that
 * answers these at the link ended up with three routines where one
 * parameterized routine does the job. The askable set IS the "?"'s option list
 * (same `is_askable`, same >=2 rule askableClusters states), so the mark row
 * covers exactly what it removes and nothing else.
 *
 * ⚠ A command that is NOT askable keeps its own row. UnboltDoor on a lock names
 * no state and can never be an answer, so folding it in would offer a question
 * its own picklist could not answer.
 *
 * ⚠ THE REUSE FILTER ASKS ABOUT THE ROW'S COMMAND, NOT THE CATALOG'S. It
 * matched command names only, so a service that already had its "?" routine was
 * still offered On/Off/Toggle — no name matches '?' — and every pick minted
 * another redundant routine. Same question, right subject.
 *
 *   actions   — ROUTINE_GET_ENDPOINT_ACTIONS rows for ONE endpoint
 *   routines  — the full routine list, each carrying its .actions
 *   qualified — the service's display name; name and label share one string so
 *               what you pick is what it ends up called (AutoName derives the
 *               same "Device — Command" form, and the same "— ?" for a mark)
 *   offerMark — the Routine Parameters switch. Off, no "?" row is built and
 *               nothing is folded: each askable command keeps its own row, as
 *               every other "?" in the app is withheld (AskMark). A "?"
 *               routine that already exists still shows as a routine row.
 */
export function quickCommandRows(actions, routines, qualified, offerMark) {
    const row = (cluster_cid, command) => {
        const text = `${qualified} — ${command === PARAM_MARK ? PARAM_MARK : formatPascalCase(command)}`;
        return { cluster_cid, command, name: text, label: text };
    };
    const Asked_ = new Set(offerMark ? askableClusters(actions) : []);
    return [
        // Hoisted: the question comes before whatever fixed answers are left.
        ...[...Asked_].map(cid => row(cid, PARAM_MARK)),
        ...(actions || [])
            .filter(a => a.kind === 'command' && !a.has_args)
            .filter(a => !(a.is_askable && Asked_.has(a.cluster_cid)))
            .map(a => row(a.cluster_cid, a.action_name)),
    ]
        // Once materialized, a routine shows as a normal routine row instead —
        // never both.
        .filter(qa => !findAtomicCommandRoutine(routines, qa.cluster_cid, qa.command));
}

// True if any routine `routineCids` REACHES acts on `epCids` (see
// routineControlsEndpoint). Reaches, not holds: a routine that only runs another
// routine still controls whatever that one touches.
//   routineMap — Map(routine_cid → routine{actions})
export function routinesControlEndpoint(routineCids, epCids, routineMap, groups) {
    return reachableRoutineCids(routineCids, routineMap)
        .some(rcid => routineControlsEndpoint(routineMap?.get?.(rcid), epCids, groups));
}

// "Control this" reverse lens for a WATCH: does any routine it runs act on the
// service? (watch-default run + per-source Do runs.)
export function watchControlsEndpoint(watch, epCids, routineMap, groups) {
    return routinesControlEndpoint(watchRoutineCids(watch), epCids, routineMap, groups);
}

// ── groupBySharedParents ─────────────────────────────────────────────────────
// Collapses a two-level "parent → the things it runs" listing so that NEITHER
// side repeats. The relation is many-to-many — three modes can run one routine,
// one schedule can run three — so rooting the tree on either side alone
// re-lists the other: root on the child and the schedule names itself once per
// routine, root on the parent and the routine is listed under each of the three
// modes. Instead every child is tagged with the parents that reach it, and the
// children reached by the SAME SET of parents form one block. Inside a block
// every parent reaches every child, so both sides are named exactly once and
// both shapes collapse to the one they should: three modes stack over their one
// routine, and one schedule heads its three.
//
// This is the single rule for every parent → child behavior listing (the
// Behaviors lenses, the Home issue list); each caller decides only what a
// parent and a child ARE, and how the result is ordered.
//
//   entries — [[parent_key, [child_key, ...]], ...]
//   returns — [{ key, parents: [parent_key], children: [child_key] }], parents
//             in the order the entries were passed and children in the order
//             first seen. SORTING is the caller's — only grouping is decided
//             here.
export function groupBySharedParents(entries) {
    const parentsOf = new Map();          // child_key → [parent_key]
    for (const [parent_key, child_keys] of entries) {
        for (const child_key of (child_keys || [])) {
            if (!parentsOf.has(child_key)) parentsOf.set(child_key, []);
            const ps = parentsOf.get(child_key);
            if (!ps.includes(parent_key)) ps.push(parent_key);
        }
    }
    const blocks = new Map();             // signature → block
    // A parent that runs nothing has no one to stand with, so it is its own
    // block. Seeded first so it keeps its place among the blocks that do have
    // children; its key can't collide with a set-signature below, since a parent
    // reached by that signature would have had a child to begin with.
    for (const [parent_key, child_keys] of entries)
        if ((child_keys || []).length === 0)
            blocks.set(parent_key, { key: parent_key, parents: [parent_key], children: [] });
    for (const [child_key, parents] of parentsOf) {
        // Signed over SORTED keys, so the same set groups no matter which order
        // a child happened to collect its parents in.
        const key = [...parents].sort().join('|');
        if (!blocks.has(key)) blocks.set(key, { key, parents, children: [] });
        blocks.get(key).children.push(child_key);
    }
    return [...blocks.values()];
}

// "Control this" reverse lens for a WATCH against a GROUP subject: does any
// routine it runs act on the group directly (action target_cid === group_cid)?
export function watchControlsGroup(watch, cluster_group_cid, routineMap) {
    return reachableRoutineCids(watchRoutineCids(watch), routineMap).some(rcid =>
        routineControlsGroup(routineMap?.get?.(rcid), cluster_group_cid));
}

// Behavior counts for a SUBJECT — the SINGLE source of truth shared by the
// device-page Behaviors card and the behaviors page (pageServiceBehaviors), so
// the two can never drift. Returns the lens counts as distinct object kinds:
//   watches   — watches with this subject as a SOURCE (the "When changes" lens);
//               a service also inherits source-watches on groups it belongs to.
//   schedules — of the RUNS that CONTROL this subject, those a schedule watch
//               invokes: what drives the service there is the CLOCK, so it
//               reports as a schedule rather than as a bare routine.
//   routines  — the rest of the controlling runs (mode, device-change watch,
//               manual / run-by-another-routine).
//   curves    — the distinct time-curves the subject follows. A curve drives the
//               service on a clock with no watch and no routine in the loop, so
//               no other count can ever include it; the Controls lens leads with
//               it and the card would otherwise say nothing at all.
//   used_by   — { kind → count } for everything ELSE pointing at the subject:
//               the cid registry read backwards (DEVICE_GET_USED_BY), counted by
//               distinct owner per kind. These are relationships with no object
//               of their own — an override indicator, a safety interlock — and
//               they are exactly the ones the lens draws as bright, counted
//               rows. The lens grew them and this function did not, so a plug
//               switched by an override indicator opened onto a page listing the
//               relationship from a card whose counts said nothing at all: the
//               drift this function exists to prevent, in the one direction it
//               was not yet looking.
// Every controlling run lands in exactly ONE of schedules/routines, so together
// they still total the "Control" lens; and that lens counts the opposite
// direction from `watches`, so nothing is double-counted between them.
//
// ★ RUNS, NOT ROUTINES. The unit is the run key — the routine PLUS the value the
// link supplies to its "?" — exactly as the lenses list, key and group on it.
// One parameterized routine that two watches run at On and at Off is two
// behaviors and shows as two rows; counting the routine record instead made this
// card say 1 over a page listing 2, which is the drift this function exists to
// prevent.
//   subject — { endpoint_cid } | { endpoint_cids:[...] } for a service (set), or
//             { cluster_group_cid } for a group; plus level_curve_cid /
//             level_curve_cids, the curve reference each of those services
//             holds (a group is never dimmable, so it has none).
//   used_by — the whole DEVICE's used-by rows, each naming the service it points
//             at (target_cid); this filters them to the subject, so one fetch
//             serves every service AND the device summary.
export function subjectBehaviorCounts(subject, { watches = [], routines = [], groups = [], modes = [], used_by = [] } = {}) {
    const isGroup  = !!subject?.cluster_group_cid;
    const groupCid = subject?.cluster_group_cid ?? null;
    const epCids   = subject?.endpoint_cids ?? (subject?.endpoint_cid ? [subject.endpoint_cid] : []);

    // A service inherits source-watches on groups whose members live under it.
    const memberGroupCids = isGroup ? [] : (groups || [])
        .filter(g => (g.members || []).some(m => epCids.some(ep => m.startsWith(ep + '.'))))
        .map(g => g.cluster_group_cid);

    const watchCount = (watches || []).filter(tg => isGroup
        ? watchWatchesGroup(tg, groupCid)
        : (watchWatchesEndpoint(tg, epCids) || memberGroupCids.some(gc => watchWatchesGroup(tg, gc)))
    ).length;

    const routineMap  = new Map((routines || []).map(r => [r.routine_cid, r]));
    const hitsSubject = (r) => isGroup
        ? routineControlsGroup(r, groupCid)
        : routineControlsEndpoint(r, epCids, groups);

    // Everything an owner's links REACH that ENDS at this subject. The walk is
    // the lenses' own (chain hops included, cycle-safe); the path rows a lens
    // shows muted are dropped here, because a routine kept only to explain how
    // an invoker gets here does not itself control the service.
    // Walked one root at a time: whether an '@watch' action acts here depends on
    // the Run at the top of its chain being one this subject fires.
    const actingRuns = (runs, firedKeys) => (runs || []).flatMap(root =>
        expandRuns([root], routineMap).filter(r => runActsOnSubject(
            routineMap.get(r.routine_cid), hitsSubject, firedKeys?.has(root.key))));

    // Split the controlling runs by their INVOKER: one run by a Do schedule is
    // the clock driving this service, and the Controls lens already heads it
    // with the schedule, so the card must say schedule too. A run two invokers
    // reach is still ONE behavior, and a schedule among them makes it the
    // clock's — the finer half of the split wins.
    const runs = new Map();          // run key → { routine_cid, scheduled }
    const add  = (run, scheduled) => {
        const seen = runs.get(run.key);
        if (!seen) runs.set(run.key, { routine_cid: run.routine_cid, scheduled });
        else if (scheduled) seen.scheduled = true;
    };
    for (const tg of (watches || [])) {
        const scheduled = watchFireMode(tg) === 'schedule_do';
        const firedKeys = new Set(watchRunsFiredBy(tg, epCids, memberGroupCids).map(r => r.key));
        for (const run of actingRuns(watchRoutineRuns(tg), firedKeys)) add(run, scheduled);
    }
    for (const m of (modes || []))
        for (const run of actingRuns(linkedRoutineRuns(m))) add(run, false);

    // Run by hand: a controlling routine no invoker reaches. Matched on identity,
    // not value — a routine one schedule runs at 67 is not ALSO a by-hand
    // routine. And one that ANOTHER by-hand routine runs is reached by that one,
    // so only the roots seed the walk; the walk supplies the rest.
    const invokedCids = new Set([...runs.values()].map(r => r.routine_cid));
    const byHand      = (routines || [])
        .filter(r => hitsSubject(r) && !invokedCids.has(r.routine_cid));
    const runByHand   = new Set(byHand.flatMap(r =>
        reachableRoutineCids([r.routine_cid], routineMap).filter(c => c !== r.routine_cid)));
    const manualRuns  = linkedRoutineRuns({
        routine_cids: byHand.filter(r => !runByHand.has(r.routine_cid)).map(r => r.routine_cid),
    });
    for (const run of actingRuns(manualRuns)) add(run, false);

    // Curves are counted by DISTINCT cid, the same rule the rest of a
    // multi-service summary follows: one curve two of a device's services follow
    // is one thing driving the device, not two.
    const curveCids = new Set([subject?.level_curve_cid, ...(subject?.level_curve_cids || [])]
        .filter(Boolean));

    // Used-by rows, counted by DISTINCT OWNER per kind — the same rule the
    // curves take: one plug indicating the holds on two of a device's services
    // is one thing using the device, not two. The server has already collapsed
    // each (kind, owner, service), so the set only ever does work in a
    // multi-service summary.
    //
    // ★ A group the subject belongs to is part of it here, as it is for source
    // watches above: a routine whose If tests "all the door locks" checks every
    // lock in it. The caller fetches those rows by passing the group cids too.
    const usedSubject = new Set(isGroup ? [groupCid] : [...epCids, ...memberGroupCids]);
    const usedOwners = new Map();       // kind → Set(owner_cid)
    for (const u of (used_by || [])) {
        if (!usedSubject.has(u?.target_cid)) continue;
        if (!usedOwners.has(u.kind)) usedOwners.set(u.kind, new Set());
        usedOwners.get(u.kind).add(u.owner_cid);
    }

    return {
        watches:   watchCount,
        schedules: [...runs.values()].filter(r =>  r.scheduled).length,
        routines:  [...runs.values()].filter(r => !r.scheduled).length,
        curves:    curveCids.size,
        used_by:   Object.fromEntries([...usedOwners].map(([kind, owners]) => [kind, owners.size])),
    };
}

// "Also affected by" for a MODE: does any routine it runs on select/deselect
// act on the service? (mode.routine_cids comes from MODE_GET_ALL.)
export function modeControlsEndpoint(mode, epCids, routineMap, groups) {
    return routinesControlEndpoint(mode?.routine_cids, epCids, routineMap, groups);
}

/**
 * Is this routine one the SYSTEM reaches by name, rather than one a person
 * wrote? Migration 2036 converted the eighteen alerts, so fourteen of these now
 * sit in the routine list beside hand-authored ones.
 *
 * ★ system_key IS THE WHOLE TEST, and it is the same field the server refuses
 * to delete on: what HealthMonitor, SyncService and the fault handler reach by
 * name is exactly what the user did not create. One rule, both ends.
 *
 * ⚠ `!= null` deliberately, not `!== null` — the column arrives as NULL from
 * the server and as undefined from a POJO that never carried it, and both mean
 * "not a system routine".
 */
export function isSystemRoutine(routine) {
    return routine?.system_key != null;
}

/**
 * The routines a PICKLIST may offer.
 *
 * ★ A SYSTEM ROUTINE IS NOT A CHOICE. The server reaches these by name — a
 * string in HealthMonitor, in SyncService, in the fault handler — and they
 * exist to report on the server, not to be composed into somebody's watch. They
 * cannot be deleted or switched off for the same reason, so offering one in a
 * picker only ever ended in a link the user could not later reason about.
 * Listing them is fine and stays: the Routines page has a tab for exactly that,
 * and the behaviour lenses name them where they act. Choosing them is what
 * stops here.
 *
 * ⚠ ALREADY-CHOSEN ONES ARE KEPT, and this is the whole reason the function
 * takes a second argument. A picker that hides a value the record ALREADY holds
 * does not decline the choice — it silently unmakes it: the trigger renders an
 * empty placeholder over a target_routine_cid that is still stored, and the
 * multi-select sheet drops the row's checkmark so the one control that could
 * remove the link cannot see it. Filter what may be ADDED, never what is set.
 *
 * @param {Array}           routines  full routine list
 * @param {string|string[]} chosen    cid(s) the record already points at
 */
export function pickableRoutines(routines, chosen = []) {
    const keep = new Set([chosen].flat().filter(Boolean));
    return (routines || []).filter(r => !isSystemRoutine(r) || keep.has(r.routine_cid));
}