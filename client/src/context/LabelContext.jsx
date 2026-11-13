// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// LabelContext.jsx
// ============================================================================
// Location-aware display labels for devices and services. Identity = type +
// location, so every label is composed here from the base label (helpers'
// deviceLabel / serviceLabel) plus the full location path (helpers'
// resolveLabel). Components call useLabel() instead of hand-building
// names — mirrors the useT() i18n pattern, one source of truth.
//
//   const { device, service, fromCid, fromCids } = useLabel();
//   device(dev)          → { label, location, qualified }
//   service(svc, parent) → { label, location, qualified }
//   fromCid(cid)         → { label, location, qualified }
//   fromCid(cid, { within: kit_cid }) → a member of that kit by its own name
//   fromCids(cids)       → ['Lamp (Kitchen)', …]  (deduped, for messages)
//   removedHow(cid)      → 'deleted' | 'missing' | null
//
// A cid whose record is GONE is named from `removed` — the server's ledger of
// what each removed record was called (managers/RemovedNames.js), the twin of
// the fallback in cidName. When the ledger has nothing either, it reads
// "Removed" — ★ NEVER the raw cid (user rule, 2026-11-12: a cid must not reach
// the UI). Every "name, else …" fallback in the client ends here, so a site
// that cannot find its record writes `?? fromCid(cid).qualified`, never `?? cid`.
//
// The resolver closures are rebuilt only when device/location *identity*
// changes — not on every live state tick — so labels stay cheap.
//
// ★ A KIT MEMBER IS NAMED THROUGH ITS KIT — "Crawl space → Humidity Sensor",
// in the kit's location — wherever a service is named: pickers, watch and routine
// text, event subjects. What is stored is still the member's cid
// (design/Ranges_Design.md §5.5); only the name goes through the kit. The
// server's cidName does the same for logs and alerts.

import { createContext, useContext, useMemo } from 'react';
import { useT } from './I18nContext.jsx';
import { deviceLabel, serviceLabel, resolveLabel, deviceFromCid } from '../utils/labels.js';
import { isContainer } from '../utils/helpers.js';
import { parseId, baseCid, isProtocolCid, recordCidOf, ENTITY } from '../../../shared/cid.js';

const LabelContext = createContext(null);
const EMPTY = { label: '', location: '', qualified: '' };

