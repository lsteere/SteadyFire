// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, _buildArgList, _liveAttrBounds, nodeLastSeen } from './_shared.js';
import { COMMANDS, ERRORS, EVENTS } from '../../../../shared/Shared.js';
import { CID_REFERENCES } from '../../storage/CidReferences.js';

// ============================================================================
// NODE HANDLERS — protocol-agnostic node management
// ============================================================================

export function nodeHandlers(app) {

    // Resolve a node to the adapter that can update its firmware, or refuse
    // with a reason a person can act on. Shared by all three handlers so the
    // three cannot drift into disagreeing about what "supported" means.
    //
    // `strict` false is for the cheap read, which must still answer for a
    // device whose protocol cannot update firmware — a progress poll on a
    // vendor-managed device should report "nothing running", not error.
    const firmwareAdapter = (node_cid, strict = true) => {
        const node = app.DeviceService.getNode(node_cid);
        if (!node) {
            throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${node_cid}`);
        }

        const adapter = app[node.protocol];
        if (!adapter) {
            throw new CommandError(ERRORS.COMMAND_FAILED,
                `No adapter registered for protocol: ${node.protocol}`);
        }

        if (strict && !adapter.can_update_firmware) {
            throw new CommandError(ERRORS.INVALID_OPERATION,
                `${node.protocol} devices get their firmware from the vendor — ` +
                `it cannot be updated from here.`);
        }

        return { node, adapter };
    };

    return {

        [COMMANDS.NODE_GET_ALL]: async (_params, _user) => {
            const allNodes     = app.DeviceService.getAllNodes();
            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allClusters  = app.DeviceService.getAllClusters();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const clusterDict  = app.Dictionaries?.CLUSTER_DICT;
            const commandDict  = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const epTypeDict   = app.Dictionaries?.ENDPOINT_TYPE_DICT;
//            const EXCLUDED     = new Set(['ArmFailSafe', 'CommissioningComplete', 'SetRegulatoryConfig']);

            const nodes = Object.values(allNodes).map(node => {
                const endpoints = Object.values(allEndpoints)
                    .filter(ep => ep.endpoint_cid.startsWith(node.node_cid + '.'))
                    .map(ep => {
                        // Collect primary attributes (attribute_id=0) for this endpoint's clusters.
                        // Skip the administrative root endpoint — not user-facing.
                        const primary_attrs = app.Dictionaries?.isNodeEndpointType(ep.protocol, ep.endpoint_type_id) ? [] : Object.values(allClusters)
                            .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.') && cl.hasAttribute(0))
                            .map(cl => ({
                                cluster_cid:   cl.cluster_cid,
                                cluster_id:    cl.cluster_id,
                                endpoint_id:   ep.endpoint_id,
                                system_name:   attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.name ?? null,
                                type:          attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.type  ?? null,
                                precision:     attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.precision ?? null,
                                value:         cl.getAttribute(0),
                                display_value: cl.getDisplayName(0) ?? String(cl.getAttribute(0) ?? ''),
                            }))
                            .filter(a => a.system_name !== null);

                        return {
                            endpoint_cid:           ep.endpoint_cid,
                            endpoint_id:            ep.endpoint_id,
                            endpoint_type_id:       ep.endpoint_type_id,
                            endpoint_type_revision: ep.endpoint_type_revision,
                            endpoint_type_name:     ep.endpoint_type_name,
                            endpoint_type_category: ep.endpoint_type_category,
                            primary_attrs,
                        };
                    });

                // Signal strength — resolved protocol-agnostically (cluster/attr
                // by name, any endpoint) rather than assuming Matter's cluster 54
                // on the root endpoint.
                const wifi_rssi = app.DeviceService.getWifiRssi(node.node_cid, node.protocol);

                const has_commands = Object.values(allEndpoints)
                    .filter(ep => ep.endpoint_cid.startsWith(node.node_cid + '.')
                        && !app.Dictionaries?.isNodeEndpointType(ep.protocol, ep.endpoint_type_id))
                    .some(ep => Object.values(allClusters)
                        .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.'))
                        .some(cl =>
                            Object.values(commandDict?.[node.protocol]?.[cl.cluster_id] ?? {})
                                .some(c => c.direction === 'client' && !c.is_provisional && !c.suppress_routine)
//                                .some(c => c.direction === 'client' && !c.is_provisional && !EXCLUDED.has(c.name) && !c.suppress_routine)
                            || cl.getAttributeIds().some(attr_id => {
                                const ad = attrDict?.[node.protocol]?.[cl.cluster_id]?.[attr_id];
                                return ad?.is_writable === 1 && !ad?.suppress_routine;
                            })
                        )
                    );

                return {
                    node_cid:     node.node_cid,
                    node_id:      node.node_id,
                    protocol:     node.protocol,
                    vendor_id:    node.vendor_id,
                    product_name: node.product_name,
                    status:       node.status,
                    is_bridge:    node.is_bridge,
                    wifi_rssi,
                    has_commands,
                    endpoints
                };
            });

            return { nodes, count: nodes.length };
        },

        [COMMANDS.NODE_GET]: async (params, user) => {
            requireParams(params, ['node_cid']);

            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allClusters  = app.DeviceService.getAllClusters();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;

            const endpoints = Object.values(allEndpoints)
                .filter(ep => ep.endpoint_cid.startsWith(node.node_cid + '.'))
                .map(ep => {
                    const primary_attrs = app.Dictionaries?.isNodeEndpointType(ep.protocol, ep.endpoint_type_id) ? [] : Object.values(allClusters)
                        .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.') && cl.hasAttribute(0))
                        .map(cl => ({
                            cluster_id:  cl.cluster_id,
                            system_name: attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.name ?? null,
                            type:        attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.type ?? null,
                            precision:   attrDict?.[ep.protocol]?.[cl.cluster_id]?.[0]?.precision ?? null,
                            value:       cl.getAttribute(0),
                            display_value: cl.getDisplayName(0) ?? String(cl.getAttribute(0) ?? ''),
                        }))
                        .filter(a => a.system_name !== null);

                    return {
                        endpoint_cid:           ep.endpoint_cid,
                        endpoint_id:            ep.endpoint_id,
                        endpoint_type_id:       ep.endpoint_type_id,
                        endpoint_type_revision: ep.endpoint_type_revision,
                        endpoint_type_name:     ep.endpoint_type_name,
                        endpoint_type_category: ep.endpoint_type_category,
                        primary_attrs,
                    };
                });

            return {
                node: {
                    node_cid:          node.node_cid,
                    node_id:           node.node_id,
                    protocol:          node.protocol,
                    fabric_id:         node.fabric_id,
                    vendor_name:       node.vendor_name,
                    product_name:      node.product_name,
                    status:            node.status,
                    is_bridge:         node.is_bridge,
                    date_commissioned: node.date_commissioned,
                    last_seen:         await nodeLastSeen(app, node.node_cid),
                    endpoints
                }
            };
        },

        [COMMANDS.NODE_GET_DETAILS]: async (params, user) => {
            requireParams(params, ['node_cid']);

            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            const allEndpoints  = app.DeviceService.getAllEndpoints();
            const allClusters   = app.DeviceService.getAllClusters();
            const clusterDict   = app.Dictionaries?.CLUSTER_DICT;
            const commandDict   = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const attrDict      = app.Dictionaries?.ATTRIBUTE_DICT;
            const epTypeDict    = app.Dictionaries?.ENDPOINT_TYPE_DICT;
            const bitDict       = app.Dictionaries?.CLUSTER_BIT_DICT;

            const endpoints = Object.values(allEndpoints)
                .filter(ep => ep.endpoint_cid.startsWith(node.node_cid + '.'))
                .sort((a, b) => a.endpoint_id - b.endpoint_id)
                .map(ep => {
                    const clusters = Object.values(allClusters)
                        .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.'))
                        .sort((a, b) => a.cluster_id - b.cluster_id)
                        .map(cl => {
                            const system_name = clusterDict?.[node.protocol]?.[cl.cluster_id]?.name ?? null;
                            const epAttrDict   = attrDict?.[node.protocol]?.[cl.cluster_id] ?? {};
                            const bitRows      = bitDict?.[`${node.protocol}_${cl.cluster_id}`] ?? [];
                            const attributes   = Array.from(cl.Attributes.entries())
                                .sort((a, b) => a[0] - b[0])
                                .map(([attribute_id, value]) => {
                                    const ad = epAttrDict[attribute_id];
                                    let feature_names = null;
                                    if (attribute_id === 65532 && bitRows.length > 0) {
                                        const mask = Number(value ?? 0);
                                        feature_names = bitRows
                                            .slice()
                                            .sort((a, b) => a.bit_position - b.bit_position)
                                            .map(row => ({
                                                name:   row.name,
                                                code:   row.code,
                                                active: (mask & (1 << row.bit_position)) !== 0,
                                            }));
                                    }
                                    return {
                                        attribute_id,
                                        system_name:   ad?.name ?? null,
                                        type:          ad?.type        ?? null,
                                        is_writable:   ad?.is_writable ?? null,
                                        value,
                                        display_name:  cl.getDisplayName(attribute_id) ?? null,
                                        feature_names,
                                    };
                                });
                            // ⚠ A NAME LOOKUP, NOT A CONTROL SURFACE — this is
                            // what the properties page resolves the ids inside
                            // AcceptedCommandList and GeneratedCommandList
                            // against, so it must NOT be narrowed to the
                            // eligible set the way every other command list is.
                            const acceptedIds = cl.getAcceptedCommandIds();
                            const commands = Object.values(commandDict?.[node.protocol]?.[cl.cluster_id] ?? {})
                                .filter(c => acceptedIds === null || acceptedIds.includes(c.command_id))
                                .sort((a, b) => a.command_id - b.command_id)
                                .map(c => ({ command_id: c.command_id, system_name: c.name }));
                            return {
                                cluster_cid: cl.cluster_cid,
                                cluster_id:  cl.cluster_id,
                                system_name,
                                revision:     cl.revision,
                                is_server:    cl.is_server,
                                attributes,
                                commands,
                            };
                        });

                    const epDictEntry = epTypeDict?.[node.protocol]?.[ep.endpoint_type_id];
                    return {
                        endpoint_cid:           ep.endpoint_cid,
                        endpoint_id:            ep.endpoint_id,
                        endpoint_type_id:       ep.endpoint_type_id,
                        endpoint_type_revision: ep.endpoint_type_revision,
                        endpoint_type_name:     ep.endpoint_type_name,
                        endpoint_type_category: ep.endpoint_type_category,
                        system_name:            epDictEntry?.name ?? null,
                        clusters,
                    };
                });

            return {
                node: {
                    node_cid:          node.node_cid,
                    node_id:           node.node_id,
                    protocol:          node.protocol,
                    fabric_id:         node.fabric_id,
                    vendor_id:         node.vendor_id,
                    vendor_name:       node.vendor_name,
                    product_name:      node.product_name,
                    product_id:        node.product_id,
                    serial_number:     node.serial_number,
                    date_commissioned: node.date_commissioned,
                    last_seen:         await nodeLastSeen(app, node.node_cid),
                    status:            node.status,
                    endpoints,
                }
            };
        },

        // Returns the control surface for a node: commands and writable attributes
        // grouped by endpoint → cluster. Used by the Device Control page.
        [COMMANDS.NODE_GET_CONTROL]: async (params, user) => {
            requireParams(params, ['node_cid']);

            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            const { protocol } = node;
            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allClusters  = app.DeviceService.getAllClusters();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const typeDefDict  = app.Dictionaries?.CLUSTER_TYPE_DEF_DICT;
            const clusterDict  = app.Dictionaries?.CLUSTER_DICT;

            const nodeEndpoints = Object.values(allEndpoints)
                .filter(ep => {
                    if (!ep.endpoint_cid.startsWith(node.node_cid + '.') || app.Dictionaries?.isNodeEndpointType(ep.protocol, ep.endpoint_type_id)) return false;
                    if (params.endpoint_cid) return ep.endpoint_cid === params.endpoint_cid;
                    return true;
                })
                .sort((a, b) => a.endpoint_id - b.endpoint_id);

            const services = [];

            for (const ep of nodeEndpoints) {
                const epClusters = Object.values(allClusters)
                    .filter(cl => cl.cluster_cid.startsWith(ep.endpoint_cid + '.') && cl.is_server)
                    .sort((a, b) => a.cluster_id - b.cluster_id);

                const clusters = [];

                for (const cl of epClusters) {
                    const cluster_id      = cl.cluster_id;

                    // ── Commands ──────────────────────────────────────────────
                    const eligibleCmds = app.DeviceService.eligibleCommands(cl.cluster_cid);

                    // Fetch all arg rows for this cluster in one query
                    const argRows = eligibleCmds.length > 0
                        ? await app.Database.all(
                            `SELECT * FROM cluster_command_arg_dict
                             WHERE protocol = ? AND cluster_id = ?
                               AND direction = 'client'
                             ORDER BY command_id, argument_id`,
                            [protocol, cluster_id]
                        )
                        : [];

                    const argsByCmd = {};
                    for (const row of argRows) {
                        if (!argsByCmd[row.command_id]) argsByCmd[row.command_id] = [];
                        argsByCmd[row.command_id].push(row);
                    }

                    const commands = [];
                    for (const c of eligibleCmds) {
                        const args = await _buildArgList(app, protocol, cluster_id, argsByCmd[c.command_id] || []);
                        // suppress_routine rides along for DISPLAY only. This page
                        // deliberately shows every command the device accepts —
                        // eligibleCommands does not apply the flag — so the flag has
                        // to be visible rather than acted on, otherwise a command
                        // that is hidden from the routine editor looks identical
                        // here to one that is offered.
                        commands.push({
                            command_id:       c.command_id,
                            system_name:      c.name,
                            suppress_routine: !!c.suppress_routine,
                            args,
                        });
                    }

                    // ── Writable attributes ───────────────────────────────────
                    const clusterAttrDict = attrDict?.[protocol]?.[cluster_id] ?? {};
                    const writableAttrEntries = Object.entries(clusterAttrDict)
                        .filter(([, ad]) => ad.is_writable === 1);

                    const writable_attrs = [];
                    for (const [attr_id_str, ad] of writableAttrEntries) {
                        const attribute_id  = parseInt(attr_id_str, 10);
                        if (!cl.hasAttribute(attribute_id)) continue;
                        const attribute_cid = `${cl.cluster_cid}.${attribute_id}`;
                        const currentValue  = cl.getAttribute(attribute_id) ?? null;

                        let options = null;
                        if (ad.type) {
                            const typeDef = typeDefDict?.[protocol]?.[cluster_id]?.[ad.type];
                            if (typeDef?.type_kind === 'enum') {
                                const valueRows = await app.Database.all(
                                    `SELECT item_id, name FROM cluster_type_value_dict
                                     WHERE protocol = ? AND cluster_id = ? AND type = ?
                                     ORDER BY item_id`,
                                    [protocol, cluster_id, ad.type]
                                );
                                if (valueRows.length > 0) {
                                    options = valueRows.map(r => ({ value: r.item_id, label: r.name }));
                                    // Allow the protocol adapter to constrain options based on
                                    // live device capabilities (e.g. thermostat SystemMode).
                                    if (app[protocol]?.filterEnumOptions) {
                                        options = app[protocol].filterEnumOptions(cl, cluster_id, attribute_id, options);
                                    }
                                }
                            }
                        }

                        // Live sibling attrs supply min/max (DB values are raw
                        // wire format and not useful here). Shared with the
                        // routine-parameter descriptor, which needs the same
                        // bounds to build the same control.
                        const { min: min_value, max: max_value } =
                            _liveAttrBounds(app, cl, protocol, cluster_id, attribute_id);

                        writable_attrs.push({
                            attribute_id,
                            attribute_cid,
                            system_name:  ad.name,
                            type:         ad.type ?? null,
                            precision:    ad.precision ?? null,
                            value:        currentValue,
                            // Logical on/off for mapped booleans (null = not a
                            // toggle). value is the resolved internal label
                            // ('On' / 'Open'), so it can't answer this itself.
                            is_active:    cl.getActiveState(attribute_id),
                            min_value,
                            max_value,
                            is_nullable:  !!ad.is_nullable,
                            options,
                        });
                    }

                    if (commands.length === 0 && writable_attrs.length === 0) continue;

                    clusters.push({
                        cluster_cid:  cl.cluster_cid,
                        cluster_id,
                        system_name: clusterDict?.[protocol]?.[cluster_id]?.name ?? null,
                        commands,
                        writable_attrs,
                    });
                }

                if (clusters.length === 0) continue;

                services.push({
                    endpoint_cid:       ep.endpoint_cid,
                    endpoint_id:        ep.endpoint_id,
                    endpoint_type_id:   ep.endpoint_type_id ?? null,
                    endpoint_type_name: ep.endpoint_type_name ?? null,
                    clusters,
                });
            }

            return {
                node_cid: node.node_cid,
                status:   node.status,
                services,
            };
        },

        [COMMANDS.NODE_REMOVE]: async (params, user) => {
            requireParams(params, ['node_cid']);

            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            const force = params.force ?? true;

            // Probe mode — return impacts without modifying anything
            if (!force) {
                const watchRows = await app.Database.all(
                    `SELECT DISTINCT t.watch_cid, t.name
                     FROM watch t
                     JOIN watch_source ts ON ts.watch_cid = t.watch_cid
                     WHERE ts.target_cid LIKE ?`,
                    [`${params.node_cid}.%`]
                );

                const routineRows = await app.Database.all(
                    `SELECT DISTINCT r.routine_cid, r.name
                     FROM routine r
                     JOIN routine_action ra ON ra.routine_cid = r.routine_cid
                     WHERE ra.target_cid LIKE ?`,
                    [`${params.node_cid}.%`]
                );

                const watches = watchRows.map(r => ({ watch_cid: r.watch_cid, name: r.name }));
                const routines = routineRows.map(r => ({ routine_cid: r.routine_cid, name: r.name }));

                // ★ The probe used to report only what SURVIVES. Watches and
                // routines are flagged dangling and can be re-pointed; the sweep
                // that follows removal DELETES everything below, and the user was
                // never told. That asymmetry is the whole reason Re-pair and
                // Replace exist — they are taken INSTEAD of Remove — so the one
                // dialog standing between the user and the loss has to name it.
                //
                // Counted through CID_REFERENCES rather than a hand-written list:
                // the previous hand list of this exact surface was stale on the
                // day it was written (it missed service_interlock).
                const discards = [];
                for (const Reference of CID_REFERENCES) {
                    if (Reference.policy !== 'delete' && Reference.policy !== 'null_out') continue;
                    if (Reference.table === 'device' || Reference.table === 'device_service') continue;
                    try {
                        const row = await app.Database.get(
                            `SELECT COUNT(*) AS n FROM ${Reference.table}
                              WHERE ${Reference.column} = ? OR ${Reference.column} LIKE ?`,
                            [params.node_cid, `${params.node_cid}.%`]);
                        if (row?.n > 0) discards.push({ table: Reference.table, count: row.n });
                    } catch { /* a table this database has not migrated yet */ }
                }

                // Offered as the alternative, not as advice: if this device's
                // identity already turned up on a live node, Remove is almost
                // certainly the wrong button.
                const offer = await app.Remap?.offerFor(params.node_cid) ?? null;

                return {
                    confirm_required: watches.length > 0 || routines.length > 0 || discards.length > 0,
                    watches,
                    routines,
                    discards,
                    superseded_by: offer?.direction === 'superseded'
                        ? { node_cid: offer.node_cid, name: offer.name }
                        : null,
                };
            }

            // Execute — remove from protocol adapter, clean up DB, and broadcast.
            // SyncService.removeNode() is called directly here rather than waiting
            // for a node_removed event from matterjs-server, which may not arrive
            // reliably. Event.js will handle the event if it does arrive — running
            // against already-deleted records is a harmless no-op.
            const adapter = app[node.protocol];
            if (!adapter) {
                throw new CommandError(ERRORS.COMMAND_FAILED,
                    `No adapter registered for protocol: ${node.protocol}`);
            }

            // Refuse BEFORE touching the database. A protocol that doesn't own
            // pairing can't be unpaired from here, and deleting our records
            // anyway would not remove the device — the next sync rebuilds it
            // from the vendor account, so the user would watch a "deleted"
            // device come back and take its watches and routines with it.
            if (!adapter.can_remove_node) {
                throw new CommandError(ERRORS.INVALID_OPERATION,
                    `${node.protocol} devices are paired in the ${node.protocol} account, ` +
                    `not here — remove it in the ${node.protocol} app instead.`);
            }

            await adapter.removeNode(node.node_id);
            await app.SyncService.removeNode(adapter, node.node_id);
            app.broadcastEvent(EVENTS.DEVICE_REMOVED, { node_cid: params.node_cid });
            return { node_cid: params.node_cid };
        },

        // ====================================================================
        // RE-PAIR AND REPLACE — design/Recommissioning_Design.md
        // ====================================================================

        // "Is this node one half of a re-pair?" Asked from either end: the
        // newcomer asks right after commissioning, the old device's page asks
        // whenever it is opened. Nothing is stored, so both get the same answer
        // and it stops being true on its own.
        [COMMANDS.NODE_REMAP_OFFER]: async (params) => {
            requireParams(params, ['node_cid']);
            return await app.Remap.offerFor(params.node_cid) ?? { direction: null };
        },

        // Which hardware could take this device's role over. Derived, like the
        // offer above, so it is re-asked rather than cached: a candidate stops
        // qualifying the moment anyone points anything at it.
        //
        // Node cids only — the client already holds the names, and deriving them
        // a second time here is how the two lists start disagreeing.
        [COMMANDS.NODE_REMAP_CANDIDATES]: async (params) => {
            requireParams(params, ['node_cid']);
            return { candidates: await app.Remap.listCandidates(params.node_cid) };
        },

        // Perform a re-pair or a replace. Probe with force:false first, exactly
        // as NODE_REMOVE does — same convention, same dialog shape.
        [COMMANDS.NODE_REMAP]: async (params) => {
            requireParams(params, ['old_node_cid', 'new_node_cid']);

            // ★ same_unit is REQUIRED and never inferred. It decides whether the
            // old node row is absorbed, whether its history moves, and whether
            // the old unit is unpaired from the fabric. Guessing it wrong either
            // strands a live device or merges two units' histories, and the one
            // thing that actually knows is the user's choice of button.
            if (typeof params.same_unit !== 'boolean') {
                throw new CommandError(ERRORS.INVALID_OPERATION,
                    'same_unit must be stated: true for a re-pair, false for a replace');
            }

            const OldNode = app.DeviceService.getNode(params.old_node_cid);
            const NewNode = app.DeviceService.getNode(params.new_node_cid);
            if (!OldNode) throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.old_node_cid}`);
            if (!NewNode) throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.new_node_cid}`);

            if (params.force !== true) {
                const touched   = await app.Remap.describeTouched(params.new_node_cid);
                // A re-pair is the same unit on the same firmware, so its layout
                // returns identical and the structure check would only ever say
                // yes. A replace is different hardware and this is its gate.
                const structure = params.same_unit
                    ? { ok: true, missing: [] }
                    : await app.Remap.checkStructure(params.old_node_cid, params.new_node_cid);

                const moving = await app.Remap.describeMoving(params.old_node_cid, params.same_unit);

                return {
                    ok: touched.can_swap && structure.ok,
                    can_swap:   touched.can_swap,
                    // What refuses the swap, and what it will CLEAR on the way —
                    // the second list is the one the confirm dialog must show, so
                    // nobody loses a favourite or a name they typed by surprise.
                    blocked_by: touched.blocked_by,
                    discards:   touched.discards,
                    missing:    structure.missing,
                    moving,
                };
            }

            const result = await app.Remap.remap({
                old_node_cid: params.old_node_cid,
                new_node_cid: params.new_node_cid,
                same_unit:    params.same_unit,
                reason:       params.same_unit ? 'repair' : 'replace',
            });

            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return {
                node_cid:       params.new_node_cid,
                moved:          Object.fromEntries(result.moved),
                // false means a ghost will appear at the next sync. The client
                // MUST say so — it is the user's only warning.
                fabric_removed: result.fabric_removed,
            };
        },

        // ====================================================================
        // FIRMWARE — the DEVICE's own, from its manufacturer
        // ====================================================================
        // Node-level, not service-level: one physical unit runs one firmware,
        // however many services it presents. Both resolve the node, find its
        // adapter and hand off — the protocol knows how firmware works here and
        // this layer only knows that some protocols do.
        //
        // CHECKING is not here. It is house-wide (SYSTEM_FIRMWARE_SWEEP) because
        // its answer has to reach App.Firmware's map to be shown or announced.


        // Cheap and local: what is installed, and is something running. Safe to
        // call on every page open, and safe to poll while an update runs — it
        // reads indexes we already hold and never touches the device.
        [COMMANDS.NODE_GET_FIRMWARE]: async (params) => {
            requireParams(params, ['node_cid']);
            const { node, adapter } = firmwareAdapter(params.node_cid, false);

            return {
                node_cid:  params.node_cid,
                supported: adapter.can_update_firmware,
                ...adapter.getFirmware(node.node_id),
            };
        },

        // Start the transfer. The version is REQUIRED and comes from the check
        // the user was shown, never from "whatever is newest now": between the
        // check and the tap a different image can land, and installing something
        // the user was never shown is not what they agreed to.
        [COMMANDS.NODE_UPDATE_FIRMWARE]: async (params) => {
            requireParams(params, ['node_cid', 'version']);
            const { node, adapter } = firmwareAdapter(params.node_cid);

            const version = Number(params.version);
            if (!Number.isFinite(version)) {
                throw new CommandError(ERRORS.INVALID_OPERATION,
                    `version must be a number: ${params.version}`);
            }

            // The adapter refuses an offline or already-updating device, with
            // text worth showing — let it travel rather than flattening it.
            await adapter.applyFirmwareUpdate(node.node_id, version);

            // Progress is READ, not pushed: the device reports it on cluster
            // attributes the adapter already indexes, so the client polls
            // NODE_GET_FIRMWARE rather than this growing an event of its own.
            return { node_cid: params.node_cid, started: true, version };
        },

    };
}
