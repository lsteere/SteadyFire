// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DEVICE
// ============================================================================
// Manages the user-facing device table and its child device_service table.
//
// A "device" is the unit a user sees on the home screen. It maps to either:
//   - a single (non-bridge) node, with all of its non-root endpoints as services
//   - a bridge node itself, with the aggregator endpoint as its representative service
//   - one of a bridge's bridged-child endpoints, with that single endpoint as its service
//
// Responsibilities:
//   - Rebuild device/device_service rows for a node when it commissions or re-syncs
//     (preserving existing user_name / location_id by stable identity match)
//   - Cascade-delete devices and services when a node is removed
//   - Names and hardware identity of devices and services
//
// The SHAPE a client receives (DEVICE_GET_ALL and the single fetch) is
// App.DeviceProjection's — managers/DeviceProjection.js.
//
// Does NOT know about:
//   - Protocol-specific anything (read endpoint info from DeviceService)
//   - Routine execution or watch evaluation
//   - WebSocket transport
// ============================================================================

import { log, buildCid, customName, hardwareName, qualifyLabel, isEnabled, stripAutoName, endpointIdentity } from '../../../shared/Utils.js';
import { parseId, ENTITY, baseCid, isProtocolCid } from '../../../shared/cid.js';
import { EVENTS } from '../../../shared/Shared.js';
import { AutoName, ENDPOINT_ENTITY } from './AutoName.js';
import { CATALOG_NAME } from '../storage/Dictionaries.js';
import { sweepCidReferences } from '../storage/CidReferences.js';
import { REMOVED_HOW } from './RemovedNames.js';

export class Device {
    constructor(app) {
        this.App = app;
    }

    // ========================================================================
    // SYNC
    // ========================================================================

