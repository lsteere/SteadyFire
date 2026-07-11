import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, ERRORS, EVENTS } from '../../../../shared/Shared.js';
import { parseId } from '../../../../shared/cid.js';
import { buildUUID } from '../../../../shared/Utils.js';

// ============================================================================
// GROUP HANDLERS — cluster group management
// ============================================================================

export function groupHandlers(app) {
    return {

        [COMMANDS.GROUP_GET_ALL]: async (_params, user) => {
            const clusterDict  = app.Dictionaries?.CLUSTER_DICT;
            const commandDict  = app.Dictionaries?.CLUSTER_COMMAND_DICT;
            const allClusters  = app.DeviceService.getAllClusters();

            // Annotate each group with:
            //   has_commands         — any actionable client-direction command exists
            //                           on the group's cluster type (filters out sensor groups).
            //   cluster_system_name  — the cluster type the group's members share (e.g. 'OnOff',
            //                           'BooleanState'). Lets the watch editor decide whether
            //                           to offer Turn On / Turn Off as actions.
            const groups = Object.values(app.Group.getAllGroups()).map(g => {
                const has_commands = g.members.some(cluster_cid => {
                    const cl = allClusters[cluster_cid];
                    if (!cl) return false;
                    const { protocol } = parseId(cluster_cid);
                    const clusterEntry = clusterDict?.[protocol]?.[cl.cluster_id];
                    if (clusterEntry?.suppress_routine) return false;
                    const active_features = cl.active_features ?? [];
                    const dictCmds = Object.values(commandDict?.[protocol]?.[cl.cluster_id] ?? {});
                    return dictCmds.some(cmd =>
                        cmd.direction === 'client' &&
                        !cmd.is_provisional &&
                        !cmd.suppress_routine &&
                        (cmd.required_feature == null || active_features.includes(cmd.required_feature))
                    );
                });

                let cluster_system_name = null;
                const firstMember = g.members?.[0];
                if (firstMember) {
                    const { protocol, cluster_id } = parseId(firstMember);
                    cluster_system_name = clusterDict?.[protocol]?.[cluster_id]?.system_name ?? null;
                }

                return { ...g, has_commands, cluster_system_name };
            });

            return { groups };
        },

        [COMMANDS.GROUP_GET]: async (params, user) => {
            requireParams(params, ['cluster_group_cid']);
            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group) throw new CommandError(ERRORS.NOT_FOUND, `Group not found: ${params.cluster_group_cid}`);
            return { group };
        },

        [COMMANDS.GROUP_CREATE]: async (params, user) => {
            requireParams(params, ['name']);
            const cid   = buildUUID('Group');
            const group = await app.Group.createGroup(cid, params.name);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { group };
        },

        [COMMANDS.GROUP_UPDATE]: async (params, user) => {
            requireParams(params, ['cluster_group_cid', 'name']);
            const group = await app.Group.updateGroup(params.cluster_group_cid, {
                name: params.name,
            });
            // Name-only change — patch the synthetic device in place on clients.
            app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                device_cid: params.cluster_group_cid,
                name:       params.name,
            });
            return { group };
        },

        [COMMANDS.GROUP_DELETE]: async (params, user) => {
            requireParams(params, ['cluster_group_cid']);

            const cid   = params.cluster_group_cid;
            const force = params.force ?? true;

            // Probe pass (force:false) — report every trigger/routine that
            // references this group so the client can warn before deleting.
            // The group cid (Group.*) is globally unique, so matching target_cid
            // alone is sufficient.
            if (!force) {
                const triggerRows = await app.Database.all(
                    `SELECT DISTINCT t.trigger_cid, t.name
                     FROM trigger t
                     JOIN trigger_source ts ON ts.trigger_cid = t.trigger_cid
                     WHERE ts.target_cid = ?`,
                    [cid]
                );
                const routineRows = await app.Database.all(
                    `SELECT DISTINCT r.routine_cid, r.name
                     FROM routine r
                     JOIN routine_action ra ON ra.routine_cid = r.routine_cid
                     WHERE ra.target_cid = ?`,
                    [cid]
                );
                const triggers = triggerRows.map(r => ({ trigger_cid: r.trigger_cid, name: r.name }));
                const routines = routineRows.map(r => ({ routine_cid: r.routine_cid, name: r.name }));
                return {
                    confirm_required: triggers.length > 0 || routines.length > 0,
                    triggers,
                    routines,
                };
            }

            await app.Group.deleteGroup(cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { cluster_group_cid: cid };
        },

        [COMMANDS.GROUP_ADD_MEMBER]: async (params, user) => {
            requireParams(params, ['cluster_group_cid', 'cluster_cid']);

            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group) throw new CommandError(ERRORS.NOT_FOUND, `Group not found: ${params.cluster_group_cid}`);

            if (!app.DeviceService.getCluster(params.cluster_cid)) {
                throw new CommandError(ERRORS.NOT_FOUND, `Cluster not found: ${params.cluster_cid}`);
            }

            // Enforce homogeneity — all members must share the same cluster_id
            const new_cluster_id = parseId(params.cluster_cid).cluster_id;
            if (group.members.length > 0) {
                const existing_cluster_id = parseId(group.members[0]).cluster_id;
                if (new_cluster_id !== existing_cluster_id) {
                    throw new CommandError(ERRORS.INVALID_OPERATION,
                        `Cannot add cluster_id ${new_cluster_id} to a group with cluster_id ${existing_cluster_id} — all members must share the same cluster type`
                    );
                }
            }

            await app.Group.addMember(params.cluster_group_cid, params.cluster_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { group: app.Group.getGroup(params.cluster_group_cid) };
        },

        [COMMANDS.GROUP_REMOVE_MEMBER]: async (params, user) => {
            requireParams(params, ['cluster_group_cid', 'cluster_cid']);
            await app.Group.removeMember(params.cluster_group_cid, params.cluster_cid);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { group: app.Group.getGroup(params.cluster_group_cid) };
        },

        [COMMANDS.GROUP_REORDER_MEMBERS]: async (params, user) => {
            requireParams(params, ['cluster_group_cid', 'member_order']);

            const group = app.Group.getGroup(params.cluster_group_cid);
            if (!group) throw new CommandError(ERRORS.NOT_FOUND, `Group not found: ${params.cluster_group_cid}`);

            await app.Group.reorderMembers(params.cluster_group_cid, params.member_order);
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});
            return { group: app.Group.getGroup(params.cluster_group_cid) };
        },

        [COMMANDS.GROUP_GET_CANDIDATES]: async (params, user) => {
            const filter_cluster_id = params?.cluster_id ?? null;

            const allClusters  = app.DeviceService.getAllClusters();
            const allEndpoints = app.DeviceService.getAllEndpoints();
            const allNodes     = app.DeviceService.getAllNodes();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const epTypeDict   = app.Dictionaries?.ENDPOINT_TYPE_DICT;

            // endpoint_cid → service name lookup (the single source of truth for
            // display labels). Each endpoint — including each bridged child —
            // carries its own name in device_service.
            const deviceRows = await app.Database.all(
                `SELECT endpoint_cid, name FROM device_service`
            );
            const nameByEndpoint = new Map(deviceRows.map(r => [r.endpoint_cid, r.name]));

            const candidates = [];

            for (const [cluster_cid, cluster] of Object.entries(allClusters)) {
                const { protocol, cluster_id, endpoint_cid, node_cid, depth } = parseId(cluster_cid);
                if (depth < 5) continue;

                if (filter_cluster_id !== null && String(cluster_id) !== String(filter_cluster_id)) continue;

                // Only include clusters whose TYPE declares at least one triggerable
                // attribute. This is the same criterion used to determine trigger-capability
                // on endpoints, and it naturally covers both group-as-trigger-source and
                // group-as-action-target. Deliberately dictionary-driven — NOT derived from
                // the live attribute values — because an offline device (or one that hasn't
                // reported yet) has clusters with no stored values and must still be offered
                // as a candidate.
                const dict_attrs = attrDict?.[protocol]?.[cluster_id];
                const hasGroupableAttr = dict_attrs
                    ? Object.values(dict_attrs).some(a => !a.suppress_trigger)
                    : false;
                if (!hasGroupableAttr) continue;

                const endpoint = allEndpoints[endpoint_cid];
                const node     = allNodes[node_cid];

                // Only user-facing services can join a group. Root/utility endpoint
                // types (RootNode, PowerSource, OTA, BridgedNode) host housekeeping
                // clusters that would otherwise qualify through the dictionary.
                const ep_type = epTypeDict?.[protocol]?.[endpoint?.endpoint_type_id];
                if (ep_type?.class !== 'Simple') continue;

                const cluster_name = app.Dictionaries?.CLUSTER_DICT?.[protocol]?.[cluster_id]?.system_name ?? String(cluster_id);
                const device_name  = nameByEndpoint.get(endpoint_cid) || node?.product_name || node_cid;
                const service_name = endpoint?.endpoint_type_name || endpoint_cid;

                // Whether this cluster is the endpoint type's primary state cluster
                // (endpoint_type_dict.primary_cluster_id). Lets pickers for an
                // untyped (empty) group collapse a multi-cluster service to one row.
                const primary_cluster_id = ep_type?.primary_cluster_id;

                candidates.push({
                    cluster_cid,
                    cluster_id:  String(cluster_id),
                    cluster_name,
                    endpoint_cid,
                    service_name,
                    device_name,
                    is_primary:  primary_cluster_id != null && String(primary_cluster_id) === String(cluster_id),
                });
            }

            candidates.sort((a, b) => {
                const d = a.device_name.localeCompare(b.device_name);
                return d !== 0 ? d : a.service_name.localeCompare(b.service_name);
            });

            return { candidates };
        },

    };
}
