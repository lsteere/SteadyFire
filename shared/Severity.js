import { isEnabled } from './Utils.js';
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
// colored at all.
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
//     Ignore       don't even color it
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

/**
 * response -> the system alert its offline notification fires.
 *
 * ★ This is the WHOLE meaning of Notify me vs Wake me. Neither word promises
 * anything about channels, sounds or quiet hours — the alert it names decides
 * all of that, and the user edits the alert. Ignore and Show fire nothing, so
 * they are absent rather than mapped to null.
 *
 * Shared because two places need the same answer and must not drift: the server
 * picks the alert to fire, and the device's "when this goes offline" picker
 * names it in the description so the choice is not a mystery.
 */
export const OFFLINE_ALERT_KEY = Object.freeze({
    [RESPONSE.NOTIFY]: 'node.offline',
    [RESPONSE.WAKE]:   'node.offline.critical',
});

/**
 * The same tiers for the device coming BACK, and the reason it is a second map
 * rather than a suffix rule is that these are four independent user-editable
 * routines — the keys are data, and deriving one string from another would make
 * renaming or re-pointing one of them impossible.
 *
 * ★ IT EXISTS BECAUSE RECOVERY HAD ONE TIER FOR BOTH RESPONSES. "Wake me" woke
 * the house at volume 100 when the freezer went dark and then mailed the
 * all-clear to admins only: the people who were woken were never told it was
 * over. A tier that can raise an alarm it cannot stand down is not a tier.
 *
 * ⚠ SAME AUDIENCE, NOT SAME LOUDNESS — see migration 2057 for what the seeded
 * critical recovery does. Who needs to know carries over from the outage; how
 * urgent it is does not, because the urgency was the outage and it has ended.
 *
 * ⚠ IGNORE AND SHOW ARE ABSENT HERE TOO. A device that says nothing going dark
 * says nothing coming back — the gate in Notification._route is what enforces
 * that, and it reads the same response for both phases.
 */
export const ONLINE_ALERT_KEY = Object.freeze({
    [RESPONSE.NOTIFY]: 'node.online',
    [RESPONSE.WAKE]:   'node.online.critical',
});

/**
 * response -> the system routine a routine's UNREADABLE If step fires, when
 * nobody started the routine from the app.
 *
 * ★ The response is the unreadable DEVICE's, not a setting on the If. How much
 * a door sensor matters is already said once, on the door sensor — a lock-up
 * routine that cannot see a Wake-me door is as loud as that door, and one that
 * cannot see a Just-show-it lamp sensor says nothing out loud. Same shape and
 * the same two tiers as OFFLINE_ALERT_KEY, for the same reason.
 */
