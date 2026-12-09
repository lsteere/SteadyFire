// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// UTILITIES
// ============================================================================
// Stateless helper functions used across the codebase.
// Import directly: import { uuidv7 } from '../shared/Utils.js';
//                  import { buildId, parseId } from '../shared/cid.js';
// ============================================================================

import { formatPascalCase } from './Shared.js';
import { parseId, ENTITY, isEntityPrefix } from './cid.js';
import { logStamp } from './Day.js';

// ── The `enabled` switch ─────────────────────────────────────────────────────
// One rule for every record a user can switch off: ONLY an explicit 0 (or a
// boolean false) is disabled. Absent, null and undefined all read as ENABLED,
// which is not defensive — three columns can genuinely hold NULL (`watch.enabled`
// is declared with no default and no NOT NULL at all; `routine_action.enabled`
// and `watch_source.enabled` default to 1 but still accept one) and a row the
// client has just added in an editor has no flag yet.
//
// Both sides ask, so it lives here: the rule crosses the wire on every save, and
// a client that read it differently from the server would silently re-enable
// what the user had parked (migration 0029's warning) or park what he had not.
//
// `false` counts as disabled so that a boolean — what an editor's checkbox state
// actually holds — cannot slip into a wire projection and read as enabled, which
// is exactly what `x === 0 ? 0 : 1` used to do on its own.

/** Is this switch on? Anything but 0/false. */
export function isEnabled(value) {
    return !(value === 0 || value === false);
}

/** The same answer as the integer the database and the wire carry. */
export function enabledFlag(value) {
    return isEnabled(value) ? 1 : 0;
}

/**
 * Is this attribute a LEVEL — the slider kind: a control-earning number with
 * a range (CurrentLevel today)? Asked of a catalog row (the server's event
 * rows) and of a service's primary_attrs entry (the client's pickLevelAttr),
 * which carry the same four fields — one rule, never a name.
 */
export function isLevelAttribute(Attr_) {
    return !!Attr_?.earns_control && Attr_.value_category === 'numeric'
        && Attr_.min_value != null && Attr_.max_value != null;
}

/**
 * Mint an entity cid: "Prefix.uuidv7" ("Wtch.019f8b9f-…").
 *
 * The one place an entity cid is created. Pass a prefix from ENTITY — never a
 * bare string — so the prefix has a single definition that mint sites and the
 * code reading them both point at. An unknown prefix throws rather than being
 * written to the database, where it would outlive the mistake.
 *
 * @param {string} type - A value from ENTITY (shared/cid.js)
 * @returns {string} Entity cid: "Prefix.uuidv7"
 */
export function buildCid(type) {
    if (!isEntityPrefix(type)) {
        throw new Error(
            `buildCid: "${type}" is not a declared entity prefix. ` +
            `Add it to ENTITY in shared/cid.js and pass ENTITY.<NAME>.`
        );
    }
    return `${type}.${uuidv7()}`;
}

// ============================================================================
// AUTO-GENERATED NAMES
// ============================================================================
// A leading "·" (U+00B7 MIDDLE DOT) IS the flag. A name or description that
// starts with one is server-generated, and the server owns its wording. There
// is no companion boolean column: one visible marker, one source of truth, and
// "find everything that is auto-named" is `WHERE name LIKE '·%'` on any table
// that has a name.
//
// The marker is WRITTEN BY THE UI, NEVER TYPED. An auto-named field carries an
// Auto toggle (client _autoNameFields.jsx): turning it on discards whatever was
// in the field and makes it read-only, turning it off hands the text back. A
// blank field still means auto, because a record nobody has named yet has no
// text to mark. Because the generator owns the WHOLE string, everything after
// the marker is discarded on save — an auto name cannot be hand-tweaked, only
// adopted or abandoned. That is what keeps the marker honest: text carrying a
// "·" always reflects the current configuration, because it was rebuilt from it.
//
// "·" is therefore reserved — a custom name cannot begin with one. That costs a
// user nothing now that nobody types it, and the glyph is quiet enough to sit in
// front of a name without competing with it.
//
// ⚠ Chosen for its properties, not its looks. Latin-1, so every font has it —
// no tofu, and no color-emoji variant of the kind ✳ (U+2733) renders as on
// Android. Not a LIKE wildcard either, so the sweep matches it literally with
// no ESCAPE clause. A marker that needs escaping in SQL would have to be
// escaped identically at four call sites; this one needs it at none.
// ============================================================================

export const AUTO_NAME_PREFIX = '·';

/**
 * Fields a record may legitimately NOT HAVE, and the reason this predicate takes
 * a field at all.
 *
 * ⚠ BLANK ANSWERS TWO DIFFERENT QUESTIONS, and which one depends on the field.
 * For a NAME it means "nobody has named this yet" — a record has to be called
 * something in a list, so there is no such thing as a deliberately nameless one,
 * and the server steps in. For a DESCRIPTION the same blank can also mean "this
 * one has none, on purpose", and that reading had nowhere to live: clearing the
 * box and saving stored a blank, a blank read as auto, and the sweep wrote a
 * description straight back in. Turning Auto off was impossible to make stick.
 *
 * So an optional field is auto only when it is MARKED. The asymmetry is not new
 * here — AutoName._refreshRow already applies the fallback to `name` alone, for
 * exactly this reason ("a description it cannot write is better left empty").
 * This is the same rule, stated one step earlier.
 */
export const OPTIONAL_AUTO_FIELDS = new Set(['description']);

/**
 * True when the server owns this text — "·"-marked, never set, or (for a field
 * that is not optional) blank.
 *
 * @param {?string} text
 * @param {string}  [field='name'] — which field this is; see OPTIONAL_AUTO_FIELDS
 */
