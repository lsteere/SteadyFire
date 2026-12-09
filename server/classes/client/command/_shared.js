// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// COMMAND SHARED 
// ============================================================================
// Cross-cutting scaffolding used by the domain command handlers and the router:
// the CommandError type, param/manifest validation, the public-command set, and
// the arg-list / watch-attribute resolution helpers. One home for everything
// more than one handler section needs, so the logic lives in exactly one place.
// ============================================================================

import { ERRORS, CAP, LOG_EVENT, formatPascalCase, formatDurationWords } from '../../../../shared/Shared.js';
import { isProtocolCid, nodeCidOf, parseId, baseCid, splitAttrSuffix, buildId, eventTargetCid, ENTITY, TARGET, isGroupCid, isKitCid } from '../../../../shared/cid.js';
import { LEVEL, levelOfResponse, comparisonText } from '../../../../shared/Severity.js';
import { markedAction, answerColumns } from '../../../../shared/RoutineParam.js';
import { STEP } from '../../../../shared/RoutineBlocks.js';
import { enabledFlag, isEnabled, endpointIdentity, personName } from '../../../../shared/Utils.js';
import { SLUG } from '../../../../shared/Brand.js';
import { MIN_PASSWORD_LENGTH } from '../../../../shared/Password.js';
import { CID_REFERENCES } from '../../storage/CidReferences.js';
import { loadSteps } from '../../routine/Steps.js';
import { offeredToWatches } from '../../storage/Dictionaries.js';
import { reachesNobody, notifyGap as _notifyGapRule } from '../../../../shared/ChannelAvailability.js';


// ============================================================================
// COMMAND ERROR
// ============================================================================

export class CommandError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

// ============================================================================
// SHARED HELPER
// ============================================================================

/**
 * Validate that all required params are present.
 * Throws CommandError if any are missing.
 *
 * @param {object}   params
 * @param {string[]} fields
 */
export function requireParams(params, fields) {
    const missing = fields.filter(
        field => params?.[field] === undefined || params?.[field] === null
    );
    if (missing.length > 0) {
        throw new CommandError(ERRORS.MISSING_PARAMS, `Missing required: ${missing.join(', ')}`);
    }
}

/** What a client from before a storage change is told when it saves. */
export const OUT_OF_DATE = 'This app is out of date — reload it and save again.';

/**
 * The answer columns for a link or a Run Routine step as a client sent it —
 * the one translation every writer of an answer goes through (3072).
 *
 * ★ A client from before 3072 sends its answer inside `params`. Taking the rest
 * and dropping that would save the link UNANSWERED, silently, so it is refused,
 * and a reload fixes it — the 3009 precedent for watch-level run lists.
 *
 * @param {{answer?: *, params?: *}} item
 * @returns {{answer: string|null, answer_type: string|null}}
 */
export function answerFields(item) {
    if (item?.params != null) throw new CommandError(ERRORS.INVALID_REQUEST, OUT_OF_DATE);
    try {
        return answerColumns(item?.answer);
    } catch (error) {
        throw new CommandError(ERRORS.INVALID_REQUEST, error.message);
    }
}

/**
 * The person behind a command, as the event log records them: who pressed it
 * in the app. Rides the context as `by`, so every row the act causes — the
 * command, the routine it ran, the mode it switched — can name them.
 *
 * ★ THE NAME AS IT STOOD. Stored rather than looked up at read time, the same
 * way a watch's or routine's name is: an audit line reports the name that was
 * used, and a since-renamed or deleted account still says who it was.
 *
 * @param {object} [user] - the authenticated user_account row
 * @returns {{user_id: string, name: string}|null}
 */
export function actingPerson(user) {
    if (!user?.user_id) return null;
    return { user_id: user.user_id, name: personName(user) };
}

// Whose organizer entries a command acts on. A person acts only as themselves:
// the user_id they send is ignored, or anyone holding `organizer` could read and
// write another person's private entries. The agent (the 'ai' role) has no entries
// of its own and names the person it acts for.
export function isAgent(user) {
    return user?.role === 'ai';
}

export function actingUserId(params, user) {
    return isAgent(user) ? params?.user_id : user?.user_id;
}