export const CONDITION_UNKNOWN_ALERT_KEY = Object.freeze({
    [RESPONSE.NOTIFY]: 'condition.unknown',
    [RESPONSE.WAKE]:   'condition.unknown.critical',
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
// ★ These can only ever TINT something. Verified before 0021 was written: only
// node.offline, subsystem.down and system.fault reach Notification at all.
//
// So they get no setting, and that is the point rather than an omission.
// Offering a knob for a thing with no consequence was what made the old matrix
// feel arbitrary: two thirds of its cells could not change what the system DID,
// only what it looked like, and a user cannot reason about a preference that has
// no consequence.
//
// A constant belongs next to the code that renders it, not in a table.
//
// ★ THE RECORD SITUATIONS ARE NO LONGER HERE. `record.dangling`,
// `record.not_configured` and `target.unavailable` were constants (2/1/1) until
// they moved to CONFIGURABLE_SITUATIONS below. The constants were a real bug,
// not a simplification: brokenSituations() inherits an importance from whatever
// broke the record — the whole reason it walks the offending devices — and
// severityOf() then threw that value away, so a watch guarding a water main and
// one guarding a porch light tinted identically. The symptom was visible for the
// first time when the System Monitor listed broken records beside the cards and
// the two disagreed. Do not put them back.
const _DISPLAY_LEVEL = Object.freeze({
    // Failing probes but not yet declared down (HealthMonitor debounce).
    'subsystem.degraded':       LEVEL.NOTICE,
    // Deliberately not set up (Matter disabled, no Bluetooth). Not a problem,
    // and this is what stops an opted-out protocol alarming forever.
    'subsystem.not_configured': LEVEL.NOMINAL,
    // ★ A subsystem being down, and the server failing at something it cannot
    // retry, USED to be configurable per subsystem in a `system_response` table
    // with its own settings page. They are constants now, because the setting
    // was answering a question the ALERT already answers better.
    //
    // Every one of these conditions has its own editable system alert —
    // "Matter Server Unreachable", "Network Unreachable", "System Fault" — and
    // that alert already carries an on/off switch, a channel list, targets, a
    // sound and a priority. A second per-subsystem knob could only ever
    // contradict it, and for `database` and `bluetooth` it was worse than
    // redundant: neither has an alert at all, so their setting gated something
    // that could never fire.
    //
    // Loud or quiet is now said once, where it is visible: in the alert.
    'subsystem.down':           LEVEL.SERIOUS,
    'system.fault':             LEVEL.SERIOUS,
    // A constant for the same reason as the two above: the "Safety Interlock
    // Blocked" routine carries the on/off switch, the channels and the audience,
    // and a second knob here could only contradict it. The interlock ITSELF is
    // the user's setting — a house with no rules never sees this.
    'interlock.blocked':        LEVEL.SERIOUS,
});

// ── Situations ──────────────────────────────────────────────────────────────
// The complete vocabulary. Keys are namespaced by subject and are a PERSISTED
// DATA CONTRACT (alert system_keys are named from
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

    // A safety interlock refused a command (migration 2044). It belongs in this
    // vocabulary and not on a watch for the same reason the rest do: there is no
    // device event to watch — the event is the house DECLINING to act, which
    // only the command layer can see.
    //
    // ⚠ RAISED ONLY WHEN NOBODY IS LOOKING. A refusal the user provoked from
    // the app answers in the app (a toast), so this situation exists for the
    // refusal that would otherwise be silent: a routine, a watch, a schedule or
    // a mode asking for something the house cannot allow. See
    // DeviceService.interlockRefusal.
    INTERLOCK_BLOCKED:        'interlock.blocked',

    // A routine's If step could not read a device it tests — offline, out of
    // service or never reported — so the routine could not decide what to do.
    // Like the interlock, the event is the house being UNABLE to act, which
    // only the engine can see, and it is raised only when nobody is looking: a
    // person who pressed Run or switched the mode reads it in the run report.
    CONDITION_UNKNOWN:        'condition.unknown',
});

/**
 * The situations whose level comes from a RESPONSE the user picked, rather than
 * from a constant.
 *
 * ★ A setting exists exactly where a choice changes what the system DOES, AND
 * where nothing else already expresses it. "Is this device worth mentioning
 * when it drops off?" passes both tests: it is per-device, and no alert can
 * know that this lamp does not matter while that freezer does.
 *
 * ★ THE RECORD SITUATIONS ARE HERE BY INHERITANCE, NOT BY THEIR OWN SETTING.
 * Nobody configures a response on a watch. A broken watch or routine BORROWS the
 * response of whatever broke it — see brokenSituations(), which walks the
 * offending devices and returns the loudest — so the user's one per-device
 * choice reaches every record that depends on that device. A watch guarding a
 * water main is loud; the same breakage on a porch light is quiet; and neither
 * needed a knob of its own.
 *
 * They were constants in _DISPLAY_LEVEL until that inheritance was found to be
 * computed and then discarded, which tinted both watches identically. Note the
 * one rough edge, accepted deliberately: `record.not_configured` has no
 * offending device to inherit FROM (nothing broke it — it was never finished),
 * so it resolves at DEFAULT_RESPONSE and reads as loud as a genuinely broken
 * record. That is the known cost of the rule being uniform.
 *
 * `subsystem.down` and `system.fault` used to be here too, configured per
 * subsystem in a `system_response` table with its own settings page. They
 * failed the second test. Every one of those conditions already has its own
 * editable system alert carrying an on/off switch, a channel list, targets, a
 * sound and a priority — so the extra knob could only contradict it, from a
 * screen the alert's author never sees. They are constants now (_DISPLAY_LEVEL),
 * and the alert is where loud-or-quiet gets said.
 *
 * ⚠ So this set is NO LONGER "everything that can notify" — a subsystem alert
 * fires without appearing here. What it still guarantees, and what the boot
 * audit enforces, is that every declared situation resolves to a level from
 * exactly one of two places: this set, or _DISPLAY_LEVEL.
 */
