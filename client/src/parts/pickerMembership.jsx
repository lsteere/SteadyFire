// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pickerMembership.jsx — "which containers is this service in?"
// ============================================================================
// The card behind _groupMembershipPicker (a kit picker shared it until the
// service page's Kits card retired; a kit's members are managed on the kit's
// own page now, and a member's page only says "Part of …"): the
// list of containers a service belongs to, a multi-select sheet to join or
// leave several at once, an inline "＋ New …" naming row, and a confirm before
// leaving one by swipe. Both had written all of that out, down to a comment
// that was identical word for word — two twins that agreed only because
// somebody had remembered to edit both.
//
// What a CONTAINER KIND still decides is passed in, and it is exactly the list
// the kit picker's header called out:
//   • which containers exist and which ones hold this service (`options`, `mine`)
//   • what a member IS — a group takes one matching CLUSTER of the service, a
//     kit takes the endpoint itself — which is why `add`/`remove` take the
//     container and build their own params
//   • whether joining is restricted. A group is homogeneous, so it asks the
//     server which groups this service may join (`loadEligibility`, called on
//     every open; the caller decides what "already loaded" means). A kit takes
//     anything and passes none.
//   • whether a new one may be made here. `create` absent (the Features card
//     switched the kind off) drops the "＋ New …" row; joining and leaving the
//     ones that exist is untouched.
//   • what happens after a write. The group commands need their list refetched
//     (`refresh`); the kit commands broadcast DEVICE_LIST_CHANGED, which App
//     already answers, so the kit passes none and nothing here waits.
//
// ⚠ STRINGS ARRIVE RESOLVED, never as a key prefix. A prefix would turn every
// label into a dynamic key, which the "does this key exist" scan cannot see —
// and a missing key renders as the key itself, on screen, in production.
//
// An action may throw; whatever message it throws is what the card shows. The
// callers use that to raise their own specific failures (a group that cannot be
// joined by this service, an eligibility lookup that did not answer).
// ============================================================================

import { useState } from 'react';
import { useT } from '../context/I18nContext.jsx';
import Sheet, { newItemOption } from './sheet.jsx';
import CollapseCard from './cardCollapse.jsx';
import NameInput from './inputName.jsx';
import SwipeRow from './rowSwipe.jsx';
import ModalConfirm from './modalConfirm.jsx';
import { CancelIcon, SaveIcon } from '../utils/Icons.jsx';

// Sentinel for the "＋ New …" action row inside the multi-select sheet. One
// value for both kinds: the sheet is only ever open for one of them.
const NEW_ITEM = '__new_member_container__';