    /**
     * Rebuild the device and device_service rows for one node.
     * Existing user_name / location_id are preserved when a device's stable
     * identity (node-level for the bridge/non-bridge "self" device, or the
     * bridged-child endpoint_cid for each child device) matches.
     *
     * Must run after the node's endpoints are indexed in DeviceService and
     *
     * @param {Node} node
     */
    async syncNode(node) {
        const allEndpoints = this.App.DeviceService.getAllEndpoints();
        const endpoints    = Object.values(allEndpoints)
            .filter(ep => ep.endpoint_cid.startsWith(node.node_cid + '.'));

        // ----------------------------------------------------------------
        // Load existing device + device_service rows FIRST — needed so the
        // bridge's device_cid can be pre-resolved before child groupings are
        // built (child rows store the bridge's device_cid as bridge_cid).
        // ----------------------------------------------------------------
        const existing_rows = await this.App.Database.all(
            `SELECT d.device_cid, d.serial_number, d.location_id, d.bridge_cid,
                    ds.endpoint_cid
             FROM device d
             LEFT JOIN device_service ds ON ds.device_cid = d.device_cid
             WHERE d.node_cid = ?`,
            [node.node_cid]
        );

        let nodeLevelDevice = null;            // the bridge_cid IS NULL device for this node
        const childByEndpoint = new Map();     // endpoint_cid   → device row (fallback identity)
        const childBySerial   = new Map();     // serial_number  → device row (stable hardware identity)
        const allExistingByCid = new Map();    // device_cid -> { location_id }

        for (const row of existing_rows) {
            allExistingByCid.set(row.device_cid, { location_id: row.location_id });
            if (row.bridge_cid == null) {
                nodeLevelDevice = nodeLevelDevice ?? { device_cid: row.device_cid };
            } else if (row.endpoint_cid && !childByEndpoint.has(row.endpoint_cid)) {
                const entry = { device_cid: row.device_cid };
                childByEndpoint.set(row.endpoint_cid, entry);
                if (row.serial_number) childBySerial.set(row.serial_number, entry);
            }
        }

        // Pre-resolve the bridge's device_cid so child groupings can reference
        // it even when the bridge is new and not yet in the DB.
        let bridge_device_cid = null;
        if (node.is_bridge) {
            bridge_device_cid = nodeLevelDevice?.device_cid ?? buildCid(ENTITY.DEVICE);
        }

        // ----------------------------------------------------------------
        // Determine the new device groupings for this node.
        // Each grouping becomes one row in `device` plus N device_service rows.
        // `key` is the stable identity used to preserve user_name / location_id
        // across re-syncs:
        //   'node:<node_cid>'        — the node-level device (non-bridge node, or
        //                              the bridge node's representative device)
        //   'ep:<endpoint_cid>'      — a single bridged-child endpoint as its own device
        // `device_cid_override`      — forces a specific UUID on new bridge rows so the
        //                              pre-resolved bridge_device_cid stays consistent.
        // ----------------------------------------------------------------
        const groupings = [];

        // Root/administrative endpoints never become services, on any protocol.
        const Dict = this.App.Dictionaries;

        if (node.is_bridge) {
            const aggregatorTypeId = Dict?.endpointTypeId(node.protocol, CATALOG_NAME.AGGREGATOR) ?? null;
            const aggregator = aggregatorTypeId != null
                ? endpoints.find(ep => ep.endpoint_type_id === aggregatorTypeId)
                : null;

            if (aggregator) {
                groupings.push({
                    key:                `node:${node.node_cid}`,
                    device_cid_override: bridge_device_cid,
                    bridge_cid:         null,
                    endpoint_cids:      [aggregator.endpoint_cid],
                });
            }

            for (const ep of endpoints) {
                if (Dict?.isNodeEndpointType(node.protocol, ep.endpoint_type_id)) continue;
                if (aggregator && ep.endpoint_cid === aggregator.endpoint_cid) continue;
                groupings.push({
                    key:          `ep:${ep.endpoint_cid}`,
                    bridge_cid:   bridge_device_cid,
                    endpoint_cids: [ep.endpoint_cid],
                });
            }
        } else {
            const serviceEps = endpoints.filter(ep => !Dict?.isNodeEndpointType(node.protocol, ep.endpoint_type_id));
            if (serviceEps.length > 0) {
                groupings.push({
                    key:          `node:${node.node_cid}`,
                    bridge_cid:   null,
                    endpoint_cids: serviceEps.map(ep => ep.endpoint_cid),
                });
            }
        }

        // ----------------------------------------------------------------
        // Sort bridge-child groupings by endpoint_id so numbering is stable
        // and predictable ("Contact Sensor 1" is always the lowest endpoint_id).
        // The node-level device (key starts with 'node:') always sorts first.
        // ----------------------------------------------------------------
        groupings.sort((a, b) => {
            const a_is_node = a.key.startsWith('node:');
            const b_is_node = b.key.startsWith('node:');
            if (a_is_node && b_is_node) return 0;
            if (a_is_node) return -1;
            if (b_is_node) return  1;
            const ep_a = this.App.DeviceService.getEndpoint(a.endpoint_cids[0]);
            const ep_b = this.App.DeviceService.getEndpoint(b.endpoint_cids[0]);
            return (ep_a?.endpoint_id ?? 0) - (ep_b?.endpoint_id ?? 0);
        });

        // ----------------------------------------------------------------
        // Pre-compute each grouping's serial number (used for stable device
        // identity across bridge endpoint reshuffling). No name is derived here:
        // a new row is inserted with a NULL name, which reads as auto, and
        // AutoName fills it in from the sweep scheduled at the end of this
        // method. Deriving inline would name a service from an index this very
        // method is in the middle of rebuilding.
        // ----------------------------------------------------------------
        for (const g of groupings) {
            if (g.key.startsWith('ep:')) {
                // A bridged child's serial is on its own endpoint, not the node —
                // the adapter knows where (see hardwareIdentity).
                g.serial_number = this.hardwareIdentity(g.endpoint_cids[0])?.serial_number || null;
            } else {
                g.serial_number = null;
            }
        }

        // ----------------------------------------------------------------
        // Upsert each grouping. Preserves device_cid / user_name / location_id
        // when an existing row matches by stable identity.
        // ----------------------------------------------------------------
        const keptDeviceCids = new Set();

        // Set by either delete path below — a service that disappeared, or a whole
        // device that lost its grouping. It is what decides whether the reference
        // sweep at the end of this method runs at all; see the note there.
        let destroyed = false;

        for (const g of groupings) {
            let existing = null;
            if (g.key.startsWith('node:')) {
                existing = nodeLevelDevice;
            } else {
                // Serial-first: stable across bridge endpoint reshuffling.
                // Falls back to endpoint_cid for bridges that don't report SerialNumber.
                existing = (g.serial_number ? childBySerial.get(g.serial_number) : null)
                    ?? childByEndpoint.get(g.endpoint_cids[0]);
            }

            const is_bridge = (g.key.startsWith('node:') && node.is_bridge) ? 1 : 0;

            let device_cid;
            if (existing) {
                device_cid = existing.device_cid;
                await this.App.Database.run(
                    `UPDATE device SET bridge_cid = ?, is_bridge = ?, serial_number = ? WHERE device_cid = ?`,
                    [g.bridge_cid, is_bridge, g.serial_number ?? null, device_cid]
                );
            } else {
                device_cid = g.device_cid_override ?? buildCid(ENTITY.DEVICE);
                await this.App.Database.run(
                    `INSERT INTO device (device_cid, serial_number, location_id, node_cid, bridge_cid, is_bridge)
                     VALUES (?, ?, NULL, ?, ?, ?)`,
                    [device_cid, g.serial_number ?? null, node.node_cid, g.bridge_cid, is_bridge]
                );
            }

            keptDeviceCids.add(device_cid);

            // Sync this device's services incrementally: update existing endpoints,
            // insert new ones, delete endpoints that disappeared. User data
            // (name, service_image) is preserved automatically in UPDATE.
            //
            // ★ THE ORDER IS THE CATALOG'S, rewritten on every pass. The first
            // service is the device's picture and its page's first tab, and a
            // manufacturer's endpoint numbers put a motion sensor's light level
            // ahead of its motion — so the type's service_rank decides, and the
            // endpoint number only breaks ties. Nothing sets a hand order today;
            // one would need its own marker so this pass leaves it alone.
            //
            // A service about to vanish is named first, while its row can still
            // say what it was called — and here rather than beside its DELETE,
            // because RemovedNames cannot be called inside the transaction.
            const listed = new Set(g.endpoint_cids);
            const leaving = (await this.App.Database.all(
                `SELECT endpoint_cid FROM device_service WHERE device_cid = ?`, [device_cid]
            )).map(r => r.endpoint_cid).filter(ep_cid => !listed.has(ep_cid));
            await this.App.RemovedNames.record(leaving, REMOVED_HOW.MISSING);

            await this.App.Database.transaction(async (tx) => {
                const rankOf = (ep_cid) => this.App.Dictionaries.serviceRank(parseId(ep_cid).protocol,
                    this.App.DeviceService.getEndpoint(ep_cid)?.endpoint_type_id);
                const sorted_ep_cids = [...g.endpoint_cids].sort((a, b) => {
                    const ea = this.App.DeviceService.getEndpoint(a);
                    const eb = this.App.DeviceService.getEndpoint(b);
                    return (rankOf(a) - rankOf(b))
                        || ((ea?.endpoint_id ?? 0) - (eb?.endpoint_id ?? 0));
                });

                // Load existing services for this device
                const existing = await tx.all(
                    `SELECT endpoint_cid FROM device_service WHERE device_cid = ?`,
                    [device_cid]
                );
                const existingByEp = new Map(existing.map(r => [r.endpoint_cid, true]));

                // Update or insert each endpoint in the new sorted list
                for (const [index, ep_cid] of sorted_ep_cids.entries()) {
                    const ep = this.App.DeviceService.getEndpoint(ep_cid);
                    const sort = index + 1;

                    if (existingByEp.has(ep_cid)) {
                        // Existing endpoint — update sort and refresh the endpoint
                        // type (kept current in case firmware changes it); user
                        // columns (name, service_image) are preserved.
                        await tx.run(
                            `UPDATE device_service
                                SET sort = ?, endpoint_type_id = ?, endpoint_type_revision = ?
                              WHERE device_cid = ? AND endpoint_cid = ?`,
                            [sort, ep?.endpoint_type_id ?? null, ep?.endpoint_type_revision ?? null, device_cid, ep_cid]
                        );
                        existingByEp.delete(ep_cid);
                    } else {
                        // New endpoint — insert with defaults (NULL name and service_image).
                        // endpoint_type_id/revision persist here so an offline node can be
                        // re-indexed from device_service (replaces the old `endpoint` table).
                        await tx.run(
                            `INSERT INTO device_service
                                (device_cid, endpoint_cid, sort, name, service_image, endpoint_type_id, endpoint_type_revision)
                             VALUES (?, ?, ?, NULL, NULL, ?, ?)`,
                            [device_cid, ep_cid, sort, ep?.endpoint_type_id ?? null, ep?.endpoint_type_revision ?? null]
                        );
                    }
                }

                // Delete endpoints that disappeared.
                // removed-names: named above, as `leaving`, outside this transaction.
                for (const ep_cid of existingByEp.keys()) {
                    await tx.run(
                        `DELETE FROM device_service WHERE device_cid = ? AND endpoint_cid = ?`,
                        [device_cid, ep_cid]
                    );
                    destroyed = true;
                }
            });
        }

        // ----------------------------------------------------------------
        // Delete any devices for this node that no longer have a grouping
        // (e.g. a bridged child endpoint that has disappeared).
        // ----------------------------------------------------------------
        for (const device_cid of allExistingByCid.keys()) {
            if (keptDeviceCids.has(device_cid)) continue;
            await this.App.RemovedNames.record(
                [device_cid, ...await this._endpointCidsOf([device_cid])], REMOVED_HOW.MISSING);
            await this.App.Database.run(
                `DELETE FROM device_service WHERE device_cid = ?`, [device_cid]
            );
            await this.App.Database.run(
                `DELETE FROM device WHERE device_cid = ?`, [device_cid]
            );
            log(this.App, 'INFO', 'Device', `Removed stale device ${device_cid} for node ${node.node_cid}`);
            destroyed = true;
        }

        // A service or a device just stopped existing while its NODE lived on,
        // so every row anywhere naming it is now aimed at nothing. This is the
        // only place that can notice: node removal sweeps in SyncService, but an
        // endpoint vanishing from a surviving node is invisible there.
        //
        // ⚠⚠ NO `tables` NARROWING. This asked for service_settings alone, which
        // read as thorough because that table is the one this rebuild never
        // rewrites — but the rule is not "clean the table I was thinking about",
        // it is the registry, and a hand-picked subset of the registry is the
        // exact pattern CID_REFERENCES exists to abolish. Everything else leaked:
        // deleting one annunciator off a multi-service node left its cid in
        // cluster_group_member, so a routine firing at that group reported a
        // member permanently "unavailable" — a situation that is supposed to be
        // transient and could never heal, because the service was gone for good
        // while the node it hung off was still online.
        //
        // ★ ONLY WHEN SOMETHING WAS ACTUALLY DESTROYED, which makes this cheaper
        // than the narrow version it replaces. A rebuild that changed nothing is
        // the overwhelmingly common case — once per node, every boot — and it now
        // sweeps not at all, where before it scanned a table per node to find
        // nothing. When an endpoint really does vanish the whole registry runs,
        // which measured at 102 queries / ~19ms against this server's database.
        if (destroyed) {
            await sweepCidReferences(this.App, {
                reason: `endpoint rebuild ${node.node_cid}`,
            });
        }

        // Name the services this rebuild created. Debounced, so a boot sync
        // across every node costs one pass, and deliberately AFTER the rows
        // exist rather than inline above — a service is named from the index,
        // and the index is what a sync is in the middle of rewriting.
        this.App.AutoName?.sweepSoon();
    }

