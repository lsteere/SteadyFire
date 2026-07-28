// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SEVERITY
// ============================================================================
// The single definition of "how bad is this" for the whole product. Browser-safe
// — no Node.js dependencies — because BOTH sides derive severity and they must
// never disagree.
//
//     severity(0-3) = the RESPONSE the user chose for whatever is wrong
//
// Two ingredients:
//
//   situation — DYNAMIC, system-derived, never authored. What is true right
//               now. One vocabulary for every entity type, so a device, a
//               watch, a routine and a subsystem all speak the same language.
//   response  — DECLARATIVE, user-authored, never system-derived. Chosen on the
//               device ("if this goes offline: Notify me") or on a subsystem,
//               and INHERITED by everything that references it.
//
// ★ There is no lookup table between them, and that is the design. Migration
// 0021 removed one: `policy[situation][importance]` was 24 cells that nobody —
// including its author — could hold in their head, two thirds of which could
// not change what the system DID, only what it looked like. What replaced it is
// the observation that only three situations can ever notify, so only those
// three are worth configuring, and the choice a user makes for them may as well
// BE the level rather than an abstraction that has to be decoded into one.
//
// If a future change wants "this situation, but louder for important devices",
// resist adding a second axis back. Ask instead whether the situation can
// notify at all; if it cannot, it wants a constant, not a knob.
//
// Severity itself is DERIVED AND NEVER STORED. There is no severity column
// anywhere, and the server must not stamp a level onto entity payloads: it
// sends situations + importance and lets the client resolve. That keeps the
// wire carrying facts instead of a rendering decision, means a policy edit or
// mode change costs a re-render rather than a rebroadcast of every entity, and
// is the only way unsaved drafts (which the server has never seen) can be
// coloured at all.
//
// What severity is NOT: log levels (INFO/WARN/ERROR) are developer diagnostics,
// and ERRORS codes are request-scoped transport failures. Neither is a
// user-facing severity and neither belongs on this scale.
// ============================================================================

// ── The scale ───────────────────────────────────────────────────────────────
// Numeric so that it is COMPARABLE. That is the whole point: a parent's level
// is MAX() of its children, which is what makes service -> device -> location
// -> home rollup fall out for free instead of needing per-surface logic.
export const LEVEL = Object.freeze({
    NOMINAL:   0,   // nothing wrong
    NOTICE:    1,   // worth knowing, not worth interrupting for
    SERIOUS:   2,   // needs a human reasonably soon
    EMERGENCY: 3,   // act now — overrides quiet hours
});

// ── Response ────────────────────────────────────────────────────────────────
// ★ WHAT A USER ACTUALLY CHOOSES, and the reason migration 0021 retired the
// severity matrix.
//
// The old model asked for an abstract "importance" (benign / non_critical /
// critical) and then translated it, per situation, through a 24-cell table. Two
// steps, and nobody could hold the second one in their head. A response is the
// SAME choice with the translation removed: the user says what should happen,
// in the words they would use to say it, and that IS the level.
//
//     Ignore       don't even colour it
//     Just show it visible in the UI, tells nobody
//     Notify me    raises an alert
//     Wake me      raises an alert that overrides quiet hours
//
// One-to-one with LEVEL by construction. Keep it that way: the moment a
// response needs a lookup to become a level, the matrix is back.
export const RESPONSE = Object.freeze({
    IGNORE: 'ignore',
    SHOW:   'show',
    NOTIFY: 'notify',
    WAKE:   'wake',
});

/** response -> level. The whole translation layer, deliberately trivial. */
const _RESPONSE_LEVEL = Object.freeze({
    [RESPONSE.IGNORE]: LEVEL.NOMINAL,
    [RESPONSE.SHOW]:   LEVEL.NOTICE,
    [RESPONSE.NOTIFY]: LEVEL.SERIOUS,
    [RESPONSE.WAKE]:   LEVEL.EMERGENCY,
});

// Matches the node.importance column default. An unreadable or missing value
// resolves here rather than to 0 — losing a setting must make the system
// noisier, never silently dark.
export const DEFAULT_RESPONSE = RESPONSE.NOTIFY;

/**
 * The level a response carries. Unknown values fall back to the default rather
 * than to 0, for the reason above.
 *
 * @param {string} response - a RESPONSE value
 * @returns {number} a LEVEL
 */
export function levelOfResponse(response) {
    return _RESPONSE_LEVEL[response] ?? _RESPONSE_LEVEL[DEFAULT_RESPONSE];
}

