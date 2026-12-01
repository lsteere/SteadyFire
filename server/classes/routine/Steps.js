// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ROUTINE STEPS — the one reader
// ============================================================================
// A routine step is a routine_action row plus the child rows hung on it: an
// If's tests (routine_condition), a Tell Someone step's channels and audience
// (routine_action_channel / routine_action_audience, migration 3073), and
// every step's arguments (routine_action_arg, migration 3074). Every
// child table is keyed by the step's execution_order, which is safe only
// because a routine's steps are always replaced wholesale.
//
// ★ EVERY READER OF A STEP GOES THROUGH HERE — the engine, the routine
// projection, AutoName, the question descriptor and the inventory. Each used to
// SELECT * and parse params itself, which is how a fifth reader gets the shape
// wrong. design/Json_Params_Removal_Design.md §4.
//
// On a loaded step:
//   conditions  an If's tests, in order
//   channels    a Tell Someone step's channels, in NOTIFY_CHANNELS order
//   audience    its email audience as the editor's tokens ('all',
//               'role:admin', 'user:User.…'), in the order picked
//   args        every step's arguments as one plain object — a command's, a
//               Tell Someone step's Play arguments, a write's `value` — with a
//               "?" as the bare mark and an object argument (a Color) put back
//               together from its parts. {} when it has none.
//
// ★ A step has no params (dropped in 3075): nothing about a step is JSON.
// ============================================================================

import { BLOCK, STEP } from '../../../shared/RoutineBlocks.js';
import { NOTIFY_CHANNELS, AUDIENCE_EVERYONE, AUDIENCE_ROLE_PREFIX, AUDIENCE_USER_PREFIX } from '../../../shared/Notify.js';
import { storedValue, readValue } from '../../../shared/RoutineParam.js';

/**
 * One routine's steps, in execution order, with their child rows attached.
 *
 * @param {object} db - Database or a transaction handle
 * @param {string} routine_cid
 * @returns {Promise<object[]>}
 */
export async function loadSteps(db, routine_cid) {
    const steps = await db.all(
        `SELECT * FROM routine_action WHERE routine_cid = ? ORDER BY execution_order`,
        [routine_cid]
    );
    await attachConditions(db, routine_cid, steps);
    await attachNotifyRows(db, steps, routine_cid);
    await attachArgs(db, steps, routine_cid);
    return steps;
}

/**
 * Hang each step's `args` on it. Like attachNotifyRows it takes rows from any
 * number of routines; `routine_cid` narrows the read.
 *
 * @param {object}   db
 * @param {object[]} actions - routine_action rows (routine_cid + execution_order)
 * @param {string}   [routine_cid]
 */
export async function attachArgs(db, actions, routine_cid = null) {
    if (!actions?.length) return actions;
    const rows = await db.all(
        `SELECT routine_cid, execution_order, name, part, value, value_type FROM routine_action_arg
         ${routine_cid ? 'WHERE routine_cid = ?' : ''} ORDER BY seq`,
        routine_cid ? [routine_cid] : []);

    const Args_ = new Map();
    for (const row of rows) {
        const key = `${row.routine_cid}\u0000${row.execution_order}`;
        if (!Args_.has(key)) Args_.set(key, {});
        const Of_   = Args_.get(key);
        const value = readValue(row.value, row.value_type);
        if (row.part == null) { Of_[row.name] = value; continue; }
        // A part of an object argument: the object is built as its parts arrive.
        if (Of_[row.name] === null || typeof Of_[row.name] !== 'object') Of_[row.name] = {};
        Of_[row.name][row.part] = value;
    }
    for (const step of actions) step.args = Args_.get(`${step.routine_cid}\u0000${step.execution_order}`) ?? {};
    return actions;
}

/**
 * Write one step's arguments — the writer's half of attachArgs, called by the
 * one step writer (_insertAction). A value is a scalar, null, the mark, or an
 * object of those (a Color); anything deeper is refused rather than stored as
 * text, because a value kept as JSON is the thing this table replaced.
 *
 * @param {object} tx
 * @param {string} routine_cid
 * @param {number} order - the step's execution_order
 * @param {object} args
 */
