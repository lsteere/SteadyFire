// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// clusterState.js
// ============================================================================
// Immutable state updaters for cluster.stateChange events — the three shapes a
// live attribute change has to be folded into (nodes, devices, endpoints).
// ============================================================================

// Updates the nodes array when a cluster state change arrives.
// Handles two cases:
//   1. WiFi RSSI — identified by cluster/attribute system_name
//   2. Primary attribute shown on the card — matched by cluster_cid and
//      system_name to avoid overwriting the display value when a secondary
//      attribute (e.g. FeatureMap) changes on the same cluster.
export function applyClusterStateToNodes(nodes, data, parsed) {
    const { display_name, new_value, hot_value, is_active, cluster_system_name, attribute_system_name } = data;
    const { node_cid, cluster_cid, attribute_id } = parsed;

    return nodes.map(node => {
        if (node.node_cid !== node_cid) return node;

        let updated = { ...node };

        // Case 1: WiFi RSSI
        if (cluster_system_name === 'WiFiNetworkDiagnostics' && attribute_system_name === 'Rssi') {
            updated.wifi_rssi = new_value;
        }

        // Case 2: Primary attribute shown on the card
        updated.endpoints = (updated.endpoints || []).map(ep => ({
            ...ep,
            primary_attrs: (ep.primary_attrs || []).map(attr => {
                if (attr.cluster_cid !== cluster_cid) return attr;
                // Skip if system_names are present and don't match — avoids overwriting the
                // primary display value when a secondary attribute (e.g. FeatureMap) changes.
                if (attr.system_name && attribute_system_name && attr.system_name !== attribute_system_name) return attr;
                return {
                    ...attr,
                    value:         new_value,
                    display_value: display_name ?? String(new_value ?? ''),
                    hot_value:     hot_value ?? null,
                    is_active:     is_active ?? null,
                };
            }),
        }));

        // Case 3: Full attribute detail list used by the Properties page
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
//   1. WiFi RSSI — identified by cluster/attribute system_name
//   2. Primary attribute on one of this device's services — matched by
//      cluster_cid and system_name.
export function applyClusterStateToDevices(devices, data, parsed) {
    const { display_name, new_value, hot_value, is_active, cluster_system_name, attribute_system_name, last_changed } = data;
    const { node_cid, cluster_cid, endpoint_cid, attribute_id } = parsed;

    return devices.map(device => {
        // Real devices match by node_cid; synthetic group "devices" have no
        // node_cid, so they match when one of their member services owns the
        // changed endpoint. Skip untouched devices to keep identity stable.
        const nodeMatches = device.node_cid != null && device.node_cid === node_cid;
        const hasEndpoint = (device.services || []).some(s => s.endpoint_cid === endpoint_cid);
        if (!nodeMatches && !hasEndpoint) return device;

        let updated = { ...device };

        // Case 1: WiFi RSSI (device-level — only on the owning real device)
        if (nodeMatches && cluster_system_name === 'WiFiNetworkDiagnostics' && attribute_system_name === 'Rssi') {
            updated.wifi_rssi = new_value;
        }

        // Case 2: Primary attribute on one of this device's services
        updated.services = (device.services || []).map(svc => {
            if (svc.endpoint_cid !== endpoint_cid) return svc;
            return {
                ...svc,
                last_changed: last_changed ?? svc.last_changed ?? null,
                primary_attrs: (svc.primary_attrs || []).map(attr => {
                    if (attr.cluster_cid !== cluster_cid) return attr;
                    // Match on attribute_id when provided — multiple primary_attrs can share a
                    // cluster_cid (e.g. thermostat setpoints alongside the primary).
                    if (attribute_id != null && attr.attribute_id !== attribute_id) return attr;
                    // Fallback filter for callers that pass system_name instead of attribute_id.
                    if (attr.system_name && attribute_system_name && attr.system_name !== attribute_system_name) return attr;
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
                }),
            };
        });

        return updated;
    });
}

// Updates the flat endpoints array when a cluster state change arrives.
// Handles two cases:
//   1. WiFi RSSI — identified by cluster/attribute system_name
//   2. Primary attribute — targets only the specific endpoint, matched by
//      cluster_cid and system_name.
export function applyClusterStateToEndpoints(endpoints, data, parsed) {
    const { display_name, new_value, hot_value, is_active, cluster_system_name, attribute_system_name, last_changed } = data;
    const { node_cid, cluster_cid, endpoint_cid } = parsed;

    return endpoints.map(ep => {
        if (ep.node_cid !== node_cid) return ep;

        // Case 1: WiFi RSSI — applies to all endpoints on this node
        if (cluster_system_name === 'WiFiNetworkDiagnostics' && attribute_system_name === 'Rssi') {
            return { ...ep, wifi_rssi: new_value };
        }

        // Case 2: Primary attribute — targets only the specific endpoint
        if (ep.endpoint_cid !== endpoint_cid) return ep;
        return {
            ...ep,
            primary_attrs: (ep.primary_attrs || []).map(attr => {
                if (attr.cluster_cid !== cluster_cid) return attr;
                // Skip if system_names are present and don't match — avoids overwriting the
                // primary display value when a secondary attribute (e.g. FeatureMap) changes.
                if (attr.system_name && attribute_system_name && attr.system_name !== attribute_system_name) return attr;
                return {
                    ...attr,
                    value:         new_value,
                    display_value: display_name ?? String(new_value ?? ''),
                    hot_value:     hot_value ?? null,
                    is_active:     is_active ?? null,
                    // Per-attribute change time — keeps a shown value paired with
                    // the moment that exact attribute changed.
                    last_changed:  last_changed ?? attr.last_changed ?? null,
                };
            }),
        };
    });
}