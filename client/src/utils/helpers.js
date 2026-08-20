// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// helpers.js
// ============================================================================
// Non-UI constants and pure utility functions shared across components.

import { formatPascalCase } from '../../../shared/Shared.js';
import { qualifyLabel, stripAutoName, productIdentity } from '../../../shared/Utils.js';
import { parseId, nodeCidOf, isAttrSuffixOf } from '../../../shared/cid.js';
import { watchKindOf, WATCH_KIND, SCHEDULE_FIRE_MODE } from '../../../shared/WatchKind.js';
import { referenceValue, runKey } from '../../../shared/RoutineParam.js';
import { usesSpeaker } from '../../../shared/Notify.js';
import { kelvinRange } from './color.js';

// What is WRONG with a watch or routine (dangling / offline target / does
// nothing) moved to shared/Broken.js once the SERVER needed the same answer for
// the System Monitor's Broken inventory. Import it from there — a rule with a
// caller on each side of the wire cannot live on one side of it.

/**
 * A unique key for one row of a buffered editor list.
 *
 * Every editor here holds its rows in state and identifies each by a `_key`:
 * it is what patch/delete match on, what `expanded` points at, and what React
 * reconciles on. Two rows sharing one key is not a cosmetic clash — patching
 * one patches both, deleting one deletes both, and expanding one expands both.
 *
 * ⚠ THE COUNTER IS MODULE-LEVEL AND SHARED BY EVERY PREFIX ON PURPOSE. Each
 * list used to mint from its own `useRef(0)`, which restarts on every mount
 * while the keyed rows live in state that OUTLIVES the mount — reopen an editor
 * and the counter hands out keys the surviving rows are already using. The
 * Do-schedule grid had it twice over: rows loaded from the server were keyed by
 * the page's per-mount ref and rows added by the button by this file's own
 * module counter, both spelling "pr-<n>", so adding a row eventually minted a
 * key an existing row already held and the two rows became one.
 *
 * One counter for the whole app means no two calls can ever return the same
 * string, whoever calls and however many times a component has remounted. The
 * prefix is a debugging label only — it carries no uniqueness.
 *
 * Mint in an event handler, an effect, or a state initializer. NEVER during
 * render: a fresh key every render remounts the row on every keystroke.
 *
 * @param {string} prefix - short tag naming the list, for readable DOM keys
 * @returns {string}
 */
let _keySeq = 0;
export function newKey(prefix) {
    return `${prefix}-${++_keySeq}`;
}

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

// ── What an owner RUNS ───────────────────────────────────────────────────────
// One link as the behavior it is: the routine plus the value this link supplies
// to its "?" — keyed so that the same routine at two values stays two things.
// A routine's value belongs to the LINK, so "run this routine" is not a
// complete answer to what an owner does; this is.
function routineRun(routine_cid, params) {
    const value = referenceValue(params);
    return { key: runKey(routine_cid, value), routine_cid, value };
}

// The routine links an owner holds directly. A payload carries either the links
// (routine_runs) or the identity list alone (routine_cids, which the inventory
// and older callers build) — with only cids nothing is answered, which is what
// an unparameterized link supplies anyway. Watches and modes carry the same
// pair of fields, so they are read the same way.
export function linkedRoutineRuns(owner) {
    const links = owner?.routine_runs
        ?? (owner?.routine_cids || []).map(routine_cid => ({ routine_cid, params: null }));
    return links.filter(l => l.routine_cid).map(l => routineRun(l.routine_cid, l.params));
}

// Everything a watch runs: its watch-default routines plus any per-source run
// routines (the Do-grid per-row Run). De-duped by routine AND value — one Do
// schedule running "Cool To" at 67 in the morning and at 72 at noon runs it
// twice, and collapsing those to one would name a value half the schedule does
// not use.
export function watchRoutineRuns(watch) {
    const runs = new Map();   // runKey → run
    const add  = (run) => { if (!runs.has(run.key)) runs.set(run.key, run); };
    for (const r of linkedRoutineRuns(watch)) add(r);
    for (const s of (watch.sources || [])) {
        for (const r of (s.run || [])) {
            if (r.kind === 'routine' && r.action_cid) add(routineRun(r.action_cid, r.params));
        }
    }
    return [...runs.values()];
}

