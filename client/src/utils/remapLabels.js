// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// remapLabels.js — registry columns → the words a user knows them by
// ============================================================================
// A re-pair and a delete both report what they will take away as registry
// coordinates ({ table, column, count }), because those are the only names the
// server can give them without inventing a second vocabulary. Turning them into
// English happens once, here, because every surface that takes something away
// asks: the prompt that follows commissioning, the notice on a superseded
// device's page, and the confirm dialog for deleting a device, a group or a kit
// — which is exactly why this carries no `_`: its reach is wider than one
// directory.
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

// What is LOST, keyed by table.column rather than by table. Two questions read
// this one map, because they are the same question asked of different verbs:
// what a re-pair CLEARS on the incoming device, and what deleting a device, a
// group or a kit DESTROYS. The server sends only the columns that apply to each,
// so neither surface has to know about the other's rows.
//
// ⭐⭐ KEYED BY COLUMN, NOT BY TABLE, AND THAT IS THE WHOLE POINT. Three of these
// tables appear twice with two different meanings, and in each case the pair are
// the two ENDS of one relationship:
//
//   service_settings     the device's own settings row (endpoint_cid), OR
//                        another service pointing AT this one as its override
//                        indicator (override_indicator_cid)
//   cluster_group_member a service's membership (cluster_cid), OR the group's
//                        own member list (cluster_group_cid)
//   kit_member           a service's membership (endpoint_cid), OR the kit's
//                        own member list (kit_cid)
//
// The delete dialog used to key off the table alone: it printed "Service names,
// images and settings" TWICE and never once said the device was somebody's
// override indicator. The re-pair dialog had always keyed by column and got it
// right, which is why there is now one map rather than two.
//
// ⚠ The cost of per-column keys is that a NEW destructive column in a table
// already listed here goes silent instead of borrowing its table's words. That
// is the better failure: the borrowed words are what actively misdescribed the
// override indicator. A column reaching a dialog has to be declared here.
export const LOST_AS = {
    'service_settings.endpoint_cid':           'discard.service_settings',
    'service_settings.override_indicator_cid': 'discard.override_indicator',
    'service_interlock.cluster_cid':           'discard.service_interlock',
    'cluster_group_member.cluster_cid':        'discard.cluster_group_member',
    'cluster_group_member.cluster_group_cid':  'discard.cluster_group_members',
    'kit_member.endpoint_cid':                 'discard.kit_member',
    'kit_member.kit_cid':                      'discard.kit_members',
    'user_favorites.cid':                      'discard.user_favorites',
    'timer.target_cid':                        'discard.timer',
    'device.name':                             'discard.device_name',
};

/** The entries of `list` that have a label, in the order the server gave them. */
export function labelled(list, map, key = E => `${E.table}.${E.column}`) {
    return (list || []).filter(E => map[key(E)]);
}
