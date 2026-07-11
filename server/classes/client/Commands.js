// ============================================================================
// COMMANDS
// ============================================================================
// Unified command router and all domain command handlers.
//
// Structure:
//   Commands          — router: registers and dispatches to named handlers
//   requireParams()   — shared param validation helper
//   Handler sections  — one clearly labelled section per domain:
//       System        ping, status
//       Matter        commissioning, node management, sync
//       Endpoint      device control (toggle, set state, reload)
//       Mode          mode management
//       Trigger       trigger queries
//       Routine       routine queries
//
// To add a new command:
//   1. Add the command name to shared/Shared.js
//   2. Write a handler function in the appropriate section below
//   3. Register it in Commands.registerAll()
// ============================================================================

import bcrypt from 'bcrypt';
import os from 'os';
import { exec, spawn } from 'child_process';
import { promises as fsp } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { COMMANDS, ERRORS, EVENTS, CAP } from '../../../shared/Shared.js';

const _dirname          = path.dirname(fileURLToPath(import.meta.url));
const ROOT_PATH         = path.resolve(_dirname, '../../..');
const MATTERJS_ENV_FILE = path.join(ROOT_PATH, 'matter_data', 'matterjs.env');
const MATTERJS_SERVICE  = '/etc/systemd/system/matterjs-server.service';
import { parseId, buildId } from '../../../shared/cid.js';
import { buildUUID, log } from '../../../shared/Utils.js';

// ============================================================================
// COMMAND ERROR
// ============================================================================

