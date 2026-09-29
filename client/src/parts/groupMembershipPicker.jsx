// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _groupMembershipPicker.jsx — add/remove a service to/from groups
// ============================================================================
// The GROUP half of _membershipPicker, which owns the card, the sheet, the
// naming row and the leave-confirm. What is here is only what being a group
// decides:
//
//   • A group is a homogeneous set of clusters of one cluster_id, so "adding a
//     service" means adding the service's MATCHING CLUSTER
//     (`${endpoint_cid}.${cluster_id}`), never the endpoint.
//   • Which existing groups a service may join comes from the server's own
//     groupability rule (GROUP_GET_CANDIDATES) — it is not re-derived here.
//     Empty groups have no type yet, so they are managed from the device page
//     and excluded, which keeps the target cluster unambiguous.
//   • The GROUP_* commands do not broadcast a list change the App answers, so
//     the list is refetched after every write.
//
// Props:
//   endpoint_cid      — the service's endpoint cid (required)
//   primaryClusterCid — the service's primary cluster cid; the cluster a brand
//                        new group is typed on (falls back to the first groupable
//                        cluster when absent)
//   groups            — the live group list (App state)
//   send              — websocket send()
//   onGroupsChange    — called with a fresh group list after any change
//   onOpenGroup       — called with a group when its row is tapped; opens the
//                        group manager (optional — rows are static without it)

import { useState } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { useT } from '../context/I18nContext.jsx';
import MembershipPicker from './membershipPicker.jsx';
import { useFeature } from '../hooks/useFeature.js';
import { GroupIcon } from '../utils/Icons.jsx';

export default function GroupMembershipPicker({ endpoint_cid, primaryClusterCid, groups, send, onGroupsChange, onOpenGroup }) {
    const { t } = useT();
    const [myClusterIds, setMyClusterIds] = useState(null);  // Set<string> | null (not yet loaded)
    const canCreate = useFeature('groups');

    if (!endpoint_cid) return null;
    // Switched off with none to join: the card would be empty and offer nothing.
    if (!canCreate && (groups || []).length === 0) return null;

    const prefix       = endpoint_cid + '.';
    const clusterIdOf  = (g) => (g.members?.[0] ? parseId(g.members[0]).cluster_id : null) ?? null;
    const memberCidFor = (g) => `${endpoint_cid}.${clusterIdOf(g)}`;

    // Current memberships read straight off the live group list — no fetch needed.
    const mine = (groups || []).filter(g =>
        (g.members || []).some(m => m.startsWith(prefix)));

    // Existing groups this service can join: those whose shared cluster type is
    // one the service actually has.
    const eligible = (groups || []).filter(g => {
        const cid = clusterIdOf(g);
        return cid && (myClusterIds?.has(String(cid)) ?? false);
    });

    async function refresh() {
        const gr = await send(COMMANDS.GROUP_GET_ALL).catch(() => null);
        if (gr) onGroupsChange?.(gr.groups || []);
    }

    // First open only: learn which cluster types this service can be grouped
    // under. A failure leaves an EMPTY set rather than null, so the sheet offers
    // nothing instead of asking again on every open.
    async function loadEligibility() {
        if (myClusterIds !== null) return;
        try {
            const res = await send(COMMANDS.GROUP_GET_CANDIDATES, {});
            setMyClusterIds(new Set((res.candidates || [])
                .filter(c => c.endpoint_cid === endpoint_cid)
                .map(c => String(c.cluster_id))));
        } catch (e) {
            setMyClusterIds(new Set());
            throw new Error(e.message || t('groups.load_failed'));
        }
    }

    // A new group is typed on the service's primary groupable cluster, or its
    // first groupable one.
    async function create(name) {
        let cluster_cid = primaryClusterCid;
        if (!cluster_cid && myClusterIds?.size > 0) cluster_cid = `${endpoint_cid}.${[...myClusterIds][0]}`;
        if (!cluster_cid) throw new Error(t('groups.no_groupable'));
        const { group } = await send(COMMANDS.GROUP_CREATE, { name });
        await send(COMMANDS.GROUP_ADD_MEMBER, { cluster_group_cid: group.cluster_group_cid, cluster_cid });
    }

    return (
        <MembershipPicker
            icon={<GroupIcon />}
            persistKey="svc-groups"
            newNoun={t('noun.group')}
            strings={{
                title:           t('groups.title'),
                none:            t('groups.none'),
                manage:          t('groups.manage'),
                addTitle:        t('groups.add_title'),
                namePlaceholder: t('groups.name_placeholder'),
                removeTitle:     t('groups.remove_title'),
                removeConfirm:   name => t('groups.remove_confirm', { name }),
            }}
            mine={mine}
            options={eligible}
            keyOf={g => g.cluster_group_cid}
            nameOf={g => g.name}
            onOpenRow={onOpenGroup}
            add={g => send(COMMANDS.GROUP_ADD_MEMBER,    { cluster_group_cid: g.cluster_group_cid, cluster_cid: memberCidFor(g) })}
            remove={g => send(COMMANDS.GROUP_REMOVE_MEMBER, { cluster_group_cid: g.cluster_group_cid, cluster_cid: memberCidFor(g) })}
            create={canCreate ? create : undefined}
            loadEligibility={loadEligibility}
            refresh={refresh}
        />
    );
}
