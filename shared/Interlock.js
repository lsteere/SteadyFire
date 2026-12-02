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
// command_name), the CONDITION side is any target_cid on the server, compared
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
// ⚠ ROWS ARE AND-ed. Every enabled rule for a (cluster_cid, command_name) that
// applies to the value being set (guardApplies) must pass. An OR would arrive the way watch_mod's did — a grouping column, where
// the grouping IS the operator — not a second boolean shape in here.
// ============================================================================

import { matchesCondition, COMPARISON_OPERATORS, isRangeOperator } from './Severity.js';
import { parseId, splitAttrSuffix, isGroupCid } from './cid.js';
import { isEnabled } from './Utils.js';

/**
 * Evaluate every interlock guarding one command.
 *
 * Pure: it is handed the rules and a reader, and touches no database and no
 * index. That is what makes the fail-closed promise testable under plain node
 * rather than something asserted in a comment.
 *
 * ★ A RULE READS A LIST. A cluster target is a list of one; a GROUP target
 * (target_type 'group') is one reading per member, and EVERY member must pass.
 * An empty list — a group with no members, or one that was deleted — refuses:
 * "every member of nothing is Dry" is true, and a valve opened on it is not.
 *
 * @param {Array<object>} rules - the rules for this (cluster_cid, op)
 * @param {(rule: object) => Array<{cid: string, value?: *}>} readValues
 *        - the rule's readings now; a missing or null value is "can't tell"
 * @returns {{blocked: boolean, rule: object|null, target_cid: string|null, empty?: true}}
 *          target_cid is the READING that failed (a group's member, not the group)
 */
export function evaluateInterlocks(rules, readValues) {
    for (const rule of rules || []) {
        // A rule switched off is not a rule. This is the ONLY way an interlock
        // stops applying — there is deliberately no path where failing to
        // resolve one lets the command through.
        if (!isEnabled(rule.enabled)) continue;

        const readings = readValues(rule) ?? [];
        if (readings.length === 0) {
            return { blocked: true, rule, target_cid: rule.target_cid, empty: true };
        }

        // ★ THE WHOLE GUARD IS THIS POLARITY. Permit on a match; refuse on
        // anything else, including not knowing. Inverting it to "block when the
        // condition matches" would read the same to a skim and fail OPEN on
        // every unreadable sensor.
        const failed = readings.find(R_ => !matchesCondition(rule, R_.value));
        if (failed) return { blocked: true, rule, target_cid: failed.cid };
    }

    return { blocked: false, rule: null, target_cid: null };
}

/**
 * Does this rule apply to a command or write carrying `value`?
 *
 * A rule may guard only SOME values — "mode, when set to anything but Off" —
 * through its guard columns (guard_operator / guard_value / guard_threshold),
 * the same three-column condition its target side uses. A rule with no
 * guard_operator guards every value, which is what every rule did before
 * migration 5027.
 *
 * ★ FAIL-CLOSED ON THIS SIDE TOO: an unknown value, or an operator this does
 * not recognise, means the rule APPLIES. Only a null guard_operator means
 * "any value"; not knowing never means "no match". Inverting that would let a
 * command whose value cannot be told slip past the one rule written for it.
 *
 * ★ A NUMBER IS COMPARED AS A NUMBER. The comparison is on text, so a guard on
 * 4 missed "4.0" and " 4". A value that is not a number at all, against a guard
 * that is, cannot be told — so the rule applies.
 *
 * @param {object} rule
 * @param {*} value - the value being set, or null when there is none / it is unknown
 * @returns {boolean}
 */
export function guardApplies(rule, value) {
    const op = rule.guard_operator;
    if (op == null) return true;
    if (value === null || value === undefined) return true;
    if (!COMPARISON_OPERATORS.has(op)) return true;
    if (typeof value === 'object') return true;

    let set = value;
    if (_isNumeric(rule.guard_value)) {
        if (typeof value !== 'boolean' && !_isNumeric(value)) return true;
        set = Number(value);
    }
    return matchesCondition({
        comparison_operator: op,
        internal_value:      rule.guard_value,
        threshold_value:     rule.guard_threshold,
    }, set);
}

