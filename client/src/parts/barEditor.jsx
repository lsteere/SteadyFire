// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// barEditor.jsx — an editor's own button bar, along the bottom of the screen
// ============================================================================
// The tools for what is being edited (the note editor's undo, redo and text
// size), where a thumb reaches them, instead of crowding the header.
//
// ★ IT RIDES ON TOP OF THE KEYBOARD. The page does not shrink when a phone's
//   keyboard opens, so a bar pinned to the bottom would sit behind it — exactly
//   while typing, when its buttons are wanted. It lifts itself by
//   useKeyboardInset, the measure the bottom sheet uses.
// ★ IT WEARS THE NAV BAR'S CLOTHES (.nav-bar, .nav-bar-btn) on purpose: the
//   bottom of the screen looks the same on every page. The nav bar has retired
//   by the time a record's page is open (barNav.jsx), so the two never meet.
// ★ The page ends above it by --editor-bar-height, measured and published here
//   the way barNav.jsx publishes --nav-bar-height (a separate variable, so the
//   nav bar zeroing its own on the way in cannot zero this one). Pressing one of
//   its buttons keeps the focus where it was, so the keyboard stays up.
//
// Children are the buttons, an <EditorBarButton> each, spaced evenly in the
// order given.

import { useLayoutEffect, useRef } from 'react';
import { useKeyboardInset } from '../hooks/useKeyboardInset.js';

const _noFocus = (e) => e.preventDefault();

export default function EditorBar({ label, children }) {
    const barRef  = useRef(null);
    const { bottom: kbInset } = useKeyboardInset(true);

    useLayoutEffect(() => {
        const root = document.documentElement;
        root.style.setProperty('--editor-bar-height', `${barRef.current?.offsetHeight ?? 0}px`);
        return () => root.style.setProperty('--editor-bar-height', '0px');
    }, []);

    return (
        <nav className="nav-bar" ref={barRef} aria-label={label}
             style={kbInset ? { bottom: kbInset } : undefined}>
            {children}
        </nav>
    );
}

export function EditorBarButton({ label, disabled, onClick, children }) {
    return (
        <button className="btn btn-icon nav-bar-btn" title={label} aria-label={label}
                disabled={disabled} onMouseDown={_noFocus} onClick={onClick}>
            {children}
        </button>
    );
}
