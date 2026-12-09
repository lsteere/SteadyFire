// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// labels.js
// ============================================================================
// The NAME a person reads for a device, a service or a location.
//
// Identity = TYPE + LOCATION, not a hand-entered name. A name is an optional
// override. The BASE label (deviceLabel/serviceLabel) is the type/name half;
// the location half + collision handling live in resolveLabel(), surfaced to
// components through the useLabel() hook (context/LabelContext.jsx).
//   • serviceLabel(svc)   → name override, else the formatted endpoint type.
//   • deviceLabel(device) → name override, else product/vendor identity, else
//                           the generic marker; group/kit: its own name. The
//                           service count does NOT enter into it — see the ⚠ on
//                           deviceLabel for why it used to.
//   • resolveLabel(...)   → { label, location, qualified } parsed parts, with
//                           the full location path + an ordinal only when
//                           two peers are truly identical.
// All UI goes through these — no labels are hand-assembled at call sites.
// ============================================================================

import { formatPascalCase } from '../../../shared/Shared.js';
import { isContainer } from './helpers.js';
import { stripAutoName, hardwareName, qualifyLabel, locationPathParts, locationPathFull } from '../../../shared/Utils.js';
import { parseId } from '../../../shared/cid.js';
import { SUBSYSTEMS } from '../../../shared/Subsystems.js';
import { COMPARISONS } from '../../../shared/Severity.js';

/**
 * Base display label for a service (endpoint) — the type/name half only.
 * The service's own name is an optional override; otherwise the endpoint type,
 * formatted for humans ("OnOffLight" → "On Off Light").
 *
 * ★ A PROTOCOL-PROVIDED NAME RIDES IN PARENTHESES after the type, never instead
 * of it: "Annunciator (Kitchen Speaker)". It is a name the user already gave the
 * same hardware somewhere else (the Pi's audio device card), so it distinguishes
 * two otherwise identical services by something they chose — where resolveLabel
 * would otherwise fall through to an ordinal derived from a cid hash. Two
 * speakers on one machine share a type and have no location, which is exactly
 * the case that produced "Annunciator 1" and "Annunciator 2".
 *
 * The user's own name still wins outright: once they name the service, that IS
 * the service, and appending the borrowed name would only argue with them.
 *
 * ★ A SERVICE NOBODY HAS NAMED NOW HAS A STORED NAME ANYWAY — the server writes
 * the line below into device_service.name and marks it "·" (shared/Utils.js).
 * That marked text is shown AS IT IS, marker included, exactly as a watch card
 * shows its derived name: the glyph is how a user tells a name the system wrote
 * from one they typed, which is the entire reason the names are stored.
 *
 * The computation stays as the fallback rather than becoming dead code. A row
 * reaches here unnamed in two ordinary cases — a service created since the last
 * sweep, and one whose endpoint was not indexed when the sweep ran — and in both
 * a card should read normally instead of blank.
 *
 * @param {object} svc - service object (from DEVICE_GET_ALL services array)
 * @returns {string}
 */
export function serviceLabel(svc) {
    if (svc?.name) return svc.name;

    const type = (svc?.endpoint_type_name && formatPascalCase(svc.endpoint_type_name)) || 'Service';
    return svc?.provided_name ? `${type} (${svc.provided_name})` : type;
}

/**
 * Comparator for anything listed by the name a user reads.
 *
 * ⚠ SORTS ON THE TEXT, NOT THE MARKER. "·" sorts ahead of every letter, so a
 * raw localeCompare clumps every auto-named row at the top of the list — and
 * once services name themselves that is most of the device list, alphabetical
 * in name only.
 */
export function compareLabels(a, b) {
    return stripAutoName(a).localeCompare(stripAutoName(b), undefined, { sensitivity: 'base' });
}