function _isNumeric(value) {
    return String(value ?? '').trim() !== '' && Number.isFinite(Number(value));
}

/**
 * Does reading `reading_cid` mean reading what the guarded action CHANGES?
 *
 * ★ JUDGED BY ATTRIBUTE, NOT BY SERVICE. A lock with its own door sensor
 * reports DoorState (257/3) beside LockState (257/0) on one cluster, and
 * "LockDoor only while DoorState is closed" is a rule worth having. What is
 * refused is a rule that reads the attribute its own action moves: it is read
 * at the moment the command is sent, so "permit On only while On" refuses
 * every time and "permit On only while Off" can never fire.
 *
 * @param {string} guard_cluster_cid
 * @param {Array<number|string>|null} changes - the attribute ids the guarded
 *        action changes on that cluster; null when it cannot be told, which
 *        refuses the WHOLE cluster
 * @param {string} reading_cid - an attribute cid
 * @returns {boolean}
 */
export function readsOwnChange(guard_cluster_cid, changes, reading_cid) {
    if (!guard_cluster_cid || !reading_cid) return false;
    const { cluster_cid, attribute_id } = parseId(reading_cid);
    if (cluster_cid !== guard_cluster_cid) return false;
    if (changes == null) return true;
    return changes.map(String).includes(String(attribute_id));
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
 * by anyone who did not write the rule. The CHECK constraints on
 * service_interlock are a backstop; this is the sentence a person can act on.
 *
 * @param {object} rule
 * @param {Array<number|string>|null} changes - what the guarded action changes
 *        on its cluster (readsOwnChange); null = cannot be told = the whole cluster
 * @returns {string|null}
 */
export function invalidInterlockReason(rule, changes = null) {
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

    const target_type = rule.target_type ?? 'cluster';
    if (target_type !== 'cluster' && target_type !== 'group') {
        return `target_type must be 'cluster' or 'group', got "${target_type}"`;
    }
    // A group target is "<group cid>:<attribute id>" — every member's reading
    // of that attribute. Either half missing reads as nothing, forever, and
    // refuses every command with no visible reason.
    const { cid: base, attribute_id: group_attr } = splitAttrSuffix(rule.target_cid);
    if (target_type === 'group' && (!isGroupCid(base) || group_attr == null)) {
        return 'A group condition must name a group and a reading';
    }
    if (target_type === 'cluster' && isGroupCid(base)) {
        return 'A group condition must say it is a group';
    }

    // The guarded side's value condition: the same rules the target side keeps.
    if (rule.guard_operator != null) {
        // ⚠ A COMMAND'S VALUE IS NOT ONE VALUE. MoveToLevel carries a level, a
        // transition time and option masks, and a condition that does not say
        // which argument it means cannot be judged. A setting is one value.
        if (kind !== 'attribute') return 'Only a setting can be guarded by the value it is set to';
        if (!COMPARISON_OPERATORS.has(rule.guard_operator)) {
            return `Unknown comparison operator "${rule.guard_operator}"`;
        }
        if (rule.guard_value == null || rule.guard_value === '') {
            return 'A rule that guards some values must say which';
        }
        if (isRangeOperator(rule.guard_operator)
            && (rule.guard_threshold == null || rule.guard_threshold === '')) {
            return 'A range needs both ends';
        }
    }

    // ★ A RULE MAY NOT READ WHAT ITS OWN ACTION CHANGES (readsOwnChange). A
    // group's members are checked by the caller, who can see the group.
    if (target_type === 'cluster' && readsOwnChange(rule.cluster_cid, changes, rule.target_cid)) {
        return 'A rule cannot read what its own action changes';
    }

    return null;
}
