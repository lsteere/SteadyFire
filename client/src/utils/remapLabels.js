// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// remapLabels.js — registry columns → the words a user knows them by
// ============================================================================
// A re-pair reports what it MOVES and what it CLEARS as registry coordinates
// ({ table, column, count }), because those are the only names the server can
// give them without inventing a second vocabulary. Turning them into English
// happens once, here, because two surfaces ask: the prompt that follows
// commissioning and the notice on a superseded device's page — which is exactly
// why it carries no `_`: its surface is wider than one directory.
//
// ★ ANYTHING UNLISTED IS NOT SHOWN. The lists exist to reassure, and a row
// reading "watch_source.target_cid (2)" reassures nobody — so an unclassified
// column stays silent rather than leaking jargon into a dialog.
// ============================================================================

// What MOVES across, keyed by table: the question is "do I lose my groups", and
// the answer is per-thing, not per-column.
export const MOVES_AS = {
    cluster_group_member: 'discard.cluster_group_member',
    kit_member:           'discard.kit_member',
    user_favorites:       'discard.user_favorites',
    timer:                'discard.timer',
    service_settings:     'discard.service_settings',
    service_interlock:    'discard.service_interlock',
};

// What is CLEARED on the incoming device, keyed by table.column rather than by
// table — service_settings appears twice and the two mean different things: the
// device's own settings row, versus another service pointing AT this one as its
// override indicator.
export const CLEARS_AS = {
    'service_settings.endpoint_cid':           'discard.service_settings',
    'service_settings.override_indicator_cid': 'discard.override_indicator',
    'user_favorites.cid':                      'discard.user_favorites',
    'device.name':                             'discard.device_name',
};

/** The entries of `list` that have a label, in the order the server gave them. */
export function labelled(list, map, key = E => `${E.table}.${E.column}`) {
    return (list || []).filter(E => map[key(E)]);
}
