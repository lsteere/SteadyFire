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
import { CommandError, validateParams, PUBLIC_COMMANDS } from './command/_shared.js';

import { systemHandlers }        from './command/System.js';
import { systemConfigHandlers }  from './command/SystemConfig.js';
import { matterHandlers }        from './command/Matter.js';
import { nodeHandlers }          from './command/Node.js';
import { endpointHandlers }      from './command/Endpoint.js';
import { deviceHandlers }        from './command/Device.js';
import { locationHandlers }      from './command/Location.js';
import { modeHandlers }          from './command/Mode.js';
import { scheduleHandlers }      from './command/Schedule.js';
import { triggerHandlers }       from './command/Trigger.js';
import { timerHandlers }         from './command/Timer.js';
import { routineHandlers }       from './command/Routine.js';
import { userHandlers }          from './command/User.js';
import { authzHandlers }         from './command/Authz.js';
import { catalogHandlers }       from './command/Catalog.js';
import { favoriteHandlers }      from './command/Favorite.js';
import { noteHandlers }          from './command/Note.js';
import { notificationHandlers }  from './command/Notification.js';
import { groupHandlers }         from './command/Group.js';
import { kitHandlers }           from './command/Kit.js';
import { mcpHandlers }           from './command/Mcp.js';
import { chatHandlers }          from './command/Chat.js';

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
        this.register(authzHandlers(this.app));
        this.register(catalogHandlers(this.app));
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
