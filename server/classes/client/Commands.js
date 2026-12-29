// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// COMMANDS
// ============================================================================
// Unified command router. Registers and dispatches to the named domain
// handlers, each of which lives in its own file under ./command/. Cross-cutting
// scaffolding (CommandError, param/manifest validation, the public-command set,
// and the arg-list resolvers) lives in ./command/_shared.js.
//
// To add a new command:
//   1. Add the command name to shared/Shared.js
//   2. Write a handler in the appropriate ./command/<Domain>.js file
//   3. Register that domain's factory in registerAll() below (if new)
// ============================================================================

import { ERRORS } from '../../../shared/Shared.js';
import { log }    from '../../../shared/Utils.js';
import { CommandError, actingPerson, validateParams, PUBLIC_COMMANDS, PASS_COMMANDS } from './command/_shared.js';
import { sweepAfterCommand } from '../storage/CidReferences.js';

import { systemHandlers }        from './command/System.js';
import { systemConfigHandlers }  from './command/SystemConfig.js';
import { backupHandlers }        from './command/Backup.js';
import { osUpdatesHandlers }     from './command/OsUpdates.js';
import { serverUpdateHandlers }  from './command/ServerUpdate.js';
import { remoteHandlers }        from './command/Remote.js';
import { discoveryHandlers }     from './command/Discovery.js';
import { pairingHandlers }       from './command/Pairing.js';
import { bluetoothHandlers }     from './command/Bluetooth.js';
import { nodeHandlers }          from './command/Node.js';
import { endpointHandlers }      from './command/Endpoint.js';
import { deviceHandlers }        from './command/Device.js';
import { locationHandlers }      from './command/Location.js';
import { removedHandlers }       from './command/Removed.js';
import { modeHandlers }          from './command/Mode.js';
import { scheduleAllowHandlers } from './command/ScheduleAllow.js';
import { curveHandlers }        from './command/Curve.js';
import { calcHandlers }         from './command/Calc.js';
import { rangeHandlers }        from './command/Range.js';
import { placementHandlers }    from './command/Placement.js';
import { interlockHandlers }    from './command/Interlock.js';
import { credentialHandlers }   from './command/Credential.js';
import { calendarHandlers }     from './command/Calendar.js';
import { watchHandlers }       from './command/Watch.js';
import { timerHandlers }         from './command/Timer.js';
import { routineHandlers }       from './command/Routine.js';
import { userHandlers }          from './command/User.js';
import { authzHandlers }         from './command/Authz.js';
import { catalogHandlers }       from './command/Catalog.js';
import { favoriteHandlers }      from './command/Favorite.js';
import { organizerHandlers }     from './command/Organizer.js';
import { notificationHandlers }  from './command/Notification.js';
import { groupHandlers }         from './command/Group.js';
import { kitHandlers }           from './command/Kit.js';
import { mcpHandlers }           from './command/Mcp.js';
import { soundHandlers }         from './command/Sound.js';

// ============================================================================
// COMMAND ROUTER
// ============================================================================

export class Commands {
    constructor(app) {
        this.app          = app;
        // ★ MAPS, NOT OBJECTS, AND THE KEY IS A STRING. A plain object turns
        // whatever it is asked for into a string, so the array ["authz.update"]
        // found the handler for "authz.update" — while Authz's own Map did not
        // recognise the array and answered with the fallback capability. An
        // admin ran developer-only commands that way. A Map finds nothing for
        // a name that is not exactly the one registered (handle() refuses a
        // non-string first), and has no inherited names such as "constructor".
        this.handlers     = new Map();
        // command → manifest POJO, populated by register() for handlers
        // declared as { manifest, handler }. Commands registered as a bare
        // function have no entry here (validation is skipped for them).
        this.manifests    = new Map();
    }