// ── Fixed levels for display-only situations ────────────────────────────────
// ★ These five can only ever TINT something. Verified before 0021 was written:
// only node.offline, subsystem.down and system.fault reach Notification at all.
//
// So they get no setting, and that is the point rather than an omission. "How
// loudly should a routine that points at a deleted device be coloured?" is a
// question with no answer — the repair is to fix the routine, not to tune it.
// Offering a knob for it was what made the old matrix feel arbitrary: two
// thirds of its cells could not change what the system DID, only what it looked
// like, and a user cannot reason about a preference that has no consequence.
//
// A constant belongs next to the code that renders it, not in a table.
const _DISPLAY_LEVEL = Object.freeze({
    // Points at something DELETED — a real repair is needed, and it will never
    // fix itself. The most serious of the display-only set.
    'record.dangling':          LEVEL.SERIOUS,
    // Live but does nothing. Worth surfacing; not worth interrupting for.
    'record.not_configured':    LEVEL.NOTICE,
    // References something merely OFFLINE — transient, and the device it
    // depends on is already reporting its own state at its own response.
    'target.unavailable':       LEVEL.NOTICE,
    // Failing probes but not yet declared down (HealthMonitor debounce).
    'subsystem.degraded':       LEVEL.NOTICE,
    // Deliberately not set up (Matter disabled, no Bluetooth). Not a problem,
    // and this is what stops an opted-out protocol alarming forever.
    'subsystem.not_configured': LEVEL.NOMINAL,
});

// ── Situations ──────────────────────────────────────────────────────────────
// The complete vocabulary. Keys are namespaced by subject and are a PERSISTED
// DATA CONTRACT (system_response rows and alert system_keys are named from
// them), so they are declared exactly once — here — and never written as string
// literals elsewhere.
//
// A situation is declared here only once it can actually be DETECTED — a
// declared-but-undetectable key is a policy row nothing will ever match and a
// promise the UI cannot keep.
//
// ★ Every situation below is one the SYSTEM observes about ITSELF: a device that
// stopped answering, a record pointing at something deleted, a subsystem that is
// down, the server failing at something it cannot retry. None of them can be
// expressed as a watch, because none of them has a device event to watch — that
// is precisely why they live here.
//
// The four `condition.*` keys (leak, smoke, CO, freeze) were REMOVED in
// migration 0020. They were the opposite case: things the world does, reported
// by a device, which a watch expresses directly and better. See the header note
// in that migration before re-adding anything of that shape.
export const SITUATIONS = Object.freeze({
    // Device
    NODE_OFFLINE:             'node.offline',

    // Watch / routine
    TARGET_UNAVAILABLE:       'target.unavailable',      // references something offline — BLIND
    // Covers BOTH ways a record can do nothing: structurally empty (no sources,
    // nothing to run, no actions) and inert (complete, but every part switched
    // off individually). These were two keys until migration 0019; they carried
    // identical levels at every importance, because to whoever tunes this table
    // they ask the same question — how bad is a record that is live and has no
    // effect. The DISTINCTION survives where it is useful, in the reason line
    // the card shows (watch.inert_sources vs watch.broken_no_source): one
    // tunable, several explanations.
    RECORD_NOT_CONFIGURED:    'record.not_configured',   // live, but does nothing
    RECORD_DANGLING:          'record.dangling',         // references something DELETED

    // Infrastructure
    SUBSYSTEM_DEGRADED:       'subsystem.degraded',
    SUBSYSTEM_DOWN:           'subsystem.down',
    SUBSYSTEM_NOT_CONFIGURED: 'subsystem.not_configured',

    // The server itself failed at something it cannot retry its way out of.
    // Raised ONLY by an explicit Notification.fireFault() call — never by
    // logging. A log level says how loud a line is in the developer's log; it
    // says nothing about whether a person needs to be told, and wiring the two
    // together is what made every ERROR line email the admins.
    SYSTEM_FAULT:             'system.fault',
});

/**
 * The only situations whose level a user configures — and, not coincidentally,
 * the only three that can reach Notification at all. Everything else is
 * display-only and carries a fixed level (see _DISPLAY_LEVEL above).
 *
 * ★ These two facts are the same fact, and keeping them the same is the rule
 * that stops the matrix growing back: a setting exists exactly where a choice
 * changes what the system DOES. If a new situation can notify, it belongs here
 * and needs a home in the settings UI. If it cannot, it gets a constant.
 */
