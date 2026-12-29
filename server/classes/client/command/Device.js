// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, eventSubjectWhere, tidyEventWhere, warmEventFieldChoices, nodeOfflineSince } from './_shared.js';
// Beside buildServicePojo, which is the shape these columns exist to feed.
import { SERVICE_POJO_COLUMNS } from '../../managers/DeviceProjection.js';
import { referencesTo } from '../../storage/CidReferences.js';
import { COMMANDS, ERRORS, EVENTS, LOG_EVENT, formatPascalCase } from '../../../../shared/Shared.js';
import { parseId, isGroupCid, isProtocolCid } from '../../../../shared/cid.js';
import { CATALOG_NAME } from '../../storage/Dictionaries.js';
import { parseJsonObject, isEnabled, enabledFlag, isLevelAttribute } from '../../../../shared/Utils.js';
import { RESPONSE } from '../../../../shared/Severity.js';

// ============================================================================
// DEVICE HANDLERS — user-facing device list (one card per device)
// ============================================================================

// How far apart the two halves of one happening may land. A lock reports an
// unlock as an event AND as the LockState attribute it moved; measured at 3-5ms
// apart, either order — and a rating its reading (see EVENTS_GET). Wide enough that a device which answers its own state
// read a beat later still pairs, far short of the seconds between two real
// operations on the same door.
const ANNOTATION_WINDOW_MS = 5000;

/**
 * Fold each cluster event into the attribute change it explains.
 *
 * ★ ONE HAPPENING IS ONE ROW. A door being unlocked reaches us twice — as the
 * lock's own LockOperation event, carrying WHO and HOW, and as LockState going
 * Locked → Unlocked, carrying FROM and TO. Both are true, both are worth
 * keeping, and printing both tells the reader the door opened twice. The
 * attribute row survives because it is the one that reads as a sentence; the
 * event hands over the half it alone knows.
 *
 * The pairing rule is the adapter's `annotates` (which attribute this event
 * moved, and where to) plus proximity — nothing here knows what a lock is.
 *
 * ⚠ AN UNPAIRED EVENT KEEPS ITS OWN ROW. Unlocking an already-unlocked door
 * moves no attribute, and that is still someone opening the door.
 */
function foldAnnotatedEvents(events) {
    // Every (event, change) pairing inside the window, then claimed CLOSEST
    // FIRST. Nearest-wins globally rather than per event: two operations on the
    // same door seconds apart both sit inside each other's window, and taking
    // them in row order would let the first event claim the second one's change.
    const pairs = [];
    for (const ev of events) {
        if (ev.event_type !== LOG_EVENT.CLUSTER_EVENT || !ev.annotates) continue;
        for (const row of events) {
            if (row.event_type !== LOG_EVENT.ATTRIBUTE_CHANGE)    continue;
            if (row.attr_name !== ev.annotates.attribute)        continue;
            // Where the operation says the attribute landed, when it says.
            if (ev.annotates.value != null
                && String(row.new_value) !== ev.annotates.value)  continue;
            if (!row.target_cid?.startsWith(`${ev.target_cid}.`)) continue;
            const gap = Math.abs(Date.parse(row.timestamp) - Date.parse(ev.timestamp));
            if (gap <= ANNOTATION_WINDOW_MS) pairs.push({ ev, row, gap });
        }
    }
    pairs.sort((a, b) => a.gap - b.gap);

    const foldedEvents = new Set();
    const takenRows    = new Set();
    for (const { ev, row } of pairs) {
        if (foldedEvents.has(ev.event_id) || takenRows.has(row.event_id)) continue;
        foldedEvents.add(ev.event_id);
        takenRows.add(row.event_id);
        // display_value on the event row IS the actor — see the enrichment
        // below. On the attribute row that name is a THIRD thing beside the old
        // and new values, so it travels under its own name.
        row.actor        = ev.display_value;
        row.event_method = ev.event_method;
        // ⚠ THE CHAIN HANGS OFF THE EVENT, NOT THE ATTRIBUTE. A watch on a
        // cluster event parents its row to the EVENT's log id, and that half is
        // the one this fold drops — so the surviving row has to carry the id
        // forward or the whole "and then this ran" story disappears at exactly
        // the moment the two rows became one.
        (row.folded_event_ids ??= []).push(ev.event_id);
    }

    return events.filter(ev => {
        if (foldedEvents.has(ev.event_id)) return false;
        delete ev.annotates;                  // an internal pairing key, not wire data
        return true;
    });
}