export function isAutoName(text, field = 'name') {
    // NULL is "never set" for EVERY field, optional or not — a row inserted
    // without one has had no answer from anybody, which is not the same as a
    // person clearing the box.
    if (text == null) return true;
    const trimmed = String(text).trim();
    if (trimmed === '') return !OPTIONAL_AUTO_FIELDS.has(field);
    return trimmed.startsWith(AUTO_NAME_PREFIX);
}

/**
 * The text without its auto marker — for sorting and for anywhere the marker would
 * be noise. Safe on custom and blank values, which pass through unchanged.
 */
export function stripAutoName(text) {
    if (text == null) return '';
    const trimmed = String(text).trim();
    return trimmed.startsWith(AUTO_NAME_PREFIX)
        ? trimmed.slice(AUTO_NAME_PREFIX.length).trim()
        : trimmed;
}

/** Stamp freshly derived text as auto-generated. Null in, null out. */
export function markAutoName(text) {
    return text == null ? null : AUTO_NAME_PREFIX + text;
}

/**
 * The name a PERSON chose, or null when the server owns the text.
 *
 * ⚠ THE POINT IS PRECEDENCE, not display. Several places rank a stored name
 * above a derived identity — "this service's name, else the product's name,
 * else its type" — and every one of them tested the column for null. That test
 * was right only while a name could not be auto: once services carry generated
 * names, a row that nobody has named outranks the vendor's name for the same
 * hardware, and a one-service door sensor that read "Eve Door" starts reading
 * "Contact Sensor". Ask for the CUSTOM name in those chains and the ranking
 * means what it always meant.
 *
 * Not the same question as stripAutoName(), which asks what the text SAYS.
 */
export function customName(text) {
    return isAutoName(text) ? null : String(text).trim();
}

// ============================================================================
// QUALIFIED LABELS
// ============================================================================

/**
 * The canonical "Name (Location)" display form, and the SYSTEM-WIDE standard for
 * naming a device or service. The ONE place this punctuation lives, so every
 * surface — cards, pickers, watch/routine summaries, auto-generated names, logs
 * and alerts — renders it identically. Change the format here and it changes
 * everywhere.
 *
 * Lives in shared/ because the server names devices too (see cidName below);
 * the client re-exports it from utils/helpers.js.
 *
 * @param {string}  label
 * @param {?string} location  - already-resolved location text (empty/null = none)
 * @returns {string}
 */
export function qualifyLabel(label, location) {
    return location ? `${label} (${location})` : (label ?? '');
}

/**
 * Resolve a location_id to its name parts, root → leaf. Single source for the
 * location half of a label — replaces the per-component parent_id walkers that
 * used to live in cardDevice / pageDeviceDetail. In shared/ because the server
 * quotes the full path too ({location} in a message — Device.nameParts); the
 * client re-exports both from utils/labels.js.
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
 * Join names into ONE readable phrase, spelling out at most `max` of them.
 *
 *   ["Kitchen Light"]                   → "Kitchen Light"
 *   ["Kitchen Light", "Porch Sensor"]   → "Kitchen Light and Porch Sensor"
 *   [A, B, C, D, E, F]                  → "A, B, C, D and 2 more"
 *
 * Written for the bundled offline/online notice: twelve devices dropping at once
 * is one piece of news, and a subject line naming all twelve is unreadable on a
 * phone. The cap is a parameter, not a constant, because the caller is the one
 * that knows its medium.
 *
 * ⚠ THE PHRASE IS A SUBJECT, NEVER A SENTENCE. It is substituted into a
 * user-authored template, so it must read correctly whether one name or twelve
 * land in it — which is why the templates that take it say "Offline: {names}"
 * rather than "{name} is offline" (migration 2056).
 *
 * @param {string[]} names
 * @param {number}   [max] how many to spell out before " and N more"
 * @returns {string}
 */
export function nameList(names = [], max = 4) {
    const List = names.filter(Boolean);
    if (List.length === 0) return '';
    if (List.length === 1) return List[0];
    if (List.length <= max) {
        return `${List.slice(0, -1).join(', ')} and ${List[List.length - 1]}`;
    }
    return `${List.slice(0, max).join(', ')} and ${List.length - max} more`;
}

// ============================================================================
// CONTAINER STATUS
// ============================================================================

/**
 * A container's (group / kit) online status, rolled up from its members.
 *
 * ★ AN EMPTY CONTAINER IS NOT OFFLINE. It has no members, so it has nothing
 * that could be dark — the same reasoning as inheritResponse([]) returning the
 * default rather than the loudest of nothing. The old rule was `anyOnline ? 1 :
 * 2`, which read "no members" and "every member offline" as the same fact, so a
 * group or kit being CREATED — necessarily empty until the first member is
 * picked — wore the offline border for its whole first visit.
 *
 * Emptiness is a structural problem, not a connectivity one, and the card says
 * so in its own words.
 *
 * Both sides ask: the server builds the projection with it (Device.js
 * buildGroupDevice / buildKitDevice) and the container editor mirrors it over
 * BUFFERED members that have not been written yet. One rule, so a member added
 * in the editor changes the border exactly the way saving it will.
 *
 * @param {{status?: number}[]} services - the container's members
 * @returns {number} 1 (online) or 2 (offline)
 */
export function containerStatus(services = []) {
    if (services.length === 0) return 1;
    return services.some(svc => svc.status === 1) ? 1 : 2;
}