    // ========================================================================
    // NAME — centralized read/write
    // ========================================================================
    // ★ A NAME FOR A PERSON IS cidName(). Not a read from here.
    //
    // A `getName({device_cid|endpoint_cid|node_cid})` and a `getServiceName()`
    // stood here and returned the bare `device_service.name` column, under a
    // header saying all server-side name reads MUST come through them. Both are
    // gone, and the header is why: the column is only half a name. Five services
    // on this server are called "Door Sensor", so a name without its location
    // identifies nothing, and every caller that wanted a name wanted a location
    // with it.
    //
    // The trap was that this read the code's own derived text back. It was right
    // only while the column stayed NULL — the caller's `|| endpoint_cid` fallback
    // fired and the cid got resolved properly downstream. Auto-naming filled the
    // column, the fallback stopped firing, and every alert on the server quietly
    // lost its location. A reader shaped like that will do it again, so it is not
    // here to reach for.
    //
    // What remains are the two reads a RESOLVER needs — a name a person actually
    // wrote, plus the location — feeding cidName, which is the one place a thing
    // becomes text for a human. Writes stay here; they are unaffected.

    /**
     * WHAT A PERSON CALLS THIS ENDPOINT — the name a human wrote (or none) plus
     * the location that qualifies it. The one read behind cidName, and the only
     * place the name→location join is spelled.
     *
     * ⚠ LOCATION IS A PROPERTY OF THE DEVICE, NOT THE NODE. This used to be
     * answered by Location.labelForNode, which took the node's representative
     * device (bridge_cid IS NULL) and gave its location to everything on that
     * node. One bridge here hosts four devices across three rooms, so every
     * bridged child was announced in the bridge's room — not a missing location,
     * a confidently wrong one. Keyed by endpoint_cid, that cannot happen.
     *
     * ⚠ customName, NOT the raw column. A service names itself now, and the
     * derived name is the bare type ("Door Sensor") — the very thing cidName is
     * about to work out for itself, only without the location. Reading it back
     * would make the resolver quote its own output. A name a PERSON wrote is a
     * fact the resolver cannot derive, so that one is worth reading, and it is
     * the only one this returns. Same rule Disableable already applies to its
     * inventory rows.
     *
     * ★ A KIT MEMBER IS NAMED THROUGH ITS KIT — the kit's name and location
     * (its own, else the member device's) before the member's own — so an
     * alert about the crawl-space humidity reads the way its card does.
     *
     * ★ The location is the FULL path (Location.pathOf) — every surface names a
     * location the same way, so an alert reads like the card it is about.
     *
     * @returns {Promise<{service_name: ?string, device_name: ?string, location: ?string,
     *                    kit_name: ?string}>}
     */
    async identityForEndpoint(endpoint_cid) {
        const row = await this.App.Database.get(
            `SELECT ds.name AS service_name, d.name AS device_name, d.location_id,
                    k.name AS kit_name, k.location_id AS kit_location_id
               FROM device_service ds
               JOIN device d          ON d.device_cid   = ds.device_cid
               LEFT JOIN kit_member km ON km.endpoint_cid = ds.endpoint_cid
               LEFT JOIN kit k        ON k.kit_cid      = km.kit_cid
              WHERE ds.endpoint_cid = ? LIMIT 1`,
            [endpoint_cid]
        );
        return {
            service_name: customName(row?.service_name),
            device_name:  customName(row?.device_name),
            location:     await this.App.Location.pathOf(
                              (row?.kit_name ? row?.kit_location_id : null) ?? row?.location_id),
            kit_name:     row?.kit_name ?? null,
        };
    }