class CommandError extends Error {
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
function requireParams(params, fields) {
    const missing = fields.filter(
        field => params?.[field] === undefined || params?.[field] === null
    );
    if (missing.length > 0) {
        throw new CommandError(ERRORS.MISSING_PARAMS, `Missing required: ${missing.join(', ')}`);
    }
}

// Guard for Matter-only operations (commissioning, Wi-Fi / Thread credentials,
// Bluetooth adapter). When the Matter adapter is disabled via config, app.Matter
// is null — throw a clean, typed error instead of a raw TypeError.
function requireMatter(app) {
    if (!app.Matter) {
        throw new CommandError(ERRORS.MATTER_NOT_ENABLED, 'Matter adapter is not enabled');
    }
}

// Row-level ownership gate: the caller may act on their own user_id; anyone
// with the user-admin capability may act on anyone. (The command→capability
// map can't express per-row rules.) `user.caps` is the Set resolved by
// validateToken for this request.
function requireSelfOrAdmin(target_user_id, user) {
    if (target_user_id !== user?.user_id && !(user?.caps?.has?.(CAP.USER_ADMIN))) {
        throw new CommandError(ERRORS.FORBIDDEN, "Cannot access another user's settings");
    }
}

// True ONLY during genuine first-run bootstrap: no account anywhere has a
// password yet, so the very first admin may be created/claimed without an
// invite token. The instant any account has a password this returns false
// forever, making the system invite-only (the only way to claim a passwordless
// account becomes its emailed invite/reset link).
async function isBootstrapWindow(app) {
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
function validateParams(paramSpec, params) {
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
function manifestToMcpTool(command, manifest) {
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

async function getLatestRelease(repo) {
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
function isNewerVersion(a, b) {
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

const PUBLIC_COMMANDS = new Set([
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

async function _buildArgList(app, protocol, cluster_id, arg_rows) {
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
// `kind` selects the suppression filter: 'trigger' or 'routine' (routine also
// requires writable attributes). Single-cluster callers pass [cluster_id].
// `supportedAttrs` (Set of "cluster_id.attribute_id") restricts the result to
// the attributes the device actually exposes.
async function _resolveEndpointAttrRows(app, { endpoint_type_id, protocol, cluster_ids, kind, supportedAttrs }) {
    if (!cluster_ids || cluster_ids.length === 0) return [];
    const placeholders = cluster_ids.map(() => '?').join(', ');
    const filter = kind === 'routine'
        ? 'ad.is_writable = 1 AND (ad.suppress_routine IS NULL OR ad.suppress_routine = 0)'
        : '(ad.suppress_trigger IS NULL OR ad.suppress_trigger = 0)';
    const rows = await app.Database.all(
        `SELECT cluster_id, cluster_name, attribute_id, attribute_name, inbound_value, internal_value
         FROM (
             SELECT ad.cluster_id,
                    cd.system_name  AS cluster_name,
                    ad.attribute_id,
                    ad.system_name  AS attribute_name,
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

// Flat trigger-attr list: one entry per resolved row, with value_category
// derived from whether the (cluster, attribute) has any mapped value.
// `cidFor(row)` builds the attribute_cid (endpoint- vs group-scoped).
function _buildTriggerAttrs(rows, cidFor) {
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
function _groupAttrValueOptions(rows) {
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
// COMMAND ROUTER
// ============================================================================

export class Commands {
    constructor(app) {
        this.app          = app;
        this.handlers     = {};
        // command → manifest POJO, populated by register() for handlers
        // declared as { manifest, handler }. Commands registered as a bare
        // function have no entry here (validation is skipped for them).
        this.manifests    = {};
    }

    /**
     * Register all domain handlers. Called once during server initialization.
     */
    registerAll() {
        this.register(systemHandlers(this.app));
        this.register(systemConfigHandlers(this.app));
        this.register(matterHandlers(this.app));
        this.register(nodeHandlers(this.app));
        this.register(endpointHandlers(this.app));
        this.register(deviceHandlers(this.app));
        this.register(locationHandlers(this.app));
        this.register(modeHandlers(this.app));
        this.register(scheduleHandlers(this.app));
        this.register(triggerHandlers(this.app));
        this.register(timerHandlers(this.app));
        this.register(routineHandlers(this.app));
        this.register(userHandlers(this.app));
        this.register(favoriteHandlers(this.app));
        this.register(noteHandlers(this.app));
        this.register(notificationHandlers(this.app));
        this.register(groupHandlers(this.app));
        this.register(kitHandlers(this.app));
        this.register(mcpHandlers(this.app));
        this.register(chatHandlers(this.app));
    }

    /**
     * Merge a handler map into the registry. Each entry is either a bare async
     * handler function (legacy) or a { manifest, handler } pair. Manifests are
     * collected into this.manifests to drive validation and MCP tool generation.
     * @param {object} handlerMap - { commandString: function | { manifest, handler } }
     */
    register(handlerMap) {
        for (const [command, entry] of Object.entries(handlerMap)) {
            if (typeof entry === 'function') {
                this.handlers[command] = entry;
            } else {
                this.handlers[command]  = entry.handler;
                this.manifests[command] = entry.manifest ?? null;
            }
        }
    }

    /**
     * Route an inbound client command to its handler.
     * Returns the handler's result data on success.
     * Throws CommandError on failure (unknown command, bad params, or domain error).
     *
     * Validates the session token unless the command is in PUBLIC_COMMANDS.
     * The resolved user row and the raw token are passed through to handlers
     * so they can perform authorization checks or invalidate the session.
     *
     * @param {string}   command
     * @param {object}   params
     * @param {string}   [token]       Session token from the inbound message
     * @param {Function} [onProgress]  Called with a message string for mid-command updates
     * @returns {Promise<object>}
     */
    async handle(command, params, token, onProgress) {
        const handler = this.handlers[command];

        if (!handler) {
            throw new CommandError(ERRORS.UNKNOWN_COMMAND, `Unknown command: ${command}`);
        }

        let user = null;
        if (!PUBLIC_COMMANDS.has(command)) {
            try {
                user = await this.app.Session.validateToken(token);
            } catch (err) {
                throw new CommandError(ERRORS.FORBIDDEN, err.message);
            }

            // First-line authorization (FAIL-CLOSED): every command requires a
            // capability (authz.json), checked against the caller's CURRENT
            // capability set (resolved fresh by validateToken from their role).
            // This is the single source of truth for command access — handlers
            // do not repeat capability checks. A command not listed in the
            // policy defaults to the policy's commandDefault (system.admin), so
            // an unclassified command is locked down rather than silently
            // exposed. Row-level rules that a command→capability map cannot
            // express (e.g. "only your own user") are enforced in the handler.
            const required_cap = this.app.Authz.requiredCap(command);
            if (!user.caps.has(required_cap)) {
                throw new CommandError(
                    ERRORS.FORBIDDEN,
                    `Command "${command}" requires the "${required_cap}" capability`
                );
            }
        }

        // Manifest-driven typed validation (single source of truth). Commands
        // without a manifest are unaffected; they keep their own inline checks.
        const manifest = this.manifests[command];
        if (manifest?.params) {
            validateParams(manifest.params, params);
        }

        return await handler(params, user, token, onProgress);
    }

    /**
     * Check if a command has a registered handler.
     * @param {string} command
     * @returns {boolean}
     */
    hasHandler(command) {
        return !!this.handlers[command];
    }
}

// ============================================================================
// SYSTEM HANDLERS — ping, status
// ============================================================================

function systemHandlers(app) {
    return {

        [COMMANDS.SYSTEM_PING]: async (_params, _user) => {
            return { status: 'pong', timestamp: Date.now() };
        },

        [COMMANDS.SYSTEM_DUMP]: async (_params, _user) => {
            const fabric = app.Matter?.getFabric();
            const output = { fabrics: [] };

            if (fabric) {
                const Fabric_Entry = {
                    fabric_cid: fabric.fabric_cid,
                    protocol:   fabric.protocol,
                    nodes:      []
                };

                const allNodes     = app.DeviceService.getAllNodes();
                const allEndpoints = app.DeviceService.getAllEndpoints();

                const endpointsByNode = {};
                for (const [, ep] of Object.entries(allEndpoints)) {
                    const node_cid = `${ep.fabric_cid}.${ep.node_id}`;
                    if (!endpointsByNode[node_cid]) endpointsByNode[node_cid] = [];
                    endpointsByNode[node_cid].push(ep);
                }

                for (const [node_cid, node] of Object.entries(allNodes)) {
                    const Node_Entry = {
                        node_cid:     node.node_cid,
                        status:       node.status,
                        is_bridge:    node.is_bridge,
                        vendor_id:    node.vendor_id,
                        product_name: node.product_name,
                        endpoints:    []
                    };

                    for (const ep of (endpointsByNode[node_cid] || [])) {
                        Node_Entry.endpoints.push({
                            endpoint_cid:  ep.endpoint_cid,
                            display_name:  ep.getDisplayName(),
                            type_name:     ep.endpoint_type_name,
                            category:      ep.endpoint_type_category,
                        });
                    }

                    Fabric_Entry.nodes.push(Node_Entry);
                }

                output.fabrics.push(Fabric_Entry);
            }

            output.groups = Object.values(app.Group?.getAllGroups() || {}).map(g => ({
                cluster_group_cid: g.cluster_group_cid,
                name:               g.name,
                member_count:       g.members.length,
                members:            g.members
            }));

            output.active_mode  = await app.Mode?.getActiveMode()   || null;

            output.summary = {
                node_count:     app.DeviceService?.getNodeCount()     || 0,
                endpoint_count: app.DeviceService?.getEndpointCount() || 0,
                group_count:    app.Group?.getGroupCount()             || 0,
            };

            return output;
        },

        [COMMANDS.SYSTEM_STATUS]: async (_params, _user) => {
            const Server_Info = app.Matter?.isConnected()
                ? await app.Matter.getServerInfo()
                : null;

            return {
                server:           'running',
                matterServer:     Server_Info,
                matterConnected:  app.Matter?.isConnected()             || false,
                connectedClients: app.Client?.getClientCount()          || 0,
                deviceCount:      app.DeviceService?.getEndpointCount() || 0,
                fabricId:         app.Matter?.getFabricId()             || null,
                // Ordered live-health states for the Server Config status strip.
                subsystems:       app.Health?.getStatus()               || []
            };
        },

    };
}

// ============================================================================
// MATTER HANDLERS — commissioning only (everything else is protocol-agnostic)
// ============================================================================

function matterHandlers(app) {
    return {

        [COMMANDS.MATTER_SET_WIFI]: async (params, user) => {
            requireMatter(app);
            requireParams(params, ['ssid', 'password']);
            await app.Matter.setWifiCredentials(params.ssid, params.password);
            return { success: true };
        },

        [COMMANDS.MATTER_SET_THREAD]: async (params, user) => {
            requireMatter(app);
            requireParams(params, ['dataset']);
            await app.Matter.setThreadDataset(params.dataset);
            return { success: true };
        },

        [COMMANDS.MATTER_SET_BT_ADAPTER]: async (params, user) => {
            requireMatter(app);
            const adapter = parseInt(params.adapter, 10);
            if (isNaN(adapter) || adapter < 0) throw new Error('Invalid adapter index');

            // Check that the service file is configured to read the env file
            const serviceReady = await new Promise(resolve => {
                exec(`grep -q "EnvironmentFile" ${MATTERJS_SERVICE}`, err => resolve(!err));
            });
            if (!serviceReady) {
                const err = new Error('SETUP_REQUIRED');
                err.code    = 'SETUP_REQUIRED';
                err.envFile = MATTERJS_ENV_FILE;
                err.service = MATTERJS_SERVICE;
                throw err;
            }

            // Save to config and write env file (both user-owned, no sudo needed)
            await app.Config.write({ bluetooth_adapter: adapter });
            await fsp.mkdir(path.dirname(MATTERJS_ENV_FILE), { recursive: true });
            await fsp.writeFile(MATTERJS_ENV_FILE, `BLUETOOTH_ADAPTER=${adapter}\n`, 'utf8');

            // Restart matterjs-server
            await new Promise((resolve, reject) => {
                exec('sudo systemctl restart matterjs-server', (error, _stdout, stderr) => {
                    if (error) {
                        const err = new Error('PERMISSION_DENIED');
                        err.code  = 'PERMISSION_DENIED';
                        reject(err);
                    } else {
                        resolve();
                    }
                });
            });

            return { success: true };
        },

        [COMMANDS.MATTER_COMMISSION]: async (params, user, token, onProgress) => {
            requireMatter(app);
            requireParams(params, ['setupCode']);
            onProgress?.('Commissioning device...');
            const result  = await app.Matter.commissionWithCode(params.setupCode);
            const node_id = result.node_id;
            // syncNodeById is NOT called here — matterjs-server fires node_added
            // immediately after commissioning, which triggers the sync via the event handler.
            // Calling it here in parallel with the event handler causes a duplicate key race.
            app.broadcastEvent(EVENTS.DEVICE_ADDED, { node_id, result });
            return { node_id, result };
        },

    };
}

// ============================================================================
// NODE HANDLERS — protocol-agnostic node management
// ============================================================================

function nodeHandlers(app) {
    return {

        [COMMANDS.NODE_GET_ALL]: async (_params, _user) => {
            const allNodes     = app.DeviceService.getAllNodes();
            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allClusters  = app.DeviceService.getAllClusters();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const clusterDict  = app.Dictionaries?.CLUSTER_DICT;
            const commandDict  = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const epTypeDict   = app.Dictionaries?.ENDPOINT_TYPE_DICT;
//            const EXCLUDED     = new Set(['ArmFailSafe', 'CommissioningComplete', 'SetRegulatoryConfig']);

            const nodes = Object.values(allNodes).map(node => {
                const endpoints = Object.values(allEndpoints)
                    .filter(ep => ep.endpoint_cid.startsWith(node.node_cid + '.'))
                    .map(ep => {
                        // Collect primary attributes (attribute_id=0) for this endpoint's clusters.
                        // Skip endpoint 0 — it is the administrative root endpoint, not user-facing.
                        const primary_attrs = ep.endpoint_id === 0 ? [] : Object.values(allClusters)
                            .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.') && cl.hasAttribute(0))
                            .map(cl => ({
                                cluster_cid:   cl.cluster_cid,
                                cluster_id:    cl.cluster_id,
                                endpoint_id:   ep.endpoint_id,
                                system_name:   attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.system_name ?? null,
                                type:          attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.type  ?? null,
                                precision:     attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.precision ?? null,
                                value:         cl.getAttribute(0),
                                display_value: cl.getDisplayName(0) ?? String(cl.getAttribute(0) ?? ''),
                            }))
                            .filter(a => a.system_name !== null);

                        return {
                            endpoint_cid:           ep.endpoint_cid,
                            endpoint_id:            ep.endpoint_id,
                            endpoint_type_id:       ep.endpoint_type_id,
                            endpoint_type_revision: ep.endpoint_type_revision,
                            endpoint_type_name:     ep.endpoint_type_name,
                            endpoint_type_category: ep.endpoint_type_category,
                            primary_attrs,
                        };
                    });

                // WiFi RSSI from cluster 54 (WiFi Network Diagnostics), attribute 4, on endpoint 0
                const wifi_cluster = allClusters[node.node_cid + '.0.54'];
                const wifi_rssi    = wifi_cluster?.getAttribute(4) ?? null;

                const has_commands = Object.values(allEndpoints)
                    .filter(ep => ep.endpoint_cid.startsWith(node.node_cid + '.')
                        && ep.endpoint_id > 0
                        && !epTypeDict?.[node.protocol]?.[ep.endpoint_type_id]?.suppress_routine)
                    .some(ep => Object.values(allClusters)
                        .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.')
                            && !clusterDict?.[node.protocol]?.[cl.cluster_id]?.suppress_routine)
                        .some(cl =>
                            Object.values(commandDict?.[node.protocol]?.[cl.cluster_id] ?? {})
                                .some(c => c.direction === 'client' && !c.is_provisional && !c.suppress_routine)
//                                .some(c => c.direction === 'client' && !c.is_provisional && !EXCLUDED.has(c.name) && !c.suppress_routine)
                            || cl.getAttributeIds().some(attr_id => {
                                const ad = attrDict?.[node.protocol]?.[cl.cluster_id]?.[attr_id];
                                return ad?.is_writable === 1 && !ad?.suppress_routine;
                            })
                        )
                    );

                return {
                    node_cid:     node.node_cid,
                    node_id:      node.node_id,
                    protocol:     node.protocol,
                    vendor_id:    node.vendor_id,
                    product_name: node.product_name,
                    status:       node.status,
                    is_bridge:    node.is_bridge,
                    wifi_rssi,
                    has_commands,
                    endpoints
                };
            });

            return { nodes, count: nodes.length };
        },

        [COMMANDS.NODE_GET]: async (params, user) => {
            requireParams(params, ['node_cid']);

            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allClusters  = app.DeviceService.getAllClusters();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;

            const endpoints = Object.values(allEndpoints)
                .filter(ep => ep.endpoint_cid.startsWith(node.node_cid + '.'))
                .map(ep => {
                    const primary_attrs = ep.endpoint_id === 0 ? [] : Object.values(allClusters)
                        .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.') && cl.hasAttribute(0))
                        .map(cl => ({
                            cluster_id:  cl.cluster_id,
                            system_name: attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.system_name ?? null,
                            type:        attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.type ?? null,
                            precision:   attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.precision ?? null,
                            value:       cl.getAttribute(0),
                            display_value: cl.getDisplayName(0) ?? String(cl.getAttribute(0) ?? ''),
                        }))
                        .filter(a => a.system_name !== null);

                    return {
                        endpoint_cid:           ep.endpoint_cid,
                        endpoint_id:            ep.endpoint_id,
                        endpoint_type_id:       ep.endpoint_type_id,
                        endpoint_type_revision: ep.endpoint_type_revision,
                        endpoint_type_name:     ep.endpoint_type_name,
                        endpoint_type_category: ep.endpoint_type_category,
                        primary_attrs,
                    };
                });

            return {
                node: {
                    node_cid:          node.node_cid,
                    node_id:           node.node_id,
                    protocol:          node.protocol,
                    fabric_id:         node.fabric_id,
                    vendor_name:       node.vendor_name,
                    product_name:      node.product_name,
                    status:            node.status,
                    is_bridge:         node.is_bridge,
                    date_commissioned: node.date_commissioned,
                    last_seen:         node.last_seen,
                    endpoints
                }
            };
        },

        [COMMANDS.NODE_GET_DETAILS]: async (params, user) => {
            requireParams(params, ['node_cid']);

            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            const allEndpoints  = app.DeviceService.getAllEndpoints();
            const allClusters   = app.DeviceService.getAllClusters();
            const clusterDict   = app.Dictionaries?.CLUSTER_DICT;
            const attrDict      = app.Dictionaries?.ATTRIBUTE_DICT;
            const commandDict   = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const epTypeDict    = app.Dictionaries?.ENDPOINT_TYPE_DICT;
            const bitDict       = app.Dictionaries?.CLUSTER_BIT_DICT;

            const endpoints = Object.values(allEndpoints)
                .filter(ep => ep.endpoint_cid.startsWith(node.node_cid + '.'))
                .sort((a, b) => a.endpoint_id - b.endpoint_id)
                .map(ep => {
                    const clusters = Object.values(allClusters)
                        .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.'))
                        .sort((a, b) => a.cluster_id - b.cluster_id)
                        .map(cl => {
                            const system_name = clusterDict?.[node.protocol]?.[cl.cluster_id]?.system_name ?? null;
                            const epAttrDict   = attrDict?.[node.protocol]?.[cl.cluster_id] ?? {};
                            const bitRows      = bitDict?.[`${node.protocol}_${cl.cluster_id}`] ?? [];
                            const attributes   = Array.from(cl.Attributes.entries())
                                .sort((a, b) => a[0] - b[0])
                                .map(([attribute_id, value]) => {
                                    const ad = epAttrDict[attribute_id];
                                    let feature_names = null;
                                    if (attribute_id === 65532 && bitRows.length > 0) {
                                        const mask = Number(value ?? 0);
                                        feature_names = bitRows
                                            .slice()
                                            .sort((a, b) => a.bit_position - b.bit_position)
                                            .map(row => ({
                                                name:   row.name,
                                                code:   row.code,
                                                active: (mask & (1 << row.bit_position)) !== 0,
                                            }));
                                    }
                                    return {
                                        attribute_id,
                                        system_name:   ad?.system_name ?? null,
                                        type:          ad?.type        ?? null,
                                        is_writable:   ad?.is_writable ?? null,
                                        value,
                                        display_name:  cl.getDisplayName(attribute_id) ?? null,
                                        feature_names,
                                    };
                                });
                            const acceptedIds    = cl.Attributes.get(65529); // AcceptedCommandList
                            const dictCmds       = Object.values(commandDict?.[node.protocol]?.[cl.cluster_id] ?? {});
                            const commands = dictCmds
                                .filter(c => !Array.isArray(acceptedIds) || acceptedIds.includes(c.command_id))
                                .sort((a, b) => a.command_id - b.command_id)
                                .map(c => ({ command_id: c.command_id, system_name: c.system_name }));
                            return {
                                cluster_cid: cl.cluster_cid,
                                cluster_id:  cl.cluster_id,
                                system_name,
                                revision:     cl.revision,
                                is_server:    cl.is_server,
                                attributes,
                                commands,
                            };
                        });

                    const epDictEntry = epTypeDict?.[node.protocol]?.[ep.endpoint_type_id];
                    return {
                        endpoint_cid:           ep.endpoint_cid,
                        endpoint_id:            ep.endpoint_id,
                        endpoint_type_id:       ep.endpoint_type_id,
                        endpoint_type_revision: ep.endpoint_type_revision,
                        endpoint_type_name:     ep.endpoint_type_name,
                        endpoint_type_category: ep.endpoint_type_category,
                        system_name:            epDictEntry?.system_name ?? null,
                        suppress_routine:    epDictEntry?.suppress_routine ? true : undefined,
                        clusters,
                    };
                });

            return {
                node: {
                    node_cid:          node.node_cid,
                    node_id:           node.node_id,
                    protocol:          node.protocol,
                    fabric_id:         node.fabric_id,
                    vendor_id:         node.vendor_id,
                    vendor_name:       node.vendor_name,
                    product_name:      node.product_name,
                    product_id:        node.product_id,
                    serial_number:     node.serial_number,
                    date_commissioned: node.date_commissioned,
                    last_seen:         node.last_seen,
                    status:            node.status,
                    endpoints,
                }
            };
        },

        // Returns the control surface for a node: commands and writable attributes
        // grouped by endpoint → cluster. Used by the Device Control page.
        [COMMANDS.NODE_GET_CONTROL]: async (params, user) => {
            requireParams(params, ['node_cid']);

            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            const { protocol } = node;
            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allClusters  = app.DeviceService.getAllClusters();
            const commandDict  = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const typeDefDict  = app.Dictionaries?.CLUSTER_TYPE_DEF_DICT;
            const clusterDict  = app.Dictionaries?.CLUSTER_DICT;

            const nodeEndpoints = Object.values(allEndpoints)
                .filter(ep => {
                    if (!ep.endpoint_cid.startsWith(node.node_cid + '.') || ep.endpoint_id === 0) return false;
                    if (params.endpoint_cid) return ep.endpoint_cid === params.endpoint_cid;
                    return true;
                })
                .sort((a, b) => a.endpoint_id - b.endpoint_id);

            const services = [];

            for (const ep of nodeEndpoints) {
                const epClusters = Object.values(allClusters)
                    .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.') && cl.is_server)
                    .sort((a, b) => a.cluster_id - b.cluster_id);

                const clusters = [];

                for (const cl of epClusters) {
                    const cluster_id      = cl.cluster_id;
                    const active_features = cl.active_features ?? [];

                    // ── Commands ──────────────────────────────────────────────
                    const acceptedIds = cl.Attributes.get(65529); // AcceptedCommandList
                    const dictCmds = Object.values(commandDict?.[protocol]?.[cluster_id] ?? {});
                    const eligibleCmds = dictCmds.filter(c =>
                        c.direction === 'client' &&
                        !c.is_provisional &&
                        (c.required_feature == null || active_features.includes(c.required_feature)) &&
                        (!Array.isArray(acceptedIds) || acceptedIds.includes(c.command_id))
                    ).sort((a, b) => a.command_id - b.command_id);

                    // Fetch all arg rows for this cluster in one query
                    const argRows = eligibleCmds.length > 0
                        ? await app.Database.all(
                            `SELECT * FROM cluster_command_arg_dict
                             WHERE protocol = ? AND cluster_id = ?
                             ORDER BY command_id, argument_id`,
                            [protocol, cluster_id]
                        )
                        : [];

                    const argsByCmd = {};
                    for (const row of argRows) {
                        if (!argsByCmd[row.command_id]) argsByCmd[row.command_id] = [];
                        argsByCmd[row.command_id].push(row);
                    }

                    const commands = [];
                    for (const c of eligibleCmds) {
                        const args = await _buildArgList(app, protocol, cluster_id, argsByCmd[c.command_id] || []);
                        commands.push({ command_id: c.command_id, system_name: c.system_name, args });
                    }

                    // ── Writable attributes ───────────────────────────────────
                    const clusterAttrDict = attrDict?.[protocol]?.[cluster_id] ?? {};
                    const writableAttrEntries = Object.entries(clusterAttrDict)
                        .filter(([, ad]) => ad.is_writable === 1 && !ad.suppress);

                    const writable_attrs = [];
                    for (const [attr_id_str, ad] of writableAttrEntries) {
                        const attribute_id  = parseInt(attr_id_str, 10);
                        if (!cl.hasAttribute(attribute_id)) continue;
                        const attribute_cid = `${cl.cluster_cid}.${attribute_id}`;
                        const currentValue  = cl.getAttribute(attribute_id) ?? null;

                        let options = null;
                        if (ad.type) {
                            const typeDef = typeDefDict?.[protocol]?.[cluster_id]?.[ad.type];
                            if (typeDef?.type_kind === 'enum') {
                                const valueRows = await app.Database.all(
                                    `SELECT item_id, name FROM cluster_type_value_dict
                                     WHERE protocol = ? AND cluster_id = ? AND type = ?
                                     ORDER BY item_id`,
                                    [protocol, cluster_id, ad.type]
                                );
                                if (valueRows.length > 0) {
                                    options = valueRows.map(r => ({ value: r.item_id, label: r.name }));
                                    // Allow the protocol adapter to constrain options based on
                                    // live device capabilities (e.g. thermostat SystemMode).
                                    if (app[protocol]?.filterEnumOptions) {
                                        options = app[protocol].filterEnumOptions(cl, cluster_id, attribute_id, options);
                                    }
                                }
                            }
                        }

                        // For temperature attrs, live sibling attrs supply min/max
                        // (DB values are raw wire format and not useful here).
                        let min_value = null;
                        let max_value = null;
                        if (ad.type === 'temperature') {
                            const Adapter = app[protocol];
                            const limits  = Adapter?.getAttrLimits?.(cluster_id, attribute_id);
                            if (limits) {
                                const liveMin = cl.getAttribute(limits.min_attr_id);
                                const liveMax = cl.getAttribute(limits.max_attr_id);
                                if (liveMin != null) min_value = liveMin;
                                if (liveMax != null) max_value = liveMax;
                            }
                        }

                        writable_attrs.push({
                            attribute_id,
                            attribute_cid,
                            system_name:  ad.system_name,
                            type:         ad.type ?? null,
                            precision:    ad.precision ?? null,
                            value:        currentValue,
                            min_value,
                            max_value,
                            is_nullable:  !!ad.is_nullable,
                            options,
                        });
                    }

                    if (commands.length === 0 && writable_attrs.length === 0) continue;

                    clusters.push({
                        cluster_cid:  cl.cluster_cid,
                        cluster_id,
                        system_name: clusterDict?.[protocol]?.[cluster_id]?.system_name ?? null,
                        commands,
                        writable_attrs,
                    });
                }

                if (clusters.length === 0) continue;

                services.push({
                    endpoint_cid:       ep.endpoint_cid,
                    endpoint_id:        ep.endpoint_id,
                    endpoint_type_id:   ep.endpoint_type_id ?? null,
                    endpoint_type_name: ep.endpoint_type_name ?? null,
                    clusters,
                });
            }

            return {
                node_cid: node.node_cid,
                status:   node.status,
                services,
            };
        },

        [COMMANDS.NODE_REMOVE]: async (params, user) => {
            requireParams(params, ['node_cid']);

            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            const force = params.force ?? true;

            // Probe mode — return impacts without modifying anything
            if (!force) {
                const triggerRows = await app.Database.all(
                    `SELECT DISTINCT t.trigger_cid, t.name
                     FROM trigger t
                     JOIN trigger_source ts ON ts.trigger_cid = t.trigger_cid
                     WHERE ts.target_cid LIKE ?`,
                    [`${params.node_cid}.%`]
                );

                const routineRows = await app.Database.all(
                    `SELECT DISTINCT r.routine_cid, r.name
                     FROM routine r
                     JOIN routine_action ra ON ra.routine_cid = r.routine_cid
                     WHERE ra.target_cid LIKE ?`,
                    [`${params.node_cid}.%`]
                );

                const triggers = triggerRows.map(r => ({ trigger_cid: r.trigger_cid, name: r.name }));
                const routines = routineRows.map(r => ({ routine_cid: r.routine_cid, name: r.name }));

                return {
                    confirm_required: triggers.length > 0 || routines.length > 0,
                    triggers,
                    routines,
                };
            }

            // Execute — remove from protocol adapter, clean up DB, and broadcast.
            // SyncService.removeNode() is called directly here rather than waiting
            // for a node_removed event from matterjs-server, which may not arrive
            // reliably. Event.js will handle the event if it does arrive — running
            // against already-deleted records is a harmless no-op.
            const adapter = app[node.protocol];
            if (!adapter) {
                throw new CommandError(ERRORS.COMMAND_FAILED,
                    `No adapter registered for protocol: ${node.protocol}`);
            }

            await adapter.removeNode(node.node_id);
            await app.SyncService.removeNode(adapter, node.node_id);
            app.broadcastEvent(EVENTS.DEVICE_REMOVED, { node_cid: params.node_cid });
            return { node_cid: params.node_cid };
        },

    };
}

// ============================================================================
// ENDPOINT HANDLERS — endpoint queries and cluster commands
// ============================================================================

function endpointHandlers(app) {
    return {

        [COMMANDS.ENDPOINT_GET_ALL]: async (_params, _user) => {
            const allNodes     = app.DeviceService.getAllNodes();
            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allClusters  = app.DeviceService.getAllClusters();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const clusterDict  = app.Dictionaries?.CLUSTER_DICT;
            const commandDict  = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const epTypeDict   = app.Dictionaries?.ENDPOINT_TYPE_DICT;

            // Pull each endpoint's service name (the single source of truth for
            // display labels) so the trigger and routine editors can show the
            // best label without additional round trips.
            const svc_rows = await app.Database.all(
                `SELECT endpoint_cid, name FROM device_service`
            );
            const nameByEp = new Map(svc_rows.map(r => [r.endpoint_cid, r.name ?? null]));
//            const EXCLUDED     = new Set(['ArmFailSafe', 'CommissioningComplete', 'SetRegulatoryConfig']);

            // Pre-compute per-node derived values to avoid recomputing per endpoint
            const nodeData = {};
            for (const [node_cid, node] of Object.entries(allNodes)) {
                const wifi_cluster = allClusters[`${node_cid}.0.54`];
                const has_commands = Object.values(allEndpoints)
                    .filter(ep => ep.endpoint_cid.startsWith(node_cid + '.')
                        && ep.endpoint_id > 0
                        && !epTypeDict?.[node.protocol]?.[ep.endpoint_type_id]?.suppress_routine)
                    .some(ep => Object.values(allClusters)
                        .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.')
                            && !clusterDict?.[node.protocol]?.[cl.cluster_id]?.suppress_routine)
                        .some(cl =>
                            Object.values(commandDict?.[node.protocol]?.[cl.cluster_id] ?? {})
                                .some(c => c.direction === 'client' && !c.is_provisional && !c.suppress_routine)
  //                              .some(c => c.direction === 'client' && !c.is_provisional && !EXCLUDED.has(c.name) && !c.suppress_routine)
                            || cl.getAttributeIds().some(attr_id => {
                                const ad = attrDict?.[node.protocol]?.[cl.cluster_id]?.[attr_id];
                                return ad?.is_writable === 1 && !ad?.suppress_routine;
                            })
                        )
                    );
                nodeData[node_cid] = {
                    status:       node.status,
                    is_bridge:    node.is_bridge,
                    protocol:     node.protocol,
                    wifi_rssi:    wifi_cluster?.getAttribute(4) ?? null,
                    has_commands,
                };
            }

            const endpoints = Object.values(allEndpoints).map(ep => {
                const node_cid = `${ep.fabric_cid}.${ep.node_id}`;
                const nd       = nodeData[node_cid] ?? {};

                const primary_attrs = app.Device.buildPrimaryAttrs(ep, allClusters, attrDict);

                const has_trigger_attrs = app.Device.hasTriggerAttrs(ep, allClusters, attrDict);

                return {
                    endpoint_cid:           ep.endpoint_cid,
                    node_cid,
                    endpoint_id:            ep.endpoint_id,
                    endpoint_type_id:       ep.endpoint_type_id       ?? null,
                    endpoint_type_name:     ep.endpoint_type_name     ?? null,
                    endpoint_type_category: ep.endpoint_type_category ?? null,
                    name:                   nameByEp.get(ep.endpoint_cid) ?? null,
                    icon_name:              epTypeDict?.[ep.protocol]?.[ep.endpoint_type_id]?.system_name ?? null,
                    protocol:               ep.protocol,
                    status:                 nd.status                 ?? 2,
                    wifi_rssi:              nd.wifi_rssi              ?? null,
                    has_commands:           nd.has_commands           ?? false,
                    has_trigger_attrs,
                    primary_attrs,
                };
            });

            return { endpoints };
        },

        [COMMANDS.ENDPOINT_RENAME]: async (params, user) => {
            requireParams(params, ['endpoint_cid']);
            await app.Device.setServiceName(params.endpoint_cid, params.name);
            return { ok: true };
        },

        [COMMANDS.CLUSTER_TOGGLE]: async (params, user) => {
            requireParams(params, ['cluster_cid', 'command']);
            const command = params.command;
            const value   = params.value ?? null;
            await app.DeviceService.processClusterCommand(params.cluster_cid, command, value, 'client');
            return { cluster_cid: params.cluster_cid, command };
        },

        [COMMANDS.CLUSTER_SET_STATE]: async (params, user) => {
            requireParams(params, ['cluster_cid', 'attribute_id', 'value']);
            const { cluster_cid, attribute_id, value } = params;
            // Resolves on the adapter ack; the state change is delivered separately
            // through the normal attribute-change broadcast.
            await app.DeviceService.writeClusterAttribute(
                cluster_cid, attribute_id, value, 'client'
            );
            return { cluster_cid, attribute_id };
        },

        // ----------------------------------------------------------------
        // Dictionary-driven command and argument schema queries
        // ----------------------------------------------------------------

        [COMMANDS.COMMAND_GET_COMMANDS]: async (params, user) => {
            requireParams(params, ['cluster_id', 'protocol']);

            const { cluster_id, protocol, cluster_cid } = params;

            // Retrieve active features from the in-memory cluster record if
            // cluster_cid was provided. Empty array = show only always-available commands.
            const cluster = cluster_cid ? app.DeviceService.getCluster(cluster_cid) : null;
            const active_features = cluster?.active_features ?? [];

//            const EXCLUDED = new Set(['ArmFailSafe', 'CommissioningComplete', 'SetRegulatoryConfig']);

            const dictCmds = Object.values(
                app.Dictionaries?.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {}
            );

            const commands = dictCmds
                .filter(c =>
                    c.direction === 'client' &&
                    !c.is_provisional &&
                    !c.suppress_routine &&
//                    !EXCLUDED.has(c.name) &&
                    (c.required_feature == null || active_features.includes(c.required_feature))
                )
                .sort((a, b) => a.command_id - b.command_id)
                .map(c => ({
                    command_id:  c.command_id,
                    system_name: c.system_name,
                    description: c.description ?? null,
                    is_optional: c.is_optional ?? 0,
                }));

            return { commands };
        },

        // Returns all commandable clusters for an endpoint as a flat labeled list.
        // Eliminates the cluster picker step from the routine action editor.
        [COMMANDS.COMMAND_GET_ENDPOINT_COMMANDS]: async (params, user) => {
            requireParams(params, ['endpoint_cid']);

            const { endpoint_cid } = params;
            const { protocol }     = parseId(endpoint_cid);
            const clusterDict      = app.Dictionaries?.CLUSTER_DICT;
            const commandDict      = app.Dictionaries?.CLUSTER_COMMAND_DICT;
//            const EXCLUDED         = new Set(['ArmFailSafe', 'CommissioningComplete', 'SetRegulatoryConfig']);

            const allClusters = app.DeviceService.getAllClusters();
            const clusters    = Object.values(allClusters)
                .filter(cl => cl.cluster_cid.startsWith(endpoint_cid + '.'));

            const commands = [];
            for (const cl of clusters) {
                const clusterEntry   = clusterDict?.[protocol]?.[cl.cluster_id];
                if (clusterEntry?.suppress_routine) continue;
                const cluster_name   = clusterEntry?.system_name ?? null;
                const active_features = cl.active_features ?? [];
                const dictCmds       = Object.values(commandDict?.[protocol]?.[cl.cluster_id] ?? {});
                for (const cmd of dictCmds) {
//                    if (cmd.direction !== 'client' || cmd.is_provisional || EXCLUDED.has(cmd.name)) continue;
                    if (cmd.direction !== 'client' || cmd.is_provisional) continue;
                    if (cmd.suppress_routine) continue;
                    if (cmd.required_feature != null && !active_features.includes(cmd.required_feature)) continue;
                    commands.push({
                        cluster_cid:  cl.cluster_cid,
                        cluster_name,
                        command_id:   cmd.command_id,
                        command_name: cmd.system_name,
                        description:  cmd.description ?? null,
                    });
                }
            }

            commands.sort((a, b) => a.command_name.localeCompare(b.command_name));
            return { commands };
        },

        [COMMANDS.COMMAND_GET_ARG_SCHEMA]: async (params, user) => {
            requireParams(params, ['cluster_id', 'command_id', 'protocol']);

            const { cluster_id, command_id, protocol } = params;

            // Command name from in-memory dict
            const cmdEntry = app.Dictionaries?.CLUSTER_COMMAND_DICT
                ?.[protocol]?.[cluster_id]?.[command_id];
            const command_name = cmdEntry?.name ?? `Command ${command_id}`;

            // Argument rows from DB (not in memory)
            const arg_rows = await app.Database.all(
                `SELECT * FROM cluster_command_arg_dict
                 WHERE protocol = ? AND cluster_id = ? AND command_id = ?
                 ORDER BY argument_id`,
                [protocol, cluster_id, command_id]
            );

            const args = await _buildArgList(app, protocol, cluster_id, arg_rows);

            return {
                cluster_id:   parseInt(cluster_id),
                command_id:   parseInt(command_id),
                command_name,
                args,
            };
        },

    };
}

// ============================================================================
// DEVICE HANDLERS — user-facing device list (one card per device)
// ============================================================================

function deviceHandlers(app) {

    // Assemble a single device payload from a DB row (same shape as getAll).
    async function _assembleDevice(dev) {
        const service_rows = await app.Database.all(
            `SELECT ds.device_cid, ds.endpoint_cid, ds.sort, ds.name, ds.service_image,
                    ss.user_override_seconds, ss.override_indicator_cid,
                    ss.override_indicator_type, ss.level_curve_cid
             FROM device_service ds
             LEFT JOIN service_settings ss ON ss.endpoint_cid = ds.endpoint_cid
             WHERE ds.device_cid = ? ORDER BY ds.sort`,
            [dev.device_cid]
        );

        // Order services primary-first (hero = services[0]) and identify the
        // primary, whose name is the device's display label. Shared rule with
        // Device.getAll() so the list and single-device paths stay consistent.
        const { services: ordered_rows, primary } = app.Device.orderServicesPrimaryFirst(service_rows);

        const node        = app.DeviceService.getNode(dev.node_cid);
        const allClusters = app.DeviceService.getAllClusters();
        const attrDict    = app.Dictionaries?.ATTRIBUTE_DICT;

        // offline_tier is a persistent, admin-set node flag (not from protocol
        // sync). offline_since is the timestamp of the last offline transition,
        // read from the node_status event log (last_seen is not reliable).
        const node_row    = await app.Database.get(
            `SELECT offline_tier FROM node WHERE node_cid = ?`, [dev.node_cid]);
        const offline_since = (node?.status !== 1)
            ? (await app.Database.get(
                `SELECT MAX(timestamp) AS ts FROM event_log
                  WHERE event_type = 'node_status' AND new_value = 'offline' AND target_cid = ?`,
                [dev.node_cid]))?.ts ?? null
            : null;

        // Shared builder — keeps this single-device shape identical to Device.getAll().
        const services = ordered_rows.map(s => app.Device.buildServicePojo(s, allClusters, attrDict));

        // Attach last_changed timestamp to each service (shared with Device.getAll)
        const epCids = services.filter(s => s.endpoint_id > 0 && s.endpoint_cid).map(s => s.endpoint_cid);
        const tsMap  = await app.Device.getLastChangedMap(epCids);
        for (const svc of services) {
            svc.last_changed = tsMap.get(svc.endpoint_cid) ?? null;
        }

        return {
            device_cid:           dev.device_cid,
            // Multi-service devices carry their own name (device.name); single-
            // service devices self-label from their one service.
            name:                 (ordered_rows.length > 1 ? dev.name : primary?.name) ?? null,
            serial_number:        dev.serial_number ?? null,
            location_id:          dev.location_id,
            node_cid:             dev.node_cid,
            bridge_cid:           dev.bridge_cid,
            vendor_name:          node?.vendor_name  ?? null,
            product_name:         node?.product_name ?? null,
            primary_endpoint_cid: primary?.endpoint_cid ?? null,
            protocol:             node?.protocol   ?? null,
            status:               node?.status     ?? 2,
            last_seen:            node?.last_seen  ?? null,
            is_bridge:            (node?.is_bridge && dev.bridge_cid == null) ? 1 : 0,
            offline_tier:         node_row?.offline_tier ?? 'non_critical',
            offline_since,
            wifi_rssi:            node ? app.DeviceService.getWifiRssi(dev.node_cid, node?.protocol) : null,
            is_thread:            node ? app.DeviceService.isThread(dev.node_cid, node?.protocol) : false,
            battery:             node ? app.DeviceService.getBatteryLevel(dev.node_cid, node?.protocol) : null,
            services,
        };
    }

    return {

        [COMMANDS.DEVICE_GET_ALL]: async (_params, _user) => {
            const devices = app.Device ? await app.Device.getAll() : [];
            // Surface each group of services as a synthetic device so the client
            // renders it through the same card path as a multi-service device.
            const groups = app.Group ? Object.values(app.Group.getAllGroups()) : [];
            const groupDevices = groups.map(g => app.Device.buildGroupDevice(g, devices));
            // Kits are likewise surfaced as synthetic devices (co-location viewports).
            const kits = app.Kit ? Object.values(app.Kit.getAllKits()) : [];
            const kitDevices = kits.map(k => app.Device.buildKitDevice(k, devices));
            return { devices: [...devices, ...groupDevices, ...kitDevices] };
        },

        // Fetch a single device by device_cid or node_cid (+ optional ep_filter for bridge children).
        [COMMANDS.DEVICE_GET]: async (params, user) => {
            // A group of services is synthetic — assemble it from the live device list.
            if (params.device_cid && app.Group?.getGroup(params.device_cid)) {
                const group   = app.Group.getGroup(params.device_cid);
                const devices = await app.Device.getAll();
                return { device: app.Device.buildGroupDevice(group, devices) };
            }

            // A kit is likewise synthetic — assemble it from the live device list.
            if (params.device_cid && app.Kit?.getKit(params.device_cid)) {
                const kit     = app.Kit.getKit(params.device_cid);
                const devices = await app.Device.getAll();
                return { device: app.Device.buildKitDevice(kit, devices) };
            }

            let device_cid;

            if (params.device_cid) {
                device_cid = params.device_cid;
            } else if (params.node_cid) {
                let row;
                if (params.ep_filter) {
                    row = await app.Database.get(
                        `SELECT d.device_cid FROM device d
                         JOIN device_service ds ON ds.device_cid = d.device_cid
                         WHERE d.node_cid = ? AND ds.endpoint_cid = ?
                         LIMIT 1`,
                        [params.node_cid, params.ep_filter]
                    );
                } else {
                    row = await app.Database.get(
                        `SELECT device_cid FROM device WHERE node_cid = ? AND bridge_cid IS NULL LIMIT 1`,
                        [params.node_cid]
                    );
                }
                if (!row) throw new CommandError(ERRORS.NOT_FOUND, `Device not found for node: ${params.node_cid}`);
                device_cid = row.device_cid;
            } else {
                throw new CommandError(ERRORS.MISSING_PARAMS, 'Missing required: device_cid or node_cid');
            }

            const dev = await app.Database.get(
                `SELECT device_cid, name, serial_number, location_id, node_cid, bridge_cid FROM device WHERE device_cid = ?`,
                [device_cid]
            );
            if (!dev) throw new CommandError(ERRORS.NOT_FOUND, `Device not found: ${device_cid}`);

            return { device: await _assembleDevice(dev) };
        },

        // Patch the device name and/or location_id; broadcasts via Device.setName
        // (name) or directly (location_id).
        [COMMANDS.DEVICE_UPDATE]: async (params, user) => {
            requireParams(params, ['device_cid']);

            const dev_check = await app.Database.get(
                `SELECT device_cid, node_cid FROM device WHERE device_cid = ?`,
                [params.device_cid]
            );
            if (!dev_check) throw new CommandError(ERRORS.NOT_FOUND, `Device not found: ${params.device_cid}`);

            if (params.name !== undefined) {
                await app.Device.setName(params.device_cid, params.name);
            }
            if (Array.isArray(params.service_order)) {
                await app.Device.setServiceOrder(params.device_cid, params.service_order);
            }
            if (params.location_id !== undefined) {
                await app.Database.run(
                    `UPDATE device SET location_id = ? WHERE device_cid = ?`,
                    [params.location_id, params.device_cid]
                );
                app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                    device_cid:  params.device_cid,
                    location_id: params.location_id,
                });
            }
            // user_override_seconds is a per-service (service_settings) setting:
            // how routine/trigger/mode control of that on/off service is suppressed
            // after the user sets it by hand. NULL = use global default, 0 = disabled,
            // -1 = toggle (indefinite latch), > 0 = timer window length. Requires endpoint_cid.
            if (params.user_override_seconds !== undefined) {
                if (!params.endpoint_cid) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, 'endpoint_cid is required to set user_override_seconds');
                }
                const secs = params.user_override_seconds;
                if (secs !== null && (!Number.isInteger(secs) || secs < -1)) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, `Invalid user_override_seconds: ${secs}`);
                }
                await app.Database.run(
                    `INSERT INTO service_settings (endpoint_cid, user_override_seconds) VALUES (?, ?)
                     ON CONFLICT(endpoint_cid) DO UPDATE SET user_override_seconds = excluded.user_override_seconds`,
                    [params.endpoint_cid, secs]
                );
                app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                    device_cid:   params.device_cid,
                    endpoint_cid: params.endpoint_cid,
                    user_override_seconds: secs,
                });
            }
            // override_indicator_cid is the on/off service (or group) switched on
            // while a toggle hold is active on this service and off when it releases.
            // NULL clears it. Requires endpoint_cid.
            if (params.override_indicator_cid !== undefined) {
                if (!params.endpoint_cid) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, 'endpoint_cid is required to set override_indicator_cid');
                }
                const ind_cid  = params.override_indicator_cid || null;
                const ind_type = params.override_indicator_type === 'group' ? 'group' : 'cluster';
                await app.Database.run(
                    `INSERT INTO service_settings (endpoint_cid, override_indicator_cid, override_indicator_type)
                     VALUES (?, ?, ?)
                     ON CONFLICT(endpoint_cid) DO UPDATE SET
                         override_indicator_cid  = excluded.override_indicator_cid,
                         override_indicator_type = excluded.override_indicator_type`,
                    [params.endpoint_cid, ind_cid, ind_type]
                );
                app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                    device_cid:              params.device_cid,
                    endpoint_cid:            params.endpoint_cid,
                    override_indicator_cid:  ind_cid,
                    override_indicator_type: ind_type,
                });
            }
            // level_curve_cid assigns a reusable curve (the App.Curve library) to
            // this service as its "brightness by time of day", or null to clear.
            // The On-command upgrade and the physical-switch follow-up resolve the
            // referenced curve to a percent, then scale to the device's level.
            // Requires endpoint_cid.
            if (params.level_curve_cid !== undefined) {
                if (!params.endpoint_cid) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, 'endpoint_cid is required to set level_curve_cid');
                }
                const curve_cid = params.level_curve_cid || null;
                if (curve_cid !== null && !app.Curve.getById(curve_cid)) {
                    throw new CommandError(ERRORS.NOT_FOUND, `Curve not found: ${curve_cid}`);
                }
                const prev_curve_cid = app.DeviceService.LEVEL_CURVE_CIDS?.[params.endpoint_cid] ?? null;
                await app.Database.run(
                    `INSERT INTO service_settings (endpoint_cid, level_curve_cid) VALUES (?, ?)
                     ON CONFLICT(endpoint_cid) DO UPDATE SET level_curve_cid = excluded.level_curve_cid`,
                    [params.endpoint_cid, curve_cid]
                );
                app.DeviceService.setLevelCurveCid?.(params.endpoint_cid, curve_cid);
                // Re-arm the follower for both curves: the newly-assigned one may now
                // need arming, and a displaced one may have lost its last subscriber.
                if (prev_curve_cid && prev_curve_cid !== curve_cid) app.CurveFollower?.rearm(prev_curve_cid);
                if (curve_cid) app.CurveFollower?.rearm(curve_cid);
                app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                    device_cid:      params.device_cid,
                    endpoint_cid:    params.endpoint_cid,
                    level_curve_cid: curve_cid,
                });
            }
            // service_image is a per-service override of the service's icon.
            // Stored in the device_service table. NULL clears the override.
            // Requires endpoint_cid.
            if (params.service_image !== undefined) {
                if (!params.endpoint_cid) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, 'endpoint_cid is required to set service_image');
                }
                const image = params.service_image || null;
                await app.Database.run(
                    `UPDATE device_service SET service_image = ? WHERE endpoint_cid = ?`,
                    [image, params.endpoint_cid]
                );
                app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                    device_cid:    params.device_cid,
                    endpoint_cid:  params.endpoint_cid,
                    service_image: image,
                });
            }
            // offline_tier lives on the node (offline alerts are a node concept).
            if (params.offline_tier !== undefined) {
                const VALID_TIERS = ['benign', 'non_critical', 'critical'];
                if (!VALID_TIERS.includes(params.offline_tier)) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, `Invalid offline_tier: ${params.offline_tier}`);
                }
                await app.Database.run(
                    `UPDATE node SET offline_tier = ? WHERE node_cid = ?`,
                    [params.offline_tier, dev_check.node_cid ?? null]
                );
                app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                    device_cid:   params.device_cid,
                    offline_tier: params.offline_tier,
                });
            }

            const updated = await app.Database.get(
                `SELECT device_cid, name, serial_number, location_id, node_cid, bridge_cid FROM device WHERE device_cid = ?`,
                [params.device_cid]
            );

            return { device: await _assembleDevice(updated) };
        },

        // Trigger the Identify command on the device's first user-facing endpoint that has cluster 3.
        [COMMANDS.DEVICE_IDENTIFY]: async (params, user) => {
            requireParams(params, ['device_cid']);

            const duration = params.duration ?? 10;

            const dev = await app.Database.get(
                `SELECT node_cid FROM device WHERE device_cid = ?`, [params.device_cid]
            );
            if (!dev) throw new CommandError(ERRORS.NOT_FOUND, `Device not found: ${params.device_cid}`);

            const node = app.DeviceService.getNode(dev.node_cid);
            if (!node) throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${dev.node_cid}`);

            const allClusters = app.DeviceService.getAllClusters();

            // Find first user-facing endpoint (endpoint_id > 0) with the Identify cluster (id=3)
            const identifyCluster = Object.values(allClusters).find(cl => {
                if (!cl.cluster_cid.startsWith(node.node_cid + '.') || cl.cluster_id !== 3) return false;
                return parseId(cl.cluster_cid).endpoint_id > 0;
            });

            if (!identifyCluster) {
                throw new CommandError(ERRORS.COMMAND_FAILED, 'No Identify cluster found on this device');
            }

            const adapter = app[node.protocol];
            if (!adapter) {
                throw new CommandError(ERRORS.COMMAND_FAILED, `No adapter for protocol: ${node.protocol}`);
            }

            await adapter.sendClusterCommand(identifyCluster.cluster_cid, 'Identify', { IdentifyTime: duration });

            return { duration };
        },

        // Query the event log for attribute_change events on a device, newest first, paginated.
        // Events are scoped by endpoint_cids — the specific endpoints belonging to this
        // device. This correctly handles bridge-child devices where multiple devices
        // share the same node_cid.
        [COMMANDS.DEVICE_GET_EVENTS]: async (params, user) => {
            requireParams(params, ['endpoint_cids']);

            const limit         = params.limit  ?? 50;
            const offset        = params.offset ?? 0;
            const endpoint_cids = params.endpoint_cids;

            if (!Array.isArray(endpoint_cids) || endpoint_cids.length === 0) {
                throw new CommandError(ERRORS.MISSING_PARAMS, 'endpoint_cids must be a non-empty array');
            }

            // node_cids = first 3 segments of each endpoint_cid (Protocol.fabric.node).
            // Used to include node-level events (online/offline) alongside the
            // attribute_change rows that match the endpoint prefix.
            const node_cids = [...new Set(
                endpoint_cids.map(ep => parseId(ep).node_cid)
            )];

            const epLikeClause  = endpoint_cids.map(() => 'target_cid LIKE ?').join(' OR ');
            const nodeInClause  = node_cids.map(() => '?').join(', ');
            const whereClause   = `(((${epLikeClause}) AND event_type = 'attribute_change')`
                                + ` OR (target_cid IN (${nodeInClause}) AND event_type = 'node_status'))`;
            const whereParams   = [...endpoint_cids.map(ep => `${ep}.%`), ...node_cids];

            const [events, countRow] = await Promise.all([
                app.Database.all(
                    `SELECT * FROM event_log
                     WHERE ${whereClause}
                     ORDER BY timestamp DESC LIMIT ? OFFSET ?`,
                    [...whereParams, limit, offset]
                ),
                app.Database.get(
                    `SELECT COUNT(*) AS n FROM event_log WHERE ${whereClause}`,
                    whereParams
                ),
            ]);

            const attrDict = app.Dictionaries?.ATTRIBUTE_DICT;

            // Collect unique (protocol, cluster_id, attribute_id) combos for internal_value lookup
            const lookupKeys = new Map();
            for (const ev of events) {
                if (!ev.target_cid || ev.new_value == null) continue;
                const { protocol, cluster_id, attribute_id, depth } = parseId(ev.target_cid);
                if (depth < 6) continue;
                if (isNaN(cluster_id) || isNaN(attribute_id)) continue;
                const key = `${protocol}|${cluster_id}|${attribute_id}`;
                if (!lookupKeys.has(key)) lookupKeys.set(key, { protocol, cluster_id, attribute_id });
            }

            // Fetch display names from cluster_adapter_dict for all relevant attributes
            const displayMap = new Map();
            for (const { protocol, cluster_id, attribute_id } of lookupKeys.values()) {
                const rows = await app.Database.all(
                    `SELECT internal_value FROM cluster_adapter_dict
                     WHERE protocol = ? AND cluster_id = ? AND attribute_id = ? AND endpoint_type_id = 0`,
                    [protocol, cluster_id, attribute_id]
                );
                for (const row of rows) {
                    displayMap.set(`${protocol}|${cluster_id}|${attribute_id}|${row.internal_value}`, row.internal_value);
                }
            }

            // Enrich each event with attribute metadata. node_status rows take
            // a fixed shape so the generic event renderer can display them
            // without special-casing on the client.
            const enriched = events.map(ev => {
                if (ev.event_type === 'node_status') {
                    const display = ev.new_value
                        ? ev.new_value.charAt(0).toUpperCase() + ev.new_value.slice(1)
                        : null;
                    return { ...ev, attr_name: 'Connection', display_value: display };
                }
                if (!ev.target_cid) return ev;
                const { protocol, cluster_id, attribute_id, depth } = parseId(ev.target_cid);
                if (depth < 6) return ev;
                if (isNaN(cluster_id) || isNaN(attribute_id)) return ev;
                const attrEntry    = attrDict?.[protocol]?.[cluster_id]?.[attribute_id];
                const attr_name    = attrEntry?.system_name ?? null;
                const attr_type    = attrEntry?.type ?? null;
                const dispKey      = `${protocol}|${cluster_id}|${attribute_id}|${ev.new_value}`;
                const display_value = displayMap.get(dispKey) ?? null;
                return { ...ev, attr_name, attr_type, display_value };
            });

            return { events: enriched, total: countRow?.n ?? 0 };
        },

        // Returns the current primary-attribute state for every cluster in the
        // in-memory index. Used by the client on reconnect to sync device card
        // values without re-fetching all seven data sets from scratch.
        [COMMANDS.DEVICE_SYNC_STATE]: async (_params, _user) => {
            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allClusters  = app.DeviceService.getAllClusters();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const states = [];

            // Emit one state per primary-attr entry the card renders — reusing
            // buildPrimaryAttrs so extras (include_with_primary, e.g. thermostat
            // setpoints) are covered, not just each cluster's primary attribute.
            for (const ep of Object.values(allEndpoints)) {
                if (ep.endpoint_id === 0) continue;  // skip root endpoint — not user-facing

                for (const attr of app.Device.buildPrimaryAttrs(ep, allClusters, attrDict)) {
                    if (attr.value === null || attr.value === undefined) continue;
                    states.push({
                        endpoint_cid:  ep.endpoint_cid,
                        cluster_cid:   attr.cluster_cid,
                        attribute_id:  attr.attribute_id,
                        value:         attr.value,
                        hot_value:     attr.hot_value ?? null,
                        display_value: attr.display_value ?? String(attr.value),
                    });
                }
            }

            // Attach last_changed per endpoint so a reconnect/reload refreshes the
            // card timestamp too — not just the value. Without this the client
            // keeps the stale cached last_changed on every reconnect.
            const tsMap = await app.Device.getLastChangedMap([...new Set(states.map(s => s.endpoint_cid))]);
            for (const s of states) {
                s.last_changed = tsMap.get(s.endpoint_cid) ?? null;
            }

            return { states };
        },

    };
}

// ============================================================================
// MODE HANDLERS — mode management
// ============================================================================

function modeHandlers(app) {
    return {

        [COMMANDS.MODE_GET_ALL]: async (_params, _user) => {
            const modes = app.Mode ? await app.Mode.getAllModes() : [];
            // Attach each mode's routine_cids (its select/deselect routines, owned
            // in the unified `action` table) so the device "Control this" lens can
            // surface modes whose routines act on a service.
            for (const mode of modes) {
                const rows = await app.Database.all(
                    `SELECT a.action_cid AS routine_cid
                     FROM action a
                     JOIN routine r ON r.routine_cid = a.action_cid
                     WHERE a.owner_cid = ?`,
                    [mode.mode_cid]
                );
                mode.routine_cids = rows.map(r => r.routine_cid);
            }
            return {
                modes,
                activeMode: app.Mode ? await app.Mode.getActiveMode() : null,
            };
        },

        [COMMANDS.MODE_SET]: async (params, user) => {
            requireParams(params, ['mode_cid']);
            await app.Mode?.setActiveMode(params.mode_cid);
            return { mode_cid: params.mode_cid };
        },

        [COMMANDS.MODE_CLEAR]: async (_params, _user) => {
            await app.Mode?.clearActiveMode();
            return {};
        },

        [COMMANDS.MODE_CREATE]: async (params, user) => {
            requireParams(params, ['name']);
            const mode = await app.Mode.createMode(
                params.name.trim(),
                params.description?.trim() || null,
                params.icon || null
            );
            return { mode };
        },

        [COMMANDS.MODE_UPDATE]: async (params, user) => {
            requireParams(params, ['mode_cid', 'name']);
            const mode = await app.Mode.updateMode(
                params.mode_cid,
                params.name.trim(),
                params.description?.trim() || null,
                params.icon || null
            );
            return { mode };
        },

        [COMMANDS.MODE_DELETE]: async (params, user) => {
            requireParams(params, ['mode_cid']);

            const force = params.force ?? true;

            if (!force) {
                const triggerRows = await app.Database.all(
                    `SELECT DISTINCT t.trigger_cid, t.name
                     FROM trigger t
                     JOIN trigger_mod tm ON tm.trigger_cid = t.trigger_cid
                     WHERE tm.modifier = 'mode'
                       AND tm.value LIKE ?`,
                    [`%${params.mode_cid}%`]
                );

                const triggers = triggerRows.map(r => ({ trigger_cid: r.trigger_cid, name: r.name }));

                return {
                    confirm_required: triggers.length > 0,
                    triggers,
                };
            }

            await app.Mode.deleteMode(params.mode_cid);
            return { mode_cid: params.mode_cid };
        },

        [COMMANDS.MODE_SAVE_ORDER]: async (params, user) => {
            requireParams(params, ['orders']);
            await app.Mode.saveSortOrder(params.orders);
            return {};
        },

        [COMMANDS.MODE_GET_ACTIONS]: async (params, user) => {
            requireParams(params, ['mode_cid']);
            const actions = await app.Mode.getModeActions(params.mode_cid);
            return { actions };
        },

        [COMMANDS.MODE_ADD_ACTION]: async (params, user) => {
            requireParams(params, ['mode_cid', 'action_cid', 'on_event']);
            const row = await app.Mode.addModeAction(
                params.mode_cid,
                params.action_cid,
                params.on_event,
                params.execution_order ?? 0
            );
            return { action: row };
        },

        [COMMANDS.MODE_REMOVE_ACTION]: async (params, user) => {
            requireParams(params, ['mode_cid', 'action_cid', 'on_event']);
            await app.Mode.removeModeAction(
                params.mode_cid,
                params.action_cid,
                params.on_event
            );
            return { success: true };
        },

        [COMMANDS.MODE_REORDER_ACTIONS]: async (params, user) => {
            requireParams(params, ['items']);
            if (!Array.isArray(params.items) || params.items.length === 0) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'items must be a non-empty array');
            }
            await app.Mode.reorderModeActions(params.items);
            return { success: true };
        },

    };
}

// ============================================================================
// LOCATION HANDLERS — location hierarchy management
// ============================================================================

function locationHandlers(app) {
    return {

        [COMMANDS.LOCATION_GET_ALL]: async (_params, _user) => {
            return { locations: app.Location ? await app.Location.getAll() : [] };
        },

        [COMMANDS.LOCATION_CREATE]: async (params, user) => {
            requireParams(params, ['name']);
            const location = await app.Location.create(
                params.name.trim(),
                params.parent_id ?? null
            );
            return { location };
        },

        [COMMANDS.LOCATION_UPDATE]: async (params, user) => {
            requireParams(params, ['location_id', 'name']);
            const location = await app.Location.update(params.location_id, params.name.trim());
            return { location };
        },

        [COMMANDS.LOCATION_DELETE]: async (params, user) => {
            requireParams(params, ['location_id']);
            return await app.Location.delete(params.location_id, params.force ?? false);
        },

        [COMMANDS.LOCATION_MOVE]: async (params, user) => {
            requireParams(params, ['location_id']);
            return await app.Location.move(
                params.location_id,
                params.new_parent_id ?? null
            );
        },

    };
}

// ============================================================================
// SCHEDULE HANDLERS — reusable time-predicate definitions + calendar dates
// ============================================================================

function scheduleHandlers(app) {
    return {

        [COMMANDS.SCHEDULE_GET_ALL]: async (_params, _user) => {
            return { schedules: app.Schedule ? await app.Schedule.getAll() : [] };
        },

        [COMMANDS.SCHEDULE_GET]: async (params, _user) => {
            requireParams(params, ['schedule_cid']);
            return { schedule: await app.Schedule.getById(params.schedule_cid) };
        },

        [COMMANDS.SCHEDULE_CREATE]: async (params, _user) => {
            requireParams(params, ['name']);
            const schedule = await app.Schedule.create(
                params.name,
                params.description ?? null,
                params.segments ?? []
            );
            return { schedule };
        },

        [COMMANDS.SCHEDULE_UPDATE]: async (params, _user) => {
            requireParams(params, ['schedule_cid', 'name']);
            const schedule = await app.Schedule.update(
                params.schedule_cid,
                params.name,
                params.description ?? null,
                params.segments ?? []
            );
            return { schedule };
        },

        [COMMANDS.SCHEDULE_DELETE]: async (params, _user) => {
            requireParams(params, ['schedule_cid']);

            const force = params.force ?? true;

            // Probe: which watches reference this schedule as a gating modifier
            // (trigger_mod 'schedule'). A Schedule can no longer be a fire source —
            // it only gates a device-change watch.
            if (!force) {
                const rows = await app.Database.all(
                    `SELECT DISTINCT t.trigger_cid, t.name
                     FROM trigger t
                     JOIN trigger_mod tm
                       ON tm.trigger_cid = t.trigger_cid AND tm.modifier = 'schedule'
                     WHERE tm.value LIKE ?`,
                    [`%${params.schedule_cid}%`]
                );
                const triggers = rows.map(r => ({ trigger_cid: r.trigger_cid, name: r.name }));
                return { confirm_required: triggers.length > 0, triggers };
            }

            await app.Schedule.delete(params.schedule_cid);
            return { schedule_cid: params.schedule_cid };
        },

        [COMMANDS.SCHEDULE_STATUS]: async (params, _user) => {
            requireParams(params, ['schedule_cid']);
            return await app.Schedule.status(params.schedule_cid);
        },

        // ── Curves (reusable time-lookup library) ────────────────────────────

        [COMMANDS.CURVE_GET_ALL]: async (_params, _user) => {
            return { curves: app.Curve ? app.Curve.getAll() : [] };
        },

        [COMMANDS.CURVE_GET]: async (params, _user) => {
            requireParams(params, ['curve_cid']);
            return { curve: app.Curve.getById(params.curve_cid) };
        },

        [COMMANDS.CURVE_CREATE]: async (params, _user) => {
            requireParams(params, ['name']);
            const curve = await app.Curve.create(params.name, params.rows ?? [], params.value_type ?? 'level_percent');
            return { curve };
        },

        [COMMANDS.CURVE_UPDATE]: async (params, _user) => {
            requireParams(params, ['curve_cid', 'name']);
            const curve = await app.Curve.update(params.curve_cid, params.name, params.rows ?? [], params.value_type ?? 'level_percent');
            return { curve };
        },

        [COMMANDS.CURVE_DELETE]: async (params, _user) => {
            requireParams(params, ['curve_cid']);

            const force = params.force ?? true;

            // Probe: which services reference this curve. Deleting a curve that a
            // device still uses would silently strip its brightness-by-time-of-day,
            // so surface the dependents unless the caller forces it.
            if (!force) {
                const rows = await app.Database.all(
                    `SELECT endpoint_cid FROM service_settings WHERE level_curve_cid = ?`,
                    [params.curve_cid]
                );
                return { confirm_required: rows.length > 0, services: rows.map(r => r.endpoint_cid) };
            }

            // Curve.delete() clears every service's reference (DB + in-memory)
            // before removing the curve, so no dangling level_curve_cid is left.
            await app.Curve.delete(params.curve_cid);
            return { curve_cid: params.curve_cid };
        },

        // ---- Calendar: regional holidays (computed) + user special dates ----

        [COMMANDS.CALENDAR_GET_ALL]: async (params, _user) => {
            const year = params.year ?? new Date().getFullYear();
            return {
                region: app.config?.region ?? null,
                dates:  app.Calendar ? app.Calendar.listDates(year) : [],
                custom: app.Calendar ? app.Calendar.getCustom()     : [],
            };
        },

        [COMMANDS.CALENDAR_ADD_CUSTOM]: async (params, _user) => {
            requireParams(params, ['name', 'month', 'day']);
            const row = await app.Calendar.addCustom(
                params.name,
                Number(params.month),
                Number(params.day),
                params.year != null ? Number(params.year) : null
            );
            return { custom_date: row, custom: app.Calendar.getCustom() };
        },

        [COMMANDS.CALENDAR_UPDATE_CUSTOM]: async (params, _user) => {
            requireParams(params, ['holiday_id', 'name', 'month', 'day']);
            const row = await app.Calendar.updateCustom(
                params.holiday_id,
                params.name,
                Number(params.month),
                Number(params.day),
                params.year != null ? Number(params.year) : null
            );
            return { custom_date: row, custom: app.Calendar.getCustom() };
        },

        [COMMANDS.CALENDAR_DELETE_CUSTOM]: async (params, _user) => {
            requireParams(params, ['holiday_id']);
            await app.Calendar.deleteCustom(params.holiday_id);
            return { holiday_id: params.holiday_id, custom: app.Calendar.getCustom() };
        },

    };
}

// ============================================================================
// TRIGGER HANDLERS
// ============================================================================

function triggerHandlers(app) {

    // Resolves the display_value for a single trigger_source row. Only device
    // sources (cluster/group) carry a mappable value; schedule/moment sources
    // have no value to resolve.
    async function resolveSourceDisplayValue(source) {
        if (source.fire_mode === 'schedule' ||
            (source.target_type && source.target_type !== 'cluster' && source.target_type !== 'group')) {
            return null;
        }
        if (!source.target_cid || source.internal_value == null) return source.internal_value;
        const { protocol, cluster_id, attribute_id, endpoint_cid } = parseId(source.target_cid);
        const epRow = await app.Database.get(
            `SELECT endpoint_type_id FROM endpoint WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        const endpoint_type_id = epRow?.endpoint_type_id ?? 0;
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

    // Attach every modifier row to a trigger projection: mode_modifier (with
    // resolved names) and schedule_cids. Shared by GET and GET_ALL.
    async function attachTriggerMods(trigger, modeMap = null) {
        const rows = await app.Database.all(
            `SELECT modifier, value FROM trigger_mod WHERE trigger_cid = ?`,
            [trigger.trigger_cid]
        );

        trigger.mode_modifier = null;
        trigger.schedule_cids = null;

        for (const row of rows) {
            let value;
            try { value = JSON.parse(row.value); } catch { continue; }

            if (row.modifier === 'mode') {
                if (!modeMap) {
                    const allModes = app.Mode ? await app.Mode.getAllModes() : [];
                    modeMap = new Map(allModes.map(m => [m.mode_cid, m.name]));
                }
                trigger.mode_modifier = value.map(cid => ({ mode_cid: cid, name: modeMap.get(cid) ?? cid }));
            } else if (row.modifier === 'schedule') {
                trigger.schedule_cids = value;
            }
        }
    }

    // Attach the watch's headline next fire: the earliest armed edge across its
    // schedule sources (null if it has none). Per-source next fires are attached
    // alongside the source rows.
    async function attachScheduleTimes(trigger) {
        trigger.next_fire_at = app.ScheduleEngine?.nextFireAt(trigger.trigger_cid) ?? null;
    }

    // Enrich loaded trigger_source rows for the client: a display_value for
    // device sources, and the armed next_fire_at for schedule sources.
    async function projectSources(sourceRows) {
        return await Promise.all(sourceRows.map(async s => ({
            ...s,
            display_value: await resolveSourceDisplayValue(s),
            next_fire_at:  s.fire_mode === 'schedule'
                ? (app.ScheduleEngine?.nextFireForSource(s.source_cid) ?? null)
                : null,
        })));
    }

    // Attach per-source run-lists (the program-grid per-row Run) to an already
    // projected `trigger.sources`. Actions owned by a source_cid override the
    // watch default at fire time. Loaded in one query and split per source; a
    // source with no own rows gets `run: []`. Shared by TRIGGER_GET (single
    // detail) and TRIGGER_GET_ALL (so the device "Control this" reverse lens can
    // see schedule-program routines list-wide).
    async function attachSourceRuns(trigger) {
        const sourceCids = (trigger.sources || []).map(s => s.source_cid);
        if (sourceCids.length === 0) return;
        const ph      = sourceCids.map(() => '?').join(', ');
        const runRows = await app.Database.all(
            `SELECT a.owner_cid, a.action_cid, a.execution_order, a.enabled,
                    r.name AS routine_name, al.name AS alert_name
             FROM action a
             LEFT JOIN routine r  ON r.routine_cid = a.action_cid
             LEFT JOIN alert_ al  ON al.alert_id   = a.action_cid
             WHERE a.owner_cid IN (${ph})
             ORDER BY a.execution_order`,
            sourceCids
        );
        const runBySource = {};
        for (const row of runRows) {
            (runBySource[row.owner_cid] ??= []).push({
                action_cid:      row.action_cid,
                name:            row.routine_name ?? row.alert_name,
                kind:            row.routine_name != null ? 'routine' : 'alert',
                execution_order: row.execution_order,
                enabled:         row.enabled,
            });
        }
        for (const s of trigger.sources) s.run = runBySource[s.source_cid] ?? [];
    }

    // Replace a trigger's time-window / day-of-week modifier rows and schedule
    // fire times. Shared by CREATE and UPDATE; only acts on params that are
    // present, except schedule rows which are always cleared for non-schedule
    // types (a type switch must not leave stale fire times).
    // Insert an owner's linked actions in list order. Routines AND alerts share
    // the unified `action` table; the cid prefix carries the kind, so one INSERT
    // covers both. on_event is '' for triggers (the only owner that bulk-writes
    // here today). `actions` is an array of { id } in user order.
    async function insertOwnerActions(tx, owner_cid, actions, on_event = '') {
        for (let i = 0; i < actions.length; i++) {
            await tx.run(
                `INSERT INTO action (owner_cid, action_cid, on_event, execution_order, enabled)
                 VALUES (?, ?, ?, ?, 1)`,
                [owner_cid, actions[i].id, on_event, i + 1]
            );
        }
    }

    // Insert a watch's sources, each with a server-assigned surrogate source_cid
    // and its own per-source fire_mode:
    //   'change'   — device condition, fires on the rising edge (default)
    //   'hold'     — device condition held N seconds (hold_* params)
    //   'schedule' — a clock edge: an inline moment (target_type='moment',
    //                time_spec=<TimeSpec JSON>). A named reusable Schedule is a
    //                gating modifier, never a fire source.
    // A source may carry its own run-list (`actions`) — the program-grid per-row
    // Run — stored in `action` with owner_cid = source_cid (overrides the watch
    // default at fire time). Shared by CREATE and UPDATE.
    async function insertSources(tx, trigger_cid, sources, now) {
        for (let i = 0; i < (sources?.length ?? 0); i++) {
            const s          = sources[i];
            const source_cid = buildUUID('Tsrc');
            const fire_mode  = ['change', 'hold', 'schedule'].includes(s.fire_mode) ? s.fire_mode : 'change';
            const isHold     = fire_mode === 'hold';
            const isSchedule = fire_mode === 'schedule';
            const holdInt    = (v) => isHold && v != null ? parseInt(v, 10) : null;
            const time_spec  = s.time_spec == null ? null
                : (typeof s.time_spec === 'string' ? s.time_spec : JSON.stringify(s.time_spec));

            await tx.run(
                `INSERT INTO trigger_source
                       (source_cid, trigger_cid, target_cid, target_type, internal_value,
                        enabled, created_at, evaluation_order, comparison_operator, threshold_value,
                        fire_mode, hold_duration_seconds, recurring_interval_minutes, max_repeats,
                        time_spec)
                 VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    source_cid, trigger_cid,
                    s.target_cid ?? null,
                    s.target_type ?? (isSchedule ? 'moment' : 'cluster'),
                    isSchedule ? null : (s.internal_value ?? null),
                    now, i + 1,
                    isSchedule ? null : (s.comparison_operator ?? 'eq'),
                    s.threshold_value ?? null,
                    fire_mode,
                    holdInt(s.hold_duration_seconds),
                    holdInt(s.recurring_interval_minutes),
                    holdInt(s.max_repeats),
                    isSchedule ? time_spec : null,
                ]
            );

            // Per-source run override (program-grid per-row Run).
            if (s.actions?.length) await insertOwnerActions(tx, source_cid, s.actions);
        }
    }

    return {

        // Returns all triggers enriched for the list view.
        // Includes routine_count, sources array (with display_value), and resolved mode_modifier (or null).
        // Order: broken last, then name ASC.
        [COMMANDS.TRIGGER_GET_ALL]: async (_params, _user) => {
            const triggers = await app.Database.all(
                `SELECT t.*,
                        (SELECT COUNT(*) FROM action a
                         WHERE a.owner_cid = t.trigger_cid) AS routine_count
                 FROM trigger t
                 ORDER BY t.is_broken ASC, t.name ASC`
            );

            const allModes = app.Mode ? await app.Mode.getAllModes() : [];
            const modeMap  = new Map(allModes.map(m => [m.mode_cid, m.name]));

            for (const trigger of triggers) {
                await attachTriggerMods(trigger, modeMap);
                await attachScheduleTimes(trigger);

                const sourceRows = await app.Database.all(
                    `SELECT * FROM trigger_source WHERE trigger_cid = ? ORDER BY evaluation_order, created_at`,
                    [trigger.trigger_cid]
                );
                trigger.sources = await projectSources(sourceRows);
                await attachSourceRuns(trigger);

                const routineRows = await app.Database.all(
                    `SELECT a.action_cid AS routine_cid
                     FROM action a
                     JOIN routine r ON r.routine_cid = a.action_cid
                     WHERE a.owner_cid = ?`,
                    [trigger.trigger_cid]
                );
                trigger.routine_cids = routineRows.map(r => r.routine_cid);

                // Watch-default alerts (fired directly, no routine wrapper) —
                // mirror routine_cids so the behaviors lens can list them the
                // same way it lists routines.
                const alertRows = await app.Database.all(
                    `SELECT a.action_cid AS alert_id
                     FROM action a
                     JOIN alert_ al ON al.alert_id = a.action_cid
                     WHERE a.owner_cid = ?`,
                    [trigger.trigger_cid]
                );
                trigger.alert_ids = alertRows.map(r => r.alert_id);

                // Live hold-countdown state (source_cid/member/started_at/fire_at)
                // so the card can render running countdowns; empty if none held.
                trigger.active_holds = app.Timer?.getActiveHolds?.(trigger.trigger_cid) ?? [];
            }

            return { triggers };
        },

        // Returns a single trigger with full detail: routines and mode_modifier.
        [COMMANDS.TRIGGER_GET]: async (params, user) => {
            requireParams(params, ['trigger_cid']);

            const trigger = await app.Database.get(
                `SELECT * FROM trigger WHERE trigger_cid = ?`,
                [params.trigger_cid]
            );
            if (!trigger) throw new CommandError(ERRORS.TRIGGER_NOT_FOUND, `Trigger not found: ${params.trigger_cid}`);

            // Linked routines and alerts both live in the unified `action` table
            // (on_event '' for triggers); the INNER JOIN to each target table
            // splits them by kind without needing the cid prefix here.
            trigger.routines = await app.Database.all(
                `SELECT a.owner_cid AS trigger_cid, a.action_cid AS routine_cid,
                        r.name, a.execution_order, a.enabled
                 FROM action a
                 JOIN routine r ON r.routine_cid = a.action_cid
                 WHERE a.owner_cid = ?
                 ORDER BY a.execution_order`,
                [trigger.trigger_cid]
            );
            // Mirror TRIGGER_GET_ALL's flat routine_cids so every consumer (the
            // device "Control" reverse lens) sees one canonical shape regardless
            // of which endpoint fetched the trigger.
            trigger.routine_cids = trigger.routines.map(r => r.routine_cid);

            // Alerts fired directly by this watch (no routine wrapper).
            trigger.alerts = await app.Database.all(
                `SELECT a.action_cid AS alert_id, al.name, a.execution_order, a.enabled
                 FROM action a
                 JOIN alert_ al ON al.alert_id = a.action_cid
                 WHERE a.owner_cid = ?
                 ORDER BY a.execution_order`,
                [trigger.trigger_cid]
            );

            await attachTriggerMods(trigger);
            await attachScheduleTimes(trigger);

            const sourceRows = await app.Database.all(
                `SELECT * FROM trigger_source WHERE trigger_cid = ? ORDER BY evaluation_order, created_at`,
                [trigger.trigger_cid]
            );
            trigger.sources = await projectSources(sourceRows);
            await attachSourceRuns(trigger);

            trigger.active_holds = app.Timer?.getActiveHolds?.(trigger.trigger_cid) ?? [];

            return { trigger };
        },

        // Returns triggerable attribute+value pairs for an endpoint.
        // Drives from attribute_dict (not cluster_adapter_dict) so all supported
        // attributes appear, not just those with mapped values.
        // LEFT JOINs cluster_adapter_dict to add mapped display values where they exist.
        // Only includes attributes the device actually has in the in-memory index.
        [COMMANDS.TRIGGER_GET_ENDPOINT_ATTRS]: async (params, user) => {
            requireParams(params, ['endpoint_cid']);

            const { endpoint_cid } = params;
            const { protocol }     = parseId(endpoint_cid);

            // Look up endpoint_type_id from the persisted endpoint table
            const epRow = await app.Database.get(
                `SELECT endpoint_type_id FROM endpoint WHERE endpoint_cid = ?`,
                [endpoint_cid]
            );
            if (!epRow) return { attrs: [] };

            const { endpoint_type_id } = epRow;

            // Collect clusters for this endpoint from the in-memory index and build
            // a set of (cluster_id, attribute_id) pairs the device actually supports.
            const allClusters = app.DeviceService.getAllClusters();
            const epClusters  = Object.values(allClusters)
                .filter(cl => cl.cluster_cid.startsWith(endpoint_cid + '.'));

            if (epClusters.length === 0) return { attrs: [] };

            const supportedAttrs = new Set();
            for (const Cluster of epClusters) {
                for (const attr_id of Cluster.getAttributeIds()) {
                    supportedAttrs.add(`${Cluster.cluster_id}.${attr_id}`);
                }
            }

            const cluster_ids = epClusters.map(cl => cl.cluster_id);

            // One row per attribute+value combination (mapped → one row per
            // value; non-mapped → one row with null internal_value).
            const rows = await _resolveEndpointAttrRows(app, {
                endpoint_type_id, protocol, cluster_ids, kind: 'trigger', supportedAttrs,
            });
            const attrs = _buildTriggerAttrs(rows,
                row => buildId(endpoint_cid, row.cluster_id, row.attribute_id));

            return { attrs };
        },

        [COMMANDS.TRIGGER_GET_GROUP_ATTRS]: async (params, user) => {
            requireParams(params, ['cluster_group_cid']);

            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group || !group.members?.length) return { attrs: [] };

            const first_cid    = group.members[0];
            const { protocol, cluster_id, endpoint_cid } = parseId(first_cid);

            const epRow = await app.Database.get(
                `SELECT endpoint_type_id FROM endpoint WHERE endpoint_cid = ?`,
                [endpoint_cid]
            );
            if (!epRow) return { attrs: [] };

            const { endpoint_type_id } = epRow;

            // Use the first member's cluster to determine which attributes are supported
            const firstCluster = app.DeviceService.getCluster(first_cid);
            if (!firstCluster) return { attrs: [] };

            const supportedAttrs = new Set(
                firstCluster.getAttributeIds().map(attr_id => `${cluster_id}.${attr_id}`)
            );

            const rows = await _resolveEndpointAttrRows(app, {
                endpoint_type_id, protocol, cluster_ids: [cluster_id], kind: 'trigger', supportedAttrs,
            });
            const attrs = _buildTriggerAttrs(rows,
                row => `${params.cluster_group_cid}:${row.attribute_id}`);

            return { attrs };
        },

        // Create a trigger. trigger_cid is a server-assigned UUIDv7.
        // Optional sources array: [{ target_cid, internal_value }] — all saved in the same transaction.
        [COMMANDS.TRIGGER_CREATE]: async (params, user) => {
            requireParams(params, ['name']);

            const now         = new Date().toISOString();
            const trigger_cid = buildUUID('Trig');

            try {
                await app.Database.transaction(async (tx) => {

                    // A watch is name + enabled + source_logic + modifiers. Fire
                    // semantics (change/hold/schedule) live per source, not here.
                    await tx.run(
                        `INSERT INTO trigger (trigger_cid, name, description, enabled, created_at, is_broken, source_logic)
                         VALUES (?, ?, ?, 1, ?, 0, ?)`,
                        [
                            trigger_cid,
                            params.name.trim(),
                            params.description?.trim() || null,
                            now,
                            params.source_logic ?? 'or',
                        ]
                    );

                    await insertSources(tx, trigger_cid, params.sources, now);

                    if (params.mode_cids?.length > 0) {
                        await tx.run(
                            `INSERT INTO trigger_mod (trigger_cid, modifier, value, created_at)
                             VALUES (?, 'mode', ?, ?)`,
                            [trigger_cid, JSON.stringify(params.mode_cids), now]
                        );
                    }

                    if (params.schedule_cids?.length > 0) {
                        await tx.run(
                            `INSERT INTO trigger_mod (trigger_cid, modifier, value, created_at)
                             VALUES (?, 'schedule', ?, ?)`,
                            [trigger_cid, JSON.stringify(params.schedule_cids), now]
                        );
                    }

                    // Linked actions — routines AND alerts in one ordered list.
                    // Falls back to routine_cids for older callers.
                    const actions = params.actions
                        ?? (params.routine_cids ?? []).map(id => ({ id }));
                    await insertOwnerActions(tx, trigger_cid, actions);
                });
            } catch (err) {
                if (err.code === '23505') {
                    throw new CommandError(ERRORS.CONFLICT, 'This source is already assigned to this trigger');
                }
                throw err;
            }

            // Arm the first occurrence of any schedule sources (no-op otherwise).
            await app.ScheduleEngine?.rearm(trigger_cid);

            return { trigger_cid };
        },

        // Update name, enabled, mode modifier, linked routines, and sources.
        // If sources is provided, existing sources are replaced entirely.
        [COMMANDS.TRIGGER_UPDATE]: async (params, user) => {
            requireParams(params, ['trigger_cid']);

            const { trigger_cid } = params;

            await app.Database.transaction(async (tx) => {
                if (params.name !== undefined || params.enabled !== undefined ||
                    params.description !== undefined || params.source_logic !== undefined) {
                    const existing = await tx.get(
                        `SELECT name, description, enabled, source_logic
                         FROM trigger WHERE trigger_cid = ?`,
                        [trigger_cid]
                    );
                    if (!existing) throw new CommandError(ERRORS.TRIGGER_NOT_FOUND, `Trigger not found: ${trigger_cid}`);

                    await tx.run(
                        `UPDATE trigger SET name = ?, description = ?, enabled = ?, source_logic = ?
                         WHERE trigger_cid = ?`,
                        [
                            params.name         !== undefined ? params.name.trim()                   : existing.name,
                            params.description  !== undefined ? (params.description?.trim() || null)  : existing.description,
                            params.enabled      !== undefined ? (params.enabled === 1 ? 1 : 0)        : existing.enabled,
                            params.source_logic !== undefined ? params.source_logic                   : existing.source_logic,
                            trigger_cid,
                        ]
                    );
                }

                if (params.mode_cids !== undefined) {
                    await tx.run(
                        `DELETE FROM trigger_mod WHERE trigger_cid = ? AND modifier = 'mode'`,
                        [trigger_cid]
                    );
                    if (params.mode_cids.length > 0) {
                        await tx.run(
                            `INSERT INTO trigger_mod (trigger_cid, modifier, value, created_at)
                             VALUES (?, 'mode', ?, ?)`,
                            [trigger_cid, JSON.stringify(params.mode_cids), new Date().toISOString()]
                        );
                    }
                }

                if (params.schedule_cids !== undefined) {
                    await tx.run(
                        `DELETE FROM trigger_mod WHERE trigger_cid = ? AND modifier = 'schedule'`,
                        [trigger_cid]
                    );
                    if (params.schedule_cids.length > 0) {
                        await tx.run(
                            `INSERT INTO trigger_mod (trigger_cid, modifier, value, created_at)
                             VALUES (?, 'schedule', ?, ?)`,
                            [trigger_cid, JSON.stringify(params.schedule_cids), new Date().toISOString()]
                        );
                    }
                }

                if (params.actions !== undefined || params.routine_cids !== undefined) {
                    await tx.run(`DELETE FROM action WHERE owner_cid = ?`, [trigger_cid]);
                    const actions = params.actions
                        ?? (params.routine_cids ?? []).map(id => ({ id }));
                    await insertOwnerActions(tx, trigger_cid, actions);
                }

                if (params.sources !== undefined) {
                    // Sources are replaced wholesale and get fresh source_cids, so
                    // their per-source run rows (owner_cid = old source_cid) must be
                    // cleared first or they orphan.
                    await tx.run(
                        `DELETE FROM action WHERE owner_cid IN
                            (SELECT source_cid FROM trigger_source WHERE trigger_cid = ?)`,
                        [trigger_cid]
                    );
                    await tx.run(`DELETE FROM trigger_source WHERE trigger_cid = ?`, [trigger_cid]);
                    await insertSources(tx, trigger_cid, params.sources, new Date().toISOString());
                }

            });

            // Clear any in-progress hold countdowns — config/sources/enabled may
            // have changed. They re-arm on the next rising edge with fresh config.
            app.Timer?.cancelHoldsForTrigger?.(trigger_cid);

            // Recompute the armed occurrence — covers enable/disable, edited
            // fire times, and switches to/from the schedule type.
            await app.ScheduleEngine?.rearm(trigger_cid);

            return { trigger_cid };
        },

        // Delete a trigger and all its linked rows. Errors if not found.
        [COMMANDS.TRIGGER_DELETE]: async (params, user) => {
            requireParams(params, ['trigger_cid']);

            const { trigger_cid } = params;
            const force = params.force ?? true;

            if (!force) {
                const orphanRows = await app.Database.all(
                    `SELECT DISTINCT r.routine_cid, r.name
                     FROM routine r
                     JOIN action a ON a.action_cid = r.routine_cid
                     WHERE (a.owner_cid = ?
                            OR a.owner_cid IN (SELECT source_cid FROM trigger_source WHERE trigger_cid = ?))
                       AND (SELECT COUNT(*) FROM action a2
                            WHERE a2.action_cid = r.routine_cid) = 1`,
                    [trigger_cid, trigger_cid]
                );

                const routines = orphanRows.map(r => ({ routine_cid: r.routine_cid, name: r.name }));

                return {
                    confirm_required: routines.length > 0,
                    routines,
                };
            }

            await app.Database.transaction(async (tx) => {
                const existing = await tx.get(
                    `SELECT trigger_cid FROM trigger WHERE trigger_cid = ?`,
                    [trigger_cid]
                );
                if (!existing) throw new CommandError(ERRORS.TRIGGER_NOT_FOUND, `Trigger not found: ${trigger_cid}`);

                // Per-source run rows (owner_cid = source_cid) before the sources.
                await tx.run(
                    `DELETE FROM action WHERE owner_cid IN
                        (SELECT source_cid FROM trigger_source WHERE trigger_cid = ?)`,
                    [trigger_cid]
                );
                await tx.run(`DELETE FROM trigger_source   WHERE trigger_cid = ?`, [trigger_cid]);
                await tx.run(`DELETE FROM trigger_mod      WHERE trigger_cid = ?`, [trigger_cid]);
                await tx.run(`DELETE FROM action           WHERE owner_cid = ?`,   [trigger_cid]);
                await tx.run(`DELETE FROM trigger          WHERE trigger_cid = ?`, [trigger_cid]);
            });

            app.Timer?.cancelHoldsForTrigger?.(trigger_cid);
            app.ScheduleEngine?.cancel(trigger_cid);

            return { trigger_cid };
        },

        // Toggle enabled on a single trigger. No transaction needed.
        [COMMANDS.TRIGGER_TOGGLE]: async (params, user) => {
            requireParams(params, ['trigger_cid']);

            const { trigger_cid } = params;
            const row = await app.Database.get(
                'SELECT enabled FROM trigger WHERE trigger_cid=?', [trigger_cid]
            );
            if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'Trigger not found');
            const enabled = row.enabled ? 0 : 1;

            await app.Database.run(
                'UPDATE trigger SET enabled=? WHERE trigger_cid=?', [enabled, trigger_cid]
            );

            // A disabled trigger must not keep an in-progress hold countdown
            // alive; a schedule arms/disarms with its enabled state.
            app.Timer?.cancelHoldsForTrigger?.(trigger_cid);
            await app.ScheduleEngine?.rearm(trigger_cid);

            return { trigger_cid, enabled };
        },

        // Cancel an in-progress hold-watch countdown. The watch stays active and
        // re-arms on the next rising edge — same semantics as cancelling a watch.
        [COMMANDS.TRIGGER_HOLD_CANCEL]: async (params, user) => {
            requireParams(params, ['trigger_cid']);
            // Cancel across all of the watch's hold sources, optionally narrowed
            // to one member (a watch may now hold several sources independently).
            app.Timer?.cancelHoldsForTrigger?.(params.trigger_cid, params.member_cluster_cid ?? null);
            return { trigger_cid: params.trigger_cid, member_cluster_cid: params.member_cluster_cid ?? null };
        },

        // Add a source to an existing trigger.
        [COMMANDS.TRIGGER_SOURCE_ADD]: async (params, user) => {
            requireParams(params, ['trigger_cid', 'target_cid', 'internal_value']);

            const { trigger_cid, target_cid, internal_value } = params;
            const existing = await app.Database.get(
                'SELECT trigger_cid FROM trigger WHERE trigger_cid = ?', [trigger_cid]
            );
            if (!existing) throw new CommandError(ERRORS.TRIGGER_NOT_FOUND, `Trigger not found: ${trigger_cid}`);

            try {
                const countRow = await app.Database.get(
                    `SELECT COUNT(*) AS n FROM trigger_source WHERE trigger_cid = ?`, [trigger_cid]
                );
                const evaluation_order = (countRow?.n ?? 0) + 1;
                await app.Database.run(
                    `INSERT INTO trigger_source (source_cid, trigger_cid, target_cid, target_type, internal_value, enabled, created_at, evaluation_order, fire_mode)
                     VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'change')`,
                    [buildUUID('Tsrc'), trigger_cid, target_cid, params.target_type ?? 'cluster', internal_value, new Date().toISOString(), evaluation_order]
                );
            } catch (err) {
                if (err.code === '23505') {
                    throw new CommandError(ERRORS.CONFLICT, 'This source already exists on this trigger');
                }
                throw err;
            }

            return { trigger_cid, target_cid, internal_value };
        },

        // Remove a source from a trigger.
        [COMMANDS.TRIGGER_SOURCE_DELETE]: async (params, user) => {
            requireParams(params, ['trigger_cid', 'target_cid', 'internal_value']);

            const { trigger_cid, target_cid, internal_value } = params;
            // Clear the source's per-source run rows first (owner_cid = source_cid).
            await app.Database.run(
                `DELETE FROM action WHERE owner_cid IN
                    (SELECT source_cid FROM trigger_source
                     WHERE trigger_cid = ? AND target_cid = ? AND internal_value = ?)`,
                [trigger_cid, target_cid, internal_value]
            );
            const result = await app.Database.run(
                `DELETE FROM trigger_source WHERE trigger_cid = ? AND target_cid = ? AND internal_value = ?`,
                [trigger_cid, target_cid, internal_value]
            );
            if (result.changes === 0) throw new CommandError(ERRORS.NOT_FOUND, 'Source not found');

            return { trigger_cid, target_cid, internal_value };
        },

        // Reorder trigger sources. order is array of { old_order, new_order }.
        [COMMANDS.TRIGGER_SOURCE_REORDER]: async (params, user) => {
            requireParams(params, ['trigger_cid', 'order']);

            const offset = 10000;
            for (const item of params.order) {
                await app.Database.run(
                    `UPDATE trigger_source SET evaluation_order = ?
                     WHERE trigger_cid = ? AND evaluation_order = ?`,
                    [item.new_order + offset, params.trigger_cid, item.old_order]
                );
            }
            for (const item of params.order) {
                await app.Database.run(
                    `UPDATE trigger_source SET evaluation_order = ?
                     WHERE trigger_cid = ? AND evaluation_order = ?`,
                    [item.new_order, params.trigger_cid, item.new_order + offset]
                );
            }

            return { trigger_cid: params.trigger_cid };
        },

    };
}

// ============================================================================
// TIMER HANDLERS — standalone timer management
// ============================================================================

function timerHandlers(app) {
    return {

        // Create a new ad-hoc one-shot timer.
        //
        // Requires target_cid, action ('on'|'off'), and either duration_seconds
        // (converted to fire_at = now + duration) or an explicit fire_at ISO
        // timestamp. Hold watches are triggers now — created via TRIGGER_CREATE.
        [COMMANDS.TIMER_SET]: async (params, user) => {
            requireParams(params, ['target_cid', 'action']);

            const { target_cid, action } = params;
            const target_type = params.target_type ?? 'cluster';

            if (!['on', 'off'].includes(action)) {
                throw new CommandError(ERRORS.INVALID_REQUEST,
                    `Invalid action "${action}" — must be 'on' or 'off'`);
            }

            if (!params.duration_seconds && !params.fire_at) {
                throw new CommandError(ERRORS.MISSING_PARAMS,
                    'Ad-hoc timers require duration_seconds or fire_at');
            }

            const fire_at = params.fire_at
                ? params.fire_at
                : new Date(Date.now() + parseInt(params.duration_seconds, 10) * 1000).toISOString();

            const result = await app.Timer.add({ timer_type: 'adhoc', target_cid, target_type, action, fire_at });

            if (!result.success) {
                if (result.error === 'CONFLICT') {
                    throw new CommandError(ERRORS.CONFLICT, result.message);
                }
                throw new CommandError(ERRORS.INVALID_REQUEST, result.error ?? 'Failed to create timer');
            }

            log(app, 'INFO', 'Commands', `Timer created: ${result.timer.timer_cid} (adhoc) → ${target_cid}`);

            return { timer: app.Timer.projectForClient(result.timer) };
        },

        // Cancel an active ad-hoc timer by timer_cid (fully removes it).
        [COMMANDS.TIMER_CANCEL]: async (params, user) => {
            requireParams(params, ['timer_cid']);

            const cancelled = await app.Timer.cancel(params.timer_cid, 'user');

            if (!cancelled) {
                throw new CommandError(ERRORS.NOT_FOUND,
                    `Timer not found or already inactive: ${params.timer_cid}`);
            }

            return { timer_cid: params.timer_cid };
        },

        // Permanently remove an ad-hoc timer by timer_cid (equivalent to TIMER_CANCEL).
        [COMMANDS.TIMER_DELETE]: async (params, user) => {
            requireParams(params, ['timer_cid']);

            const deleted = await app.Timer.deleteTimer(params.timer_cid, 'user');

            if (!deleted) {
                throw new CommandError(ERRORS.NOT_FOUND,
                    `Timer not found or already inactive: ${params.timer_cid}`);
            }

            return { timer_cid: params.timer_cid };
        },

        // Return active timers. If target_cid is provided, scopes to that target only.
        // Strips the internal _timeout_handle; includes all fields relevant to the client.
        [COMMANDS.TIMER_LIST]: async (params, user) => {
            let raw_timers;

            if (params.target_cid) {
                raw_timers = app.Timer.getActive(params.target_cid);
            } else {
                raw_timers = Object.values(app.Timer.TIMER_MAP);
            }

            const timers = raw_timers.map(t => app.Timer.projectForClient(t));

            // Manual (toggle) holds ride the same home-screen card but aren't timer
            // rows — fold them into the same response so the home screen reads both
            // from one fetch. Scoped to target_cid when given.
            let manual_holds = app.DeviceService.listManualHolds();
            if (params.target_cid) {
                manual_holds = manual_holds.filter(h => h.cluster_cid === params.target_cid);
            }

            return { timers, count: timers.length, manual_holds };
        },

        // Manually release an active toggle hold from the home screen.
        [COMMANDS.OVERRIDE_HOLD_RELEASE]: async (params, _user) => {
            requireParams(params, ['cluster_cid']);
            const released = await app.DeviceService.releaseHold(params.cluster_cid, 'user');
            return { success: released };
        },

        // ----------------------------------------------------------------
        // Telemetry — time-series sensor history for charts. Completed hours
        // come from telemetry_rollup; the in-progress hour is aggregated live
        // from raw so "now" appears on the chart.
        // ----------------------------------------------------------------
        [COMMANDS.TELEMETRY_GET_SERIES]: async (params, _user) => {
            requireParams(params, ['target_cid']);
            const { target_cid } = params;

            const to   = params.to   || new Date().toISOString();
            const from = params.from || new Date(Date.now() - 7 * 86_400_000).toISOString();

            // Resolution scales with the range so any timeframe stays chartable.
            // Stored rollup is hourly; coarser units (day/week/month/year) are
            // re-aggregated on the fly — min/max/avg/count are composable, so the
            // cascade is exact (count-weighted mean). granularity may be requested
            // explicitly, or is derived from the span to cap the point count.
            const VALID = new Set(['hour', 'day', 'week', 'month', 'year']);

            let granularity = params.granularity;
            if (!VALID.has(granularity)) {
                const hours = (Date.parse(to) - Date.parse(from)) / 3_600_000;
                granularity = hours <= 14  * 24 ? 'hour'
                            : hours <= 120 * 24 ? 'day'
                            : hours <= 730 * 24 ? 'week'
                            : 'month';
            }

            // Bucket label is resolved per-dialect by the adapter. granularity is
            // whitelisted above (and re-checked in bucketExpr), so there is no
            // identifier injection despite the dynamic resolution.
            const bucketExpr = app.Database.bucketExpr(granularity, 'bucket');
            const series = await app.Database.all(
                `SELECT ${bucketExpr} AS bucket,
                        min(min_value) AS min_value,
                        max(max_value) AS max_value,
                        sum(avg_value * sample_count) / NULLIF(sum(sample_count), 0) AS avg_value,
                        sum(sample_count) AS sample_count
                 FROM telemetry_rollup
                 WHERE target_cid = ? AND granularity = 'hour'
                   AND bucket >= ? AND bucket <= ?
                 GROUP BY 1
                 ORDER BY 1`,
                [target_cid, from, to]
            );

            // pg returns numeric/bigint aggregates as strings — coerce to numbers.
            for (const row of series) {
                row.min_value    = Number(row.min_value);
                row.max_value    = Number(row.max_value);
                row.avg_value    = Number(row.avg_value);
                row.sample_count = Number(row.sample_count);
            }

            // Hourly view: fold in the in-progress hour from raw so "now" shows.
            if (granularity === 'hour') {
                const now       = new Date();
                const hourStart = new Date(Date.UTC(
                    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours()
                ));
                const hourBucket = `${hourStart.toISOString().slice(0, 13)}:00:00Z`;
                if (hourBucket >= from && hourBucket <= to) {
                    const live = await app.Database.get(
                        `SELECT min(value) AS min_value, max(value) AS max_value,
                                avg(value) AS avg_value, count(*) AS sample_count
                         FROM telemetry
                         WHERE target_cid = ? AND recorded_at >= ?`,
                        [target_cid, hourStart.toISOString()]
                    );
                    if (live && Number(live.sample_count) > 0) {
                        series.push({
                            bucket:       hourBucket,
                            min_value:    Number(live.min_value),
                            max_value:    Number(live.max_value),
                            avg_value:    Number(live.avg_value),
                            sample_count: Number(live.sample_count),
                        });
                    }
                }
            }

            // Unit / display name for chart labels — from the in-memory dict.
            const { protocol, cluster_id, attribute_id } = parseId(target_cid);
            const attrDef = app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id];

            return {
                target_cid,
                from,
                to,
                granularity,
                unit: attrDef?.unit ?? null,
                name: attrDef?.system_name ?? attrDef?.name ?? null,
                series,
            };
        },

        // ----------------------------------------------------------------
        // Telemetry range — the recorded low/high for a single reading over a
        // trailing window (default 30 days). Used to scale a relative gauge
        // (e.g. the thermometer mercury) to each service's own history rather
        // than a fixed band. Reads the hourly rollup (indexed by PK); the live,
        // not-yet-rolled-up hour is folded in by the client against its current
        // value, so a fresh extreme never overflows the gauge.
        // ----------------------------------------------------------------
        [COMMANDS.TELEMETRY_GET_RANGE]: async (params, _user) => {
            requireParams(params, ['target_cid']);
            const { target_cid } = params;

            const days = Number.isFinite(params.days) ? params.days : 30;
            const from = new Date(Date.now() - days * 86_400_000).toISOString();

            const row = await app.Database.get(
                `SELECT min(min_value) AS lo, max(max_value) AS hi,
                        sum(sample_count) AS sample_count
                 FROM telemetry_rollup
                 WHERE target_cid = ? AND granularity = 'hour' AND bucket >= ?`,
                [target_cid, from]
            );

            const sample_count = row ? Number(row.sample_count) : 0;
            return {
                target_cid,
                from,
                lo: sample_count > 0 ? Number(row.lo) : null,
                hi: sample_count > 0 ? Number(row.hi) : null,
                sample_count,
            };
        },

    };
}

