// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// helpers.js
// ============================================================================
// Non-UI constants and pure utility functions shared across components.

import { formatPascalCase } from '../../../shared/Shared.js';
import { qualifyLabel } from '../../../shared/Utils.js';
import { parseId, nodeCidOf, isAttrSuffixOf } from '../../../shared/cid.js';
import { SITUATIONS, DEFAULT_RESPONSE, inheritResponse } from '../../../shared/Severity.js';
import { watchKindOf, WATCH_KIND, SCHEDULE_FIRE_MODE } from '../../../shared/WatchKind.js';

// i18n key per node status — resolve with t() at the usage site
// (helpers.js stays UI-framework-free, so it stores keys, not text).
export const STATUS_LABELS = {
    1: 'status.online',
    2: 'status.offline',
    3: 'status.removed',
    4: 'status.pending',
};

// Is anything about this device offline? A device card shows an Offline label
// for its own status, and — for a member container (group/kit), whose members
// are foreign services carrying their own `status` — for each offline member.
// A group's own status is "any member online", so a partly-offline group reads
// online at the container level while plainly showing offline members. This
// answers the question the user is actually asking when hunting for offline
// things: does this card have an Offline label anywhere on it?
// Plain devices' services carry no status (they inherit the device's), so the
// service pass is a no-op for them.
export function isOffline(device) {
    if (!device) return false;
    if (device.status !== 1) return true;
    return (device.services || []).some(svc => svc.status != null && svc.status !== 1);
}

// Importance levels — how much a physical device matters. The user's ONE
// required piece of severity configuration, declared per device and INHERITED
// by every watch, routine and alert that references it.
//
// This list is presentation only: the labels for the picker, in ascending
// order. It deliberately carries no colour and no card status — those are
// derived from the severity matrix now (see shared/Severity.js), not declared
// per tier. Baking a colour in here is exactly how the product ended up with
// six disagreeing status vocabularies.
//
// labelKey/descKey resolve with t() at the usage site (see STATUS_LABELS).
// ★ Migration 0021: these are RESPONSES, not abstract importance tiers. The
// user picks what should HAPPEN, in the words they would use, and that choice
// IS the severity level — there is no table in between any more. Order matters:
// it is the display order and it ascends, so the list reads as a ramp.
export const IMPORTANCE_LEVELS = [
    { key: 'ignore', labelKey: 'response.ignore_label', descKey: 'response.ignore_desc' },
    { key: 'show',   labelKey: 'response.show_label',   descKey: 'response.show_desc'   },
    { key: 'notify', labelKey: 'response.notify_label', descKey: 'response.notify_desc' },
    { key: 'wake',   labelKey: 'response.wake_label',   descKey: 'response.wake_desc'   },
];

// Small inline pill used as a card name-accessory tag (e.g. the Do/Allow badge
// on the Schedules page). Matches the alert card's system-badge styling.
export const CARD_TAG_STYLE = { fontSize: '0.72rem', fontWeight: 600, padding: '1px 7px', borderRadius: 10, background: 'var(--surface2)', color: 'var(--text-muted)' };

/** Look up a response's presentation row, defaulting to Notify me. */
export function importanceLevel(key) {
    return IMPORTANCE_LEVELS.find(i => i.key === key) ?? IMPORTANCE_LEVELS[2];
}

// ── Card activation ─────────────────────────────────────────────────────────
// A tappable card is tapped AS A WHOLE: the hit target is the entire row, not
// just its text. That only works if the row-level handler ignores events that
// belong to a nested control, so this is the one definition of "this event
// isn't mine" — wrap a card/header handler in it instead of hanging the
// handler off an inner text node or making every child stopPropagation.
// Anything else that must not activate its card opts out with data-no-activate
// (e.g. an icon column hosting a live control).
const _CONTROL_SELECTOR = 'button, input, textarea, select, a, .drag-handle, [data-no-activate]';

// "I answer my own tap" — NOT the same claim as being a control. A name span
// that long-presses to rename must keep the row's tap handler off itself (the
// suppressed native click would otherwise fire both, or neither), but it is
// still ordinary row content as far as a SWIPE is concerned. Marking such a
// span as a control instead is what silently killed slide-to-delete on rows
// whose name spans the full width: the gesture never armed anywhere.
const _OWN_TAP_SELECTOR = '[data-own-tap]';

// Does this event start on a nested control rather than on the card itself?
// Shared by BOTH row-level gestures — the tap (cardActivate below) and the
// swipe (useSwipeRow's pointerdown). Keeping one selector for both is what lets
// a card stay swipeable across its whole surface: a child that must not swipe
// declares itself a control, instead of the child blanket-stopping pointerdown
// and killing the gesture over its empty space too.
export function isControlTarget(e) {
    // SVG/text targets still answer closest(); the guard is a no-op when the
    // event landed on plain card content.
    return !!e?.target?.closest?.(_CONTROL_SELECTOR);
}

export function cardActivate(handler) {
    if (!handler) return undefined;
    return (e) => {
        // A control's event isn't the card's, and neither is one that landed on
        // a child owning its own tap — but only the former blocks the swipe.
        if (isControlTarget(e) || e?.target?.closest?.(_OWN_TAP_SELECTOR)) return;
        handler(e);
    };
}