    /**
     * The same answer for a NODE, whose name is its representative device's
     * (bridge_cid IS NULL — the device itself on a plain node, the bridge on a
     * bridge node). A node cid names a piece of hardware, and that is the device
     * a person sees when they look at it.
     *
     * @returns {Promise<{device_name: ?string, location: ?string}>}
     */
    async identityForNode(node_cid) {
        const row = await this.App.Database.get(
            `SELECT d.name AS device_name, d.location_id
               FROM device d
              WHERE d.node_cid = ? AND d.bridge_cid IS NULL LIMIT 1`,
            [node_cid]
        );
        return {
            device_name: customName(row?.device_name),
            location:    await this.App.Location.pathOf(row?.location_id),
        };
    }

    /**
     * A DEVICE cid's display name, qualified by location — what cidName answers
     * with for "Device.019f…", so a device_cid in a log line or an alert reads
     * like the card the person is looking at.
     *
     * The fallback is hardwareName, matching deviceLabel in the client and
     * the device deriver in AutoName: the three have to agree, or one record
     * gets described three ways. Null when nothing can name it — the caller
     * decides what an unnameable device is called (cidName leaves the cid alone
     * so scrubbing free text stays lossless; a NAME refuses to change — see
     * AutoName._label).
     */
    async labelForDevice(device_cid) {
        const Name_ = await this._deviceName('d.device_cid = ?', device_cid);
        return Name_?.name ? qualifyLabel(Name_.name, Name_.location) : null;
    }

