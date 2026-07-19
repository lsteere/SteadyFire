// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _undoBar.jsx
// ============================================================================
// Post-swipe timed status bar: covers a row/card during a grace window after a
// completed swipe, showing what's about to happen, a Cancel button, and a thin
// countdown bar. Shared by swipe-to-delete (Notes) and slide-to-disable
// (EditableCard) so every deferred swipe action looks and behaves the same.
//
// Props:
//   label       — what's happening (e.g. "Deleting…", "Disabling…").
//   background  — overlay tint (danger for delete, accent/muted for others).
//   durationMs  — grace window; drives the countdown bar animation.
//   onCancel    — abort the pending action.

import { useT } from '../context/I18nContext.jsx';
import styles   from './_undoBar.module.css';

export default function UndoBar({ label, background, durationMs, onCancel }) {
    const { t } = useT();
    return (
        <div
            className={styles.undoOverlay}
            style={{ background }}
            onPointerDown={e => e.stopPropagation()}
        >
            <span className={styles.undoLabel}>{label}</span>
            {/* Fire on pointer-down so the first tap activates: on touch an onClick
                here is eaten by the default focus/blur of the row's textarea, which
                made Cancel need two taps. preventDefault stops that focus shuffle;
                onClick stays for keyboard/Enter. */}
            <button
                className={styles.undoCancel}
                onPointerDown={e => { e.preventDefault(); e.stopPropagation(); onCancel(); }}
                onClick={onCancel}
            >{t('common.cancel')}</button>
            {/* Thin countdown: shrinks from full width to 0 over the grace window. */}
            {durationMs > 0 && (
                <div className={styles.undoProgress} style={{ animationDuration: `${durationMs}ms` }} />
            )}
        </div>
    );
}
