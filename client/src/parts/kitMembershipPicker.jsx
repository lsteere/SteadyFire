// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _kitMembershipPicker.jsx — add/remove a service to/from kits
// ============================================================================
// The kit twin of _groupMembershipPicker, one card below it on the device page,
// and deliberately the same card in every way that shows: a service was already
// able to see the groups it belongs to and not the kits, which is the same
// omission from the other direction.
//
// ★ A KIT IS NOT A BEHAVIOR, WHICH IS WHY THIS IS HERE AND NOT ON THE BEHAVIORS
// PAGE. A kit co-locates DISSIMILAR services on one card — it neither drives nor
// reads its members, so it belongs to what the service IS, beside its groups,
// rather than to the two lenses that explain what acts on it. The cid reference
// registry records that decision next to kit_member.endpoint_cid, and it is the
// reason that column is `shown_by` this card instead of being rendered by the
// reverse behavior walk.
//
// Two things differ from the group picker, both because a kit is the looser
// container:
//   • NO ELIGIBILITY TEST. A group is homogeneous — one cluster type — so the
//     group picker has to ask the server which groups a service may join. A kit
//     takes anything, so every kit is offered and there is no candidate fetch.
//   • MEMBERS ARE WHOLE SERVICES. A group holds one matching CLUSTER of a
//     service; a kit holds the endpoint itself, so there is no cluster to derive.
//
// Kits arrive as synthetic devices (is_kit) in the same `devices` list as
// everything else — buildKitDevice — so membership is read straight off it
// rather than from a second fetch, and the KIT_* commands broadcast
// DEVICE_LIST_CHANGED, which is already what refreshes that list.
//
// Props:
//   endpoint_cid  — the service's endpoint cid (required)
//   devices       — the live device list (App state); kits are the is_kit rows
//   send          — websocket send()
//   onOpenKit     — called with the kit's synthetic device when a row is tapped
//                    (optional — rows are static without it)

import { useState } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useT } from '../context/I18nContext.jsx';
import BottomSheet, { newItemOption } from './bottomSheet.jsx';
import CollapseCard from './collapseCard.jsx';
import NameInput from './nameInput.jsx';
import SwipeRow from './swipeRow.jsx';
import ModalConfirm from './modalConfirm.jsx';
import { KitIcon } from '../utils/Icons.jsx';

// Sentinel for the "＋ New kit…" action row inside the multi-select sheet.
const NEW_KIT = '__new_kit__';