/**
 * Base display label for a device — the type/name half only (no location).
 *
 * ⚠ ONE CHAIN, NO SERVICE COUNT. Its stored name leads (auto or not — the SERVER
 * derives that name through the very rule below, so a swept row already holds
 * this answer and the card, the page hero and the rename box all read one
 * string); the hardware's name (hardwareName) is the fallback for a row the sweep has not
 * reached; the generic marker is the last resort.
 *
 * A device with ONE service used to answer with THAT SERVICE'S name instead,
 * because the card was the service. That is what made a single-service device
 * unable to hold a name of its own, and it is gone — the device row carries the
 * vendor identity now (AutoName._deriveDevice) and the service carries its type,
 * so both levels have a name and the card can show the two of them.
 *
 * Groups and kits are abstract, so they keep their own typed name and their own
 * generic markers.
 *
 * Location + collision handling are layered on by resolveLabel(); this stays the
 * pure type/name half so non-UI callers (sort, search) can use it directly.
 *
 * @param {object} device  - device object (from DEVICE_GET_ALL)
 * @returns {string}
 */
export function deviceLabel(device) {
    if (!device) return 'Unnamed';
    if (device.is_group) return device.name || 'Group';
    if (device.is_kit) return device.name || 'Kit';
    // Matches AutoName's `fallback` for the device deriver, so the text a card
    // shows before the first sweep is the text the sweep then stores.
    return device.name || hardwareName(device) || 'Device';
}

/**
 * Compose the location-aware label for one target against a peer set. The
 * location is ALWAYS the full root→leaf path — the same form on every surface,
 * server text included (cidName), so one device never reads two ways. An
 * ordinal is appended only when a peer is truly identical (same label + same
 * full path), which is the duplex-outlet case the path cannot separate.
 *
 * (It used to show the shortest leaf-anchored suffix that kept the target
 * distinct, with a full-path option for picklists. The same device then read
 * differently screen to screen; removed by user decision, 2026-10-21.)
 *
 * Items are reduced to { baseLabel, location_id, key } so this stays generic
 * over devices and services; useLabel() builds those entries.
 *
 * @param {{baseLabel:string, location_id:?number, key:string}} target
 * @param {Array<{baseLabel:string, location_id:?number, key:string}>} peers
 *        the twin universe — MUST include target.
 * @param {object[]} locations
 * @returns {{label:string, location:string, qualified:string}}
 */
export function resolveLabel(target, peers, locations) {
    const location = locationPathFull(target.location_id, locations);

    // Ordinal: only when a peer shares the same base label AND the same full path.
    let label = target.baseLabel;
    const twins = (peers || []).filter(p =>
        p.baseLabel === target.baseLabel && locationPathFull(p.location_id, locations) === location);
    if (twins.length > 1) {
        const ordered = twins.slice().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
        const idx = ordered.findIndex(p => p.key === target.key);
        if (idx >= 0) label = `${target.baseLabel} ${idx + 1}`;
    }

    return { label, location, qualified: qualifyLabel(label, location) };
}

// qualifyLabel moved to shared/Utils.js once the SERVER needed it too: cidName()
// resolves device names for logs, alerts and auto-generated names, and those must
// carry the same "Name (Location)" punctuation as the UI. Re-exported here so the
// client keeps importing its display helpers from one place.
export { qualifyLabel, locationPathParts, locationPathFull };

/**
 * Resolve the device that owns any composite CID (cluster, endpoint, attribute…).
 *
 * Extracts the endpoint_cid (first 4 segments) and matches against the device
 * list. Bridged devices match by endpoint_cid through device.services (not by
 * node_cid, which is shared with the bridge). Falls back to a non-bridge device
 * on the same node, then null. Shared by deviceNameFromCid() and useLabel().fromCid().
 *
 * @param {string}   cid      - any composite CID
 * @param {object[]} devices  - device list (from DEVICE_GET_ALL)
 * @returns {object|null}
 */
export function deviceFromCid(cid, devices) {
    if (!cid || !devices?.length) return null;
    const { endpoint_cid, node_cid, depth } = parseId(cid);
    // A bare node cid (online/offline rows) has no endpoint: matched by node.
    if (depth < 3) return null;
    return (endpoint_cid && devices.find(d => (d.services || []).some(s => s.endpoint_cid === endpoint_cid)))
        ?? devices.find(d => d.node_cid === node_cid && !d.bridge_cid)
        ?? null;
}

