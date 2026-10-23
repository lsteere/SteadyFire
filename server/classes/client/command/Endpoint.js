// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, argSchemaFor, actingPerson } from './_shared.js';
import { COMMANDS, ERRORS, CAP } from '../../../../shared/Shared.js';

// ============================================================================
// ENDPOINT HANDLERS — endpoint queries and cluster commands
// ============================================================================

export function endpointHandlers(app) {

    // ★★ device.control IS NOT "send anything". These two handlers take the
    // cluster, command and attribute from the caller, and every human role
    // holds device.control — so before this gate an ordinary account could
    // send SetCredential, OpenCommissioningWindow or RemoveFabric to a lock.
    // A person may send what the app's controls send (the catalog's
    // is_operable, migration 3064); anything else is the Device Control
    // console's, which is dev.tools. Refused before the device is touched.
    function requireOperable(user, operable, what) {
        if (operable || user?.caps?.has?.(CAP.DEV_TOOLS)) return;
        throw new CommandError(ERRORS.FORBIDDEN,
            `${what} is not a control — only a developer can send it, from Device Control`);
    }

    return {

        [COMMANDS.ENDPOINT_RENAME]: async (params, user) => {
            requireParams(params, ['endpoint_cid']);
            await app.Device.setServiceName(params.endpoint_cid, params.name);
            return { ok: true };
        },

        // ★★ THE OUTCOME IS SPREAD INTO THE ANSWER, and for a while it was not.
        // Both of these awaited the call and returned a hand-built object, so
        // every status the device layer produces — refused by a safety
        // interlock, suppressed, already in state — resolved at the client as an
        // unqualified success. A guard that works perfectly and says nothing is
        // indistinguishable from a dead button, and that is what the interlock
        // looked like from the day it shipped. The REST twin in PwaServer never
        // had the gap: it returns the status object as-is.
        //
        // Spread rather than replaced so the identifying fields the client keys
        // on stay where they were.
        [COMMANDS.CLUSTER_TOGGLE]: async (params, user) => {
            requireParams(params, ['cluster_cid', 'command']);
            const command = params.command;
            const value   = params.value ?? null;
            requireOperable(user, app.DeviceService.isOperableCommand(params.cluster_cid, command),
                `"${command}"`);
            const result  = await app.DeviceService.processClusterCommand(
                params.cluster_cid, command, value, 'client', { by: actingPerson(user) });
            return { cluster_cid: params.cluster_cid, command, ...result };
        },

        [COMMANDS.CLUSTER_SET_STATE]: async (params, user) => {
            requireParams(params, ['cluster_cid', 'attribute_id', 'value']);
            const { cluster_cid, attribute_id, value } = params;
            requireOperable(user, app.DeviceService.isOperableAttribute(cluster_cid, attribute_id),
                `Writing attribute ${attribute_id}`);
            // Resolves on the adapter ack; the state change is delivered separately
            // through the normal attribute-change broadcast.
            const result = await app.DeviceService.writeClusterAttribute(
                cluster_cid, attribute_id, value, 'client', { by: actingPerson(user) }
            );
            return { cluster_cid, attribute_id, ...result };
        },

        // ----------------------------------------------------------------
        // Dictionary-driven argument schema query
        // ----------------------------------------------------------------

        [COMMANDS.COMMAND_GET_ARG_SCHEMA]: async (params, user) => {
            requireParams(params, ['cluster_id', 'command_id', 'protocol']);

            const { cluster_id, command_id, protocol } = params;

            // Command name from in-memory dict
            const cmdEntry = app.Dictionaries?.CLUSTER_COMMAND_DICT
                ?.[protocol]?.[cluster_id]?.[command_id];
            const command_name = cmdEntry?.name ?? `Command ${command_id}`;

            // Argument rows come from the DB (not in memory) — see argSchemaFor.
            const args = await argSchemaFor(app, protocol, cluster_id, command_id);

            return {
                cluster_id:   parseInt(cluster_id),
                command_id:   parseInt(command_id),
                command_name,
                args,
            };
        },

    };
}
