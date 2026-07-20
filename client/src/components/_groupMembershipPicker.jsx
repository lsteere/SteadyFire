// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _groupMembershipPicker.jsx — add/remove a service to/from groups
// ============================================================================
// A self-contained CollapseCard that shows the groups a single service belongs
// to and lets the user join or leave groups in place. Reusable on any surface
// scoped to one service (currently the service detail page).
//
// A group is a homogeneous set of clusters of one cluster_id; "adding a service"
// means adding the service's matching cluster (`${endpoint_cid}.${cluster_id}`).
// Eligibility (which existing groups a service can join) comes from the server's
// own groupability rule via GROUP_GET_CANDIDATES — we don't re-derive it here.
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
import BottomSheet, { newItemOption } from './_bottomSheet.jsx';
import CollapseCard from './_collapseCard.jsx';
import NameInput from './_nameInput.jsx';
import SwipeRow from './_swipeRow.jsx';
import ModalConfirm from './_modalConfirm.jsx';
import { GroupIcon } from '../utils/Icons.jsx';

// Sentinel for the "＋ New group…" action row inside the multi-select sheet.
const NEW_GROUP = '__new_group__';

export default function GroupMembershipPicker({ endpoint_cid, primaryClusterCid, groups, send, onGroupsChange, onOpenGroup }) {
    const { t } = useT();

    const [sheetOpen,     setSheetOpen]     = useState(false);
    const [working,       setWorking]       = useState([]);    // group cids selected in the sheet
    const [myClusterIds,  setMyClusterIds]  = useState(null);  // Set<string> | null (not yet loaded)
    const [busy,          setBusy]          = useState(false);
    const [error,         setError]         = useState(null);
    const [naming,        setNaming]        = useState(false);
    const [newName,       setNewName]       = useState('');
    const [pendingRemove, setPendingRemove] = useState(null);  // group awaiting leave-confirmation

    if (!endpoint_cid) return null;

    const prefix        = endpoint_cid + '.';
    const clusterIdOf   = (g) => (g.members?.[0] ? parseId(g.members[0]).cluster_id : null) ?? null;
    const memberCidFor  = (g) => `${endpoint_cid}.${clusterIdOf(g)}`;

    // Current memberships read straight off the live group list — no fetch needed.
    const myGroups = (groups || []).filter(g =>
        (g.members || []).some(m => m.startsWith(prefix)));

    // Existing groups this service can join: those whose shared cluster type is one
    // the service actually has. Empty groups have no type yet, so they're managed
    // from the device page and excluded here (keeps the target cluster unambiguous).
    const eligible = (groups || []).filter(g => {
        const cid = clusterIdOf(g);
        return cid && (myClusterIds?.has(String(cid)) ?? false);
    });

    async function refreshGroups() {
        const gr = await send(COMMANDS.GROUP_GET_ALL).catch(() => null);
        if (gr) onGroupsChange?.(gr.groups || []);
    }

    // Open the sheet: seed the working set to current memberships and, on first
    // open, learn which cluster types this service can be grouped under.
    async function openSheet() {
        setError(null);
        setWorking(myGroups.map(g => g.cluster_group_cid));
        setSheetOpen(true);
        if (myClusterIds === null) {
            try {
                const res = await send(COMMANDS.GROUP_GET_CANDIDATES, {});
                setMyClusterIds(new Set((res.candidates || [])
                    .filter(c => c.endpoint_cid === endpoint_cid)
                    .map(c => String(c.cluster_id))));
            } catch (e) {
                setMyClusterIds(new Set());
                setError(e.message || t('groups.load_failed'));
            }
        }
    }

    function toggleWorking(group_cid) {
        if (group_cid === NEW_GROUP) {
            setSheetOpen(false);
            setNewName('');
            setNaming(true);
            return;
        }
        setWorking(prev => prev.includes(group_cid)
            ? prev.filter(c => c !== group_cid)
            : [...prev, group_cid]);
    }

    // Commit the sheet: diff the working set against current memberships and add /
    // remove the service's matching cluster for each changed group.
    async function commit() {
        setSheetOpen(false);
        const before  = new Set(myGroups.map(g => g.cluster_group_cid));
        const after   = new Set(working);
        const adds     = eligible.filter(g => after.has(g.cluster_group_cid)  && !before.has(g.cluster_group_cid));
        const removes  = eligible.filter(g => before.has(g.cluster_group_cid) && !after.has(g.cluster_group_cid));
        if (adds.length === 0 && removes.length === 0) return;
        setBusy(true);
        setError(null);
        try {
            for (const g of adds)
                await send(COMMANDS.GROUP_ADD_MEMBER,    { cluster_group_cid: g.cluster_group_cid, cluster_cid: memberCidFor(g) });
            for (const g of removes)
                await send(COMMANDS.GROUP_REMOVE_MEMBER, { cluster_group_cid: g.cluster_group_cid, cluster_cid: memberCidFor(g) });
            await refreshGroups();
        } catch (e) {
            setError(e.message || t('common.save_failed'));
        } finally {
            setBusy(false);
        }
    }

    async function removeOne(g) {
        setBusy(true);
        setError(null);
        try {
            await send(COMMANDS.GROUP_REMOVE_MEMBER, { cluster_group_cid: g.cluster_group_cid, cluster_cid: memberCidFor(g) });
            await refreshGroups();
        } catch (e) {
            setError(e.message || t('common.save_failed'));
        } finally {
            setBusy(false);
        }
    }

    // Create a new group typed on the service's primary groupable cluster (or its
    // first groupable cluster) and add this service.
    async function createAndAdd() {
        const name = newName.trim();
        if (!name) return;
        let cluster_cid = primaryClusterCid;
        if (!cluster_cid && myClusterIds?.size > 0) cluster_cid = `${endpoint_cid}.${[...myClusterIds][0]}`;
        if (!cluster_cid) { setError(t('groups.no_groupable')); return; }
        setBusy(true);
        setError(null);
        try {
            const { group } = await send(COMMANDS.GROUP_CREATE, { name });
            await send(COMMANDS.GROUP_ADD_MEMBER, { cluster_group_cid: group.cluster_group_cid, cluster_cid });
            await refreshGroups();
            setNaming(false);
            setNewName('');
        } catch (e) {
            setError(e.message || t('common.save_failed'));
        } finally {
            setBusy(false);
        }
    }

    function cancelNaming() {
        setNaming(false);
        setNewName('');
    }

    return (<>
        <CollapseCard
            title={t('groups.title')}
            summary={myGroups.length > 0 ? <span className="count-badge">{myGroups.length}</span> : null}
            persistKey="svc-groups"
        >
            {/* Each membership swipes left to leave the group (confirmed). */}
            {myGroups.map((g, i) => (
                <div key={g.cluster_group_cid}>
                    {i > 0 && <div className="drawer-divider" />}
                    <SwipeRow
                        className="drawer-item"
                        disabled={busy}
                        onDelete={() => setPendingRemove(g)}
                    >
                        <span
                            style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', cursor: onOpenGroup ? 'pointer' : undefined }}
                            onClick={onOpenGroup ? () => onOpenGroup(g) : undefined}
                        >
                            <GroupIcon />
                            <span className="font-md">{g.name}</span>
                        </span>
                    </SwipeRow>
                </div>
            ))}

            {myGroups.length === 0 && !naming && (
                <div className="drawer-item dim">{t('groups.none')}</div>
            )}

            {naming && (
                <div className="drawer-item" style={{ display: 'flex', gap: 'var(--space-8)', alignItems: 'center' }}>
                    <NameInput
                        value={newName}
                        onChange={setNewName}
                        size="md"
                        placeholder={t('groups.name_placeholder')}
                        autoFocus
                        onCommit={createAndAdd}
                        onCancel={cancelNaming}
                    />
                    <button className="btn btn-primary"   disabled={busy || !newName.trim()} onClick={createAndAdd}>{t('common.save')}</button>
                    <button className="btn btn-secondary" disabled={busy}                    onClick={cancelNaming}>{t('common.cancel')}</button>
                </div>
            )}

            {error && <p className="status-error" style={{ margin: 'var(--space-4) var(--space-12)' }}>{error}</p>}

            {!naming && (<>
                <div className="drawer-divider" />
                <div className="drawer-item drawer-item--spread" style={{ cursor: 'pointer' }} onClick={openSheet}>
                    <span className="font-md" style={{ color: 'var(--accent)' }}>{t('groups.manage')}</span>
                </div>
            </>)}

            <BottomSheet
                open={sheetOpen}
                title={t('groups.add_title')}
                multiSelect
                options={[
                    ...newItemOption(NEW_GROUP, t('noun.group')),
                    ...eligible.map(g => ({ value: g.cluster_group_cid, label: g.name, icon: <GroupIcon /> })),
                ]}
                values={working}
                onSelect={toggleWorking}
                onClose={commit}
                onCancel={() => setSheetOpen(false)}
            />
        </CollapseCard>

        <ModalConfirm
            open={!!pendingRemove}
            title={t('groups.remove_title')}
            body={t('groups.remove_confirm', { name: pendingRemove?.name })}
            confirmLabel={t('common.remove')}
            onConfirm={async () => { await removeOne(pendingRemove); setPendingRemove(null); }}
            onCancel={() => setPendingRemove(null)}
        />
    </>);
}