/**
 * Base (location-less) device name from any composite CID. For the
 * location-aware form use useLabel().fromCid(cid).qualified.
 *
 * Empty when no device owns it — never the cid, which must not reach the UI.
 *
 * @param {string}   cid      - any composite CID
 * @param {object[]} devices  - device list (from DEVICE_GET_ALL)
 * @returns {string}
 */
export function deviceNameFromCid(cid, devices) {
    const device = deviceFromCid(cid, devices);
    return device ? deviceLabel(device) : '';
}

/**
 * One row per SERVICE across the real devices — the body every "pick a service"
 * picklist is built from (the routine editor's action targets, the watch
 * editor's sources, the interlock's condition services).
 *
 * What each caller still decides is `include`: which services its picker can
 * use. Everything else is the same question every time and lives here — a
 * bridge, a group and a kit are excluded because none is a thing with a state
 * or a command of its own, a REMOVED device is excluded because it has left the
 * fabric, and the label is the full location path, which is what a picklist row
 * needs (the minimal suffix is for a card, where the context is already on
 * screen). The rows come out in the shape deviceOrGroupOption consumes; sort
 * them with byDeviceName, both in parts/deviceComponents.jsx.
 *
 * ⚠ `label` and `imageKey` are ARGUMENTS rather than imports. The labeller is
 * context-bound (useLabel().service), and serviceImageKey lives in Icons.jsx —
 * importing that here would put JSX in a module two tests load under plain node.
 *
 * `kits` — a picker that can read a kit offers the KIT in place of its members
 * (design/Ranges_Design.md §5.5: absorbed members leave the pickers and the
 * kit stands in). Only the watch editor can, so far; elsewhere the members are
 * still offered and the kit is not.
 *
 * @param {object[]} devices           - device list (from DEVICE_GET_ALL)
 * @param {object}   resolvers
 * @param {Function} resolvers.label   - useLabel().service
 * @param {Function} resolvers.imageKey- Icons.serviceImageKey
 * @param {Function} [resolvers.include] - (service, device) => boolean
 * @param {boolean}  [resolvers.kits]  - offer each kit, and not its members
 * @returns {object[]} { node_cid, endpoint_cid, name, location, image_key, endpoint_type_name }
 */
export function serviceRows(devices, { label, imageKey, include = () => true, kits = false } = {}) {
    const out = [];
    for (const d of (devices || [])) {
        if (d.is_bridge || (isContainer(d) && !(kits && d.is_kit))) continue;
        if (d.status === 3) continue;   // removed — gone from the fabric
        for (const s of (d.services || [])) {
            if (kits && s.kit_cid) continue;
            if (!include(s, d)) continue;
            const { label: name, location } = label(s, d);
            out.push({
                node_cid:           d.node_cid,
                endpoint_cid:       s.endpoint_cid,
                name,
                location,
                image_key:          imageKey(s),
                // The routine editor's action picker asks this TYPE for its word
                // for a command — an annunciator says Start where a lamp says On.
                endpoint_type_name: s.endpoint_type_name ?? null,
            });
        }
    }
    return out;
}
/**
 * A subsystem's name in front of a person. Matter, YoLink and Bluetooth are
 * brand names and are not translated; the rest are.
 *
 * ★ ONE MAP for the System Monitor's status pips and a routine If step that
 * tests a subsystem, so "Voice" on the pip is "Voice" in the routine.
 *
 * @param {string}   key - a shared/Subsystems.js key
 * @param {Function} t
 * @returns {string}
 */
export function subsystemName(key, t) {
    const S_ = SUBSYSTEMS.find(s => s.key === key);
    if (!S_) return key;
    return S_.i18n ? t(S_.i18n) : S_.label;
}

/**
 * "⚠ Broken — deleted: Garage Door" / "— missing: …" / both, for the targets
 * of a broken step: the routine editor's step line and a linked routine's row
 * say it the same way. Deleted means a person removed it here; anything else
 * gone is missing (the removed-records ledger, through useLabel().removedHow).
 *
 * @param {string[]} cids  - the gone targets (dangling_cid); may be empty
 * @param {object}   labeler - useLabel()
 * @param {Function} t
 * @returns {string}
 */