    /**
     * The same label for a NODE — its representative device's (see
     * identityForNode) — read from the rows alone, for a node the device index
     * has not got. Null when nothing can name it.
     */
    async labelForNode(node_cid) {
        const Name_ = await this._deviceName('d.node_cid = ? AND d.bridge_cid IS NULL', node_cid);
        return Name_?.name ? qualifyLabel(Name_.name, Name_.location) : null;
    }

    /**
     * A SERVICE's label read from its rows alone, in the shape cidName gives an
     * indexed one — "Name (Location)", or "Kit (Location) - Name" for a kit
     * member. For a service the index no longer holds: one that just vanished
     * from its device, named by RemovedNames before its row goes. The stored
     * name is the derived one when nobody typed one (AutoName names services
     * by the same rule cidName derives with). Null when there is no name.
     */
    async labelForService(endpoint_cid) {
        const row = await this.App.Database.get(
            `SELECT name FROM device_service WHERE endpoint_cid = ?`, [endpoint_cid]);
        const name = stripAutoName(row?.name);
        if (!name) return null;
        const Identity = await this.identityForEndpoint(endpoint_cid);
        return Identity.kit_name
            ? `${qualifyLabel(Identity.kit_name, Identity.location)} - ${name}`
            : qualifyLabel(name, Identity.location);
    }

