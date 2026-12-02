// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// COMPOSITE ID UTILITIES
// ============================================================================
// Browser-safe CID functions — no Node.js dependencies.
// Used by both server and client code.
// Import directly: import { buildId, parseId } from '../shared/cid.js';
// ============================================================================

// ============================================================================
// ENTITY CID PREFIXES
// ============================================================================
// There are two cid namespaces. A DEVICE cid is protocol-rooted and positional
// ("Matter.<fabric>.<node>.<endpoint>…", built by buildId below). An ENTITY cid
// is "Prefix.uuidv7" ("Wtch.019f…") and names a first-class record that owns its
// own row — a watch, a routine, a mode.
//
// The prefix is a PERSISTED DATA CONTRACT: once minted it is written into the
// database and stays there for the life of the record. So it is declared exactly
// once — here — and is never written as a string literal anywhere else. Mint
// through buildCid(ENTITY.X); compare through ENTITY.X. buildCid rejects any
// prefix that is not declared below, so an undeclared one cannot reach the DB.
//
// Renaming a prefix therefore means exactly two things: change it here, and
// migrate the rows already carrying the old spelling. Nothing else spells it.
// (Learned the hard way: a rename that updated the DB but missed a mint site
// left code and data disagreeing for weeks, silently.)
export const ENTITY = Object.freeze({
    ACTION:       'Action',    // a link row: what a watch / mode / source runs
    CALC:         'Calc',      // a calculated reading (calc_reading)
    CURVE:        'Curve',
    DEVICE:       'Device',
    ENTRY:        'Entry',     // an organizer entry: a text note, to-do list or date
    EVENT:        'Event',
    GROUP:        'Group',
    SPECIAL_DATE: 'Hol',       // a special date: a holiday set's, or the user's own
    INTERLOCK:    'Ilock',   // a safety interlock rule (service_interlock)
    INVITE:       'Invite',
    ITEM:         'Item',      // an organizer item: one line of a to-do list
    KIT:          'Kit',
    LOCATION:     'Loc',
    MODE:         'Mode',
    NOTIF_LOG:    'NotifLog',
    RANGE:        'Range',     // a reusable set of bands over a reading (range_)
    ROUTINE:      'Rout',
    SCHEDULE_ALLOW: 'SchAllow', // the reusable predicate that gates a watch
    SEGMENT:      'Seg',       // one segment of an Allow schedule
    SOUND:        'Sound',     // a sound in the library — shipped or the server's own (sound)
    TIMER:        'Timer',
    TOKEN:        'Token',
    USER:         'User',
    WATCH:        'Wtch',
    WATCH_SOURCE: 'Wsrc',
});

// Prefixes that exist in historical rows but must never be minted again. Kept
// so the startup audit can tell "old data, expected" from "code and data have
// drifted apart" — and so none of these is ever reused for a new entity kind.
//   Auto  → routine, renamed to Rout
//   Trig/Tsrc → watch / watch source, renamed to Wtch / Wsrc
//   Sch   → the Allow schedule, renamed to SchAllow once "schedule" alone
//           stopped being enough to say which kind was meant
//   Note  → the organizer entry, renamed to Entry when entries grew beyond
//           notes (to-do lists, dates; migration 5005)
export const RETIRED_ENTITY_PREFIXES = Object.freeze(['Auto', 'Trig', 'Tsrc', 'Sch', 'Note']);

/**
 * Values that occupy a target slot without naming a device — resolved to one at
 * the moment an action runs, never stored as the answer.
 *
 * ★★ THEY ARE NAMED HERE BECAUSE A BARE '@speaker' IN AN EDITOR IS A BUG. Both
 * were literals scattered across the executor, so the routine editor's
 * annunciator picker — which lists real speakers — had no way to KNOW one of its
 * stored values was a sentinel. It rendered the raw string, a user reasonably
 * read "@speaker" as junk, and every routine that followed the server's default
 * speaker got hand-edited into naming one specific speaker instead. The
 * behaviour was not broken by that; it was silently made permanent, which is
 * worse, because the whole point of the sentinel is that it FOLLOWS the default.
 *
 * TARGET.SPEAKER — the server's default speaker (config.default_audio_device),
 *   resolved at fire time. It exists because that answer cannot be computed in
 *   SQL; see Routine._resolveActionTarget for the two attempts that were tried
 *   and deleted before it.
 * TARGET.WATCH — the device that fired this execution, so one routine can act on
 *   "whatever tripped" rather than on a fixed device.
 */