// ============================================================================
// ROUTINE HANDLERS — routine queries
// ============================================================================

function routineHandlers(app) {
    return {

        // ----------------------------------------------------------------
        // Queries
        // ----------------------------------------------------------------

        [COMMANDS.ROUTINE_GET_ALL]: async (_params, _user) => {
            const routines = await app.Database.all(
                `SELECT * FROM routine ORDER BY name`
            );

            for (const routine of routines) {
                routine.actions = await app.Database.all(
                    `SELECT * FROM routine_action
                     WHERE routine_cid = ?
                     ORDER BY execution_order`,
                    [routine.routine_cid]
                );
            }

            return { routines };
        },

        [COMMANDS.ROUTINE_GET]: async (params, user) => {
            requireParams(params, ['routine_cid']);

            const routine = await app.Database.get(
                `SELECT * FROM routine WHERE routine_cid = ?`,
                [params.routine_cid]
            );

            if (!routine) {
                throw new CommandError(ERRORS.NOT_FOUND, `Routine not found: ${params.routine_cid}`);
            }

            routine.actions = await app.Database.all(
                `SELECT * FROM routine_action
                 WHERE routine_cid = ?
                 ORDER BY execution_order`,
                [params.routine_cid]
            );

            return { routine };
        },

        // Returns trigger_cids for all triggers that include this routine.
        [COMMANDS.ROUTINE_GET_TRIGGERS]: async (params, user) => {
            requireParams(params, ['routine_cid']);
            const rows = await app.Database.all(
                `SELECT DISTINCT owner_cid AS trigger_cid FROM action
                 WHERE action_cid = ? AND owner_cid LIKE 'Trig.%'`,
                [params.routine_cid]
            );
            return { trigger_cids: rows.map(r => r.trigger_cid) };
        },

        // Returns a unified flat list of commands and writable attributes for an endpoint.
        // Both are tagged with a kind field ('command' | 'attribute') so the client can
        // branch internally without exposing the distinction to the user.
        [COMMANDS.ROUTINE_GET_ENDPOINT_ACTIONS]: async (params, user) => {
            requireParams(params, ['endpoint_cid']);

            const { endpoint_cid } = params;
            const { protocol }     = parseId(endpoint_cid);
            const clusterDict      = app.Dictionaries?.CLUSTER_DICT;
            const commandDict      = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const attrDict         = app.Dictionaries?.ATTRIBUTE_DICT;

            const allClusters = app.DeviceService.getAllClusters();
            const epClusters  = Object.values(allClusters)
                .filter(cl => cl.cluster_cid.startsWith(endpoint_cid + '.'));

            if (epClusters.length === 0) return { actions: [] };

            // ── Command entries ───────────────────────────────────────────────
            const commandActions = [];
            for (const cl of epClusters) {
                const clusterEntry = clusterDict?.[protocol]?.[cl.cluster_id];
                if (clusterEntry?.suppress_routine) continue;
                const cluster_name    = clusterEntry?.system_name ?? null;
                const active_features = cl.active_features ?? [];
                const dictCmds        = Object.values(commandDict?.[protocol]?.[cl.cluster_id] ?? {});
                for (const cmd of dictCmds) {
                    if (cmd.direction !== 'client' || cmd.is_provisional) continue;
                    if (cmd.suppress_routine) continue;
                    if (cmd.required_feature != null && !active_features.includes(cmd.required_feature)) continue;
                    commandActions.push({
                        kind:        'command',
                        cluster_cid: cl.cluster_cid,
                        cluster_name,
                        command_id:  cmd.command_id,
                        action_name: cmd.system_name,
                        description: cmd.description ?? null,
                    });
                }
            }

            // ── Attribute entries ─────────────────────────────────────────────
            const epRow = await app.Database.get(
                `SELECT endpoint_type_id FROM endpoint WHERE endpoint_cid = ?`,
                [endpoint_cid]
            );

            const attrActions = [];
            if (epRow) {
                const { endpoint_type_id } = epRow;

                const supportedAttrs = new Set();
                for (const Cluster of epClusters) {
                    for (const attr_id of Cluster.getAttributeIds()) {
                        supportedAttrs.add(`${Cluster.cluster_id}.${attr_id}`);
                    }
                }

                const cluster_ids = epClusters.map(cl => cl.cluster_id);

                const rows = await _resolveEndpointAttrRows(app, {
                    endpoint_type_id, protocol, cluster_ids, kind: 'routine', supportedAttrs,
                });

                for (const attr of _groupAttrValueOptions(rows)) {
                    attrActions.push({
                        kind:           'attribute',
                        cluster_cid:    buildId(endpoint_cid, attr.cluster_id),
                        cluster_name:   attr.cluster_name,
                        attribute_id:   attr.attribute_id,
                        action_name:    attr.attribute_name,
                        value_category: attr.value_options.length > 0 ? 'discrete' : 'numeric',
                        value_options:  attr.value_options,
                    });
                }
            }

            const actions = [...commandActions, ...attrActions]
                .sort((a, b) => (a.action_name ?? '').localeCompare(b.action_name ?? ''));

            return { actions };
        },

        // Returns the intersection of actionable commands and writable attributes
        // across all members of a group. Only actions supported by every member
        // are returned, so the routine can safely target the whole group.
        //
        // Response shape matches ROUTINE_GET_ENDPOINT_ACTIONS so the client
        // can use the same rendering path.
        [COMMANDS.ROUTINE_GET_GROUP_ACTIONS]: async (params, user) => {
            requireParams(params, ['cluster_group_cid']);

            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group) throw new CommandError(ERRORS.NOT_FOUND, `Group not found: ${params.cluster_group_cid}`);
            if (group.members.length === 0) return { actions: [] };

            const memberSet    = new Set(group.members);
            const clusterDict  = app.Dictionaries?.CLUSTER_DICT;
            const commandDict  = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const allClusters  = app.DeviceService.getAllClusters();

            // Collect the unique endpoint_cids across all members so we can
            // load actions per endpoint, then filter to group members only.
            const uniqueEpCids = [...new Set(
                group.members.map(cid => parseId(cid).endpoint_cid)
            )];

            // ── Build per-member action sets ──────────────────────────────────
            // For each member, collect the set of (action_name) strings it supports.
            // We intersect these at the end to find universally-supported actions.

            // memberActionNames[cluster_cid] = Set of action_names
            const memberActionNames = new Map();

            // Also keep the full action objects from the first member we encounter
            // for each action_name — used to build the final response.
            const actionByName = new Map();

            for (const ep_cid of uniqueEpCids) {
                const { protocol } = parseId(ep_cid);
                const epClusters   = Object.values(allClusters)
                    .filter(cl => cl.cluster_cid.startsWith(ep_cid + '.') && memberSet.has(cl.cluster_cid));

                for (const cl of epClusters) {
                    const names = new Set();

                    // Commands
                    const clusterEntry    = clusterDict?.[protocol]?.[cl.cluster_id];
                    if (!clusterEntry?.suppress_routine) {
                        const cluster_name    = clusterEntry?.system_name ?? null;
                        const active_features = cl.active_features ?? [];
                        const dictCmds        = Object.values(commandDict?.[protocol]?.[cl.cluster_id] ?? {});
                        for (const cmd of dictCmds) {
                            if (cmd.direction !== 'client' || cmd.is_provisional) continue;
                            if (cmd.suppress_routine) continue;
                            if (cmd.required_feature != null && !active_features.includes(cmd.required_feature)) continue;
                            names.add(cmd.system_name);
                            if (!actionByName.has(cmd.system_name)) {
                                actionByName.set(cmd.system_name, {
                                    kind:        'command',
                                    cluster_cid: cl.cluster_cid,
                                    cluster_name,
                                    command_id:  cmd.command_id,
                                    action_name: cmd.system_name,
                                    description: cmd.description ?? null,
                                });
                            }
                        }
                    }

                    // Writable attributes — load from DB for this endpoint
                    const epRow = await app.Database.get(
                        `SELECT endpoint_type_id FROM endpoint WHERE endpoint_cid = ?`,
                        [ep_cid]
                    );
                    if (epRow) {
                        const supportedAttrs = new Set(cl.getAttributeIds().map(id => `${cl.cluster_id}.${id}`));
                        const rows = await _resolveEndpointAttrRows(app, {
                            endpoint_type_id: epRow.endpoint_type_id, protocol,
                            cluster_ids: [cl.cluster_id], kind: 'routine', supportedAttrs,
                        });

                        for (const attr of _groupAttrValueOptions(rows)) {
                            const actionName = attr.attribute_name;
                            names.add(actionName);
                            if (!actionByName.has(actionName)) {
                                actionByName.set(actionName, {
                                    kind:           'attribute',
                                    cluster_cid:    buildId(ep_cid, attr.cluster_id),
                                    cluster_name:   attr.cluster_name,
                                    attribute_id:   attr.attribute_id,
                                    action_name:    actionName,
                                    value_category: attr.value_options.length > 0 ? 'discrete' : 'numeric',
                                    value_options:  attr.value_options,
                                });
                            }
                        }
                    }

                    memberActionNames.set(cl.cluster_cid, names);
                }
            }

            // ── Intersect across all members ──────────────────────────────────
            // Start with all action names from the first member, then remove any
            // name not supported by every subsequent member.
            let intersection = null;
            for (const names of memberActionNames.values()) {
                if (intersection === null) {
                    intersection = new Set(names);
                } else {
                    for (const name of intersection) {
                        if (!names.has(name)) intersection.delete(name);
                    }
                }
            }

            if (!intersection || intersection.size === 0) return { actions: [] };

            const actions = [...intersection]
                .map(name => actionByName.get(name))
                .filter(Boolean)
                .sort((a, b) => (a.action_name ?? '').localeCompare(b.action_name ?? ''));

            return { actions };
        },

        // ----------------------------------------------------------------
        // CRUD
        // ----------------------------------------------------------------

        // Create a routine. Optional actions array saved in the same transaction.
        [COMMANDS.ROUTINE_CREATE]: async (params, user) => {
            requireParams(params, ['name']);

            const routine_cid = buildUUID('Rout');
            const now         = new Date().toISOString();

            await app.Database.transaction(async (tx) => {
                await tx.run(
                    `INSERT INTO routine (routine_cid, name, description, enabled, created_at)
                     VALUES (?, ?, ?, 1, ?)`,
                    [routine_cid, params.name.trim(), params.description?.trim() ?? null, now]
                );
                for (let i = 0; i < (params.actions?.length ?? 0); i++) {
                    const a = params.actions[i];
                    await tx.run(
                        `INSERT INTO routine_action
                             (routine_cid, execution_order, action_type, target_cid,
                              command, params, delay_ms,
                              target_routine_cid, on_error)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [routine_cid, i + 1, a.action_type,
                         a.target_cid ?? null, a.command ?? null, a.params ?? null,
                         a.delay_ms ?? null,
                         a.target_routine_cid ?? null, a.on_error ?? 'continue']
                    );
                }
            });

            return { routine_cid };
        },

        // Update routine. If actions is provided, existing actions are replaced entirely.
        [COMMANDS.ROUTINE_UPDATE]: async (params, user) => {
            requireParams(params, ['routine_cid', 'name']);

            await app.Database.transaction(async (tx) => {
                await tx.run(
                    `UPDATE routine
                     SET name = ?, description = ?, enabled = ?
                     WHERE routine_cid = ?`,
                    [
                        params.name.trim(),
                        params.description?.trim() ?? null,
                        params.enabled !== undefined ? (params.enabled ? 1 : 0) : 1,
                        params.routine_cid
                    ]
                );

                if (params.actions !== undefined) {
                    await tx.run(
                        `DELETE FROM routine_action WHERE routine_cid = ?`,
                        [params.routine_cid]
                    );
                    for (let i = 0; i < params.actions.length; i++) {
                        const a = params.actions[i];
                        await tx.run(
                            `INSERT INTO routine_action
                                 (routine_cid, execution_order, action_type, target_cid,
                                  command, params, delay_ms,
                                  target_routine_cid, on_error)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                            [params.routine_cid, i + 1, a.action_type,
                             a.target_cid ?? null, a.command ?? null, a.params ?? null,
                             a.delay_ms ?? null,
                             a.target_routine_cid ?? null, a.on_error ?? 'continue']
                        );
                    }
                }
            });

            return { routine_cid: params.routine_cid };
        },

        [COMMANDS.ROUTINE_DELETE]: async (params, user) => {
            requireParams(params, ['routine_cid']);

            const force = params.force ?? true;

            if (!force) {
                const triggerRows = await app.Database.all(
                    `SELECT DISTINCT t.trigger_cid, t.name
                     FROM trigger t
                     JOIN action a ON a.owner_cid = t.trigger_cid
                     WHERE a.action_cid = ?`,
                    [params.routine_cid]
                );

                const callerRows = await app.Database.all(
                    `SELECT DISTINCT r.routine_cid, r.name
                     FROM routine r
                     JOIN routine_action ra ON ra.routine_cid = r.routine_cid
                     WHERE ra.action_type = 'run_routine'
                       AND ra.target_routine_cid = ?`,
                    [params.routine_cid]
                );

                const triggers = triggerRows.map(r => ({ trigger_cid: r.trigger_cid, name: r.name }));
                const routines = callerRows.map(r  => ({ routine_cid: r.routine_cid, name: r.name }));

                return {
                    confirm_required: triggers.length > 0 || routines.length > 0,
                    triggers,
                    routines,
                };
            }

            await app.Routine.flagActionsBrokenByRoutine(app.Database, params.routine_cid);
            await app.Database.run(`DELETE FROM routine_action  WHERE routine_cid = ?`, [params.routine_cid]);
            await app.Database.run(`DELETE FROM action          WHERE action_cid = ?`, [params.routine_cid]);
            await app.Database.run(`DELETE FROM routine         WHERE routine_cid = ?`, [params.routine_cid]);

            return { routine_cid: params.routine_cid };
        },

        // ----------------------------------------------------------------
        // Action management
        // ----------------------------------------------------------------

        [COMMANDS.ROUTINE_ACTION_UPSERT]: async (params, user) => {
            requireParams(params, ['routine_cid', 'execution_order', 'action_type']);

            await app.Database.run(
                `INSERT INTO routine_action
                     (routine_cid, execution_order, action_type, target_cid,
                      command, params, delay_ms,
                      target_routine_cid, on_error)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (routine_cid, execution_order) DO UPDATE SET
                     action_type        = excluded.action_type,
                     target_cid         = excluded.target_cid,
                     command            = excluded.command,
                     params             = excluded.params,
                     delay_ms           = excluded.delay_ms,
                     target_routine_cid = excluded.target_routine_cid,
                     on_error           = excluded.on_error`,
                [
                    params.routine_cid,
                    params.execution_order,
                    params.action_type,
                    params.target_cid            ?? null,
                    params.command               ?? null,
                    params.params                ?? null,
                    params.delay_ms              ?? null,
                    params.target_routine_cid    ?? null,
                    params.on_error              ?? 'continue'
                ]
            );

            return {
                routine_cid:     params.routine_cid,
                execution_order: params.execution_order
            };
        },

        [COMMANDS.ROUTINE_ACTION_REORDER]: async (params, user) => {
            requireParams(params, ['routine_cid', 'order']);

            // order is an array of { old_order, new_order }
            // Use a temp offset to avoid primary key conflicts during swap
            const offset = 10000;
            for (const item of params.order) {
                await app.Database.run(
                    `UPDATE routine_action SET execution_order = ?
                     WHERE routine_cid = ? AND execution_order = ?`,
                    [item.new_order + offset, params.routine_cid, item.old_order]
                );
            }
            for (const item of params.order) {
                await app.Database.run(
                    `UPDATE routine_action SET execution_order = ?
                     WHERE routine_cid = ? AND execution_order = ?`,
                    [item.new_order, params.routine_cid, item.new_order + offset]
                );
            }

            return { routine_cid: params.routine_cid };
        },

        [COMMANDS.ROUTINE_ACTION_DELETE]: async (params, user) => {
            requireParams(params, ['routine_cid', 'execution_order']);

            await app.Database.run(
                `DELETE FROM routine_action
                 WHERE routine_cid = ? AND execution_order = ?`,
                [params.routine_cid, params.execution_order]
            );

            return {
                routine_cid:     params.routine_cid,
                execution_order: params.execution_order
            };
        },

        // ----------------------------------------------------------------
        // Execution
        // ----------------------------------------------------------------

        [COMMANDS.ROUTINE_RUN]: async (params, user) => {
            requireParams(params, ['routine_cid']);

            await app.Routine.executeRoutine(params.routine_cid);

            return { routine_cid: params.routine_cid, status: 'complete' };
        },

        [COMMANDS.ROUTINE_TOGGLE]: async (params, user) => {
            requireParams(params, ['routine_cid']);
            const { routine_cid } = params;
            const row = await app.Database.get(
                'SELECT enabled FROM routine WHERE routine_cid=?', [routine_cid]
            );
            if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'Routine not found');
            const enabled = row.enabled ? 0 : 1;
            await app.Database.run(
                'UPDATE routine SET enabled=? WHERE routine_cid=?', [enabled, routine_cid]
            );
            return { routine_cid, enabled };
        },

        [COMMANDS.ROUTINE_DRY_RUN]: async (params, user) => {
            requireParams(params, ['routine_cid']);

            // Dry run is awaited — the caller wants the full result synchronously
            const context = app.Routine._buildDefaultContext(
                params.routine_cid, true  // dry_run = true
            );

            await app.Routine.executeRoutine(params.routine_cid, context);

            return { routine_cid: params.routine_cid, status: 'dry_run_complete' };
        },

    };
}