    /**
     * Name a node and everything on it in RemovedNames — before it goes.
     * NODE_REMOVE calls this before it unpairs, so the deletion is on record
     * ahead of any node-removed event the protocol sends back.
     *
     * @returns {Promise<string[]>} the node's device cids
     */
    async recordNodeRemoval(node_cid, how) {
        const rows = await this.App.Database.all(
            `SELECT device_cid FROM device WHERE node_cid = ?`, [node_cid]
        );
        const device_cids = rows.map(r => r.device_cid);
        await this.App.RemovedNames.record(
            [node_cid, ...device_cids, ...await this._endpointCidsOf(device_cids)], how);
        return device_cids;
    }

    // Every service cid on these devices.
    async _endpointCidsOf(device_cids) {
        if (device_cids.length === 0) return [];
        const rows = await this.App.Database.all(
            `SELECT endpoint_cid FROM device_service
              WHERE device_cid IN (${device_cids.map(() => '?').join(', ')})`, device_cids);
        return rows.map(r => r.endpoint_cid);
    }

    // A device's own name as its card shows it (see labelForDevice for the
    // fallback) and its location's full path, NOT joined. null when no row.
    async _deviceName(where, arg) {
        const row = await this.App.Database.get(
            `SELECT d.name, ${Device._SPEAKER_SQL}, d.location_id
               FROM device d
              WHERE ${where} LIMIT 1`,
            [arg]
        );
        if (!row) return null;
        return {
            // The stored derived name last: a device that has just left can no
            // longer say what it is, and that is when a notice has to name it.
            name:     customName(row.name) || hardwareName(this.hardwareIdentity(row.speaker_cid))
                      || stripAutoName(row.name) || null,
            location: await this.App.Location.pathOf(row.location_id),
        };
    }

