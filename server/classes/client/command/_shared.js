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

import path from 'path';
import { fileURLToPath } from 'url';
import { ERRORS, CAP } from '../../../../shared/Shared.js';
import { isProtocolCid, nodeCidOf, parseId, baseCid } from '../../../../shared/cid.js';
import { LEVEL, levelOfResponse } from '../../../../shared/Severity.js';

const _dirname          = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_PATH         = path.resolve(_dirname, '../../../..');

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

// Minimum length for any password the user sets. Single source of truth so the
// invite/bootstrap claim path and the self-service change path share one policy.
export const MIN_PASSWORD_LENGTH = 8;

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

// Guard for Matter-only operations (commissioning, Wi-Fi / Thread credentials).
// When the Matter adapter is disabled via config, app.Matter is null — throw a
// clean, typed error instead of a raw TypeError.
export function requireMatter(app) {
    if (!app.Matter) {
        throw new CommandError(ERRORS.MATTER_NOT_ENABLED, 'Matter adapter is not enabled');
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
        name:        command.replace(/\./g, '_'),   // 'note.getFlagged' → 'note_getFlagged'
        command,                                     // original, for dispatch
        description: manifest.description ?? '',
        effect:      manifest.effect ?? 'read',
        inputSchema: { type: 'object', properties, required },
    };
}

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
            headers: { 'Accept': 'application/vnd.github+json', 'User-Agent': 'auto-server' },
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

// Semver-ish "is b newer than a" — good enough for X.Y.Z release tags.
export function isNewerVersion(a, b) {
    if (!a || !b) return false;
    const pa = String(a).replace(/^v/, '').split('.').map(Number);
    const pb = String(b).replace(/^v/, '').split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if ((pb[i] ?? 0) !== (pa[i] ?? 0)) return (pb[i] ?? 0) > (pa[i] ?? 0);
    }
    return false;
}

// ============================================================================
// PUBLIC COMMANDS — bypass session token validation
// ============================================================================

export const PUBLIC_COMMANDS = new Set([
    'user.login',
    'user.setPassword',
    'system.ping',              // transport liveness probe — sent without a token by design
    'system.bootstrapStatus',   // lets the login page know whether to ask for a password
]);

// ============================================================================
// ARG LIST BUILDER
// ============================================================================
// Shared async helper — resolves types and fetches enum/bitmap options for a
// flat list of cluster_command_arg_dict rows. Used by NODE_GET_CONTROL and
// COMMAND_GET_ARG_SCHEMA so the logic lives in exactly one place.

// Name-based arg suppression hook. Currently empty: OptionsMask /
// OptionsOverride used to be hidden here, but they are mandatory on commands
// like MoveToLevel — hiding them with no default substitution made every such
// command fail server-side validation. They now flow to the client and render
// as bitmap checkbox groups (unchecked == 0, the safe default). Add a name here
// only for args that are both non-mandatory and pure noise.
const _ARG_SUPPRESSED_NAMES = new Set();

const _ARG_PRIMITIVE_MAP = {
    int8u: 'integer',  int16u: 'integer',  int32u: 'integer',  int64u: 'integer',
    int8s: 'integer',  int16s: 'integer',  int32s: 'integer',  int64s: 'integer',
    boolean:           'boolean',
    char_string:       'text',  long_char_string: 'text',
    percent:           'percent',  percent100ths: 'percent100ths',
    elapsed_s:         'integer',  temperature: 'integer',
    octet_string:      'suppressed',  long_octet_string: 'suppressed',
    node_id:           'suppressed',  group_id:    'suppressed',
    endpoint_no:       'suppressed',  fabric_idx:  'suppressed',
    vendor_id:         'suppressed',  devtype_id:  'suppressed',
    epoch_s:           'suppressed',  epoch_us:    'suppressed',
    posix_ms:          'suppressed',  systime_ms:  'suppressed',
};

export async function _buildArgList(app, protocol, cluster_id, arg_rows) {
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

        const arg = {
            argument_id: row.argument_id,
            name:        row.name,
            input_type,
            is_optional: !!row.is_optional,
            is_nullable: !!row.is_nullable,
            // Protocol-specific display hint (units/scale), supplied by the
            // adapter so Matter field semantics don't leak into the UI.
            hint:        app[protocol]?.getArgHint?.(cluster_id, row.name) ?? null,
        };
        if (input_type === 'integer' || input_type === 'percent' || input_type === 'percent100ths') {
            arg.min = row.min_value != null ? parseInt(row.min_value, 10) : null;
            arg.max = row.max_value != null ? parseInt(row.max_value, 10) : null;
        }
        if (input_type === 'enum' || input_type === 'bitmap') {
            const value_rows = await app.Database.all(
                `SELECT item_id, name, bit_position FROM cluster_type_value_dict
                 WHERE protocol = ? AND cluster_id = ? AND type = ?`,
                [protocol, cluster_id, row.type]
            );
            if (input_type === 'enum') {
                arg.options = value_rows.sort((a, b) => a.item_id - b.item_id)
                    .map(r => ({ value: r.item_id, label: r.name }));
            } else {
                arg.options = value_rows.sort((a, b) => a.bit_position - b.bit_position)
                    .map(r => ({ value: r.item_id, label: r.name, bit_position: r.bit_position }));
            }
        }
        args.push(arg);
    }
    return args;
}

