// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';

// ============================================================================
// CALCULATED READING HANDLERS
// ============================================================================
// A value no device sends, computed from readings devices do send. The record
// and its engine live in managers/Calc.js; these are the three edits.

export function calcHandlers(app) {
    return {

        [COMMANDS.CALC_CREATE]: async (params, _user) => {
            requireParams(params, ['name', 'kind', 'host_cid', 'inputs']);
            try {
                const calc = await app.Calc.create({
                    name:     params.name,
                    kind:     params.kind,
                    host_cid: params.host_cid,
                    inputs:   params.inputs,
                });
                return { calc };
            } catch (error) {
                throw new CommandError(ERRORS.INVALID_REQUEST, error.message);
            }
        },

        [COMMANDS.CALC_UPDATE]: async (params, _user) => {
            requireParams(params, ['calc_cid', 'name']);
            if (!app.Calc.getById(params.calc_cid)) {
                throw new CommandError(ERRORS.NOT_FOUND, `Calculated attribute not found: ${params.calc_cid}`);
            }
            return { calc: await app.Calc.rename(params.calc_cid, params.name) };
        },

        [COMMANDS.CALC_DELETE]: async (params, _user) => {
            requireParams(params, ['calc_cid']);
            await app.Calc.delete(params.calc_cid);
            return { calc_cid: params.calc_cid };
        },

    };
}
