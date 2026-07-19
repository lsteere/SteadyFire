// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// watchActions.js
// ============================================================================
// Shared helpers for the unified Watch editor's "quick action" path.
//
// Quick actions cover device commands only (Turn On / Turn Off). There is no
// direct device-command primitive, so a quick action creates a normal, named,
// reusable routine whose single action targets '@watch' (the device that
// fires the watch) — so "watch X → act on X" works for single devices and
// per-member for groups. The created routine appears in the Routines manager
// and can be reused by other watches.
//
// Alerts are NOT a quick action — they are first-class reusable entities and
// are linked directly in the watch's "Run" list (no routine wrapper).
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';

// Quick-action kinds the editor offers — device commands on the firing device.
export const QUICK_ACTIONS = [
    { value: 'off', label: 'Turn Off' },
    { value: 'on',  label: 'Turn On' },
];

export function quickActionLabel(action) {
    return QUICK_ACTIONS.find(a => a.value === action)?.label ?? action;
}

/**
 * Default routine name for a quick action, so the auto-created routine reads
 * clearly in the Routines manager.
 *
 * @param {'on'|'off'} action
 * @returns {string}
 */
export function buildQuickActionName(action) {
    if (action === 'on')  return 'Turn On — firing device';
    if (action === 'off') return 'Turn Off — firing device';
    return 'Watch action';
}

/**
 * Create a reusable command routine for a quick action and return its routine_cid.
 *
 * @param {Function} send  - WebSocket send(command, params)
 * @param {object}   opts
 * @param {'on'|'off'} opts.action
 * @param {string} [opts.name]  - override the default routine name
 * @returns {Promise<string>} routine_cid
 */
export async function createQuickActionRoutine(send, { action, name }) {
    const { routine_cid } = await send(COMMANDS.ROUTINE_CREATE, {
        name:    (name && name.trim()) || buildQuickActionName(action),
        actions: [{
            action_type: 'command',
            target_cid:  '@watch',
            command:     action === 'on' ? 'On' : 'Off',
        }],
    });
    return routine_cid;
}