// ============================================================================
// CID NAME RESOLVER
// ============================================================================
// The one place any composite ID is turned into a human-readable name. CIDs are
// self-documenting for code, but must NEVER reach a user — logs, alerts, and
// notifications go through here so they read in device terms.
//
//   cidName(app, "YoLink.<fab>.<node>.1.1030")
//     → "Motion Sensor (Kitchen) - OccupancySensing"
//
// The device itself is named to the SYSTEM-WIDE standard — "Name (Location)" via
// qualifyLabel — so a cid resolves to the same text the UI shows. Levels below
// the device append as " - "-joined segments, so the name self-truncates to the
// CID's depth:
//   fabric    → protocol name                      "YoLink"
//   node      → service type (location)            "Motion Sensor (Kitchen)"
//   endpoint  → service type (location)            "Motion Sensor (Kitchen)"
//   cluster   → ... - cluster name                 "... - OccupancySensing"
//   attribute → ... - attribute name               "... - OccupancySensing - Occupancy"
//
// (ASCII " - " separator on purpose: a multibyte glyph mojibakes to "Â-" the
// moment any non-UTF-8-clean transport touches the string.)
// Service type uses PascalCase spacing (MotionSensor → "Motion Sensor"); cluster
// and attribute use their raw dictionary name verbatim. Every lookup is
// off the in-memory indexes except location (one async DB read). A CID that
// resolves to nothing we own is returned unchanged — so scrubbing free-form text
// (scrubCids) can never mangle a non-cid token that merely looks like one.
// ============================================================================

/** Service-type label for an endpoint (mirrors the client's serviceLabel). */
function _endpointTypeLabel(Endpoint) {
    return (Endpoint?.endpoint_type_name && formatPascalCase(Endpoint.endpoint_type_name)) || 'Service';
}

/**
 * An endpoint's identity, including the name the PROTOCOL gives it.
 *
 * ★ THE TYPE ALONE IS NOT AN IDENTITY WHEN A DEVICE HAS TWO OF THEM. Two Pi
 * speakers are both "Annunciator" in the same (absent) location, so every cid
 * naming either of them resolved to the same three words — the System Monitor
 * listed "Annunciator" as offline and left the user to guess which one, and an
 * alert naming a speaker had the same blindness.
 *
 * The client solved this for CARDS and only for cards: `serviceLabel` renders
 * `Type (Provided)` from the adapter's getServiceName(). This is that same rule
 * on the server side of the wire, so the Monitor row and the card read
 * identically rather than describing one speaker two ways.
 *
 * ⚠ READ LIVE FROM THE ADAPTER, never from device_service.name. The provided
 * name is one the user already gave the same hardware somewhere else (the audio
 * devices card), so it is current wherever it is read from. The column is the
 * SERVICE's own name — a person's, or a stored copy of this very identity — and
 * a stored copy is exactly what a resolver must not read back as an input.
 *
 * A provided name is parenthesised AFTER the type rather than replacing it, for
 * the reason the card does the same: it is borrowed, and the type is what says
 * what the thing IS. When a location follows, the two nest — "Annunciator (USB
 * Audio Device) (Kitchen)" — which is verbose but unambiguous, and only reachable
 * for a service whose device has both.
 *
 * Exported because AutoName derives a service's stored name from it: the name a
 * service is GIVEN and the name a cid RESOLVES to have to be the same rule, or
 * the card and the log describe one service two ways again.
 */
export function endpointIdentity(app, Endpoint) {
    const type = _endpointTypeLabel(Endpoint);
    const provided = app?.[Endpoint?.protocol]?.getServiceName?.(Endpoint.endpoint_cid);
    return provided ? `${type} (${provided})` : type;
}

/**
 * WHAT A DEVICE NOBODY HAS NAMED IS CALLED — the vendor's own identity for the
 * hardware ("Eve Energy"), which is what its owner recognises. For protocols
 * with no separate product field this is where the name the user gave the device
 * in the vendor's own app arrives — YoLink puts Home.getDeviceList's `name` here.
 *
 * A product_name is REQUIRED; vendor alone is not an identity. Every YoLink node
 * carries vendor_name "YoLink", so joining unguarded labelled a device with no
 * product name just "YoLink" — worse than the type name it displaced.
 *
 * One rule, two callers: the client falls back to it when a device has no stored
 * name, and AutoName DERIVES the stored name from it. They have to be the same
 * rule or the marker sits on text that argues with the card next to it — which
 * is exactly what happened when the deriver answered with the bare type while
 * the client answered with the product name, so a door sensor's page read
 * "Hallway Door" and its own rename box read "·Door Sensor".
 *
 * ⚠ THIS NAMES THE DEVICE, NEVER A SERVICE. A service is named from its TYPE
 * ("Leak Sensor", "Temperature Sensor"), whether it has siblings or not. The two
 * used to be one function with a `sole` flag: a device's only service borrowed
 * the vendor identity, on the reasoning that the card WAS the service. That flag
 * was the device/service layering leaking into the naming rule, and it is what
 * made a single-service device unable to hold a name of its own — the card, the
 * page hero and the rename box all pointed at one string that was pretending to
 * be two things. The device row carries the vendor identity now, so both levels
 * have a name and neither has to borrow.
 */
export function productIdentity(vendor_name, product_name) {
    const product = String(product_name ?? '').trim();
    if (!product) return null;
    const vendor = String(vendor_name ?? '').trim();
    // A product name that already leads with its vendor ("Tapo Smart IoT HUB")
    // is not prefixed again — joined blind, that read "Tapo Tapo Smart IoT HUB".
    if (!vendor || product.toLowerCase().startsWith(vendor.toLowerCase() + ' ')) return product;
    return `${vendor} ${product}`;
}