// ============================================================================
// USER HANDLERS — user account and settings
// ============================================================================


// Build the password-set link a user clicks from an invite/reset email.
// Both kinds use the same ?invite=<token> param — the token's kind is known
// server-side, so the client needs only one landing path.
function _buildInviteLink(app, token) {
    const base = app.getPublicUrl();
    return `${base}/?invite=${token}`;
}

// Send an invite (new account) or reset (admin forced) email with the link.
async function _sendInviteEmail(app, recipient, token, kind) {
    const link    = _buildInviteLink(app, token);
    const isReset = kind === 'reset';
    const subject = isReset
        ? 'Rapidfyer — reset your password'
        : 'Rapidfyer — you have been invited';
    const intro = isReset
        ? 'An administrator has reset your Rapidfyer password. Use the link below to set a new one:'
        : 'You have been invited to Rapidfyer home automation. Use the link below to set your password and sign in:';
    const text = `${intro}\n\n${link}\n\nThis link will expire. If you did not expect this email, you can safely ignore it.`;
    await app.Notification.sendDirectEmail({ to: recipient, subject, text });
}

function userHandlers(app) {
    return {

        // Find or create user.
        // - email provided: look up by email; create if new. (PWA login flow)
        // - user_id provided: existing behavior — load by UUID.
        // - neither: create anonymous user. (fallback)
        [COMMANDS.USER_GET_ALL]: async (_params, user) => {
            const rows = await app.Database.all(
                `SELECT user_id, email, display_name, role,
                        created_at, last_seen_at, last_login_at
                   FROM user_account ORDER BY email`
            );
            return { users: rows };
        },

        [COMMANDS.USER_AUTH]: async (params, user) => {
            return { user: app.User.parse(user) };
        },

        [COMMANDS.USER_GET]: async (params, user) => {
            // Pure lookup — NEVER creates an account. Account creation is
            // admin-only and invite-gated via USER_CREATE. A baseline user may
            // read only their own row; admins may read anyone.
            let row;
            if (params?.email) {
                const email = String(params.email).trim().toLowerCase();
                row = await app.Database.get(
                    `SELECT * FROM user_account WHERE email = ?`, [email]
                );
            } else {
                row = await app.Database.get(
                    `SELECT * FROM user_account WHERE user_id = ?`, [params?.user_id ?? '']
                );
            }
            if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'User not found');
            requireSelfOrAdmin(row.user_id, user);
            return { user: app.User.parse(row) };
        },

        [COMMANDS.USER_CREATE]: async (params, user) => {
            requireParams(params, ['email']);
            const email = String(params.email).trim().toLowerCase();
            if (!email.includes('@')) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'A valid email is required');
            }
            const role  = params.role || 'user';
            const parts = role.split('&').filter(Boolean);
            const validRoles = new Set(app.Authz.validRoles());
            if (parts.length === 0 || !parts.every(p => validRoles.has(p))) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Invalid role value');
            }

            let new_user;
            try {
                new_user = await app.User.createInvited(email, role, params.display_name ?? null);
            } catch (err) {
                throw new CommandError(ERRORS.INVALID_REQUEST, err.message);
            }

            // Send the invite email. If it fails, roll the account back so the
            // admin can retry cleanly (the token cascades away with the user).
            const token = await app.Session.createInviteToken(new_user.user_id, 'invite');
            try {
                await _sendInviteEmail(app, email, token, 'invite');
            } catch (err) {
                await app.User.delete(new_user.user_id).catch(() => {});
                throw new CommandError(ERRORS.INTERNAL_ERROR,
                    `User created but invite email failed: ${err.message}`);
            }

            return { user: new_user };
        },

        [COMMANDS.USER_UPDATE]: async (params, user) => {
            requireParams(params, ['user_id']);
            requireSelfOrAdmin(params.user_id, user);
            let result_user = null;
            if (params.settings) {
                result_user = await app.User.update(params.user_id, params.settings);
            }
            if (params.display_name !== undefined || params.email !== undefined) {
                result_user = await app.User.updateProfile(params.user_id, {
                    display_name: params.display_name,
                    email:        params.email,
                });
            }
            if (!result_user) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Nothing to update');
            }
            return { user: result_user };
        },

        [COMMANDS.USER_UPDATE_ROLE]: async (params, user) => {
            requireParams(params, ['target_user_id', 'role']);
            const parts = params.role ? params.role.split('&').filter(Boolean) : [];
            const validRoles = new Set(app.Authz.validRoles());
            if (!parts.every(p => validRoles.has(p))) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Invalid role value');
            }
            const updated = await app.User.updateRole(params.target_user_id, params.role);
            // Broadcast so the affected user's open sessions update their
            // capabilities/UI live, without needing to log out and back in. The
            // server already enforces the new role on every request; this just
            // keeps the client UI in sync immediately. Send the resolved caps so
            // capability-based UI gates update without recomputing the policy.
            app.broadcastEvent(EVENTS.USER_ROLE_CHANGED, {
                user_id: params.target_user_id,
                role:    updated.role,
                caps:    [...app.Authz.capsForRole(updated.role)],
            });
            return { user: updated };
        },

        [COMMANDS.USER_DELETE]: async (params, user) => {
            requireParams(params, ['user_id']);
            if (params.user_id === user.user_id) {
                throw new CommandError(ERRORS.FORBIDDEN, 'You cannot delete your own account');
            }
            // Refuse to delete the last account that can administer users
            // (self-lockout guard). Capability-based so any future role that
            // grants user-admin counts, not just the literal 'admin' token.
            const target = await app.User.getById(params.user_id);
            if (target && app.Authz.hasCap(target.role, CAP.USER_ADMIN)) {
                const rows = await app.Database.all(`SELECT role FROM user_account`);
                const admin_count = rows.filter(
                    r => app.Authz.hasCap(r.role, CAP.USER_ADMIN)
                ).length;
                if (admin_count <= 1) {
                    throw new CommandError(ERRORS.FORBIDDEN, 'Cannot delete the last admin');
                }
            }
            await app.User.delete(params.user_id);
            return {};
        },

        [COMMANDS.USER_FORCE_RESET]: async (params, user) => {
            requireParams(params, ['target_user_id']);
            const target = await app.User.getById(params.target_user_id);
            if (!target) {
                throw new CommandError(ERRORS.NOT_FOUND, 'User not found');
            }
            if (!target.email) {
                throw new CommandError(ERRORS.INVALID_REQUEST,
                    'User has no email address — cannot send a reset link');
            }

            // Send the email before the destructive changes: if email fails we
            // haven't locked the user out (their existing password still works).
            const token = await app.Session.createInviteToken(target.user_id, 'reset');
            await _sendInviteEmail(app, target.email, token, 'reset');

            await app.User.clearPassword(target.user_id);
            await app.Session.invalidateAllForUser(target.user_id);
            return {};
        },

        // Lets the login page decide, before any submission, whether the
        // password box would be meaningful — during first-run bootstrap it
        // isn't (see USER_LOGIN below), and showing it there just confuses
        // whoever is claiming the very first account.
        [COMMANDS.SYSTEM_BOOTSTRAP_STATUS]: async () => {
            return { bootstrap: await isBootstrapWindow(app) };
        },

        [COMMANDS.USER_LOGIN]: async (params) => {
            // `password` is intentionally NOT required here: during first-run
            // bootstrap (see below) any submitted password is ignored, so the
            // login page omits the field entirely rather than ask for one
            // that does nothing.
            requireParams(params, ['email']);

            const email = params.email.trim().toLowerCase();
            let user = await app.Database.get(
                `SELECT * FROM user_account WHERE email = ?`, [email]
            );

            const bootstrap = await isBootstrapWindow(app);

            if (!user) {
                // Invite-only: an unknown email is rejected once the system is
                // live. Only during genuine first-run bootstrap do we mint the
                // very first account from this email and hand it the full owner
                // role, then send it to password setup.
                if (!bootstrap) {
                    throw new CommandError(ERRORS.NOT_FOUND, 'User not found');
                }
                user = await app.User.getOrCreateByEmail(email);
                await app.User.updateRole(user.user_id, 'user&puser&admin&dev');
                return { needs_password_setup: true, user_id: user.user_id };
            }

            if (user.password_hash == null) {
                // Passwordless account. The ONLY way to set a password is the
                // emailed invite/reset link — except during first-run bootstrap.
                // We do NOT leak the user_id or offer open setup otherwise.
                if (bootstrap) {
                    return { needs_password_setup: true, user_id: user.user_id };
                }
                throw new CommandError(ERRORS.FORBIDDEN,
                    'Check your email for the link to set your password. ' +
                    'Ask an admin to resend the invite if it has expired.');
            }

            requireParams(params, ['password']);
            const valid = await bcrypt.compare(params.password, user.password_hash);
            if (!valid) {
                throw new CommandError(ERRORS.FORBIDDEN, 'Invalid password');
            }

            const token = await app.Session.createToken(user.user_id);
            return { user: app.User.parse(user), token };
        },

        [COMMANDS.USER_SET_PASSWORD]: async (params) => {
            requireParams(params, ['new_password']);

            // Two ways in:
            //   1. invite_token — the normal path; the token identifies the user,
            //      so only the email recipient can claim/reset the account.
            //   2. user_id (tokenless) — allowed ONLY during genuine first-run
            //      bootstrap (no account has a password yet). Once the system is
            //      live this path is closed, so a passwordless account can only
            //      ever be claimed via its emailed invite/reset link.
            let user_id = params.user_id;
            if (params.invite_token) {
                const invite = await app.Session.validateInviteToken(params.invite_token);
                user_id = invite.user_id;
            }
            if (!user_id) {
                throw new CommandError(ERRORS.INVALID_REQUEST,
                    'Missing user_id or invite_token');
            }

            const user = await app.Database.get(
                `SELECT * FROM user_account WHERE user_id = ?`, [user_id]
            );
            if (!user) {
                throw new CommandError(ERRORS.NOT_FOUND, 'User not found');
            }

            if (!params.invite_token) {
                if (user.password_hash != null) {
                    throw new CommandError(ERRORS.FORBIDDEN,
                        'Password already set — use change password flow');
                }
                // Tokenless claim is permitted only while bootstrapping the very
                // first account. Once any account has a password, the account
                // must be claimed using its emailed invite/reset link.
                if (!(await isBootstrapWindow(app))) {
                    throw new CommandError(ERRORS.FORBIDDEN,
                        'This account must be claimed using its emailed invite link');
                }
            }

            const hash = await bcrypt.hash(params.new_password, 12);
            await app.Database.run(
                `UPDATE user_account SET password_hash = ? WHERE user_id = ?`,
                [hash, user_id]
            );
            // Single-use: consume every invite/reset token for the account.
            await app.Session.clearInviteTokens(user_id);

            const updated_user = await app.Database.get(
                `SELECT * FROM user_account WHERE user_id = ?`, [user_id]
            );
            const token = await app.Session.createToken(updated_user.user_id);
            return { user: app.User.parse(updated_user), token };
        },

        // Self-service password change for a logged-in user. Unlike
        // USER_SET_PASSWORD (invite/reset/bootstrap only), this always verifies
        // the CURRENT password first, so a hijacked session cannot silently
        // change it. Row-level: operates solely on the caller's own account.
        [COMMANDS.USER_CHANGE_PASSWORD]: async (params, user) => {
            requireParams(params, ['current_password', 'new_password']);

            if (user.password_hash == null) {
                // Passwordless accounts have no current password to verify —
                // they must claim via the emailed invite/reset link instead.
                throw new CommandError(ERRORS.FORBIDDEN,
                    'No password is set on this account — use the invite/reset link');
            }

            const valid = await bcrypt.compare(params.current_password, user.password_hash);
            if (!valid) {
                throw new CommandError(ERRORS.FORBIDDEN, 'Current password is incorrect');
            }

            if (typeof params.new_password !== 'string' || params.new_password.length < 8) {
                throw new CommandError(ERRORS.INVALID_REQUEST,
                    'New password must be at least 8 characters');
            }

            const hash = await bcrypt.hash(params.new_password, 12);
            await app.Database.run(
                `UPDATE user_account SET password_hash = ? WHERE user_id = ?`,
                [hash, user.user_id]
            );
            return {};
        },

        [COMMANDS.USER_LOGOUT]: async (_params, _user, token) => {
            await app.Session.invalidateToken(token);
            return {};
        },

    };
}

