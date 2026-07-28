// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SEVERITY
// ============================================================================
// The server's entry point for resolving severity. STATELESS: it holds no
// configuration, because there is none left to hold.
//
// It used to own a `system_response` table — one row per subsystem saying how
// loudly that subsystem should speak — with a settings page to match. Every one
// of those subsystems already had its own editable alert carrying an on/off
// switch, a channel list, targets, a sound and a priority, so the table could
// only ever contradict the alert from a screen the alert's author never sees.
// The alert is the single answer now. (The severity matrix that preceded BOTH
// was retired in migration 0021.)
//
// The arithmetic lives in shared/Severity.js because BOTH sides derive severity
// and must never disagree. What remains here is the situation detection only
// the server can do — it owns node.status — plus the boot audit.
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
} from '../../../shared/Severity.js';

export class Severity {
    constructor(App) {
        this.App = App;
    }

    // ========================================================================
    // LOAD
    // ========================================================================

    /**
     * Prove every declared situation can resolve to a level.
     *
     * Nothing is loaded from the database any more. There used to be a
     * `system_response` table here — one row per subsystem saying how loudly it
     * should speak — which duplicated what each subsystem's own editable alert
     * already says, from a settings page the alert's author never sees. The
     * alert is the single answer now, so this class holds no state at all.
     *
     * The audit stays: it costs nothing and a situation that cannot resolve
     * fails SILENTLY forever, which is exactly the failure the cid registries
     * are audited for too.
     */
    async load() {
        const gaps = auditSituations();
        if (gaps.length) {
            log(this.App, 'ERROR', 'Severity',
                `${gaps.length} situation(s) cannot resolve to a level`, gaps);
        }
    }

    // ========================================================================
    // ACCESS
    // ========================================================================

    /** The level a response carries — re-exported so callers need one import. */
    levelOf(response) {
        return levelOfResponse(response);
    }

    /**
     * Resolve severity for the server's own decisions (how loudly to alert).
     * @param {string[]} situation_keys
     * @param {string}   response - a RESPONSE value (the device's own)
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