// Enforce the password policy on a NEW password (set or change). Both credential
// entry points call this so the strength requirement can never drift between
// them — an earlier gap let the invite/bootstrap set-password path accept an
// empty or trivially short password while the change path required >= 8.
export function validateNewPassword(new_password) {
    if (typeof new_password !== 'string' || new_password.length < MIN_PASSWORD_LENGTH) {
        throw new CommandError(ERRORS.INVALID_REQUEST,
            `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
}

// Row-level ownership gate: the caller may act on their own user_id; anyone
// with the user-admin capability may act on anyone. (The command→capability
// map can't express per-row rules.) `user.caps` is the Set resolved by
// validateToken for this request.
export function requireSelfOrAdmin(target_user_id, user) {
    if (target_user_id !== user?.user_id && !(user?.caps?.has?.(CAP.USER_ADMIN))) {
        throw new CommandError(ERRORS.FORBIDDEN, "Cannot access another user's settings");
    }
}

// Rank gate for changing ANOTHER person's account: their role must sit at or
// below the caller's on the tier ladder (Authz.roleAtLeast). `user.admin` alone
// let an admin rewrite a dev's email and then force a reset, which mails the
// link to the new address — the dev account, policy editor and all, in two
// calls. The ladder already stops an admin GRANTING dev; this stops them
// TAKING one. Off-ladder identities ('ai') match only themselves, so its
// account is not changed from here either — taking it over would mean reading
// every person's notes. Your own account is always yours.
export function requireOutranks(app, target, user) {
    if (!target || target.user_id === user?.user_id) return;
    if (!app.Authz.roleAtLeast(user?.role, target.role)) {
        throw new CommandError(ERRORS.FORBIDDEN, 'You cannot change an account above your own');
    }
}

// True ONLY during genuine first-run bootstrap: no account anywhere has a
// password yet, so the very first admin may be created/claimed without an
// invite token. The instant any account has a password this returns false
// forever, making the system invite-only (the only way to claim a passwordless
// account becomes its emailed invite/reset link).
export async function isBootstrapWindow(app) {
    const row = await app.Database.get(
        `SELECT 1 AS ok FROM user_account WHERE password_hash IS NOT NULL LIMIT 1`
    );
    return !row;
}

// ============================================================================
// COMMAND MANIFEST — typed validation + self-description
// ============================================================================
// A command may be registered as a plain handler function (legacy) OR as
// { manifest, handler }. The manifest is a plain POJO describing the command:
//   { description, effect: 'read'|'write'|'control'|'destructive',
//     params: { name: { type, required, enum, min, max, description } },
//     returns }
// It is the single source of truth that drives central validation (here) and
// auto-generated MCP tool descriptors (manifestToMcpTool). Commands without a
// manifest skip validation, so migration is incremental and non-breaking.

function _checkType(type, val) {
    switch (type) {
        case 'string':  return typeof val === 'string';
        case 'integer': return Number.isInteger(val);
        case 'number':  return typeof val === 'number';
        case 'boolean': return typeof val === 'boolean';
        case 'array':   return Array.isArray(val);
        case 'object':  return typeof val === 'object' && val !== null && !Array.isArray(val);
        default:        return true;
    }
}

/**
 * Validate a params object against a manifest `params` spec.
 * Throws CommandError(MISSING_PARAMS) for absent required fields and
 * CommandError(INVALID_REQUEST) for type / enum / range violations.
 */
export function validateParams(paramSpec, params) {
    for (const [name, spec] of Object.entries(paramSpec)) {
        const val = params?.[name];
        if (val === undefined || val === null) {
            if (spec.required) {
                throw new CommandError(ERRORS.MISSING_PARAMS, `Missing required: ${name}`);
            }
            continue; // optional & absent — nothing more to check
        }
        if (spec.type && !_checkType(spec.type, val)) {
            throw new CommandError(ERRORS.INVALID_REQUEST, `Param "${name}" must be of type ${spec.type}`);
        }
        if (spec.enum && !spec.enum.includes(val)) {
            throw new CommandError(ERRORS.INVALID_REQUEST, `Param "${name}" must be one of: ${spec.enum.join(', ')}`);
        }
        if (spec.type === 'integer' || spec.type === 'number') {
            if (spec.min != null && val < spec.min) {
                throw new CommandError(ERRORS.INVALID_REQUEST, `Param "${name}" must be >= ${spec.min}`);
            }
            if (spec.max != null && val > spec.max) {
                throw new CommandError(ERRORS.INVALID_REQUEST, `Param "${name}" must be <= ${spec.max}`);
            }
        }
    }
}

function _jsonSchemaType(type) {
    switch (type) {
        case 'integer': return 'integer';
        case 'number':  return 'number';
        case 'boolean': return 'boolean';
        case 'array':   return 'array';
        case 'object':  return 'object';
        default:        return 'string';
    }
}

/**
 * Convert a command + manifest into an MCP tool descriptor. The `command`
 * field is retained (alongside the MCP-safe `name`) so the bridge can map a
 * tool call back to the original command string for dispatch.
 */
export function manifestToMcpTool(command, manifest) {
    const properties = {};
    const required   = [];
    for (const [name, spec] of Object.entries(manifest.params ?? {})) {
        const prop = { type: _jsonSchemaType(spec.type) };
        if (spec.enum)        prop.enum        = spec.enum;
        if (spec.description) prop.description  = spec.description;
        if (spec.min != null) prop.minimum      = spec.min;
        if (spec.max != null) prop.maximum      = spec.max;
        properties[name] = prop;
        if (spec.required) required.push(name);
    }
    return {
        name:        command.replace(/\./g, '_'),   // 'organizer.getActive' → 'organizer_getActive'
        command,                                     // original, for dispatch
        description: manifest.description ?? '',
        effect:      manifest.effect ?? 'read',
        inputSchema: { type: 'object', properties, required },
    };
}

// How this server names itself to an outside service — GitHub's update check,
// OpenStreetMap's place search, Open-Meteo's time zone lookup. One value, so
// every request says the same product name (Nominatim's usage policy requires
// an identifying User-Agent, and a generic one can be refused).
export const USER_AGENT = `${SLUG}-server`;

const _latestReleaseCache = new Map();   // repo -> { tag, expires }

export async function getLatestRelease(repo) {
    if (!repo) return null;
    const now    = Date.now();
    const cached = _latestReleaseCache.get(repo);
    if (cached?.tag && now < cached.expires) {
        return cached.tag;
    }
    try {
        const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
            headers: { 'Accept': 'application/vnd.github+json', 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) return cached?.tag ?? null;
        const data = await res.json();
        _latestReleaseCache.set(repo, { tag: data.tag_name ?? null, expires: now + 6 * 3600 * 1000 });
        return data.tag_name ?? null;
    } catch {
        return cached?.tag ?? null;
    }
}

// ============================================================================
// VERSION PRECEDENCE — semver §11
// ============================================================================
// ⚠ Every version we ship is a PRERELEASE ("0.2.0-alpha"), so the prerelease
// rules here are the ordinary path, not an edge case.
//
// The parser this replaces split on '.' and ran all three fields through
// Number(), which turned "0-alpha" into NaN. Since NaN !== NaN, an IDENTICAL
// patch field read as "these differ", and the NaN > NaN that followed answered
// false — so 0.2.0-alpha → 0.2.1-alpha reported NOT newer. A patch-level alpha
// release therefore left every installed box on a dark update badge, with no
// error logged anywhere to say why. Nothing about a silent false is debuggable,
// which is why this now implements the real rules instead of approximating them.
//
// The four rules, in the order applied below:
//   1. major, minor, patch compared numerically;
//   2. a version WITH a prerelease ranks BELOW the same version without one
//      (1.0.0-alpha < 1.0.0) — this is what makes a final release an upgrade
//      from every alpha of it;
//   3. otherwise dot-separated prerelease identifiers, left to right: numeric
//      ones compared as numbers, alphanumeric ones as ASCII, numeric ranking
//      below alphanumeric, and a longer list winning a tie of prefixes
//      (1.0.0-alpha < 1.0.0-alpha.1);
//   4. build metadata (+sha) carries no precedence and is discarded.
// ============================================================================

function _parseVersion(v) {
    // Tolerate the leading "v" of a git tag, and drop build metadata (rule 4).
    const text  = String(v).trim().replace(/^v/, '').split('+')[0];
    const dash  = text.indexOf('-');
    const core  = dash === -1 ? text : text.slice(0, dash);
    const pre   = dash === -1 ? ''   : text.slice(dash + 1);
    const parts = core.split('.').map(n => Number.parseInt(n, 10));

    return {
        // A non-numeric or absent field reads as 0 rather than NaN, so an
        // unparseable version compares as 0.0.0 instead of poisoning every
        // comparison it touches.
        core: [0, 1, 2].map(i => (Number.isInteger(parts[i]) ? parts[i] : 0)),
        pre:  pre === '' ? [] : pre.split('.'),
    };
}

// -1 / 0 / 1, comparing two prerelease identifier lists (rules 2 and 3).
function _comparePrerelease(a, b) {
    if (a.length === 0 && b.length === 0) return 0;
    if (a.length === 0) return  1;          // a is final, b is a prerelease of it
    if (b.length === 0) return -1;

    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const x = a[i];
        const y = b[i];
        if (x === undefined) return -1;     // shorter list loses a tie of prefixes
        if (y === undefined) return  1;

        const xIsNum = /^\d+$/.test(x);
        const yIsNum = /^\d+$/.test(y);
        if (xIsNum && yIsNum) {
            if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
        } else if (xIsNum !== yIsNum) {
            return xIsNum ? -1 : 1;         // numeric ranks below alphanumeric
        } else if (x !== y) {
            return x < y ? -1 : 1;          // ASCII order
        }
    }
    return 0;
}

function _compareVersions(a, b) {
    const pa = _parseVersion(a);
    const pb = _parseVersion(b);
    for (let i = 0; i < 3; i++) {
        if (pa.core[i] !== pb.core[i]) return pa.core[i] < pb.core[i] ? -1 : 1;
    }
    return _comparePrerelease(pa.pre, pb.pre);
}

// "Is b newer than a" — a is what is installed, b is what is on offer.
// Argument order is (b, a) deliberately: _compareVersions answers "does the
// first outrank the second", so this reads as "b outranks what is installed".
// The idiomatic _compareVersions(a, b) < 0 says the same thing with a sign that
// is one slip away from being silently inverted, and a silent inversion here is
// invisible — it just shows an update that does not exist, or hides one.
export function isNewerVersion(a, b) {
    if (!a || !b) return false;
    return _compareVersions(b, a) > 0;
}

// ============================================================================
// PUBLIC COMMANDS — bypass session token validation
// ============================================================================

export const PUBLIC_COMMANDS = new Set([
    'user.login',
    'user.setPassword',
    'system.ping',              // transport liveness probe — sent without a token by design
    'system.bootstrapStatus',   // lets the login page know whether to ask for a password
    'session.redeemHandoff',    // the handoff token IS the credential (Remote_Access_Design §4.4)
    'bluetooth.helperJoin',     // the pass IS the credential (Bluetooth_Helper_Design H2)
]);

// All a socket holding a helper pass may send (Bluetooth_Helper_Design C2): its
// relay's answers and events, which App.BluetoothRelay refuses for any relay
// but its own.
export const PASS_COMMANDS = new Set([
    'bluetooth.relayAnswer',
    'bluetooth.relayEvent',
]);

// ============================================================================
// ARG LIST BUILDER
// ============================================================================
// Shared async helper — resolves types and fetches enum/bitmap options for a
// flat list of cluster_command_arg_dict rows. Used by NODE_GET_CONTROL and
// COMMAND_GET_ARG_SCHEMA so the logic lives in exactly one place.

// Name-based arg suppression hook. Currently empty, and the right tool for a
// narrow job: an argument that is both non-mandatory and pure noise.
//
// It is NOT the tool for a mandatory argument. OptionsMask / OptionsOverride
// were hidden here once and every MoveToLevel began failing, because dropping a
// mandatory field from the schema only means nobody supplies it. They are now
// handled by ProtocolAdapter.reviseArgList, which replaces the pair with one
// checkbox per option bit AND puts the wire fields back on the send path.
const _ARG_SUPPRESSED_NAMES = new Set();

const _ARG_PRIMITIVE_MAP = {
    int8u: 'integer',  int16u: 'integer',  int32u: 'integer',  int64u: 'integer',
    int8s: 'integer',  int16s: 'integer',  int32s: 'integer',  int64s: 'integer',
    boolean:           'boolean',
    char_string:       'text',  long_char_string: 'text',
    percent:           'percent',  percent100ths: 'percent100ths',
    elapsed_s:         'integer',  temperature: 'integer',
    // Two quantities whose WIRE unit is not the unit anyone says them in: a
    // LevelControl Level is 0-254 and a color temperature is mireds, which run
    // backwards. Both keep their own input type all the way to the control,
    // which converts at its own boundary and stores what the wire wants. The
    // names are attribute_dict.conversion_type's, deliberately -- the read side
    // has called these same two quantities 'level' and 'color_temp' all along.
    level:             'level',    color_temp: 'color_temp',
    octet_string:      'suppressed',  long_octet_string: 'suppressed',
    node_id:           'suppressed',  group_id:    'suppressed',
    endpoint_no:       'suppressed',  fabric_idx:  'suppressed',
    vendor_id:         'suppressed',  devtype_id:  'suppressed',
    epoch_s:           'suppressed',  epoch_us:    'suppressed',
    posix_ms:          'suppressed',  systime_ms:  'suppressed',
};

// The unit a value is IN, read off the declared type — because for these types
// the unit IS the type. `elapsed_s` does not merely happen to hold seconds; the
// name says so, and a Duration rendered without it is a box that accepts 30 and
// leaves the user to guess whether the siren runs for half a minute or half a
// second.
//
// ⚠ DERIVED, NOT STORED, and deliberately so. `attribute_dict` carries a `unit`
// column because an attribute's unit is genuinely extra information (a Level is
// a percent, an int16u tells you nothing) — but a column here would be a second
// place to write down what the type already says, free to disagree with it and
// needing a row filled in for every duration anyone ever adds. Every argument of
// a self-describing type gets its unit for nothing, on every protocol at once.
const _ARG_UNIT_MAP = {
    elapsed_s: 'seconds',
};

/**
 * One command's argument schema, resolved — what we SEND, never the device's
 * reply fields (Dictionaries.commandArgs says why the direction matters).
 */
export async function argSchemaFor(app, protocol, cluster_id, command_id) {
    return _buildArgList(app, protocol, cluster_id,
        app.Dictionaries.commandArgs(protocol, cluster_id, command_id));
}

export async function _buildArgList(app, protocol, cluster_id, arg_rows) {
    // Live options can go stale between requests — a sound is added by copying a
    // .wav into a directory, with no save anywhere to hang a reload off. Both
    // schema callers come through here and both are a person opening an editor,
    // so this is the one place that has to ask. getArgOptions stays synchronous
    // (the adapter reads its own map); refreshing that map is the async half.
    await app.adapterFor(protocol)?.refreshArgOptions?.();

    const args = [];
    for (const row of arg_rows) {
        if (_ARG_SUPPRESSED_NAMES.has(row.name)) continue;
        const type_lc = (row.type ?? '').toLowerCase();
        let input_type;
        if (_ARG_PRIMITIVE_MAP[type_lc] !== undefined) {
            input_type = _ARG_PRIMITIVE_MAP[type_lc];
        } else if (/^int\d/.test(type_lc)) {
            input_type = 'integer';
        } else {
            const typeDef = app.Dictionaries?.CLUSTER_TYPE_DEF_DICT?.[protocol]?.[cluster_id]?.[row.type];
            if (!typeDef)                         input_type = 'suppressed';
            else if (typeDef.type_kind === 'enum')   input_type = 'enum';
            else if (typeDef.type_kind === 'bitmap') input_type = 'bitmap';
            else                                     input_type = 'complex';
        }
        if (input_type === 'suppressed' || input_type === 'complex') continue;

        // An argument whose choices are LIVE — a directory listing, not a
        // dictionary vocabulary. The adapter answers with the options
        // themselves, so the declared type only says how the VALUE travels
        // (a sound is a char_string) and the control becomes a picklist
        // regardless. See ProtocolAdapter.getArgOptions.
        const Live_options_ = app.adapterFor(protocol)?.getArgOptions?.(cluster_id, row.name) ?? null;
        if (Live_options_) input_type = 'option';

        const arg = {
            argument_id: row.argument_id,
            name:        row.name,
            input_type,
            // What to CALL it, when the protocol name is not the whole story.
            // Null (the default) leaves the client spacing `name` as it always
            // has — see ProtocolAdapter.getArgLabel for why this is a qualifier
            // and never a rename.
            label:       app.adapterFor(protocol)?.getArgLabel?.(cluster_id, row.name) ?? null,
            // Shown in the LABEL, once — "Duration (seconds)". The control never
            // repeats it beneath itself; see argLabel/argUnit in _argInput.jsx.
            unit:        _ARG_UNIT_MAP[type_lc] ?? null,
            is_optional: !!row.is_optional,
            is_nullable: !!row.is_nullable,
            // The sentence shown under the input. Two sources, one field, so
            // every surface that renders an argument explains it the same way:
            // the adapter speaks first (protocol semantics that must not leak
            // into the UI — LevelControl's 0–254 scale), and the dictionary's
            // own `notes` answer for everything else. Those notes were written
            // when each argument was seeded and then shown to nobody; a field
            // whose meaning is already written down should not need guessing at.
            hint:        app.adapterFor(protocol)?.getArgHint?.(cluster_id, row.name) ?? row.notes ?? null,
            // Conditional arguments — an argument the command declares but which
            // only means anything for certain values of another one. The adapter
            // states the rule; the editor evaluates it (argApplies) as the user
            // fills the form in. See ProtocolAdapter.getArgApplies.
            applies_when: app.adapterFor(protocol)?.getArgApplies?.(cluster_id, row.name) ?? null,
        };
        if (['integer', 'percent', 'percent100ths', 'level', 'color_temp'].includes(input_type)) {
            arg.min = row.min_value != null ? parseInt(row.min_value, 10) : null;
            arg.max = row.max_value != null ? parseInt(row.max_value, 10) : null;
            // Where the control OPENS, never what gets sent — absent still
            // means absent. Whatever a control is parked on reads as an answer
            // already given, so it has to be the answer that leaving it alone
            // would actually produce.
            //
            // The adapter wins over the column because its answer can be LIVE:
            // an untouched Volume resolves to the configured default volume,
            // which no dictionary row can keep true. Falling through to the
            // minimum is what "nobody said" means.
            const live  = app.adapterFor(protocol)?.getArgDefault?.(cluster_id, row.name);
            arg.default = live != null ? Math.round(live)
                        : row.default_value != null ? parseInt(row.default_value, 10)
                        : null;
        }
        if (Live_options_) {
            arg.options = Live_options_;
            // Same promise as the numeric default above — what the control is
            // parked on has to be what leaving it alone would actually play.
            const live = app.adapterFor(protocol)?.getArgDefault?.(cluster_id, row.name);
            arg.default = live ?? row.default_value ?? null;
        }
        if (input_type === 'enum') {
            arg.options = app.Dictionaries.getEnumValues(protocol, cluster_id, row.type)
                .map(r => ({ value: r.item_id, label: r.name }));
        } else if (input_type === 'bitmap') {
            arg.options = app.Dictionaries.getBitmapValues(protocol, cluster_id, row.type)
                .map(r => ({ value: r.item_id, label: r.name, bit_position: r.bit_position }));
        }
        args.push(arg);
    }
    // The adapter's last word on the SHAPE of the list, once every descriptor is
    // built — it may collapse several wire fields into the one decision they
    // actually represent. See ProtocolAdapter.reviseArgList.
    return app.adapterFor(protocol)?.reviseArgList?.(cluster_id, args) ?? args;
}

/**
 * The two things _resolveEndpointAttrRows needs to know about ONE endpoint's
 * clusters: which cluster ids they are, and which (cluster_id, attribute_id)
 * pairs the device actually exposes.
 *
 * ★ It is here rather than in each caller because the watch editor and the
 * routine editor were deriving it identically, six lines each, right before
 * handing the result to the same function — the catalog says what an endpoint
 * type COULD have and this says what this unit reported, so getting the two out
 * of step means offering a picker entry that can never match.
 *
 * ⚠ SINGLE ENDPOINT ONLY. The group variant builds its own across several
 * endpoints of the same type and then INTERSECTS them, which is a different
 * question with a different right answer (see WATCH_GET_GROUP_ATTRS).
 */
export function clusterSupport(epClusters) {
    const supportedAttrs = new Set();
    for (const Cluster of epClusters) {
        for (const attr_id of Cluster.getAttributeIds()) {
            supportedAttrs.add(`${Cluster.cluster_id}.${attr_id}`);
        }
    }
    return { cluster_ids: epClusters.map(cl => cl.cluster_id), supportedAttrs };
}

/**
 * The catalog's attribute rows for a set of an endpoint's clusters, as a picker
 * offers them: one row per attribute + mapped value (a numeric attribute is one
 * row with a null value), ordered by cluster, attribute and inbound value, each
 * value named by `adapterValues` (a device type's own wording over the generic
 * one).
 *
 * ★ READ FROM THE IN-MEMORY DICTIONARIES, never the tables (CLAUDE.md: no *_dict
 * query after start-up). attribute_dict, cluster_dict and cluster_adapter_dict
 * are all loaded at boot, and the catalog editor reloads what it changes.
 *
 * `kind` decides what may be offered: 'watch' — Dictionaries.offeredToWatches;
 * 'routine' — writable and not suppress_routine.
 */
export function _resolveEndpointAttrRows(app, { endpoint_type_id, protocol, cluster_ids, kind, supportedAttrs, keep_attribute_id = null }) {
    if (!cluster_ids || cluster_ids.length === 0) return [];
    const Dict = app.Dictionaries;
    // ⚠ FILTER WHAT MAY BE ADDED, NEVER WHAT IS SET. A picker that hides a value
    // the record ALREADY holds does not decline the choice — it silently unmakes
    // it, and here it unmakes it for real: the routine editor cannot match the
    // stored attribute against a list it is missing from, so it never loads the
    // value input, and the next Save writes the row back with its params gone.
    // One attribute is exempted, by id, and only when the caller names it: the
    // one this very row already points at. See pickableRoutines, which states
    // the same rule for the same reason.
    const kept = Attr_ => kind === 'routine' && keep_attribute_id != null
        && String(Attr_.attribute_id) === String(keep_attribute_id);
    const offered = Attr_ => kind === 'routine'
        ? (Attr_.is_writable && !Attr_.suppress_routine) || kept(Attr_)
        : offeredToWatches(Attr_);

    const rows = [];
    for (const cluster_id of [...new Set(cluster_ids)].map(Number).sort((a, b) => a - b)) {
        const cluster_name = Dict?.CLUSTER_DICT?.[protocol]?.[cluster_id]?.name ?? null;
        const Attrs_ = Object.values(Dict?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id] ?? {})
            .sort((a, b) => a.attribute_id - b.attribute_id);
        for (const Attr_ of Attrs_) {
            if (!offered(Attr_)) continue;
            if (supportedAttrs && !supportedAttrs.has(`${cluster_id}.${Attr_.attribute_id}`)) continue;
            const base = {
                cluster_id,
                cluster_name,
                attribute_id:       Attr_.attribute_id,
                attribute_name:     Attr_.name,
                // What the value IS, not just what it is called. A caller that
                // renders a value has to know a temperature from a plain
                // integer: the number shown is the user's unit and the number
                // stored is the system's, and nothing else on the row says
                // which conversion applies.
                attribute_type:     Attr_.type ?? null,
                // The attribute this one is the device's own RATING of
                // (migration 3054) — what the watch picker hides it behind.
                rates_attribute_id: Attr_.rates_attribute_id ?? null,
            };
            const values = Object.entries(Dict.adapterValues(protocol, cluster_id, Attr_.attribute_id, endpoint_type_id))
                .sort(([a], [b]) => _byInbound(a, b));
            if (values.length === 0) {
                rows.push({ ...base, inbound_value: null, internal_value: null });
                continue;
            }
            for (const [inbound_value, Row_] of values) {
                rows.push({ ...base, inbound_value, internal_value: Row_?.internal_value ?? null });
            }
        }
    }
    return rows;
}

// Inbound values are stored as text; order them as numbers where both are.
function _byInbound(a, b) {
    const x = Number(a), y = Number(b);
    return Number.isFinite(x) && Number.isFinite(y) ? x - y : String(a).localeCompare(String(b));
}

/**
 * A kit member's own service name — a typed one, else what its type and vendor
 * call it (endpointIdentity, cidName's own rule). How a kit's pickers tell two
 * members offering the same thing apart (an air thermometer and a pipe probe
 * both read Temperature), the way the kit's card does (managers/Device.js).
 *
 * @param {object} app
 * @param {string} endpoint_cid
 * @returns {Promise<string|null>}
 */
export async function kitMemberName(app, endpoint_cid) {
    const Identity_ = await app.Device?.identityForEndpoint?.(endpoint_cid) ?? {};
    return Identity_.service_name
        || endpointIdentity(app, app.DeviceService.getEndpoint(endpoint_cid))
        || null;
}

// Flat watch-attr list: one entry per resolved row, with value_category
// derived from whether the (cluster, attribute) has any mapped value.
// `cidFor(row)` builds the attribute_cid (endpoint- vs group-scoped).
export function _buildWatchAttrs(rows, cidFor) {
    const discreteKeys = new Set(
        rows.filter(r => r.internal_value !== null)
            .map(r => `${r.cluster_id}.${r.attribute_id}`)
    );
    return rows.map(row => ({
        attribute_cid:  cidFor(row),
        // The id rides along so a picker can name the row the way every other
        // surface names the attribute (the client's readingLabel).
        attribute_id:   row.attribute_id,
        cluster_name:   row.cluster_name,
        attribute_name: row.attribute_name,
        rates_attribute_id: row.rates_attribute_id ?? null,
        internal_value: row.internal_value,
        display_name:   row.internal_value,
        value_category: discreteKeys.has(`${row.cluster_id}.${row.attribute_id}`) ? 'discrete' : 'numeric',
    }));
}

/**
 * The cluster EVENTS an endpoint can be watched for, each with the fields a
 * condition can be set on.
 *
 * ⚠ AN EVENT IS NOT AN ATTRIBUTE, and the difference is why this exists at all:
 * an attribute has a value that can be read back and compared, while an event
 * is a happening whose detail lives in its PAYLOAD FIELDS. So the picker offers
 * an event plus one condition per field, not a single value.
 *
 * ⚠ Offered from the CATALOG, not from what the device reports. A Matter device
 * lists the attributes it supports, and WATCH_GET_ENDPOINT_ATTRS narrows to
 * those; there is no equivalent for events (EventList is deprecated), so a
 * cluster's presence on the endpoint is the only available filter. An event the
 * device never sends is therefore offerable — it simply never fires. Compare
 * project_declared_vs_reported: this is the "declared" side, knowingly.
 *
 * ★ Two kinds of field carry conditions. A field typed by an ENUM resolves to
 * names the payload also resolves to, so it offers those names (`values`) and a
 * stored condition matches what arrives. A PLAIN NUMBER — a button's
 * TotalNumberOfPressesCounted, a switch's NewPosition, a lock's UserIndex — is
 * offered with `numeric: true` and no values, and the editor gives it the same
 * comparison control a numeric attribute has (is / above / between …, matched
 * by Severity.matchesCondition). Structs, lists and SCALED numbers
 * (temperature, energy) are not offered: see Dictionaries.isPlainNumberType.
 *
 * @param {AutoServer} app
 * @param {string}     endpoint_cid
 * @param {string}     protocol
 * @param {object[]}   epClusters   - live Cluster objects on this endpoint
 * @returns {object[]} [{ event_cid, cluster_id, cluster_name, event_name, fields: [{field_id, name, values, numeric}] }]
 */
/**
 * One field of a device event, as a watch condition offers and describes it.
 * The ONE answer to "how is this field chosen", read by the editor's event list
 * and by a loaded watch's conditions, so the two cannot describe a stored
 * condition differently.
 *
 * Three kinds, in order of precedence:
 *   · choices — the DEVICE says exactly which values it can send (a button's
 *               press count, from its MultiPressMax): exact picks, each worded
 *               by the client. ProtocolAdapter.eventFieldChoices.
 *   · values  — an ENUM field: its catalog names.
 *   · numeric — a PLAIN NUMBER (Dictionaries.isPlainNumberType): a comparison.
 * Anything else has empty values and numeric false — offered to nothing.
 *
 * Only the field's name and type are ours; the choices are the protocol's.
 *
 * @returns {{field_id, name, values: string[], numeric: boolean, choices: object[]|null}|null}
 */
export function watchEventField(app, cluster_cid, event_id, field_id) {
    const { protocol, cluster_id } = parseId(cluster_cid);
    const Dict   = app.Dictionaries;
    const Field_ = Dict?.CLUSTER_EVENT_FIELD_DICT?.[protocol]?.[cluster_id]?.[event_id]?.[field_id];
    if (!Field_) return null;

    const base = { field_id: Number(field_id), name: Field_.name };
    const choices = app.adapterFor(protocol)?.eventFieldChoices?.(cluster_cid, Number(event_id), Field_.name) ?? null;
    if (choices) return { ...base, values: choices.map(c => c.value), numeric: false, choices };

    // Enum-only, and Dictionaries.getEnumValues enforces that: a struct field
    // (a lock's Credentials) would otherwise offer its MEMBER names as values.
    // The RAW catalog name is the value — it is what the adapter resolves an
    // arriving payload to; prettying is the client's business.
    const values  = Dict.getEnumValues(protocol, cluster_id, Field_.type).map(v => v.name);
    const numeric = values.length === 0 && Dict.isPlainNumberType(Field_.type);
    return { ...base, values, numeric, choices: null };
}

/**
 * Read beforehand what an adapter's eventFieldChoices answers from a cache —
 * today a lock's slot names, so a UserIndex can be offered as "Who" and a
 * timeline row can say who opened the door. Once per cluster, never per row;
 * the adapter caches and the lock invalidates on every change, so this costs a
 * device read only after a restart or a code change.
 *
 * A device that is not answering is not asked (it would only time out), and a
 * read that fails is not fatal: the describer then answers without names.
 *
 * @param {AutoServer} app
 * @param {string[]}   cluster_cids
 */
export async function warmEventFieldChoices(app, cluster_cids) {
    for (const cluster_cid of new Set(cluster_cids)) {
        const { protocol, node_cid } = parseId(cluster_cid);
        if (!app.DeviceService.getNode(node_cid)?.isAvailable()) continue;
        try { await app.adapterFor(protocol)?.credentialNames?.(cluster_cid); }
        catch { /* described without names */ }
    }
}

export function _buildWatchEvents(app, endpoint_cid, protocol, epClusters) {
    const Dict = app.Dictionaries;
    const events = [];

    for (const Cluster of epClusters) {
        const cluster_id  = Cluster.cluster_id;
        const catalog     = Dict?.CLUSTER_EVENT_DICT?.[protocol]?.[cluster_id] ?? {};
        const cluster_name = Dict?.CLUSTER_DICT?.[protocol]?.[cluster_id]?.name ?? String(cluster_id);
        const fieldDict   = Dict?.CLUSTER_EVENT_FIELD_DICT?.[protocol]?.[cluster_id] ?? {};

        for (const event_id of Object.keys(catalog).sort((a, b) => a - b)) {
            const Event_ = catalog[event_id];
            // Filters what may be ADDED only. A watch already aimed at a
            // suppressed event still resolves its name (resolveSourceDisplayValue).
            if (!Event_?.name || Event_.suppress_watch) continue;

            const cluster_cid = buildId(endpoint_cid, cluster_id);
            const fields = Object.keys(fieldDict[event_id] ?? {})
                .sort((a, b) => a - b)
                .map(field_id => watchEventField(app, cluster_cid, event_id, field_id))
                // A device-supplied list of ONE is a field with nothing to
                // choose (a plain button's only pressed position): left out —
                // unless the field may arrive EMPTY, when that one still tells
                // events apart (the lock's only named code, against a manual
                // turn that names nobody).
                .filter(f => f && (f.choices
                    ? f.choices.length > (fieldDict[event_id]?.[f.field_id]?.is_nullable ? 0 : 1)
                    : (f.values.length > 0 || f.numeric)));

            events.push({
                event_cid:    eventTargetCid(cluster_cid, Number(event_id)),
                cluster_id,
                cluster_name,
                event_name:   Event_.name,
                fields,
                // What to know before choosing it — ProtocolAdapter.watchEventNote.
                note:         app.adapterFor(protocol)?.watchEventNote?.(cluster_cid, Number(event_id)) ?? null,
            });
        }
    }
    return events;
}

/**
 * WHAT RUNS A ROUTINE — the one answer to that question, in all three kinds it
 * comes in, shared by the editor's "Run by" list, the delete-impact probe and
 * the protocol switch-off (managers/ProtocolSwitch.js).
 *
 * ★★ THREE KINDS, ONE ANSWER. It used to be two half-answers: this function
 * returned watches alone (so the editor's "Run by" list said "None" for a
 * routine a mode fired every night), while the delete probe open-coded a second
 * query for caller ROUTINES and asked about modes nowhere at all — deleting a
 * routine a mode ran was confirmed with no impact shown. Both halves were
 * looking at the same wiring and neither could see all of it, which is why the
 * three queries now live here together rather than at their call sites.
 *
 * ⚠ THE JOIN IS WHAT SAYS WHAT KIND OF OWNER A ROW IS — never a cid prefix
 * test. A watch and a mode both own rows in the unified `action` table keyed on
 * owner_cid; a watch's are owned by its SOURCES (each When carries its own Run,
 * 3009), which is what the watch_source hop resolves. Owners of a kind
 * neither query claims simply don't join, and a prefix that drifts from what the
 * data actually holds can't silently drop rows.
 *
 * A calling routine is the odd one out: it links through its own
 * `routine_action` step, not through `action`, so it is its own query.
 *
 * @returns {Promise<{watches: Array<{watch_cid, name}>,
 *                    modes:   Array<{mode_cid, name}>,
 *                    routines:Array<{routine_cid, name}>}>}
 */
export async function invokersOfRoutine(app, routine_cid) {
    const watches = await app.Database.all(
        `SELECT DISTINCT w.watch_cid, w.name
         FROM action a
         JOIN watch_source ws ON ws.source_cid = a.owner_cid
         JOIN watch w ON w.watch_cid = ws.watch_cid
         WHERE a.action_cid = ?`,
        [routine_cid]
    );

    // A mode's select/deselect lists. DISTINCT because one mode may run the same
    // routine on BOTH events — that is one invoker named twice, not two.
    const modes = await app.Database.all(
        `SELECT DISTINCT m.mode_cid, m.name
         FROM action a
         JOIN mode m ON m.mode_cid = a.owner_cid
         WHERE a.action_cid = ?`,
        [routine_cid]
    );

    const routines = await app.Database.all(
        `SELECT DISTINCT r.routine_cid, r.name
         FROM routine r
         JOIN routine_action ra ON ra.routine_cid = r.routine_cid
         WHERE ra.action_type = ?
           AND ra.target_routine_cid = ?`,
        [STEP.RUN_ROUTINE, routine_cid]
    );

    return { watches, modes, routines };
}

/**
 * WHAT A DELETE WOULD LEAVE DANGLING — the watches and routines that AIM at
 * this cid, by name, so a confirm dialog can name them back.
 *
 * ★ EXACT OR PREFIX, and the caller must say which. A group cid is globally
 * unique and names a target row exactly; a node cid names nothing directly —
 * everything aims at a cluster or endpoint BELOW it, so the probe has to match
 * the prefix or it reports a clean delete for a device three routines depend
 * on. Two handlers each wrote the pair of queries out, one `=` apart, and a
 * third writing them fresh has a coin-flip chance of picking the wrong one.
 *
 * ⚠ NOT CidReferences.referencesTo, which is the registry-driven USAGE LENS
 * behind the Behaviors card — every kind of thing that points at a record,
 * collapsed, with enabled state and no names. This is the narrow question a
 * DELETE asks, and it is narrow deliberately: the dialog distinguishes what
 * merely dangles (a watch, re-pointable) from what the following sweep
 * DESTROYS, which NODE_REMOVE counts separately by walking CID_REFERENCES for
 * the delete/null_out policies. Widening this to the full lens would merge two
 * outcomes the user needs told apart.
 *
 * @param {object}  app
 * @param {string}  cid
 * @param {boolean} [prefix]  match everything below the cid as well as the cid
 * @returns {Promise<{watches: object[], routines: object[]}>}
 */
export async function danglingIfDeleted(app, cid, prefix = false) {
    const match = prefix ? 'LIKE ?' : '= ?';
    const value = prefix ? `${cid}.%` : cid;

    const [watchRows, routineRows] = await Promise.all([
        app.Database.all(
            `SELECT DISTINCT t.watch_cid, t.name
             FROM watch t
             JOIN watch_source ts ON ts.watch_cid = t.watch_cid
             WHERE ts.target_cid ${match}`, [value]),
        app.Database.all(
            `SELECT DISTINCT r.routine_cid, r.name
             FROM routine r
             JOIN routine_action ra ON ra.routine_cid = r.routine_cid
             WHERE ra.target_cid ${match} OR ra.annunciator_cid ${match}`, [value, value]),
    ]);

    return {
        watches:  watchRows.map(r   => ({ watch_cid:   r.watch_cid,   name: r.name })),
        routines: routineRows.map(r => ({ routine_cid: r.routine_cid, name: r.name })),
    };
}

/**
 * WHAT A DELETE WOULD DESTROY — the registry columns whose rows do not survive
 * this cid, counted, so the confirm dialog can name them.
 *
 * The other half of the pair above, and the same EXACT-OR-PREFIX rule applies
 * for the same reason: a node cid names nothing directly, a group cid names its
 * row exactly.
 *
 * ★ COUNTED THROUGH CID_REFERENCES, NEVER A HAND LIST. The previous hand-written
 * version of this surface was stale on the day it was written (it missed
 * service_interlock), which is what moved it onto the registry — and then the
 * node handler was the only caller, so deleting a GROUP reported nothing at all
 * while the sweep behind it dropped that group's favourites and pending timers.
 *
 * ⭐⭐ A ROW IS IDENTIFIED BY table AND column, NOT BY TABLE. service_settings
 * appears twice with two different meanings — the service's own settings row
 * (endpoint_cid) versus ANOTHER service pointing at this one as its override
 * indicator (override_indicator_cid) — and collapsing them to the table name
 * printed the first meaning twice and never mentioned the second. The client
 * keys its wording off the pair for exactly this reason (remapLabels.js).
 *
 * ⚠ NO `accepts` FILTER, DELIBERATELY. In prefix mode the subject is a NODE
 * while every row matched sits on an ENDPOINT below it, so filtering on the
 * subject's own authority would discard every entry there is. A cid is
 * unambiguous, so the comparison itself is the filter.
 *
 * Only `delete` and `null_out` are destructive; `flag`, `keep` and `or_member`
 * leave the row in place and are reported by danglingIfDeleted instead. `device`
 * and `device_service` are structural ownership, not something a user loses.
 *
 * @param {object}  app
 * @param {string}  cid
 * @param {boolean} [prefix]  match everything below the cid as well as the cid
 * @returns {Promise<Array<{table: string, column: string, count: number}>>}
 */
export async function discardsIfDeleted(app, cid, prefix = false) {
    const discards = [];

    for (const Reference of CID_REFERENCES) {
        if (Reference.policy !== 'delete' && Reference.policy !== 'null_out') continue;
        if (Reference.table === 'device' || Reference.table === 'device_service') continue;

        const where  = prefix
            ? `${Reference.column} = ? OR ${Reference.column} LIKE ?`
            : `${Reference.column} = ?`;
        const params = prefix ? [cid, `${cid}.%`] : [cid];

        try {
            const row = await app.Database.get(
                `SELECT COUNT(*) AS n FROM ${Reference.table} WHERE ${where}`, params);
            if (row?.n > 0) {
                discards.push({ table: Reference.table, column: Reference.column, count: row.n });
            }
        } catch { /* a table this database has not migrated yet */ }
    }

    return discards;
}

/**
 * HOW MANY ROUTINES A WATCH RUNS — as SQL, correlated to `watch t`.
 *
 * ★★ A WATCH'S RUN LISTS ARE OWNED BY ITS SOURCES, never by the watch (3009):
 * each When carries its own Run, and a watch whose Whens must ALL be true
 * carries one Run written onto every source. So the count is DISTINCT routines
 * across the sources — counting rows would call an all-of watch with three
 * Whens and one Run "3 routines". Both WATCH_GET_ALL and the System Monitor
 * inventory read this, which is why it is one constant.
 *
 * `enabled_routine_count` is the same routines narrowed to the ones dispatch
 * will actually run (a.enabled = 1). Zero here while routine_count is not zero
 * is the "fires but runs nothing" case both readers flag.
 *
 * ⚠ Requires the watch table to be aliased `t`.
 */
/**
 * Replace one modifier type's rows for one owner, wholesale.
 *
 * ★★ watch_mod AND routine_mod ARE SIBLINGS, and this is the write side of that.
 * One row per referenced cid, which is what each table's primary key
 * (<owner>_cid, modifier, ref_cid) has always described; the wire still carries
 * `mode_cids` / `schedule_allow_cids` as an array, only the storage differs.
 * The two tables had a copy of this each — identical down to the entry parsing —
 * and the routine one was written when Allow learned to gate routines (2079),
 * against the watch one it was modelled on.
 *
 * An entry is either a bare cid (in force — what any older client sends) or
 * `{ cid, enabled }` for a modifier the user has parked. Accepting both is what
 * lets one write path serve every caller without being told which kind it is;
 * BOTH modifier types send the second shape now.
 *
 * ⚠ WHOLESALE REPLACEMENT MEANS A PARKED ROW SURVIVES A SAVE ONLY IF THE CLIENT
 * SENDS ITS FLAG BACK. That is why the read side projects through readAllMods
 * (and the routine projection reads `enabled` alongside `ref_cid`) — drop the
 * flag on the read and the very next save silently re-enables every modifier the
 * user switched off. The rule is stated here, once, for both tables.
 *
 * ⚠ `entries === undefined` MEANS "NOT MENTIONED", NOT "NONE". An update that
 * says nothing about a modifier type must leave it alone; only an explicit empty
 * array clears it. The routine side guarded this internally and the watch side
 * at its call sites — same rule, two places, so it lives here now.
 *
 * `table` and `owner_column` are caller literals, never anything a user supplies.
 */
export async function replaceMods(tx, { table, owner_column, owner_cid, modifier, entries,
                                        now = new Date().toISOString() }) {
    if (entries === undefined) return;

    await tx.run(
        `DELETE FROM ${table} WHERE ${owner_column} = ? AND modifier = ?`,
        [owner_cid, modifier]
    );
    for (const entry of entries ?? []) {
        const ref_cid = typeof entry === 'string' ? entry : entry?.cid;
        const enabled = typeof entry === 'string' ? 1 : enabledFlag(entry?.enabled);
        if (!ref_cid) continue;
        await tx.run(
            `INSERT INTO ${table} (${owner_column}, modifier, ref_cid, created_at, enabled)
             VALUES (?, ?, ?, ?, ?)`,
            [owner_cid, modifier, ref_cid, now, enabled]
        );
    }
}

export const WATCH_ROUTINE_COUNTS_SQL = `
    (SELECT COUNT(DISTINCT a.action_cid) FROM action a
      WHERE a.owner_cid IN (SELECT source_cid FROM watch_source
                             WHERE watch_cid = t.watch_cid)) AS routine_count,
    (SELECT COUNT(DISTINCT a.action_cid) FROM action a
      WHERE a.enabled = 1
        AND a.owner_cid IN (SELECT source_cid FROM watch_source
                             WHERE watch_cid = t.watch_cid)) AS enabled_routine_count`;

/**
 * WHAT A SUBJECT'S TIMELINE IS MADE OF.
 *
 * ★ Two facts about a subject decide its whole event query, and they belong
 * together: HOW its cid matches a row, and WHICH event types are worth showing.
 * They used to be one hardcoded `event_type IN (…)` literal beside one
 * `target_cid LIKE` — correct for the only subject that existed, a device, and
 * silently wrong for anything else. A mode's cid names a row EXACTLY (there is
 * nothing below it to prefix-match) and the type that matters is its own.
 *
 * ⚠ THE TYPE LIST IS PART OF THE SUBJECT, NOT A GLOBAL. That literal is what
 * made an "empty View Events" surprising once already — a device whose only
 * cluster is Identify has no row of any listed type, and the card was empty by
 * construction rather than broken. Keeping the list beside the match rule is
 * what stops the two drifting apart again.
 *
 * A device subject also carries its NODE: online/offline rows are recorded
 * against the node_cid, above the endpoint, and belong on the timeline of every
 * service that node serves.
 */
const EVENT_SUBJECT = Object.freeze({
    // An endpoint owns everything beneath it — cluster, attribute, event.
    endpoint: Object.freeze({
        match: 'prefix',
        types: [LOG_EVENT.ATTRIBUTE_CHANGE, LOG_EVENT.OVERRIDE_HOLD, LOG_EVENT.CLUSTER_EVENT, LOG_EVENT.BAND],
    }),
    node: Object.freeze({
        match: 'exact',
        types: [LOG_EVENT.NODE_STATUS],
    }),
    [ENTITY.MODE]: Object.freeze({
        match: 'exact',
        types: [LOG_EVENT.MODE_CHANGE],
    }),
    // A calculated reading has no endpoint above it; its band changes are
    // recorded against its own cid.
    [ENTITY.CALC]: Object.freeze({
        match: 'exact',
        types: [LOG_EVENT.BAND],
    }),
});

/**
 * The WHERE fragment selecting every row that belongs to these subjects.
 *
 * Each cid contributes one clause built from its kind. A cid of a kind with no
 * timeline contributes NOTHING rather than matching everything — an unknown
 * subject showing the whole log would be the loudest possible failure.
 *
 * @param {string[]} cids - subject cids (endpoint cids, entity cids)
 * @returns {{where: string, params: string[]}} `where` is '0 = 1' when nothing matched
 */
/**
 * The Event Viewer's TIDY view: rows whose attribute or event is flagged
 * hide_by_default are left out. Built from the in-memory dictionaries at read
 * time, so it applies to rows already in the log and follows Device Catalog
 * edits at once.
 *
 * ★ A HIDDEN ROW THAT CAUSED SOMETHING STAYS. A watch fired by a hidden event
 * (a StateChange, an InitialPress) links its chain to that row, and a chain
 * pointing at an invisible row reads as broken.
 *
 * Attribute rows are keyed by the cid's cluster.attribute suffix; event rows by
 * cluster suffix plus the event NAME, which is what new_value holds.
 *
 * @returns {{where: string, params: Array}}
 */
export function tidyEventWhere(app) {
    const hidden = [];
    const params = [];

    for (const [protocol, Clusters_] of Object.entries(app.Dictionaries?.ATTRIBUTE_DICT ?? {})) {
        for (const [cluster_id, Attrs_] of Object.entries(Clusters_)) {
            for (const [attribute_id, Attr_] of Object.entries(Attrs_)) {
                if (!Attr_?.hide_by_default) continue;
                hidden.push('(event_type = ? AND target_cid LIKE ?)');
                params.push(LOG_EVENT.ATTRIBUTE_CHANGE, `${protocol}.%.${cluster_id}.${attribute_id}`);
            }
        }
    }
    for (const [protocol, Clusters_] of Object.entries(app.Dictionaries?.CLUSTER_EVENT_DICT ?? {})) {
        for (const [cluster_id, Events_] of Object.entries(Clusters_)) {
            for (const Event_ of Object.values(Events_)) {
                if (!Event_?.hide_by_default) continue;
                hidden.push('(event_type = ? AND target_cid LIKE ? AND new_value = ?)');
                params.push(LOG_EVENT.CLUSTER_EVENT, `${protocol}.%.${cluster_id}`, Event_.name);
            }
        }
    }

    if (hidden.length === 0) return { where: '1 = 1', params: [] };
    return {
        where: `(NOT (${hidden.join(' OR ')}) OR EXISTS ` +
               `(SELECT 1 FROM event_log caused WHERE caused.parent_event_id = event_log.event_id))`,
        params,
    };
}

export function eventSubjectWhere(cids) {
    const clauses = [];
    const params  = [];

    const add = (subject, cid, value) => {
        const list = subject.types.map(() => '?').join(', ');
        clauses.push(`(target_cid ${subject.match === 'prefix' ? 'LIKE' : '='} ? AND event_type IN (${list}))`);
        params.push(value, ...subject.types);
    };

    const seen = new Set();
    for (const cid of cids ?? []) {
        if (!cid || seen.has(cid)) continue;
        seen.add(cid);

        if (isProtocolCid(cid)) {
            const { depth, node_cid } = parseId(cid);
            if (depth >= 4) {
                add(EVENT_SUBJECT.endpoint, cid, `${cid}.%`);
                // The node's own rows, once per node however many of its
                // endpoints were asked for.
                if (node_cid && !seen.has(node_cid)) {
                    seen.add(node_cid);
                    add(EVENT_SUBJECT.node, node_cid, node_cid);
                }
                continue;
            }
            if (depth === 3) { add(EVENT_SUBJECT.node, cid, cid); continue; }
            continue;
        }

        const subject = EVENT_SUBJECT[cid.split('.')[0]];
        if (subject) add(subject, cid, cid);
    }

    return clauses.length > 0
        ? { where: `(${clauses.join(' OR ')})`, params }
        : { where: '0 = 1', params: [] };
}

// ============================================================================
// LIVE ATTRIBUTE BOUNDS
// ============================================================================

/**
 * The usable min/max for a writable attribute, or {min:null,max:null}.
 *
 * attribute_dict carries min/max, but for the attributes that most need bounds
 * they are the PROTOCOL's type limits rather than the device's: a Matter
 * setpoint reads min_value -27315 (absolute zero in centi-°C) with no maximum
 * at all. A control built from those spans −273° to infinity.
 *
 * The device knows better, and says so in sibling attributes — which sibling is
 * protocol knowledge, so the adapter answers that via getAttrLimits() and no
 * cluster number appears here. Values come back already resolved (Celsius, not
 * centi-°C), because they are read through the same Cluster the UI reads.
 *
 * @param {AutoServer} app
 * @param {object} Cluster      - live Cluster for the attribute's cluster_cid
 * @param {string} protocol
 * @param {number} cluster_id
 * @param {number} attribute_id
 * @returns {{min: number|null, max: number|null}}
 */
export function _liveAttrBounds(app, Cluster, protocol, cluster_id, attribute_id) {
    const empty  = { min: null, max: null };
    const limits = app.adapterFor(protocol)?.getAttrLimits?.(cluster_id, attribute_id);
    if (!limits || !Cluster) return empty;

    const min = Cluster.getAttribute(limits.min_attr_id);
    const max = Cluster.getAttribute(limits.max_attr_id);
    return {
        min: min != null ? min : null,
        max: max != null ? max : null,
    };
}

// Group resolved rows by (cluster, attribute), collecting mapped values into
// value_options[]. Returns one entry per attribute.
/**
 * Narrow one attribute's value list to what the target device can actually be
 * set to. A no-op unless an adapter states a rule for that attribute.
 *
 * ★ THE SERVICE PAGE AND THE ROUTINE EDITOR MUST OFFER THE SAME VALUES. They
 * did not: the page showed the five modes a CoolingAndHeating thermostat can
 * reach, the editor all nine SystemMode declares, and a routine could be
 * authored to set a mode the device would refuse. One rule now, in
 * DeviceService.allowedAttrValues.
 *
 * ⚠ FILTER WHAT MAY BE ADDED, NEVER WHAT IS SET — the same rule
 * _resolveEndpointAttrRows states for attributes, and it bites harder here. A
 * routine already holding a value the gate would drop cannot match it against
 * the list, so the editor never loads the input and the next Save writes the
 * row back with its params gone. `keep_value` is the caller naming the value
 * that row already holds; it stays in the list whatever the gate says.
 *
 * @param {AutoServer}          app
 * @param {string}              cluster_cid
 * @param {number}              attribute_id
 * @param {Array<{internal_value: *}>} value_options
 * @param {*}                   keep_value - the stored value, exempt from the gate
 * @returns {Array} the same option objects, filtered
 */
export function _gateValueOptions(app, cluster_cid, attribute_id, value_options, keep_value = null) {
    if (!value_options || value_options.length === 0) return value_options;

    const allowed = app.DeviceService?.allowedAttrValues?.(cluster_cid, attribute_id) ?? null;
    if (!allowed) return value_options;

    return value_options.filter(o =>
        allowed.has(String(o.internal_value))
        || (keep_value != null && String(o.internal_value) === String(keep_value)));
}

export function _groupAttrValueOptions(rows) {
    const attrMap = new Map();
    for (const row of rows) {
        const key = `${row.cluster_id}.${row.attribute_id}`;
        if (!attrMap.has(key)) {
            attrMap.set(key, {
                cluster_id:     row.cluster_id,
                cluster_name:   row.cluster_name,
                attribute_id:   row.attribute_id,
                attribute_name: row.attribute_name,
                attribute_type: row.attribute_type,
                value_options:  [],
            });
        }
        if (row.internal_value !== null) {
            attrMap.get(key).value_options.push({
                internal_value: row.internal_value,
                display_name:   row.internal_value,
            });
        }
    }
    return [...attrMap.values()];
}

// ============================================================================
// ROUTINE PARAMETER DESCRIPTOR
// ============================================================================

/**
 * What the value input for a routine's "?" should look like.
 *
 * A routine may leave one value for its caller to supply, and the caller is a
 * watch, a Do-schedule time-frame or a mode — surfaces that know nothing about
 * clusters, attributes or argument types. This answers the only question they
 * need to ask: what control do I show, and what may the user put in it.
 *
 * The shape returned is the SAME arg shape the routine editor already renders
 * (input_type / options / min / max / is_nullable / hint), so one input
 * component serves the routine editor and every call site. A second shape here
 * would have meant a second set of inputs to keep in step.
 *
 * @returns {Promise<object|null>} the descriptor, or null when this routine
 *                                asks for nothing.
 */
export async function _buildRoutineParam(app, routine_cid, seen = new Set()) {
    const actions = await loadSteps(app.Database, routine_cid);

    // The mark may sit on several action lines — they all take the same value,
    // so ONE of them defines the question. Which one is markedAction's to say,
    // not this function's: param_type and param_options answer from the same
    // call, and they used to pick the asking line by their own separate rules.
    const marked = markedAction(actions);
    if (!marked) return null;

    const { action, slot, key } = marked;
    if (slot === 'command') return await _describeCommandChoice(app, action);
    if (slot === 'target')  return await _describeModeChoice(app);
    // input_type 'message', not 'text': the sentence a caller supplies is a
    // TEMPLATE the executor renders, so it is answered with the token-picker
    // field the routine editor writes it in. Described here rather than looked
    // up — it is what the step IS, and no dictionary holds it.
    if (slot === 'message') return { name: 'Message', input_type: 'message' };
    // A Run Routine step handing its "?" down asks the called routine's
    // question. `seen` ends a chain of routines that call each other.
    if (slot === 'answer') {
        if (seen.has(routine_cid)) return null;
        seen.add(routine_cid);
        return await _buildRoutineParam(app, action.target_routine_cid, seen);
    }

    if (action.action_type === STEP.WRITE_ATTRIBUTE) return await _describeAttrParam(app, action);
    // ⚠ NOT EVERY MARKED ROW IS A CLUSTER COMMAND, and assuming so is how the
    // askable sentence came to describe nothing: a Tell Someone step carries
    // no target_cid and no command, so the command path resolved an empty
    // protocol, returned null, and the prompt rendered a loading line that
    // vanished into an empty box. A row whose own action type knows what its
    // fields are must be asked FIRST.
    if (action.action_type === STEP.NOTIFY) return await _describeNotifyParam(app, action, key);
    return await _describeCommandParam(app, action, key);
}

/**
 * The "?" on a Play argument of a Tell Someone step, described from the Play
 * command of the annunciator this step speaks through — exactly what the
 * routine editor renders for the same field. (A "?" on the sentence is the
 * `message` slot, described in _buildRoutineParam.)
 */
async function _describeNotifyParam(app, action, key) {
    const cluster_cid = annunciatorClusterCid(app, action.annunciator_cid);
    if (!cluster_cid) return null;

    return await _describeCommandParam(
        app, { ...action, target_cid: cluster_cid, command: 'Play' }, key);
}

/**
 * The cluster a Play argument should be described from, given what the step
 * stores. Resolved the same three ways the executor resolves it — a concrete
 * speaker, a group (any member describes the argument, since a group is only
 * assembled from like clusters), or the '@speaker' sentinel, which only the
 * Local adapter can answer.
 *
 * ★ EXPORTED because the annunciator LIST answers the same question for the
 * routine editor. The editor fetches a Play schema from whatever the step
 * points at, and '@speaker' names no endpoint to fetch it from — so the list
 * carries the sentinel's resolution with it. Two resolvers would be two answers
 * to "which speaker is the default", and the one that drifts is the one
 * describing arguments the other speaker does not have.
 */
export function annunciatorClusterCid(app, annunciator_cid) {
    if (!annunciator_cid) return null;
    if (annunciator_cid === TARGET.SPEAKER) {
        return app.Local?.annunciatorClusterCid(app.config?.default_audio_device) ?? null;
    }
    if (isGroupCid(annunciator_cid)) {
        return app.Group?.getGroup(annunciator_cid)?.members?.[0] ?? null;
    }
    return annunciator_cid;
}

/**
 * Which server setting stops one of this routine's announcements reaching
 * ANYBODY — 'speaker', 'tts', 'email' — or null when none does.
 *
 * ★★ ONE COMPUTER OF THIS FACT, FOR BOTH PROJECTIONS. The list (the Monitor's
 * inventory) and the detail (a routine's own card) ask the same question, and
 * the last time a `broken.*` flag was computed twice the two drifted
 * immediately: `needs_home_location` was list-only, so a NEW sun-anchored record
 * — which is upserted from the DETAIL response — graded itself healthy. Both
 * callers take this function.
 *
 * ⚠ A DISABLED STEP IS NOT COUNTED. A switched-off action is downstream of a
 * decision the user already made, which is the same rule Inventory states for
 * switched-off records, and a routine whose only speaking step is parked is not
 * broken by a missing speaker.
 *
 * `actions` rows need `action_type`, `channels` (loadSteps / attachNotifyRows),
 * `annunciator_cid` and `enabled`.
 */
export function notifyGap(app, actions) {
    const Base_ = app.Notification?.channelFacts?.() ?? {};

    for (const action of actions ?? []) {
        if (action.action_type !== STEP.NOTIFY) continue;
        if (!isEnabled(action.enabled)) continue;

        const Facts_  = {
            ...Base_,
            // Resolved the same way the executor resolves it, so the card cannot
            // call a step broken that would in fact have sounded.
            speaker_configured: !!annunciatorClusterCid(app, action.annunciator_cid),
        };
        if (!reachesNobody(action.channels, Facts_)) continue;

        const gap = _notifyGapRule(action.channels, Facts_);
        if (gap) return gap;
    }
    return null;
}

/**
 * The commands a caller may be asked to NAME for one step target — what a "?"
 * in the command slot offers — or null when there is no such choice.
 *
 * ★★ ONE RULE FOR BOTH SIDES OF THE QUESTION. The editor offers the mark by
 * counting these (is_askable, ROUTINE_GET_ENDPOINT_ACTIONS) and the caller's
 * picklist is built from them (_describeCommandChoice). They were two copies
 * kept in step by comments, and a kit fell between them: it was never offered,
 * and could not have been answered if it had been.
 *
 * A KIT that can be operated (an opener and a door) is asked between the
 * door's two states — the names a kit step stores, which Kit.operateTo reaches
 * by pressing only when the door is in the other one.
 *
 * A CLUSTER is asked between getCommandChoicesByAttribute's commands, so a
 * cluster that grows a command grows an option with no code here changing.
 * Commands that take arguments never appear — an answer is a bare NAME and
 * carries no Level. ⚠ NOT getStateCommandsByAttribute, which answers which
 * STATES a service can be put into: Toggle names no state and is still a good
 * answer. One commanded attribute per cluster in every case built so far; if a
 * cluster ever commands two, the first is the question and the rest are not.
 *
 * A group is never asked: it is neither, so this answers null.
 *
 * @returns {Promise<{name: string, commands: string[]}|null>}
 */
export async function askableChoice(app, target_cid) {
    if (isKitCid(target_cid)) {
        const Op_ = await app.Kit?.operable(target_cid);
        if (!Op_) return null;
        const { protocol, cluster_id, attribute_id } = parseId(Op_.head_cid);
        const ad = app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id];
        return { name: ad?.name ?? 'State', commands: Op_.states };
    }

    if (!app.DeviceService.getCluster(target_cid)) return null;
    const { protocol, cluster_id } = parseId(target_cid);
    const byAttribute = app.DeviceService.getCommandChoicesByAttribute(target_cid);
    const [attribute_id, commands] = Object.entries(byAttribute)[0] ?? [];
    if (!commands || commands.length === 0) return null;

    const ad = app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[Number(attribute_id)];
    return {
        name:     ad?.name ?? app.Dictionaries?.CLUSTER_DICT?.[protocol]?.[cluster_id]?.name ?? 'State',
        commands: commands.map(c => c.command_name),
    };
}

/**
 * The "?" in place of the COMMAND — a picklist of the commands the caller may
 * name (Lock/Unlock, On/Off/Toggle, a garage door's Open/Closed). Which ones is
 * askableChoice's to say.
 *
 * The options carry command NAMES with no labels. 'LockDoor' is an identifier
 * and has no business in front of a person, but the word that replaces it is
 * i18n and lives on the client; input_type 'command' is how this says so.
 */
async function _describeCommandChoice(app, action) {
    const choice = await askableChoice(app, action.target_cid);
    if (!choice) return null;
    return {
        name:       choice.name,
        input_type: 'command',
        options:    choice.commands.map(value => ({ value })),
    };
}

/**
 * The "?" in place of a Change Mode step's MODE — a picklist of the server's
 * modes.
 *
 * ★ input_type 'option', not a type of its own. 'option' already means "a string
 * value the server has labelled", which is exactly what a mode cid and its name
 * are, and ArgInput's picklist renders it today with nothing added. A 'mode'
 * input type would be a second name for a control that already exists — the
 * KIND of value is a separate question, answered by param_type, and that is
 * where 'mode' belongs.
 *
 * ⚠ THE LABEL COMES FROM HERE, unlike _describeCommandChoice's. A command name
 * is an identifier the client translates; a mode's name is something the user
 * typed, so no client-side rule can produce it and shipping bare cids would put
 * one in front of a person.
 *
 * "Clear active mode" is deliberately not an option. It is a different action
 * type (clear_mode), and a caller that wants no mode simply doesn't run this.
 */
async function _describeModeChoice(app) {
    const modes = await app.Mode?.getAllModes() ?? [];
    if (modes.length === 0) return null;
    return {
        name:       'Mode',
        input_type: 'option',
        options:    modes.map(m => ({ value: m.mode_cid, label: m.name })),
    };
}

/** The "?" in a write_attribute action — a picklist or a bounded number. */
async function _describeAttrParam(app, action) {
    const { protocol, cluster_id, endpoint_cid } = parseId(action.target_cid ?? '');
    const attribute_id = action.attribute_id;
    if (attribute_id == null) return null;

    const ad = app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id];
    const Ep = app.DeviceService.getEndpoint(endpoint_cid);

    // Mapped values make it a picklist; anything else is a number. Same test
    // ROUTINE_GET_ENDPOINT_ACTIONS uses, asked of one attribute.
    const rows = _resolveEndpointAttrRows(app, {
        endpoint_type_id: Ep?.endpoint_type_id,
        protocol,
        cluster_ids: [cluster_id],
        kind: 'routine',
    });
    const entry   = _groupAttrValueOptions(rows).find(a => a.attribute_id === attribute_id);
    // Narrowed to what this device accepts, so the editor offers what the
    // service page offers. The value this action ALREADY holds is exempt — see
    // _gateValueOptions.
    const options = _gateValueOptions(app, action.target_cid, attribute_id,
        entry?.value_options ?? [], action.args?.value ?? null);

    if (options.length > 0) {
        return {
            name:        ad?.name ?? action.command ?? 'Value',
            input_type:  'option',   // string-valued, unlike a command's int enum
            options:     options.map(o => ({ value: o.internal_value, label: o.display_name })),
            is_nullable: !!ad?.is_nullable,
        };
    }

    const Cluster = app.DeviceService.getCluster(action.target_cid);
    const live    = _liveAttrBounds(app, Cluster, protocol, cluster_id, attribute_id);

    return {
        name:        ad?.name ?? action.command ?? 'Value',
        input_type:  'integer',
        // Live device limits win; the dict's are the protocol's type range and
        // are worse than nothing for a control (see _liveAttrBounds).
        min:         live.min,
        max:         live.max,
        // `type` travels with the unit because for a temperature the unit is not
        // ours to state: the dict says °C, the value the user works in follows
        // their own setting, and only the client knows which. Bounds arrive in
        // Celsius for the same reason and are converted there.
        type:        ad?.type ?? null,
        unit:        ad?.unit ?? null,
        precision:   ad?.precision ?? null,
        is_nullable: !!ad?.is_nullable,
    };
}

/** The "?" in a cluster-command action — one arg out of that command's schema. */
async function _describeCommandParam(app, action, arg_name) {
    const { protocol, cluster_id } = parseId(action.target_cid ?? '');

    const commands   = app.Dictionaries?.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {};
    const command_id = Object.values(commands).find(c => c.name === action.command)?.command_id;
    if (command_id == null) return null;

    const args = await argSchemaFor(app, protocol, cluster_id, command_id);
    return args.find(a => a.name === arg_name) ?? null;
}

// ============================================================================
// TARGET REACHABILITY
// ============================================================================

/**
 * Which of a record's targets are unreachable RIGHT NOW.
 *
 * This is a fact, not a severity: it says which cids point at an offline node,
 * and the client turns that into a level through the shared matrix. Sending the
 * fact rather than a stamped level is the same rule the rest of severity
 * follows, and it is why a policy edit costs a re-render instead of a
 * rebroadcast.
 *
 * Computed on every read and stored NOWHERE. It used to live in
 * watch.is_broken / routine_action.is_broken, written when a node dropped and
 * cleared when one came back — which meant an unrelated recovery could erase a
 * genuine dangling flag sharing the column, and a node that dropped while the
 * server was down was never flagged at all. Deriving it removes both failure
 * modes: there is no write to lose and no clear to mistime.
 *
 * Group targets expand to their members, because a group is unreachable exactly
 * when a member is. That expansion is why this lives on the server — the client
 * has no membership table to consult.
 *
 * ★ A device set to IGNORE IS NEVER UNAVAILABLE, and this is the only place that
 * rule may live. "Ignore" is the user saying that device going dark is not an
 * event; a routine that touches it must not then report "a device this routine
 * uses is offline", because that is the same event wearing a different hat. The
 * rule was briefly duplicated into the System Monitor's own copy of this
 * function — so the Monitor stayed quiet while the cards kept complaining about
 * the very same device. There is one implementation now, and every surface that
 * asks the question gets the same answer by construction.
 *
 * @param {AutoServer} app
 * @param {(string|null|undefined)[]} target_cids
 * @param {{members: Map, importance: Map}} [ctx] prefetched lookups, for callers
 *        resolving many records at once (see buildUnavailableContext). Omit and
 *        the function reads what it needs itself.
 * @returns {Promise<string[]>} the offline, non-ignored subset, deduped
 */
export async function unavailableCids(app, target_cids, ctx = null) {
    const targets = [...new Set((target_cids || []).filter(Boolean))];
    if (targets.length === 0) return [];

    // A group watch source stores "Group.<uuid>:<attribute_id>", so the group cid
    // has to come out of the composite before it can be matched against
    // cluster_group_member — otherwise the IN () matches nothing and a group whose
    // member is offline reports as fully reachable.
    const groupCids = [...new Set(targets.filter(cid => !isProtocolCid(cid)).map(baseCid))];
    const concrete  = new Set(targets.filter(isProtocolCid));

    if (groupCids.length > 0) {
        if (ctx?.members) {
            for (const gc of groupCids) for (const cid of (ctx.members.get(gc) ?? [])) concrete.add(cid);
        } else {
            const ph   = groupCids.map(() => '?').join(', ');
            const rows = await app.Database.all(
                `SELECT cluster_cid FROM cluster_group_member
                 WHERE cluster_group_cid IN (${ph})`,
                groupCids
            );
            for (const row of rows) concrete.add(row.cluster_cid);
        }
    }

    // Report the MEMBER that is down rather than the group that named it. A group
    // cid resolves to no node, so reporting it would cost the caller the device —
    // and with it the importance the record inherits, and the name to show.
    // Reachability itself is DeviceService.isTargetAvailable — one rule, so this
    // and Routine's pre-flight check can never disagree about whether a target is
    // dark. The node_cid is still resolved here because the importance lookup
    // below is keyed by it.
    const dark = [];
    for (const cid of concrete) {
        const node_cid = nodeCidOf(cid);
        if (!node_cid) continue;
        if (app.DeviceService?.isTargetAvailable(cid) === false) dark.push({ cid, node_cid });
    }
    if (dark.length === 0) return [];

    // ★ Drop the ones the user told us not to care about. Read here rather than
    // by the caller so no surface can forget it — see the note above.
    const importance = ctx?.importance ?? await _nodeImportance(app, dark.map(d => d.node_cid));
    return dark
        .filter(d => levelOfResponse(importance.get(d.node_cid)) > LEVEL.NOMINAL)
        .map(d => d.cid);
}

/** node_cid → its response, for the nodes named. One query. */
async function _nodeImportance(app, node_cids) {
    const cids = [...new Set(node_cids.filter(Boolean))];
    if (cids.length === 0) return new Map();
    const rows = await app.Database.all(
        `SELECT node_cid, importance FROM node WHERE node_cid IN (${cids.map(() => '?').join(',')})`,
        cids
    );
    return new Map(rows.map(r => [r.node_cid, r.importance]));
}

/**
 * Prefetch what unavailableCids needs, for callers resolving MANY records.
 *
 * Every list projection loops records and asks the same two questions of the
 * same small tables; without this each record costs its own round trip. Purely
 * an optimisation — passing the result changes no answer, which is the property
 * that lets one implementation serve both the per-record and the bulk callers.
 */
export async function buildUnavailableContext(app) {
    const members = new Map();
    for (const row of await app.Database.all(
        `SELECT cluster_group_cid, cluster_cid FROM cluster_group_member`)) {
        if (!members.has(row.cluster_group_cid)) members.set(row.cluster_group_cid, []);
        members.get(row.cluster_group_cid).push(row.cluster_cid);
    }
    const importance = new Map(
        (await app.Database.all(`SELECT node_cid, importance FROM node`))
            .map(r => [r.node_cid, r.importance]));
    return { members, importance };
}

/**
 * Resolve the display_value for a single `watch_source` row. Only device
 * sources (cluster/group) carry a mappable value; schedule/moment sources have
 * no value to resolve and return null.
 *
 * Shared by the watch projections (WATCH_GET / WATCH_GET_ALL) and the watch
 * auto-name deriver, which must render a source exactly the way the client
 * shows it — a second copy of this lookup would let the stored name and the
 * on-screen source row disagree about the same condition.
 */
export async function resolveSourceDisplayValue(app, source) {
    // An EVENT source reads as the happening it watches for, not as a value: an
    // event has no before and after to compare, so "LockOperation" IS what the
    // row has to say. Resolved through the loaded catalog rather than stored on
    // the row, so the name follows the dictionary like every other label — and
    // so nothing downstream has to fall back to printing the cid.
    if (source.target_type === 'event') {
        const { cid, attribute_id: event_id } = splitAttrSuffix(source.target_cid ?? '');
        const { protocol, cluster_id } = parseId(cid ?? '');
        const Event_ = app.Dictionaries?.CLUSTER_EVENT_DICT?.[protocol]?.[cluster_id]?.[event_id];
        return Event_?.name ? formatPascalCase(Event_.name) : (source.internal_value ?? null);
    }
    // A band When reads as its band: "Pipes sweating", "Poor or worse".
    // English, like every stored name.
    if (source.target_type === 'band') {
        const Band_ = app.Watch?.bandOfSource(source);
        if (!Band_) return 'no band chosen';
        return source.comparison_operator === 'gte' ? `${Band_.name} or worse` : Band_.name;
    }
    if (source.fire_mode === 'schedule_do' ||
        (source.target_type && source.target_type !== 'cluster' && source.target_type !== 'group')) {
        return null;
    }
    if (!source.target_cid || source.internal_value == null) return source.internal_value;

    // ★ A COMPARISON READS AS ONE: "is above 20". This returned the bare
    // number, so "Temperature > 20" came back from a reload — and went into the
    // watch's derived name — as "Temperature → 20", with its operator gone.
    // Only a condition just added in the editor, still carrying the client's
    // own text, said what it compared. Same words as the editor (the shared
    // COMPARISONS table), so the row reads the same before and after.
    const op = source.comparison_operator ?? 'eq';
    if (op !== 'eq' || _isNumericSource(app, source)) {
        return comparisonText(op, source.internal_value, source.threshold_value);
    }

    // A named value reads as itself: the stored value IS the catalog's
    // internal name ('Open'). (A lookup here once matched internal_value
    // against internal_value and handed the same string back.) A state that
    // must last says for how long: "Open for at least 10 minutes".
    return Number(source.held_seconds) > 0
        ? `${source.internal_value} for at least ${formatDurationWords(Number(source.held_seconds))}`
        : source.internal_value;
}

/**
 * Does a device source compare a NUMERIC reading? From the loaded dictionary;
 * a group answers for the cluster its members share.
 */
function _isNumericSource(app, source) {
    const { cid, attribute_id } = splitAttrSuffix(source.target_cid);
    const at = isGroupCid(cid)
        ? (app.Group?.getGroup(cid)?.members?.[0] ?? null)
        : source.target_cid;
    if (!at) return false;
    const parsed = parseId(at);
    const attr_id = isGroupCid(cid) ? attribute_id : parsed.attribute_id;
    return app.Dictionaries?.ATTRIBUTE_DICT?.[parsed.protocol]?.[parsed.cluster_id]?.[attr_id]
        ?.value_category === 'numeric';
}

/**
 * When did we last hear ANYTHING from this node?
 *
 * Read from the event log rather than stored, because storing it was the bug:
 * `node.last_seen` was written only by the sync loop, so it recorded when the
 * node was last interviewed (Matter) or when the server last booted (YoLink,
 * Local) and never what its name promised. Dropped in migration 2068.
 *
 * ★ THE RANGE IS THE WHOLE SUBTREE, and it is a range so the index can serve
 * it. Every cid beneath a node is the node_cid plus '.' plus more, and '/' is
 * the byte after '.', so [node_cid, node_cid + '/') is exactly this node and
 * its descendants. It cannot spill into a sibling: node 4's range ends at
 * `…4/`, and `…47` sorts after that because '7' is above '/'. A LIKE with a
 * wildcard would have needed the same care and could not use
 * idx_event_log_target_time.
 *
 * @returns {Promise<string|null>} ISO timestamp, or null if nothing is logged
 */
export async function nodeLastSeen(app, node_cid) {
    if (!node_cid) return null;
    const Row = await app.Database.get(
        `SELECT MAX(timestamp) AS ts FROM event_log
          WHERE target_cid >= ? AND target_cid < ?`,
        [node_cid, node_cid + '/']
    );
    return Row?.ts ?? null;
}
