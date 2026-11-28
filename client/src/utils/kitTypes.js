// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// kitTypes.js — kit types in words (design/Kit_Types_Design.md)
// ============================================================================
// The rule is shared/KitTypes.js; this says it — a role and how many
// services fill it, "Opener · 1", "Measurement · 2 or more" — and applies it
// to the loaded device list: which service a member is, and which services
// may join. The kit page and the New Kit sheet both ask, so neither keeps its
// own copy of who may join.
// ============================================================================

import { memberProblem, roleOf } from '../../../shared/KitTypes.js';
import { isContainer } from './helpers.js';
import { serviceLabel, deviceLabel } from './labels.js';
import { stripAutoName } from '../../../shared/Utils.js';
import { signalOf, rssiQuality } from './Icons.jsx';

/** A role and its count, in words. */
export function kitRoleLabel(R_, t) {
    const role  = t(`kit.role_${R_.role}`);
    const count = R_.max_count == null ? t('kit.count_or_more', { count: R_.min_count })
        : R_.min_count === R_.max_count ? String(R_.min_count)
        : t('kit.count_between', { min: R_.min_count, max: R_.max_count });
    return `${role} · ${count}`;
}

/** A kit-type refusal (shared/KitTypes.js) in words. */
export function kitProblemText(problem, t) {
    return t(problem.key, { role: problem.role ? t(`kit.role_${problem.role}`) : '' });
}

/**
 * Why a group or kit write was refused, in words. The kit-type rule refuses
 * with its i18n key (server Kit.js KitProblem); anything else says its own.
 */
export function containerRefusal(error, t) {
    const msg = error?.message ?? '';
    return msg.startsWith('kit.') ? kitProblemText({ key: msg }, t) : (msg || t('common.save_failed'));
}

/**
 * A kit member, resolved LIVE from the device list: its service and the
 * device it sits on. A kit holds references, never copies. Null when the
 * service is not in the list.
 */
export function resolveKitMember(devices, endpoint_cid) {
    for (const d of (devices || [])) {
        if (isContainer(d)) continue;
        const svc = (d.services || []).find(s => s.endpoint_cid === endpoint_cid);
        if (svc) return { svc, dev: d };
    }
    return null;
}

/**
 * The devices a kit is made of, each once — two members can be services of
 * one device, and signal and battery are the device's, not the service's.
 */
export function kitUnits(kit, devices) {
    const seen = new Map();
    for (const { dev } of kitMembers(kit, devices)) {
        if (!seen.has(dev.device_cid)) seen.set(dev.device_cid, dev);
    }
    return [...seen.values()];
}

/**
 * The answering unit with the weakest signal, with that signal ({ rssi,
 * radio, mesh }), or null. Compared in BARS, each against its own radio's
 * bands: −95 dBm is a good LoRa link and a weak Thread one. An offline unit
 * shows no signal on its own badge, so it is not the kit's either — the card
 * says in words how many members are not answering.
 */
export function weakestSignal(units) {
    let worst = null;
    for (const dev of units) {
        if (dev.status !== 1) continue;
        const signal = signalOf(dev.signal_radio, dev.wifi_rssi, dev.mesh_rssi);
        if (!signal) continue;
        const quality = rssiQuality(signal.rssi, signal.radio);
        const weaker = !worst || quality < worst.quality
            || (quality === worst.quality && signal.radio === worst.signal.radio && signal.rssi < worst.signal.rssi);
        if (weaker) worst = { dev, signal, quality };
    }
    return worst && { dev: worst.dev, signal: worst.signal };
}

/** The answering unit with the lowest battery, or null. */
export function lowestBattery(units) {
    let worst = null;
    for (const dev of units) {
        if (dev.status !== 1 || dev.battery == null) continue;
        if (!worst || dev.battery < worst.battery) worst = dev;
    }
    return worst;
}

/**
 * A kit's signal and battery badges, as DeviceBadges props: the weakest and
 * the lowest of its devices, each titled with whose it is. The worst is where
 * the attention belongs; every device's own is behind the badge (the kit
 * page's history sheets).
 */
export function kitBadges(kit, devices, t) {
    const units = kitUnits(kit, devices);
    const weak  = weakestSignal(units);
    const low   = lowestBattery(units);
    return {
        wifiRssi:     weak && !weak.signal.mesh ? weak.signal.rssi : null,
        meshRssi:     weak?.signal.mesh ? weak.signal.rssi : null,
        radio:        weak?.signal.radio ?? null,
        signalTitle:  weak ? t('kit.weakest_signal', { name: deviceLabel(weak.dev), rssi: weak.signal.rssi }) : undefined,
        battery:      low?.battery ?? null,
        batteryTitle: low ? t('kit.lowest_battery', { name: deviceLabel(low), percent: low.battery }) : undefined,
    };
}

/**
 * A member's name INSIDE its kit — its own name, not the label resolver's
 * "Garage Door → Door Sensor", which names a member through its kit and on
 * the kit's own page says nothing.
 */
export function kitMemberLabel(svc) {
    return stripAutoName(serviceLabel(svc));
}

/**
 * A kit's members as { svc, dev }, live, in kit order — unresolvable ones
 * dropped. ★ THE ONE LIST every per-member section on a kit's pages walks
 * (design/Kit_Types_Design.md §11): a member has no service page of its own,
 * so whatever it needs shown is drawn from here.
 */
export function kitMembers(kit, devices) {
    return (kit?.members || [])
        .map(m => resolveKitMember(devices, m.endpoint_cid))
        .filter(Boolean);
}

/** Each member's headline cluster — what the type's roles are filled by. */
export function kitClusters(devices, endpoint_cids) {
    return (endpoint_cids || [])
        .map(cid => resolveKitMember(devices, cid)?.svc?.headline_cluster_id)
        .filter(c => c != null);
}

/**
 * The services that may join a kit of Type_ holding `endpoint_cids`: not
 * already a member, in no OTHER kit (one kit per service), and filling a role
 * of the type that still has room — only `role`, when one is named.
 *
 * @returns {Array<{svc, dev}>}
 */
export function kitCandidates(devices, Type_, endpoint_cids, { role = null, kit_cid = null } = {}) {
    if (!Type_) return [];
    const have  = new Set(endpoint_cids || []);
    const clusters = kitClusters(devices, endpoint_cids);
    const out = [];
    for (const dev of (devices || [])) {
        if (isContainer(dev)) continue;
        for (const svc of (dev.services || [])) {
            // A bridge's one service is its Aggregator, which is nothing to kit.
            if (!svc.endpoint_type_name || dev.is_bridge) continue;
            if (have.has(svc.endpoint_cid)) continue;
            if (svc.kit_cid && svc.kit_cid !== kit_cid) continue;
            if (memberProblem(Type_, clusters, svc.headline_cluster_id)) continue;
            if (role && roleOf(Type_, svc.headline_cluster_id)?.role !== role) continue;
            out.push({ svc, dev });
        }
    }
    return out;
}
