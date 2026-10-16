// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { cidName } from '../../../../shared/Utils.js';
import { ENTITY, parseId, baseCid } from '../../../../shared/cid.js';
import { RangeProblem } from '../../managers/Range.js';

// ============================================================================
// RANGE HANDLERS — the Range library and which reading wears which Range
// ============================================================================
// A refusal's message is an i18n key (range.problem_*): the rule that refuses
// is shared/Ranges.js, and the client says the same key in its own words.

// A refusal from the rule becomes a request error carrying its key; anything
// else is a real fault and is left to the router.
async function _refusable(fn) {
    try { return await fn(); }
    catch (error) {
        if (error instanceof RangeProblem) throw new CommandError(ERRORS.INVALID_REQUEST, error.i18n_key);
        throw error;
    }
}

// Putting a Range on readings is range.attach's capability, not the editor's:
// a create or update that carries readings asks it too.
function _requireAttach(app, user) {
    const cap = app.Authz.requiredCap(COMMANDS.RANGE_ATTACH);
    if (!user?.caps?.has(cap)) {
        throw new CommandError(ERRORS.FORBIDDEN, `Putting a range on readings requires the "${cap}" capability`);
    }
}

// What the delete dialog names: the service for a sent reading, the calculated
// reading's own name for a calculated one.
async function _readingName(app, value_cid) {
    // A group's reading ("Group.<uuid>:0") is named as the group.
    const group_cid = baseCid(value_cid);
    if (parseId(group_cid).type_id === ENTITY.GROUP) {
        const n = app.Group?.getGroup(group_cid)?.members?.length ?? 0;
        return `${await cidName(app, group_cid)} (${n})`;
    }
    const { type_id, endpoint_cid } = parseId(value_cid);
    return cidName(app, type_id === ENTITY.CALC ? value_cid : endpoint_cid);
}

export function rangeHandlers(app) {
    return {

        [COMMANDS.RANGE_GET_ALL]: async (_params, _user) => {
            return { ranges: app.Range.getAll() };
        },

        [COMMANDS.RANGE_GET]: async (params, _user) => {
            requireParams(params, ['range_cid']);
            const range = app.Range.getById(params.range_cid);
            if (!range) throw new CommandError(ERRORS.NOT_FOUND, `Range not found: ${params.range_cid}`);
            return { range };
        },

        [COMMANDS.RANGE_CREATE]: async (params, user) => {
            requireParams(params, ['name', 'measures', 'bands']);
            if (params.attach_to?.length) _requireAttach(app, user);
            const range = await _refusable(() => app.Range.create(params));
            // "＋ New range…" from a reading's picker: put it on that reading in
            // the same trip, so the new Range is not left attached to nothing.
            if (Array.isArray(params.attach_to) && params.attach_to.length > 0) {
                await _refusable(() => app.Range.attach(params.attach_to, range.range_cid));
            }
            return { range: app.Range.getById(range.range_cid) };
        },

        // `value_cids`, when sent, is the whole "Used by" list after the save.
        [COMMANDS.RANGE_UPDATE]: async (params, user) => {
            requireParams(params, ['range_cid', 'name', 'bands']);
            if (params.value_cids !== undefined) {
                if (!Array.isArray(params.value_cids)) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, 'value_cids must be a list');
                }
                _requireAttach(app, user);
            }
            return { range: await _refusable(() => app.Range.update(params.range_cid, params)) };
        },

        [COMMANDS.RANGE_DUPLICATE]: async (params, _user) => {
            requireParams(params, ['range_cid', 'name']);
            return { range: await _refusable(() => app.Range.duplicate(params.range_cid, params.name)) };
        },

        [COMMANDS.RANGE_DELETE]: async (params, _user) => {
            requireParams(params, ['range_cid']);
            const force = params.force ?? true;
            if (!force) {
                const worn = app.Range.wornBy(params.range_cid);
                const readings = [];
                for (const value_cid of worn) readings.push({ value_cid, name: await _readingName(app, value_cid) });
                return { confirm_required: worn.length > 0, readings };
            }
            await app.Range.delete(params.range_cid);
            return { range_cid: params.range_cid };
        },

        [COMMANDS.RANGE_ATTACH]: async (params, _user) => {
            requireParams(params, ['value_cids']);
            if (!Array.isArray(params.value_cids)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'value_cids must be a list');
            }
            // No Range + `timed_value`: take off only the time Range timing that
            // state — a door's Open Range, leaving its Closed one.
            await _refusable(() => app.Range.attach(params.value_cids, params.range_cid ?? null,
                params.timed_value ?? null));
            return { value_cids: params.value_cids, range_cid: params.range_cid ?? null };
        },

    };
}