    /**
     * Register all domain handlers. Called once during server initialization.
     */
    registerAll() {
        this.register(systemHandlers(this.app));
        this.register(systemConfigHandlers(this.app));
        this.register(backupHandlers(this.app));
        this.register(osUpdatesHandlers(this.app));
        this.register(serverUpdateHandlers(this.app));
        this.register(remoteHandlers(this.app));
        this.register(discoveryHandlers(this.app));
        this.register(pairingHandlers(this.app));
        this.register(bluetoothHandlers(this.app));
        this.register(nodeHandlers(this.app));
        this.register(endpointHandlers(this.app));
        this.register(deviceHandlers(this.app));
        this.register(locationHandlers(this.app));
        this.register(removedHandlers(this.app));
        this.register(modeHandlers(this.app));
        this.register(scheduleAllowHandlers(this.app));
        this.register(curveHandlers(this.app));
        this.register(calcHandlers(this.app));
        this.register(rangeHandlers(this.app));
        this.register(placementHandlers(this.app));
        this.register(interlockHandlers(this.app));
        this.register(credentialHandlers(this.app));
        this.register(calendarHandlers(this.app));
        this.register(watchHandlers(this.app));
        this.register(timerHandlers(this.app));
        this.register(routineHandlers(this.app));
        this.register(userHandlers(this.app));
        this.register(authzHandlers(this.app));
        this.register(catalogHandlers(this.app));
        this.register(favoriteHandlers(this.app));
        this.register(organizerHandlers(this.app));
        this.register(notificationHandlers(this.app));
        this.register(groupHandlers(this.app));
        this.register(kitHandlers(this.app));
        this.register(mcpHandlers(this.app));
        this.register(soundHandlers(this.app));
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
                this.handlers.set(command, entry);
            } else {
                this.handlers.set(command, entry.handler);
                this.manifests.set(command, entry.manifest ?? null);
            }
        }
    }

    /**
     * Compare the registered handlers against the authz policy and log any
     * drift. Called once at startup, after registerAll() and Authz.load().
     *
     * Both directions fail SILENTLY at runtime, which is why this exists:
     *   - A handler with no policy row falls back to _DEFAULT_CAP, and
     *     allowedCommands() omits it — so the UI hides the feature from every
     *     role rather than showing an error. A rename that updates the handler
     *     but not the policy makes a working page simply disappear.
     *   - A policy row with no handler is always stale: the command it names
     *     can no longer be dispatched.
     *
     * Warns rather than throws — an unlisted command already fails closed, so
     * drift is a misconfiguration to fix, not a reason to refuse to boot.
     */
    auditPolicy() {
        const registered = [...this.handlers.keys()];
        const listed     = new Set(this.app.Authz.policyCommands());

        const unlisted = registered.filter(c => !listed.has(c) && !PUBLIC_COMMANDS.has(c));
        const stale    = [...listed].filter(c => !this.handlers.has(c));

        if (unlisted.length) {
            log(this.app, 'WARN', 'Commands',
                `${unlisted.length} command(s) have no authz_command row — they fail closed ` +
                `and are hidden from every role: ${unlisted.join(', ')}`);
        }
        if (stale.length) {
            log(this.app, 'WARN', 'Commands',
                `${stale.length} authz_command row(s) name commands that no longer exist ` +
                `(usually a rename that missed the policy table): ${stale.join(', ')}`);
        }
        const unlogged = this.app.ChangeLog?.audit(registered) ?? [];
        if (unlogged.length) {
            log(this.app, 'WARN', 'Commands',
                `${unlogged.length} command(s) are neither recorded in the event log nor declared as ` +
                `not a change (ChangeLog.js): ${unlogged.join(', ')}`);
        }
        if (!unlisted.length && !stale.length) {
            log(this.app, 'INFO', 'Commands',
                `Policy audit clean — ${registered.length} handler(s) reconciled against authz_command`);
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
     * @param {{isOpen: () => boolean, address: ?string,
     *          authenticated: (user: ?object, token?: string) => void}} [connection]
     *        The asker's socket, so a handler whose answer can outlive it can
     *        tell nobody will read the reply (RunReport.replyLost), where it came
     *        from (LoginThrottle), and whom it may broadcast to (SocketHub).
     *        Absent for a caller with no socket.
     * @returns {Promise<object>}
     */
    async handle(command, params, token, onProgress, connection) {
        // The name is looked up three times below — handler, capability,
        // manifest — and all three must be asked about the same thing.
        if (typeof command !== 'string') {
            throw new CommandError(ERRORS.INVALID_REQUEST, 'A command is named by a string');
        }

        const handler = this.handlers.get(command);

        if (!handler) {
            throw new CommandError(ERRORS.UNKNOWN_COMMAND, `Unknown command: ${command}`);
        }

        let user = null;
        if (connection?.has_pass) {
            // The helper app, which never signs in: its pass is worth these and
            // nothing else, public commands included.
            if (!PASS_COMMANDS.has(command)) {
                throw new CommandError(ERRORS.FORBIDDEN, `Command "${command}" cannot be sent with a pairing pass`);
            }
        } else if (!PUBLIC_COMMANDS.has(command)) {
            // The socket learns the verdict either way: a valid token is what
            // lets it hear broadcasts, and a refused one takes that away
            // (SocketHub). Told before the capability check — a token too weak
            // for THIS command is still a signed-in person.
            try {
                user = await this.app.Session.validateToken(token);
            } catch (err) {
                connection?.authenticated?.(null);
                throw new CommandError(ERRORS.FORBIDDEN, err.message);
            }
            connection?.authenticated?.(user, token);

            // First-line authorization (FAIL-CLOSED): every command requires a
            // capability (authz_command table), checked against the caller's
            // CURRENT capability set (resolved fresh by validateToken from
            // their role). This is the single source of truth for command
            // access — handlers do not repeat capability checks. A command not
            // listed in the policy defaults to system.admin (fail-closed), so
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
        const manifest = this.manifests.get(command);
        if (manifest?.params) {
            validateParams(manifest.params, params);
        }

        // What people changed is recorded here for the same reason the two hooks
        // below run here: a command added later cannot forget to. Asked first,
        // while what is about to go can still be named (ChangeLog).
        const Pending = await this.app.ChangeLog?.before(command, params ?? {}, user);

        const result = await handler(params, user, token, onProgress, connection);

        // An account being set up has no signed-in person: the answer says whose it is.
        await this.app.ChangeLog?.after(Pending, result, actingPerson(user ?? result?.user));

        // Deleting a group, kit, routine, curve or mode leaves every row that
        // pointed at it aimed at nothing. Awaited before the name hook below so
        // dangling flags are already set when names are rebuilt from them.
        // `params` goes with it so a force:false PROBE, which deletes nothing,
        // does not pay for a sweep — see sweepAfterCommand.
        await sweepAfterCommand(this.app, command, params);

        // Auto-generated names quote the names of OTHER records, so a rename
        // anywhere can leave one describing a configuration that no longer
        // exists. This is the single place every command passes through, which
        // is why the hook lives here rather than in each handler: a command
        // added later cannot forget to keep names current. AutoName ignores all
        // but the commands that can actually matter, and coalesces the rest.
        this.app.AutoName?.noteCommand(command);

        return result;
    }
}
