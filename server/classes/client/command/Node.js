// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, _buildArgList, _liveAttrBounds, nodeLastSeen, discardsIfDeleted, actingPerson } from './_shared.js';
import { danglingIfDeleted } from '../../storage/CidReferences.js';
import { COMMANDS, ERRORS, EVENTS, LOG_EVENT, ORIGIN } from '../../../../shared/Shared.js';
import { GLOBAL_ATTRIBUTE } from '../../../../shared/GlobalAttributes.js';
import { log, cidName, personName } from '../../../../shared/Utils.js';
import { REMOVED_HOW } from '../../managers/RemovedNames.js';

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

        const adapter = app.adapterFor(node.protocol);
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

    // Resolve a node to the adapter that can share it with another app, or
    // refuse with a reason a person can act on. Shared by the four sharing
    // handlers, as firmwareAdapter is by the firmware ones.
    const shareAdapter = (node_cid) => {
        const node = app.DeviceService.getNode(node_cid);
        if (!node) {
            throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${node_cid}`);
        }
        const adapter = app.adapterFor(node.protocol);
        if (!adapter?.can_share_node) {
            throw new CommandError(ERRORS.INVALID_OPERATION,
                `${node.protocol} devices are shared from their maker's own app, not from here.`);
        }
        return { node, adapter };
    };

    // The adapter's own words say why a device could not be asked; they travel.
    const sharing = async (work) => {
        try {
            return await work();
        } catch (err) {
            throw new CommandError(ERRORS.COMMAND_FAILED, err.message);
        }
    };

    const recordShare = (node_cid, outcome, user, Details_ = {}) => {
        app.EventLog?.record({
            event_type:   LOG_EVENT.NODE_SHARE,
            source:       'client',
            initiated_by: ORIGIN.UI,
            target_cid:   node_cid,
            new_value:    outcome,
            metadata:     { by: actingPerson(user), ...Details_ },
        });
    };

    return {

        [COMMANDS.NODE_GET_DETAILS]: async (params, user) => {
            requireParams(params, ['node_cid']);

            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            const allEndpoints  = app.DeviceService.getAllEndpoints();
            const clusterDict   = app.Dictionaries?.CLUSTER_DICT;
            const commandDict   = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const attrDict      = app.Dictionaries?.ATTRIBUTE_DICT;
            const epTypeDict    = app.Dictionaries?.ENDPOINT_TYPE_DICT;
            const bitDict       = app.Dictionaries?.CLUSTER_BIT_DICT;
            // What the page leaves out is the protocol's to say (listsProperty).
            const adapter       = app.adapterFor(node.protocol);

            const endpoints = Object.values(allEndpoints)
                .filter(ep => ep.endpoint_cid.startsWith(node.node_cid + '.'))
                .sort((a, b) => a.endpoint_id - b.endpoint_id)
                .map(ep => {
                    const clusters = app.DeviceService.getClustersByEndpoint(ep.endpoint_cid)
                        .map(cl => {
                            const system_name = clusterDict?.[node.protocol]?.[cl.cluster_id]?.name ?? null;
                            const epAttrDict   = attrDict?.[node.protocol]?.[cl.cluster_id] ?? {};
                            const bitRows      = bitDict?.[`${node.protocol}_${cl.cluster_id}`] ?? [];
                            const attributes   = Array.from(cl.Attributes.entries())
                                .filter(([attribute_id]) => adapter?.listsProperty(cl.cluster_id, attribute_id) ?? true)
                                .sort((a, b) => a[0] - b[0])
                                .map(([attribute_id, value]) => {
                                    const ad = epAttrDict[attribute_id];
                                    let feature_names = null;
                                    if (attribute_id === GLOBAL_ATTRIBUTE.FEATURE_MAP && bitRows.length > 0) {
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
                const epClusters = app.DeviceService.getClustersByEndpoint(ep.endpoint_cid)
                    .filter(cl => cl.is_server);

                const clusters = [];

                for (const cl of epClusters) {
                    const cluster_id      = cl.cluster_id;

                    // ── Commands ──────────────────────────────────────────────
                    const eligibleCmds = app.DeviceService.eligibleCommands(cl.cluster_cid);

                    const commands = [];
                    for (const c of eligibleCmds) {
                        const args = await _buildArgList(app, protocol, cluster_id,
                            app.Dictionaries.commandArgs(protocol, cluster_id, c.command_id));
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
                                const valueRows = app.Dictionaries.getEnumValues(protocol, cluster_id, ad.type);
                                if (valueRows.length > 0) {
                                    options = valueRows.map(r => ({ value: r.item_id, label: r.name }));
                                    // Allow the protocol adapter to constrain options based on
                                    // live device capabilities (e.g. thermostat SystemMode).
                                    if (app.adapterFor(protocol)?.filterEnumOptions) {
                                        options = app.adapterFor(protocol).filterEnumOptions(cl, cluster_id, attribute_id, options);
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

            // Identity comes from the node TABLE, not the index. The index holds
            // what the adapter currently reports, and a node the adapter has
            // stopped listing is absent from it for good — _syncNodes re-hydrates
            // only the leftovers whose row still reads ONLINE, so from the second
            // sync after a device leaves the vendor account onwards it is indexed
            // nowhere. Asking the index alone made the devices that most need
            // removing the exact ones that answered "The device could not be
            // found", with no other way to retire them.
            await app.SyncService.ensureNodeIndexed(params.node_cid);

            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                // Nothing in the index AND no row to hydrate from — genuinely unknown.
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            const force   = params.force ?? true;
            const adapter = app.adapterFor(node.protocol);

            // Probe mode — return impacts without modifying anything
            if (!force) {
                // ★ Asked in the PROBE too, so a device its vendor still has is
                // refused before the confirm dialog rather than after it. Asking
                // changes nothing: the probe stays a read.
                if (adapter && !adapter.can_remove_node) {
                    _refuseUnlessGone(await _pairing(app, adapter, node, params.node_cid), node);
                }

                // Prefix: nothing aims at a node cid directly — every watch and
                // routine names a cluster or endpoint BELOW it.
                const { watches, routines } = await danglingIfDeleted(app, params.node_cid, true);

                // ★ The probe used to report only what SURVIVES. Watches and
                // routines are flagged dangling and can be re-pointed; the sweep
                // that follows removal DELETES everything below, and the user was
                // never told. That asymmetry is the whole reason Re-pair exists
                // — it is taken INSTEAD of Remove — so the one dialog standing
                // between the user and the loss has to name it.
                //
                // Prefix again, and through the registry: see discardsIfDeleted.
                const discards = await discardsIfDeleted(app, params.node_cid, true);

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
            // for a node_removed event from the adapter, which may not arrive
            // reliably. Event.js will handle the event if it does arrive — running
            // against already-deleted records is a harmless no-op.
            if (!adapter) {
                // A protocol that is not running cannot be asked anything, and
                // nothing will sync this device back while it stays that way —
                // so removing it is forgetting our records, the same as
                // ProtocolSwitch.forget does for all of them at once. If the
                // protocol is started again and still has it, it returns as new.
                if (app.ProtocolSwitch.downReason(node.protocol)) {
                    await app.Device.recordNodeRemoval(params.node_cid, REMOVED_HOW.DELETED);
                    await app.SyncService.removeNodeByCid(params.node_cid, REMOVED_HOW.DELETED);
                    app.broadcastEvent(EVENTS.DEVICE_REMOVED, { node_cid: params.node_cid });
                    return { node_cid: params.node_cid };
                }
                throw new CommandError(ERRORS.COMMAND_FAILED,
                    `No adapter registered for protocol: ${node.protocol}`);
            }

            const pairing = await _pairing(app, adapter, node, params.node_cid);

            // Refuse BEFORE touching the database. A protocol that doesn't own
            // pairing can't be unpaired from here, and deleting our records
            // anyway would not remove the device — the next sync rebuilds it
            // from the vendor account, so the user would watch a "deleted"
            // device come back and take its watches and routines with it.
            //
            // ★ That reasoning only holds while the vendor STILL HAS IT. Once it
            // does not, there is nothing to unpair and nothing to rebuild from,
            // and this refusal was sending the user to go and do the thing they
            // had already done — the only exit from a device that could be seen,
            // could not work, and could not be deleted. Removing it here is then
            // purely forgetting our own records, which is exactly what is wanted.
            //
            // A protocol that CAN unpair treats "could not ask" as still paired
            // and unpairs, as before.
            if (!adapter.can_remove_node) _refuseUnlessGone(pairing, node);

            // A person is removing it, so it is DELETED — on record before the
            // unpair, because the protocol's node-removed event can arrive while
            // that call is still out, and that path can only say 'missing'.
            await app.Device.recordNodeRemoval(params.node_cid, REMOVED_HOW.DELETED);

            if (pairing !== 'gone') {
                await adapter.removeNode(node.node_id);
            } else {
                log(app, 'INFO', 'NODE_REMOVE',
                    `${params.node_cid} is no longer on the ${node.protocol} fabric — ` +
                    `removing our records only (nothing to unpair)`);
            }

            await app.SyncService.removeNode(adapter, node.node_id, REMOVED_HOW.DELETED);
            app.broadcastEvent(EVENTS.DEVICE_REMOVED, { node_cid: params.node_cid });
            return { node_cid: params.node_cid };
        },

        // ====================================================================
        // RE-PAIR — design/Recommissioning_Design.md
        // ====================================================================

        // "Is this node one half of a re-pair?" Asked from either end: the
        // newcomer asks right after commissioning, the old device's page asks
        // whenever it is opened. Nothing is stored, so both get the same answer
        // and it stops being true on its own.
        [COMMANDS.NODE_REMAP_OFFER]: async (params) => {
            requireParams(params, ['node_cid']);
            return await app.Remap.offerFor(params.node_cid) ?? { direction: null };
        },

        // Perform the re-pair. Probe with force:false first, exactly as
        // NODE_REMOVE does — same convention, same dialog shape.
        //
        // ★ THE PAIR IS NEVER CHOSEN FROM A LIST. Both cids come from
        // NODE_REMAP_OFFER, which derived them from the unit's own identity —
        // that is what makes "the layout comes back identical" true, and every
        // shortcut this file takes rests on it.
        [COMMANDS.NODE_REMAP]: async (params) => {
            requireParams(params, ['old_node_cid', 'new_node_cid']);

            const OldNode = app.DeviceService.getNode(params.old_node_cid);
            const NewNode = app.DeviceService.getNode(params.new_node_cid);
            if (!OldNode) throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.old_node_cid}`);
            if (!NewNode) throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.new_node_cid}`);

            if (params.force !== true) {
                const touched = await app.Remap.describeTouched(params.new_node_cid);
                const moving  = await app.Remap.describeMoving(params.old_node_cid);

                return {
                    ok:         touched.can_remap,
                    can_remap:  touched.can_remap,
                    // What refuses the re-pair, and what it will CLEAR on the way
                    // — the second list is the one the confirm dialog must show,
                    // so nobody loses a favourite or a name they typed by surprise.
                    blocked_by: touched.blocked_by,
                    discards:   touched.discards,
                    moving,
                };
            }

            const result = await app.Remap.remap({
                old_node_cid: params.old_node_cid,
                new_node_cid: params.new_node_cid,
                reason:       'repair',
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
                ...app.Firmware.progressOf(node),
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
            app.Firmware.markStarted(params.node_cid, version);

            // Progress is READ, not pushed: the device reports it on cluster
            // attributes the adapter already indexes, so the client polls
            // NODE_GET_FIRMWARE rather than this growing an event of its own.
            // The first reading rides back here, so the card never guesses one.
            return { node_cid: params.node_cid, started: true, version,
                     live: app.Firmware.progressOf(node) };
        },

        // ====================================================================
        // SHARING — the same device in another app as well
        // ====================================================================
        // ★ The code goes back to the person who asked and nowhere else: not
        // the log, not the event log, not a broadcast (ProtocolAdapter).
        [COMMANDS.NODE_GET_SHARING]: async (params) => {
            requireParams(params, ['node_cid']);
            const { node, adapter } = shareAdapter(params.node_cid);
            return { node_cid: params.node_cid, ...await sharing(() => adapter.getSharing(node.node_id)) };
        },

        [COMMANDS.NODE_SHARE]: async (params, user) => {
            requireParams(params, ['node_cid']);
            const { node, adapter } = shareAdapter(params.node_cid);
            const Shared_ = await sharing(() => adapter.shareNode(node.node_id));
            log(app, 'INFO', 'NODE_SHARE',
                `${params.node_cid} opened to another app until ${Shared_.expires_at} by ${personName(user) ?? 'unknown'}`);
            recordShare(params.node_cid, 'opened', user, { expires_at: Shared_.expires_at });
            return { node_cid: params.node_cid, code: Shared_.code, expires_at: Shared_.expires_at };
        },

        [COMMANDS.NODE_STOP_SHARING]: async (params, user) => {
            requireParams(params, ['node_cid']);
            const { node, adapter } = shareAdapter(params.node_cid);
            await sharing(() => adapter.stopSharing(node.node_id));
            log(app, 'INFO', 'NODE_STOP_SHARING',
                `${params.node_cid} closed to other apps by ${personName(user) ?? 'unknown'}`);
            recordShare(params.node_cid, 'stopped', user);
            return { node_cid: params.node_cid, stopped: true };
        },

        [COMMANDS.NODE_REMOVE_FROM_APP]: async (params, user) => {
            requireParams(params, ['node_cid', 'app_id']);
            const { node, adapter } = shareAdapter(params.node_cid);
            const { removed, ...Sharing_ } = await sharing(() => adapter.removeNodeFromApp(node.node_id, params.app_id));
            log(app, 'INFO', 'NODE_REMOVE_FROM_APP',
                `${params.node_cid} removed from ${removed.label ?? removed.maker ?? 'an unnamed app'} by ${personName(user) ?? 'unknown'}`);
            recordShare(params.node_cid, 'removed', user, { app: removed.label, maker: removed.maker });
            return { node_cid: params.node_cid, ...Sharing_ };
        },

        // ====================================================================
        // NETWORK MOVE — onto the network this server has chosen
        // ====================================================================
        // Resolves once the device is there — about two minutes for a sleepy
        // one, so the client waits NETWORK_MOVE_TIMEOUT_MS. A failure leaves it
        // where it was (the adapter's fail-safe), and the message says when.
        [COMMANDS.NODE_MOVE_NETWORK]: async (params, user) => {
            requireParams(params, ['node_cid']);
            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }
            const adapter = app.adapterFor(node.protocol);
            if (!adapter?.can_choose_network) {
                throw new CommandError(ERRORS.INVALID_OPERATION,
                    `${node.protocol} devices have no network to move between.`);
            }
            log(app, 'INFO', 'NODE_MOVE_NETWORK',
                `${params.node_cid} moved by ${personName(user) ?? 'unknown'}`);
            try {
                return await adapter.moveNodeNetwork(node.node_id);
            } catch (err) {
                throw new CommandError(ERRORS.COMMAND_FAILED, err.message);
            }
        },

        // ====================================================================
        // MESH PATH — the hops a mesh device's traffic takes to the server
        // ====================================================================
        // The latest walk's path, each end named. `refresh` walks the mesh now
        // instead — the same walk the poller takes, so it is recorded too. A
        // walk that fails still answers with the last path and says why:
        // `error`, or `no_radio` (the mesh's technology) when this server has no
        // radio in use to walk it with, which is not a fault.
        [COMMANDS.NODE_GET_MESH_PATH]: async (params) => {
            requireParams(params, ['node_cid']);
            const node = app.DeviceService.getNode(params.node_cid);
            if (!node) {
                throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${params.node_cid}`);
            }

            let error    = null;
            let no_radio = null;
            if (params.refresh) {
                try {
                    await app.DeviceService.walkMesh(node.protocol);
                } catch (err) {
                    const Adapter = app.adapterFor(node.protocol);
                    if (await Adapter.hasMeshRadio()) error = err.message;
                    else no_radio = Adapter.network_technology;
                }
            }

            const Signal = app.DeviceService.getMeshSignal(params.node_cid);
            const named  = async End => ({
                ...End, name: End.node_cid ? await cidName(app, End.node_cid) : null,
            });
            const path = [];
            for (const Hop of Signal?.path ?? []) {
                path.push({ ...Hop, from: await named(Hop.from), to: await named(Hop.to) });
            }
            return {
                node_cid:    params.node_cid,
                path,
                rssi:        Signal?.rssi ?? null,
                captured_at: Signal?.captured_at ?? null,
                error,
                no_radio,
            };
        },

    };
}

/**
 * Is the node STILL on its protocol's fabric: 'paired', 'gone', or 'unknown'.
 * getNodeInfo() is the adapter-agnostic answer — both adapters return null for
 * a node that is gone, and it is the same call syncNodeById uses to conclude one
 * has left — so this asks the vendor rather than trusting our cache.
 *
 * ⚠ 'unknown' IS NEVER 'gone', and that is the whole safety of it. Not being
 * able to ask is not evidence the node is gone: a disconnected transport, a
 * fabric mid-sync, or one rate-limited list call must never become a deletion
 * that takes the device's watches and group memberships with it. It is kept
 * apart from 'paired' only so the person is told the truth: "could not check",
 * not "remove it in the vendor's app" to someone who just did.
 *
 * @returns {Promise<'paired'|'gone'|'unknown'>}
 */
async function _pairing(app, Adapter, node, node_cid) {
    if (!Adapter.isConnected() || app.SyncService.isSyncingProtocol(node.protocol)) return 'unknown';
    try {
        return (await Adapter.getNodeInfo(node.node_id)) != null ? 'paired' : 'gone';
    } catch (error) {
        log(app, 'WARN', 'NODE_REMOVE', `Could not check whether ${node_cid} is still paired: ${error.message}`);
        return 'unknown';
    }
}

/**
 * For a protocol that pairs in its own account: only a device the vendor no
 * longer has can be removed here. While it still has it, deleting our records
 * would not remove the device — the next sync rebuilds it, and its watches and
 * routines come back pointing at nothing.
 *
 * @param {'paired'|'gone'|'unknown'} pairing
 */
function _refuseUnlessGone(pairing, node) {
    if (pairing === 'paired') {
        throw new CommandError(ERRORS.PAIRED_ELSEWHERE,
            `${node.protocol} devices are paired in the ${node.protocol} account, ` +
            `not here — remove it in the ${node.protocol} app instead.`);
    }
    if (pairing === 'unknown') {
        throw new CommandError(ERRORS.PAIRING_UNCHECKED,
            `Could not check with ${node.protocol} whether it still has this device — try again in a minute.`);
    }
}
