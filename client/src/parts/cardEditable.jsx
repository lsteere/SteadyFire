// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardEditable.jsx
// ============================================================================
// The editable list-row card: builds on <Card> by adding the affordances every
// editable row shares — swipe-to-delete, the left enable/disable status
// indicator, a card menu (Enable/Disable + Duplicate), and the duplicate
// confirmation modal. The card-specific summary content and the async
// toggle/duplicate handlers are supplied by the caller; this component owns
// only the shared UI scaffold + the modal/busy state around duplicate.
//
// Props:
//   saved        — true once the entity has an id; gates the status indicator,
//                  the card menu, and swipe-to-delete (you can't toggle/delete
//                  an unsaved draft).
//   enabled      — drives the status indicator + the Enable/Disable label.
//   name         — primary label.
//   onOpen       — row tap (navigate to the editor page, or whatever the card
//                  wants tapping to do).
//   onDelete     — swipe-to-delete handler.
//   onToggle     — async enable/disable; wired to both the indicator + the menu.
//   onDuplicate(copyName) — async duplicate; wired to the menu item + confirm
//                  modal. Handed the copy's name, so every card names one alike.
//   duplicateTitle / duplicateBody — copy for the confirm modal.
//   showMenu     — show the card menu (default true; false on embedded surfaces).
//   swipe        — allow swipe-to-delete (default true; e.g. false on a
//                  navigation row that doesn't own the entity).
//   rightActions — extra corner content placed before the menu (Run button,
//                  drag handle, navigation chevron, …).
//   extraMenuItems(close) — optional extra menu items appended after Duplicate.
//   level        — severity level for the card's edge (0/omitted: none).
//   children     — meta lines rendered under the name.
//
// This draws the .card itself, and the card IS what slides — so the armed ring
// sits on the card's own edge and the frame moves with the gesture, as every
// other sliding card's does. A caller wraps it in nothing. (It used to be
// wrapped in the page's .card, which ringed the contents only.) <Card> is the
// layout inside: .card and .card-flow are both flex, in different directions,
// so they cannot share one element.
// ============================================================================

import { useState } from 'react';
import Card          from './card.jsx';
import SwipeRow from './rowSwipe.jsx';
import CardMenu      from './cardMenu.jsx';
import ModalConfirm  from './modalConfirm.jsx';
import { EnabledIcon, CopyIcon } from '../utils/Icons.jsx';
import { stripAutoName } from '../../../shared/Utils.js';
import { useT } from '../context/I18nContext.jsx';

export default function EditableCard({
    saved = true,
    enabled = true,
    name,
    nameAccessories = null,
    onOpen,
    onDelete,
    onToggle,
    onDuplicate,
    duplicateTitle,
    duplicateBody,
    showMenu = true,
    swipe = true,
    rightActions = null,
    extraMenuItems = null,
    level = 0,
    children,
}) {
    const { t } = useT();
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [busy,        setBusy]        = useState(false);

    async function confirmDuplicate() {
        setBusy(true);
        // Without the auto marker: the copy's name is its own from the start, and
        // a "·" left in the middle of it would mark nothing.
        try { await onDuplicate?.(t('common.copy_of', { name: stripAutoName(name) })); }
        finally { setBusy(false); setConfirmOpen(false); }
    }

    // Enable/disable is a slide gesture now (see SwipeRow): slide the card
    // right to disable — it rests slid-open showing the pause icon — and slide it
    // back left to re-enable. The menu keeps an Enable/Disable item as an
    // accessible fallback.
    const canToggle = swipe && saved && !!onToggle;
    const canDelete = swipe && saved && !!onDelete;

    const menu = showMenu && saved && (
        <CardMenu>
            {close => (<>
                {onToggle && (
                    <div className="drawer-item" onClick={() => { close(); onToggle(); }}>
                        <EnabledIcon />{enabled ? t('editcard.disable') : t('editcard.enable')}
                    </div>
                )}
                {onToggle && onDuplicate && <div className="drawer-divider" />}
                {onDuplicate && (
                    <div className="drawer-item" onClick={() => { close(); setConfirmOpen(true); }}>
                        <CopyIcon />{t('editcard.duplicate')}
                    </div>
                )}
                {extraMenuItems && extraMenuItems(close)}
            </>)}
        </CardMenu>
    );

    const actions = (rightActions || menu)
        ? <div className="row-actions">{rightActions}{menu}</div>
        : null;

    return (
        <>
            <SwipeRow
                className="card"
                data-severity={level || undefined}
                disabled={!(canDelete || canToggle)}
                onDelete={canDelete ? onDelete : undefined}
                undo={false}                     // every card's parent confirms the delete
                onDisable={canToggle && enabled  ? onToggle : undefined}
                onEnable={canToggle && !enabled ? onToggle : undefined}
                open={canToggle && !enabled}
                onClick={onOpen}
            >
                <Card name={name} nameAccessories={nameAccessories} actions={actions}>
                    {children}
                </Card>
            </SwipeRow>

            {onDuplicate && (
                <ModalConfirm
                    open={confirmOpen}
                    title={duplicateTitle}
                    body={duplicateBody}
                    confirmLabel={busy ? '…' : t('editcard.duplicate')}
                    danger={false}
                    onConfirm={confirmDuplicate}
                    onCancel={() => setConfirmOpen(false)}
                />
            )}
        </>
    );
}