export const CONFIGURABLE_SITUATIONS = new Set([
    SITUATIONS.NODE_OFFLINE,           // from the device's OWN response
    // The three below inherit that same response from whatever broke them.
    SITUATIONS.RECORD_DANGLING,        // target deleted — nothing left to inherit
                                       // from, so this one lands on the default
    SITUATIONS.TARGET_UNAVAILABLE,     // inherits the dark device's response
    SITUATIONS.RECORD_NOT_CONFIGURED,  // nothing broke it — also the default
    SITUATIONS.CONDITION_UNKNOWN,      // from the unreadable device's OWN response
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
 * ★ A DISABLED device reports NOTHING, and that is the third of device
 * disable's three gates rather than a cosmetic touch. `enabled = 0` means the
 * user has taken the device out of service, so it stops answering and `status`
 * goes to 0 — exactly the shape of a failure. Without this line, switching a
 * device off in order to stop it alarming would PRODUCE the alarm it was
 * switched off to silence, and the System Monitor would list a device the user
 * had just told it to ignore.
 *
 * Note what this does NOT do: it is not another way to say `benign`, and not
 * another `offline_acked`. Those two answer "how loudly should I talk about
 * this device"; both leave it in service. This one says the device has no
 * service to be in, so there is no event to rate.
 *
 * Condition situations (leak, fire, intrusion) join this list when their
 * detection rules land. Today a device reports health situations only.
 *
 * @param {object} node - anything carrying .status (1 = online) and .enabled
 * @returns {string[]}
 */
export function situationsForNode(node) {
    const situations = [];
    if (node && !isEnabled(node.enabled)) return situations;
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
 * The one comparison vocabulary.
 *
 * ⚠ ENFORCED IN THE SCHEMA ONLY ON service_interlock.comparison_operator.
 * This used to claim watch_source carried the same CHECK; it does not, and has
 * not for as long as the baseline goes back — the column is a bare
 * `text DEFAULT 'eq'`. Believing otherwise is how an operator this set does not
 * contain gets stored on a watch source, where matchesCondition answers false
 * for it and the watch simply stops firing with nothing anywhere saying why.
 * Treat the set below as the authority and validate on the way in; the schema
 * is a backstop on one table, not on both.
 */
export const COMPARISONS = Object.freeze([
    // ★ ONE TABLE FOR EVERY EDITOR THAT ASKS FOR A COMPARISON — a watch's
    // When, a routine's If and a safety interlock. The watch editor kept its
    // own list and drifted: no "is not", and "> Greater than" where the other
    // two said "is above". The ORDER is the order a picker offers them.
    //
    // `words` is the English the SERVER writes (a watch's derived name and the
    // text of its source row); `i18n` is the key the app says it through. The
    // English en.json value must equal `words` — test/sharedLabels.test.js
    // holds the two copies together.
    { op: 'lt',      words: 'is below',    i18n: 'interlock.op_lt'      },
    { op: 'lte',     words: 'is at most',  i18n: 'interlock.op_lte'     },
    { op: 'gt',      words: 'is above',    i18n: 'interlock.op_gt'      },
    { op: 'gte',     words: 'is at least', i18n: 'interlock.op_gte'     },
    { op: 'eq',      words: 'is',          i18n: 'interlock.op_eq'      },
    { op: 'ne',      words: 'is not',      i18n: 'interlock.op_ne'      },
    { op: 'between', words: 'is between',  i18n: 'interlock.op_between' },
    { op: 'outside', words: 'is outside',  i18n: 'interlock.op_outside' },
]);

export const COMPARISON_OPERATORS = new Set(COMPARISONS.map(C_ => C_.op));

/** Does this operator compare against a range — a lower AND an upper value? */
export function isRangeOperator(op) {
    return op === 'between' || op === 'outside';
}

/**
 * A comparison as words: "is above 20", "is between 18–22".
 *
 * @param {string}   op
 * @param {*}        lo
 * @param {*}        [hi]    - the upper end, for a range operator
 * @param {Function} [wordsOf] - op → its words; the app passes its i18n here,
 *                               the server leaves the English
 * @returns {string}
 */
export function comparisonText(op, lo, hi, wordsOf = null) {
    const words = wordsOf
        ? wordsOf(op)
        : (COMPARISONS.find(C_ => C_.op === op)?.words ?? op);
    return isRangeOperator(op) ? `${words} ${lo}–${hi}` : `${words} ${lo}`;
}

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
 *   configurable  node.offline alone takes its level from `response` — the
 *                 device's own setting. It is the only situation no other part
 *                 of the system can speak for: an alert cannot know that this
 *                 lamp is not worth mentioning while that freezer is.
 *   display-only  everything else uses its fixed level (see _DISPLAY_LEVEL),
 *                 including subsystem.down and system.fault, whose loudness is
 *                 now their own editable alert's business.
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

// ── Boot audit ──────────────────────────────────────────────────────────────

/**
 * Verify every situation can resolve to a level.
 *
 * The old audit proved a 24-row table was complete. There is no table now, so
 * this proves the thing that replaced it: every DECLARED situation is either
 * configurable or has a fixed display level. A situation in neither set resolves
 * to nothing and would silently refuse to color — the same class of gap, caught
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