export const TARGET = Object.freeze({
    SPEAKER: '@speaker',
    WATCH:   '@watch',
});

/** Does this target name a device, or does it stand for one? */
export function isTargetSentinel(cid) {
    return cid === TARGET.SPEAKER || cid === TARGET.WATCH;
}

const _ENTITY_PREFIXES = new Set(Object.values(ENTITY));

/** True when `prefix` is a currently mintable entity prefix. */
export function isEntityPrefix(prefix) {
    return _ENTITY_PREFIXES.has(prefix);
}

/**
 * True when `cid` names a GROUP rather than a single service.
 *
 * "A target may be one service or a group of them" is a rule three different
 * senders hold — a routine action, an alert action, and the editors that offer
 * the choice — and every one of them used to spell it as a literal
 * `startsWith('Group.')`. That is the same shape as the ":<attribute_id>" seam
 * below: a format inlined at call sites until the copies disagree. ENTITY.GROUP
 * is the one place the prefix is written, so this is the one place it is tested.
 *
 * ⚠ TAKES A BARE CID. A group cid can carry an ":<attribute_id>" suffix
 * (see below), so call `baseCid` first if the value might be a watch source's.
 *
 * @param {string} cid
 * @returns {boolean}
 */
export function isGroupCid(cid) {
    return typeof cid === 'string' && cid.startsWith(`${ENTITY.GROUP}.`);
}

/**
 * True when `cid` names a KIT. A routine step aimed at one is an Open / Close
 * (Kit.operateTo) — it names no cluster, so it cannot be sent as a command.
 *
 * @param {string} cid
 * @returns {boolean}
 */
export function isKitCid(cid) {
    return typeof cid === 'string' && cid.startsWith(`${ENTITY.KIT}.`);
}

/**
 * True when `cid` is protocol-rooted ("Matter.<fabric>.<node>…") rather than an
 * entity cid ("Wtch.019f…").
 *
 * The two namespaces are told apart by their first segment, and only here: an
 * entity cid always leads with a prefix ENTITY declares (or once declared —
 * retired prefixes are still entity cids, just not mintable).
 *
 * @param {string} cid
 * @returns {boolean}
 */
export function isProtocolCid(cid) {
    if (typeof cid !== 'string' || !cid.includes('.')) return false;
    const prefix = cid.split('.', 1)[0];
    return !_ENTITY_PREFIXES.has(prefix) && !RETIRED_ENTITY_PREFIXES.includes(prefix);
}

// ============================================================================
// THE ":<attribute_id>" SUFFIX
// ============================================================================
// A watch source aimed at a GROUP has to name both the group and the attribute
// being watched, and a group cid has no dotted depth to hang an attribute on —
// so it is stored as "Group.<uuid>:<attribute_id>". The colon is the seam: to
// the left is a cid an authority can resolve, to the right is the attribute.
//
// The format is DEFINED here and nowhere else. It used to be inlined at eleven
// call sites as `indexOf(':')` plus a pair of slices, and the copies did not
// agree: some guarded a missing colon and some did not (slice(0, -1) quietly
// chops the last character of a cid that has no suffix), and the one place that
// mattered most — the existence check behind the dangling flag — never stripped
// it at all, so every group-based watch source read as pointing at a deleted
// group. One splitter and one builder is what makes that class of disagreement
// impossible.
// ============================================================================

/**
 * Split the ":<attribute_id>" suffix off a cid. Safe on cids that have none.
 *
 * @param {string} cid
 * @returns {{cid: string, attribute_id: string|null}} left/right of the colon
 */
export function splitAttrSuffix(cid) {
    if (typeof cid !== 'string') return { cid: '', attribute_id: null };
    const colon = cid.indexOf(':');
    if (colon < 0) return { cid, attribute_id: null };
    return { cid: cid.slice(0, colon), attribute_id: cid.slice(colon + 1) || null };
}

/**
 * The resolvable cid inside a possibly suffixed reference — ":<attribute_id>".
 * Anything asking "does this cid still name something?" goes through here first.
 */
export function baseCid(cid) {
    return splitAttrSuffix(cid).cid;
}

/** The attribute_id pinned to a cid, or null. String — it is compared as text. */
export function attrSuffixOf(cid) {
    return splitAttrSuffix(cid).attribute_id;
}

