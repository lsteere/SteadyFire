// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, EVENTS, ERRORS } from '../../../../shared/Shared.js';
import { log } from '../../../../shared/Utils.js';
import { LEVEL, RESPONSE, levelOfResponse } from '../../../../shared/Severity.js';

// ============================================================================
// SEVERITY HANDLERS — the SYSTEM half of the response settings
// ============================================================================
// severity.policy.get is a PLAIN READ every client makes at boot, not a
// dev-tools call. The server deliberately never stamps a severity level onto
// entity payloads — it sends facts (status, the chosen response) and the client
// resolves them through shared/Severity.js — so a client without these cannot
// colour a subsystem at all.
//
// ★ What these handlers serve changed in migration 0021. They used to ship a
// 24-cell matrix keyed [situation][importance]. They now ship one row per thing
// that can actually raise an alert — the four subsystems plus the server
// itself. The DEVICE half is not here: a device's response rides on its own
// payload (node.importance), because it is per-device and there is nothing to
// index.
//
// The command names are unchanged so every existing client subscription, event
// name and permission row keeps working; renaming them would be churn across
// the wire contract for no behavioural gain.

export function severityHandlers(app) {

    // Snapshot as flat rows (shared by get and update's return value).
    async function readSystem() {
        return await app.Database.all(
            `SELECT system_key, level FROM system_response ORDER BY system_key`
        );
    }

    return {

        // --------------------------------------------------------------------
        // GET
        // --------------------------------------------------------------------
        [COMMANDS.SEVERITY_POLICY_GET]: async () => {
            return {
                system:    await readSystem(),
                // The vocabulary the settings UI renders, sent with the data so
                // the client never hardcodes a second copy of it.
                responses: Object.values(RESPONSE),
                // Which subsystems can actually announce a transition. The UI
                // shows the rest with their control disabled and a reason,
                // rather than hiding a subsystem the user can see in the status
                // strip and leaving its absence unexplained.
                alerting:  app.Health?.constructor?.SUBSYSTEMS
                    ?.filter(s => s.alerting).map(s => s.key) ?? [],
            };
        },

        // --------------------------------------------------------------------
        // UPDATE
        // --------------------------------------------------------------------
        [COMMANDS.SEVERITY_POLICY_UPDATE]: async (params) => {
            requireParams(params, ['rows']);

            const rows = Array.isArray(params.rows) ? params.rows : [];
            if (rows.length === 0) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'No rows to update');
            }

            // Validate against what EXISTS rather than a hardcoded list: the
            // keys are declared by HealthMonitor.SUBSYSTEMS and seeded by the
            // migration, so the table is the authority on which are legal.
            const known = new Set((await readSystem()).map(r => r.system_key));

            for (const row of rows) {
                if (!known.has(row.system_key)) {
                    throw new CommandError(ERRORS.INVALID_REQUEST,
                        `Unknown system key: ${row.system_key}`);
                }
                // Accept either a response name or a raw level, and store the
                // level. The UI sends names because that is what the user
                // picked; storing the number keeps MAX rollup and the CHECK
                // constraint working without a join.
                const level = row.response != null
                    ? levelOfResponse(row.response)
                    : Number(row.level);
                if (!Number.isInteger(level) || level < LEVEL.NOMINAL || level > LEVEL.EMERGENCY) {
                    throw new CommandError(ERRORS.INVALID_REQUEST,
                        `Level must be ${LEVEL.NOMINAL}-${LEVEL.EMERGENCY}: ${row.response ?? row.level}`);
                }
                row._level = level;
            }

            for (const row of rows) {
                await app.Database.run(
                    `UPDATE system_response SET level = ? WHERE system_key = ?`,
                    [row._level, row.system_key]
                );
            }

            // DB and memory move together — the alert path never re-queries.
            await app.Severity.load();

            log(app, 'INFO', 'Severity',
                `System responses updated: ${rows.length} row(s)`);

            app.broadcastEvent(EVENTS.SEVERITY_POLICY_CHANGED, {});

            return { system: await readSystem() };
        },
    };
}