    /**
     * The three names a message can quote — {device_name}, {service_name} and
     * {location} — each on its OWN, never qualified by another. What fired is a
     * service, a device, a kit or a calculated attribute; a part it does not
     * have is null, and the template renders it blank.
     *
     * Same precedence as cidName and the card: a name a person wrote, else the
     * derived one. ★ A kit member's service is its KIT (as its card shows), and
     * a calculated attribute is about whatever hosts it. The location is the
     * full path, as everywhere.
     *
     * @param {string} cid
     * @returns {Promise<{device_name: ?string, service_name: ?string, location: ?string}>}
     */
    async nameParts(cid) {
        const None_ = { device_name: null, service_name: null, location: null };
        if (!cid || typeof cid !== 'string') return None_;
        const bare = baseCid(cid);
        const { type_id, fabric_cid, node_cid, endpoint_cid, depth } = parseId(bare);

        if (type_id === ENTITY.CALC) {
            const host_cid = this.App.Calc?.hostOf(fabric_cid);
            return host_cid ? this.nameParts(host_cid) : None_;
        }
        if (type_id === ENTITY.KIT) {
            const row = await this.App.Database.get(
                `SELECT name, location_id FROM kit WHERE kit_cid = ? LIMIT 1`, [fabric_cid]);
            return { ...None_, service_name: row?.name ?? null,
                     location: await this.App.Location.pathOf(row?.location_id) };
        }
        if (type_id === ENTITY.DEVICE) {
            const Name_ = await this._deviceName('d.device_cid = ?', fabric_cid);
            return { ...None_, device_name: Name_?.name ?? null, location: Name_?.location ?? null };
        }
        if (!isProtocolCid(bare)) return None_;

        if (depth >= 4) {
            const Endpoint = this.App.DeviceService?.getEndpoint?.(endpoint_cid);
            const Identity = await this.identityForEndpoint(endpoint_cid);
            const Name_    = await this._deviceName(
                'd.device_cid = (SELECT device_cid FROM device_service WHERE endpoint_cid = ?)', endpoint_cid);
            return {
                device_name:  Name_?.name ?? null,
                service_name: Identity.kit_name || Identity.service_name
                              || (Endpoint ? endpointIdentity(this.App, Endpoint) : null),
                location:     Identity.location,
            };
        }
        if (depth === 3) {
            const Name_ = await this._deviceName('d.node_cid = ? AND d.bridge_cid IS NULL', node_cid);
            return { ...None_, device_name: Name_?.name ?? null, location: Name_?.location ?? null };
        }
        return None_;
    }

    /**
     * What a device's hardware says it is, by the cid that speaks for it — see
     * ProtocolAdapter.hardwareIdentity. null while its node is not known yet.
     *
     * ★ THE CID IS THE DEVICE'S ENDPOINT, NOT ITS NODE. A bridged child shares
     * its node with the bridge, so the node answers with the BRIDGE's identity;
     * only the child's endpoint can say what the child is. Every device row
     * reaches here through one of its services (or the node, for a device with
     * none) — `_SPEAKER_SQL` for a row read from the database, the pojo's own
     * services when building one.
     *
     * @param {?string} cid  endpoint_cid, or node_cid
     * @returns {?object}
     */
    hardwareIdentity(cid) {
        if (!cid) return null;
        return this.App.adapterFor(parseId(cid).protocol)?.hardwareIdentity?.(cid) ?? null;
    }

    /**
     * hardwareIdentity for a device row read by its cid (AutoName's deriver).
     *
     * @returns {Promise<?object>}
     */
    async hardwareIdentityOf(device_cid) {
        const row = await this.App.Database.get(
            `SELECT ${Device._SPEAKER_SQL} FROM device d WHERE d.device_cid = ?`, [device_cid]
        );
        return row ? this.hardwareIdentity(row.speaker_cid) : null;
    }