// Resolve one row per (cluster, attribute, value) for an endpoint's clusters,
// with the endpoint-specific adapter override (cluster_adapter_dict) winning
// over the universal endpoint_type_id=0 row. Written DB-portably: ROW_NUMBER()
// instead of Postgres DISTINCT ON, and IN(...) instead of = ANY(array).
// `kind` selects the suppression filter: 'watch' or 'routine' (routine also
// requires writable attributes). Single-cluster callers pass [cluster_id].
// `supportedAttrs` (Set of "cluster_id.attribute_id") restricts the result to
// the attributes the device actually exposes.
export async function _resolveEndpointAttrRows(app, { endpoint_type_id, protocol, cluster_ids, kind, supportedAttrs }) {
    if (!cluster_ids || cluster_ids.length === 0) return [];
    const placeholders = cluster_ids.map(() => '?').join(', ');
    const filter = kind === 'routine'
        ? 'ad.is_writable = 1 AND (ad.suppress_routine IS NULL OR ad.suppress_routine = 0)'
        : '(ad.suppress_watch IS NULL OR ad.suppress_watch = 0)';
    const rows = await app.Database.all(
        `SELECT cluster_id, cluster_name, attribute_id, attribute_name, inbound_value, internal_value
         FROM (
             SELECT ad.cluster_id,
                    cd.name  AS cluster_name,
                    ad.attribute_id,
                    ad.name  AS attribute_name,
                    cad.inbound_value,
                    cad.internal_value,
                    ROW_NUMBER() OVER (
                        PARTITION BY ad.cluster_id, ad.attribute_id, cad.inbound_value
                        ORDER BY cad.endpoint_type_id DESC NULLS LAST
                    ) AS _rn
             FROM attribute_dict ad
             LEFT JOIN cluster_adapter_dict cad ON
                 cad.protocol        = ad.protocol
                 AND cad.cluster_id   = ad.cluster_id
                 AND cad.attribute_id = ad.attribute_id
                 AND (cad.endpoint_type_id = ? OR cad.endpoint_type_id = 0)
             LEFT JOIN cluster_dict cd ON
                 cd.protocol   = ad.protocol
                 AND cd.cluster_id = ad.cluster_id
             WHERE ad.protocol = ?
                 AND ad.cluster_id IN (${placeholders})
                 AND ${filter}
         ) ranked
         WHERE _rn = 1
         ORDER BY cluster_id, attribute_id, inbound_value`,
        [endpoint_type_id, protocol, ...cluster_ids]
    );
    return supportedAttrs
        ? rows.filter(row => supportedAttrs.has(`${row.cluster_id}.${row.attribute_id}`))
        : rows;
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
        cluster_name:   row.cluster_name,
        attribute_name: row.attribute_name,
        internal_value: row.internal_value,
        display_name:   row.internal_value,
        value_category: discreteKeys.has(`${row.cluster_id}.${row.attribute_id}`) ? 'discrete' : 'numeric',
    }));
}

// Group resolved rows by (cluster, attribute), collecting mapped values into
// value_options[]. Returns one entry per attribute.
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
    const dark = [];
    for (const cid of concrete) {
        const node_cid = nodeCidOf(cid);
        if (!node_cid) continue;

        // Absent from the index means "not known yet" (the boot sync empties and
        // rebuilds it), never "offline" — see Routine._targetUnavailable.
        const Node = app.DeviceService?.getNode(node_cid);
        if (Node && Node.status !== 1) dark.push({ cid, node_cid });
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
    if (source.fire_mode === 'schedule_do' ||
        (source.target_type && source.target_type !== 'cluster' && source.target_type !== 'group')) {
        return null;
    }
    if (!source.target_cid || source.internal_value == null) return source.internal_value;
    const { protocol, cluster_id, attribute_id, endpoint_cid } = parseId(source.target_cid);
    const endpoint_type_id = app.DeviceService.getEndpoint(endpoint_cid)?.endpoint_type_id ?? 0;
    const cadRow = await app.Database.get(
        `SELECT internal_value FROM cluster_adapter_dict
         WHERE protocol = ? AND cluster_id = ? AND attribute_id = ? AND internal_value = ?
           AND (endpoint_type_id = ? OR endpoint_type_id = 0)
         ORDER BY endpoint_type_id DESC
         LIMIT 1`,
        [protocol, cluster_id, attribute_id, source.internal_value, endpoint_type_id]
    );
    return cadRow?.internal_value ?? source.internal_value;
}