/** Build the suffixed form — the inverse of splitAttrSuffix. */
export function withAttrSuffix(cid, attribute_id) {
    return `${cid}:${attribute_id}`;
}

/**
 * The target_cid of a watch source aimed at a cluster EVENT:
 * "<cluster_cid>:<cluster_event_id>".
 *
 * The colon slot is a discriminator whose meaning is set by target_type — an
 * attribute_id for a group source, an event_id here — so this delegates to the
 * one builder rather than growing a second spelling of ":".
 *
 * ⚠ It must NOT become a sixth dot segment. parseId() reads parts[5] as
 * attribute_id AND event_id both, so "Matter.<fab>.47.1.257.2" is equally
 * DoorLock's ActuatorEnabled attribute and its LockOperation event, and
 * everything that resolves a cid to a name would read it as the attribute.
 */
export function eventTargetCid(cluster_cid, cluster_event_id) {
    return withAttrSuffix(cluster_cid, cluster_event_id);
}

/** True when `cid` is the suffixed or bare form of `base`. */
export function isAttrSuffixOf(cid, base) {
    return baseCid(cid) === base;
}

/**
 * Build a composite dot-separated ID from parts.
 *
 * Examples:
 *   buildId('matter', '12345678901234567890')           → "matter.12345678901234567890"
 *   buildId('matter', '12345678901234567890', 1, 1)     → "matter.12345678901234567890.1.1"
 *   buildId(fabric_id, node_id, endpoint_id)            → "matter.12345678901234567890.1.1"
 *
 * @param {...(string|number)} parts - ID components
 * @returns {string} Dot-separated composite ID
 */
export function buildId(...parts) {
    return parts.join('.');
}

/**
 * Parse a composite dot-separated ID into its components.
 * Returns snake_case field names to match database column naming convention.
 *
 * Depth determines what level the ID represents:
 *   2 = fabric:    "matter.12345678901234567890"
 *   3 = node:      "matter.12345678901234567890.1"
 *   4 = endpoint:  "matter.12345678901234567890.1.1"
 *   5 = cluster:   "matter.12345678901234567890.1.1.6"
 *   6 = attribute: "matter.12345678901234567890.1.1.6.0"
 *
 * @param {string} cid - Composite dot-separated ID
 * @returns {Object} Parsed components
 */
export function parseId(cid) {
    const parts = cid.split('.');
    return {
        protocol:       parts[0],
        type_id:        parts[0],
        fabric_id:      parts[1],
        // node_id is an OPAQUE, protocol-assigned identifier — kept as a string.
        // Matter node ids happen to be numeric, but YoLink device ids are hex
        // strings; treating node_id as numeric here would bake a Matter-ism into
        // the shared contract. Adapters that need a numeric node id coerce at
        // their own wire boundary. endpoint/cluster/attribute IDs stay numeric —
        // they are dictionary keys and compared against spec IDs.
        node_id:        parts[2] ? parts[2] : undefined,
        endpoint_id:    parts[3] ? parseInt(parts[3]) : undefined,
        cluster_id:     parts[4] ? parseInt(parts[4]) : undefined,
        attribute_id:   parts[5] ? parseInt(parts[5]) : undefined,
        event_id:       parts[5] ? parseInt(parts[5]) : undefined,
        raw_value:      parts[6] ? parts[6] : undefined,
        depth:          parts.length,
        parent_id:      parts.length > 2 ? parts.slice(0, -1).join('.') : null,
        grandparent_id: parts.length > 3 ? parts.slice(0, -2).join('.') : null,
        fabric_cid:     parts.length >= 2 ? parts.slice(0, 2).join('.') : undefined,
        node_cid:       parts.length >= 3 ? parts.slice(0, 3).join('.') : undefined,
        endpoint_cid:   parts.length >= 4 ? parts.slice(0, 4).join('.') : undefined,
        cluster_cid:    parts.length >= 5 ? parts.slice(0, 5).join('.') : undefined,
        attribute_cid:  parts.length >= 6 ? parts.slice(0, 6).join('.') : undefined,
    };
}

/**
 * Is this a cluster cid written the ONE way this server writes it?
 *
 * ★ parseId is forgiving: "….0257", "….257abc" and "….257.0" all parse to
 * cluster 257, so each still reaches the device — while every rule, setting and
 * index entry is found by comparing the cid as TEXT, and misses. A cid from
 * outside that is not in this form must be refused before anything is looked up
 * by it (DeviceService._requireClusterCid).
 *
 * @param {*} cid
 * @returns {boolean}
 */
