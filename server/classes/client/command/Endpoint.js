// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams, _buildArgList } from './_shared.js';
import { COMMANDS } from '../../../../shared/Shared.js';
import { parseId } from '../../../../shared/cid.js';

// ============================================================================
// ENDPOINT HANDLERS — endpoint queries and cluster commands
// ============================================================================

export function endpointHandlers(app) {
    return {

        [COMMANDS.ENDPOINT_GET_ALL]: async (_params, _user) => {
            const allNodes     = app.DeviceService.getAllNodes();
            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allClusters  = app.DeviceService.getAllClusters();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const clusterDict  = app.Dictionaries?.CLUSTER_DICT;
            const commandDict  = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const epTypeDict   = app.Dictionaries?.ENDPOINT_TYPE_DICT;

            // Pull each endpoint's service name (the single source of truth for
            // display labels) so the watch and routine editors can show the
            // best label without additional round trips.
            const svc_rows = await app.Database.all(
                `SELECT endpoint_cid, name FROM device_service`
            );
            const nameByEp = new Map(svc_rows.map(r => [r.endpoint_cid, r.name ?? null]));
//            const EXCLUDED     = new Set(['ArmFailSafe', 'CommissioningComplete', 'SetRegulatoryConfig']);

            // Pre-compute per-node derived values to avoid recomputing per endpoint
            const nodeData = {};
            for (const [node_cid, node] of Object.entries(allNodes)) {
                const has_commands = Object.values(allEndpoints)
                    .filter(ep => ep.endpoint_cid.startsWith(node_cid + '.')
                        && !app.Dictionaries?.isNodeEndpointType(ep.protocol, ep.endpoint_type_id))
                    .some(ep => Object.values(allClusters)
                        .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.'))
                        .some(cl =>
                            Object.values(commandDict?.[node.protocol]?.[cl.cluster_id] ?? {})
                                .some(c => c.direction === 'client' && !c.is_provisional && !c.suppress_routine)
  //                              .some(c => c.direction === 'client' && !c.is_provisional && !EXCLUDED.has(c.name) && !c.suppress_routine)
                            || cl.getAttributeIds().some(attr_id => {
                                const ad = attrDict?.[node.protocol]?.[cl.cluster_id]?.[attr_id];
                                return ad?.is_writable === 1 && !ad?.suppress_routine;
                            })
                        )
                    );
                nodeData[node_cid] = {
                    status:       node.status,
                    is_bridge:    node.is_bridge,
                    protocol:     node.protocol,
                    wifi_rssi:    app.DeviceService.getWifiRssi(node_cid, node.protocol),
                    has_commands,
                };
            }

            const endpoints = Object.values(allEndpoints).map(ep => {
                const node_cid = `${ep.fabric_cid}.${ep.node_id}`;
                const nd       = nodeData[node_cid] ?? {};

                const primary_attrs = app.Device.buildPrimaryAttrs(ep, allClusters, attrDict);

                const has_watch_attrs = app.Device.hasWatchAttrs(ep, allClusters, attrDict);

                return {
                    endpoint_cid:           ep.endpoint_cid,
                    node_cid,
                    endpoint_id:            ep.endpoint_id,
                    endpoint_type_id:       ep.endpoint_type_id       ?? null,
                    endpoint_type_name:     ep.endpoint_type_name     ?? null,
                    endpoint_type_category: ep.endpoint_type_category ?? null,
                    name:                   nameByEp.get(ep.endpoint_cid) ?? null,
                    icon_name:              epTypeDict?.[ep.protocol]?.[ep.endpoint_type_id]?.name ?? null,
                    protocol:               ep.protocol,
                    status:                 nd.status                 ?? 2,
                    wifi_rssi:              nd.wifi_rssi              ?? null,
                    has_commands:           nd.has_commands           ?? false,
                    has_watch_attrs,
                    primary_attrs,
                };
            });

            return { endpoints };
        },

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
            const result  = await app.DeviceService.processClusterCommand(
                params.cluster_cid, command, value, 'client');
            return { cluster_cid: params.cluster_cid, command, ...result };
        },

        [COMMANDS.CLUSTER_SET_STATE]: async (params, user) => {
            requireParams(params, ['cluster_cid', 'attribute_id', 'value']);
            const { cluster_cid, attribute_id, value } = params;
            // Resolves on the adapter ack; the state change is delivered separately
            // through the normal attribute-change broadcast.
            const result = await app.DeviceService.writeClusterAttribute(
                cluster_cid, attribute_id, value, 'client'
            );
            return { cluster_cid, attribute_id, ...result };
        },

        // ----------------------------------------------------------------
        // Dictionary-driven command and argument schema queries
        // ----------------------------------------------------------------

        [COMMANDS.COMMAND_GET_COMMANDS]: async (params, user) => {
            requireParams(params, ['cluster_id', 'protocol']);

            const { cluster_id, protocol, cluster_cid } = params;

            // With a cluster_cid there is a real device to ask, so this answers
            // what THAT cluster accepts. Without one there is no instance and no
            // FeatureMap, so it can only answer what the cluster TYPE defines —
            // a weaker question, and feature-gated commands are dropped because
            // nothing can confirm the feature is present.
            const dictCmds = cluster_cid
                ? app.DeviceService.eligibleCommands(cluster_cid)
                : Object.values(app.Dictionaries?.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {})
                    .filter(c => c.direction === 'client' && !c.is_provisional && c.required_feature == null)
                    .sort((a, b) => a.command_id - b.command_id);

            const commands = dictCmds
                .filter(c => !c.suppress_routine)
                .map(c => ({
                    command_id:  c.command_id,
                    system_name: c.name,
                    description: c.description ?? null,
                }));

            return { commands };
        },

        // Returns all commandable clusters for an endpoint as a flat labeled list.
        // Eliminates the cluster picker step from the routine action editor.
        [COMMANDS.COMMAND_GET_ENDPOINT_COMMANDS]: async (params, user) => {
            requireParams(params, ['endpoint_cid']);

            const { endpoint_cid } = params;
            const { protocol }     = parseId(endpoint_cid);
            const clusterDict      = app.Dictionaries?.CLUSTER_DICT;
//            const EXCLUDED         = new Set(['ArmFailSafe', 'CommissioningComplete', 'SetRegulatoryConfig']);

            const allClusters = app.DeviceService.getAllClusters();
            const clusters    = Object.values(allClusters)
                .filter(cl => cl.cluster_cid.startsWith(endpoint_cid + '.'));

            const commands = [];
            for (const cl of clusters) {
                const clusterEntry   = clusterDict?.[protocol]?.[cl.cluster_id];
                const cluster_name   = clusterEntry?.name ?? null;
                const dictCmds       = app.DeviceService.eligibleCommands(cl.cluster_cid);
                for (const cmd of dictCmds) {
                    if (cmd.suppress_routine) continue;
                    commands.push({
                        cluster_cid:  cl.cluster_cid,
                        cluster_name,
                        command_id:   cmd.command_id,
                        command_name: cmd.name,
                        description:  cmd.description ?? null,
                    });
                }
            }

            commands.sort((a, b) => a.command_name.localeCompare(b.command_name));
            return { commands };
        },

        [COMMANDS.COMMAND_GET_ARG_SCHEMA]: async (params, user) => {
            requireParams(params, ['cluster_id', 'command_id', 'protocol']);

            const { cluster_id, command_id, protocol } = params;

            // Command name from in-memory dict
            const cmdEntry = app.Dictionaries?.CLUSTER_COMMAND_DICT
                ?.[protocol]?.[cluster_id]?.[command_id];
            const command_name = cmdEntry?.name ?? `Command ${command_id}`;

            // Argument rows from DB (not in memory)
            const arg_rows = await app.Database.all(
                `SELECT * FROM cluster_command_arg_dict
                 WHERE protocol = ? AND cluster_id = ? AND command_id = ?
                   AND direction = 'client'
                 ORDER BY argument_id`,
                [protocol, cluster_id, command_id]
            );

            const args = await _buildArgList(app, protocol, cluster_id, arg_rows);

            return {
                cluster_id:   parseInt(cluster_id),
                command_id:   parseInt(command_id),
                command_name,
                args,
            };
        },

    };
}
