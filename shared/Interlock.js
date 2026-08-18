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

import { matchesCondition } from './Severity.js';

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
        if (rule.enabled === 0 || rule.enabled === false) continue;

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