export function LabelProvider({ devices = [], locations = [], removed = {}, children }) {
    const { t } = useT();
    // Identity signature — changes only when something that affects a label
    // changes (cid, base label, location). Live state ticks don't touch it, so
    // label consumers don't re-render on every device update.
    const sig =
        devices.map(d => `${d.device_cid}~${deviceLabel(d)}~${d.location_id}`
            + (d.is_kit ? '~' + (d.members || []).map(m => m.endpoint_cid).join(',') : '')).join('|') +
        '#' +
        locations.map(l => `${l.location_id}~${l.parent_id}~${l.name}`).join('|') +
        '#' +
        Object.keys(removed).join('|');

    const value = useMemo(() => {
        const kitsById = new Map(devices.filter(d => d.is_kit).map(d => [d.device_cid, d]));

        // A service's identity for labelling: its own, or — absorbed into a
        // kit — the kit's name and location, then its own name.
        function serviceIdentity(s, parent) {
            const Kit_ = s.kit_cid ? kitsById.get(s.kit_cid) : null;
            if (Kit_) {
                return { baseLabel: `${deviceLabel(Kit_)} → ${serviceLabel(s)}`, location_id: Kit_.location_id ?? null, key: s.endpoint_cid };
            }
            return { baseLabel: serviceLabel(s), location_id: s.location_id ?? parent?.location_id ?? null, key: s.endpoint_cid };
        }

        // Device peer universe (the set a true twin is numbered within).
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
            if (isContainer(d)) continue;
            for (const s of (d.services || [])) {
                if (!s.endpoint_cid) continue;
                svcEntries.push(serviceIdentity(s, d));
            }
        }
        // A cid nothing live can name: the name its record had when it was
        // removed, already qualified, else "Removed" — never the cid itself.
        function unresolved(cid) {
            const Removed_ = removed[recordCidOf(cid)];
            const text = Removed_?.name ?? (cid ? t('common.removed') : '');
            return { label: text, location: '', qualified: text };
        }

        // Location-aware label for any composite CID (cluster/endpoint/attr).
        // A cid names a specific endpoint (service), so resolve to that SERVICE
        // — even a multi-service device shows the exact service (location) here.
        // The bare device/product name is reserved for the multi-service card
        // header; everywhere else is service (location). Falls back to the
        // device label only when the cid names no service we can find (a
        // node-level cid, or the bridge node_cid fallback in deviceFromCid).
        //
        // A CONTAINER cid (Group / Kit) is handled first and separately: it is not
        // protocol-rooted, so it has no endpoint to walk down to and parseId can
        // say nothing about it. Containers ride in `devices` as synthetic entries
        // keyed by their own cid, which is the only thing that resolves them —
        // without this branch a watch watching a group named the group by raw cid.
        // The ":<attribute_id>" suffix a group source carries is stripped first.
        //
        // `within` is the kit the reader is already looking at: a member of THAT
        // kit is named by its own name alone. The kit and its location are the
        // page's subject, so "Crawl space → Humidity Sensor (Crawl space)" says
        // nothing "Humidity Sensor" does not.
        function fromCid(cid, { within = null } = {}) {
            const key = baseCid(cid);
            // A CALCULATED reading ("Calc.<uuid>") is named for itself, in the
            // place its host service is — "Dew point gap (Crawl Space)". It has
            // no endpoint to walk down to, and a watch can watch it by its bands.
            if (key && parseId(key).type_id === ENTITY.CALC) {
                for (const d of devices) {
                    if (isContainer(d) && !d.is_kit) continue;
                    for (const s of (d.services || [])) {
                        const Calc_ = (s.calc_readings || []).find(c => c.calc_cid === key);
                        if (!Calc_) continue;
                        const Host_ = serviceIdentity(s, d);
                        return resolveLabel({ baseLabel: Calc_.name, location_id: Host_.location_id, key },
                                            [], locations);
                    }
                }
                return unresolved(cid);
            }
            if (key && !isProtocolCid(key)) {
                const container = devices.find(d => d.device_cid === key);
                return container
                    ? resolveLabel(
                        { baseLabel: deviceLabel(container), location_id: container.location_id ?? null, key: container.device_cid },
                        devEntries, locations,
                      )
                    : unresolved(cid);
            }
            const d = deviceFromCid(key, devices);
            if (!d) return unresolved(cid);
            const endpoint_cid = parseId(key).endpoint_cid;
            const svc = (d.services || []).find(s => s.endpoint_cid === endpoint_cid);
            if (svc && within && svc.kit_cid === within) {
                const label = serviceLabel(svc);
                return { label, location: '', qualified: label };
            }
            if (svc) return resolveLabel(serviceIdentity(svc, d), svcEntries, locations);
            // A service gone from a device that is still here is named as the
            // service it was, not as the device it was on.
            if (endpoint_cid && removed[endpoint_cid]) return unresolved(cid);
            return resolveLabel(
                { baseLabel: deviceLabel(d), location_id: d.location_id ?? null, key: d.device_cid },
                devEntries, locations,
            );
        }

        return {
            device(d) {
                if (!d) return EMPTY;
                return resolveLabel(
                    { baseLabel: deviceLabel(d), location_id: d.location_id ?? null, key: d.device_cid },
                    devEntries, locations,
                );
            },
            service(s, parent) {
                if (!s) return EMPTY;
                return resolveLabel(serviceIdentity(s, parent), svcEntries, locations);
            },
            fromCid,

            // Labels for a LIST of cids — for messages that have to name what
            // they are talking about ("a device this watch uses is missing: Lamp
            // (Kitchen)"). Deduped AFTER resolution, because several cids on the
            // same service (two clusters of one endpoint) collapse to one label
            // and must be said once.
            //
            // A cid whose record is gone is named from the removed-records
            // ledger, via fromCid; one removed before the ledger existed reads
            // "Removed".
            fromCids(cids) {
                const labels = (cids || [])
                    .filter(Boolean)
                    .map(cid => fromCid(cid).qualified)
                    .filter(Boolean);
                return [...new Set(labels)];
            },

            // How the record a cid names went — 'deleted' (a person removed it
            // here) or 'missing' — or null when the ledger has no entry.
            removedHow(cid) {
                return removed[recordCidOf(cid)]?.how ?? null;
            },
        };
    }, [sig, t]); // eslint-disable-line react-hooks/exhaustive-deps

    return <LabelContext.Provider value={value}>{children}</LabelContext.Provider>;
}

export function useLabel() {
    const ctx = useContext(LabelContext);
    if (!ctx) throw new Error('useLabel must be used within LabelProvider');
    return ctx;
}