export async function insertArgRows(tx, routine_cid, order, args) {
    let seq = 0;
    const write = async (name, part, value) => {
        const { text, type } = value === null ? { text: null, type: 'null' } : storedValue(value);
        await tx.run(
            `INSERT INTO routine_action_arg (routine_cid, execution_order, seq, name, part, value, value_type)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [routine_cid, order, ++seq, name, part, text, type]);
    };
    for (const [name, value] of Object.entries(args ?? {})) {
        if (value === undefined) continue;
        if (value === null || typeof value !== 'object') { await write(name, null, value); continue; }
        if (Array.isArray(value)) throw new Error(`Argument ${name} is a list, which a step cannot store`);
        for (const [part, piece] of Object.entries(value)) {
            if (piece === undefined) continue;
            if (piece !== null && typeof piece === 'object') {
                throw new Error(`Argument ${name}.${part} is nested too deeply for a step to store`);
            }
            await write(name, part, piece);
        }
    }
}

/**
 * Hang each If row's tests on it, as `conditions`, in their saved order.
 *
 * @param {object}   db
 * @param {string}   routine_cid
 * @param {object[]} actions - routine_action rows, mutated in place
 */
export async function attachConditions(db, routine_cid, actions) {
    const Ifs_ = (actions || []).filter(a => a.action_type === BLOCK.IF);
    if (Ifs_.length === 0) return actions;

    const rows = await db.all(
        `SELECT * FROM routine_condition WHERE routine_cid = ?
          ORDER BY execution_order, seq`,
        [routine_cid]
    );
    for (const If_ of Ifs_) {
        If_.conditions = rows.filter(row => row.execution_order === If_.execution_order);
    }
    return actions;
}

/**
 * Hang each Tell Someone step's `channels` and `audience` on it.
 *
 * Takes rows from any number of routines, so the inventory can load every step
 * on the server with one query per table. `routine_cid` narrows the reads when
 * the rows are one routine's.
 *
 * @param {object}   db
 * @param {object[]} actions - routine_action rows (routine_cid + execution_order)
 * @param {string}   [routine_cid]
 */
export async function attachNotifyRows(db, actions, routine_cid = null) {
    const Notify_ = (actions || []).filter(a => a.action_type === STEP.NOTIFY);
    if (Notify_.length === 0) return actions;

    const where = routine_cid ? ' WHERE routine_cid = ?' : '';
    const args  = routine_cid ? [routine_cid] : [];
    const channels = await db.all(
        `SELECT routine_cid, execution_order, channel FROM routine_action_channel${where}`, args);
    const audience = await db.all(
        `SELECT routine_cid, execution_order, kind, role, user_cid FROM routine_action_audience${where}
          ORDER BY seq`, args);

    const key = (row) => `${row.routine_cid}\u0000${row.execution_order}`;
    const byStep = (rows, valueOf) => {
        const Lists_ = new Map();
        for (const row of rows) {
            if (!Lists_.has(key(row))) Lists_.set(key(row), []);
            Lists_.get(key(row)).push(valueOf(row));
        }
        return Lists_;
    };
    const Channels_ = byStep(channels, row => row.channel);
    const Audience_ = byStep(audience, _audienceToken);

    for (const step of Notify_) {
        const ticked = Channels_.get(key(step)) ?? [];
        // Known channels in the editor's order; an unknown one stays, last, so
        // notifyProblem can refuse it rather than it vanishing.
        step.channels = [...NOTIFY_CHANNELS.filter(c => ticked.includes(c)),
                         ...ticked.filter(c => !NOTIFY_CHANNELS.includes(c))];
        step.audience = Audience_.get(key(step)) ?? [];
    }
    return actions;
}

/**
 * Write one Tell Someone step's channels and audience. The writer's half of
 * attachNotifyRows, called by the one step writer (_insertAction).
 *
 * @param {object}   tx
 * @param {string}   routine_cid
 * @param {number}   order     - the step's execution_order
 * @param {string[]} channels
 * @param {string[]} audience  - the editor's tokens, already normalized
 */
export async function insertNotifyRows(tx, routine_cid, order, channels, audience) {
    for (const channel of new Set(channels ?? [])) {
        await tx.run(
            `INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES (?, ?, ?)`,
            [routine_cid, order, channel]);
    }
    let seq = 0;
    for (const token of audience ?? []) {
        const Row_ = _audienceRow(token);
        if (!Row_) continue;
        await tx.run(
            `INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [routine_cid, order, ++seq, Row_.kind, Row_.role, Row_.user_cid]);
    }
}

/**
 * Delete a routine's steps and every child row they own — the one list of
 * those tables, so a replace or a routine delete cannot leave one behind.
 *
 * @param {object} db - Database or a transaction handle
 * @param {string} routine_cid
 */
export async function deleteSteps(db, routine_cid) {
    for (const table of ['routine_action', 'routine_condition', 'routine_action_channel',
                         'routine_action_audience', 'routine_action_arg']) {
        await db.run(`DELETE FROM ${table} WHERE routine_cid = ?`, [routine_cid]);
    }
}

// The editor's token for a stored audience row, and back. The tokens are what
// the picker, normalizeAudience and Notification._resolveAudience speak.
function _audienceToken({ kind, role, user_cid }) {
    if (kind === 'role') return `${AUDIENCE_ROLE_PREFIX}${role}`;
    if (kind === 'user') return `${AUDIENCE_USER_PREFIX}${user_cid}`;
    return AUDIENCE_EVERYONE;
}

function _audienceRow(token) {
    if (token === AUDIENCE_EVERYONE) return { kind: 'all', role: null, user_cid: null };
    if (typeof token !== 'string') return null;
    if (token.startsWith(AUDIENCE_ROLE_PREFIX)) {
        return { kind: 'role', role: token.slice(AUDIENCE_ROLE_PREFIX.length), user_cid: null };
    }
    if (token.startsWith(AUDIENCE_USER_PREFIX)) {
        return { kind: 'user', role: null, user_cid: token.slice(AUDIENCE_USER_PREFIX.length) };
    }
    return null;
}
