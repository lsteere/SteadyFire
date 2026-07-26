// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _modalConfirm.jsx
// ============================================================================
// Generic confirmation dialog.
//
// Props:
//   open          — whether the modal is visible
//   title         — heading string
//   body          — string or JSX content shown below the title
//   confirmLabel  — confirm button text (default "Confirm")
//   cancelLabel   — cancel button text (default "Cancel")
//   danger        — if true, confirm button uses btn-danger (default true)
//   onConfirm()   — called when confirmed (may be async)
//   onCancel()    — called when cancelled

import { useState, useRef } from 'react';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock.js';
import { useTouchScrollContain } from '../hooks/useTouchScrollContain.js';
import { useT } from '../context/I18nContext.jsx';

export default function ModalConfirm({
    open,
    title,
    body,
    confirmLabel,            // defaults to t('common.confirm') below
    cancelLabel,             // defaults to t('common.cancel') below
    danger       = true,
    onConfirm,
    onCancel,
}) {
    const { t } = useT();
    const overlayRef = useRef(null);
    useBodyScrollLock(open);
    // Don't let a drag on the modal reach the viewport behind it.
    useTouchScrollContain(overlayRef, open);
    const [busy, setBusy] = useState(false);

    if (!open) return null;

    async function handleConfirm() {
        setBusy(true);
        try { await onConfirm(); }
        finally { setBusy(false); }
    }

    return (
        <div className="modal-overlay" ref={overlayRef}>
            <div className="modal">
                {title && <h2 className="font-xl">{title}</h2>}
                {body && <div className="font-md mb-lg">{body}</div>}
                <div className="modal-buttons">
                    <button className="btn btn-secondary font-md" onClick={onCancel} disabled={busy}>
                        {cancelLabel ?? t('common.cancel')}
                    </button>
                    <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'} font-md`} onClick={handleConfirm} disabled={busy}>
                        {busy ? '…' : (confirmLabel ?? t('common.confirm'))}
                    </button>
                </div>
            </div>
        </div>
    );
}