    // The cid that speaks for a `device d` row, as a SELECT column: its first
    // service's endpoint, else its node.
    // ⚠ "First" is the catalog's service_rank order (see the sync). A bridged
    // child built of several endpoints may carry its bridged identity on only
    // one of them; if a rank put another first, the identity read here would
    // fall back to the BRIDGE's. No such device is known yet.
    static _SPEAKER_SQL = `COALESCE(
        (SELECT ds.endpoint_cid FROM device_service ds
          WHERE ds.device_cid = d.device_cid ORDER BY ds.sort, ds.endpoint_cid LIMIT 1),
        d.node_cid) AS speaker_cid`;

    /**
     * Set a device's name — always on the device row, whatever its service count.
     *
     * ⚠ THIS USED TO FORK. A single-service device had no name of its own: the
     * device WAS its one service, so renaming it wrote device_service.name and
     * left device.name null. That fork is gone (see deviceLabel in the client and
     * productIdentity in shared/Utils.js). A device is named after its hardware
     * and a service after its type, at every service count, so there is one
     * writer and one row.
     *
     * Blank or "·"-marked hands the name back to the server, which derives it
     * from the node's vendor/product identity before this returns — mirroring
     * setServiceName, so the broadcast carries the text the row ACTUALLY ends up
     * with rather than the empty string that asked for it.
     *
     * @returns {Promise<?string>} the name the row now carries, marker and all
     */
    async setName(device_cid, name) {
        await this.App.Database.run(
            `UPDATE device SET name = ? WHERE device_cid = ?`,
            [AutoName.pending(name), device_cid]
        );
        const derived = await this.App.AutoName?.refresh(ENTITY.DEVICE, device_cid);

        const row = await this.App.Database.get(
            `SELECT name FROM device WHERE device_cid = ?`, [device_cid]
        );
        const final = derived?.name ?? row?.name ?? null;
        this.App.broadcastEvent?.(EVENTS.DEVICE_UPDATED, { device_cid, name: final });
        return final;
    }

    /**
     * Set a service's name. Broadcasts SERVICE_UPDATED for live UI patching.
     *
     * Blank or "·"-marked hands the name back to the server, which derives it
     * from the service's type before this returns — so the broadcast carries the
     * text the row ACTUALLY ends up with, not the empty string that asked for
     * it. Clearing the field is therefore a rename to the derived name, not to
     * nothing: a service always has a name now, and only the marker says whose.
     *
     * @returns {Promise<?string>} the name the row now carries, marker and all
     */
    async setServiceName(endpoint_cid, name) {
        await this.App.Database.run(
            `UPDATE device_service SET name = ? WHERE endpoint_cid = ?`,
            [AutoName.pending(name), endpoint_cid]
        );
        const derived = await this.App.AutoName?.refresh(ENDPOINT_ENTITY, endpoint_cid);

        const row = await this.App.Database.get(
            `SELECT device_cid, name FROM device_service WHERE endpoint_cid = ?`,
            [endpoint_cid]
        );
        const final = derived?.name ?? row?.name ?? null;
        if (row) {
            this.App.broadcastEvent?.(EVENTS.SERVICE_UPDATED, {
                device_cid: row.device_cid,
                endpoint_cid,
                name:       final,
            });
        }
        return final;
    }

    // ========================================================================
    // DELETE
    // ========================================================================

    /**
     * Cascade-delete every device and device_service row for a node.
     * Called from SyncService.removeNode() before the node row itself is deleted,
     * so the node is named here too — everything it takes with it, at once.
     *
     * @param {string} node_cid
     * @param {'deleted'|'missing'} how - see RemovedNames
     */
    async deleteByNode(node_cid, how) {
        const device_cids = await this.recordNodeRemoval(node_cid, how);

        for (const device_cid of device_cids) {
            await this.App.Database.run(
                `DELETE FROM device_service WHERE device_cid = ?`, [device_cid]
            );
        }
        await this.App.Database.run(
            `DELETE FROM device WHERE node_cid = ?`, [node_cid]
        );

        if (device_cids.length > 0) {
            log(this.App, 'INFO', 'Device', `Deleted ${device_cids.length} device(s) for node ${node_cid}`);
        }
    }
}