// ============================================================================
// FAVORITE HANDLERS — per-user favorites
// ============================================================================

function favoriteHandlers(app) {
    return {

        [COMMANDS.FAVORITE_GET_ALL]: async (params, user) => {
            requireParams(params, ['user_id']);
            const cids = await app.Favorites.getAll(params.user_id);
            return { cids };
        },

        [COMMANDS.FAVORITE_ADD]: async (params, user) => {
            requireParams(params, ['user_id', 'cid']);
            await app.Favorites.add(params.user_id, params.cid);
            return { success: true };
        },

        [COMMANDS.FAVORITE_REMOVE]: async (params, user) => {
            requireParams(params, ['user_id', 'cid']);
            await app.Favorites.remove(params.user_id, params.cid);
            return { success: true };
        },

        [COMMANDS.FAVORITE_SAVE_ORDER]: async (params, user) => {
            requireParams(params, ['user_id', 'orders']);
            await app.Favorites.saveOrder(params.user_id, params.orders);
            return {};
        },

    };
}

// ============================================================================
// NOTE HANDLERS — local-first notes; this is the sync + per-card share backend
// ============================================================================

function noteHandlers(app) {

    // shared_with on the wire is null | 'all' | number[]; stored as TEXT.
    function _serializeShare(shared_with) {
        if (shared_with === 'all')        return 'all';
        if (Array.isArray(shared_with))   return JSON.stringify(shared_with);
        return null;
    }

    function _deserialize(row) {
        let shared_with = null;
        if (row.shared_with === 'all')    shared_with = 'all';
        else if (row.shared_with)         { try { shared_with = JSON.parse(row.shared_with); } catch { shared_with = null; } }
        // items are sourced from note_item via _attachItems on every read path;
        // text cards have none. The note.items JSON column has been dropped.
        return {
            card_id:       row.card_id,
            owner_user_id: row.owner_user_id,
            type:          row.type,
            title:         row.title,
            body:          row.body ?? '',
            items:         [],
            shared_with,
            sort:          row.sort ?? 0,
            updated_at:    Number(row.updated_at),
            deleted:       row.deleted ? 1 : 0,
            flagged:       row.flagged ? 1 : 0,                       // user-owned, synced
            reply:         row.reply ?? null,                        // user-owned, synced (AI reads)
            status:        row.status ?? null,                       // AI-owned, display-only
            status_at:     row.status_at != null ? Number(row.status_at) : null,
            archived:      row.archived ? 1 : 0,                      // user-owned, synced
            archived_at:   row.archived_at != null ? Number(row.archived_at) : null,
            archived_by:   row.archived_by ?? null,
            conflict:      row.conflict ? 1 : 0,                      // server-set: unresolved merged sections
        };
    }

    function _canSee(card, user_id) {
        if (card.owner_user_id === user_id)   return true;
        if (card.shared_with === 'all')       return true;
        if (Array.isArray(card.shared_with))  return card.shared_with.includes(user_id);
        return false;
    }

    // ── Phase 2 conflict-preserving 3-way merge ──────────────────────────────
    // base = what the pushing client last synced (ancestor); mine = the incoming
    // card; theirs = the stored state. Concurrent edits are preserved, not
    // clobbered: text bodies become inline author sections, a to-do item edited
    // two ways becomes two rows. Falls back to last-write-wins when there's no
    // ancestor (a brand-new card or a pre-base client).

    const _CONFLICT_HEADER = '⚠ Unresolved edits — keep what you want and delete the rest';

    function _normItem(it) {
        return { item_id: it.item_id, text: it.text ?? '', done: it.done ? 1 : 0, flagged: it.flagged ? 1 : 0,
                 high_priority: it.high_priority ? 1 : 0 };
    }
    // Short shared tag linking the two copies of a conflict.
    function _shortId() {
        return Math.random().toString(36).slice(2, 6).toUpperCase();
    }
    // Mine's chosen version of an item — stamped with the editor so the next
    // conflict can attribute it. Carries no conflict marker, so editing an item
    // is what clears its flag.
    function _mineItem(m, user_id) {
        return { ..._normItem(m), edited_by: user_id };
    }
    // Keep a stored ("theirs") item, carrying its author plus any conflict marker
    // + group forward so a duplicate stays flagged across syncs until resolved.
    function _keepTheirs(t) {
        const o = _normItem(t);
        o.edited_by = t.edited_by ?? null;
        if (t.conflict) { o.conflict = 1; o.conflict_group = t.conflict_group ?? null; }
        return o;
    }
    // A meaningful (conflict-driving) content change — text or done state.
    function _itemChanged(a, b) {
        return (a.text ?? '') !== (b.text ?? '') || (a.done ? 1 : 0) !== (b.done ? 1 : 0);
    }

    // Resolve user_id → display name for section headers.
    async function _namesFor(ids) {
        const uniq = [...new Set(ids.filter(Boolean))];
        if (uniq.length === 0) return new Map();
        const ph   = uniq.map(() => '?').join(', ');
        const rows = await app.Database.all(
            `SELECT user_id, display_name, email FROM user_account WHERE user_id IN (${ph})`, uniq);
        return new Map(rows.map(r => [r.user_id, r.display_name || r.email || 'Someone']));
    }

    // Text body 3-way → { body, conflict }.
    function _mergeBody(base, mineBody, theirsBody, theirsUpdatedAt, mineName, theirsName) {
        if (!base) return { body: mineBody ?? '', conflict: 0 };
        const B = base.body ?? '', M = mineBody ?? '', T = theirsBody ?? '';
        const serverChanged = T !== B && Number(theirsUpdatedAt) > Number(base.updated_at);
        const mineChanged   = M !== B;
        if (serverChanged && mineChanged && M !== T) {
            return {
                body: `${_CONFLICT_HEADER}\n\n── ${theirsName} ──\n${T}\n\n── ${mineName} ──\n${M}`,
                conflict: 1,
            };
        }
        if (serverChanged && !mineChanged) return { body: T, conflict: 0 };
        return { body: M, conflict: 0 };
    }

    // To-do items 3-way (union by item_id) → { items, conflict }. Mine's order is
    // preserved; concurrently-added items append. A same-item divergence keeps
    // theirs and adds mine as a duplicate row (tagged); edit-vs-delete keeps the
    // edit.
    function _mergeItems(base, mineItems, theirsItems, mineUser, mineNewer) {
        const mine   = Array.isArray(mineItems)   ? mineItems   : [];
        const theirs = Array.isArray(theirsItems) ? theirsItems : [];
        if (!base) return { items: mine.map(it => _mineItem(it, mineUser)), conflict: 0 };

        const baseMap   = new Map((base.items || []).map(it => [it.item_id, it]));
        const theirsMap = new Map(theirs.map(it => [it.item_id, it]));
        const out  = [];
        const seen = new Set();

        for (const m of mine) {
            seen.add(m.item_id);
            const b = baseMap.get(m.item_id);
            const t = theirsMap.get(m.item_id);
            if (t) {
                const mChanged = !b || _itemChanged(b, m);
                const tChanged = !b || _itemChanged(b, t);
                if (t.conflict) {
                    out.push(_keepTheirs(t));                                          // divergence already captured on theirs → keep it, don't mint a new pair
                } else if (mChanged && tChanged && _itemChanged(m, t)) {
                    const cg = _shortId();                                             // same-item conflict → flag BOTH copies
                    out.push({ ..._keepTheirs(t), conflict: 1, conflict_group: cg });
                    out.push({ ..._mineItem(m, mineUser), item_id: buildUUID('Item'), conflict: 1, conflict_group: cg });
                } else if (mChanged) {
                    out.push(_mineItem(m, mineUser));                                  // mine changed → mine (clears conflict)
                } else {
                    out.push(_keepTheirs(t));                                          // theirs changed (or neither)
                }
            } else if (!b) {
                out.push(_mineItem(m, mineUser));                                      // I added it
            } else if (_itemChanged(b, m)) {
                out.push(_mineItem(m, mineUser));                                      // they deleted, I edited → keep mine
            }
            // else: they deleted, I didn't touch → drop
        }
        for (const t of theirs) {
            if (seen.has(t.item_id)) continue;
            const b = baseMap.get(t.item_id);
            if (!b) out.push(_keepTheirs(t));                                          // they added concurrently → keep
            else if (_itemChanged(b, t)) out.push(_keepTheirs(t));                     // I deleted, they edited → keep theirs
            // else: I deleted, they didn't touch → drop
        }

        // A conflict is resolved once only one copy of a group survives (the user
        // edited or deleted the other) — clear the marker on the lone survivor.
        const counts = {};
        for (const it of out) if (it.conflict_group) counts[it.conflict_group] = (counts[it.conflict_group] || 0) + 1;
        for (const it of out) {
            if (it.conflict_group && counts[it.conflict_group] < 2) { it.conflict = 0; it.conflict_group = null; }
        }

        // flagged / high_priority are user-owned, last-write-wins markers — never
        // merged or conflict-driving. The text/done merge above keeps the "theirs"
        // copy for an unchanged-text item, which would revert a marker-only toggle
        // (e.g. starring an item), so re-assert mine's markers on any surviving
        // item the pushing client still has when mine is the newer card.
        if (mineNewer) {
            const mineMap = new Map(mine.map(it => [it.item_id, it]));
            for (const it of out) {
                const m = mineMap.get(it.item_id);
                if (m && !it.conflict) {
                    it.flagged       = m.flagged ? 1 : 0;
                    it.high_priority = m.high_priority ? 1 : 0;
                }
            }
        }
        return { items: out, conflict: out.some(it => it.conflict) ? 1 : 0 };
    }

    // Compute the final stored state of one card from base / mine / theirs.
    // Body and items merge per above; other fields are last-write-wins by
    // updated_at. status / status_at stay AI-owned (handled outside this).
    async function _resolveCard(c, existing, user_id) {
        const mineNewer = !existing || Number(c.updated_at) >= Number(existing.updated_at);
        const pick = (a, b) => (mineNewer ? a : b);

        if (!existing) {
            return {
                type: c.type, title: c.title ?? null, body: c.body ?? null,
                items: Array.isArray(c.items) ? c.items.map(_normItem) : [],
                shared_with_ser: _serializeShare(c.shared_with), sort: c.sort ?? 0,
                updated_at: c.updated_at, deleted: c.deleted ? 1 : 0, flagged: c.flagged ? 1 : 0,
                reply: c.reply ?? null, archived: c.archived ? 1 : 0,
                archived_at: c.archived_at ?? null, archived_by: c.archived_by ?? null,
                edited_by: user_id, conflict: 0,
            };
        }

        let body = pick(c.body ?? null, existing.body ?? null);
        let items = Array.isArray(c.items) ? c.items.map(_normItem) : [];
        let conflict = 0;

        if (!c.deleted && c.type === 'text' && c.base) {
            const names = await _namesFor([user_id, existing.edited_by]);
            const r = _mergeBody(c.base, c.body, existing.body,
                existing.updated_at, names.get(user_id) || 'You', names.get(existing.edited_by) || 'Someone');
            body = r.body; conflict = r.conflict;
        } else if (!c.deleted && c.type === 'todo' && c.base) {
            const theirsItems = await app.Database.all(
                `SELECT item_id, text, done, flagged, high_priority, conflict, edited_by, conflict_group FROM note_item WHERE card_id = ? AND archived = 0 ORDER BY sort`,
                [c.card_id]);
            const r = _mergeItems(c.base, c.items, theirsItems, user_id, mineNewer);
            items = r.items; conflict = r.conflict;
        }

        return {
            type: c.type,
            title: pick(c.title ?? null, existing.title ?? null),
            body,
            items,
            shared_with_ser: mineNewer ? _serializeShare(c.shared_with) : existing.shared_with,
            sort: pick(c.sort ?? 0, existing.sort ?? 0),
            updated_at: Math.max(Number(c.updated_at), Number(existing.updated_at)),
            deleted: pick(c.deleted ? 1 : 0, existing.deleted ? 1 : 0),
            flagged: pick(c.flagged ? 1 : 0, existing.flagged ? 1 : 0),
            reply: pick(c.reply ?? null, existing.reply ?? null),
            archived: pick(c.archived ? 1 : 0, existing.archived ? 1 : 0),
            archived_at: pick(c.archived_at ?? null, existing.archived_at ?? null),
            archived_by: pick(c.archived_by ?? null, existing.archived_by ?? null),
            edited_by: user_id, conflict,
        };
    }

    // Reconcile a card's note_item rows to the merged item set. Upserts each
    // (carrying conflict / edited_by) and prunes active rows no longer present —
    // archived rows are never pruned, preserving per-item archive history.
    async function _writeItems(card_id, items, updated_at) {
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            if (!it.item_id) continue;
            await app.Database.run(
                `INSERT INTO note_item (item_id, card_id, text, done, flagged, high_priority, sort, updated_at, conflict, edited_by, conflict_group)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (item_id) DO UPDATE SET
                     card_id        = EXCLUDED.card_id,
                     text           = EXCLUDED.text,
                     done           = EXCLUDED.done,
                     flagged        = EXCLUDED.flagged,
                     high_priority  = EXCLUDED.high_priority,
                     sort           = EXCLUDED.sort,
                     updated_at     = EXCLUDED.updated_at,
                     conflict       = EXCLUDED.conflict,
                     edited_by      = EXCLUDED.edited_by,
                     conflict_group = EXCLUDED.conflict_group`,
                [it.item_id, card_id, it.text ?? null, it.done ? 1 : 0, it.flagged ? 1 : 0, it.high_priority ? 1 : 0,
                 i, updated_at, it.conflict ? 1 : 0, it.edited_by ?? null, it.conflict_group ?? null]
            );
        }
        const ids = items.map(it => it.item_id).filter(Boolean);
        if (ids.length) {
            const ph = ids.map(() => '?').join(', ');
            await app.Database.run(
                `DELETE FROM note_item WHERE card_id = ? AND archived = 0 AND item_id NOT IN (${ph})`,
                [card_id, ...ids]);
        } else {
            await app.Database.run(`DELETE FROM note_item WHERE card_id = ? AND archived = 0`, [card_id]);
        }
    }

    // Archive specific to-do items (the card's `archive_item_ids`, which ride the
    // normal sync so archiving works offline). Snapshots the card title for
    // history. Must run BEFORE _writeItems so the archived rows escape its
    // active-row prune.
    async function _archiveItems(card_id, item_ids, card_title, user_id) {
        for (const id of item_ids) {
            if (!id) continue;
            await app.Database.run(
                `UPDATE note_item SET archived = 1, archived_at = ?, archived_by = ?, card_title = ?
                  WHERE item_id = ? AND card_id = ? AND archived = 0`,
                [Date.now(), user_id, card_title ?? null, id, card_id]);
        }
    }

    // Phase 2 read cutover: source each to-do card's items from note_item rows
    // (active, archived = 0) in sort order, replacing the JSON-derived items.
    // One batched query for all the cards. Mutates the card objects in place.
    async function _attachItems(cards) {
        const todoIds = cards.filter(c => c.type === 'todo').map(c => c.card_id);
        if (todoIds.length === 0) return cards;
        const ph   = todoIds.map(() => '?').join(', ');
        const rows = await app.Database.all(
            `SELECT item_id, card_id, text, done, flagged, high_priority, sort, conflict, edited_by, conflict_group
               FROM note_item
              WHERE archived = 0 AND card_id IN (${ph})
              ORDER BY card_id, sort`,
            todoIds
        );
        // Resolve author names for the conflict rows so each copy can say who it
        // came from.
        const names  = await _namesFor(rows.filter(r => r.conflict).map(r => r.edited_by));
        const byCard = new Map();
        for (const r of rows) {
            const arr  = byCard.get(r.card_id) || [];
            const item = { item_id: r.item_id, text: r.text ?? '', done: r.done ? 1 : 0, flagged: r.flagged ? 1 : 0,
                           high_priority: r.high_priority ? 1 : 0 };
            if (r.conflict) {
                item.conflict       = 1;
                item.conflict_group = r.conflict_group ?? null;
                item.editor_name    = names.get(r.edited_by) || null;
            }
            arr.push(item);
            byCard.set(r.card_id, arr);
        }
        for (const c of cards) {
            if (c.type === 'todo') c.items = byCard.get(c.card_id) || [];
        }
        return cards;
    }

    // Upsert one card: 3-way merge against the stored card (read → resolve →
    // write), then reconcile its note_item rows. The resolved values already
    // incorporate "theirs", so the upsert is unconditional (no last-write-wins
    // guard). status / status_at are AI-owned and stay omitted from the columns
    // + SET, so a client push can never overwrite what the AI wrote. Shared by
    // NOTE_SYNC and the AI create/add-items tools so there's one write path.
    async function _upsertCard(c, user_id) {
        const existing = await app.Database.get(`SELECT * FROM note WHERE card_id = ?`, [c.card_id]);
        const m = await _resolveCard(c, existing, user_id);

        await app.Database.run(
            `INSERT INTO note (card_id, owner_user_id, type, title, body, shared_with, sort, updated_at, deleted, flagged, reply, archived, archived_at, archived_by, edited_by, conflict)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (card_id) DO UPDATE SET
                 type        = EXCLUDED.type,
                 title       = EXCLUDED.title,
                 body        = EXCLUDED.body,
                 shared_with = EXCLUDED.shared_with,
                 sort        = EXCLUDED.sort,
                 updated_at  = EXCLUDED.updated_at,
                 deleted     = EXCLUDED.deleted,
                 flagged     = EXCLUDED.flagged,
                 reply       = EXCLUDED.reply,
                 archived    = EXCLUDED.archived,
                 archived_at = EXCLUDED.archived_at,
                 archived_by = EXCLUDED.archived_by,
                 edited_by   = EXCLUDED.edited_by,
                 conflict    = EXCLUDED.conflict`,
            [
                c.card_id, c.owner_user_id ?? user_id, m.type, m.title,
                m.body, m.shared_with_ser, m.sort,
                m.updated_at, m.deleted, m.flagged, m.reply,
                m.archived, m.archived_at, m.archived_by, m.edited_by, m.conflict,
            ]
        );

        // Write the merged items to note_item (authoritative store after
        // cutover); a text note or deleted card clears its active rows.
        if (m.type === 'todo' && !m.deleted) {
            // Archive any items the client tagged (offline-capable) before the
            // prune, so they're retired to history rather than deleted.
            if (Array.isArray(c.archive_item_ids) && c.archive_item_ids.length) {
                await _archiveItems(c.card_id, c.archive_item_ids, m.title, user_id);
            }
            await _writeItems(c.card_id, m.items, m.updated_at);
        } else {
            await app.Database.run(`DELETE FROM note_item WHERE card_id = ? AND archived = 0`, [c.card_id]);
        }
        return m;
    }

    // Read one card back (deserialized + items) for an AI write tool to return,
    // and broadcast NOTES_CHANGED so connected clients re-sync live.
    async function _returnCard(card_id, owner_user_id) {
        app.broadcastEvent(EVENTS.NOTES_CHANGED, { owner_user_id });
        const row  = await app.Database.get(`SELECT * FROM note WHERE card_id = ?`, [card_id]);
        const card = _deserialize(row);
        await _attachItems([card]);
        return card;
    }

    return {

        // One round trip: upsert the client's changed cards (last-write-wins on
        // updated_at), then return every card visible to the user — including
        // tombstones so deletes propagate to their other devices.
        [COMMANDS.NOTE_SYNC]: async (params, user) => {
            requireParams(params, ['user_id']);
            const user_id  = params.user_id;
            const incoming = Array.isArray(params.cards) ? params.cards : [];

            for (const c of incoming) {
                if (!c.card_id || c.updated_at == null) continue;
                await _upsertCard(c, user_id);   // read → 3-way merge → write (shared path)
            }

            // Active sync window: only non-archived cards (incl. tombstones so
            // deletes propagate). Archived cards live on the server and are
            // pulled on demand via NOTE_GET_ARCHIVED — keeps the device holding
            // just the recent working set.
            const rows  = await app.Database.all(`SELECT * FROM note WHERE archived = 0`);
            const cards = rows.map(_deserialize).filter(c => _canSee(c, user_id));
            await _attachItems(cards);   // items sourced from note_item (cutover)
            return { cards };
        },

        // AI interface — create a text or to-do card. Routes through the shared
        // _upsertCard write path; the server mints the ids and timestamps so the
        // AI never has to. The human client still creates via note.sync.
        [COMMANDS.NOTE_CREATE]: {
            manifest: {
                description: 'Create a new note card for the user. type "text" makes a text note ' +
                    '(use body); type "todo" makes a to-do list (use items, an array of ' +
                    '{ text, done? }). Returns the created card.',
                effect: 'write',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner user id' },
                    type:    { type: 'string', required: true, enum: ['text', 'todo'], description: 'Card kind' },
                    title:   { type: 'string', description: 'Card title' },
                    body:    { type: 'string', description: 'Body text (text cards)' },
                    items:   { type: 'array', description: 'To-do items: array of { text, done? } (todo cards)' },
                },
                returns: { card: 'the created card' },
            },
            handler: async (params, _user) => {
                const user_id = params.user_id;
                if (!user_id) throw new CommandError(ERRORS.MISSING_PARAMS, 'user_id required');
                const now   = Date.now();
                const items = params.type === 'todo' && Array.isArray(params.items)
                    ? params.items.filter(it => it && it.text != null).map(it => ({
                        item_id:       buildUUID('Item'),
                        text:          String(it.text),
                        done:          it.done ? 1 : 0,
                        flagged:       it.flagged ? 1 : 0,
                        high_priority: it.high_priority ? 1 : 0,
                    }))
                    : [];
                const card = {
                    card_id:       buildUUID('Note'),
                    owner_user_id: user_id,
                    type:          params.type,
                    title:         params.title ?? null,
                    body:          params.body ?? null,
                    items,
                    updated_at:    now,
                };
                await _upsertCard(card, user_id);
                return { card: await _returnCard(card.card_id, user_id) };
            },
        },

        // AI interface — append to-do items to an existing to-do card the user can
        // see. Reuses _upsertCard; existing items are read back and the new ones
        // appended (server-minted ids), so nothing is lost.
        [COMMANDS.NOTE_ADD_ITEMS]: {
            manifest: {
                description: 'Append to-do items to an existing to-do card. items is an array of ' +
                    '{ text, done? }. Returns the updated card.',
                effect: 'write',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                    card_id: { type: 'string', required: true, description: 'Target to-do card id' },
                    items:   { type: 'array', required: true, description: 'Items to append: array of { text, done? }' },
                },
                returns: { card: 'the updated card' },
            },
            handler: async (params, _user) => {
                const user_id = params.user_id;
                const row     = await app.Database.get(`SELECT * FROM note WHERE card_id = ?`, [params.card_id]);
                if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'card not found');
                const existing = _deserialize(row);
                if (!_canSee(existing, user_id)) throw new CommandError(ERRORS.FORBIDDEN, 'not visible to user');
                if (existing.type !== 'todo')    throw new CommandError(ERRORS.INVALID_REQUEST, 'card is not a to-do');

                await _attachItems([existing]);                 // current items (note_item is authoritative)
                const added = (Array.isArray(params.items) ? params.items : [])
                    .filter(it => it && it.text != null).map(it => ({
                        item_id:       buildUUID('Item'),
                        text:          String(it.text),
                        done:          it.done ? 1 : 0,
                        flagged:       it.flagged ? 1 : 0,
                        high_priority: it.high_priority ? 1 : 0,
                    }));
                const card = {
                    card_id:       existing.card_id,
                    owner_user_id: existing.owner_user_id,
                    type:          'todo',
                    title:         existing.title,
                    body:          existing.body,
                    items:         [...existing.items, ...added],
                    updated_at:    Date.now(),
                };
                await _upsertCard(card, user_id);
                return { card: await _returnCard(card.card_id, existing.owner_user_id) };
            },
        },

        // AI interface — list the user's active (non-archived) cards so the AI can
        // find a card's id by its title before, e.g., appending items to it. Mirrors
        // the visibility rules of the flagged/archived reads.
        [COMMANDS.NOTE_GET_ACTIVE]: {
            manifest: {
                description: 'List the user\'s active (non-archived) notes and to-dos, most recently ' +
                    'updated first. Use this to find a card\'s id by its title before adding items ' +
                    'to it. Read-only.',
                effect: 'read',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                },
                returns: { cards: 'array of active cards, each with id, title, type and items' },
            },
            handler: async (params, _user) => {
                const user_id = params.user_id;
                const rows    = await app.Database.all(
                    `SELECT * FROM note WHERE archived = 0 AND deleted = 0 ORDER BY updated_at DESC`
                );
                const cards = rows.map(_deserialize).filter(c => _canSee(c, user_id));
                await _attachItems(cards);   // items from note_item (cutover)
                return { cards };
            },
        },

        // AI interface — read flagged notes/to-dos the user wants acted on.
        [COMMANDS.NOTE_GET_FLAGGED]: {
            manifest: {
                description: 'List notes and to-dos the user flagged for AI attention. ' +
                    'Returns cards where the card itself is flagged or any to-do item is flagged; ' +
                    'each card includes a flagged_items array. Read-only.',
                effect: 'read',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                },
                returns: { cards: 'array of flagged cards, each with a flagged_items array' },
            },
            handler: async (params, _user) => {
                const user_id = params.user_id;
                const rows    = await app.Database.all(`SELECT * FROM note WHERE deleted = 0`);
                const visible = rows.map(_deserialize).filter(c => _canSee(c, user_id));
                await _attachItems(visible);   // items from note_item (cutover)
                const cards = [];
                for (const card of visible) {
                    const flagged_items = Array.isArray(card.items)
                        ? card.items.filter(it => it && it.flagged)
                        : [];
                    if (!card.flagged && flagged_items.length === 0) continue;
                    cards.push({ ...card, flagged_items });
                }
                return { cards };
            },
        },

        // Paged archive history — cards the user archived (not deleted), most
        // recently archived first. Modeled on the event_log paged-history query.
        // The active working set comes from NOTE_SYNC; this is the on-demand
        // server-backed tail behind the Archived view toggle.
        [COMMANDS.NOTE_GET_ARCHIVED]: {
            manifest: {
                description: 'List archived (not deleted) notes and to-dos for the user, most ' +
                    'recently archived first. Paged via limit/offset. Read-only history.',
                effect: 'read',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                    limit:   { type: 'integer', min: 1, max: 200, description: 'Page size (default 50)' },
                    offset:  { type: 'integer', min: 0, description: 'Rows to skip (default 0)' },
                },
                returns: { cards: 'array of archived cards, newest-archived first' },
            },
            handler: async (params, _user) => {
                const user_id = params.user_id;
                const limit   = Math.min(params.limit ?? 50, 200);
                const offset  = params.offset ?? 0;
                const rows    = await app.Database.all(
                    `SELECT * FROM note
                      WHERE archived = 1 AND deleted = 0
                      ORDER BY archived_at DESC
                      LIMIT ? OFFSET ?`,
                    [limit, offset]
                );
                const cards = rows.map(_deserialize).filter(c => _canSee(c, user_id));
                await _attachItems(cards);   // items from note_item (cutover)
                const names = await _namesFor(cards.map(c => c.archived_by));
                for (const c of cards) c.archived_by_name = names.get(c.archived_by) || null;
                return { cards };
            },
        },

        // Restore an archived item — it rejoins its card's active list on the next
        // sync (active reads include only archived = 0).
        [COMMANDS.NOTE_UNARCHIVE_ITEM]: async (params, _user) => {
            requireParams(params, ['item_id']);
            await app.Database.run(
                `UPDATE note_item SET archived = 0, archived_at = NULL, archived_by = NULL, card_title = NULL
                  WHERE item_id = ?`,
                [params.item_id]
            );
            return { ok: true };
        },

        // Paged archived-item history (newest first), scoped to cards the user can
        // see. Each carries its source card title for context — the live title
        // from the note table (so renames are reflected), falling back to the
        // card_title snapshot taken when the item was archived.
        [COMMANDS.NOTE_GET_ARCHIVED_ITEMS]: async (params, _user) => {
            const user_id = params.user_id;
            const limit   = Math.min(params.limit ?? 100, 300);
            const offset  = params.offset ?? 0;
            const rows = await app.Database.all(
                `SELECT ni.item_id, ni.card_id, ni.text, ni.done, ni.archived_at, ni.archived_by, ni.card_title,
                        n.title, n.owner_user_id, n.shared_with
                   FROM note_item ni JOIN note n ON n.card_id = ni.card_id
                  WHERE ni.archived = 1
                  ORDER BY ni.archived_at DESC
                  LIMIT ? OFFSET ?`,
                [limit, offset]
            );
            const visible = rows.filter(r => {
                if (r.owner_user_id === user_id) return true;
                if (r.shared_with === 'all')     return true;
                if (r.shared_with) { try { const a = JSON.parse(r.shared_with); return Array.isArray(a) && a.includes(user_id); } catch { return false; } }
                return false;
            });
            const names = await _namesFor(visible.map(r => r.archived_by));
            const items = visible.map(r => ({
                item_id:          r.item_id,
                card_id:          r.card_id,
                text:             r.text ?? '',
                done:             r.done ? 1 : 0,
                card_title:       r.title ?? r.card_title ?? null,
                archived_at:      r.archived_at != null ? Number(r.archived_at) : null,
                archived_by_name: names.get(r.archived_by) || null,
            }));
            return { items };
        },

    };
}

