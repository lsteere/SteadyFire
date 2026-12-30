// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// clusterState.js
// ============================================================================
// Immutable state updaters for cluster.stateChange events — the two shapes a
// live attribute change has to be folded into (nodes, devices).
// ============================================================================

// Updates the nodes array when a cluster state change arrives, folding the value
// into the full attribute detail list the Properties page — its only caller —
// renders. It sets no wifi_rssi: nothing on that page reads one, and the signal
// badge is fed by applyClusterStateToDevices.
export function applyClusterStateToNodes(nodes, data, parsed) {
    const { display_name, new_value } = data;
    const { node_cid, cluster_cid, attribute_id } = parsed;

    return nodes.map(node => {
        if (node.node_cid !== node_cid) return node;

        let updated = { ...node };

        updated.endpoints = (updated.endpoints || []).map(ep => ({
            ...ep,
            clusters: (ep.clusters || []).map(cl => {
                if (cl.cluster_cid !== cluster_cid) return cl;
                return {
                    ...cl,
                    attributes: (cl.attributes || []).map(attr => {
                        if (attr.attribute_id !== attribute_id) return attr;
                        return {
                            ...attr,
                            value:        new_value,
                            display_name: display_name ?? attr.display_name,
                        };
                    }),
                };
            }),
        }));

        return updated;
    });
}

// Updates the device list when a cluster state change arrives.
// Handles two cases:
//   1. Device-level badges (signal, battery) — the server sends the fields the
//      change moved (device_fields), recomputed by the getters the list was
//      built with. Nothing here recognises the attribute.
//   2. Primary attribute on one of this device's services — matched by
//      cluster_cid and system_name.
//
// ★ A service is touched when the change is on its OWN endpoint, or when it
// CARRIES that cluster's attributes — a kit is one service over its members'
// attributes, under the kit's cid, so an endpoint match never finds it and its
// picture would freeze at whatever it was when the list loaded. A cluster cid
// names its endpoint, so it is the same on the member and on the kit's copy.
export function applyClusterStateToDevices(devices, data, parsed) {
    const { display_name, new_value, hot_value, is_active, attribute_system_name, last_changed, device_fields } = data;
    const { node_cid, cluster_cid, endpoint_cid, attribute_id } = parsed;

    const carries = svc => (svc.primary_attrs || []).some(a => a.cluster_cid === cluster_cid);

    return devices.map(device => {
        // Real devices match by node_cid; groups and kits have no node_cid, so
        // they match through a service that owns the changed endpoint or
        // carries the changed cluster. Skip untouched devices to keep identity
        // stable.
        const nodeMatches = device.node_cid != null && device.node_cid === node_cid;
        const hasEndpoint = (device.services || []).some(s => s.endpoint_cid === endpoint_cid || carries(s));
        if (!nodeMatches && !hasEndpoint) return device;

        let updated = { ...device };

        // Case 1: device-level badges — only on a device of that node
        if (nodeMatches && device_fields) Object.assign(updated, device_fields);

        // Case 2: Primary attribute on one of this device's services
        updated.services = (device.services || []).map(svc => {
            const own = svc.endpoint_cid === endpoint_cid;
            if (!own && !carries(svc)) return svc;
            // A kit's "last changed" follows its HEADLINE only: pressing a
            // garage opener must not reset the door's "Closed for 3h".
            let headlineChanged = false;
            const primary_attrs = (svc.primary_attrs || []).map(attr => {
                if (attr.cluster_cid !== cluster_cid) return attr;
                // Match on attribute_id when provided — multiple primary_attrs can share a
                // cluster_cid (e.g. thermostat setpoints alongside the primary).
                if (attribute_id != null && attr.attribute_id !== attribute_id) return attr;
                // Fallback filter for callers that pass system_name instead of attribute_id.
                if (attr.system_name && attribute_system_name && attr.system_name !== attribute_system_name) return attr;
                if (attr.is_primary) headlineChanged = true;
                return {
                    ...attr,
                    value:         new_value,
                    display_value: display_name ?? String(new_value ?? ''),
                    hot_value:     hot_value ?? null,
                    is_active:     is_active ?? null,
                    // The changed attribute carries its OWN change time, so the
                    // card's timestamp tracks the attribute it's shown beside.
                    last_changed:  last_changed ?? attr.last_changed ?? null,
                };
            });
            return {
                ...svc,
                last_changed: own || headlineChanged
                    ? last_changed ?? svc.last_changed ?? null
                    : svc.last_changed ?? null,
                primary_attrs,
            };
        });

        return updated;
    });
}

