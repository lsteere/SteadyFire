// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useDirtyNavGuard
// ============================================================================
// The one implementation of "this editor has unsaved changes — ask before
// leaving". Every editor page calls this instead of hand-rolling the guard.
//
// WHY THIS EXISTS AS A HOOK
//
// The guard is a bare function on a shared ref, and App.jsx consumes it as:
//
//     if (navGuardRef.current && !navGuardRef.current(action)) return;
//
// so the return value is INVERTED relative to how it reads: `true` means "let
// the navigation through", `false` means "I am holding it". Nothing enforced
// that. Writing `return false` on the clean path — which reads perfectly
// sensibly as "not dirty, nothing to guard" — silently traps the user on the
// page with no way out but a reload. That is a catastrophic, invisible failure
// mode sitting behind a hand-copied boolean in a dozen files.
//
// There is a second trap of the same shape: install the guard, forget to render
// the discard modal, and dirty navigation blocks forever with no prompt. So
// this hook RETURNS THE MODAL as an element rather than trusting each caller to
// remember it — you cannot take the guard without taking the prompt.
//
// Callers now express only WHAT IS TRUE (am I dirty?) and WHAT TO DO (close,
// discard). The polarity, the ref lifecycle, the beforeunload handler, and the
// clear-before-proceed ordering are decided once, here.
//
// Usage:
//     const { dirtyModal } = useDirtyNavGuard({
//         navGuardRef, open, active, isDirty, onClose,
//         bodyKey: 'modeedit.discard_body',
//     });
//     ...
//     return <Page …>{…}{dirtyModal}</Page>;
//
// Params:
//   navGuardRef — the shared guard ref threaded down from App
//   open        — page visible
//   active      — pane active (guard is released while covered by another page)
//   isDirty     — whether there are unsaved changes
//   onClose()   — pop the nav stack (used when the guard fired with no
//                 continuation, i.e. the header back button)
//   bodyKey     — i18n key for the modal body
//   onLeave     — optional side effect run whenever the page is actually left,
//                 clean or discarded (deferred-new records use it to clean up
//                 a placeholder that was never kept)
//   onDiscard   — optional side effect run only when the user confirms discard
//                 (e.g. resetting a draft on a page that stays mounted)
//   showToast   — the App toast, for saved()
//   closeOnSave — true on an editor for ONE record (opened from a list): Save
//                 also closes it. A settings editor stays, so a setting can be
//                 tuned without being found again (Save_Rules_Design.md rule 3).
//
// Returns saved(message?) — call it once a Save has succeeded, and nothing
// else after. It says "Saved" (every editor in the same word; a caller passes
// its own only when it says MORE, e.g. "Invite sent"), and on a record editor
// clears the guard and closes — in that order, for the reason confirmDiscard
// gives below.

import { useState, useRef, useEffect } from 'react';
import ModalConfirm from '../parts/modalConfirm.jsx';
import { useT } from '../context/I18nContext.jsx';

export function useDirtyNavGuard({
    navGuardRef,
    open,
    active,
    isDirty,
    onClose,
    bodyKey,
    onLeave  = null,
    onDiscard = null,
    showToast = null,
    closeOnSave = false,
}) {
    const { t } = useT();
    const [discardOpen, setDiscardOpen] = useState(false);
    const pendingNavRef = useRef(null);

    // Read the dirty flag and the callbacks through refs so the install effect
    // depends only on [open, active]. Putting isDirty in the deps would tear the
    // guard down and rebuild it on every keystroke, and a stale closure would
    // otherwise decide navigation with an out-of-date answer.
    const isDirtyRef  = useRef(false);
    const onLeaveRef  = useRef(onLeave);
    const onCloseRef  = useRef(onClose);
    const onDiscardRef = useRef(onDiscard);
    useEffect(() => { isDirtyRef.current   = isDirty;   }, [isDirty]);
    useEffect(() => { onLeaveRef.current   = onLeave;   }, [onLeave]);
    useEffect(() => { onCloseRef.current   = onClose;   }, [onClose]);
    useEffect(() => { onDiscardRef.current = onDiscard; }, [onDiscard]);

    useEffect(() => {
        if (!open || !active || !navGuardRef) return;

        navGuardRef.current = (proceed) => {
            if (!isDirtyRef.current) {
                onLeaveRef.current?.();
                return true;                       // ALLOW — see the note above
            }
            pendingNavRef.current = proceed ?? null;
            setDiscardOpen(true);
            return false;                          // BLOCK until the user answers
        };

        const onBeforeUnload = (e) => {
            if (isDirtyRef.current) { e.preventDefault(); e.returnValue = ''; }
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => {
            navGuardRef.current = null;
            window.removeEventListener('beforeunload', onBeforeUnload);
        };
    }, [open, active, navGuardRef]);

    function confirmDiscard() {
        setDiscardOpen(false);
        onDiscardRef.current?.();
        onLeaveRef.current?.();
        // Clear the guard BEFORE proceeding: the discard has not re-rendered
        // yet, so a still-installed guard would re-block the very navigation it
        // was just asked to complete — trapping the user a second way.
        if (navGuardRef) navGuardRef.current = null;
        const proceed = pendingNavRef.current;
        pendingNavRef.current = null;
        if (proceed) proceed(); else onCloseRef.current?.();
    }

    function cancelDiscard() {
        pendingNavRef.current = null;
        setDiscardOpen(false);
    }

    function saved(message = null) {
        showToast?.(message ?? t('app.saved'));
        if (!closeOnSave) return;
        if (navGuardRef) navGuardRef.current = null;
        onCloseRef.current?.();
    }

    const dirtyModal = (
        <ModalConfirm
            open={discardOpen}
            title={t('common.discard_title')}
            body={bodyKey ? t(bodyKey) : undefined}
            confirmLabel={t('common.discard')}
            danger
            onConfirm={confirmDiscard}
            onCancel={cancelDiscard}
        />
    );

    return { dirtyModal, confirmDiscard, cancelDiscard, discardOpen, saved };
}