// ============================================================================
// MCP HANDLERS — AI-agnostic interface meta commands
// ============================================================================
// Exposes the command manifests (filtered to what the caller's role permits) as
// MCP tool descriptors, so the standalone MCP bridge can advertise tools without
// duplicating any contract — the manifest is the single source of truth.

function mcpHandlers(app) {
    return {
        [COMMANDS.MCP_GET_TOOLS]: {
            manifest: {
                description: 'List the command tools this caller may invoke, as MCP tool ' +
                    'descriptors derived from each command manifest.',
                effect: 'read',
                params: {},
                returns: { tools: 'array of MCP tool descriptors' },
            },
            handler: async (_params, user) => {
                const cmds  = app.Commands;
                const caps  = user?.caps ?? app.Authz.capsForRole(user?.role);
                const tools = [];
                for (const [command, manifest] of Object.entries(cmds.manifests)) {
                    if (!manifest) continue;
                    if (command === COMMANDS.MCP_GET_TOOLS) continue; // meta, not an AI tool
                    // Only advertise tools the caller can actually invoke.
                    if (!caps.has(app.Authz.requiredCap(command))) continue;
                    tools.push(manifestToMcpTool(command, manifest));
                }
                return { tools };
            },
        },
    };
}

// ============================================================================
// CHAT HANDLERS — the AI conversation thread (server-authoritative, append-only)
// ============================================================================
// A user post wakes the notes agent (debounced). The agent posts back via the
// same command (sender resolved from its 'ai' role), which does NOT wake it —
// preventing a self-loop. The wrapper can post 'system' notices (e.g. failures).

