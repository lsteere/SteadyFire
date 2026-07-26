// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, EVENTS, ERRORS } from '../../../../shared/Shared.js';
import { log } from '../../../../shared/Utils.js';
import { IMPORTANCE, KIND, LEVEL, SITUATIONS } from '../../../../shared/Severity.js';

// ============================================================================
// SEVERITY HANDLERS — the severity matrix
// ============================================================================
// severity.policy.get is a PLAIN READ that every client makes at boot, not a
// dev-tools call. The server deliberately never stamps a severity level onto
// entity payloads — it sends facts (status, importance) and the client resolves
// them through shared/Severity.js — so a client without the matrix cannot
// colour anything at all.
//
// severity.policy.update is the dev-tools editor. It writes the changed cells
// and RELOADS App.Severity, so the "policy lives in memory after startup" rule
// holds: DB and memory move together and the hot path never re-queries. It then
// broadcasts so open clients refetch and re-render — no restart, which is the
// whole point of making severity data rather than code. Mirrors the Device
// Catalog and Security Policy editors.
//
// `kind` is NOT editable. It is functionally dependent on situation_key (it
// says whether a situation is about the system or about the world), it drives
// the glyph rather than the colour, and letting a user set it per-cell is the
// one edit that could make the same situation mean two different things.

export function severityHandlers(app) {

    // Snapshot the matrix as flat rows (shared by get and update's return value).
    async function readPolicy() {
        return await app.Database.all(
            `SELECT situation_key, importance, level, kind
               FROM severity_policy
              ORDER BY situation_key, importance`
        );
    }

    return {

        // --------------------------------------------------------------------
        // GET
        // --------------------------------------------------------------------
        [COMMANDS.SEVERITY_POLICY_GET]: async () => {
            return {
                policy: await readPolicy(),
                // The vocabularies the editor renders as its axes, sent with the
                // data so the client never hardcodes a second copy of either.
                situations:  Object.values(SITUATIONS),
                importances: Object.values(IMPORTANCE),
                // Condition rules ride along with the matrix because the client
                // needs both to colour a sensor that is currently in alarm, and
                // fetching them together means one boot round-trip and no window
                // where a client holds one without the other.
                condition_rules: await app.Database.all(
                    `SELECT endpoint_type_id, protocol, cluster_id, attribute_id,
                            comparison_operator, internal_value, threshold_value,
                            situation_key, mode_cid, enabled
                       FROM condition_rule WHERE enabled = 1`
                ).catch(() => []),
            };
        },

        // --------------------------------------------------------------------
        // UPDATE
        // --------------------------------------------------------------------
        [COMMANDS.SEVERITY_POLICY_UPDATE]: async (params) => {
            requireParams(params, ['cells']);

            const cells = Array.isArray(params.cells) ? params.cells : [];
            if (cells.length === 0) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'No cells to update');
            }

            const valid_situations = new Set(Object.values(SITUATIONS));
            const valid_importance = new Set(Object.values(IMPORTANCE));

            for (const cell of cells) {
                if (!valid_situations.has(cell.situation_key)) {
                    throw new CommandError(ERRORS.INVALID_REQUEST,
                        `Unknown situation: ${cell.situation_key}`);
                }
                if (!valid_importance.has(cell.importance)) {
                    throw new CommandError(ERRORS.INVALID_REQUEST,
                        `Unknown importance: ${cell.importance}`);
                }
                const level = Number(cell.level);
                if (!Number.isInteger(level) || level < LEVEL.NOMINAL || level > LEVEL.EMERGENCY) {
                    throw new CommandError(ERRORS.INVALID_REQUEST,
                        `Level must be ${LEVEL.NOMINAL}-${LEVEL.EMERGENCY}: ${cell.level}`);
                }
            }

            // Level 3 is reserved for 'condition' situations. Letting a health
            // situation reach emergency is what made the old system unreadable —
            // a misconfigured watch shouting as loudly as a flood — so the
            // ceiling is enforced here rather than left to the editor's UI.
            const existing = await readPolicy();
            const kindOf   = new Map(existing.map(r => [r.situation_key, r.kind]));
            for (const cell of cells) {
                if (Number(cell.level) === LEVEL.EMERGENCY &&
                    kindOf.get(cell.situation_key) !== KIND.CONDITION) {
                    throw new CommandError(ERRORS.INVALID_REQUEST,
                        `Level ${LEVEL.EMERGENCY} is reserved for condition situations; ` +
                        `${cell.situation_key} is ${kindOf.get(cell.situation_key)}`);
                }
            }

            for (const cell of cells) {
                await app.Database.run(
                    `UPDATE severity_policy SET level = ?
                      WHERE situation_key = ? AND importance = ?`,
                    [Number(cell.level), cell.situation_key, cell.importance]
                );
            }

            // DB and memory move together — the render path never re-queries.
            await app.Severity.load();

            log(app, 'INFO', 'Severity',
                `Severity policy updated: ${cells.length} cell(s)`);

            app.broadcastEvent(EVENTS.SEVERITY_POLICY_CHANGED, {});

            return { policy: await readPolicy() };
        },
    };
}
