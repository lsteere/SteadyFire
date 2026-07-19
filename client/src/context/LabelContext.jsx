// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// LabelContext.jsx
// ============================================================================
// Location-aware display labels for devices and services. Identity = type +
// location, so every label is composed here from the base label (helpers'
// deviceLabel / serviceLabel) plus the minimal disambiguating location suffix
// (helpers' resolveLabel). Components call useLabel() instead of hand-building
// names — mirrors the useT() i18n pattern, one source of truth.
//
//   const { device, service } = useLabel();
//   device(dev)          → { label, location, qualified }
//   service(svc, parent) → { label, location, qualified }
//
// The resolver closures are rebuilt only when device/location *identity*
// changes — not on every live state tick — so labels stay cheap.

import { createContext, useContext, useMemo } from 'react';
import { deviceLabel, serviceLabel, resolveLabel, deviceFromCid } from '../utils/helpers.js';
import { parseId } from '../../../shared/cid.js';

const LabelContext = createContext(null);
const EMPTY = { label: '', location: '', qualified: '' };

export function LabelProvider({ devices = [], locations = [], children }) {
    // Identity signature — changes only when something that affects a label
    // changes (cid, base label, location). Live state ticks don't touch it, so
    // label consumers don't re-render on every device update.
    const sig =
        devices.map(d => `${d.device_cid}~${deviceLabel(d)}~${d.location_id}`).join('|') +
        '#' +
        locations.map(l => `${l.location_id}~${l.parent_id}~${l.name}`).join('|');

    const value = useMemo(() => {
        // Device peer universe (the set each device is disambiguated within).
        const devEntries = devices.map(d => ({
            baseLabel:   deviceLabel(d),
            location_id: d.location_id ?? null,
            key:         d.device_cid,
        }));
        // Service peer universe — each service inherits its device's location
        // unless it carries its own (e.g. group members). Synthetic container
        // devices (is_group / is_kit) are skipped: their `services` are REFERENCES
        // to real services that already appear under their real device, so counting
        // them again invents a twin and tacks a spurious " 1" ordinal onto an
        // otherwise-unique service.
        const svcEntries = [];
        for (const d of devices) {
            if (d.is_group || d.is_kit) continue;
            for (const s of (d.services || [])) {
                if (!s.endpoint_cid) continue;
                svcEntries.push({
                    baseLabel:   serviceLabel(s),
                    location_id: s.location_id ?? d.location_id ?? null,
                    key:         s.endpoint_cid,
                });
            }
        }
        return {
            // opts.fullPath forces the full root→leaf location (picklists).
            device(d, opts) {
                if (!d) return EMPTY;
                return resolveLabel(
                    { baseLabel: deviceLabel(d), location_id: d.location_id ?? null, key: d.device_cid },
                    devEntries, locations, opts,
                );
            },
            service(s, parent, opts) {
                if (!s) return EMPTY;
                return resolveLabel(
                    { baseLabel: serviceLabel(s), location_id: s.location_id ?? parent?.location_id ?? null, key: s.endpoint_cid },
                    svcEntries, locations, opts,
                );
            },
            // Location-aware label for any composite CID (cluster/endpoint/attr).
            // A cid names a specific endpoint (service), so resolve to that SERVICE
            // — even a multi-service device shows the exact service (location) here.
            // The bare device/product name is reserved for the multi-service card
            // header; everywhere else is service (location). Falls back to the
            // device label only when the cid names no service we can find (a
            // node-level cid, or the bridge node_cid fallback in deviceFromCid).
            fromCid(cid, opts) {
                const d = deviceFromCid(cid, devices);
                if (!d) return { label: cid ?? '', location: '', qualified: cid ?? '' };
                const endpoint_cid = parseId(cid).endpoint_cid;
                const svc = (d.services || []).find(s => s.endpoint_cid === endpoint_cid);
                if (svc) return resolveLabel(
                    { baseLabel: serviceLabel(svc), location_id: svc.location_id ?? d.location_id ?? null, key: svc.endpoint_cid },
                    svcEntries, locations, opts,
                );
                return resolveLabel(
                    { baseLabel: deviceLabel(d), location_id: d.location_id ?? null, key: d.device_cid },
                    devEntries, locations, opts,
                );
            },
        };
    }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps

    return <LabelContext.Provider value={value}>{children}</LabelContext.Provider>;
}

export function useLabel() {
    const ctx = useContext(LabelContext);
    if (!ctx) throw new Error('useLabel must be used within LabelProvider');
    return ctx;
}