export function deviceHandlers(app) {

    // ── The three things every DEVICE_UPDATE setting was writing out longhand ──
    //
    // DEVICE_UPDATE is a chain of independent "if the client sent this field,
    // store it" blocks, and five of them had hand-copied the same three steps:
    // refuse without an endpoint_cid, upsert the column, announce the change.
    // Only the VALIDATION and the SIDE EFFECTS differ between settings, so only
    // those stay written out below — which is also what a reader needs to see.
    // DEVICE_TOGGLE writes `enabled` through the same upsert, which is the sixth
    // copy and the reason this is a helper rather than a local tidy.
    //
    // ⚠ THE UPSERT IS THE ONE WORTH SHARING. Each copy spelled out its own
    // `ON CONFLICT(endpoint_cid) DO UPDATE SET col = excluded.col`, and the
    // two-column one had to spell it twice; getting that clause subtly wrong
    // fails as a setting that saves once and never changes again, which looks
    // like a UI bug rather than a SQL one.

    /** Refuse a per-service setting sent without the service to put it on. */
    const requireEndpoint = (params, setting) => {
        if (!params.endpoint_cid) {
            throw new CommandError(ERRORS.INVALID_REQUEST,
                `endpoint_cid is required to set ${setting}`);
        }
        return params.endpoint_cid;
    };

    /** Upsert one or more columns onto a service's settings row. */
    const writeServiceSettings = (endpoint_cid, values) => {
        const columns = Object.keys(values);
        return app.Database.run(
            `INSERT INTO service_settings (endpoint_cid, ${columns.join(', ')})
             VALUES (${['?', ...columns.map(() => '?')].join(', ')})
             ON CONFLICT(endpoint_cid) DO UPDATE SET
                 ${columns.map(c => `${c} = excluded.${c}`).join(', ')}`,
            [endpoint_cid, ...Object.values(values)]
        );
    };

    /** Tell every client what changed, always naming the device it happened on. */
    const announce = (params, payload) =>
        app.broadcastEvent(EVENTS.DEVICE_UPDATED, { device_cid: params.device_cid, ...payload });

    // Assemble a single device payload from a DB row (same shape as getAll).
    async function _assembleDevice(dev) {
        const service_rows = await app.Database.all(
            `SELECT ${SERVICE_POJO_COLUMNS}
              WHERE ds.device_cid = ? ORDER BY ds.sort`,
            [dev.device_cid]
        );

        // Order services primary-first (hero = services[0]) and identify the
        // primary, which supplies primary_endpoint_cid. It does NOT supply the
        // device's name — see the `name` key below. Shared rule with
        // DeviceProjection.getAll() so the list and single-device paths stay consistent.
        const { services: ordered_rows, primary } = app.DeviceProjection.orderServicesPrimaryFirst(service_rows);

        const node        = app.DeviceService.getNode(dev.node_cid);
        const allClusters = app.DeviceService.getAllClusters();
        const attrDict    = app.Dictionaries?.ATTRIBUTE_DICT;

        // importance is a persistent, admin-set node flag (not from protocol
        // sync) — the second operand of every severity lookup, inherited by
        // everything that references this device.
        // offline_since is the timestamp of the last offline transition, read
        // from the node_status event log. That log is now the ONLY source for
        // when a node was last heard from — the node.last_seen column was
        // dropped in migration 2068 because no writer ever gave it that
        // meaning; see nodeLastSeen() in _shared.js.
        const node_row    = await app.Database.get(
            `SELECT importance, date_commissioned, offline_acked_since, commission_acked_at, network_acked
               FROM node WHERE node_cid = ?`, [dev.node_cid]);
        const offline_since = (node?.status !== 1)
            ? await nodeOfflineSince(app, dev.node_cid)
            : null;

        // Shared builder — keeps this single-device shape identical to DeviceProjection.getAll().
        const services = ordered_rows.map(s => app.DeviceProjection.buildServicePojo(s, allClusters, attrDict));

        // Attach last_changed timestamp to each service (shared with DeviceProjection.getAll)
        const epCids = services.filter(s => s.endpoint_id > 0 && s.endpoint_cid).map(s => s.endpoint_cid);
        const { byEndpoint, byAttr } = await app.DeviceProjection.getLastChangedMap(epCids);
        const first_seen = node_row?.date_commissioned ?? null;
        for (const svc of services) {
            svc.last_changed = byEndpoint.get(svc.endpoint_cid) ?? null;
            // Node-level first-seen on every service — the card's fallback
            // timestamp source (same as DeviceProjection.getAll()).
            svc.date_commissioned = first_seen;
            app.DeviceProjection.stampPrimaryAttrTimestamps(svc.primary_attrs, byAttr);
        }

        // ★ ONE SHAPE, TWO GATHERERS. Everything above this line is the part that
        // legitimately differs from DeviceProjection.getAll() — this path queries for one
        // device where the list batches over every row. The SHAPE is not ours to
        // decide, and it used to be: six fields drifted between the two, and the
        // one that bit was a single-device refresh dropping is_new, which took a
        // freshly-commissioned device out of the home page's setup queue the
        // first time anybody renamed it.
        return app.DeviceProjection.buildDevicePojo({ dev, node, node_row, services, primary, offline_since });
    }

    return {

        [COMMANDS.DEVICE_GET_ALL]: async (_params, _user) => {
            const devices = app.DeviceProjection ? await app.DeviceProjection.getAll() : [];
            // Surface each group of services as a synthetic device so the client
            // renders it through the same card path as a multi-service device.
            const groups = app.Group ? Object.values(app.Group.getAllGroups()) : [];
            const groupDevices = groups.map(g => app.DeviceProjection.buildGroupDevice(g, devices));
            // Kits are likewise surfaced as synthetic devices (co-location viewports).
            const kits = app.Kit ? Object.values(app.Kit.getAllKits()) : [];
            const kitDevices = kits.map(k => app.DeviceProjection.buildKitDevice(k, devices));
            return { devices: [...devices, ...groupDevices, ...kitDevices] };
        },

        // Fetch a single device by device_cid or node_cid (+ optional ep_filter for bridge children).
        [COMMANDS.DEVICE_GET]: async (params, user) => {
            // A group of services is synthetic — assemble it from the live device list.
            if (params.device_cid && app.Group?.getGroup(params.device_cid)) {
                const group   = app.Group.getGroup(params.device_cid);
                const devices = await app.DeviceProjection.getAll();
                return { device: app.DeviceProjection.buildGroupDevice(group, devices) };
            }

            // A kit is likewise synthetic — assemble it from the live device list.
            if (params.device_cid && app.Kit?.getKit(params.device_cid)) {
                const kit     = app.Kit.getKit(params.device_cid);
                const devices = await app.DeviceProjection.getAll();
                return { device: app.DeviceProjection.buildKitDevice(kit, devices) };
            }

            let device_cid;

            if (params.device_cid) {
                device_cid = params.device_cid;
            } else if (params.node_cid) {
                let row;
                if (params.ep_filter) {
                    row = await app.Database.get(
                        `SELECT d.device_cid FROM device d
                         JOIN device_service ds ON ds.device_cid = d.device_cid
                         WHERE d.node_cid = ? AND ds.endpoint_cid = ?
                         LIMIT 1`,
                        [params.node_cid, params.ep_filter]
                    );
                } else {
                    row = await app.Database.get(
                        `SELECT device_cid FROM device WHERE node_cid = ? AND bridge_cid IS NULL LIMIT 1`,
                        [params.node_cid]
                    );
                }
                if (!row) throw new CommandError(ERRORS.NOT_FOUND, `Device not found for node: ${params.node_cid}`);
                device_cid = row.device_cid;
            } else {
                throw new CommandError(ERRORS.MISSING_PARAMS, 'Missing required: device_cid or node_cid');
            }

            const dev = await app.Database.get(
                `SELECT device_cid, name, serial_number, location_id, node_cid, bridge_cid, is_bridge FROM device WHERE device_cid = ?`,
                [device_cid]
            );
            if (!dev) throw new CommandError(ERRORS.NOT_FOUND, `Device not found: ${device_cid}`);

            return { device: await _assembleDevice(dev) };
        },

        // Acknowledge a device's CURRENT offline episode. Stamps the node with the
        // episode's offline_since so the home page's Current Issues drops it; the
        // device card and detail page keep showing offline (they read status, not
        // this flag) until it actually recovers. Global by design — like the twin
        // notification-inbox ack, dismissing clears the banner for everyone.
        // Take a device out of service, or put it back. Node-level: a device is
        // in service or it is not, and its services cannot disagree about that.
        //
        // Persists AND updates the in-memory Node, because the two runtime gates
        // (Event's inbound check, DeviceService.processClusterCommand's outbound
        // one) read the index, not the table — a write that only landed in the
        // database would leave a "disabled" device still firing watches until
        // the next restart.
        [COMMANDS.DEVICE_TOGGLE]: async (params, _user) => {
            // Two levels, one command, selected by which cid the caller sends.
            // endpoint_cid = this service alone; node_cid = the whole device.
            // They are INDEPENDENT flags (migration 2009): a device toggle never
            // touches its services, which is what lets the card show both facts
            // at once and makes re-enabling the device lossless.
            if (params.endpoint_cid) {
                const row = await app.Database.get(
                    `SELECT endpoint_cid FROM device_service WHERE endpoint_cid = ?`,
                    [params.endpoint_cid]);
                if (!row) throw new CommandError(ERRORS.NOT_FOUND,
                    `Service not found: ${params.endpoint_cid}`);

                // A service with no settings row is in service by absence, so the
                // "flip it" form has to read through that absence as a 1.
                const current = await app.Database.get(
                    `SELECT enabled FROM service_settings WHERE endpoint_cid = ?`,
                    [params.endpoint_cid]);
                const enabled = params.enabled !== undefined
                    ? enabledFlag(params.enabled)
                    : (isEnabled(current?.enabled) ? 0 : 1);

                await writeServiceSettings(params.endpoint_cid, { enabled });

                // The gates read the index, never the table — same reason the
                // node branch below writes both.
                app.DeviceService?.setServiceEnabled(params.endpoint_cid, enabled === 1);

                app.broadcastEvent(EVENTS.DEVICE_UPDATED, {
                    endpoint_cid: params.endpoint_cid,
                    service_enabled: enabled,
                });
                return { endpoint_cid: params.endpoint_cid, enabled };
            }

            requireParams(params, ['node_cid']);

            const node = await app.Database.get(
                `SELECT enabled FROM node WHERE node_cid = ?`, [params.node_cid]);
            if (!node) throw new CommandError(ERRORS.NOT_FOUND, `Node not found: ${params.node_cid}`);

            const enabled = params.enabled !== undefined
                ? enabledFlag(params.enabled)
                : (isEnabled(node.enabled) ? 0 : 1);

            await app.Database.run(
                `UPDATE node SET enabled = ? WHERE node_cid = ?`, [enabled, params.node_cid]);

            const Node = app.DeviceService?.getNode(params.node_cid);
            if (Node) Node.enabled = enabled;

            app.broadcastEvent(EVENTS.DEVICE_UPDATED, { node_cid: params.node_cid, enabled });
            return { node_cid: params.node_cid, enabled };
        },

        [COMMANDS.DEVICE_ACK_OFFLINE]: async (params, _user) => {
            requireParams(params, ['node_cid']);

            const node = await app.Database.get(
                `SELECT status FROM node WHERE node_cid = ?`, [params.node_cid]);
            if (!node) throw new CommandError(ERRORS.NOT_FOUND, `Node not found: ${params.node_cid}`);
            // An online node has no live issue to acknowledge — nothing to stamp.
            if (node.status === 1) return { ok: false };

            // The current episode's offline_since — the same value the device list
            // derives and compares against, so the ack lines up exactly.
            const offline_since = await nodeOfflineSince(app, params.node_cid);
            if (!offline_since) return { ok: false };

            await app.Database.run(
                `UPDATE node SET offline_acked_since = ? WHERE node_cid = ?`,
                [offline_since, params.node_cid]
            );
            // Keyed on node_cid, matching the offline-status broadcast the client
            // already patches by node_cid.
            app.broadcastEvent(EVENTS.DEVICE_UPDATED, { node_cid: params.node_cid, offline_acked: true });
            return { ok: true };
        },

        // Acknowledge a newly-commissioned device (migration 0010): stamp the node
        // so it leaves the home page's "Newly Commissioned Devices" setup queue.
        // Global by design — like the offline ack, dismissing clears it for
        // everyone. One-way (no re-surface): re-pairing a factory-reset device
        // makes a fresh node row (NULL ack) that surfaces on its own.
        [COMMANDS.DEVICE_ACK_COMMISSION]: async (params, _user) => {
            requireParams(params, ['node_cid']);

            const node = await app.Database.get(
                `SELECT node_cid FROM node WHERE node_cid = ?`, [params.node_cid]);
            if (!node) throw new CommandError(ERRORS.NOT_FOUND, `Node not found: ${params.node_cid}`);

            await app.Database.run(
                `UPDATE node SET commission_acked_at = ? WHERE node_cid = ?`,
                [new Date().toISOString(), params.node_cid]
            );
            // Keyed on node_cid, matching the offline-ack broadcast the client
            // already patches by node_cid.
            app.broadcastEvent(EVENTS.DEVICE_UPDATED, { node_cid: params.node_cid, is_new: false });
            return { ok: true };
        },

        // Leave Home's "on another network" notice for these devices (migration
        // 5038). Each is stamped with the network it is on NOW, so it comes back
        // only if the device turns up on yet another one that is not ours. A
        // device on the selected network, or one whose network cannot be told,
        // is left as it is. The Thread badge's "!" is not affected, by decision.
        [COMMANDS.DEVICE_ACK_NETWORK]: async (params, _user) => {
            requireParams(params, ['node_cids']);
            if (!Array.isArray(params.node_cids)) {
                throw new CommandError(ERRORS.INVALID_OPERATION, 'node_cids must be a list');
            }
            let acked = 0;
            for (const node_cid of params.node_cids) {
                const node    = app.DeviceService.getNode(node_cid);
                const adapter = node ? app.adapterFor(node.protocol) : null;
                if (!adapter?.can_choose_network) continue;
                const Network_ = adapter.networkOf(node.node_id);
                if (Network_?.selected !== false) continue;
                await app.Database.run(
                    `UPDATE node SET network_acked = ? WHERE node_cid = ?`, [Network_.network_id, node_cid]);
                acked++;
            }
            return { ok: true, acked };
        },

        // Patch the device name and/or location_id; broadcasts via Device.setName
        // (name) or directly (location_id).
        [COMMANDS.DEVICE_UPDATE]: async (params, user) => {
            requireParams(params, ['device_cid']);

            const dev_check = await app.Database.get(
                `SELECT device_cid, node_cid FROM device WHERE device_cid = ?`,
                [params.device_cid]
            );
            if (!dev_check) throw new CommandError(ERRORS.NOT_FOUND, `Device not found: ${params.device_cid}`);

            if (params.name !== undefined) {
                await app.Device.setName(params.device_cid, params.name);
            }
            if (params.location_id !== undefined) {
                await app.Database.run(
                    `UPDATE device SET location_id = ? WHERE device_cid = ?`,
                    [params.location_id, params.device_cid]
                );
                announce(params, { location_id: params.location_id });
            }
            // user_override_seconds is a per-service (service_settings) setting:
            // how routine/watch/mode control of that on/off service is suppressed
            // after the user sets it by hand. NULL (never set) and 0 = off,
            // -1 = toggle (indefinite latch), > 0 = timer window length. Requires endpoint_cid.
            if (params.user_override_seconds !== undefined) {
                const endpoint_cid = requireEndpoint(params, 'user_override_seconds');
                const secs = params.user_override_seconds;
                if (secs !== null && (!Number.isInteger(secs) || secs < -1)) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, `Invalid user_override_seconds: ${secs}`);
                }
                await writeServiceSettings(endpoint_cid, { user_override_seconds: secs });
                const engages = app.UserOverride.engagesHold(endpoint_cid, secs);
                // A mode that holds nothing takes its indicator with it — one left
                // behind is inert but still reported as a used-by elsewhere.
                const dropped = !engages && await app.UserOverride.dropIndicator(endpoint_cid);
                announce(params, {
                    endpoint_cid,
                    user_override_seconds: secs,
                    // Ride the resolved projection along (same value buildServicePojo
                    // computes) so the client can gate the hold-indicator row on the
                    // new mode immediately, without re-deriving the type gates.
                    override_engages_hold: engages,
                    ...(dropped ? { override_indicator_cid: null } : {}),
                });
            }
            // override_indicator_cid is the SERVICE (endpoint cid) or group switched
            // on while a toggle hold is active on this service and off when it
            // releases; the server finds its on/off cluster when it switches it.
            // NULL clears it. Requires endpoint_cid.
            if (params.override_indicator_cid !== undefined) {
                const endpoint_cid = requireEndpoint(params, 'override_indicator_cid');
                const ind_cid = params.override_indicator_cid || null;
                // A cluster cid is refused, not saved: it is what an older app sent.
                if (ind_cid && !isGroupCid(ind_cid) && !(isProtocolCid(ind_cid) && parseId(ind_cid).depth === 4)) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, `A hold indicator is a service or a group: ${ind_cid}`);
                }
                // Its indicator would switch it back on, undoing what the hold protects.
                if (ind_cid === endpoint_cid) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, 'A service cannot be its own hold indicator');
                }
                await writeServiceSettings(endpoint_cid, { override_indicator_cid: ind_cid });
                announce(params, { endpoint_cid, override_indicator_cid: ind_cid });
            }
            // level_curve_cid assigns a reusable curve (the App.Curve library) to
            // this service as its "brightness by time of day", or null to clear.
            // The On-command upgrade and the physical-switch follow-up resolve the
            // referenced curve to a percent, then scale to the device's level.
            // Requires endpoint_cid.
            if (params.level_curve_cid !== undefined) {
                const endpoint_cid = requireEndpoint(params, 'level_curve_cid');
                const curve_cid = params.level_curve_cid || null;
                if (curve_cid !== null && !app.Curve.getById(curve_cid)) {
                    throw new CommandError(ERRORS.NOT_FOUND, `Curve not found: ${curve_cid}`);
                }
                const prev_curve_cid = app.DeviceService.LEVEL_CURVE_CIDS?.[endpoint_cid] ?? null;
                await writeServiceSettings(endpoint_cid, { level_curve_cid: curve_cid });
                app.DeviceService.setLevelCurveCid?.(endpoint_cid, curve_cid);
                // Re-arm the follower for both curves: the newly-assigned one may now
                // need arming, and a displaced one may have lost its last subscriber.
                if (prev_curve_cid && prev_curve_cid !== curve_cid) app.CurveFollower?.rearm(prev_curve_cid);
                if (curve_cid) app.CurveFollower?.rearm(curve_cid);
                announce(params, { endpoint_cid, level_curve_cid: curve_cid });
            }
            // state_verification is the opt-in "Layer 3": after the adapter ack,
            // also await the state-change echo confirming the device reached the
            // commanded value, and surface a failure if it never lands. Boolean,
            // default OFF. Requires endpoint_cid.
            if (params.state_verification !== undefined) {
                const endpoint_cid = requireEndpoint(params, 'state_verification');
                const on = params.state_verification ? 1 : 0;
                await writeServiceSettings(endpoint_cid, { state_verification: on });
                app.DeviceService.setStateVerification(endpoint_cid, on === 1);
                announce(params, { endpoint_cid, state_verification: on === 1 });
            }
            // service_image is a per-service override of the service's icon.
            // NULL clears the override. Requires endpoint_cid.
            //
            // ⚠ device_service, NOT service_settings — which is why this one does
            // its own write rather than going through writeServiceSettings. The
            // icon is part of what the service IS, so it lives on the service's
            // own row; service_settings holds how a service BEHAVES, and the
            // maintenance sweep drops its rows for services that no longer exist.
            if (params.service_image !== undefined) {
                const endpoint_cid = requireEndpoint(params, 'service_image');
                const image = params.service_image || null;
                await app.Database.run(
                    `UPDATE device_service SET service_image = ? WHERE endpoint_cid = ?`,
                    [image, endpoint_cid]
                );
                announce(params, { endpoint_cid, service_image: image });
            }
            // The device's RESPONSE — "if this goes offline: Ignore / Just show
            // it / Notify me / Wake me". It lives on the NODE, not the service:
            // it is a property of the physical device, and everything that
            // references it — watches, routines, alerts — inherits it rather
            // than declaring its own. Setting it from any one of a device's
            // service pages therefore sets it for the whole device, which is
            // why the UI names the device rather than the service.
            //
            // ⚠ The column is still `importance` (migration 0021: renaming it
            // would touch ~150 sites for no user-visible gain). Its VALUES are
            // RESPONSE values, and this is the only place they are written.
            if (params.importance !== undefined) {
                if (!Object.values(RESPONSE).includes(params.importance)) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, `Invalid importance: ${params.importance}`);
                }
                await app.Database.run(
                    `UPDATE node SET importance = ? WHERE node_cid = ?`,
                    [params.importance, dev_check.node_cid ?? null]
                );
                // No endpoint_cid in the payload, deliberately: this landed on the
                // NODE, so it is true of every service the device has.
                announce(params, { importance: params.importance });
            }

            const updated = await app.Database.get(
                `SELECT device_cid, name, serial_number, location_id, node_cid, bridge_cid, is_bridge FROM device WHERE device_cid = ?`,
                [params.device_cid]
            );

            return { device: await _assembleDevice(updated) };
        },

        // Watch the Identify command on the device's first user-facing endpoint that has cluster 3.
        [COMMANDS.DEVICE_IDENTIFY]: async (params, user) => {
            requireParams(params, ['device_cid']);

            const duration = params.duration ?? 10;

            const dev = await app.Database.get(
                `SELECT node_cid FROM device WHERE device_cid = ?`, [params.device_cid]
            );
            if (!dev) throw new CommandError(ERRORS.NOT_FOUND, `Device not found: ${params.device_cid}`);

            const node = app.DeviceService.getNode(dev.node_cid);
            if (!node) throw new CommandError(ERRORS.NODE_NOT_FOUND, `Node not found: ${dev.node_cid}`);

            // The same answer the device page's `can_identify` gives.
            const service_rows = await app.Database.all(
                `SELECT endpoint_cid FROM device_service WHERE device_cid = ?`, [params.device_cid]
            );
            const identifyCluster = app.DeviceService.identifyCluster(service_rows.map(r => r.endpoint_cid));

            if (!identifyCluster) {
                throw new CommandError(ERRORS.COMMAND_FAILED, 'No Identify cluster found on this device');
            }

            const adapter = app.adapterFor(node.protocol);
            if (!adapter) {
                throw new CommandError(ERRORS.COMMAND_FAILED, `No adapter for protocol: ${node.protocol}`);
            }

            await adapter.sendClusterCommand(identifyCluster.cluster_cid, CATALOG_NAME.IDENTIFY.command, { IdentifyTime: duration });

            return { duration };
        },

        // The event log for one SUBJECT, newest first, paginated.
        //
        // A subject is whatever has a timeline: the endpoints of a device (which
        // carry their node's online/offline rows with them), or an entity that
        // records its own history — a mode and its switches. `cids` is the
        // union, so a multi-service device, a container and a mode all ask the
        // same question and get one chronology back. Which rows belong to which
        // kind of subject is EVENT_SUBJECT's answer, not this handler's.
        //
        // TIDY BY DEFAULT: rows flagged hide_by_default (diagnostics counters,
        // echo events, a switch's by-products) are left out unless `show_all`
        // is true — the viewer's "Show all data". Paging and the count both
        // apply the same filter, so the two views page independently.
        [COMMANDS.EVENTS_GET]: async (params, user) => {
            requireParams(params, ['cids']);

            // Capped like the note archive's pages: anyone with `read` asks, and an
            // uncapped limit was the whole event_log in one reply. The card pages by 30.
            const limit  = Math.min(Math.max(parseInt(params.limit ?? 50, 10) || 50, 1), 200);
            const offset = Math.max(parseInt(params.offset ?? 0, 10) || 0, 0);
            const cids   = params.cids;

            if (!Array.isArray(cids) || cids.length === 0) {
                throw new CommandError(ERRORS.MISSING_PARAMS, 'cids must be a non-empty array');
            }

            const subject = eventSubjectWhere(cids);
            const tidy    = params.show_all ? { where: '1 = 1', params: [] } : tidyEventWhere(app);
            const whereClause = `${subject.where} AND ${tidy.where}`;
            const whereParams = [...subject.params, ...tidy.params];

            const [events, countRow] = await Promise.all([
                app.Database.all(
                    `SELECT * FROM event_log
                     WHERE ${whereClause}
                     ORDER BY timestamp DESC LIMIT ? OFFSET ?`,
                    [...whereParams, limit, offset]
                ),
                app.Database.get(
                    `SELECT COUNT(*) AS n FROM event_log WHERE ${whereClause}`,
                    whereParams
                ),
            ]);

            const attrDict = app.Dictionaries?.ATTRIBUTE_DICT;

            // Who opened the door: slot names read once for the page, not per
            // row (warmEventFieldChoices). Without them a row names the METHOD
            // ("Keypad") instead of the person, which is the useful half.
            await warmEventFieldChoices(app,
                events.filter(ev => ev.event_type === LOG_EVENT.CLUSTER_EVENT && ev.target_cid)
                      .map(ev => ev.target_cid));

            // Enrich each event with attribute metadata. node_status rows take
            // a fixed shape so the generic event renderer can display them
            // without special-casing on the client.
            const enriched = events.map(ev => {
                if (ev.event_type === LOG_EVENT.NODE_STATUS) {
                    const display = ev.new_value
                        ? ev.new_value.charAt(0).toUpperCase() + ev.new_value.slice(1)
                        : null;
                    return { ...ev, attr_name: 'Connection', display_value: display };
                }
                // Override-hold rows: surface the transition detail (mode, held
                // state, release reason) as flat fields so the client renders a
                // proper "Hold engaged/released" line without parsing metadata.
                if (ev.event_type === LOG_EVENT.OVERRIDE_HOLD) {
                    const meta = parseJsonObject(ev.metadata) ?? {};
                    return { ...ev, hold_mode: meta.mode ?? null, held_state: meta.held_state ?? null, hold_reason: meta.reason ?? null };
                }
                // What a person changed: the words are the client's to choose,
                // so it gets the act and the fields. Who is ev.person, as for
                // every other row.
                if (ev.event_type === LOG_EVENT.CHANGE) {
                    const meta = parseJsonObject(ev.metadata) ?? {};
                    return { ...ev, change_kind: meta.kind ?? null, change_fields: meta.fields ?? [] };
                }
                if (ev.event_type === LOG_EVENT.TIMER) {
                    const meta = parseJsonObject(ev.metadata) ?? {};
                    return { ...ev, timer_action: meta.action ?? null, timer_fire_at: meta.fire_at ?? null, timer_reason: meta.reason ?? null };
                }
                // Cluster events read as "what happened — who did it", shaped by
                // the adapter because which field names the operation and which
                // names the actor is protocol vocabulary. An adapter with nothing
                // to say leaves the row as the bare event name.
                if (ev.event_type === LOG_EVENT.CLUSTER_EVENT) {
                    const meta = parseJsonObject(ev.metadata) ?? {};
                    const { protocol } = parseId(ev.target_cid ?? '');
                    const described = app.adapterFor(protocol)?.describeClusterEvent?.(
                        ev.target_cid, ev.new_value, meta.fields ?? []);
                    // Nothing protocol-specific to say → say what the device
                    // SENT, field by field, named. A button's MultiPressComplete
                    // otherwise showed as a bare name, its press count unseen —
                    // and reading the log is how a new device is learned, the
                    // field names included, before a watch is written on them.
                    const fieldsText = described ? null : (meta.fields ?? [])
                        .filter(f => (f.display ?? f.value) != null)
                        .map(f => `${formatPascalCase(f.name)} ${f.display ?? f.value}`)
                        .join(', ') || null;
                    return {
                        ...ev,
                        attr_name:     described?.label ?? ev.new_value,
                        display_value: described?.actor ?? fieldsText,
                        event_method:  described?.method ?? null,
                        annotates:     described?.annotates ?? null,
                    };
                }
                if (!ev.target_cid) return ev;
                // A band change reads "Pipes sweating → Condensing", quoting the
                // value that moved it — the reading's own type formats it — or,
                // for a time Range, how long the state had lasted, and whether
                // the crossing was only seen at a restart.
                const Meta_ = ev.event_type === LOG_EVENT.BAND ? parseJsonObject(ev.metadata) : null;
                const band = Meta_
                    ? { band_value: Meta_.value ?? null, band_elapsed: Meta_.elapsed_seconds ?? null,
                        band_late: !!Meta_.late }
                    : {};
                const Calc_ = app.Calc?.getById(ev.target_cid);
                if (Calc_) return { ...ev, ...band, attr_name: Calc_.name, attr_type: Calc_.type };
                const { protocol, cluster_id, attribute_id, depth } = parseId(ev.target_cid);
                if (depth < 6) return ev;
                if (isNaN(cluster_id) || isNaN(attribute_id)) return ev;
                const attrEntry    = attrDict?.[protocol]?.[cluster_id]?.[attribute_id];
                const attr_name    = attrEntry?.name ?? null;
                const attr_type    = attrEntry?.type ?? null;
                // A value the catalog NAMES ('Open') shows as itself; a bare
                // number does not get a display value.
                const display_value = ev.new_value != null
                    && Object.values(app.Dictionaries.adapterValues(protocol, cluster_id, attribute_id))
                        .some(R_ => String(R_.internal_value) === String(ev.new_value))
                    ? ev.new_value : null;
                // The cluster and the rating link are what the client names the
                // attribute from ("Humidity", "CO₂ · Device rating") — the same
                // rule as the card and every picker.
                const cluster_name       = app.Dictionaries?.CLUSTER_DICT?.[protocol]?.[cluster_id]?.name ?? null;
                const rates_attribute_id = attrEntry?.rates_attribute_id ?? null;
                // A level change set from the app draws the slider glyph.
                const is_level           = isLevelAttribute(attrEntry);
                return { ...ev, ...band, attr_name, attr_type, display_value, cluster_name, rates_attribute_id, is_level };
            });

            // A rating ("Low → High") quotes the reading that decided it. The
            // device sends both in one report, milliseconds apart in either
            // order, so the reading is the one recorded within the same window
            // that pairs a lock's event with its state — nothing further off,
            // which would be quoting a different moment.
            for (const ev of enriched) {
                if (ev.event_type !== LOG_EVENT.ATTRIBUTE_CHANGE || !ev.target_cid) continue;
                const { protocol, cluster_id, attribute_id, cluster_cid } = parseId(ev.target_cid);
                const reading_id = app.adapterFor(protocol)?.readingBehind?.(cluster_id, attribute_id);
                if (reading_id == null) continue;
                const at = Date.parse(ev.timestamp);
                if (isNaN(at)) continue;
                const reading_cid = `${cluster_cid}.${reading_id}`;
                const rows = await app.Database.all(
                    `SELECT value, recorded_at FROM telemetry
                     WHERE target_cid = ? AND recorded_at BETWEEN ? AND ?`,
                    [reading_cid,
                     new Date(at - ANNOTATION_WINDOW_MS).toISOString(),
                     new Date(at + ANNOTATION_WINDOW_MS).toISOString()]
                );
                const gap = r => Math.abs(Date.parse(r.recorded_at) - at);
                const row = rows.reduce((best, r) => (!best || gap(r) < gap(best) ? r : best), null);
                if (row) ev.reading = app.ValueResolver?.displayAt(reading_cid, Number(row.value)) ?? null;
            }

            // Attach each row's cause chain (who led to this change), read from
            // the parent_event_id ancestry — the timeline draws exactly what
            // the chain says rather than inferring it from the origin.
            await app.EventLog?.resolveCauseChains(enriched);

            const folded = foldAnnotatedEvents(enriched);

            // …and each surviving row's effect chain (what ran because of it),
            // read from the same links downward. A row that STARTED something —
            // a lock reporting it was unlocked — has no ancestors at all, so the
            // cause chain has nothing to say about it and only this direction
            // does. AFTER the fold, so a folded pair asks once, as one row, and
            // its chain is capped once rather than twice.
            await app.EventLog?.resolveEffectChains(folded);

            // ★ next_offset IS THE ROWS CONSUMED, NOT THE ROWS RETURNED. Folding
            // makes those two numbers differ, and paging on the second one walks
            // backwards over ground already covered — re-fetching rows the client
            // then discards as duplicates, and leaving a "Load more" that can
            // never reach the end. The client pages on this and asks `total` only
            // whether anything is left.
            return { events: folded, total: countRow?.n ?? 0, next_offset: offset + events.length };
        },

        // Everything currently pointing AT this service — the reverse of the cid
        // registry, which is the only complete list of what CAN point at one.
        //
        // ★ THIS IS A CATCH-ALL, NOT A REPLACEMENT. The relationships with a
        // purpose-built renderer (routine actions, watch sources, group
        // membership, timers) still come from those; the registry says so, entry
        // by entry. What comes back here is the set that had no renderer at all,
        // which is why a plug could be switched by an override indicator and a
        // contact sensor could be guarding a door lock with neither page saying
        // a word about it.
        //
        // Read on demand rather than projected onto the service POJO: it is a
        // reverse index used by one page, and projecting it would mean a write
        // to service A silently staling service B's copy — the exact bug
        // override_engages_hold already hit once.
        //
        // Names are NOT resolved here. owner_cid goes back as a cid and the
        // client names it through useLabel().fromCid, the one resolver, so these
        // rows read "Name (Location)" like every other row on the page.
        // `endpoint_cid` takes one cid OR a list: the walk scans each table
        // once whatever it is asked about, so a device page asking for all eight
        // of its services costs one round trip instead of eight. Every row names
        // the service it points at (target_cid) so a multi-subject caller can
        // split them; a single-subject caller ignores it.
        [COMMANDS.DEVICE_GET_USED_BY]: async (params, _user) => {
            requireParams(params, ['endpoint_cid']);
            return { used_by: await referencesTo(app, params.endpoint_cid) };
        },

        // Returns the current primary-attribute state for every cluster in the
        // in-memory index. Used by the client on reconnect to sync device card
        // values without re-fetching all seven data sets from scratch.
        [COMMANDS.DEVICE_SYNC_STATE]: async (_params, _user) => {
            const allEndpoints = app.DeviceService.getAllEndpoints();
            const attrDict     = app.Dictionaries?.ATTRIBUTE_DICT;
            const states = [];

            // Emit one state per primary-attr entry the card renders — reusing
            // buildPrimaryAttrs so every extra (thermostat setpoints, telemetry
            // readings, …) is covered, not just each cluster's primary attribute.
            for (const ep of Object.values(allEndpoints)) {
                if (app.Dictionaries?.isNodeEndpointType(ep.protocol, ep.endpoint_type_id)) continue;  // skip administrative root — not user-facing

                for (const attr of app.DeviceProjection.buildPrimaryAttrs(ep, attrDict)) {
                    if (attr.value === null || attr.value === undefined) continue;
                    states.push({
                        endpoint_cid:  ep.endpoint_cid,
                        cluster_cid:   attr.cluster_cid,
                        attribute_id:  attr.attribute_id,
                        value:         attr.value,
                        hot_value:     attr.hot_value ?? null,
                        is_active:     attr.is_active ?? null,
                        display_value: attr.display_value ?? String(attr.value),
                    });
                }
            }

            // Attach each attribute's OWN last_changed so a reconnect/reload
            // refreshes the card timestamp too — not just the value — and pairs
            // it with the exact attribute shown, never a sibling's. Without this
            // the client keeps the stale cached last_changed on every reconnect.
            const { byAttr } = await app.DeviceProjection.getLastChangedMap([...new Set(states.map(s => s.endpoint_cid))]);
            for (const s of states) {
                s.last_changed = byAttr.get(`${s.cluster_cid}.${s.attribute_id}`) ?? null;
            }

            return { states };
        },

    };
}