/**
 * THE NAME A DEVICE'S HARDWARE GIVES ITSELF — the one rule the device deriver,
 * labelForDevice and the client's deviceLabel fallback all answer with.
 *
 * `Identity_` is what ProtocolAdapter.hardwareIdentity() returns for the device.
 * A name the hardware REPORTS for this one unit leads (Matter's NodeLabel — on a
 * bridged child, the name the vendor's app shows for that sensor, so three
 * identical sensors behind one hub stay three names). The product identity is
 * the fallback, and it is the CHILD's product, never the bridge's: reading the
 * node there is what named every bridged sensor after its hub.
 *
 * @param {?{reported_name: ?string, vendor_name: ?string, product_name: ?string}} Identity_
 * @returns {string|null}
 */
export function hardwareName(Identity_) {
    const reported = String(Identity_?.reported_name ?? '').trim();
    return reported || productIdentity(Identity_?.vendor_name, Identity_?.product_name);
}

// Entity CIDs are the OTHER cid namespace: "Prefix.uuidv7" minted by buildCid
// (Curve.019f…, Rout.…, Mode.…). Unlike device cids they name a first-class
// record with its own name, so each prefix delegates to the manager that owns
// that record — no schema knowledge leaks in here. A prefix we don't map, a
// missing manager/method, or a not-found record all fall through to the raw cid.
// Keyed by ENTITY so a prefix change can never leave this map pointing at a
// spelling the database no longer uses — the failure that made watch cids
// render as raw ids in logs.
//
// ⚠ AN ENTITY KIND MISSING FROM HERE IS A RAW CID ON SOMEBODY'S SCREEN. It fails
// silently — the cid simply survives the scrub — so the gap is only ever found by
// reading output. Measured on a live system_log: 835 of 20,000 lines carried one,
// and every single one was a kind this map did not list (Device, Wsrc, User).
// When a new entity prefix is minted, it belongs here in the same commit.
const _ENTITY_SOURCES = {
    [ENTITY.CALC]:     (app, cid)       => app?.Calc?.nameOf?.(cid),
    [ENTITY.CURVE]:    (app, cid)       => app?.Curve?.CURVES?.[cid]?.name,
    [ENTITY.RANGE]:    (app, cid)       => app?.Range?.RANGES?.[cid]?.name,
    [ENTITY.GROUP]:    (app, cid)       => app?.Group?.GROUPS?.[cid]?.name,
    [ENTITY.KIT]:      (app, cid)       => app?.Kit?.getKit?.(cid)?.name,
    // Mode's accessor is getModeById, not getById — the optional call made the
    // mismatch silent, so every mode cid fell through to the raw-cid fallback.
    [ENTITY.MODE]:     async (app, cid) => (await app?.Mode?.getModeById?.(cid))?.name,
    [ENTITY.SPECIAL_DATE]: (app, cid)   => app?.Calendar?.nameOf?.(cid),
    [ENTITY.SOUND]:    (app, cid)       => app?.Sound?.get?.(cid)?.name,
    [ENTITY.SCHEDULE_ALLOW]: async (app, cid) => (await app?.Schedule?.getById?.(cid))?.name,
    [ENTITY.LOCATION]: async (app, cid) => (await app?.Location?.getById?.(cid))?.name,
    [ENTITY.ROUTINE]:  async (app, cid) => (await app?.Routine?.getById?.(cid))?.name,
    [ENTITY.WATCH]:    async (app, cid) => (await app?.Watch?.getById?.(cid))?.name,
    // A DEVICE is a device: qualified by location like every other one, through
    // the same chokepoint the protocol cids use.
    [ENTITY.DEVICE]:   async (app, cid) => await app?.Device?.labelForDevice?.(cid),
    // A user is named to other people by their display name, never their email —
    // an address is a credential, and log lines get read aloud and pasted around.
    [ENTITY.USER]:     async (app, cid) => (await app?.UserService?.getById?.(cid))?.display_name,
    // ★ A WATCH SOURCE HAS NO NAME OF ITS OWN. The name a person recognises is
    // the watch that owns it — the same answer Disableable reaches for its
    // inventory rows via watchCidOfOwner, stated here so every other caller gets
    // it too rather than each one rediscovering that a source is nameless.
    [ENTITY.WATCH_SOURCE]: async (app, cid) => await _watchSourceName(app, cid),
};

/**
 * Entity kinds with NO name to resolve, declared rather than merely absent.
 *
 * The gap this closes: a prefix missing from _ENTITY_SOURCES is indistinguishable
 * from one that has nothing to say, so the map could quietly fall behind ENTITY
 * for months and the only symptom was a cid on someone's screen. Every prefix is
 * now either resolvable or listed here with the reason, and a test holds the two
 * lists together — so minting a new entity kind forces the decision at that time.
 *
 * ⚠ Listing something here is a claim that its cid NEVER reaches a person's eyes.
 * If one shows up in a log line or an alert, the fix is a resolver above, not
 * another entry here.
 */
export const NAMELESS_ENTITIES = Object.freeze({
    [ENTITY.ACTION]:    'a link row, named by the routine it points at',
    [ENTITY.ENTRY]:     'an organizer entry, reached through its own UI, which already has the title',
    [ENTITY.EVENT]:     'an event-log row — a correlation handle, never prose',
    [ENTITY.INTERLOCK]: 'a rule on a service, named by what it guards and what it reads',
    [ENTITY.INVITE]:    'a single-use token, deliberately opaque',
    [ENTITY.ITEM]:      'a line inside a to-do list — the item IS its own text',
    [ENTITY.NOTIF_LOG]: 'a delivery record — a correlation handle, never prose',
    [ENTITY.SEGMENT]:   'a span inside an Allow schedule, named by that schedule',
    [ENTITY.TIMER]:     'a running countdown, named by the watch that started it',
    [ENTITY.TOKEN]:     'a credential — must never be rendered at all',
});