export default function KitMembershipPicker({ endpoint_cid, devices, send, onOpenKit }) {
    const { t } = useT();

    const [sheetOpen,     setSheetOpen]     = useState(false);
    const [working,       setWorking]       = useState([]);    // kit cids selected in the sheet
    const [busy,          setBusy]          = useState(false);
    const [error,         setError]         = useState(null);
    const [naming,        setNaming]        = useState(false);
    const [newName,       setNewName]       = useState('');
    const [pendingRemove, setPendingRemove] = useState(null);  // kit awaiting leave-confirmation

    if (!endpoint_cid) return null;

    // Kits are the synthetic devices in the shared list — no second source.
    const allKits = (devices || []).filter(d => d.is_kit);
    const myKits  = allKits.filter(k =>
        (k.services || []).some(s => s.endpoint_cid === endpoint_cid));

    // Membership moves through DEVICE_LIST_CHANGED, which App already listens for
    // and answers with a fresh DEVICE_GET_ALL. So there is nothing to refresh
    // here and nothing to patch optimistically: the row appears when the list
    // that owns it says so, and a rejected write simply leaves it as it was.

    function openSheet() {
        setError(null);
        setWorking(myKits.map(k => k.device_cid));
        setSheetOpen(true);
    }

    function toggleWorking(kit_cid) {
        if (kit_cid === NEW_KIT) {
            setSheetOpen(false);
            setNewName('');
            setNaming(true);
            return;
        }
        setWorking(prev => prev.includes(kit_cid)
            ? prev.filter(c => c !== kit_cid)
            : [...prev, kit_cid]);
    }

    // Commit the sheet: diff the working set against current memberships.
    async function commit() {
        setSheetOpen(false);
        const before  = new Set(myKits.map(k => k.device_cid));
        const after   = new Set(working);
        const adds    = allKits.filter(k => after.has(k.device_cid)  && !before.has(k.device_cid));
        const removes = allKits.filter(k => before.has(k.device_cid) && !after.has(k.device_cid));
        if (adds.length === 0 && removes.length === 0) return;
        setBusy(true);
        setError(null);
        try {
            for (const k of adds)
                await send(COMMANDS.KIT_ADD_MEMBER,    { kit_cid: k.device_cid, endpoint_cid });
            for (const k of removes)
                await send(COMMANDS.KIT_REMOVE_MEMBER, { kit_cid: k.device_cid, endpoint_cid });
        } catch (e) {
            setError(e.message || t('common.save_failed'));
        } finally {
            setBusy(false);
        }
    }

    async function removeOne(kit) {
        setBusy(true);
        setError(null);
        try {
            await send(COMMANDS.KIT_REMOVE_MEMBER, { kit_cid: kit.device_cid, endpoint_cid });
        } catch (e) {
            setError(e.message || t('common.save_failed'));
        } finally {
            setBusy(false);
        }
    }

    // Create a kit and put this service in it. No cluster to pick — a kit takes
    // any service — so this is the whole of it.
    async function createAndAdd() {
        const name = newName.trim();
        if (!name) return;
        setBusy(true);
        setError(null);
        try {
            const { kit } = await send(COMMANDS.KIT_CREATE, { name });
            await send(COMMANDS.KIT_ADD_MEMBER, { kit_cid: kit.kit_cid, endpoint_cid });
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
            title={t('kits.title')}
            titleIcon={<KitIcon />}
            summary={<span className="count-badge">{myKits.length}</span>}
            persistKey="svc-kits"
        >
            {/* Each membership swipes left to leave the kit (confirmed). */}
            {myKits.map((k, i) => (
                <div key={k.device_cid}>
                    {i > 0 && <div className="drawer-divider" />}
                    <SwipeRow
                        className="drawer-item"
                        disabled={busy}
                        onDelete={() => setPendingRemove(k)}
                    >
                        {/* No glyph in front of the name: the card's own title
                            icon already says these are kits, and repeating it on
                            every row states it once per line without adding an
                            answer. */}
                        <span
                            className="font-md"
                            style={{ cursor: onOpenKit ? 'pointer' : undefined }}
                            onClick={onOpenKit ? () => onOpenKit(k) : undefined}
                        >{k.name}</span>
                    </SwipeRow>
                </div>
            ))}

            {myKits.length === 0 && !naming && (
                <div className="drawer-item dim">{t('kits.none')}</div>
            )}

            {naming && (
                <div className="drawer-item row">
                    <NameInput
                        value={newName}
                        onChange={setNewName}
                        size="md"
                        placeholder={t('kits.name_placeholder')}
                        autoFocus
                        onCommit={createAndAdd}
                        onCancel={cancelNaming}
                    />
                    <button className="btn btn-primary"   disabled={busy || !newName.trim()} onClick={createAndAdd}>{t('common.save')}</button>
                    <button className="btn btn-secondary" disabled={busy}                    onClick={cancelNaming}>{t('common.cancel')}</button>
                </div>
            )}

            {error && <p className="status-error my-xs mx-md">{error}</p>}

            {!naming && (<>
                <div className="drawer-divider" />
                <div className="drawer-item drawer-item--spread" onClick={openSheet}>
                    <span className="font-md text-accent">{t('kits.manage')}</span>
                </div>
            </>)}

            <BottomSheet
                open={sheetOpen}
                title={t('kits.add_title')}
                multiSelect
                options={[
                    ...newItemOption(NEW_KIT, t('noun.kit')),
                    ...allKits.map(k => ({ value: k.device_cid, label: k.name, icon: <KitIcon /> })),
                ]}
                values={working}
                onSelect={toggleWorking}
                onClose={commit}
                onCancel={() => setSheetOpen(false)}
            />
        </CollapseCard>

        <ModalConfirm
            open={!!pendingRemove}
            title={t('kits.remove_title')}
            body={t('kits.remove_confirm', { name: pendingRemove?.name })}
            confirmLabel={t('common.remove')}
            onConfirm={async () => { await removeOne(pendingRemove); setPendingRemove(null); }}
            onCancel={() => setPendingRemove(null)}
        />
    </>);
}
