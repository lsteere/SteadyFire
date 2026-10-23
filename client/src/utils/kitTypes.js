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
import { serviceLabel } from './labels.js';
import { stripAutoName } from '../../../shared/Utils.js';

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
            if (!svc.endpoint_type_name || svc.icon_name === 'Aggregator') continue;
            if (have.has(svc.endpoint_cid)) continue;
            if (svc.kit_cid && svc.kit_cid !== kit_cid) continue;
            if (memberProblem(Type_, clusters, svc.headline_cluster_id)) continue;
            if (role && roleOf(Type_, svc.headline_cluster_id)?.role !== role) continue;
            out.push({ svc, dev });
        }
    }
    return out;
}
