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
import { parseId } from '../../../shared/cid.js';
import {
    indexPolicy,
    severityOf,
    resolveImportance,
    situationsForNode,
    conditionSituations,
    indexConditionRules,
    auditPolicy,
} from '../../../shared/Severity.js';

export class Severity {
    constructor(App) {
        this.App = App;
        // situation_key -> importance -> { level, kind }
        this.POLICY = {};
        // endpoint_type_id -> condition_rule[]
        this.CONDITION_RULES = {};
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

        await this._loadConditionRules();
    }

    /**
     * Load condition_rule into memory alongside the matrix. Same contract as the
     * policy: read once at startup, serve from memory, reload on write — the
     * attribute-change path runs on every device report and must never query.
     */
    async _loadConditionRules() {
        let rows;
        try {
            rows = await this.App.Database.all(
                `SELECT condition_rule_id, protocol, endpoint_type_id, cluster_id, attribute_id,
                        comparison_operator, internal_value, threshold_value,
                        situation_key, mode_cid, enabled
                   FROM condition_rule`
            );
        } catch (e) {
            // Created by migration 0016. An empty rule set means no condition is
            // ever detected — the system reverts to health-only, which is what it
            // did before 0016 rather than anything newly broken.
            log(this.App, 'WARN', 'Severity',
                `condition_rule not available (${e.message}); no conditions will be detected`);
            this.CONDITION_RULES = {};
            return;
        }

        this.CONDITION_RULES = indexConditionRules(rows);

        // A rule naming a situation the policy has no row for would match at
        // runtime and then resolve to nothing — the same silent gap auditPolicy
        // catches from the other direction.
        const orphans = rows
            .filter(r => !this.POLICY[r.situation_key])
            .map(r => `rule ${r.condition_rule_id} -> ${r.situation_key}`);
        if (orphans.length) {
            log(this.App, 'ERROR', 'Severity',
                `${orphans.length} condition rule(s) name a situation with no policy row`, orphans);
        }

        log(this.App, 'INFO', 'Severity',
            `Loaded condition rules: ${rows.length} rows, ` +
            `${Object.keys(this.CONDITION_RULES).length} endpoint type(s)`);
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

    /**
     * Condition situations currently true for an endpoint, read from live
     * cluster state.
     *
     * Derived, never stored — see the note in shared/Severity.js. Reading state
     * through DeviceService here (rather than trusting whatever value triggered
     * the call) means a condition is true whenever the device SAYS it is true,
     * not only in the instant the report arrived: a re-check after a restart, or
     * from a different code path, gets the same answer.
     *
     * Async only because a MODE-SCOPED rule needs to know the active mode, which
     * lives in the database. That read is skipped entirely unless such a rule
     * exists for this endpoint type — no rule ships mode-scoped today, so this
     * runs without touching the DB on the attribute-change path.
     *
     * @param {string} endpoint_cid
     * @returns {Promise<string[]>}
     */
    async conditionsForEndpoint(endpoint_cid) {
        const Ep = this.App.DeviceService?.getEndpoint(endpoint_cid);
        if (!Ep) return [];

        const rules = this.CONDITION_RULES[Ep.endpoint_type_id];
        if (!rules?.length) return [];

        let mode_cid = null;
        if (rules.some(r => r.mode_cid && r.enabled !== 0)) {
            mode_cid = (await this.App.Mode?.getActiveMode())?.mode_cid ?? null;
        }

        return conditionSituations(
            this.CONDITION_RULES,
            { endpoint_type_id: Ep.endpoint_type_id, protocol: parseId(endpoint_cid).protocol },
            (cluster_id, attribute_id) =>
                this.App.DeviceService
                    .getCluster(`${endpoint_cid}.${cluster_id}`)
                    ?.getAttribute(attribute_id),
            mode_cid,
        );
    }
}
