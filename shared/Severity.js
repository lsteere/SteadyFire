// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SEVERITY
// ============================================================================
// The single definition of "how bad is this" for the whole product. Browser-safe
// — no Node.js dependencies — because BOTH sides derive severity and they must
// never disagree.
//
//     severity(0-3) = POLICY[ situation ][ importance ]
//
// Two operands, deliberately different in nature:
//
//   situation  — DYNAMIC, system-derived, never authored. What is true right
//                now. One vocabulary for every entity type, so a device, a
//                watch, a routine and a subsystem all speak the same language.
//   importance — DECLARATIVE, user-authored, never system-derived. Declared
//                once on the physical device and INHERITED by everything that
//                references it (see resolveImportance). "Declarative" rather
//                than "static": a later release lets a user author a different
//                value per mode, and every value it can take is still one a
//                human chose.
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
    EMERGENCY: 3,   // act now — reserved for CONDITION situations
});

// ── Kind ────────────────────────────────────────────────────────────────────
// Level drives COLOUR; kind drives the GLYPH. A single number cannot tell
// "nothing is wrong" apart from "I cannot see", and those are different facts:
// when the system is blind its other readings are not trustworthy. Since every
// status colour is glyph-paired anyway, carrying kind costs no extra space on
// screen and makes an understated rollup legible.
export const KIND = Object.freeze({
    HEALTH:    'health',      // the system cannot do its job
    CONDITION: 'condition',   // the world is wrong (leak, fire, intrusion)
});

// ── Importance ──────────────────────────────────────────────────────────────
// Stored on node.importance. Values are historical (they began life as offline
// tiers) and are kept as-is because they read correctly as importance and every
// existing row stays valid; what users read are the i18n labels.
export const IMPORTANCE = Object.freeze({
    BENIGN:       'benign',
    NON_CRITICAL: 'non_critical',
    CRITICAL:     'critical',
});

// Matches the node.importance column default, so a row that predates the column
// or arrives without it behaves like an ordinary device rather than vanishing.
export const DEFAULT_IMPORTANCE = IMPORTANCE.NON_CRITICAL;

// ── Situations ──────────────────────────────────────────────────────────────
// The complete vocabulary. Keys are namespaced by subject and are a PERSISTED
// DATA CONTRACT (they are the primary key of severity_policy), so they are
// declared exactly once — here — and never written as string literals elsewhere.
//
// A situation is declared here only once it can actually be DETECTED — a
// declared-but-undetectable key is a policy row nothing will ever match and a
// promise the UI cannot keep. The condition keys below each ship with a seeded
// row in `condition_rule` (migration 0016) that says which attribute value
// raises them; adding another means adding its rule in the same migration.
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

    // Condition — the WORLD is wrong, not the system. The only kind that may
    // reach level 3.
    CONDITION_LEAK:           'condition.leak',
    CONDITION_SMOKE:          'condition.smoke',
    CONDITION_CO:             'condition.co',
    CONDITION_FREEZE:         'condition.freeze',
});