export const CONFIGURABLE_SITUATIONS = new Set([
    SITUATIONS.NODE_OFFLINE,      // from the device's own response
    SITUATIONS.SUBSYSTEM_DOWN,    // from system_response[subsystem]
    SITUATIONS.SYSTEM_FAULT,      // from system_response.server_fault
]);

// ── Situation detection ─────────────────────────────────────────────────────

/**
 * Situations currently true of a node.
 *
 * Lives in shared rather than on the server because it is derived from `status`,
 * which every device payload already carries. Shipping a `situations` array
 * alongside `status` would put the same fact on the wire twice and invite the
 * two to disagree; shipping the raw status and deriving through one function
 * means they cannot.
 *
 * Condition situations (leak, fire, intrusion) join this list when their
 * detection rules land. Today a device reports health situations only.
 *
 * @param {object} node - anything carrying .status (1 = online)
 * @returns {string[]}
 */
export function situationsForNode(node) {
    const situations = [];
    if (node && node.status !== 1) situations.push(SITUATIONS.NODE_OFFLINE);
    return situations;
}

/**
 * Situations true of a user-authored record (a watch or a routine), from the two
 * causes that can impair one. They are computed from DIFFERENT INPUTS on purpose
 * — that separation is the whole point, and it is why they can no longer erase
 * each other (see migration 0015).
 *
 *   RECORD_DANGLING     from the STORED is_dangling flag. Deciding it needs
 *                       authority-table lookups, and it changes only when a
 *                       record is written or a target is removed, so it is
 *                       derived once at write time and persisted.
 *   TARGET_UNAVAILABLE  from the record's LIVE targets. It is an O(1) node-status
 *                       lookup, so it is recomputed on every read and never
 *                       stored. There is no flag for it to leave stale, and no
 *                       clear path for an unrelated node's recovery to trip over.
 *
 * A record can be in both at once and now reports both, which the single column
 * could not express.
 *
 * `nodesOf` is supplied by the caller because the two sides reach nodes
 * differently — the server through DeviceService's in-memory index, the client
 * through its devices list — while the CLASSIFICATION lives here so they cannot
 * disagree about what the same facts mean. It must expand a group cid to its
 * members' nodes and return [] for anything it cannot resolve.
 *
 * @param {object}   record  - { is_dangling?, dangling_cid? }
 * @param {string[]} targets - the record's live target cids (sources / actions)
 * @param {(cid: string) => {status?: number, importance?: string}[]} nodesOf
 * @returns {{situations: string[], response: string}}
 */
export function situationsForRecord(record, targets, nodesOf) {
    const situations = new Set();
    const responses  = [];

    if (record?.is_dangling === 1) situations.add(SITUATIONS.RECORD_DANGLING);

    for (const cid of targets || []) {
        for (const node of nodesOf?.(cid) || []) {
            if (node?.status === 1) continue;
            situations.add(SITUATIONS.TARGET_UNAVAILABLE);
            responses.push(node?.importance);
        }
    }

    // Both situations a record can carry are display-only, so severityOf never
    // reads this response. It is still returned because callers surface the
    // inherited value in the reason line ("cannot reach Water Main Valve"), and
    // because a future configurable record situation would need it.
    return { situations: [...situations], response: inheritResponse(responses) };
}

// ── Value comparison ────────────────────────────────────────────────────────
// Retained after migration 0020 removed condition detection: this vocabulary is
// what WATCH SOURCES compare with (Watch._checkCondition delegates here), and it
// is the reason a user who has learned what `gte` means on a watch never meets a
// second, subtly different comparison language anywhere else in the product.

/**
 * The one comparison vocabulary. Mirrored by the CHECK constraint on
 * watch_source.comparison_operator.
 */
export const COMPARISON_OPERATORS = new Set([
    'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'outside',
]);

/**
 * Compare one value against a rule's condition.
 *
 * Deliberately the same operator vocabulary as watch_source, because a user who
 * has learned what `gte` means on a watch must not meet a second, subtly
 * different comparison language here.
 *
 * @param {{comparison_operator?:string, internal_value?:*, threshold_value?:*}} rule
 * @param {*} value
 * @returns {boolean}
 */
