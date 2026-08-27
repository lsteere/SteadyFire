// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere
//
// How a command row is derived from the CHIP ZAP XML — the ONE place that
// knows it. The PostgreSQL importer writes these rows; the SQLite restore
// tool compares against them. Two readers of the same XML that disagreed
// about what a row should contain would be a slow way to reintroduce the
// bug migration 2065 fixed.

import { ensure_array, to_int } from './xml_parser.js';

// ─────────────────────────────────────────────────────────────
// extract_required_feature
//
// Inspects mandatoryConform and optionalConform on a command
// element and returns the single feature code if the conformance
// is a simple single-feature expression, or null otherwise.
//
// Complex expressions (andTerm, orTerm, notTerm, multiple
// children) are logged as warnings and return null.
// ─────────────────────────────────────────────────────────────
export function extract_required_feature(cmd, warn = console.warn) {
    const cmd_name = cmd['@_name'] || '(unknown)';

    const conform = cmd.mandatoryConform ?? cmd.optionalConform ?? null;
    if (!conform) return null;

    // Collect all child keys (ignore XML attributes starting with @_)
    const child_keys = Object.keys(conform).filter(k => !k.startsWith('@_'));

    // Complex if it has more than one child key, or contains boolean operators
    const COMPLEX_KEYS = new Set(['andTerm', 'orTerm', 'notTerm']);
    const is_complex = child_keys.length !== 1 || COMPLEX_KEYS.has(child_keys[0]);

    if (is_complex) {
        warn(`    WARN: complex conformance on command "${cmd_name}" — required_feature set to NULL`);
        return null;
    }

    if (child_keys[0] !== 'feature') {
        // Some other single child (e.g. provisionalConform, otherwiseConform)
        return null;
    }

    // feature may be a single object or an array — use ensure_array for safety
    const features = ensure_array(conform.feature);
    if (features.length !== 1) {
        warn(`    WARN: complex conformance on command "${cmd_name}" — required_feature set to NULL`);
        return null;
    }

    return features[0]['@_name'] || null;
}

// ─────────────────────────────────────────────────────────────
// build_command_rows
//
// One parsed <cluster> element in, the command and argument rows it declares
// out. Pure — no database, no side effects beyond the warn callback.
//
// ⚠ `direction` is part of a command's identity, not a property of it. Matter
// numbers requests and replies in separate spaces, so a cluster can declare
// two different commands at the same code. See migration 2065.
// ─────────────────────────────────────────────────────────────
export function build_command_rows(cluster_id, cluster, warn = console.warn) {
    const commands = [];
    const args     = [];

    for (const cmd of ensure_array(cluster.command)) {
        const command_id = to_int(cmd['@_code']);
        const direction  = cmd['@_source'] === 'client' ? 'client' : 'server';

        commands.push({
            cluster_id,
            command_id,
            direction,
            name:             cmd['@_name'] || null,
            is_provisional:   cmd.provisionalConform !== undefined ? 1 : 0,
            description:      cmd.description?.trim() || null,
            required_feature: extract_required_feature(cmd, warn),
            // The NAME of this command's reply, as the spec states it. Resolved
            // to an id by the caller, which needs the whole cluster to do it.
            response_name:    cmd['@_response'] || null,
        });

        const cmd_args = ensure_array(cmd.arg);
        for (let arg_idx = 0; arg_idx < cmd_args.length; arg_idx++) {
            const arg = cmd_args[arg_idx];
            args.push({
                cluster_id,
                command_id,
                direction,
                argument_id: arg['@_id'] !== undefined ? to_int(arg['@_id']) : arg_idx,
                name:        arg['@_name'] || null,
                type:        arg['@_type'] || null,
                min_value:   to_int(arg['@_min']),
                max_value:   to_int(arg['@_max']),
                is_optional: arg['@_optional']   === 'true' ? 1 : 0,
                is_nullable: arg['@_isNullable'] === 'true' ? 1 : 0,
            });
        }
    }

    // ★ THE PAIRING IS DECLARED, NEVER INFERRED. A reply cannot be found by
    // matching command ids: DoorLock numbers requests and replies in separate
    // spaces so GetWeekDaySchedule and its reply are both 12, but
    // OperationalCredentials shares one space and pairs CSRRequest (4) with
    // CSRResponse (5). Only `response=` in the XML distinguishes the two, so it
    // is the only thing consulted.
    const by_name = new Map(commands
        .filter(c => c.direction === 'server')
        .map(c => [c.name, c.command_id]));
    for (const c of commands) {
        c.response_command_id = c.response_name === null
            ? null
            : (by_name.get(c.response_name) ?? null);
    }

    return { commands, args };
}