export default function MembershipPicker({
    icon, persistKey, newNoun, strings,
    mine = [], options = [], keyOf, nameOf, onOpenRow,
    add, remove, create, loadEligibility, refresh,
}) {
    const { t } = useT();

    const [sheetOpen,     setSheetOpen]     = useState(false);
    const [working,       setWorking]       = useState([]);    // container cids selected in the sheet
    const [busy,          setBusy]          = useState(false);
    const [error,         setError]         = useState(null);
    const [naming,        setNaming]        = useState(false);
    const [newName,       setNewName]       = useState('');
    const [pendingRemove, setPendingRemove] = useState(null);  // container awaiting leave-confirmation

    // Every write funnels through here, so "busy", the error line and the
    // after-write refresh are stated once rather than per action.
    async function run(work) {
        setBusy(true);
        setError(null);
        try {
            await work();
            await refresh?.();
        } catch (e) {
            setError(e.message || t('common.save_failed'));
        } finally {
            setBusy(false);
        }
    }

    async function openSheet() {
        setError(null);
        setWorking(mine.map(keyOf));
        setSheetOpen(true);
        try {
            await loadEligibility?.();
        } catch (e) {
            setError(e.message || t('common.save_failed'));
        }
    }

    function toggleWorking(cid) {
        if (cid === NEW_ITEM) {
            setSheetOpen(false);
            setNewName('');
            setNaming(true);
            return;
        }
        setWorking(prev => prev.includes(cid) ? prev.filter(c => c !== cid) : [...prev, cid]);
    }

    // Commit the sheet: diff the working set against current memberships and
    // join / leave each container that changed.
    async function commit() {
        setSheetOpen(false);
        const before  = new Set(mine.map(keyOf));
        const after   = new Set(working);
        const adds    = options.filter(o => after.has(keyOf(o))  && !before.has(keyOf(o)));
        const removes = options.filter(o => before.has(keyOf(o)) && !after.has(keyOf(o)));
        if (adds.length === 0 && removes.length === 0) return;
        await run(async () => {
            for (const o of adds)    await add(o);
            for (const o of removes) await remove(o);
        });
    }

    async function createAndAdd() {
        const name = newName.trim();
        if (!name) return;
        await run(async () => {
            await create(name);
            setNaming(false);
            setNewName('');
        });
    }

    function cancelNaming() {
        setNaming(false);
        setNewName('');
    }

    return (<>
        <CollapseCard
            title={strings.title}
            titleIcon={icon}
            summary={<span className="count-badge">{mine.length}</span>}
            persistKey={persistKey}
        >
            {/* Each membership swipes left to leave the container (confirmed). */}
            {mine.map((x, i) => (
                <div key={keyOf(x)}>
                    {i > 0 && <div className="drawer-divider" />}
                    <SwipeRow
                        className="drawer-item"
                        disabled={busy}
                        onDelete={() => setPendingRemove(x)}
                        undo={false}             // setPendingRemove opens a confirm
                    >
                        {/* No glyph in front of the name: the card's own title
                            icon already says what these are, and repeating it on
                            every row states it once per line without adding an
                            answer. */}
                        <span
                            className="font-md"
                            style={{ cursor: onOpenRow ? 'pointer' : undefined }}
                            onClick={onOpenRow ? () => onOpenRow(x) : undefined}
                        >{nameOf(x)}</span>
                    </SwipeRow>
                </div>
            ))}

            {mine.length === 0 && !naming && (
                <div className="drawer-item dim">{strings.none}</div>
            )}

            {naming && (
                <div className="drawer-item row">
                    <NameInput
                        value={newName}
                        onChange={setNewName}
                        size="md"
                        placeholder={strings.namePlaceholder}
                        autoFocus
                        onCommit={createAndAdd}
                        onCancel={cancelNaming}
                    />
                    <div className="row-actions">
                        <button className="btn btn-icon" title={t('common.cancel')} disabled={busy}                    onClick={cancelNaming}><CancelIcon /></button>
                        <button className="btn btn-icon" title={t('common.save')}   disabled={busy || !newName.trim()} onClick={createAndAdd}><SaveIcon /></button>
                    </div>
                </div>
            )}

            {error && <p className="status-error my-xs mx-md">{error}</p>}

            {!naming && (<>
                <div className="drawer-divider" />
                <div className="drawer-item drawer-item--spread" onClick={openSheet}>
                    <span className="font-md text-accent">{strings.manage}</span>
                </div>
            </>)}

            <Sheet
                open={sheetOpen}
                title={strings.addTitle}
                multiSelect
                doneSaves
                options={[
                    ...newItemOption(NEW_ITEM, newNoun, !!create),
                    ...options.map(o => ({ value: keyOf(o), label: nameOf(o), icon })),
                ]}
                values={working}
                onSelect={toggleWorking}
                onClose={commit}
                onCancel={() => setSheetOpen(false)}
            />
        </CollapseCard>

        <ModalConfirm
            open={!!pendingRemove}
            title={strings.removeTitle}
            body={strings.removeConfirm(pendingRemove ? nameOf(pendingRemove) : '')}
            confirmLabel={t('common.remove')}
            onConfirm={async () => {
                const target = pendingRemove;
                setPendingRemove(null);
                await run(() => remove(target));
            }}
            onCancel={() => setPendingRemove(null)}
        />
    </>);
}
