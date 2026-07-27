// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SEVERITY
// ============================================================================
// Server-side owner of the severity matrix. Loads severity_policy into memory
// at startup, keeps it fresh across edits, and hands it to clients.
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
    indexPolicy,
    severityOf,
    resolveImportance,
    situationsForNode,
    auditPolicy,
} from '../../../shared/Severity.js';

export class Severity {
    constructor(App) {
        this.App = App;
        // situation_key -> importance -> { level, kind }
        this.POLICY = {};
    }

    // ========================================================================
    // LOAD
    // ========================================================================

    /**
     * Load the severity matrix into memory at startup, and again after any edit.
     * Mirrors Dictionaries and the other in-memory managers: read once, serve
     * from memory, refresh on write.
     */
    async load() {
        let rows;
        try {
            rows = await this.App.Database.all(
                `SELECT situation_key, importance, level, kind FROM severity_policy`
            );
        } catch (e) {
            // Created by migration 0012, so this should not happen. Degrade to an
            // empty policy rather than crash startup: an empty policy resolves
            // everything to level 0, which shows nothing — wrong, but not fatal,
            // and the audit below says so loudly.
            log(this.App, 'WARN', 'Severity',
                `severity_policy not available (${e.message}); loading empty policy`);
            this.POLICY = {};
            return;
        }

        this.POLICY = indexPolicy(rows);

        // Prove the contract complete at startup, the same way the cid registries
        // do. A missing row means a situation silently refuses to colour — the
        // kind of gap that otherwise surfaces as a confused bug report months
        // later, with no obvious cause.
        const gaps = auditPolicy(this.POLICY);
        if (gaps.length) {
            log(this.App, 'ERROR', 'Severity',
                `severity_policy is missing ${gaps.length} row(s) — those situations will not colour`,
                gaps);
        }

        log(this.App, 'INFO', 'Severity',
            `Loaded severity policy: ${rows.length} rows, ${Object.keys(this.POLICY).length} situations`);
    }

    // ========================================================================
    // POLICY ACCESS
    // ========================================================================

    /**
     * The indexed matrix, as shipped to clients so they can resolve locally.
     * @returns {object}
     */
    getPolicy() {
        return this.POLICY;
    }

    /**
     * Resolve severity for the server's own decisions (how loudly to alert).
     * @param {string[]} situation_keys
     * @param {string}   importance
     * @returns {{level:number, kind:string|null, situation_key:string|null}}
     */
    resolve(situation_keys, importance) {
        return severityOf(situation_keys, importance, this.POLICY);
    }

    // ========================================================================
    // SITUATION DETECTION
    // ========================================================================

    /**
     * The importance that applies to a node right now. Always routed through
     * the shared resolver rather than reading node.importance directly, so that
     * per-mode importance later changes one function body instead of every
     * consumer in the codebase.
     *
     * @param {object} node
     * @returns {string}
     */
    importanceOf(node) {
        // mode_cid / overrides are passed as null until per-mode importance
        // lands; the resolver ignores them today. Threading the call through
        // here now is the whole point — that feature then changes one function
        // body in shared/Severity.js and nothing on this side.
        return resolveImportance(node, null, null);
    }

    /**
     * Convenience for the common server-side question: how bad is this node's
     * current state? Used by the alert path to decide how loudly to speak.
     *
     * @param {object} node
     * @returns {{level:number, kind:string|null, situation_key:string|null}}
     */
    forNode(node) {
        return this.resolve(situationsForNode(node), this.importanceOf(node));
    }
}
