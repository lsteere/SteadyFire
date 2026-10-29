// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// KIT TYPES — which services make a kit (design/Kit_Types_Design.md)
// ============================================================================
// THE ONE RULE, shared by the server (adding a member, boot adoption of a kit
// with no type) and the client (the kit editor's pickers, "Combine into a
// kit"). A kit type is a TYPE — a row of endpoint_type_dict under the
// protocol 'Kit' — plus ROLES, each a set of eligible clusters:
//
//   Type_ = { endpoint_type_id, name, primary_cluster_id,
//             roles: [{ role, sort, min_count, max_count, clusters: [cluster_id, …] }] }
//
// Its calculated attributes are not the type's: they follow the members'
// capability (shared/Calc.js calcsFrom), like a single service's.
//
// A service is described here by its HEADLINE cluster alone. It fills a role
// when that cluster is one of the role's, and NO TWO MEMBERS SHARE ONE — so a
// member's role is derived, never stored, and an image rule naming a cluster
// names exactly one member.
// ============================================================================

/** A kit's cid is "Kit.<uuid>", so its type lives under this protocol. */
export const KIT_PROTOCOL = 'Kit';

/** The role a headline cluster fills in this type, or null. */
export function roleOf(Type_, cluster_id) {
    return (Type_?.roles || []).find(R_ => R_.clusters.includes(Number(cluster_id))) ?? null;
}

/**
 * Why a service with this headline cluster cannot join a kit whose members
 * have `clusters` — an i18n key with the role it concerns — or null.
 *
 * @param {object}   Type_
 * @param {number[]} clusters   - the members' headline clusters now
 * @param {?number}  cluster_id - the newcomer's
 * @returns {{ key: string, role?: string }|null}
 */
export function memberProblem(Type_, clusters, cluster_id) {
    if (cluster_id == null) return { key: 'kit.problem_no_headline' };
    const R_ = roleOf(Type_, cluster_id);
    if (!R_) return { key: 'kit.problem_ineligible' };
    if (clusters.map(Number).includes(Number(cluster_id))) return { key: 'kit.problem_duplicate', role: R_.role };
    const filled = clusters.filter(c => R_.clusters.includes(Number(c))).length;
    if (R_.max_count != null && filled >= R_.max_count) return { key: 'kit.problem_full', role: R_.role };
    return null;
}

/**
 * What is wrong with a kit as it stands — the first problem, or null when it
 * is complete: every member fills a role, none shares a headline, every role
 * between its minimum and its maximum.
 *
 * @param {object}   Type_
 * @param {Array<?number>} clusters - each member's headline cluster (null: unknown)
 * @returns {{ key: string, role?: string }|null}
 */
export function kitProblem(Type_, clusters) {
    if (!Type_) return { key: 'kit.problem_no_type' };
    const seen = [];
    for (const c of clusters) {
        const problem = memberProblem(Type_, seen, c);
        if (problem && problem.key !== 'kit.problem_full') return problem;
        seen.push(Number(c));
    }
    for (const R_ of _sorted(Type_.roles)) {
        const n = seen.filter(c => R_.clusters.includes(c)).length;
        if (n < R_.min_count) return { key: 'kit.problem_missing', role: R_.role };
        if (R_.max_count != null && n > R_.max_count) return { key: 'kit.problem_full', role: R_.role };
    }
    return null;
}

/**
 * The headline cluster of a kit: the type's own when a member has it, else
 * the first member present in role order (Air Quality Sensor: temperature,
 * then humidity, …). Null with no members.
 */
export function headlineCluster(Type_, clusters) {
    const have = clusters.map(Number);
    if (Type_?.primary_cluster_id != null && have.includes(Type_.primary_cluster_id)) return Type_.primary_cluster_id;
    for (const R_ of _sorted(Type_?.roles)) {
        for (const c of R_.clusters) if (have.includes(c)) return c;
    }
    return null;
}

/** The types these members make a complete kit of, in type order. */
export function fittingTypes(Types_, clusters) {
    return (Types_ || []).filter(T_ => !kitProblem(T_, clusters))
        .sort((a, b) => a.endpoint_type_id - b.endpoint_type_id);
}

function _sorted(roles) {
    return [...(roles || [])].sort((a, b) => a.sort - b.sort);
}
