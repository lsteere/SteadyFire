// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SAFETY INTERLOCKS
// ============================================================================
// A rule that REFUSES a command unless some other service's condition holds:
// never lock a door that is not closed, never open the water valve while the
// leak sensor is wet, never start the charger while the panel is near its limit.
//
// Why it lives at the command layer rather than on a watch: every condition in
// this system belongs to the Watch — the thing that FIRES. A routine can only
// do, never ask. So "don't lock an open door" had nowhere to live, and the only
// way to express it was to restate it on every watch that can reach the lock.
// That is the duplicate-logic trap in its purest form: the copy you forget is
// the one that snaps the bolt. And no amount of watch-side care covers a manual
// card tap or an MCP command, which is the case that decided it.
//
// ⚠ IT IS NOT DOOR-SPECIFIC, and nothing in here knows what a lock is. Both
// sides of a rule are plain cids: the GUARDED side is (cluster_cid,
// command_name), the CONDITION side is any target_cid in the house, compared
// with the same operator vocabulary a watch source uses. Unrelated node,
// protocol and room are all fine.
//
// ★ FAIL-CLOSED, AND IT IS FREE. The rule is phrased as "permit only when the
// condition MATCHES", so every way of not knowing collapses to one answer:
// matchesCondition returns false for a null value and false for an operator it
// does not recognise. An offline sensor, a disabled sensor, one that has never
// reported, and one that was DELETED all take the same path and produce the
// same refusal. That is why there is no dangling-flag column anywhere in this
// feature — a deleted sensor is just a permanent case of "can't read it", and
// storing a flag to say so would have meant inventing a second concept whose
// only job was to reproduce what falling through already does.
//
// Fail-OPEN is what would cost code: it has to tell "unreadable" apart from
// "false" first. A per-rule choice is a purely additive column whose default
// preserves this behaviour, so it can arrive the day a rule actually wants it
// (a charger interlocked on a panel meter would rather charge than brick).
//
// ⚠ ROWS ARE AND-ed. Every enabled rule for a (cluster_cid, command_name) must
// pass. An OR would arrive the way watch_mod's did — a grouping column, where
// the grouping IS the operator — not a second boolean shape in here.
// ============================================================================

import { matchesCondition, COMPARISON_OPERATORS } from './Severity.js';
import { parseId } from './cid.js';
import { isEnabled } from './Utils.js';

/**
 * Evaluate every interlock guarding one command.
 *
 * Pure: it is handed the rules and a reader, and touches no database and no
 * index. That is what makes the fail-closed promise testable under plain node
 * rather than something asserted in a comment.
 *
 * @param {Array<object>} rules       - the rules for this (cluster_cid, command_name)
 * @param {(cid: string) => *} readValue - current value of a target cid, or null/undefined
 * @returns {{blocked: boolean, rule: object|null, target_cid: string|null}}
 */
export function evaluateInterlocks(rules, readValue) {
    for (const rule of rules || []) {
        // A rule switched off is not a rule. This is the ONLY way an interlock
        // stops applying — there is deliberately no path where failing to
        // resolve one lets the command through.
        if (!isEnabled(rule.enabled)) continue;

        const value = readValue(rule.target_cid);

        // ★ THE WHOLE GUARD IS THIS POLARITY. Permit on a match; refuse on
        // anything else, including not knowing. Inverting it to "block when the
        // condition matches" would read the same to a skim and fail OPEN on
        // every unreadable sensor.
        if (!matchesCondition(rule, value)) {
            return { blocked: true, rule, target_cid: rule.target_cid };
        }
    }

    return { blocked: false, rule: null, target_cid: null };
}

/**
 * What a rule guards: a command by name, or an attribute by id.
 *
 * @param {{guard_kind?: string, command_name?: string, attribute_id?: number}} rule
 * @returns {string}
 */
export function guardOp(rule) {
    return rule.guard_kind === 'attribute' ? String(rule.attribute_id) : rule.command_name;
}

/**
 * The map key for one guarded operation on a cluster.
 *
 * ⚠ THE KIND IS PART OF THE KEY, not decoration. A cluster can carry a command
 * and an attribute whose names collide, and without the kind a rule written
 * about one would silently guard the other — in whichever direction the
 * collision happened to fall. It is also what stops an interlock on LockDoor
 * from reaching an attribute write and refusing the unlock that gets somebody
 * out of the house.
 *
 * @param {string} cluster_cid
 * @param {string} guard_kind - 'command' | 'attribute'
 * @param {string} op         - the command's name, or the attribute's id
 * @returns {string}
 */
export function interlockKey(cluster_cid, guard_kind, op) {
    return `${guard_kind}|${cluster_cid}|${op}`;
}

/**
 * Why this rule cannot be saved, or null when it can.
 *
 * ★ VALIDATED HERE RATHER THAN ONLY IN THE SCHEMA, because every way of getting
 * a rule wrong produces the same symptom — a service that refuses forever —
 * and a service that refuses forever is indistinguishable from broken hardware
 * by anyone who did not write the rule. The CHECK constraint on
 * service_interlock is a backstop on one column of one table; this is the
 * sentence a person can act on.
 *
 * @param {object} rule
 * @returns {string|null}
 */
export function invalidInterlockReason(rule) {
    if (!rule?.cluster_cid) return 'A rule must say what it guards';
    if (!rule?.target_cid)  return 'A rule must say what condition it reads';

    const kind = rule.guard_kind ?? 'command';
    if (kind !== 'command' && kind !== 'attribute') {
        return `guard_kind must be 'command' or 'attribute', got "${kind}"`;
    }

    // ⚠ The two kinds need different halves of the row. A rule saved with
    // neither would key on the string "undefined", match nothing, and sit in
    // the editor looking like a guard that is switched on.
    if (kind === 'command'   && !rule.command_name) {
        return 'command_name is required when guarding a command';
    }
    if (kind === 'attribute' && rule.attribute_id == null) {
        return 'attribute_id is required when guarding an attribute write';
    }

    const op = rule.comparison_operator ?? 'eq';
    if (!COMPARISON_OPERATORS.has(op)) return `Unknown comparison operator "${op}"`;

    // ★ A SERVICE MAY NOT INTERLOCK ON ITSELF. The condition is read at the
    // moment the command is sent, and judged against the very state the command
    // exists to CHANGE — so "permit On only while On" refuses every time, and
    // "permit On only while Off" is a guard that can never fire. Both are traps
    // a person writes once and cannot see from the row afterwards.
    const guarded = parseId(rule.cluster_cid).endpoint_cid;
    const target  = parseId(rule.target_cid).endpoint_cid;
    if (guarded && guarded === target) {
        return 'A service cannot be interlocked on its own state';
    }

    return null;
}