/**
 * What a removed record was called (server/classes/managers/RemovedNames.js),
 * already qualified by its location. Read only once a live lookup has found
 * nothing, so a reference to something deleted is named rather than printed
 * as a cid. Null on the client and before the ledger loads.
 */
function _removedName(app, cid) {
    return app?.RemovedNames?.nameOf?.(cid) ?? null;
}

/** True when this entity prefix can be turned into a human name. */
export function hasNameResolver(prefix) {
    return Object.hasOwn(_ENTITY_SOURCES, prefix);
}

/** The owning watch's name for a source cid — see WATCH_SOURCE above. */
async function _watchSourceName(app, source_cid) {
    const row = await app?.Database?.get?.(
        `SELECT watch_cid FROM watch_source WHERE source_cid = ? LIMIT 1`, [source_cid]);
    if (!row?.watch_cid) return null;
    return (await app?.Watch?.getById?.(row.watch_cid))?.name;
}

// "Prefix.uuidv7" — the entity-cid shape. UUIDv7 is specific enough (version
// nibble 7, variant nibble 8–b) that this rarely false-matches free text.
const _ENTITY_CID_RE =
    /^([A-Za-z][A-Za-z0-9]*)\.([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;

/**
 * A routine's answer to its "?", ready to print beside its name — the server's
 * half of the client's paramValueLabel rule for a NAMED-RECORD answer.
 *
 * A Change Mode question is answered with the mode's cid, so a chain or a
 * derived name built from the raw answer read "Change mode: ?=Mode.019dd211-…".
 * A cid answer prints as its record's name; one that names nothing comes back
 * undefined, so routineDisplayName shows the bare "?" — the raw cid is worse
 * than saying nothing. Any other answer (a number, a command name) is returned
 * as it is.
 *
 * @param {object} app
 * @param {*}      value - the stored answer
 * @returns {Promise<*>}
 */
export async function answerName(app, value) {
    if (typeof value !== 'string' || !_ENTITY_CID_RE.test(value)) return value;
    const name = await cidName(app, value);
    return name === value ? undefined : name;
}

/**
 * Resolve a single composite ID to a human name. Async only because the location
 * segment needs a DB read; every other segment is in-memory. Returns the raw cid
 * when it names nothing in the current indexes.
 */
/**
 * A person as others see them named: their display name, else their email,
 * else their id. Null for no person (a timer, the system).
 */
export function personName(user) {
    if (!user?.user_id) return null;
    return user.display_name || user.email || user.user_id;
}

export async function cidName(app, cid) {
    if (!cid || typeof cid !== 'string') return cid;

    // Entity cid ("Curve.019f…") — resolve to the record's name via its manager.
    const entity = cid.match(_ENTITY_CID_RE);
    if (entity) {
        const resolver = _ENTITY_SOURCES[entity[1]];
        if (!resolver) return cid;
        try {
            const name = await resolver(app, cid);
            // ⚠ STRIPPED HERE, ONCE. The "·" says the SERVER wrote this text; it
            // is not part of the name, and a log line reading "Hold countdown
            // cleared for ·All Door Sensors" shows the bookkeeping to the person.
            // Every resolver above would otherwise have to remember to do it.
            return stripAutoName(name) || _removedName(app, cid) || cid;
        } catch {
            return _removedName(app, cid) || cid;
        }
    }

    const { protocol, node_cid, endpoint_cid, cluster_id, attribute_id, depth } = parseId(cid);
    const DS   = app?.DeviceService;
    const dict = app?.Dictionaries;

    const segments = [];
    let identity;   // the device's own name, qualified with its location below
    let location;   // resolved alongside identity — see the note below
    let member;     // a kit member's own part, after the kit's name

    // --- Identity segment: service type (endpoint) or node/fabric label ---
    if (depth >= 4) {
        const Endpoint = DS?.getEndpoint?.(endpoint_cid);
        if (!Endpoint) {
            // A removed service still has its name; anything else is not ours —
            // leave it untouched. The stored name is already qualified.
            identity = _removedName(app, endpoint_cid);
            if (!identity) return cid;
        } else {
            // A NAME A PERSON WROTE OUTRANKS ONE WE DERIVED. The card shows the
            // custom name, so a message that quotes the type instead describes one
            // service two ways — and the person reading the alert is looking at the
            // card. identityForEndpoint returns only the custom name (null for a
            // derived one), so the fallback below stays the normal path.
            const Identity = await app?.Device?.identityForEndpoint?.(endpoint_cid) ?? {};
            identity = Identity.service_name || endpointIdentity(app, Endpoint);
            location = Identity.location;
            // A kit member reads as its kit, then its own name: "Crawl space
            // (Crawl Space) - Humidity Sensor". The kit is what its card shows.
            if (Identity.kit_name) {
                member   = identity;
                identity = Identity.kit_name;
            }
        }
    } else if (depth === 3) {
        if (!DS?.getNode?.(node_cid)) {
            identity = _removedName(app, node_cid);
            if (!identity) return cid;
        } else {
            // A node self-labels from its first REPRESENTATIVE service's type —
            // matching the device label — falling back to product/vendor, then the
            // protocol. getEndpointsByNode is the raw index, so it still holds the
            // root/administrative endpoint and the node-scoped utility types; taking
            // [0] blindly labelled every Matter node after its root endpoint
            // ("Root Node"), since that endpoint sorts first on every node.
            const Node = DS.getNode(node_cid);
            const Endpoint = DS.getEndpointsByNode?.(node_cid)
                ?.find(ep => dict?.isRepresentativeEndpointType?.(protocol, ep.endpoint_type_id));
            // Same rule as the endpoint branch: a person's name first, then what we
            // can derive. Only the location comes back for a derived one.
            const Identity = await app?.Device?.identityForNode?.(node_cid) ?? {};
            location = Identity.location;
            identity = Identity.device_name
                || (Endpoint && _endpointTypeLabel(Endpoint) !== 'Service' && _endpointTypeLabel(Endpoint))
                || Node.product_name || Node.vendor_name || protocol;
        }
    } else if (depth === 2) {
        // Fabric-level: only resolve when a node actually lives under this fabric,
        // so a stray "Matter.js" in a message is never rewritten.
        const prefix = cid + '.';
        const owned = Object.keys(DS?.getAllNodes?.() ?? {}).some(nc => nc.startsWith(prefix));
        if (!owned) return cid;
        return protocol;   // protocol name is a proper noun — verbatim, not spaced
    } else {
        return cid;
    }

    // --- Location — resolved WITH the identity above, in the same read ---
    // Parenthesized onto the device's own name rather than appended as another
    // " - " segment: "Motion Sensor (Kitchen)" is the system-wide standard for
    // naming a device, so a cid must resolve to the same text the UI shows.
    //
    // ⚠ ALWAYS QUALIFIED, custom name or derived. A person names a service for
    // what it is, not where it is — five services on this server are called
    // "Door Sensor" — so the location is what makes the name identify one thing.
    // "The Door Sensor has been left Open" was a real alert on a house with five
    // of them. ★ The location is the FULL path, as on every surface.
    segments.push(qualifyLabel(identity, location));
    if (member) segments.push(member);

    // --- Cluster segment (raw dictionary name) ---
    if (depth >= 5) {
        segments.push(dict?.CLUSTER_DICT?.[protocol]?.[cluster_id]?.name || String(cluster_id));
    }
    // --- Attribute segment (raw dictionary name) ---
    if (depth >= 6) {
        segments.push(
            dict?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id]?.name || String(attribute_id)
        );
    }

    return segments.join(' - ');
}

/**
 * Build a regex that matches any composite ID beginning with a known protocol
 * (the CLUSTER_DICT keys — the authoritative in-memory protocol set). Anchoring
 * on real protocols keeps false positives rare, and cidName's resolve-or-return
 * behaviour makes any remaining ones harmless. Returns null before dictionaries
 * load (early boot), so logging stays raw until the indexes exist.
 */
function _cidRegex(app) {
    const protocols = Object.keys(app?.Dictionaries?.CLUSTER_DICT ?? {});
    if (protocols.length === 0) return null;
    const alt = protocols.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    // Two cid shapes:
    //   device — Protocol, then a fabric id, an optional node id, and up to three
    //            more segments for endpoint / cluster / attribute.
    //   entity — any Prefix followed by a UUIDv7 (Curve.019f…, Rout.…).
    //
    // ★ THE TWO HALVES OF A DEVICE CID ARE NOT THE SAME ALPHABET, and matching
    // them as though they were is how a log line ate the word after the cid.
    // Fabric and node ids are OPAQUE and may be hex (YoLink device ids are), so
    // they are alphanumeric; endpoint, cluster and attribute ids are dictionary
    // keys compared against spec numbers, so parseId parses them with parseInt
    // and they can only be DIGITS. A single alphanumeric rule let
    // "<cluster_cid>.command=MoveToLevel" match one segment too far, and the
    // extra word came back through parseInt as an attribute id of NaN —
    // "… - LevelControl - NaN=MoveToLevel". Encoding the same alphabet parseId
    // assumes makes any trailing WORD unmatchable, whatever punctuation a caller
    // has butted up against a cid.
    const device = `(?:${alt})\\.[A-Za-z0-9]+(?:\\.[A-Za-z0-9]+)?(?:\\.\\d+){0,3}`;
    const entity = `[A-Za-z][A-Za-z0-9]*\\.[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}`;
    return new RegExp(`\\b(?:${device}|${entity})\\b`, 'gi');
}

/**
 * Replace every composite ID embedded in a free-form string with its human name.
 * Unresolvable tokens are left untouched. Centralized so all user-facing text —
 * logs and alerts in particular — reads in device terms, never raw cids.
 */
export async function scrubCids(app, text) {
    if (!text || typeof text !== 'string') return text;
    const regex = _cidRegex(app);
    if (!regex) return text;
    const cids = [...new Set(text.match(regex) ?? [])];
    if (cids.length === 0) return text;
    // Longest first so a node cid never rewrites part of a longer endpoint cid.
    cids.sort((a, b) => b.length - a.length);
    let result = text;
    for (const cid of cids) {
        const name = await cidName(app, cid);
        if (name && name !== cid) result = result.split(cid).join(name);
    }
    return result;
}

// ============================================================================
// LOGGER
// ============================================================================
// Universal standalone log function. Works in any context — class methods,
// plain functions, domain objects, utility modules. No app context required
// to import; app is passed at call time so logging degrades gracefully when
// the database isn't available yet.
//
// Usage:
//   import { log } from '../Logger.js';
//   log(this.app, 'INFO', 'ClassName', 'message');
//   log(this.app, 'ERROR', 'ClassName', 'message', error);
//   log(app,      'INFO', 'SomeFunc',  'message', { key: 'value' });
//
// Logging is PURELY a developer diagnostic: console + system_log, nothing more.
// It never notifies anyone. See the note at the foot of _emitLog for why, and
// for the explicit calls that do tell a person.
//
// Levels:
//   FLOW  — high-frequency trace; console-suppressed, db-suppressed
//   DEBUG — detailed diagnostics; suppressed entirely unless debug mode is on
//   INFO  — normal operational events
//   WARN  — unexpected but recoverable
//   ERROR — failures requiring attention
//   LOG   — db-only (no console output)
//
// Debug mode: DEBUG-level logs are shown and stored only when debug mode is
// enabled (see setDebug). The server entrypoint turns it on via the `--debug`
// command-line flag (or DEBUG env var). When off, DEBUG calls are a no-op.
// ============================================================================

// Module-level debug switch. Off by default; flipped on at startup when the
// server is launched with --debug. Lives here so the standalone log() function
// can gate DEBUG output without needing app context.
let _debugEnabled = false;

/**
 * Mark an error as ALREADY REPORTED, and return it for `throw markReported(e)`.
 *
 * A failure that crosses layers gets caught, logged and re-thrown at each one,
 * so a single dead device produced one line from the protocol adapter, one from
 * the domain layer and one from the transport — three reports of one event, of
 * which only the middle knew which device it was about.
 *
 * The layer with the most context marks the error; layers above it re-throw
 * without logging. One failure, one line, written by whoever knew the most.
 */
/**
 * A JSON column read back as an object — {} for null, empty, unreadable, or
 * anything that is not an object. Never throws.
 *
 * ★ Three copies of this existed under three names: _tryParseJson in the
 * command layer, _tryParse in AutoName, _parseSettings in UserService. All
 * three answered the same question about the same kind of value — a params or
 * settings blob stored as text — and all three chose {} for the same reason:
 * a caller reaching straight for a key wants an absent key, not a crash.
 *
 * ⚠ {} IS THE RIGHT DEFAULT ONLY FOR AN OBJECT COLUMN. A spec, a segment list
 * or anything whose absence is meaningful must NOT come through here — those
 * want null so the reader can tell "unset" from "set to nothing" (see
 * TimeSpec.parseSpec, which is the other rule and returns null on purpose).
 *
 * @param {string|object|null} raw
 * @returns {object}
 */
export function parseJsonObject(raw) {
    const value = typeof raw === 'string'
        ? (() => { try { return JSON.parse(raw); } catch { return null; } })()
        : raw;
    // An array is not an object column's value. Every caller reaches for a
    // named key, so this reads the same either way — but saying so keeps the
    // function's name true.
    return (value && typeof value === 'object' && !Array.isArray(value)) ? value : {};
}

export function markReported(error) {
    if (error && typeof error === 'object') error.reported = true;
    return error;
}

/** True if a lower layer already logged this error. See markReported(). */
export function isReported(error) {
    return !!(error && typeof error === 'object' && error.reported);
}

/** Enable or disable DEBUG-level logging (console + database). */
export function setDebug(enabled) {
    _debugEnabled = !!enabled;
}

/** Whether DEBUG-level logging is currently enabled. */
export function isDebug() {
    return _debugEnabled;
}

/**
 * An Error as what a bug report needs: its message, its stack, and its cause,
 * at any depth inside the logged data. JSON.stringify writes an Error as `{}`,
 * and storing `.message` alone kept the symptom and threw away where it came
 * from. Use as JSON.stringify's replacer.
 */
function _errorReplacer(key, value) {
    if (!(value instanceof Error)) return value;
    const Detail_ = { message: value.message, stack: value.stack };
    if (value.code  !== undefined) Detail_.code  = value.code;
    if (value.cause !== undefined && value.cause !== value) Detail_.cause = value.cause;   // recursed into by the replacer
    return Detail_;
}

// How long a line's message, or its data, may be. Both can quote what someone
// sent, and one request wrote a 5 MB row. Far above anything the server logs on
// its own: a stack trace is a few thousand.
const _LOG_MAX_CHARS = 20_000;

function _clipLog(text) {
    if (text.length <= _LOG_MAX_CHARS) return text;
    return `${text.slice(0, _LOG_MAX_CHARS)}… (${text.length - _LOG_MAX_CHARS} more characters)`;
}

export function log(app, level, category, message, data = null) {
    // DEBUG output is gated behind debug mode — neither shown nor stored when off.
    if (level === 'DEBUG' && !_debugEnabled) return;

    // The instant is captured here and carried as a Date, so the cid-scrub
    // path below stamps the log CALL rather than the resolve. _emitLog decides
    // how it is rendered (console) and stored (DB) — two shapes, one instant.
    const at = new Date();

    // An Error prints its message, and its stack too on an ERROR line: the
    // console is where a live fault is read, and a message alone names no file.
    message = _clipLog(String(message));
    const dataStr = data
        ? _clipLog(String(data instanceof Error
            ? (level === 'ERROR' ? (data.stack ?? data.message) : data.message)
            : (typeof data === 'object' ? JSON.stringify(data, _errorReplacer, 2) : data)))
        : '';

    // Composite IDs must never reach a user, so any message or data carrying one
    // is resolved to human names (service - location - cluster ...) before it is
    // printed, stored, or alerted. Only cid-bearing lines take the async path —
    // ordinary log ordering is untouched. A failed resolve falls back to raw text.
    const regex  = _cidRegex(app);
    const hasCid = !!regex && (regex.test(message) || regex.test(dataStr));
    // Returns the stored write, for the one caller that must wait for it: the
    // crash handler, which closes the database right after. Everyone else
    // ignores it, and it never rejects.
    if (!hasCid) return _emitLog(app, level, category, at, message, dataStr, data);
    return Promise.all([scrubCids(app, message), scrubCids(app, dataStr)])
        .then(([m, d])  => _emitLog(app, level, category, at, m, d, data))
        .catch(()       => _emitLog(app, level, category, at, message, dataStr, data));
}

/**
 * Emit a fully-resolved log line to the console and the database. Split out of
 * log() so the cid-scrub path and the plain path share one emit.
 * `message`/`dataStr` are already cid-scrubbed; `data` is the original
 * structured payload, stored raw as diagnostic detail.
 */
function _emitLog(app, level, category, at, message, dataStr, data) {
    // LOG level writes to database only — keep the console clean
    if (level !== 'LOG') {
        // Local wall clock, not ISO: journald stamps the same line in the process
        // zone, and the server has one clock (see logStamp). Tail with `-o cat` to
        // drop journald's own prefix, which this line already answers for.
        console.log(`[${logStamp(at)}] [${level}] [${category}] ${message}${dataStr ? ': ' + dataStr : ''}`);
    }

    // Write to database once the schema is guaranteed (Server.js sets
    // schema_ready after migrations run — on a fresh install system_log
    // doesn't exist before that) and only while it is open: schema_ready
    // stays true after close(), and the lines logged during and after the
    // close have nowhere to be stored. Both reach the console regardless.
    if (level !== 'FLOW' && app?.Database?.schema_ready && app.Database.isConnected()) {
        return app.Database.run(
            'INSERT INTO system_log (timestamp, level, function, message, data) VALUES (?, ?, ?, ?, ?)',
            [
                at.toISOString(),   // stored as an instant; rendered on the reader's clock
                level,
                category,
                message,
                data ? _clipLog(JSON.stringify(data, _errorReplacer)) : null
            ]
        ).catch((err) => {
            console.error('LOG WRITE FAILED:', err.message);
        });
    }

    // NOTHING ELSE HAPPENS HERE — and that is the design.
    //
    // ERROR-level lines used to raise a user alert from this spot, which made
    // every one of the ~85 ERROR call sites email the admins and chime the
    // house. Two axes were being conflated: a log level is how loud a line is in
    // the DEVELOPER's log, while severity is how urgent something is for a
    // PERSON. A flaky cloud reconnect is a legitimate ERROR to log and a
    // non-event to a human, and no threshold on the log level can tell those
    // apart — which is why the fix is severance, not tuning.
    //
    // Telling a person is now always an explicit act:
    //   Notification.fireSubsystem  a subsystem transitioned (debounced by
    //                               HealthMonitor, once per transition)
    //   Notification.fireFault      the server hit something unrecoverable
    //   Notification.fireOffline    a device went offline / came back
    // All three ask the same question — does the chosen RESPONSE warrant
    // speaking at all — and then fire an editable system alert that decides
    // everything about how.
    // (fireCondition was the fourth until migration 0020 removed condition
    // detection — a leak or a smoke alarm is now a WATCH, which can also act on
    // it rather than only announcing it.)
    //
    // Everything logged here still reaches system_log, which is where developer
    // diagnostics belong; the admin log viewer is their surface, not email.
}

// ============================================================================
// UUIDv7 GENERATOR
// ============================================================================
// UUIDv7 is a time-ordered UUID that provides:
//   - Monotonically increasing values (good for database indexes)
//   - Millisecond precision timestamp
//   - Global uniqueness
//   - Sortable by creation time
//
// Format: xxxxxxxx-xxxx-7xxx-yxxx-xxxxxxxxxxxx
//   - First 48 bits: Unix timestamp in milliseconds
//   - Version 7 (position 13)
//   - Variant RFC 4122 (position 17)
//   - Remaining bits: random

/**
 * Generate a UUIDv7 string.
 * @returns {string} UUIDv7 in standard format (xxxxxxxx-xxxx-7xxx-yxxx-xxxxxxxxxxxx)
 */
export function uuidv7() {
    const now = Date.now();

    // Web Crypto (globalThis.crypto) is available in both Node 18+ and browsers,
    // so this stays isomorphic — the client bundles it without a Node 'crypto'
    // dependency, and both sides mint IDs in the same format.
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));

    // Set the timestamp (first 6 bytes = 48 bits, milliseconds since Unix epoch)
    bytes[0] = (now / 0x10000000000) & 0xff;
    bytes[1] = (now / 0x100000000)   & 0xff;
    bytes[2] = (now / 0x1000000)     & 0xff;
    bytes[3] = (now / 0x10000)       & 0xff;
    bytes[4] = (now / 0x100)         & 0xff;
    bytes[5] = now                   & 0xff;
    
    // Version 7 (0111 in binary): clear top 4 bits of byte 6, set to 0111
    bytes[6] = (bytes[6] & 0x0f) | 0x70;
    
    // Variant RFC 4122 (10xx in binary): clear top 2 bits of byte 8, set to 10
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20, 32)
    ].join('-');
}

/**
 * Extract the timestamp embedded in a UUIDv7.
 * @param {string} uuid - UUIDv7 string
 * @returns {Date}
 */
export function extractTimestamp(uuid) {
    const hex = uuid.replace(/-/g, '').slice(0, 12);
    return new Date(parseInt(hex, 16));
}

/**
 * Validate if a string is a valid UUID (any version).
 * @param {string} uuid
 * @returns {boolean}
 */
export function isValidUuid(uuid) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    return uuidRegex.test(uuid);
}

/**
 * Validate if a string is specifically a UUIDv7.
 * @param {string} uuid
 * @returns {boolean}
 */
export function isValidUuidv7(uuid) {
    if (!isValidUuid(uuid)) return false;
    if (uuid.charAt(14) !== '7') return false;
    if (!['8', '9', 'a', 'b'].includes(uuid.charAt(19).toLowerCase())) return false;
    return true;
}

// Default export for convenience
export default uuidv7;