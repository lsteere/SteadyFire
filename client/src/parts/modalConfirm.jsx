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
//   confirmWord   — if set, the user must TYPE this word before Confirm enables
//   confirmDisabled — the body has not been filled in yet, so there is nothing
//                   to confirm. Distinct from confirmWord: that is a friction
//                   gate on an irreversible action, this is an unanswered
//                   question, and a dialog that asks for a value must not let
//                   the user say "yes" without giving one.
//   onConfirm()   — called when confirmed (may be async)
//   onCancel()    — called when cancelled
//   altLabel, onAlt() — an optional SECOND way to go ahead, between Cancel
//                   and Confirm, for a question with two answers that both
//                   proceed (switching Matter off: unpair, or keep paired)
//
// confirmWord exists for the small class of actions a wrong tap cannot undo —
// powering off a headless machine that then needs someone to walk to it. It
// lives here rather than in the one page that needs it so the NEXT such action
// gets the same gate instead of inventing a second one. Ordinary destructive
// actions should not use it: friction everywhere is friction nowhere.

import { useState, useRef, useEffect } from 'react';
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
    confirmWord,
    confirmDisabled = false,
    onConfirm,
    onCancel,
    altLabel,
    onAlt,
}) {
    const { t } = useT();
    const overlayRef = useRef(null);
    useBodyScrollLock(open);
    // Don't let a drag on the modal reach the viewport behind it.
    useTouchScrollContain(overlayRef, open);
    const [busy,  setBusy]  = useState(false);
    const [typed, setTyped] = useState('');

    // Closing returns null but does NOT unmount — without this, a word typed
    // once stays typed, and the second visit is a bare tap on Confirm.
    useEffect(() => { if (!open) setTyped(''); }, [open]);

    // Case- and whitespace-insensitive: the gate is proving intent, not typing
    // accuracy, and a phone keyboard fights an exact-case match.
    const wordOk = !confirmWord
        || typed.trim().toLowerCase() === String(confirmWord).trim().toLowerCase();

    if (!open) return null;

    async function handle(action) {
        setBusy(true);
        try { await action(); }
        finally { setBusy(false); }
    }

    return (
        <div className="modal-overlay" ref={overlayRef}>
            <div className="modal">
                {title && <h2 className="font-xl">{title}</h2>}
                {body && <div className="font-md mb-lg">{body}</div>}
                {confirmWord && (
                    <div className="col gap-sm mb-lg">
                        <span className="font-md dim">
                            {t('common.confirm_type_word', { word: confirmWord })}
                        </span>
                        <input
                            type="text"
                            value={typed}
                            onChange={e => setTyped(e.target.value)}
                            autoComplete="off"
                            autoCapitalize="characters"
                            spellCheck={false}
                        />
                    </div>
                )}
                <div className="modal-buttons">
                    <button className="btn btn-secondary font-md" onClick={onCancel} disabled={busy}>
                        {cancelLabel ?? t('common.cancel')}
                    </button>
                    {onAlt && (
                        <button className="btn btn-secondary font-md" onClick={() => handle(onAlt)} disabled={busy}>
                            {altLabel}
                        </button>
                    )}
                    <button
                        className={`btn ${danger ? 'btn-danger' : 'btn-primary'} font-md`}
                        onClick={() => handle(onConfirm)}
                        disabled={busy || !wordOk || confirmDisabled}
                    >
                        {busy ? '…' : (confirmLabel ?? t('common.confirm'))}
                    </button>
                </div>
            </div>
        </div>
    );
}
