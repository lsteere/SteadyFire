// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SEVERITY
// ============================================================================
// Server-side owner of the SYSTEM half of the response settings. Loads
// system_response into memory at startup, keeps it fresh across edits, and hands
// it to clients. (The severity matrix it replaced was retired in migration 0021.)
//
// The arithmetic itself lives in shared/Severity.js because BOTH sides derive
// severity and must never disagree. This class is the server's copy of the
// policy plus the situation detection that only the server can do (it owns
// node.status).
//
// WHAT THIS CLASS DELIBERATELY DOES NOT DO: stamp a severity level onto entity
// payloads. The wire carries FACTS — situations + importance — and the client
// resolves them through the same shared module. Three reasons:
//
//   1. A policy edit or mode change becomes a client re-render rather than a
//      rebroadcast of every device, service, watch and routine.
//   2. Unsaved drafts (a half-built watch the server has never seen) still get
//      coloured, which a server-stamped value could never manage.
//   3. The payload stops encoding a rendering decision it has no business making.
//
// The server still resolves severity for its OWN purposes — deciding how loudly
// to alert — at the moment of the event. That is a different question from what
// a card should look like, and it is asked at a different time.
//
// Mounted on App.Severity.
// ============================================================================

import { log } from '../../../shared/Utils.js';
import {
    severityOf,
    resolveResponse,
    situationsForNode,
    auditSituations,
    levelOfResponse,
    DEFAULT_RESPONSE,
    RESPONSE,
} from '../../../shared/Severity.js';

/** level -> RESPONSE, for reading system_response rows back out. */
const _LEVEL_RESPONSE = [RESPONSE.IGNORE, RESPONSE.SHOW, RESPONSE.NOTIFY, RESPONSE.WAKE];

export class Severity {
    constructor(App) {
        this.App = App;
        // system_key -> RESPONSE. The whole system half of the configuration:
        // one row per thing that can raise an alert, no situation axis.
        this.SYSTEM = {};
    }

    // ========================================================================
    // LOAD
    // ========================================================================

    /**
     * Load system responses into memory at startup, and again after any edit.
     * Mirrors Dictionaries and the other in-memory managers: read once, serve
     * from memory, refresh on write.
     *
     * A device's response is NOT loaded here — it lives on the node row and is
     * read with the node, because it is per-device and there is no useful index
     * to build. This class owns only the system half.
     */
    async load() {
        // Situations resolve through two small sets in shared/Severity.js rather
        // than a table now, so this can be proved without touching the database
        // — but it is still worth proving at boot, for the same reason the cid
        // registries are: a situation that can't resolve fails silently forever.
        const gaps = auditSituations();
        if (gaps.length) {
            log(this.App, 'ERROR', 'Severity',
                `${gaps.length} situation(s) cannot resolve to a level`, gaps);
        }

        let rows;
        try {
            rows = await this.App.Database.all(
                `SELECT system_key, level FROM system_response`
            );
        } catch (e) {
            // Created by migration 0021. Degrading to empty would silence every
            // subsystem alert, so fall back to the DEFAULT instead: losing the
            // configuration must make the system noisier, never dark.
            log(this.App, 'WARN', 'Severity',
                `system_response not available (${e.message}); every subsystem falls back to ${DEFAULT_RESPONSE}`);
            this.SYSTEM = {};
            return;
        }

        this.SYSTEM = {};
        for (const row of rows) {
            this.SYSTEM[row.system_key] = _LEVEL_RESPONSE[row.level] ?? DEFAULT_RESPONSE;
        }

        log(this.App, 'INFO', 'Severity',
            `Loaded system responses: ${rows.length} rows ` +
            `(${rows.filter(r => r.level > 0).length} can alert)`);
    }

    // ========================================================================
    // ACCESS
    // ========================================================================

    /**
     * The response configured for a subsystem or for the server itself.
     * Unknown keys fall back to the default rather than to silence.
     *
     * @param {string} system_key - a HealthMonitor subsystem key, or 'server_fault'
     * @returns {string} a RESPONSE value
     */
    forSystem(system_key) {
        return this.SYSTEM[system_key] ?? DEFAULT_RESPONSE;
    }

    /** All system responses, as shipped to the settings UI. */
    getSystemResponses() {
        return this.SYSTEM;
    }

    /** The level a response carries — re-exported so callers need one import. */
    levelOf(response) {
        return levelOfResponse(response);
    }

    /**
     * Resolve severity for the server's own decisions (how loudly to alert).
     * @param {string[]} situation_keys
     * @param {string}   response - a RESPONSE value (device's own, or forSystem())
     * @returns {{level:number, situation_key:string|null}}
     */
    resolve(situation_keys, response) {
        return severityOf(situation_keys, response);
    }

    // ========================================================================
    // SITUATION DETECTION
    // ========================================================================

    /**
     * The response that applies to a node right now. Always routed through the
     * shared resolver rather than reading node.importance directly, so per-mode
     * response later changes one function body instead of every consumer.
     *
     * @param {object} node
     * @returns {string} a RESPONSE value
     */
    responseOf(node) {
        // mode_cid / overrides are passed as null until per-mode response lands;
        // the resolver ignores them today. Threading the call through here now
        // is the whole point — that feature then changes one function body in
        // shared/Severity.js and nothing on this side.
        return resolveResponse(node, null, null);
    }

    /**
     * Convenience for the common server-side question: how bad is this node's
     * current state? Used by the alert path to decide how loudly to speak.
     *
     * @param {object} node
     * @returns {{level:number, situation_key:string|null}}
     */
    forNode(node) {
        return this.resolve(situationsForNode(node), this.responseOf(node));
    }
}
