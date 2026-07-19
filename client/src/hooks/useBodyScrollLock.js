// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { useEffect } from 'react';

// Body scroll lock, ref-counted at module scope so multiple simultaneously
// mounted full-screen pages (e.g. the nav pane host keeps a covered page
// mounted behind the active one) compose correctly: the body is locked while
// ANY page holds a lock and only released — restoring the original window
// scroll — when the last one lets go. The window scrollY captured on the first
// lock is the home-screen position, so it is restored when the stack unwinds.

let _lockCount   = 0;
let _savedScrollY = 0;

function _lock() {
    if (_lockCount === 0) {
        _savedScrollY = window.scrollY;
        const body = document.body;
        body.style.position = 'fixed';
        body.style.top      = `-${_savedScrollY}px`;
        body.style.width    = '100%';
        body.style.overflow = 'hidden';
    }
    _lockCount++;
}

function _unlock() {
    if (_lockCount === 0) return;
    _lockCount--;
    if (_lockCount === 0) {
        const body = document.body;
        body.style.position = '';
        body.style.top      = '';
        body.style.width    = '';
        body.style.overflow = '';
        window.scrollTo(0, _savedScrollY);
    }
}

export function useBodyScrollLock(active) {
    useEffect(() => {
        if (!active) return;
        _lock();
        return _unlock;
    }, [active]);
}
