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
import SwipeToDelete from './_swipeToDelete.jsx';
import CardMenu      from './_cardMenu.jsx';
import ModalConfirm  from './_modalConfirm.jsx';
import { StatusIndicator, EnabledIcon, CopyIcon } from '../utils/Icons.jsx';
import { useLongPress } from '../hooks/useLongPress.js';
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

    // Enable/disable requires a deliberate long-press (with the same fill-bar
    // progress as the mode buttons) so a stray tap on the zap can't flip state.
    const togglePress = useLongPress(() => onToggle?.());

    async function confirmDuplicate() {
        setBusy(true);
        try { await onDuplicate?.(); }
        finally { setBusy(false); setConfirmOpen(false); }
    }

    const status = saved && onToggle && (
        <span
            className="longpress-progress"
            style={{ cursor: 'pointer', display: 'flex', flexShrink: 0, alignSelf: 'center' }}
            title={enabled ? 'Enabled — hold to disable' : 'Disabled — hold to enable'}
            onClick={e => e.stopPropagation()}
            {...togglePress}
        >
            <StatusIndicator enabled={enabled} broken={broken} />
        </span>
    );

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
                as={SwipeToDelete}
                disabled={!(swipe && saved && onDelete)}
                onDelete={onDelete}
                onClick={onOpen}
                broken={broken}
                brokenTitle={brokenTitle}
                name={name}
                nameAccessories={nameAccessories}
                status={status}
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