export function matchesCondition(rule, value) {
    if (value === null || value === undefined) return false;

    const op = rule.comparison_operator ?? 'eq';
    if (op === 'eq') return String(value) === String(rule.internal_value);
    if (op === 'ne') return String(value) !== String(rule.internal_value);

    const v  = parseFloat(value);
    const lo = parseFloat(rule.internal_value);
    if (Number.isNaN(v) || Number.isNaN(lo)) return false;

    switch (op) {
        case 'gt':  return v >  lo;
        case 'gte': return v >= lo;
        case 'lt':  return v <  lo;
        case 'lte': return v <= lo;
        case 'between': {
            const hi = parseFloat(rule.threshold_value);
            return v >= lo && v <= hi;
        }
        case 'outside': {
            const hi = parseFloat(rule.threshold_value);
            return v < lo || v > hi;
        }
        default: return false;   // unknown operator matches nothing, never everything
    }
}

// ── Response resolution ─────────────────────────────────────────────────────

/**
 * Resolve the response that applies to a node right now.
 *
 * Every read goes through here rather than touching node.importance directly.
 * Today the body is a passthrough; mode_cid and overrides are accepted and
 * ignored on purpose. Per-mode response (a door sensor set to Wake me in Sleep
 * and Notify me otherwise) is a planned feature, and routing every consumer
 * through one resolver means adding it later changes THIS FUNCTION BODY and
 * nothing else. That guard is what made migration 0021 a small change instead
 * of a 150-site rewrite — it is why the indirection exists. Keep it.
 *
 * ⚠ The column is still named `importance` (see 0021: renaming it would touch
 * ~150 call sites for no user-visible gain). Its VALUES are RESPONSE values.
 *
 * @param {object}      node      - node row (or anything carrying .importance)
 * @param {string|null} mode_cid  - active mode; ignored until per-mode lands
 * @param {object|null} overrides - per-mode overrides; ignored until then
 * @returns {string} a RESPONSE value
 */
export function resolveResponse(node, mode_cid = null, overrides = null) {
    return node?.importance ?? DEFAULT_RESPONSE;
}

/**
 * The response a record INHERITS from the things it touches — the loudest
 * across its referenced devices. Nobody configures a watch or a routine
 * directly: a watch that closes the water main is as loud as the water main,
 * and retuning the valve silently re-levels everything that touches it.
 *
 * @param {string[]} responses - response of each referenced device
 * @returns {string} the loudest, or the default when nothing is referenced
 */
export function inheritResponse(responses) {
    const ORDER = [RESPONSE.IGNORE, RESPONSE.SHOW, RESPONSE.NOTIFY, RESPONSE.WAKE];
    let best = -1;
    for (const r of responses || []) {
        const rank = ORDER.indexOf(r);
        if (rank > best) best = rank;
    }
    return best === -1 ? DEFAULT_RESPONSE : ORDER[best];
}

// ── The lookup ──────────────────────────────────────────────────────────────

/** Nothing wrong. Shared frozen object so callers can compare cheaply. */
const NOMINAL = Object.freeze({ level: LEVEL.NOMINAL, situation_key: null });

/**
 * Derive severity from the situations currently true of a thing.
 *
 * Two sources, and which one applies is a property of the SITUATION, not a
 * choice the caller makes:
 *
 *   configurable  node.offline / subsystem.down / system.fault take their level
 *                 from `response` — the device's own setting, or the subsystem's
 *                 row in system_response. These are the only three that can
 *                 reach Notification, which is exactly why they are the only
 *                 three worth configuring.
 *   display-only  everything else uses its fixed level (see _DISPLAY_LEVEL).
 *
 * An entity may be in several situations at once (a watch can do nothing AND
 * point at a deleted routine); the worst wins and is reported back, because the
 * surviving situation is what the UI explains to the user.
 *
 * Unknown keys are skipped rather than thrown: this runs in the client render
 * path, where an unrecognised situation must degrade to "nothing shown" and
 * never to a blank screen.
 *
 * @param {string[]} situation_keys - situations currently true
 * @param {string}   response       - already resolved (see resolveResponse)
 * @returns {{level:number, situation_key:string|null}}
 */
export function severityOf(situation_keys, response) {
    if (!situation_keys?.length) return NOMINAL;

    let worst = NOMINAL;
    for (const situation_key of situation_keys) {
        let level;
        if (situation_key in _DISPLAY_LEVEL)          level = _DISPLAY_LEVEL[situation_key];
        else if (CONFIGURABLE_SITUATIONS.has(situation_key)) level = levelOfResponse(response);
        else continue;   // unknown key contributes nothing, never a default level
        if (level > worst.level) worst = { level, situation_key };
    }
    return worst;
}