// Debounced trigger so a burst of user posts results in ONE run that reads the
// whole recent thread. The script's own flock is the backstop against overlap.
let _agentTimer = null;
function _triggerNotesAgent(app) {
    clearTimeout(_agentTimer);
    _agentTimer = setTimeout(() => {
        const script = path.join(ROOT_PATH, 'scripts', 'notes-agent.sh');
        const child  = spawn('bash', [script], {
            cwd: ROOT_PATH, detached: true, stdio: 'ignore',
        });
        child.unref();
        log(app, 'INFO', 'Commands', 'Notes agent woken by chat post');
    }, 4000);
}

function chatHandlers(app) {

    function _deserialize(row) {
        return {
            message_id:  row.message_id,
            sender:      row.sender,
            text:        row.text,
            created_at:  Number(row.created_at),
            agent_label: row.agent_label ?? null,   // which service produced an 'ai' message
            agent_model: row.agent_model ?? null,   // ...and which model (display-only)
        };
    }

    // Resolve who is posting: callers whose role includes 'ai' (the agent via the
    // bridge, and the wrapper) post as the AI side; everyone else as the user.
    function _isAgent(user) {
        return (user?.role || '').split('&').filter(Boolean).includes('ai');
    }

    return {

        [COMMANDS.CHAT_GET]: {
            manifest: {
                description: 'Recent messages in the AI conversation for the owner, oldest first. ' +
                    'Page back through history with the `before` cursor.',
                effect: 'read',
                params: {
                    user_id: { type: 'string', description: 'Owner id (agent only; humans use their token)' },
                    limit:   { type: 'integer', min: 1, max: 500 },
                    before:  { type: 'integer', description: 'Only messages older than this epoch-ms cursor (scroll-back)' },
                },
                returns: { messages: 'array of { message_id, sender, text, created_at, agent_label, agent_model }' },
            },
            handler: async (params, user) => {
                const owner  = _isAgent(user) ? params.user_id : user.user_id;
                const limit  = Math.min(params.limit ?? 100, 500);
                const before = params.before;
                // Newest `limit` rows (optionally older than the cursor), then
                // reverse to oldest-first for display.
                const rows = before != null
                    ? await app.Database.all(
                        `SELECT * FROM note_message WHERE owner_user_id = ? AND created_at < ?
                          ORDER BY created_at DESC LIMIT ?`,
                        [owner, before, limit])
                    : await app.Database.all(
                        `SELECT * FROM note_message WHERE owner_user_id = ?
                          ORDER BY created_at DESC LIMIT ?`,
                        [owner, limit]);
                return { messages: rows.map(_deserialize).reverse() };
            },
        },

        [COMMANDS.CHAT_POST]: {
            manifest: {
                description: 'Append a message to the AI conversation. A user post wakes the agent; ' +
                    'agent/system posts do not. Sender is set from the caller (humans=user).',
                effect: 'write',
                params: {
                    text:        { type: 'string', required: true, description: 'Message body' },
                    user_id:     { type: 'string', description: 'Owner id (agent only)' },
                    sender:      { type: 'string', enum: ['ai', 'system'], description: 'Agent only; default ai' },
                    agent_label: { type: 'string', description: 'Agent only; service name, injected by the bridge (e.g. "Claude Code")' },
                    agent_model: { type: 'string', description: 'Agent only; model name, injected by the bridge (e.g. "Opus 4.8")' },
                },
                returns: { message: '{ message_id, sender, text, created_at, agent_label, agent_model }' },
            },
            handler: async (params, user) => {
                const isAgent = _isAgent(user);
                const owner   = isAgent ? params.user_id : user.user_id;
                const sender  = isAgent ? (params.sender === 'system' ? 'system' : 'ai') : 'user';
                if (!owner) throw new CommandError(ERRORS.MISSING_PARAMS, 'owner user_id required');

                // Identity is display-only attribution for 'ai' replies. Trusted
                // only from an agent caller (the bridge stamps it from its env) and
                // only meaningful on 'ai' messages — never on user/system rows.
                const message = {
                    message_id:  buildUUID('Msg'),
                    sender,
                    text:        String(params.text),
                    created_at:  Date.now(),
                    agent_label: (isAgent && sender === 'ai' && params.agent_label) ? String(params.agent_label) : null,
                    agent_model: (isAgent && sender === 'ai' && params.agent_model) ? String(params.agent_model) : null,
                };
                await app.Database.run(
                    `INSERT INTO note_message (message_id, owner_user_id, sender, text, created_at, agent_label, agent_model)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    [message.message_id, owner, message.sender, message.text, message.created_at,
                     message.agent_label, message.agent_model]
                );
                app.broadcastEvent(EVENTS.CHAT_MESSAGE, { owner_user_id: owner, message });

                // Only a human post wakes the agent — never an ai/system post.
                if (sender === 'user') _triggerNotesAgent(app);

                return { message };
            },
        },

    };
}

// ============================================================================
// NOTIFICATION HANDLERS
// ============================================================================

function notificationHandlers(app) {
    return {

        // ---- Notification inbox (home-page ack card) -------------------
        [COMMANDS.NOTIFICATION_INBOX_LIST]: async (_params, user) => {
            const notifications = await app.Notification.getInbox(user);
            return { notifications };
        },

        [COMMANDS.NOTIFICATION_ACK]: async (params, user) => {
            requireParams(params, ['log_id']);
            const ok = await app.Notification.ack(params.log_id, user);
            return { ok };
        },

        [COMMANDS.NOTIFICATION_ACK_ALL]: async (_params, user) => {
            const acked = await app.Notification.ackAll(user);
            return { acked };
        },

        [COMMANDS.NOTIFICATION_TEST]: async (params, user) => {
            requireParams(params, ['channel_type']);
            // user_id is required for user-targeted channels (email) but not for audio
            if (params.channel_type !== 'audio') {
                requireParams(params, ['user_id']);
            }
            const force   = params.force ?? true;
            const options = {
                sound_type:  params.sound_type,
                text:        params.text,
                sound_id:    params.sound_id,
                alsa_device: params.alsa_device ?? null,
                piper_model: params.piper_model ?? null,
                volume:      params.volume      ?? null,
            };
            return await app.Notification.test(params.channel_type, params.user_id ?? null, force, options);
        },

        [COMMANDS.NOTIFICATION_SOUND_LIST]: async (_params, _user) => {
            const sounds = [...app.Notification.SOUNDS.values()];
            return { sounds };
        },

        [COMMANDS.NOTIFICATION_TRIGGER]: async (params, user) => {
            requireParams(params, ['alert_id']);
            await app.Notification.trigger(params.alert_id, params.context ?? {});
            return {};
        },

        [COMMANDS.NOTIFICATION_CHANNEL_LIST]: async (params, user) => {
            requireParams(params, ['user_id']);
            requireSelfOrAdmin(params.user_id, user);
            const channels = await app.Database.all(
                `SELECT * FROM notification_channel WHERE user_id = ? ORDER BY channel_type`,
                [params.user_id]
            );
            return { channels };
        },

        [COMMANDS.NOTIFICATION_CHANNEL_SET]: async (params, user) => {
            requireParams(params, ['user_id', 'channel_type', 'address']);
            requireSelfOrAdmin(params.user_id, user);
            const is_active = params.is_active ?? 1;
            await app.Database.run(
                `INSERT INTO notification_channel (user_id, channel_type, address, is_active)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT (user_id, channel_type)
                 DO UPDATE SET address = EXCLUDED.address, is_active = EXCLUDED.is_active`,
                [params.user_id, params.channel_type, params.address, is_active]
            );
            await app.Notification._loadChannels();
            return {};
        },

        [COMMANDS.NOTIFICATION_PREF_LIST]: async (params, user) => {
            requireParams(params, ['user_id']);
            requireSelfOrAdmin(params.user_id, user);
            const prefs = await app.Database.all(
                `SELECT * FROM notification_pref WHERE user_id = ? ORDER BY channel_type, event_type`,
                [params.user_id]
            );
            return { prefs };
        },

        [COMMANDS.NOTIFICATION_PREF_SET]: async (params, user) => {
            requireParams(params, ['user_id', 'event_type', 'channel_type']);
            requireSelfOrAdmin(params.user_id, user);
            const min_priority = params.min_priority ?? 'normal';
            const is_active    = params.is_active ?? 1;
            await app.Database.run(
                `INSERT INTO notification_pref (user_id, event_type, channel_type, min_priority, is_active)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (user_id, event_type, channel_type)
                 DO UPDATE SET min_priority = EXCLUDED.min_priority, is_active = EXCLUDED.is_active`,
                [params.user_id, params.event_type, params.channel_type, min_priority, is_active]
            );
            await app.Notification._loadPrefs();
            return {};
        },

        [COMMANDS.ALERT_LIST]: async (_params, _user) => {
            const alerts = await app.Database.all(
                `SELECT a.*,
                        CASE WHEN a.system_key IS NOT NULL THEN 1 ELSE 0 END AS is_system
                   FROM alert_ a
                  ORDER BY a.name`
            );
            return { alerts };
        },

        [COMMANDS.ALERT_GET]: async (params, user) => {
            requireParams(params, ['alert_id']);
            const alert = await app.Database.get(
                `SELECT a.*,
                        CASE WHEN a.system_key IS NOT NULL THEN 1 ELSE 0 END AS is_system
                   FROM alert_ a
                  WHERE a.alert_id = ?`,
                [params.alert_id]
            );
            if (!alert) throw new Error(`Alert not found: ${params.alert_id}`);
            const actions = await app.Database.all(
                `SELECT * FROM alert_action WHERE alert_id = ? ORDER BY action_id`,
                [params.alert_id]
            );
            return { alert, actions };
        },

        [COMMANDS.ALERT_CREATE]: async (params, user) => {
            requireParams(params, ['name']);
            const alert_id        = buildUUID('Alert');
            const name            = params.name;
            const description     = params.description    ?? null;
            const priority        = params.priority       ?? 'normal';
            const is_emergency    = params.is_emergency   ?? 0;
            const message_template = params.message_template ?? null;
            const actions         = params.actions        ?? [];

            await app.Database.transaction(async (db) => {
                await db.run(
                    `INSERT INTO alert_ (alert_id, name, description, priority, is_emergency, message_template, is_active)
                     VALUES (?, ?, ?, ?, ?, ?, 1)`,
                    [alert_id, name, description, priority, is_emergency, message_template]
                );
                for (const action of actions) {
                    const action_id = buildUUID('Action');
                    await db.run(
                        `INSERT INTO alert_action
                            (action_id, alert_id, action_type, user_id, target_users, target_role,
                             subject_template, sound_type, sound_id, volume, audio_device_id, is_active)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
                        [
                            action_id,
                            alert_id,
                            action.action_type,
                            action.user_id         ?? null,
                            action.target_users    ?? 'specific',
                            action.target_role     ?? null,
                            action.subject_template ?? null,
                            action.sound_type      ?? null,
                            action.sound_id        ?? null,
                            action.volume          ?? null,
                            action.audio_device_id ?? null,
                        ]
                    );
                }
            });

            await app.Notification._loadAlerts();
            await app.Notification._loadSystemAlerts();
            await app.Notification._loadAlertActions();
            return { alert_id };
        },

        [COMMANDS.ALERT_UPDATE]: async (params, user) => {
            requireParams(params, ['alert_id']);
            const fields = [];
            const values = [];

            if (params.name             !== undefined) { fields.push(`name = ?`);             values.push(params.name); }
            if (params.description      !== undefined) { fields.push(`description = ?`);      values.push(params.description); }
            if (params.priority         !== undefined) { fields.push(`priority = ?`);         values.push(params.priority); }
            if (params.is_emergency     !== undefined) { fields.push(`is_emergency = ?`);     values.push(params.is_emergency); }
            if (params.is_active        !== undefined) { fields.push(`is_active = ?`);        values.push(params.is_active); }
            if (params.message_template !== undefined) { fields.push(`message_template = ?`); values.push(params.message_template); }

            if (fields.length === 0) return {};

            values.push(params.alert_id);
            await app.Database.run(
                `UPDATE alert_ SET ${fields.join(', ')} WHERE alert_id = ?`,
                values
            );
            await app.Notification._loadAlerts();
            return {};
        },

        [COMMANDS.ALERT_DELETE]: async (params, user) => {
            requireParams(params, ['alert_id']);
            // System alert packages are wired to stable keys (node.offline,
            // system.error, …) — deleting one would cascade away its actions
            // and permanently silence that event.
            const sys = await app.Database.get(
                `SELECT 1 FROM alert_ WHERE alert_id = ? AND system_key IS NOT NULL`,
                [params.alert_id]
            );
            if (sys) {
                throw new CommandError(ERRORS.INVALID_OPERATION,
                    'System alerts cannot be deleted — deactivate them instead');
            }
            await app.Database.run(
                `DELETE FROM alert_ WHERE alert_id = ?`,
                [params.alert_id]
            );
            // Remove this alert's links from any owner (triggers + modes).
            await app.Database.run(
                `DELETE FROM action WHERE action_cid = ?`,
                [params.alert_id]
            );
            await app.Notification._loadAlerts();
            await app.Notification._loadSystemAlerts();
            await app.Notification._loadAlertActions();
            return {};
        },

        [COMMANDS.ALERT_ACTION_UPSERT]: async (params, user) => {
            requireParams(params, ['alert_id', 'action_type']);

            const is_update = !!params.action_id;
            const action_id = is_update ? params.action_id : buildUUID('Action');

            if (is_update) {
                await app.Database.run(
                    `UPDATE alert_action SET
                        action_type      = ?,
                        target_users     = ?,
                        target_role      = ?,
                        user_id          = ?,
                        audio_device_id  = ?,
                        sound_type       = ?,
                        sound_id         = ?,
                        subject_template = ?,
                        volume           = ?
                     WHERE action_id = ?`,
                    [
                        params.action_type,
                        params.target_users     ?? 'specific',
                        params.target_role      ?? null,
                        params.user_id          ?? null,
                        params.audio_device_id  ?? null,
                        params.sound_type       ?? null,
                        params.sound_id         ?? null,
                        params.subject_template ?? null,
                        params.volume           ?? null,
                        action_id,
                    ]
                );
            } else {
                await app.Database.run(
                    `INSERT INTO alert_action
                        (action_id, alert_id, action_type, target_users, target_role,
                         user_id, audio_device_id, sound_type, sound_id, subject_template, volume, is_active)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
                    [
                        action_id,
                        params.alert_id,
                        params.action_type,
                        params.target_users     ?? 'specific',
                        params.target_role      ?? null,
                        params.user_id          ?? null,
                        params.audio_device_id  ?? null,
                        params.sound_type       ?? null,
                        params.sound_id         ?? null,
                        params.subject_template ?? null,
                        params.volume           ?? null,
                    ]
                );
            }

            await app.Notification._loadAlertActions();
            const row = await app.Database.get(
                `SELECT * FROM alert_action WHERE action_id = ?`, [action_id]
            );
            return { action: row };
        },

        [COMMANDS.ALERT_ACTION_DELETE]: async (params, user) => {
            requireParams(params, ['action_id']);

            const action = await app.Database.get(
                `SELECT alert_id FROM alert_action WHERE action_id = ?`, [params.action_id]
            );
            if (!action) throw new CommandError(ERRORS.NOT_FOUND, 'Action not found');

            await app.Database.run(
                `DELETE FROM alert_action WHERE action_id = ?`, [params.action_id]
            );
            await app.Notification._loadAlertActions();
            return { action_id: params.action_id };
        },

        [COMMANDS.ALERT_ACTION_TOGGLE]: async (params, user) => {
            requireParams(params, ['action_id', 'is_active']);

            await app.Database.run(
                `UPDATE alert_action SET is_active = ? WHERE action_id = ?`,
                [params.is_active, params.action_id]
            );
            await app.Notification._loadAlertActions();
            return { action_id: params.action_id, is_active: params.is_active };
        },

        [COMMANDS.ALERT_TEST]: async (params, user) => {
            requireParams(params, ['alert_id']);

            // Use a Proxy as context so any {token} in the message template
            // renders as the token name itself rather than an unresolved placeholder.
            const context = new Proxy({}, { get: (_, key) => String(key) });
            await app.Notification.trigger(params.alert_id, context);
            return {};
        },

    };
}

// ============================================================================
// SYSTEM CONFIG HANDLERS — admin-only access to config.json and .env
// ============================================================================

// ============================================================================
// GROUP HANDLERS — cluster group management
// ============================================================================

function groupHandlers(app) {
    return {

        [COMMANDS.GROUP_GET_ALL]: async (_params, user) => {
            const clusterDict  = app.Dictionaries?.CLUSTER_DICT;
            const commandDict  = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const allClusters  = app.DeviceService.getAllClusters();

            // Annotate each group with:
            //   has_commands         — any actionable client-direction command exists
            //                           on the group's cluster type (filters out sensor groups).
            //   cluster_system_name  — the cluster type the group's members share (e.g. 'OnOff',
            //                           'BooleanState'). Lets the watch editor decide whether
            //                           to offer Turn On / Turn Off as actions.
            const groups = Object.values(app.Group.getAllGroups()).map(g => {
                const has_commands = g.members.some(cluster_cid => {
                    const cl = allClusters[cluster_cid];
                    if (!cl) return false;
                    const { protocol } = parseId(cluster_cid);
                    const clusterEntry = clusterDict?.[protocol]?.[cl.cluster_id];
                    if (clusterEntry?.suppress_routine) return false;
                    const active_features = cl.active_features ?? [];
                    const dictCmds = Object.values(commandDict?.[protocol]?.[cl.cluster_id] ?? {});
                    return dictCmds.some(cmd =>
                        cmd.direction === 'client' &&
                        !cmd.is_provisional &&
                        !cmd.suppress_routine &&
                        (cmd.required_feature == null || active_features.includes(cmd.required_feature))
                    );
                });

                let cluster_system_name = null;
                const firstMember = g.members?.[0];
                if (firstMember) {
                    const { protocol, cluster_id } = parseId(firstMember);
                    cluster_system_name = clusterDict?.[protocol]?.[cluster_id]?.system_name ?? null;
                }

                return { ...g, has_commands, cluster_system_name };
            });

            return { groups };
        },

        [COMMANDS.GROUP_GET]: async (params, user) => {
            requireParams(params, ['cluster_group_cid']);
            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group) throw new CommandError(ERRORS.NOT_FOUND, `Group not found: ${params.cluster_group_cid}`);
            return { group };
        },

        [COMMANDS.GROUP_CREATE]: async (params, user) => {
            requireParams(params, ['name']);
            const cid   = buildUUID('Group');
            const group = await app.Group.createGroup(cid, params.name);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { group };
        },

        [COMMANDS.GROUP_UPDATE]: async (params, user) => {
            requireParams(params, ['cluster_group_cid', 'name']);
            const group = await app.Group.updateGroup(params.cluster_group_cid, {
                name: params.name,
            });
            // Name-only change — patch the synthetic device in place on clients.
            app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                device_cid: params.cluster_group_cid,
                name:       params.name,
            });
            return { group };
        },

        [COMMANDS.GROUP_DELETE]: async (params, user) => {
            requireParams(params, ['cluster_group_cid']);

            const cid   = params.cluster_group_cid;
            const force = params.force ?? true;

            // Probe pass (force:false) — report every trigger/routine that
            // references this group so the client can warn before deleting.
            // The group cid (Group.*) is globally unique, so matching target_cid
            // alone is sufficient.
            if (!force) {
                const triggerRows = await app.Database.all(
                    `SELECT DISTINCT t.trigger_cid, t.name
                     FROM trigger t
                     JOIN trigger_source ts ON ts.trigger_cid = t.trigger_cid
                     WHERE ts.target_cid = ?`,
                    [cid]
                );
                const routineRows = await app.Database.all(
                    `SELECT DISTINCT r.routine_cid, r.name
                     FROM routine r
                     JOIN routine_action ra ON ra.routine_cid = r.routine_cid
                     WHERE ra.target_cid = ?`,
                    [cid]
                );
                const triggers = triggerRows.map(r => ({ trigger_cid: r.trigger_cid, name: r.name }));
                const routines = routineRows.map(r => ({ routine_cid: r.routine_cid, name: r.name }));
                return {
                    confirm_required: triggers.length > 0 || routines.length > 0,
                    triggers,
                    routines,
                };
            }

            await app.Group.deleteGroup(cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { cluster_group_cid: cid };
        },

        [COMMANDS.GROUP_ADD_MEMBER]: async (params, user) => {
            requireParams(params, ['cluster_group_cid', 'cluster_cid']);

            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group) throw new CommandError(ERRORS.NOT_FOUND, `Group not found: ${params.cluster_group_cid}`);

            if (!app.DeviceService.getCluster(params.cluster_cid)) {
                throw new CommandError(ERRORS.NOT_FOUND, `Cluster not found: ${params.cluster_cid}`);
            }

            // Enforce homogeneity — all members must share the same cluster_id
            const new_cluster_id = parseId(params.cluster_cid).cluster_id;
            if (group.members.length > 0) {
                const existing_cluster_id = parseId(group.members[0]).cluster_id;
                if (new_cluster_id !== existing_cluster_id) {
                    throw new CommandError(ERRORS.INVALID_OPERATION,
                        `Cannot add cluster_id ${new_cluster_id} to a group with cluster_id ${existing_cluster_id} — all members must share the same cluster type`
                    );
                }
            }

            await app.Group.addMember(params.cluster_group_cid, params.cluster_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { group: app.Group.getGroup(params.cluster_group_cid) };
        },

        [COMMANDS.GROUP_REMOVE_MEMBER]: async (params, user) => {
            requireParams(params, ['cluster_group_cid', 'cluster_cid']);
            await app.Group.removeMember(params.cluster_group_cid, params.cluster_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { group: app.Group.getGroup(params.cluster_group_cid) };
        },

        [COMMANDS.GROUP_REORDER_MEMBERS]: async (params, user) => {
            requireParams(params, ['cluster_group_cid', 'member_order']);

            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group) throw new CommandError(ERRORS.NOT_FOUND, `Group not found: ${params.cluster_group_cid}`);

            await app.Group.reorderMembers(params.cluster_group_cid, params.member_order);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { group: app.Group.getGroup(params.cluster_group_cid) };
        },

        [COMMANDS.GROUP_GET_CANDIDATES]: async (params, user) => {
            const filter_cluster_id = params?.cluster_id ?? null;

            const allClusters  = app.DeviceService.getAllClusters();
            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allNodes     = app.DeviceService.getAllNodes();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const epTypeDict   = app.Dictionaries?.ENDPOINT_TYPE_DICT;

            // endpoint_cid → service name lookup (the single source of truth for
            // display labels). Each endpoint — including each bridged child —
            // carries its own name in device_service.
            const deviceRows = await app.Database.all(
                `SELECT endpoint_cid, name FROM device_service`
            );
            const nameByEndpoint = new Map(deviceRows.map(r => [r.endpoint_cid, r.name]));

            const candidates = [];

            for (const [cluster_cid, cluster] of Object.entries(allClusters)) {
                const { protocol, cluster_id, endpoint_cid, node_cid, depth } = parseId(cluster_cid);
                if (depth < 5) continue;

                if (filter_cluster_id !== null && String(cluster_id) !== String(filter_cluster_id)) continue;

                // Only include clusters whose TYPE declares at least one triggerable
                // attribute. This is the same criterion used to determine trigger-capability
                // on endpoints, and it naturally covers both group-as-trigger-source and
                // group-as-action-target. Deliberately dictionary-driven — NOT derived from
                // the live attribute values — because an offline device (or one that hasn't
                // reported yet) has clusters with no stored values and must still be offered
                // as a candidate.
                const dict_attrs = attrDict?.[protocol]?.[cluster_id];
                const hasGroupableAttr = dict_attrs
                    ? Object.values(dict_attrs).some(a => !a.suppress_trigger)
                    : false;
                if (!hasGroupableAttr) continue;

                const endpoint = allEndpoints[endpoint_cid];
                const node     = allNodes[node_cid];

                // Only user-facing services can join a group. Root/utility endpoint
                // types (RootNode, PowerSource, OTA, BridgedNode) host housekeeping
                // clusters that would otherwise qualify through the dictionary.
                const ep_type = epTypeDict?.[protocol]?.[endpoint?.endpoint_type_id];
                if (ep_type?.class !== 'Simple') continue;

                const cluster_name = app.Dictionaries?.CLUSTER_DICT?.[protocol]?.[cluster_id]?.system_name ?? String(cluster_id);
                const device_name  = nameByEndpoint.get(endpoint_cid) || node?.product_name || node_cid;
                const service_name = endpoint?.endpoint_type_name || endpoint_cid;

                // Whether this cluster is the endpoint type's primary state cluster
                // (endpoint_type_dict.primary_cluster_id). Lets pickers for an
                // untyped (empty) group collapse a multi-cluster service to one row.
                const primary_cluster_id = ep_type?.primary_cluster_id;

                candidates.push({
                    cluster_cid,
                    cluster_id:  String(cluster_id),
                    cluster_name,
                    endpoint_cid,
                    service_name,
                    device_name,
                    is_primary:  primary_cluster_id != null && String(primary_cluster_id) === String(cluster_id),
                });
            }

            candidates.sort((a, b) => {
                const d = a.device_name.localeCompare(b.device_name);
                return d !== 0 ? d : a.service_name.localeCompare(b.service_name);
            });

            return { candidates };
        },

    };
}

// ============================================================================
// KIT HANDLERS — co-location viewports of dissimilar services (display only).
// Mirrors the group member-management contract, but members are ENDPOINTS
// (endpoint_cid) and a kit is never a trigger/routine target, so there is no
// candidate filter, no homogeneity rule, and no delete impact probe.
// ============================================================================
function kitHandlers(app) {
    return {

        [COMMANDS.KIT_CREATE]: async (params, user) => {
            requireParams(params, ['name']);
            const cid = buildUUID('Kit');
            const kit = await app.Kit.createKit(cid, params.name);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit };
        },

        [COMMANDS.KIT_UPDATE]: async (params, user) => {
            requireParams(params, ['kit_cid', 'name']);
            const kit = await app.Kit.updateKit(params.kit_cid, { name: params.name });
            // Name-only change — patch the synthetic device in place on clients.
            app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                device_cid: params.kit_cid,
                name:       params.name,
            });
            return { kit };
        },

        [COMMANDS.KIT_DELETE]: async (params, user) => {
            requireParams(params, ['kit_cid']);
            const force = params.force ?? true;

            // A kit is never a trigger/routine target, so a delete never breaks
            // automation. The probe pass mirrors GROUP_DELETE's shape so the
            // client can reuse the same confirm flow, but it always reports clear.
            if (!force) {
                return { confirm_required: false, triggers: [], routines: [] };
            }

            await app.Kit.deleteKit(params.kit_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit_cid: params.kit_cid };
        },

        [COMMANDS.KIT_ADD_MEMBER]: async (params, user) => {
            requireParams(params, ['kit_cid', 'endpoint_cid']);

            const kit = app.Kit.getKit(params.kit_cid);
            if (!kit) throw new CommandError(ERRORS.NOT_FOUND, `Kit not found: ${params.kit_cid}`);

            if (!app.DeviceService.getEndpoint(params.endpoint_cid)) {
                throw new CommandError(ERRORS.NOT_FOUND, `Endpoint not found: ${params.endpoint_cid}`);
            }

            await app.Kit.addMember(params.kit_cid, params.endpoint_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit: app.Kit.getKit(params.kit_cid) };
        },

        [COMMANDS.KIT_REMOVE_MEMBER]: async (params, user) => {
            requireParams(params, ['kit_cid', 'endpoint_cid']);
            await app.Kit.removeMember(params.kit_cid, params.endpoint_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit: app.Kit.getKit(params.kit_cid) };
        },

        [COMMANDS.KIT_REORDER_MEMBERS]: async (params, user) => {
            requireParams(params, ['kit_cid', 'member_order']);

            const kit = app.Kit.getKit(params.kit_cid);
            if (!kit) throw new CommandError(ERRORS.NOT_FOUND, `Kit not found: ${params.kit_cid}`);

            await app.Kit.reorderMembers(params.kit_cid, params.member_order);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { kit: app.Kit.getKit(params.kit_cid) };
        },

    };
}

function systemConfigHandlers(app) {
    function execAsync(cmd) {
        return new Promise((resolve, reject) => {
            exec(cmd, (err, stdout, stderr) => {
                if (err) reject(new Error(stderr || err.message));
                else resolve(stdout);
            });
        });
    }

    return {

        [COMMANDS.SYSTEM_CONFIG_GET]: async (_params, user) => {
            let thread_credentials_set  = false;
            let wifi_credentials_set    = false;
            let bluetooth_enabled       = false;
            let matterjs_server_version = null;
            let matterjs_lib_version    = null;
            let wifi_ssid = null;
            try {
                const info = await app.Matter?.getServerInfo();
                thread_credentials_set  = !!info?.thread_credentials_set;
                wifi_credentials_set    = !!info?.wifi_credentials_set;
                bluetooth_enabled       = !!info?.bluetooth_enabled;
                wifi_ssid               = info?.wifi_ssid ?? null;
            } catch { /* Matter not connected — leave defaults */ }

            const server_path = app.config.matterjs_server_path;
            if (server_path) {
                // matterjs-server version: read from git tag (works for git-checkout installs)
                try {
                    matterjs_server_version = await new Promise((resolve, reject) => {
                        exec('git describe --tags --always', { cwd: server_path, timeout: 2000 },
                            (err, stdout) => err ? reject(err) : resolve(stdout.trim()));
                    });
                } catch { /* not a git repo or git unavailable */ }

                // matter.js library version: read from node_modules
                try {
                    const pkg_path = path.join(server_path, 'node_modules', '@matter', 'main', 'package.json');
                    const pkg      = JSON.parse(await fsp.readFile(pkg_path, 'utf8'));
                    matterjs_lib_version = pkg.version ?? null;
                } catch { /* path not found or unreadable */ }
            }

            // Redact the YoLink UAC secret — it persists in config.json but must
            // never be shipped to a client. Expose only whether it is set, so the
            // page can render it as a write-only field (mirrors the password flags).
            const safe_config = JSON.parse(JSON.stringify(app.config));
            const yolink_secret_is_set = !!safe_config.yolink?.uac_secret;
            if (safe_config.yolink) safe_config.yolink.uac_secret = '';

            // Own-app update notice — release repo is configurable, check can
            // be disabled entirely via update_check.enabled = false.
            const update_check       = app.config.update_check ?? {};
            const app_latest_version = update_check.enabled === false
                ? null
                : await getLatestRelease(update_check.repo ?? 'lsteere/RapidFyer');

            return {
                config: safe_config,
                // The LAN URL used to build invite / reset / deep-link emails.
                // Auto-detected at runtime (no user input) unless overridden by
                // config.invite.public_url; shown read-only on the config page.
                public_url_effective:     app.getPublicUrl(),
                email_password_is_set:    !!process.env.EMAIL_PASSWORD,
                db_password_is_set:       !!process.env.DB_PASSWORD,
                yolink_secret_is_set,
                thread_credentials_set,
                wifi_credentials_set,
                wifi_ssid,
                bluetooth_enabled,
                app_version:      app.version ?? null,
                os_user:          os.userInfo().username,
                app_latest_version,
                app_update_available: isNewerVersion(app.version, app_latest_version),
                schema_version:   app.Migrator?.schemaVersion ?? null,
                matterjs_server_version,
                matterjs_server_latest_version: await getLatestRelease('matter-js/matterjs-server'),
                matterjs_lib_version,
            };
        },

        [COMMANDS.SYSTEM_CONFIG_SET]: async (params, user) => {
            requireParams(params, ['patch']);
            await app.Config.write(params.patch);
            return {};
        },

        [COMMANDS.SYSTEM_ENV_SET]: async (params, user) => {
            requireParams(params, ['key', 'value']);
            await app.Config.writeEnv(params.key, params.value);
            return {};
        },

        // Resolve a free-text place (city / ZIP / address) to candidate
        // coordinates via OpenStreetMap Nominatim. The SERVER performs the
        // lookup, so it works even though the browser cannot use the
        // Geolocation API over plain HTTP. Returns up to 5 candidates for the
        // user to disambiguate; the chosen lat/lon is saved via CONFIG_SET.
        [COMMANDS.SYSTEM_GEOCODE]: async (params, user) => {
            requireParams(params, ['query']);
            const query = String(params.query).trim();
            if (!query) return { results: [] };

            const url = 'https://nominatim.openstreetmap.org/search'
                + `?q=${encodeURIComponent(query)}&format=jsonv2&limit=5&addressdetails=1`;
            let rows;
            try {
                const res = await fetch(url, {
                    headers: { 'User-Agent': 'auto-home-server/1.0 (home automation)' },
                    signal:  AbortSignal.timeout(8000),
                });
                if (!res.ok) throw new Error(`Geocoding service returned ${res.status}`);
                rows = await res.json();
            } catch (err) {
                if (err.name === 'TimeoutError' || err.name === 'AbortError') {
                    throw new Error('Geocoding timed out — check the server\'s internet connection');
                }
                throw new Error(`Geocoding failed: ${err.message}`);
            }

            const results = (Array.isArray(rows) ? rows : []).map(r => ({
                label:     r.display_name,
                latitude:  Math.round(parseFloat(r.lat) * 10000) / 10000,
                longitude: Math.round(parseFloat(r.lon) * 10000) / 10000,
            })).filter(r => Number.isFinite(r.latitude) && Number.isFinite(r.longitude));

            return { results };
        },

        [COMMANDS.SYSTEM_EMAIL_TEST]: async (_params, user) => {
            if (!app.Notification._emailTransporter) {
                throw new Error('Email not configured');
            }
            const cfg = app.config.email;
            await app.Notification._emailTransporter.sendMail({
                from:    cfg.from || cfg.user,
                to:      cfg.user,
                subject: 'Rapidfyer SMTP Test',
                text:    'SMTP configuration is working correctly.',
            });
            return { sent_to: cfg.user };
        },

        [COMMANDS.SYSTEM_BT_INFO_GET]: async (_params, user) => {
            return await new Promise((resolve) => {
                exec('hciconfig', (error, stdout) => {
                    if (error || !stdout) { resolve({ adapters: [] }); return; }
                    const adapters = [];
                    const blocks = stdout.split(/(?=^hci\d+:)/m).filter(Boolean);
                    for (const block of blocks) {
                        const nameMatch    = block.match(/^(hci\d+):/m);
                        const busMatch     = block.match(/Bus:\s+(\w+)/);
                        const addressMatch = block.match(/BD Address:\s+([0-9A-Fa-f:]+)/);
                        const up           = /\bUP\b/.test(block);
                        if (nameMatch) adapters.push({
                            name:    nameMatch[1],
                            bus:     busMatch?.[1]     ?? 'Unknown',
                            address: addressMatch?.[1] ?? 'Unknown',
                            up,
                        });
                    }
                    resolve({ adapters });
                });
            });
        },

        [COMMANDS.SYSTEM_OTBR_DATASET_GET]: async (_params, user) => {
            const dataset = await new Promise((resolve, reject) => {
                exec('sudo ot-ctl dataset active -x', (error, stdout, stderr) => {
                    if (error) {
                        const msg = stderr || error.message || '';
                        if (msg.includes('password') || msg.includes('Permission') || msg.includes('NOPASSWD')) {
                            const err = new Error('PERMISSION_DENIED');
                            err.code  = 'PERMISSION_DENIED';
                            reject(err);
                        } else {
                            reject(new Error(msg || 'Failed to read Thread dataset'));
                        }
                        return;
                    }
                    const hex = stdout.trim().split('\n')[0].trim();
                    if (!hex || !/^[0-9a-fA-F]+$/.test(hex)) {
                        reject(new Error('Unexpected output from ot-ctl — is OTBR running?'));
                        return;
                    }
                    resolve(hex);
                });
            });
            return { dataset };
        },

        [COMMANDS.SYSTEM_PIPER_MODEL_LIST]: async (_params, user) => {
            const voices_dir = app.config.piper_voices_dir;
            if (!voices_dir) return { models: [] };
            try {
                const files = await fsp.readdir(voices_dir);
                const models = files
                    .filter(f => f.endsWith('.onnx'))
                    .map(f => ({
                        name: f.slice(0, -5).replace(/[_-]/g, ' ').trim(),
                        path: path.join(voices_dir, f),
                    }))
                    .sort((a, b) => a.name.localeCompare(b.name));
                return { models };
            } catch (err) {
                log(app, 'WARN', 'Config', `Could not read piper voices dir "${voices_dir}": ${err.message}`);
                return { models: [] };
            }
        },

        [COMMANDS.SYSTEM_APLAY_ENUMERATE]: async (_params, user) => {

            let stdout;
            try {
                stdout = await execAsync('aplay -l 2>/dev/null');
            } catch {
                return { devices: [] };
            }

            // card N: shortname [Friendly Card Name], device M: shortname [Friendly Device Name]
            const line_re = /^card\s+(\d+):\s+[^\[]*\[([^\]]+)\],\s+device\s+(\d+):/;
            const devices = [];
            for (const line of stdout.split('\n')) {
                const m = line.match(line_re);
                if (!m) continue;
                const card_num   = parseInt(m[1], 10);
                const name       = m[2].trim();
                const device_num = parseInt(m[3], 10);
                devices.push({
                    card_num,
                    device_num,
                    name,
                    alsa_device: `hw:${card_num},${device_num}`,
                });
            }
            return { devices };
        },

    };
}