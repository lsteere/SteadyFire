// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { useEffect } from 'react';

// Body scroll lock for OVERLAYS — bottom sheets, modals and an in-progress drag
// (NOT the hamburger dropdown — see menuDropDown.jsx): things that float over a page and must not let the page
// travel underneath them. Ref-counted at module scope so overlays that can open
// on top of each other (a sheet raised from a modal) compose correctly: the body
// is locked while ANY of them holds a lock, and released — restoring the window
// scroll captured on the first lock — only when the last one lets go.
//
// ⚠ NOT for a page. The document is the active page's own scroller now (see the
// two-shapes note in navViewport.jsx), so a page that locked the body would be
// freezing itself. That is what every full-screen page used to do, and it is
// why the browser's address bar never moved on any page but Home.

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

// ── Moving the document while it may be pinned ──────────────────────────────
// A lock holds the document at 0 and keeps its real offset in _savedScrollY and
// in body.style.top. So while one is held, window.scrollY reads 0 and
// window.scrollTo does nothing at all — and when the lock releases it puts its
// saved offset back, whatever has happened underneath it meanwhile.
//
// ⚠ That is not hypothetical: confirming a delete pops the page, and the confirm
// modal's lock is still held at the moment the page under it changes. Without
// these two, the revealed page would be scrolled to the offset of the page that
// was just deleted. Anything that reads or moves the document goes through here.

export function documentScrollY() {
    return _lockCount > 0 ? _savedScrollY : window.scrollY;
}

export function scrollDocumentTo(y) {
    if (_lockCount === 0) { window.scrollTo(0, y); return; }
    _savedScrollY = y;
    document.body.style.top = `-${y}px`;
}

export function useBodyScrollLock(active) {
    useEffect(() => {
        if (!active) return;
        _lock();
        return _unlock;
    }, [active]);
}