export function isClusterCid(cid) {
    if (typeof cid !== 'string') return false;
    const { protocol, fabric_id, node_id, endpoint_id, cluster_id } = parseId(cid);
    if (!protocol || !fabric_id || !node_id) return false;
    if (!Number.isInteger(endpoint_id) || !Number.isInteger(cluster_id)) return false;
    return buildId(protocol, fabric_id, node_id, endpoint_id, cluster_id) === cid;
}

/**
 * The node_cid (Protocol.fabric.node) embedded in any deeper cid, or null for
 * anything that isn't a protocol cid (a Group / Routine / Mode cid has no node).
 *
 * Shared rather than client-local because both sides now answer "is what this
 * record points at reachable?" by resolving a target cid to its node and reading
 * that node's status — the server against DeviceService's in-memory index, the
 * client against its devices list. One parse, one answer.
 *
 * @param {string} cid
 * @returns {string|null}
 */
export function nodeCidOf(cid) {
    if (!cid || !isProtocolCid(cid)) return null;
    return parseId(cid).node_cid ?? null;
}

/**
 * The cid of the RECORD a reference names — what can be created and deleted.
 *
 * An entity cid is its own record (its ":<attribute_id>" suffix stripped). A
 * protocol cid is its ENDPOINT, or its node when it stops at node depth:
 * clusters and attributes live only in memory, so the endpoint is the persistent
 * thing that exists or does not. Null for a fabric cid or anything unparseable.
 *
 * Shared because both sides key on it — the server's existence check
 * (CidReferences.referenceOf) and the removed-records ledger the client and
 * cidName read when a reference names something gone.
 *
 * @param {string} cid
 * @returns {string|null}
 */
export function recordCidOf(cid) {
    if (typeof cid !== 'string' || cid === '') return null;
    const key = baseCid(cid);
    if (key === '') return null;
    if (!isProtocolCid(key)) return key;
    const { endpoint_cid, node_cid } = parseId(key);
    return endpoint_cid || node_cid || null;
}

/**
 * What a watch source is ABOUT: its group (suffix stripped), a KIT, or, for a
 * protocol target, its NODE — the user's "device", not the service, because a
 * Matter multi-button remote puts each button on its own endpoint. Null for
 * anything else (a schedule source).
 *
 * ★ A KIT IS ONE SUBJECT (design/Ranges_Design.md §5.5: a kit is a service
 * everywhere a service is), so a member's reading is about its kit, and a
 * calculated attribute is about whatever its host is about. Both answers need
 * the caller's records, so they come in as `Lookup_`; without them a member is
 * its node and a calculated attribute is about nothing, as before.
 *
 * @param {string} cid - a watch source's target_cid
 * @param {object} [Lookup_]
 * @param {Function} [Lookup_.kitOf]    - endpoint cid → the kit cid it is in, or null
 * @param {Function} [Lookup_.calcHost] - calc cid → its host (a service or kit cid), or null
 * @returns {string|null}
 */
export function subjectCidOf(cid, Lookup_ = {}) {
    if (!cid) return null;
    const bare = baseCid(cid);
    if (isGroupCid(bare)) return bare;
    const { type_id, endpoint_cid } = parseId(bare);
    if (type_id === ENTITY.KIT) return bare;
    if (type_id === ENTITY.CALC) {
        const host = Lookup_.calcHost?.(bare) ?? null;
        return host ? subjectCidOf(host, Lookup_) : null;
    }
    return (endpoint_cid && Lookup_.kitOf?.(endpoint_cid)) || nodeCidOf(cid);
}

/**
 * The distinct subjects a list of watch sources spans. ★ An EACH watch spans
 * exactly one — one watch handling every value of one device (or one kit). The
 * editor and the server's save refusal both read this, with the same lookups,
 * so they cannot disagree.
 *
 * @param {Array<{target_cid: string}>} sources
 * @param {object} [Lookup_] - see subjectCidOf
 * @returns {Set<string>}
 */
export function subjectsOf(sources, Lookup_ = {}) {
    return new Set((sources ?? []).map(s => subjectCidOf(s.target_cid, Lookup_)).filter(Boolean));
}
