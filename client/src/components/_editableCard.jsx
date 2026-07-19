// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _editableCard.jsx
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
//   broken       — shows the ⚠ badge + the broken status dot.
//   brokenTitle  — tooltip for the ⚠ badge (default "Broken").
//   name         — primary label.
//   onOpen       — row tap (navigate to the editor page, or whatever the card
//                  wants tapping to do).
//   onDelete     — swipe-to-delete handler.
//   onToggle     — async enable/disable; wired to both the indicator + the menu.
//   onDuplicate  — async duplicate; wired to the menu item + confirm modal.
//   duplicateTitle / duplicateBody — copy for the confirm modal.
//   showMenu     — show the card menu (default true; false on embedded surfaces).
//   swipe        — allow swipe-to-delete (default true; e.g. false on a
//                  navigation row that doesn't own the entity).
//   rightActions — extra card-right content placed before the menu (Run button,
//                  drag handle, navigation chevron, …).
//   extraMenuItems(close) — optional extra menu items appended after Duplicate.
//   children     — card-left meta lines rendered under the name.
// ============================================================================

import { useState } from 'react';
import Card          from './_card.jsx';
import SwipeRow from './_swipeRow.jsx';
import CardMenu      from './_cardMenu.jsx';
import ModalConfirm  from './_modalConfirm.jsx';
import { EnabledIcon, CopyIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function EditableCard({
    saved = true,
    enabled = true,
    broken = false,
    brokenTitle,        // defaults to t('editcard.broken') below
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
    children,
}) {
    const { t } = useT();
    brokenTitle = brokenTitle ?? t('editcard.broken');
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [busy,        setBusy]        = useState(false);

    async function confirmDuplicate() {
        setBusy(true);
        try { await onDuplicate?.(); }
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
            <Card
                as={SwipeRow}
                disabled={!(canDelete || canToggle)}
                onDelete={canDelete ? onDelete : undefined}
                onDisable={canToggle && enabled  ? onToggle : undefined}
                onEnable={canToggle && !enabled ? onToggle : undefined}
                open={canToggle && !enabled}
                onClick={onOpen}
                broken={broken}
                brokenTitle={brokenTitle}
                name={name}
                nameAccessories={nameAccessories}
                actions={actions}
            >
                {children}
            </Card>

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