// The routine_cids a watch runs — the identity view of watchRoutineRuns, for the
// reachability questions ("does this watch touch that service?") where the value
// is beside the point. Derived rather than walked a second time: two traversals
// of the same wiring are two chances to disagree about what a watch runs.
export function watchRoutineCids(watch) {
    return [...new Set(watchRoutineRuns(watch).map(r => r.routine_cid))];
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

// The unit a temperature is shown in, per the user's setting. One expression so
// a label and the numbers beside it can never disagree.
export function tempUnitLabel(settings) {
    return settings?.temperature === 'F' ? '°F' : '°C';
}

// A Celsius number (what the server and device speak) in the user's unit.
// Bounds, not just readings: a setpoint's limits arrive in Celsius, and an input
// offering 16–32 to someone typing 72 is worse than offering no limits at all.
export function toDisplayTemp(celsius, settings) {
    if (celsius == null) return null;
    return settings?.temperature === 'F' ? (celsius * 9 / 5) + 32 : celsius;
}

/**
 * The inverse — a number the user typed, in Celsius.
 *
 * ★★ THE PAIR IS THE WHOLE RULE, and only one half of it existed. Every surface
 * converted Celsius OUT for display and nothing converted the answer back, so a
 * setpoint typed as 71 was stored and sent as the number 71 — read by a Matter
 * thermostat as 0.71 °C, refused, and never reported as a failure. Anything that
 * READS a temperature with toDisplayTemp must WRITE it back through here.
 *
 * ⚠ NOT ROUNDED. 71 °F is 21.67 °C and the rounding belongs to the wire, where
 * ValueResolver.toWire does it against the attribute's own multiplier; rounding
 * to a whole °C here would move a whole-degree °F setpoint by nearly two.
 */
export function fromDisplayTemp(value, settings) {
    if (value == null || value === '') return null;
    const val = parseFloat(value);
    if (isNaN(val)) return null;
    return settings?.temperature === 'F' ? (val - 32) * 5 / 9 : val;
}

// Inverse of formatAttributeValue — a display-unit string back in the units the
// system itself stores and speaks (Celsius for a temperature, the plain number
// otherwise). NOT the protocol's encoding: the hundredths a Matter setpoint
// travels in are applied by ValueResolver.toWire on the server, because that
// scaling is Matter's and has no business in a client.
export function parseAttributeValue(displayValue, type, settings) {
    if (type === 'temperature') {
        const celsius = fromDisplayTemp(displayValue, settings);
        return celsius == null ? displayValue : celsius;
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
//   • deviceLabel(device) → name override, else product/vendor identity, else
//                           the generic marker; group/kit: its own name. The
//                           service count does NOT enter into it — see the ⚠ on
//                           deviceLabel for why it used to.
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
 * ★ A PROTOCOL-PROVIDED NAME RIDES IN PARENTHESES after the type, never instead
 * of it: "Annunciator (Kitchen Speaker)". It is a name the user already gave the
 * same hardware somewhere else (the Pi's audio device card), so it distinguishes
 * two otherwise identical services by something they chose — where resolveLabel
 * would otherwise fall through to an ordinal derived from a cid hash. Two
 * speakers on one machine share a type and have no location, which is exactly
 * the case that produced "Annunciator 1" and "Annunciator 2".
 *
 * The user's own name still wins outright: once they name the service, that IS
 * the service, and appending the borrowed name would only argue with them.
 *
 * ★ A SERVICE NOBODY HAS NAMED NOW HAS A STORED NAME ANYWAY — the server writes
 * the line below into device_service.name and marks it "·" (shared/Utils.js).
 * That marked text is shown AS IT IS, marker included, exactly as a watch card
 * shows its derived name: the glyph is how a user tells a name the system wrote
 * from one they typed, which is the entire reason the names are stored.
 *
 * The computation stays as the fallback rather than becoming dead code. A row
 * reaches here unnamed in two ordinary cases — a service created since the last
 * sweep, and one whose endpoint was not indexed when the sweep ran — and in both
 * a card should read normally instead of blank.
 *
 * @param {object} svc - service object (from DEVICE_GET_ALL services array)
 * @returns {string}
 */
export function serviceLabel(svc) {
    if (svc?.name) return svc.name;

    const type = (svc?.endpoint_type_name && formatPascalCase(svc.endpoint_type_name)) || 'Service';
    return svc?.provided_name ? `${type} (${svc.provided_name})` : type;
}

/**
 * Comparator for anything listed by the name a user reads.
 *
 * ⚠ SORTS ON THE TEXT, NOT THE MARKER. "·" sorts ahead of every letter, so a
 * raw localeCompare clumps every auto-named row at the top of the list — and
 * once services name themselves that is most of the device list, alphabetical
 * in name only.
 */
export function compareLabels(a, b) {
    return stripAutoName(a).localeCompare(stripAutoName(b), undefined, { sensitivity: 'base' });
}

// The unit a value is SHOWN in — '%' for either percent flavour, the user's own
// temperature scale for a setpoint, otherwise whatever the descriptor names.
// It belongs to the label and appears there once: a wheel that repeats it under
// itself is saying "%" twice about the same number.
export function argUnit(arg, settings) {
    if (arg.input_type === 'percent100ths' || arg.input_type === 'percent') return '%';
    if (arg.type === 'temperature') return tempUnitLabel(settings);
    return arg.unit ?? '';
}

/**
 * The title over an argument's input, unit and all.
 *
 * Exported because the "?" mark splits the pair apart: the label sits above the
 * whole row and the input beside the mark, so the two are rendered by different
 * components and only one of them holds the descriptor.
 *
 * ⚠ THE MARKED CASE IS THE MANDATORY ONE, not the optional one. It used to be
 * the other way round, and it read as a warning about the wrong fields: every
 * argument an annunciator's Play takes is optional, so four of five carried
 * "(optional)" while saying nothing the user could act on. The one fact worth a
 * word is which field is holding Save down — `is_optional` is exactly what the
 * editor's canSave loop tests, so this marks that same field and nothing else.
 *
 * @param override — caller-supplied text in place of the argument's own name
 */
export function argLabel(arg, t, settings, override, value = undefined) {
    if (!arg) return '';
    // The descriptor's `name` is the protocol's identifier ('OccupiedCoolingSetpoint',
    // 'LockState') — the thing to look it up BY, never the thing to show. Spaced
    // once here so every control built from a descriptor reads the same way.
    //
    // `arg.label` is the adapter's own wording for the field, when the protocol
    // name is not the whole story (ProtocolAdapter.getArgLabel). It replaces the
    // spaced name and nothing else: the required marker and the unit still
    // apply, because they are facts about the argument rather than its name.
    const shown = arg.label || formatPascalCase(arg.name);
    const base  = override ?? (arg.is_optional ? shown : `${shown} ${t('common.required')}`);
    const unit  = argUnit(arg, settings);
    const text  = unit ? `${base} (${unit})` : base;

    // ★ A SLIDER'S VALUE BELONGS IN ITS LABEL. The handle's position is an
    // estimate — nobody reads 73 off a thumb — and putting the number beside the
    // track costs the slider the width that makes it worth having. This is the
    // arrangement the alert editor has always used for the same volume.
    //
    // ⚠ ONLY WHEN THE USER HAS ACTUALLY CHOSEN. An untouched slider rests on
    // what would happen anyway, and printing that number would report a default
    // back as a decision. No number means nothing chosen.
    const readout = sliderReadout(arg, value);
    return readout == null ? text : `${text} — ${readout}`;
}

/**
 * Is this argument rendered as a slider rather than a wheel or a box?
 *
 * A percent is a MAGNITUDE — volume, brightness — set by feel and never by
 * reaching for an exact number. Everything else bounded (a Repeat of 0–10, a
 * setpoint) is an exact quantity, where naming the value is the point.
 *
 * percent100ths is excluded by the same rule read the other way: its two
 * decimals are the whole reason it exists, and a slider cannot express them.
 */
export function isSliderArg(arg) {
    return arg?.input_type === 'percent';
}

/** The number to print beside a slider's label, or null when none is chosen. */
function sliderReadout(arg, value) {
    if (!isSliderArg(arg)) return null;
    return typeof value === 'number' ? value : null;
}

/**
 * Is this SERVICE reachable right now?
 *
 * Two independent facts, and a service needs both: its device has to answer
 * (`device.status`), and the service itself has to be there (`svc.available`).
 * The second is what a Pi speaker needs — the host is the process serving this
 * page and can never be offline, while the USB speaker it presents as a service
 * can be unplugged, and before this the card cheerfully read "online" for a
 * speaker with nothing connected to it.
 *
 * ⚠ ABSENT MEANS AVAILABLE. Every protocol but Local omits `available`, and an
 * older server omits it entirely; `!== false` is what keeps those reading as
 * online instead of silently darkening every card in the house.
 *
 * ⚠ NOT THE SAME QUESTION AS `enabled`. A service the user has taken out of
 * service is not unreachable — it is switched off on purpose, and the card says
 * so in its own way. Reachability only.
 *
 * @param {object} device - device POJO (needs status)
 * @param {object} svc    - service POJO (needs available)
 * @returns {boolean}
 */
export function serviceOnline(device, svc) {
    // A container member carries its OWN device status, because the card is a
    // rollup of several different devices rather than services of one.
    const deviceOnline = svc?.status != null ? svc.status === 1 : device?.status === 1;
    return deviceOnline && svc?.available !== false;
}

/**
 * May this routine action be marked "Don't wait"?
 *
 * ★ THE CLIENT HALF OF Routine._runsInParallel, and it must agree with it. The
 * server enforces the same two exclusions independently — a stale client or a
 * direct API write can store a flag the editor would never have offered — so
 * this exists to stop the editor OFFERING a promise the executor will refuse,
 * not to enforce anything.
 *
 * Two things can never run beside the next line:
 *
 *   · a `delay` — its whole meaning is "the next step starts later", which is a
 *     claim about the following line that a line running alongside it has no
 *     standing to make. A parallel delay would sleep and do nothing.
 *   · anything aimed at a NOISEMAKER — one output has one queue, so plays are
 *     serialised whatever the flag says. Marking it would not buy concurrency,
 *     only an ambiguous order that looks like a promise.
 *
 * A GROUP counts as a noisemaker when ANY member sounds: a mixed group still
 * ends up behind a speaker's queue.
 *
 * ⚠ AN UNRESOLVABLE TARGET IS ALLOWED, not refused. A target still loading, or
 * belonging to a device this client has not been sent, must not silently lose a
 * flag the user already set — and the executor is the one that actually decides.
 *
 * @param {object} action  - { action_type, target_cid }
 * @param {object[]} devices - device POJOs (groups included, via is_group)
 * @returns {boolean}
 */
export function canRunInParallel(action, devices) {
    if (!action?.action_type) return false;
    if (action.action_type === 'delay') return false;

    // ⚠ A TELL SOMEONE STEP THAT SOUNDS IS AIMED AT A NOISEMAKER TOO, and it
    // does not say so through target_cid — the speaker rides in params, so the
    // cid check below cannot see it (Routine._executeNotify explains why it must
    // not). Same rule, asked of the channels: one output has one queue, so the
    // flag would buy no concurrency and only an ambiguous order.
    if (action.action_type === 'notify') {
        // The draft carries `channels`; a stored row carries them inside params.
        let channels = action.channels;
        if (!channels && typeof action.params === 'string') {
            try { channels = JSON.parse(action.params).channels; } catch { channels = null; }
        }
        return !usesSpeaker(channels ?? action.params?.channels);
    }

    const target_cid = action.target_cid;
    if (!target_cid) return true;

    for (const d of (devices || [])) {
        // A group's device_cid IS the target a group action stores, and its
        // `services` are the members' own POJOs — so both cases read the same
        // is_annunciator field off the same shape.
        if (d.is_group && d.device_cid === target_cid) {
            return !(d.services || []).some(s => s.is_annunciator);
        }
        for (const s of (d.services || [])) {
            // The action stores a CLUSTER cid; the service carries its endpoint.
            if (s.endpoint_cid && target_cid.startsWith(s.endpoint_cid + '.')) {
                return !s.is_annunciator;
            }
        }
    }
    return true;
}

/**
 * Should THIS card say "Offline", or has something above it already?
 *
 * ★ A standalone card has no header above it — it IS the device, or it is a
 * group/kit member drawing its own chrome — so it always speaks. An embedded
 * leaf sits under a device header that already carries the device's state, and
 * repeating "Offline" on every service row of a dark device was noise, which is
 * why the line used to be standalone-only outright.
 *
 * What changed is that a service can now be dark while its device is NOT: an
 * unplugged USB speaker on a host that, being the server process itself, cannot
 * be offline. The header is telling the truth and still says nothing about it,
 * so the leaf has to.
 *
 * ⚠ `deviceOnline` DEFAULTS TO FALSE — silence. Every caller that does not pass
 * it keeps exactly the behaviour it had, so no card in the app gains a line it
 * did not have before.
 *
 * @param {boolean} online       is this SERVICE reachable (see serviceOnline)
 * @param {boolean} deviceOnline is the device behind it reachable
 * @param {boolean} standalone   does this card draw its own device chrome
 * @returns {boolean}
 */
export function announceOffline(online, deviceOnline = false, standalone = false) {
    if (online) return false;
    return standalone ? true : !!deviceOnline;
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
// is_identity, earns_control, is_telemetry, display_in_ui, value_category).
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
 * Can this attribute's commands put it in more than one state?
 *
 * ⚠ AN UNKNOWN ANSWER IS YES. state_commands is derived only for a service's
 * PRIMARY cluster, so a type with no primary_cluster_id seeded carries none at
 * all — and reading that absence as "one-directional" would silently strip the
 * power button off every such service. Only a list that is PRESENT and lands
 * everywhere on the same value is a real one-way street.
 */
function canReachTwoStates(attr) {
    if (!attr?.state_commands) return true;                       // not derived — unchanged behaviour
    return new Set(attr.state_commands.map(c => c.state_value)).size > 1;
}

/**
 * Pick the on/off-style toggle control attribute: user-interactive with a
 * mapped boolean value (OnOff today — but by facet, so a future protocol's
 * equivalent needs only its catalog flags). Replaces system_name === 'OnOff'
 * matching on the device card and service page.
 *
 * ⚠ A TOGGLE MUST BE ABLE TO GO BOTH WAYS. The facets say what the attribute
 * IS, not what can be done to it, and those are different questions for an
 * annunciator: a YoLink SpeakerHub has a perfectly good OnOff attribute and no
 * stop — YoLink documents none — so its commands all land on True. Rendering a
 * power switch from the facets alone gave it one that turned it on and then
 * threw "unsupported command Off" on the press that should have turned it off.
 *
 * The command catalog already knows this and is already feature-filtered; it
 * just was not being asked. A service that fails the test falls through to
 * pickStateCommandAttr, which offers the commands it actually has.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickToggleAttr(primary_attrs) {
    return (primary_attrs || []).find(a =>
        a.earns_control && a.type === 'boolean' && a.value_category === 'mapped'
        && canReachTwoStates(a))
        ?? null;
}

/**
 * Pick the state-command control attribute: one whose state is reached by
 * COMMAND rather than by writing a value (LockState via LockDoor/UnlockDoor).
 * The server derives state_commands from the command catalog, so any cluster
 * seeded the same way gets the control — nothing here knows what a lock is.
 *
 * Yields to pickToggleAttr on purpose. An OnOff cluster also declares static
 * state commands (On → 'True', Off → 'False'), so without this a light would
 * grow a second, redundant control beside its power button. A service gets ONE
 * primary control: the toggle where there is one, this where there isn't.
 *
 * Gated on is_primary — the headline state the service is ABOUT — and
 * deliberately not on earns_control. That facet says which attribute deserves a
 * widget; whether a state can be COMMANDED is a different question, answered by
 * the command catalog. (Its source flag, attribute_dict.user_interactive, answers
 * a third thing entirely — see _ATTR_FLAG_MEANING in command/Catalog.js.)
 *
 * ⚠ ONE STATE IS ENOUGH. This asked for more than one, from the lock that
 * introduced it — a lock has two. Then the server started collapsing commands
 * that reach the SAME state into one button, and the SpeakerHub, whose On and
 * Play both just sound it, went from two buttons to one to none at all. A
 * service with a single reachable state still has something a person can do to
 * it; it is the EMPTY list, not the short one, that means there is no control.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickStateCommandAttr(primary_attrs) {
    if (pickToggleAttr(primary_attrs)) return null;
    return (primary_attrs || []).find(a =>
        a.is_primary && a.state_commands?.length > 0)
        ?? null;
}

/**
 * Is a state button still pressable when the service ALREADY reads the state
 * that button produces?
 *
 * Normally no: "Lock" on a locked door has nothing left to do, and
 * processClusterCommand would short-circuit it as already_in_state anyway. A
 * REPEATABLE command is the exception, and its whole meaning is do-it-again —
 * Play at a sounding speaker is a second sound, which is why
 * cluster_command_dict.is_repeatable exists (migration 2016) and why the server
 * stopped short-circuiting on it.
 *
 * ★ The control has to ask the same question the command path asks, or the two
 * disagree in the user's favour exactly never. A SpeakerHub has ONE state and
 * no Stop, so while it sounded, its only button was disabled: the one device
 * the design cannot give a Stop could not be re-sounded either.
 *
 * @param {{is_repeatable?:boolean}} State_Command_ - a state_commands entry
 * @param {boolean} is_current - the service already reads this command's state
 * @returns {boolean}
 */
export function stateCommandPressable(State_Command_, is_current) {
    return !is_current || !!State_Command_?.is_repeatable;
}

/**
 * The word for a protocol command — "Lock", not 'LockDoor'.
 *
 * A command name is an identifier. It is not a phrase to show a person in any
 * language, so the word comes from i18n keyed by the command name, and a command
 * with no key falls back to its spaced name: a newly seeded cluster reads "Open
 * Valve" rather than 'OpenValve' while it waits for a better word — unlabelled,
 * never unreadable.
 *
 * Lives here because the lock's BUTTONS and a routine's "?=Unlock" must say the
 * same word. It was a local function on the device page until the routine
 * parameter needed it; two copies would have drifted the first time a command
 * earned a better word.
 *
 * ★ THE SERVICE TYPE MAY OVERRIDE THE WORD, and it is the same override shape
 * the STATE words already use: cluster_adapter_dict lets an Annunciator call
 * cluster 6's boolean Sounding/Silent instead of On/Off, and this lets the
 * commands that reach those states read Start/Stop instead of On/Off. Without
 * it a speaker's state says "Sounding" while its own buttons say "On" — the
 * same service disagreeing with itself. `command.<Type>.<Name>` wins, plain
 * `command.<Name>` is the fallback, so a type that has nothing to say about a
 * command gets today's word and nothing has to be listed twice.
 *
 * ⚠ A TYPE RENAMES A COMMAND, IT NEVER REDEFINES ONE. Off still stops, whatever
 * the word on it — the wire name is what travels, and this touches only the
 * label. (Same rule as the state overrides: see cluster_adapter_dict.)
 *
 * @param {string}   command_name
 * @param {Function} t - the i18n lookup, which returns the key when unmapped
 * @param {string}   [type_name] - the service's endpoint type ('Annunciator')
 * @returns {string}
 */
export function commandLabel(command_name, t, type_name) {
    if (!command_name) return '';
    if (type_name) {
        const typed = `command.${type_name}.${command_name}`;
        const label = t(typed);
        if (label !== typed) return label;
    }
    const key   = `command.${command_name}`;
    const label = t(key);
    return label === key ? formatPascalCase(command_name) : label;
}

/**
 * Does this argument apply, given what the other arguments currently say?
 *
 * A command's argument list is STATIC — `cluster_command_arg_dict` says what the
 * command can take — but some arguments only mean something for certain values
 * of another one. An annunciator's Play declares both Duration and Repeat, and
 * Duration is meaningless unless the chosen Sound is one that loops. The adapter
 * states that rule (ProtocolAdapter.getArgApplies) and ships it on the
 * descriptor as `applies_when`; this evaluates it. Nothing here knows what
 * Duration or looping are, which is the point — the rule travels with the data.
 *
 * ⚠ UNSET IS A VALUE, not an absence. Play with no Sound still sounds — it plays
 * the server's default — so "does Duration apply when Sound is blank" has a real
 * answer that only the adapter can give. Blank normalizes to `null` and is
 * tested for membership like any other value, never treated as "condition not
 * yet met".
 *
 * ⚠ BOTH CALLERS MUST AGREE. The routine editor uses this to decide what to
 * SHOW, and its save path uses it again to decide what to STORE — an argument
 * the user never saw must not be written from a value they set before changing
 * the sound. One predicate, asked twice.
 *
 * @param {object} arg    — descriptor, possibly carrying `applies_when`
 * @param {object} values — current values by argument name
 * @returns {boolean}
 */
export function argApplies(arg, values = {}) {
    const Rule_ = arg?.applies_when;
    if (!Rule_?.arg || !Array.isArray(Rule_.values)) return true;
    const current = values[Rule_.arg];
    return Rule_.values.includes(current === undefined ? null : current);
}

/**
 * A caller's answer to a routine's "?", as a person should read it.
 *
 * The answer is stored as the thing the DEVICE needs: a number for a setpoint, a
 * command name for a lock. A number is already readable; 'UnlockDoor' is not,
 * and a name reading "Front Door — ?=UnlockDoor" puts an identifier in front of
 * a person exactly where the buttons stopped doing so.
 *
 * Every string answer goes through the command rule, not just the ones that came
 * from a command: a protocol string is an identifier whichever column it was
 * read from, and the fallback (spaced words) is what this UI does with every
 * other identifier it shows. Numbers pass through untouched.
 *
 * ⚠ A NUMBER IS NOT ALWAYS READABLE AS STORED. The answer is kept in the units
 * the SYSTEM speaks, which for a temperature is Celsius — so a caller who typed
 * 71 °F would read its own answer back as "?=21.67" unless the kind of value is
 * known here. `param_type` rides on the routine record for exactly this, and the
 * unit is printed because a bare 71 beside a 21.7 elsewhere is worse than either.
 *
 * @param {*}        value
 * @param {Function} t
 * @param {object}   [settings] - the user's, for the temperature unit
 * @param {string}   [type]     - the answer's attribute type ('temperature')
 * @returns {*} the value to print
 */
export function paramValueLabel(value, t, settings, type) {
    if (typeof value === 'string') return commandLabel(value, t);
    if (type === 'temperature' && typeof value === 'number') {
        return `${Math.round(toDisplayTemp(value, settings))}${tempUnitLabel(settings)}`;
    }
    return value;
}

/**
 * Pick the level/slider control attribute: control-earning ranged numeric
 * (CurrentLevel today). Replaces system_name === 'CurrentLevel' matching.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null}
 */
export function pickLevelAttr(primary_attrs) {
    return (primary_attrs || []).find(a =>
        a.earns_control && a.value_category === 'numeric'
        && a.min_value != null && a.max_value != null)
        ?? null;
}

/**
 * What a service can do with COLOUR, or null if it cannot do any.
 *
 * ★ THE CAPABILITY IS THE DEVICE'S OWN ANSWER, NOT ITS TYPE'S. ColorControl's
 * ColorCapabilities attribute is a bitmap of the three ways a lamp can be told
 * a colour — hue/saturation, CIE xy, and colour temperature — and it carries
 * exactly the same bits as the cluster's FeatureMap, which is what the server
 * filters commands by. A bulb that reports 25 (HueSaturation | XY |
 * ColorTemperature) is saying which controls it will honour, and a
 * colour-temperature-only lamp says so by leaving the hue bit clear.
 *
 * This is why no endpoint type is consulted. An ExtendedColorLight, a
 * ColorTemperatureLight and a kit stitched out of either arrive here as the
 * same question — what does this thing accept — and a kit has no type to ask.
 *
 * ⚠ COLOURMODE SAYS WHICH READING IS TRUE RIGHT NOW. A bulb in colour
 * temperature mode still REPORTS a hue and a saturation, and they are whatever
 * they were last set to. The live bulb reads hue 0 / sat 0 while glowing warm
 * white at 2959 K — paint the swatch from those and it is black. `authority`
 * is that answer; a caller showing a current colour must honour it.
 *
 * Kelvin, not mireds: attribute_dict marks the temperature attributes
 * conversion_type 'color_temp', so every value below has already been turned at
 * the server door.
 *
 * ★★ AND THE LIMITS ARE SORTED HERE, ONCE. They arrive named
 * ColorTempPhysicalMinMireds and …MaxMireds, and MIN MIREDS IS THE COOL END,
 * because mireds run inversely to Kelvin — the live bulb's "min" holds 6494 K
 * and its "max" holds 2500 K. Every caller that read them by name would get it
 * backwards, so no caller is given the chance: warm_k and cool_k below are
 * true to their names.
 *
 * @param {object[]} primary_attrs
 * @returns {object|null} { cluster_cid, can_ct, can_hs, can_xy, authority,
 *                          kelvin, warm_k, cool_k, hue, saturation, x, y }
 */
export function pickColorControl(primary_attrs) {
    const Attrs = (primary_attrs || []).filter(a => a.cluster_system_name === 'ColorControl');
    if (Attrs.length === 0) return null;

    const by_name = name => Attrs.find(a => a.system_name === name) ?? null;
    const value   = name => by_name(name)?.value ?? null;

    // The bitmap resolves to a comma-separated list of the dictionary's own bit
    // names, so the test is against the catalog's vocabulary rather than a mask
    // literal repeated on the client.
    const Capabilities = by_name('ColorCapabilities');
    if (!Capabilities) return null;
    const bits = String(Capabilities.display_value ?? '').split(',').map(s => s.trim());

    // Named for what they ARE once sorted, never for the attribute they came
    // from — see the note above.
    const { warm, cool } = kelvinRange(
        value('ColorTempPhysicalMinMireds'), value('ColorTempPhysicalMaxMireds'));

    return {
        cluster_cid: Capabilities.cluster_cid,
        can_ct:      bits.includes('ColorTemperature'),
        can_hs:      bits.includes('HueSaturation'),
        can_xy:      bits.includes('XY'),
        // ColorMode resolves to its enum name; the three are the three ways in.
        authority:   value('ColorMode'),
        kelvin:      value('ColorTemperatureMireds'),
        warm_k:      warm,
        cool_k:      cool,
        hue:         value('CurrentHue'),
        saturation:  value('CurrentSaturation'),
        x:           value('CurrentX'),
        y:           value('CurrentY'),
    };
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

/** The vendor-supplied identity for a device ("Eve Energy") — see shared/Utils.js. */
function _productIdentity(device) {
    return productIdentity(device?.vendor_name, device?.product_name);
}

/**
 * Base display label for a device — the type/name half only (no location).
 *
 * ⚠ ONE CHAIN, NO SERVICE COUNT. Its stored name leads (auto or not — the SERVER
 * derives that name through the very rule below, so a swept row already holds
 * this answer and the card, the page hero and the rename box all read one
 * string); the product identity is the fallback for a row the sweep has not
 * reached; the generic marker is the last resort.
 *
 * A device with ONE service used to answer with THAT SERVICE'S name instead,
 * because the card was the service. That is what made a single-service device
 * unable to hold a name of its own, and it is gone — the device row carries the
 * vendor identity now (AutoName._deriveDevice) and the service carries its type,
 * so both levels have a name and the card can show the two of them.
 *
 * Groups and kits are abstract, so they keep their own typed name and their own
 * generic markers.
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
    // Matches AutoName's `fallback` for the device deriver, so the text a card
    // shows before the first sweep is the text the sweep then stores.
    return device.name || _productIdentity(device) || 'Device';
}

/**
 * Why this device can't be removed, or null if it can. Returns an i18n key so
 * the caller shows the reason and skips the confirm dialog entirely.
 *
 * ★ The confirm dialog is not a safe place to explain a refusal. Its copy is
 * "…from the fabric? This cannot be undone." — three claims that are all false
 * for a device we can't unpair, and the user has to read them and press Remove
 * before anything tells them otherwise. A device that can't be removed should
 * never reach that dialog, which is how bridged children already work.
 *
 * Two independent reasons, deliberately not merged into one flag: they have
 * different fixes (remove the bridge vs. remove it in the vendor's app) and so
 * need different sentences.
 *
 *   bridged child → the bridge owns it; it has no pairing of its own.
 *   can_remove    → the adapter says this protocol can't unpair (see
 *                   ProtocolAdapter.can_remove_node). Only an explicit false
 *                   blocks: groups and kits are synthetic rows with no node and
 *                   no protocol, and they delete through their own commands.
 *
 * @param {object} device  - device object (from DEVICE_GET_ALL)
 * @returns {string|null} i18n key for the reason, or null if removable
 */
export function removeBlockReason(device) {
    if (!device) return null;
    if (device.bridge_cid && !device.is_bridge) return 'devices.bridged_child_msg';
    if (device.node_cid && device.can_remove === false) return 'devices.vendor_paired_msg';
    return null;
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
 * ★ A SYSTEM ROUTINE IS NOT A CHOICE. The house reaches these by name — a
 * string in HealthMonitor, in SyncService, in the fault handler — and they
 * exist to report on the house, not to be composed into somebody's watch. They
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