// Updates the device list when a calculated reading's value changes
// (EVENTS.CALC_CHANGED). A reading rides on the service that hosts it.
// Devices that hold none keep their identity.
export function applyCalcValueToDevices(devices, { calc_cid, value }) {
    const patch = list => {
        if (!list?.some(c => c.calc_cid === calc_cid)) return list;
        return list.map(c => c.calc_cid === calc_cid ? { ...c, value } : c);
    };
    return devices.map(device => {
        let servicesChanged = false;
        const services = (device.services || []).map(svc => {
            const next = patch(svc.calc_readings);
            if (next === svc.calc_readings) return svc;
            servicesChanged = true;
            return { ...svc, calc_readings: next };
        });
        return servicesChanged ? { ...device, services } : device;
    });
}

// Updates the device list when a reading changes band (EVENTS.BAND_CHANGED).
// The band rides on the reading itself — a primary_attrs entry, keyed by its
// attribute cid, or a calculated reading — wherever that reading appears.
// `band` is null when the reading wears no Range; a Range with the reading in
// no band right now (offline) keeps its range_cid with a null band_id.
export function applyBandToDevices(devices, data) {
    const { value_cid } = data;
    const band = data.range_cid
        ? { range_cid: data.range_cid, range_name: data.range_name, band_id: data.band_id,
            name: data.name, level: data.level, group_cid: data.group_cid ?? null }
        : null;
    const patchAttrs = attrs => {
        if (!attrs?.some(a => `${a.cluster_cid}.${a.attribute_id}` === value_cid)) return attrs;
        return attrs.map(a => `${a.cluster_cid}.${a.attribute_id}` === value_cid ? { ...a, band } : a);
    };
    const patchCalcs = list => {
        if (!list?.some(c => c.calc_cid === value_cid)) return list;
        return list.map(c => c.calc_cid === value_cid ? { ...c, band } : c);
    };
    return devices.map(device => {
        let servicesChanged = false;
        const services = (device.services || []).map(svc => {
            const primary_attrs = patchAttrs(svc.primary_attrs);
            const svc_calcs     = patchCalcs(svc.calc_readings);
            if (primary_attrs === svc.primary_attrs && svc_calcs === svc.calc_readings) return svc;
            servicesChanged = true;
            return { ...svc, primary_attrs, calc_readings: svc_calcs };
        });
        // A group's own reading ("Group.<uuid>:0") — what the group wears.
        const gr = device.group_reading;
        const group_reading = gr?.value_cid === value_cid ? { ...gr, band } : gr;
        if (!servicesChanged && group_reading === device.group_reading) return device;
        return { ...device, services, group_reading };
    });
}

// Updates the device list when a curve reads differently (EVENTS.CURVE_CHANGED):
// its value moved with the clock, or it was renamed, edited or deleted. The
// payload's level_curve_* fields replace the ones on every service following it.
export function applyCurveToDevices(devices, { curve_cid, ...fields }) {
    return devices.map(device => {
        if (!device.services?.some(s => s.level_curve_cid === curve_cid)) return device;
        return {
            ...device,
            services: device.services.map(s => s.level_curve_cid === curve_cid ? { ...s, ...fields } : s),
        };
    });
}

/**
 * A service's or kit's placements changed (EVENTS.PLACEMENTS_CHANGED): the
 * whole override map and the whole order replace the ones on that service — a
 * kit's one service is keyed by the kit's cid.
 */
export function applyPlacementsToDevices(devices, { host_cid, placements, order }) {
    return devices.map(device => {
        if (!(device.services || []).some(s => s.endpoint_cid === host_cid)) return device;
        return {
            ...device,
            services: device.services.map(s => s.endpoint_cid === host_cid
                ? { ...s, placements, placement_order: order ?? [] } : s),
        };
    });
}
