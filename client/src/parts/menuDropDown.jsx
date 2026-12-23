// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// menuDropDown.jsx — Reusable dropdown component
// ============================================================================

import { useRef, useEffect } from 'react';

// ⚠ No body scroll lock here, deliberately. The panel hangs off a sticky header
// and any touch outside it closes it, so the page moving underneath cannot move
// the menu. Locking the body pins the document at scrollY 0, and Firefox Android
// answers that by bringing back its hidden address bar OVER the header — the top
// of the menu was cut off whenever the page was scrolled.
export default function MenuDropDown({ watch, isOpen, onToggle, onClose, align = 'left', children }) {
    const wrapRef = useRef(null);

    useEffect(() => {
        if (!isOpen) return;
        function handleDown(e) {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) onClose();
        }
        document.addEventListener('pointerdown', handleDown);
        return () => document.removeEventListener('pointerdown', handleDown);
    }, [isOpen, onClose]);

    return (
        <div className="drawer-wrap" ref={wrapRef}>
            <span onClick={onToggle}>{watch}</span>
            <div
                className={`drawer-panel drawer-panel--${align}${isOpen ? ' open' : ''}`}
                onWheel={e => e.stopPropagation()}
                onTouchMove={e => e.stopPropagation()}
            >
                {children}
            </div>
        </div>
    );
}