export function brokenRefsText(cids, labeler, t) {
    const names = deleted => [...new Set(cids
        .filter(cid => (labeler.removedHow(cid) === 'deleted') === deleted)
        .map(cid => labeler.fromCid(cid).qualified))].join(', ');
    const deleted = names(true);
    const missing = names(false);
    if (deleted && missing) return t('common.broken_deleted_missing', { deleted, missing });
    if (deleted) return t('common.broken_deleted', { refs: deleted });
    return t('common.broken_missing', { refs: missing || t('common.unknown_ref') });
}

/**
 * A comparison operator in the app's words — "is above", "is not". The one
 * table is shared/Severity.js COMPARISONS; every editor that asks for a
 * comparison says it through here, so a watch and an If cannot word one
 * operator two ways. Pass as comparisonText's `wordsOf`.
 *
 * @param {Function} t
 * @returns {(op: string) => string}
 */
export function comparisonWords(t) {
    return op => {
        const C_ = COMPARISONS.find(c => c.op === op);
        return C_ ? t(C_.i18n) : op;
    };
}

/**
 * How one value of a device event's field reads, in the app's words.
 *
 * A field whose device says exactly what it can send (a button's press count)
 * carries `choices` in a protocol-neutral vocabulary — { presses },
 * { more_than_presses }, { position }, { person, slot } — worded here, so "0"
 * reads as "More than 2 presses" and a lock's "2" as "Cynthia", never as a
 * bare number. Any other value is a catalog name and is prettied as one.
 *
 * @param {object}   field - an event field ({ choices?, ... })
 * @param {string}   value
 * @param {Function} t
 * @returns {string}
 */
export function eventFieldValueLabel(field, value, t) {
    const C_ = (field?.choices ?? []).find(c => c.value === String(value));
    if (C_?.presses != null)           return t('watchedit.choice_presses', { count: C_.presses });
    if (C_?.more_than_presses != null) return t('watchedit.choice_presses_more', { count: C_.more_than_presses });
    if (C_?.position != null)          return t('watchedit.choice_position', { position: C_.position });
    if (C_?.slot != null)              return C_.person || t('accesscodes.unnamed', { index: C_.slot });
    return formatPascalCase(String(value ?? ''));
}

/**
 * Whether an event field names WHO did it — its choices are people (a lock's
 * code slots) rather than values of the event.
 *
 * @param {object} field - an event field ({ name, choices?, ... })
 * @returns {boolean}
 */
export function isWhoField(field) {
    return (field?.choices ?? []).some(c => c.slot != null);
}

/**
 * An event field's own name, in the app's words: "Who" for a field of people,
 * else its catalog name prettied ("Operation Source").
 *
 * @param {object}   field - an event field ({ name, choices?, ... })
 * @param {Function} t
 * @returns {string}
 */
export function eventFieldLabel(field, t) {
    return isWhoField(field) ? t('watchedit.field_who') : formatPascalCase(field?.name ?? '');
}

/**
 * The values chosen for one event field, as words: "Keypad or Fingerprint",
 * "1 press or 2 presses". Values in one field are ALTERNATIVES — the event
 * matches if it carries any of them — and "or" says so where a comma did not.
 *
 * @returns {string}
 */
export function eventFieldValuesText(field, values, t) {
    return (values ?? []).map(v => eventFieldValueLabel(field, v, t)).join(t('watchedit.values_or_join'));
}

/**
 * Why a device is dark, when the answer is not simply "it stopped answering":
 * its protocol is not running here, or the protocol's own list no longer has
 * it (the server's `protocol_down` / `unlisted`). The i18n key and its vars,
 * or null. Every surface that says Offline asks this, so they cannot disagree
 * — and none of them shows an "offline for" time beside it, because neither
 * case began with an outage that time could measure.
 *
 * @param {object} device - a device (or a container member) from DEVICE_GET_ALL
 * @returns {?{key: string, vars: object}}
 */
export function offlineWhy(device) {
    const down = device?.protocol_down;
    if (down) {
        return {
            key:  down.reason === 'off' ? 'status.protocol_off' : 'status.protocol_not_running',
            vars: { protocol: down.protocol },
        };
    }
    if (device?.unlisted) return { key: 'status.unlisted', vars: { protocol: device.protocol ?? '' } };
    return null;
}
