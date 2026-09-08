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
import { severityOf, auditSituations } from '../../../shared/Severity.js';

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

    /**
     * Resolve severity for the server's own decisions (how loudly to alert).
     * @param {string[]} situation_keys
     * @param {string}   response - a RESPONSE value (the device's own)
     * @returns {{level:number, situation_key:string|null}}
     */
    resolve(situation_keys, response) {
        return severityOf(situation_keys, response);
    }
}