// Compact elapsed-since label ("just now" / "5m" / "2h" / "3d") for an
// offline_since timestamp. Returns null when no timestamp.
export function formatElapsedSince(since) {
    if (!since) return null;
    const ms = Date.now() - new Date(since).getTime();
    if (ms < 60000) return 'just now';
    const m = Math.floor(ms / 60000);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h`;
    return `${Math.floor(h / 24)}d`;
}

// nodeCidOf moved to shared/cid.js once the SERVER needed it too (resolving a
// record's targets to their nodes). Re-exported here so components keep
// importing cid helpers from one place rather than reaching past this module.
export { nodeCidOf };

// The endpoint_cid of a real device's first service — the landing target when a
// device is opened without a specific service (device header tap, deep link).
// The device page is retired, so a whole-device navigation resolves to a
// concrete service page here. Returns null if the node/device isn't loaded yet.
export function firstServiceEpFilter(devices, node_cid) {
    const dev = (devices || []).find(d => d.node_cid === node_cid);
    return (dev?.services || []).find(s => s.endpoint_type_name)?.endpoint_cid ?? null;
}

// The watch's overall "type" derived from its sources' per-source fire_mode.
// (The server dissolved the watch-level watch_type into per-source fire_mode;
// this is the client's single point of truth for the legacy single-type view —
// 'hold' if any source holds, 'schedule_do' if all sources are clock-driven,
// else 'change'. Mixed watches read as their dominant device behaviour.)
//
// The Watch-vs-Schedule half is DELEGATED to shared/WatchKind.js rather than
// restated here. It used to be spelled out inline, and a second copy in the
// server's SQL, which is how a third consumer came to file every schedule under
// "Watch" — see that file's header. Deciding what the user is looking at now
// has exactly one implementation on either side of the wire.
export function watchFireMode(watch) {
    const sources = watch?.sources || [];
    if (sources.some(s => s.fire_mode === 'hold')) return 'hold';
    if (watchKindOf(sources) === WATCH_KIND.SCHEDULE) return SCHEDULE_FIRE_MODE;
    return 'change';
}

// ── Device-page behavior lenses (SLICE 2C) ──────────────────────────────────
// The two directions of a behavior-edge for a given service (its endpoint):
//   • "When this changes" — the service is a SOURCE  (outbound edge)
//   • "Control this"      — the service is a TARGET  (inbound edge)
// Both are pure matchers over already-loaded watches/routines/groups so the
// device page and the manager page share one definition of each relationship.

// True if `watch` has a device-condition source (change/hold) reading an
// attribute on any of `epCids`. Do sources have no device target, so they never
// match here. This is the "When this changes" lens.
export function watchWatchesEndpoint(watch, epCids) {
    return (watch.sources || []).some(s =>
        (s.fire_mode ?? 'change') !== 'schedule_do'
        && (s.target_type ?? 'cluster') === 'cluster'
        && epCids.some(ep => (s.target_cid || '').startsWith(ep + '.')));
}

// True if `watch` has a group source covering `cluster_group_cid` (group
// sources target `cluster_group_cid:attribute_id` — see isAttrSuffixOf, which
// matches the bare form too rather than requiring the colon to be present).
export function watchWatchesGroup(watch, cluster_group_cid) {
    return (watch.sources || []).some(s =>
        s.target_type === 'group' && isAttrSuffixOf(s.target_cid || '', cluster_group_cid));
}

// The routine_cids a watch runs: its watch-default routines plus any per-source
// run routines (the Do-grid per-row Run). De-duped.
export function watchRoutineCids(watch) {
    const cids = new Set(watch.routine_cids || []);
    for (const s of (watch.sources || [])) {
        for (const r of (s.run || [])) {
            if (r.kind === 'routine' && r.action_cid) cids.add(r.action_cid);
        }
    }
    return [...cids];
}

// The alert_ids a watch fires: its watch-default alerts plus any per-source run
// alerts (the Do-grid per-row Run). De-duped. Twin of watchRoutineCids.
export function watchAlertIds(watch) {
    const ids = new Set(watch.alert_ids || []);
    for (const s of (watch.sources || [])) {
        for (const r of (s.run || [])) {
            if (r.kind === 'alert' && r.action_cid) ids.add(r.action_cid);
        }
    }
    return [...ids];
}

// True if ONE routine has an action that acts on a cluster of `epCids` —
// directly, or via a group whose members include such a cluster. The '@watch'
// sentinel resolves to whatever fired (the source), not a fixed service, so it
// is NOT a control of this service and is skipped.
//   groups — group list ({cluster_group_cid, members:[cluster_cid]})
export function routineControlsEndpoint(routine, epCids, groups) {
    const onEp = (cid) => !!cid && cid !== '@watch' && epCids.some(ep => cid.startsWith(ep + '.'));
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

// An "atomic command" routine does exactly ONE thing: fire `command` on
// `cluster_cid` with no arguments — the shape the run-picker's quick actions
// ("Lamp — On" / "Lamp — Off") create and then REUSE, so a service's turn-on /
// turn-off lives in exactly one routine instead of a fresh duplicate each time.
// Returns the matching routine (with its .actions) or null.
//   routines — the full routine list, each carrying its .actions
export function findAtomicCommandRoutine(routines, cluster_cid, command) {
    const noParams = (p) => p == null || p === '' || p === '{}';
    return (routines || []).find(r => {
        const acts = r.actions || [];
        if (acts.length !== 1) return false;
        const a = acts[0];
        return a.action_type === 'command'
            && a.target_cid === cluster_cid
            && a.command === command
            && noParams(a.params);
    }) ?? null;
}

// True if any routine in `routineCids` acts on `epCids` (see routineControlsEndpoint).
//   routineMap — Map(routine_cid → routine{actions})
export function routinesControlEndpoint(routineCids, epCids, routineMap, groups) {
    return (routineCids || []).some(rcid => routineControlsEndpoint(routineMap?.get?.(rcid), epCids, groups));
}

// "Control this" reverse lens for a WATCH: does any routine it runs act on the
// service? (watch-default run + per-source Do runs.)
export function watchControlsEndpoint(watch, epCids, routineMap, groups) {
    return routinesControlEndpoint(watchRoutineCids(watch), epCids, routineMap, groups);
}

// "Control this" reverse lens for a WATCH against a GROUP subject: does any
// routine it runs act on the group directly (action target_cid === group_cid)?
export function watchControlsGroup(watch, cluster_group_cid, routineMap) {
    return watchRoutineCids(watch).some(rcid =>
        routineControlsGroup(routineMap?.get?.(rcid), cluster_group_cid));
}

// Behavior counts for a SUBJECT — the SINGLE source of truth shared by the
// device-page Behaviors card and the behaviors page (pageServiceBehaviors), so
// the two can never drift. Returns the lens counts as distinct object kinds:
//   watches   — watches with this subject as a SOURCE (the "When changes" lens);
//               a service also inherits source-watches on groups it belongs to.
//   schedules — of the routines that CONTROL this subject, those a schedule
//               watch runs: what drives the service there is the CLOCK, so it
//               reports as a schedule rather than as a bare routine.
//   routines  — the rest of the controlling routines (mode, device-change watch,
//               manual / run-by-another-routine).
// Every controlling routine lands in exactly ONE of the last two, so together
// they still total the "Control" lens; and that lens counts the opposite
// direction from `watches`, so nothing is double-counted between them.
//   subject — { endpoint_cid } | { endpoint_cids:[...] } for a service (set), or
//             { cluster_group_cid } for a group.
export function subjectBehaviorCounts(subject, { watches = [], routines = [], groups = [] } = {}) {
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

    const hitsSubject = (r) => isGroup
        ? routineControlsGroup(r, groupCid)
        : routineControlsEndpoint(r, epCids, groups);

    // Split the controlling routines by their INVOKER: one run by a Do schedule
    // is the clock driving this service, and the Controls lens already heads it
    // with the schedule, so the card must say schedule too.
    const scheduledCids = new Set((watches || [])
        .filter(tg => watchFireMode(tg) === 'schedule_do')
        .flatMap(watchRoutineCids));
    const controlling = (routines || []).filter(hitsSubject);

    return {
        watches:   watchCount,
        schedules: controlling.filter(r =>  scheduledCids.has(r.routine_cid)).length,
        routines:  controlling.filter(r => !scheduledCids.has(r.routine_cid)).length,
    };
}

// "Also affected by" for a MODE: does any routine it runs on select/deselect
// act on the service? (mode.routine_cids comes from MODE_GET_ALL.)
export function modeControlsEndpoint(mode, epCids, routineMap, groups) {
    return routinesControlEndpoint(mode?.routine_cids, epCids, routineMap, groups);
}

// The cids that impair a routine/watch, from BOTH causes, deduped.
//
//   dangling    — the stored dangling_cid references. The target is gone.
//   unavailable — record.unavailable_cids, computed fresh by the server on every
//                 read (see _shared.unavailableCids). The target exists but its
//                 node is offline right now.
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

// Which SITUATIONS a broken routine/watch is in, and the importance it
// inherits from whatever broke it.
//
// This replaces the old brokenCardStatus(), which returned a colour name and
// carried a hand-built { offline:1, warning:2, error:3 } rank table so the
// worst cause could win. Severity is numeric now, so the rank is intrinsic and
// the table is gone.
//
// The two failure modes are deliberately separated here, because they are not
// the same problem and must not look the same:
//   • the cause resolves to a device that is OFFLINE  → target.unavailable.
//     Transient, self-heals, and means the system is BLIND on that device.
//   • the cause resolves to nothing at all (removed node, deleted group, a
//     routine broken by another routine) → record.dangling. Permanent; needs a
//     human edit.
//
// Importance is INHERITED from the offending devices, not from the record: a
// watch guarding a critical valve is loud even when the sensor that broke it is
// tagged benign. Only causes we can resolve contribute — a dangling cid names
// something already deleted, so it has no device left to inherit from and falls
// back to the default importance, which is the honest answer rather than a guess.
//
// `dangling` and `unavailable` ride back OUT separately so the reason line can
// both NAME what broke the record and say WHICH of the two things happened to
// it. Merging them here was the last place the conflation survived: a device
// that is merely offline was reported as "missing", which is only true of one
// that has left the fabric.
//
// @returns {{situations: string[], response: object, dangling: string[], unavailable: string[]}}
export function brokenSituations(record, devices, routines) {
    const dangling    = danglingCauseCids(record, routines);
    const unavailable = unavailableCauseCids(record, routines);
    if (dangling.length === 0 && unavailable.length === 0) {
        return { situations: [], response: DEFAULT_RESPONSE, dangling, unavailable };
    }

    const byNode = devices instanceof Map
        ? devices
        : new Map((devices || []).filter(d => !d.is_group && !d.is_kit).map(d => [d.node_cid, d]));

    const situations  = new Set();
    const importances = [];

    // Each cause is now decided by WHICH LIST the cid came from, not by probing
    // the device it resolves to. That probe was the old conflation surfacing in
    // the UI: one column meant both things, so the client had to guess which by
    // re-deriving it, and a deleted target that still had a device row read as
    // the wrong one.
    if (dangling.length > 0) situations.add(SITUATIONS.RECORD_DANGLING);

    for (const cid of unavailable) {
        situations.add(SITUATIONS.TARGET_UNAVAILABLE);
        const d = byNode.get(nodeCidOf(cid));
        if (d) importances.push(d.importance);
    }

    return {
        situations: [...situations],
        response:   inheritResponse(importances),
        dangling,
        unavailable,
    };
}

// True when `list` has items and EVERY one is individually disabled — the
// record is switched on, but nothing inside it can run. An empty or absent list
// is false: "nothing there at all" is the structural case, not this one, and an
// absent array must never be read as "all disabled".
function _allDisabled(list) {
    return Array.isArray(list) && list.length > 0 && list.every(x => x.enabled === 0);
}

// Whether every routine/alert a watch runs is disabled, across both payload
// shapes: the list projection (WATCH_GET_ALL) carries the counts, the detail
// projection (WATCH_GET) carries the arrays. Per-source runs are folded into
// the counts server-side, so the list shape covers Do schedules too.
function _watchRunsAllDisabled(record) {
    if (typeof record.enabled_routine_count === 'number')
        return (record.routine_count ?? 0) > 0 && record.enabled_routine_count === 0;
    return _allDisabled([...(record.routines || []), ...(record.alerts || [])]);
}

// Which SITUATIONS a WATCH or ROUTINE is currently in, plus the importance it
// inherits and the plain-language reason to show.
//
// This is DETECTION only — it says what is true, never how bad it is. The level
// comes from the severity matrix (useSeverity), which is what makes "does
// nothing" tunable from a table instead of hardcoded at this call site. The old
// version returned 'error' / 'warning' literals from right here, which is how a
// half-built watch ended up the same shade of red as a dead water-main valve.
//
// The ways a record can be wrong:
//   • does nothing (record.not_configured) — reached two ways. STRUCTURAL: a
//     saved watch with no sources (isn't watching anything) or no routine/alert
//     attached (fires, runs nothing), or a saved routine with no actions.
//     INERT: enabled and structurally complete, yet every one of its parts was
//     individually switched off, so the engine skips each at fire time. Both
//     self-heal the moment content is added or switched back on. A record
//     disabled as a WHOLE is excluded: that is deliberate, and already shown.
//   • broken (target.unavailable / record.dangling) — see brokenSituations();
//     offline and deleted are separated there because they need different fixes.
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
// to the matrix and the worst one wins, which is order-independent.
//
// `causeCids` names the targets behind a BROKEN reason line (empty for every
// other situation, which references nothing that can be listed). Resolving those
// cids to labels is the caller's job — see SeverityContext.forRecord().
//
// @returns {{situations: string[], response: object, reasonKey: string|null, causeCids: string[]}}
export function recordSituations(record, devices, routines) {
    if (record.watch_cid) {
        const sourceCount = record.source_count ?? (record.sources || []).length;
        if (sourceCount === 0) return _doesNothing('watch.broken_no_source');
        const actionCount = record.routine_count ?? (record.routines || []).length;
        if (actionCount === 0) return _doesNothing('watch.broken_no_routine');
    } else if (record.routine_cid) {
        const actionCount = record.action_count ?? (record.actions || []).length;
        if (actionCount === 0) return _doesNothing('cardroutine.broken_no_action');
    }

    const { situations, response, dangling, unavailable } = brokenSituations(record, devices, routines);
    if (situations.length) {
        // MISSING and OFFLINE are different sentences, and the cids named must be
        // the ones the sentence is about — listing an offline device under "is
        // missing" tells the user to go re-add a device that is sitting right
        // there. Dangling claims the line when a record has both: it is the
        // permanent one, and the only one that needs a human edit.
        const kind   = dangling.length > 0 ? 'orphaned' : 'offline';
        const prefix = record.watch_cid ? 'watch' : 'cardroutine';
        return {
            situations,
            response,
            reasonKey: `${prefix}.broken_${kind}`,
            causeCids: dangling.length > 0 ? dangling : unavailable,
        };
    }

    if (record.enabled !== 0) {
        if (record.watch_cid) {
            if (_allDisabled(record.sources))  return _doesNothing('watch.inert_sources');
            if (_watchRunsAllDisabled(record)) return _doesNothing('watch.inert_routines');
        } else if (record.routine_cid && _allDisabled(record.actions)) {
            return _doesNothing('cardroutine.inert_actions');
        }
    }

    return { situations: [], response: DEFAULT_RESPONSE, reasonKey: null, causeCids: [] };
}

// A record that does nothing carries no referenced device to inherit from, so it
// resolves at the default importance. That is the honest answer: a watch with no
// sources references nothing, so there is nothing for it to be as important as.
function _doesNothing(reasonKey) {
    return { situations: [SITUATIONS.RECORD_NOT_CONFIGURED], response: DEFAULT_RESPONSE, reasonKey, causeCids: [] };
}

// ----------------------------------------------------------------------------
// Formatters
// ----------------------------------------------------------------------------

export function formatValue(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
}

// Format a raw attribute value using semantic type metadata and user settings.
// Returns a formatted string for known types, or null for unknown types
// (caller should fall back to display_value in that case).
//
// type: value from attribute_dict.type (e.g. 'temperature'), or null
// settings: user settings object, e.g. { temperature: 'C' | 'F' }
// precision: decimal places to display (from attribute_dict.precision); the
//   rounding is applied AFTER unit conversion so °F honors it too. Defaults to 1.
export function formatAttributeValue(value, type, settings, precision = 1) {
    if (type === 'temperature' && value != null) {
        // value is already in Celsius — the server's linear multiplier (0.01) has
        // already been applied before getAttribute() returns it. The server keeps
        // temperature stored at ≥1 decimal °C, so rounding to `precision` here
        // (even 0) yields smooth, correct values in either unit.
        const decimals = Number.isInteger(precision) ? precision : 1;
        const celsius  = parseFloat(value);
        const shown    = settings?.temperature === 'F' ? (celsius * 9 / 5) + 32 : celsius;
        return `${shown.toFixed(decimals)}°`;
    }
    return null;
}

// Resolve the display text for a primary state attribute. Applies semantic
// formatting (e.g. temperature unit) first, then falls back to the
// server-supplied display_value, then the raw value. Returns '' when there is
// nothing to show. Single source of truth for primary AND secondary service
// value text on the device card.
export function primaryAttrText(primaryAttr, settings) {
    if (!primaryAttr) return '';
    const formatted = formatAttributeValue(primaryAttr.value, primaryAttr.type, settings, primaryAttr.precision);
    return (formatted !== null
        ? String(formatted)
        : (primaryAttr.display_value ?? String(primaryAttr.value ?? ''))).trim();
}

// Should this attribute's value render in the active ("hot") color on a card?
// True when the attribute is explicitly hot (hot_value === 1) OR when it has no
// hot/cold concept at all (hot_value == null) — i.e. telemetry/measurement
// readings such as temperature, humidity, and illuminance, which read as live
// data and should stand out while the service is online. Only explicitly
// "cold" states (hot_value === 0, e.g. Off / Closed / Unoccupied) stay dim.
export function isHotValue(attr) {
    return !!attr && attr.hot_value !== 0;
}

// Inverse of formatAttributeValue — converts a display-unit string back to
// the raw integer value the server/device expects.
// For temperature: display value (°C or °F) → raw Matter integer (hundredths of °C).
// For all other types: parseFloat, or the original value if not numeric.
export function parseAttributeValue(displayValue, type, settings) {
    if (type === 'temperature') {
        const val = parseFloat(displayValue);
        if (isNaN(val)) return displayValue;
        const celsius = settings?.temperature === 'F' ? (val - 32) * 5 / 9 : val;
        return Math.round(celsius * 100);
    }
    const n = parseFloat(displayValue);
    return isNaN(n) ? displayValue : n;
}

// Full date + time, honoring the user's time_format (12h/24h) + timezone.
export function formatDate(value, settings) {
    if (!value) return '';
    const d = new Date(value);
    if (isNaN(d)) return String(value);
    const tz = settings?.timezone ? { timeZone: settings.timezone } : {};
    return d.toLocaleString(undefined, {
        year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit',
        hour12: settings?.time_format !== '24h',
        ...tz,
    });
}

// Time-of-day for a timestamp/Date, honoring time_format (12h/24h) + timezone.
export function formatTime(value, settings) {
    if (!value) return '';
    const d = new Date(value);
    if (isNaN(d)) return String(value);
    const tz = settings?.timezone ? { timeZone: settings.timezone } : {};
    return d.toLocaleTimeString(undefined, {
        hour: 'numeric', minute: '2-digit',
        hour12: settings?.time_format !== '24h',
        ...tz,
    });
}

// Format a wall-clock "HH:MM" string (a time-of-day, not an instant — so no
// timezone) according to the user's time_format. Defaults to 12h when unset.
export function formatClock(hhmm, settings) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? '');
    if (!m) return hhmm ?? '';
    if (settings?.time_format === '24h') return `${m[1].padStart(2, '0')}:${m[2]}`;
    let h = Number(m[1]);
    const ap = h < 12 ? 'AM' : 'PM';
    h = ((h + 11) % 12) + 1;
    return `${h}:${m[2]} ${ap}`;
}

// Format a timestamp as "Today, 8:10 PM", "Yesterday, 8:10 PM", or "Apr 26, 8:10 PM".
// Respects the user's time_format (12h/24h) and timezone settings.
export function formatDateTime(timestamp, settings) {
    if (!timestamp) return null;
    const d      = new Date(timestamp);
    const tzOpts = settings?.timezone ? { timeZone: settings.timezone } : {};
    const is12h  = settings?.time_format !== '24h';

    // Compare calendar dates in the user's timezone using a reliable ISO string
    const todayStr = new Date().toLocaleDateString('en-CA', tzOpts);
    const yestStr  = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', tzOpts);
    const itemStr  = d.toLocaleDateString('en-CA', tzOpts);

    const time = d.toLocaleTimeString(undefined, {
        hour: 'numeric', minute: '2-digit', hour12: is12h, ...tzOpts,
    });

    if (itemStr === todayStr) return `Today, ${time}`;
    if (itemStr === yestStr)  return `Yesterday, ${time}`;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...tzOpts }) + `, ${time}`;
}

// The timestamp shown beside a service's primary reading. Prefers the ATTRIBUTE's
// OWN last-changed time so the time always corresponds to the value it sits
// beside. When that attribute has no recorded change yet, falls back to the
// device's first-seen date (node.date_commissioned), labelled "Added <date>" so
// it can never be misread as the attribute's own change moment. Null when neither
// is available. Centralised so the card and the service detail hero agree.
export function serviceTimestampLabel(primaryAttr, firstSeen, settings, t) {
    const own = formatDateTime(primaryAttr?.last_changed ?? null, settings);
    if (own) return own;
    const added = formatDateTime(firstSeen ?? null, settings);
    return added ? t('device.added_on', { date: added }) : null;
}


// ----------------------------------------------------------------------------
// Device / service name helpers — single source of truth for display names.
//
// Identity = TYPE + LOCATION, not a hand-entered name. A name is an optional
// override. The BASE label (deviceLabel/serviceLabel) is the type/name half;
// the location half + collision handling live in resolveLabel(), surfaced to
// components through the useLabel() hook (context/LabelContext.jsx).
//   • serviceLabel(svc)   → name override, else the formatted endpoint type.
//   • deviceLabel(device) → single-service: its one service's label;
//                           multi-service: product/vendor identity, else the
//                           generic "Multi-Service" marker; group: its name.
//   • resolveLabel(...)   → { label, location, qualified } parsed parts, with
//                           the minimal disambiguating location suffix + an
//                           ordinal only when two peers are truly identical.
// All UI goes through these — no labels are hand-assembled at call sites.
// ----------------------------------------------------------------------------

/**
 * Base display label for a service (endpoint) — the type/name half only.
 * The service's own name is an optional override; otherwise the endpoint type,
 * formatted for humans ("OnOffLight" → "On Off Light").
 *
 * @param {object} svc - service object (from DEVICE_GET_ALL services array)
 * @returns {string}
 */
export function serviceLabel(svc) {
    return svc?.name
        || (svc?.endpoint_type_name && formatPascalCase(svc.endpoint_type_name))
        || 'Service';
}

/**
 * Pick the primary state attribute from a service's primary_attrs.
 * Prefers the explicit is_primary flag (set when endpoint_type_dict has a
 * primary_cluster_id seeded for this endpoint type). Falls back to a non-utility
 * cluster's primary attribute (attribute_id 0) for endpoint types whose
 * primary_cluster_id is still null, and only then to any non-utility entry — so
 * the non-primary companion/telemetry extras the payload also carries can never
 * be mistaken for the headline reading.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickPrimaryAttr(primary_attrs) {
    const list = primary_attrs || [];
    return list.find(a => a.is_primary)
        ?? list.find(a => !a.is_utility && a.attribute_id === 0)
        ?? list.find(a => !a.is_utility)
        ?? null;
}

// ============================================================================
// Attribute disposition — the centralized role selectors
// ============================================================================
// The server stamps role facets on every primary_attrs entry (is_primary,
// is_identity, user_interactive, is_telemetry, display_in_ui, value_category).
// Everything below switches on those facets — never on attribute NAMES — so a
// new device type gets the right widgets from its catalog rows alone.

/**
 * Pick the identity attribute — the one whose value drives the service IMAGE
 * VARIANT (hot/cold, or a mapped symbol like ac/dc). Usually the same entry as
 * the headline (both default to attribute 0); differs only for types whose
 * headline points elsewhere (ElectricalSensor: image←PowerMode, headline←
 * ActivePower). Falls back to the headline pick so unseeded types behave
 * exactly as before the split.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickIdentityAttr(primary_attrs) {
    return (primary_attrs || []).find(a => a.is_identity)
        ?? pickPrimaryAttr(primary_attrs);
}

/**
 * Pick the on/off-style toggle control attribute: user-interactive with a
 * mapped boolean value (OnOff today — but by facet, so a future protocol's
 * equivalent needs only its catalog flags). Replaces system_name === 'OnOff'
 * matching on the device card and service page.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickToggleAttr(primary_attrs) {
    return (primary_attrs || []).find(a =>
        a.user_interactive && a.type === 'boolean' && a.value_category === 'mapped')
        ?? null;
}

/**
 * Pick the level/slider control attribute: user-interactive ranged numeric
 * (CurrentLevel today). Replaces system_name === 'CurrentLevel' matching.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickLevelAttr(primary_attrs) {
    return (primary_attrs || []).find(a =>
        a.user_interactive && a.value_category === 'numeric'
        && a.min_value != null && a.max_value != null)
        ?? null;
}

/**
 * Info-badge attributes: whitelisted (attribute_dict.display_in_ui) entries
 * that hold a value but earned no other visible role — descriptors like
 * PowerMode (AC/DC). Rendered as small pills on the service detail page. The
 * headline entry is excluded (it's already the big value); identity is NOT —
 * an identity descriptor is exactly what the badge exists to show.
 *
 * @param {object[]} primary_attrs
 * @returns {object[]}
 */
export function infoBadgeAttrs(primary_attrs) {
    return (primary_attrs || []).filter(a =>
        a.display_in_ui && !a.is_primary && a.value != null);
}

/**
 * Header label for a Sensor History chart. Attribute 0 is a cluster's primary
 * reading, so the cluster name alone identifies it (e.g. "Illuminance
 * Measurement"). A secondary telemetry attribute appends its own name, since one
 * cluster can now produce several charts (e.g. "Electrical Power Measurement ·
 * Voltage"). Shared by pageServiceDetail and pageContainerDetail so the two
 * telemetry lists label identically.
 *
 * @param {object} a         - a primary_attrs entry (cluster_system_name, system_name, attribute_id)
 * @param {string} fallback  - text when neither name is present
 * @returns {string}
 */
export function telemetryChartLabel(a, fallback) {
    const cluster = a.cluster_system_name ? formatPascalCase(a.cluster_system_name) : null;
    const attr    = a.system_name ? formatPascalCase(a.system_name) : null;
    if (a.attribute_id === 0) return cluster || attr || fallback;
    return [cluster, attr].filter(Boolean).join(' · ') || fallback;
}

// Single source of truth for "is this target controllable via Turn On / Turn Off?".
// Consumed by the device timer card and the watches editor (pageServiceDetail.jsx,
// covering both individual services and groups) so the rule lives in one place.
export const ONOFF_SYSTEM_NAME = 'OnOff';
export function supportsOnOffActions(system_name) {
    return system_name === ONOFF_SYSTEM_NAME;
}

/**
 * Base display label for a device — the type/name half only (no location).
 *
 *   • group          → its own name (groups are abstract, so they keep a name).
 *   • single service → that service's label (the card IS the service).
 *   • multi-service  → product/vendor identity ("Eve Energy"), else the generic
 *                      "Multi-Service" marker. No primary service is consulted.
 *
 * Location + collision handling are layered on by resolveLabel(); this stays the
 * pure type/name half so non-UI callers (sort, search) can use it directly.
 *
 * @param {object} device  - device object (from DEVICE_GET_ALL)
 * @returns {string}
 */
export function deviceLabel(device) {
    if (!device) return 'Unnamed';
    if (device.is_group) return device.name || 'Group';
    if (device.is_kit) return device.name || 'Kit';
    const services = (device.services || []).filter(s => s.endpoint_type_name);
    if (services.length <= 1) return serviceLabel(services[0] ?? device.services?.[0] ?? {});
    // Multi-service container: a user-set name overrides the product identity
    // (matches the group/single-service branches); else product, else generic.
    const product = [device.vendor_name, device.product_name].filter(Boolean).join(' ').trim();
    return device.name || product || 'Multi-Service';
}

/**
 * Resolve a location_id to its name parts, root → leaf. Single source for the
 * location half of a label — replaces the per-component parent_id walkers that
 * used to live in cardDevice / pageServiceDetail.
 *
 * @param {?number}  location_id
 * @param {object[]} locations - flat list with { location_id, parent_id, name }
 * @returns {string[]}
 */
export function locationPathParts(location_id, locations) {
    if (location_id == null || !locations?.length) return [];
    const parts = [];
    let current = locations.find(l => l.location_id === location_id);
    let guard = 0;
    while (current && guard++ < 64) {
        parts.unshift(current.name);
        current = locations.find(l => l.location_id === current.parent_id);
    }
    return parts;
}

/** Full " › "-joined location path (the explicit "where exactly" form). */
export function locationPathFull(location_id, locations) {
    return locationPathParts(location_id, locations).join(' › ');
}

/**
 * Compose the parsed, location-aware label for one target against a peer set.
 * The location shown is the SHORTEST leaf-anchored suffix that keeps the target
 * distinct from same-base-label peers (minimal disambiguating suffix); an
 * ordinal is appended only when a peer is truly identical (same label + same
 * full location path), which is the duplex-outlet case.
 *
 * Items are reduced to { baseLabel, location_id, key } so this stays generic
 * over devices and services; useLabel() builds those entries.
 *
 * Pass { fullPath: true } to force the location half to the complete root→leaf
 * path (the explicit "where exactly" form) instead of the minimal suffix — used
 * by picklists, where the full path removes any ambiguity about which service a
 * row points at. Ordinal handling for true twins is unchanged.
 *
 * @param {{baseLabel:string, location_id:?number, key:string}} target
 * @param {Array<{baseLabel:string, location_id:?number, key:string}>} peers
 *        the disambiguation universe — MUST include target.
 * @param {object[]} locations
 * @param {{fullPath?:boolean}} [opts]
 * @returns {{label:string, location:string, qualified:string}}
 */
export function resolveLabel(target, peers, locations, { fullPath = false } = {}) {
    const myParts   = locationPathParts(target.location_id, locations);
    const myFull    = myParts.join(' › ');
    const sameLabel = (peers || []).filter(p => p.baseLabel === target.baseLabel);

    // Location: full path on request; otherwise leaf by default, walking up only
    // as far as needed to stay unique among same-label peers.
    let location = '';
    if (myParts.length && fullPath) {
        location = myFull;
    } else if (myParts.length) {
        const otherParts = sameLabel
            .filter(p => p.key !== target.key)
            .map(p => locationPathParts(p.location_id, locations));
        location = myFull; // fallback: full path (true twins fall back to ordinal)
        for (let depth = 1; depth <= myParts.length; depth++) {
            const suffix = myParts.slice(myParts.length - depth).join(' › ');
            const clash  = otherParts.some(op => op.slice(op.length - depth).join(' › ') === suffix);
            if (!clash) { location = suffix; break; }
        }
    }

    // Ordinal: only when a peer shares the same base label AND the same full path.
    let label = target.baseLabel;
    const twins = sameLabel.filter(p => locationPathParts(p.location_id, locations).join(' › ') === myFull);
    if (twins.length > 1) {
        const ordered = twins.slice().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
        const idx = ordered.findIndex(p => p.key === target.key);
        if (idx >= 0) label = `${target.baseLabel} ${idx + 1}`;
    }

    return { label, location, qualified: qualifyLabel(label, location) };
}

// qualifyLabel moved to shared/Utils.js once the SERVER needed it too: cidName()
// resolves device names for logs, alerts and auto-generated names, and those must
// carry the same "Name (Location)" punctuation as the UI. Re-exported here so the
// client keeps importing its display helpers from one place.
export { qualifyLabel } from '../../../shared/Utils.js';

/**
 * Resolve the device that owns any composite CID (cluster, endpoint, attribute…).
 *
 * Extracts the endpoint_cid (first 4 segments) and matches against the device
 * list. Bridged devices match by endpoint_cid through device.services (not by
 * node_cid, which is shared with the bridge). Falls back to a non-bridge device
 * on the same node, then null. Shared by deviceNameFromCid() and useLabel().fromCid().
 *
 * @param {string}   cid      - any composite CID
 * @param {object[]} devices  - device list (from DEVICE_GET_ALL)
 * @returns {object|null}
 */
export function deviceFromCid(cid, devices) {
    if (!cid || !devices?.length) return null;
    const { endpoint_cid, node_cid, depth } = parseId(cid);
    if (depth < 4) return null;
    return devices.find(d => (d.services || []).some(s => s.endpoint_cid === endpoint_cid))
        ?? devices.find(d => d.node_cid === node_cid && !d.bridge_cid)
        ?? null;
}

/**
 * Base (location-less) device name from any composite CID. For the
 * location-aware form use useLabel().fromCid(cid).qualified.
 *
 * @param {string}   cid      - any composite CID
 * @param {object[]} devices  - device list (from DEVICE_GET_ALL)
 * @returns {string}
 */
export function deviceNameFromCid(cid, devices) {
    const device = deviceFromCid(cid, devices);
    return device ? deviceLabel(device) : (cid || '?');
}

// Strips URL wrappers from a raw QR scan value, returning just the MT: code.
export function extractSetupCode(raw) {
    const match = raw.match(/MT:[A-Z0-9.%-]+/i);
    return match ? match[0] : raw;
}

// ----------------------------------------------------------------------------
// Immutable state updaters for cluster.stateChange events
// ----------------------------------------------------------------------------

// Updates the nodes array when a cluster state change arrives.
// Handles two cases:
//   1. WiFi RSSI — identified by cluster/attribute system_name
//   2. Primary attribute shown on the card — matched by cluster_cid and
//      system_name to avoid overwriting the display value when a secondary
//      attribute (e.g. FeatureMap) changes on the same cluster.
export function applyClusterStateToNodes(nodes, data, parsed) {
    const { display_name, new_value, hot_value, is_active, cluster_system_name, attribute_system_name } = data;
    const { node_cid, cluster_cid, attribute_id } = parsed;

    return nodes.map(node => {
        if (node.node_cid !== node_cid) return node;

        let updated = { ...node };

        // Case 1: WiFi RSSI
        if (cluster_system_name === 'WiFiNetworkDiagnostics' && attribute_system_name === 'Rssi') {
            updated.wifi_rssi = new_value;
        }

        // Case 2: Primary attribute shown on the card
        updated.endpoints = (updated.endpoints || []).map(ep => ({
            ...ep,
            primary_attrs: (ep.primary_attrs || []).map(attr => {
                if (attr.cluster_cid !== cluster_cid) return attr;
                // Skip if system_names are present and don't match — avoids overwriting the
                // primary display value when a secondary attribute (e.g. FeatureMap) changes.
                if (attr.system_name && attribute_system_name && attr.system_name !== attribute_system_name) return attr;
                return {
                    ...attr,
                    value:         new_value,
                    display_value: display_name ?? String(new_value ?? ''),
                    hot_value:     hot_value ?? null,
                    is_active:     is_active ?? null,
                };
            }),
        }));

        // Case 3: Full attribute detail list used by the Properties page
        updated.endpoints = (updated.endpoints || []).map(ep => ({
            ...ep,
            clusters: (ep.clusters || []).map(cl => {
                if (cl.cluster_cid !== cluster_cid) return cl;
                return {
                    ...cl,
                    attributes: (cl.attributes || []).map(attr => {
                        if (attr.attribute_id !== attribute_id) return attr;
                        return {
                            ...attr,
                            value:        new_value,
                            display_name: display_name ?? attr.display_name,
                        };
                    }),
                };
            }),
        }));

        return updated;
    });
}

// Updates the device list when a cluster state change arrives.
// Handles two cases:
//   1. WiFi RSSI — identified by cluster/attribute system_name
//   2. Primary attribute on one of this device's services — matched by
//      cluster_cid and system_name.
export function applyClusterStateToDevices(devices, data, parsed) {
    const { display_name, new_value, hot_value, is_active, cluster_system_name, attribute_system_name, last_changed } = data;
    const { node_cid, cluster_cid, endpoint_cid, attribute_id } = parsed;

    return devices.map(device => {
        // Real devices match by node_cid; synthetic group "devices" have no
        // node_cid, so they match when one of their member services owns the
        // changed endpoint. Skip untouched devices to keep identity stable.
        const nodeMatches = device.node_cid != null && device.node_cid === node_cid;
        const hasEndpoint = (device.services || []).some(s => s.endpoint_cid === endpoint_cid);
        if (!nodeMatches && !hasEndpoint) return device;

        let updated = { ...device };

        // Case 1: WiFi RSSI (device-level — only on the owning real device)
        if (nodeMatches && cluster_system_name === 'WiFiNetworkDiagnostics' && attribute_system_name === 'Rssi') {
            updated.wifi_rssi = new_value;
        }

        // Case 2: Primary attribute on one of this device's services
        updated.services = (device.services || []).map(svc => {
            if (svc.endpoint_cid !== endpoint_cid) return svc;
            return {
                ...svc,
                last_changed: last_changed ?? svc.last_changed ?? null,
                primary_attrs: (svc.primary_attrs || []).map(attr => {
                    if (attr.cluster_cid !== cluster_cid) return attr;
                    // Match on attribute_id when provided — multiple primary_attrs can share a
                    // cluster_cid (e.g. thermostat setpoints alongside the primary).
                    if (attribute_id != null && attr.attribute_id !== attribute_id) return attr;
                    // Fallback filter for callers that pass system_name instead of attribute_id.
                    if (attr.system_name && attribute_system_name && attr.system_name !== attribute_system_name) return attr;
                    return {
                        ...attr,
                        value:         new_value,
                        display_value: display_name ?? String(new_value ?? ''),
                        hot_value:     hot_value ?? null,
                        is_active:     is_active ?? null,
                        // The changed attribute carries its OWN change time, so the
                        // card's timestamp tracks the attribute it's shown beside.
                        last_changed:  last_changed ?? attr.last_changed ?? null,
                    };
                }),
            };
        });

        return updated;
    });
}

// Updates the flat endpoints array when a cluster state change arrives.
// Handles two cases:
//   1. WiFi RSSI — identified by cluster/attribute system_name
//   2. Primary attribute — targets only the specific endpoint, matched by
//      cluster_cid and system_name.
export function applyClusterStateToEndpoints(endpoints, data, parsed) {
    const { display_name, new_value, hot_value, is_active, cluster_system_name, attribute_system_name, last_changed } = data;
    const { node_cid, cluster_cid, endpoint_cid } = parsed;

    return endpoints.map(ep => {
        if (ep.node_cid !== node_cid) return ep;

        // Case 1: WiFi RSSI — applies to all endpoints on this node
        if (cluster_system_name === 'WiFiNetworkDiagnostics' && attribute_system_name === 'Rssi') {
            return { ...ep, wifi_rssi: new_value };
        }

        // Case 2: Primary attribute — targets only the specific endpoint
        if (ep.endpoint_cid !== endpoint_cid) return ep;
        return {
            ...ep,
            primary_attrs: (ep.primary_attrs || []).map(attr => {
                if (attr.cluster_cid !== cluster_cid) return attr;
                // Skip if system_names are present and don't match — avoids overwriting the
                // primary display value when a secondary attribute (e.g. FeatureMap) changes.
                if (attr.system_name && attribute_system_name && attr.system_name !== attribute_system_name) return attr;
                return {
                    ...attr,
                    value:         new_value,
                    display_value: display_name ?? String(new_value ?? ''),
                    hot_value:     hot_value ?? null,
                    is_active:     is_active ?? null,
                    // Per-attribute change time — keeps a shown value paired with
                    // the moment that exact attribute changed.
                    last_changed:  last_changed ?? attr.last_changed ?? null,
                };
            }),
        };
    });
}