/**
 * Roll child levels up to a parent: service -> device -> location -> home.
 * Plain MAX, which is the entire reason the scale is numeric.
 *
 * Note that importance alone never CREATES severity — with no situation active
 * everything is 0 — so a mode change re-levels only what is already wrong and
 * can never light up a healthy house.
 *
 * @param {number[]} levels
 * @returns {number}
 */
export function rollup(levels) {
    let max = LEVEL.NOMINAL;
    for (const level of levels || []) if (level > max) max = level;
    return max;
}

// ── Alert routing ───────────────────────────────────────────────────────────
// Which channels fire at which LEVEL.
//
// ★ Since migration 0021 the levels have NAMES the user chose, so this table
// has to mean what those names say or the setting lies:
//
//   1 "Just show it"  routes NOTHING. That is what makes the choice honest —
//                     a level-1 device is visible and silent, which is exactly
//                     what the words promise. _route() returns null when no
//                     channel is allowed, so this needs no special case.
//   2 "Notify me"     email + in-app, quiet hours respected.
//   3 "Wake me"       adds audio and overrides quiet hours. Audio earns its
//                     place at 3 specifically because when the network is down
//                     email cannot be delivered and the speaker is the only
//                     path left — which is why network and border_router are
//                     the subsystems seeded there.
//
// Level 0 is absent by construction — nothing to route when nothing is wrong.
//
// ★★ THIS IS A CONSTANT, NOT A SETTING, and that is the whole point.
//
// It used to be `config.severity_routing`: a level x phase x {email,audio} grid
// of checkboxes on Server Config. Ask what a user could actually DO with it and
// the answer is "make the labels above lie" — turn audio off at 3 and "speaks
// out loud" is false; turn bypass on at 2 and "quiet hours are respected" is
// false. A setting whose only power is to contradict its own description is the
// same mistake as the 24-cell matrix migration 0021 removed, and it earns the
// same answer: the promise the response makes IS the routing.
//
// So the words in RESPONSE and the rows here are one statement, and there is
// nothing to keep in sync. If a level should route differently, change what its
// response PROMISES — do not add a knob that lets the two disagree.
//
// ⚠ This is not the "which channels does this alert use" surface. That is
// `alert_action`, edited in the ordinary alert editor, and it is the ONLY place
// a user chooses channels. What survives is the intersection: an alert fires on
// the channels it declares, minus any this level does not permit. One question,
// one editor, one place to look when an alarm did not fire.
//
// Phase (offline vs recovered) is deliberately NOT a dimension. It never was in
// practice — both phases carried identical defaults — and "tell me when it
// breaks but stay quiet when it heals" is a per-alert thought, which is exactly
// what alert_action already expresses per alert.
export const LEVEL_CHANNELS = Object.freeze({
    [LEVEL.NOTICE]: Object.freeze({
        channels:           Object.freeze([]),
        bypass_quiet_hours: false,
    }),
    [LEVEL.SERIOUS]: Object.freeze({
        channels:           Object.freeze(['app_notification', 'email']),
        bypass_quiet_hours: false,
    }),
    [LEVEL.EMERGENCY]: Object.freeze({
        channels:           Object.freeze(['app_notification', 'email', 'audio']),
        bypass_quiet_hours: true,
    }),
});

/**
 * The channels a level permits, and whether it overrides quiet hours.
 *
 * @param {number} level - a LEVEL
 * @returns {{allowed: Set<string>, bypass: boolean}|null} null when the level
 *          routes nothing (0, 1, or anything unrecognised)
 */
export function channelsForLevel(level) {
    const row = LEVEL_CHANNELS[level];
    if (!row?.channels.length) return null;
    return { allowed: new Set(row.channels), bypass: row.bypass_quiet_hours };
}

// ── Boot audit ──────────────────────────────────────────────────────────────

/**
 * Verify every situation can resolve to a level.
 *
 * The old audit proved a 24-row table was complete. There is no table now, so
 * this proves the thing that replaced it: every DECLARED situation is either
 * configurable or has a fixed display level. A situation in neither set resolves
 * to nothing and would silently refuse to colour — the same class of gap, caught
 * the same way, against two small sets instead of a matrix.
 *
 * @returns {string[]} human-readable gaps; empty when complete
 */
export function auditSituations() {
    const gaps = [];
    for (const situation_key of Object.values(SITUATIONS)) {
        if (!CONFIGURABLE_SITUATIONS.has(situation_key) && !(situation_key in _DISPLAY_LEVEL)) {
            gaps.push(`${situation_key} — neither configurable nor given a display level`);
        }
    }
    return gaps;
}