/** The situations whose kind is `condition` — the only ones allowed to reach 3. */
export const CONDITION_SITUATIONS = Object.freeze([
    SITUATIONS.CONDITION_LEAK,
    SITUATIONS.CONDITION_SMOKE,
    SITUATIONS.CONDITION_CO,
    SITUATIONS.CONDITION_FREEZE,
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
 * @returns {{situations: string[], importance: string}}
 */
export function situationsForRecord(record, targets, nodesOf) {
    const situations  = new Set();
    const importances = [];

    if (record?.is_dangling === 1) situations.add(SITUATIONS.RECORD_DANGLING);

    for (const cid of targets || []) {
        for (const node of nodesOf?.(cid) || []) {
            if (node?.status === 1) continue;
            situations.add(SITUATIONS.TARGET_UNAVAILABLE);
            importances.push(node?.importance);
        }
    }

    return { situations: [...situations], importance: inheritImportance(importances) };
}

// ── Condition detection ─────────────────────────────────────────────────────
// A condition is "this attribute of this kind of device currently reads this
// way". Which readings count is DATA (`condition_rule`), not code: a leak
// detector and a door sensor both report cluster 69 / attribute 0, so the rule
// is keyed by endpoint_type_id as well — without it, opening a door would raise
// a flood emergency.
//
// Like every other situation, the result is DERIVED and never stored. There is
// no "in alarm" column to set and later fail to clear: the condition is true for
// exactly as long as the attribute reads that way, so a sensor that clears
// clears the situation with it, and a server restart re-derives the same answer
// from the same state.

/**
 * The one comparison vocabulary, shared by watch sources and condition rules.
 * Mirrored by the CHECK constraint on condition_rule.comparison_operator.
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

/**
 * Condition situations currently true for one endpoint.
 *
 * @param {object} rules_by_type - { [endpoint_type_id]: rule[] } (see indexConditionRules)
 * @param {object} endpoint      - { endpoint_type_id, protocol? }
 * @param {(cluster_id:number, attribute_id:number) => *} readValue
 * @param {string|null} mode_cid - active mode; a rule with a mode_cid applies only in it
 * @returns {string[]}
 */
export function conditionSituations(rules_by_type, endpoint, readValue, mode_cid = null) {
    const rules = rules_by_type?.[endpoint?.endpoint_type_id];
    if (!rules?.length) return [];

    const situations = new Set();
    for (const rule of rules) {
        if (rule.enabled === 0) continue;
        if (rule.protocol && endpoint.protocol && rule.protocol !== endpoint.protocol) continue;
        // A rule scoped to a mode is silent in every other mode — that is what
        // makes "an open door is an intrusion, but only while we're Away"
        // expressible without a second vocabulary.
        if (rule.mode_cid && rule.mode_cid !== mode_cid) continue;

        if (matchesCondition(rule, readValue(rule.cluster_id, rule.attribute_id))) {
            situations.add(rule.situation_key);
        }
    }
    return [...situations];
}

/**
 * Index condition_rule rows by endpoint_type_id for O(1) lookup per endpoint.
 * Both sides index identically, for the same reason indexPolicy does.
 *
 * @param {object[]} rows
 * @returns {object} { [endpoint_type_id]: rule[] }
 */
export function indexConditionRules(rows) {
    const index = {};
    for (const row of rows || []) (index[row.endpoint_type_id] ??= []).push(row);
    return index;
}

// ── Policy index ────────────────────────────────────────────────────────────

/**
 * Index severity_policy rows for lookup. Both sides index identically so the
 * server and the client cannot drift into disagreeing about the same fact.
 *
 * @param {{situation_key:string, importance:string, level:number, kind:string}[]} rows
 * @returns {object} { [situation_key]: { [importance]: { level, kind } } }
 */
export function indexPolicy(rows) {
    const index = {};
    for (const row of rows || []) {
        (index[row.situation_key] ??= {})[row.importance] = {
            level: Number(row.level),
            kind:  row.kind,
        };
    }
    return index;
}

// ── Importance resolution ───────────────────────────────────────────────────

/**
 * Resolve the importance that applies to a node right now.
 *
 * Every read of importance goes through here rather than touching
 * node.importance directly. Today the body is a passthrough; the mode_cid and
 * overrides parameters are accepted and ignored on purpose. Per-mode importance
 * (a door sensor that is Critical in Sleep mode and Normal otherwise) is a
 * planned feature, and routing every consumer through one resolver now means
 * adding it later changes THIS FUNCTION BODY and nothing else — instead of
 * hunting down the dozen-plus places that would otherwise read the column raw.
 *
 * @param {object}      node      - node row (or anything carrying .importance)
 * @param {string|null} mode_cid  - active mode; ignored until per-mode lands
 * @param {object|null} overrides - per-mode overrides; ignored until then
 * @returns {string} an IMPORTANCE value
 */
export function resolveImportance(node, mode_cid = null, overrides = null) {
    return node?.importance ?? DEFAULT_IMPORTANCE;
}

/**
 * Importance a record INHERITS from the things it touches — the max across its
 * referenced devices. Nobody hand-tunes a watch or a routine: a watch that
 * closes the water main is as important as the water main, and retagging the
 * valve silently re-levels every watch, routine and alert that touches it.
 *
 * @param {string[]} importances - importance of each referenced device
 * @returns {string} the most important one, or the default when nothing is referenced
 */
export function inheritImportance(importances) {
    const ORDER = [IMPORTANCE.BENIGN, IMPORTANCE.NON_CRITICAL, IMPORTANCE.CRITICAL];
    let best = -1;
    for (const imp of importances || []) {
        const rank = ORDER.indexOf(imp);
        if (rank > best) best = rank;
    }
    return best === -1 ? DEFAULT_IMPORTANCE : ORDER[best];
}

// ── The lookup ──────────────────────────────────────────────────────────────

/** Nothing wrong. Shared frozen object so callers can compare cheaply. */
const NOMINAL = Object.freeze({ level: LEVEL.NOMINAL, kind: null, situation_key: null });

/**
 * Derive severity from the situations currently true of a thing.
 *
 * An entity may be in several situations at once (a watch can be inert AND
 * point at a deleted routine); the worst one wins and is reported back, because
 * the surviving situation is what the UI explains to the user. That
 * explainability is the payoff of deriving rather than hardcoding: a card can
 * say "Serious — this watch cannot reach Water Main Valve, which you marked
 * Critical" and make both operands tappable.
 *
 * Unknown situation keys are skipped rather than thrown: this runs in the
 * client render path, where a policy gap must degrade to "nothing shown" and
 * never to a blank screen. auditPolicy() is what surfaces such gaps, loudly,
 * at startup.
 *
 * @param {string[]} situation_keys - situations currently true
 * @param {string}   importance     - already resolved (see resolveImportance)
 * @param {object}   policy         - an indexPolicy() result
 * @returns {{level:number, kind:string|null, situation_key:string|null}}
 */
export function severityOf(situation_keys, importance, policy) {
    if (!situation_keys?.length || !policy) return NOMINAL;

    const imp = importance ?? DEFAULT_IMPORTANCE;

    let worst = NOMINAL;
    for (const situation_key of situation_keys) {
        const row = policy[situation_key]?.[imp] ?? policy[situation_key]?.[DEFAULT_IMPORTANCE];
        if (!row) continue;
        if (row.level > worst.level) worst = { level: row.level, kind: row.kind, situation_key };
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
// Which channels fire at which LEVEL. This used to be keyed by the device's
// offline tier, which conflated two questions: "how much does this device
// matter" and "how urgent is what just happened". Keyed by level it asks only
// the second, and the first is already folded in by the matrix.
//
// Level 0 is absent by construction — nothing to route when nothing is wrong.

/** Default routing, matching the behaviour the tier-keyed policy shipped with. */
export const DEFAULT_SEVERITY_ROUTING = Object.freeze({
    1: { offline: { email: true,  audio: false }, recovered: { email: false, audio: false }, bypass_quiet_hours: false },
    2: { offline: { email: true,  audio: true  }, recovered: { email: true,  audio: false }, bypass_quiet_hours: true  },
    3: { offline: { email: true,  audio: true  }, recovered: { email: true,  audio: true  }, bypass_quiet_hours: true  },
});

// How the retired tier keys map onto levels, so an existing config.json upgrades
// on first read instead of silently reverting to defaults. benign is dropped: it
// routed nothing, and it maps to level 0, which routes nothing either.
const _LEGACY_TIER_TO_LEVEL = { non_critical: 1, critical: 2 };

/**
 * Coerce a stored routing config into the level-keyed shape, accepting either
 * the current form or the retired tier-keyed one. Shared so the server (which
 * reads it) and the editor (which reads and writes it) cannot disagree about
 * what a half-migrated config means.
 *
 * @param {object|null} raw - config.severity_routing, or a legacy offline_policy
 * @returns {object} { 1|2|3: { offline:{email,audio}, recovered:{email,audio}, bypass_quiet_hours } }
 */
export function normalizeSeverityRouting(raw) {
    const legacy = raw && Object.keys(raw).some(k => k in _LEGACY_TIER_TO_LEVEL);
    const source = {};
    if (legacy) {
        for (const [tier, level] of Object.entries(_LEGACY_TIER_TO_LEVEL)) {
            if (raw[tier]) source[level] = raw[tier];
        }
    } else {
        Object.assign(source, raw ?? {});
    }

    const out = {};
    for (const level of [LEVEL.NOTICE, LEVEL.SERIOUS, LEVEL.EMERGENCY]) {
        const src = source[level] ?? source[String(level)] ?? DEFAULT_SEVERITY_ROUTING[level];
        out[level] = {
            offline:   { email: !!src.offline?.email,   audio: !!src.offline?.audio },
            recovered: { email: !!src.recovered?.email, audio: !!src.recovered?.audio },
            // Emergency always overrides suppression — that IS what emergency
            // means (see priority.js), so it is not a per-level choice at 3.
            bypass_quiet_hours: level === LEVEL.EMERGENCY ? true : !!src.bypass_quiet_hours,
        };
    }
    return out;
}

// ── Boot audit ──────────────────────────────────────────────────────────────

/**
 * Verify every declared situation has a policy row for all three importance
 * values. Follows the same pattern as the cid registries: a contract worth
 * declaring is worth proving complete at startup, so a missing row surfaces as
 * a loud boot line instead of a card that silently refuses to colour months
 * later.
 *
 * @param {object} policy - an indexPolicy() result
 * @returns {string[]} human-readable gaps; empty when complete
 */
export function auditPolicy(policy) {
    const gaps = [];
    for (const situation_key of Object.values(SITUATIONS)) {
        for (const importance of Object.values(IMPORTANCE)) {
            if (!policy?.[situation_key]?.[importance]) {
                gaps.push(`${situation_key} / ${importance}`);
            }
        }
    }
    return gaps;
}
