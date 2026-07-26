// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _sheet.jsx
// ============================================================================
// Generic slide-up sheet for arbitrary content. Reuses the bottom-sheet CSS
// (overlay + slide animation + scrollable body) used by _bottomSheet.jsx, but
// takes children instead of an options list.
//
// Props:
//   open       — whether the sheet is visible
//   title      — optional header label
//   onClose    — called when the overlay/backdrop is dismissed
//   children   — sheet body content

import { useState, useEffect, useRef }    from 'react';
import { flushSync, createPortal }        from 'react-dom';
import { useBodyScrollLock }              from '../hooks/useBodyScrollLock.js';
import { useTouchScrollContain }          from '../hooks/useTouchScrollContain.js';
import { useT }                           from '../context/I18nContext.jsx';

export default function Sheet({ open, title, onClose, children, keyboardAware = false }) {
    const { t } = useT();
    const [show,     setShow]     = useState(false);
    const [animOpen, setAnimOpen] = useState(false);
    const [kbInset,  setKbInset]  = useState(0);
    const overlayRef = useRef(null);

    useBodyScrollLock(open);

    // Swallow drags the sheet's own scrollers don't consume, so they can't move
    // the viewport (and with it the browser's address bar) behind the sheet.
    useTouchScrollContain(overlayRef, show);

    useEffect(() => {
        if (open) {
            // Commit the mount before animating so the slide-up transition runs
            // from its starting transform (see _bottomSheet.jsx for the why).
            flushSync(() => setShow(true));
            const raf = requestAnimationFrame(() => setAnimOpen(true));
            return () => cancelAnimationFrame(raf);
        }
        // Closing: play the slide-down, then unmount. Drive the unmount with a
        // timeout (not only transitionend, which can fail to fire if the
        // transition is interrupted) so the sheet always dismisses.
        setAnimOpen(false);
        const t = setTimeout(() => setShow(false), 350);
        return () => clearTimeout(t);
    }, [open]);

    // Keep the sheet above the on-screen keyboard by padding the overlay by the
    // keyboard's height (the part of the layout viewport the keyboard covers).
    useEffect(() => {
        const vv = window.visualViewport;
        if (!open || !keyboardAware || !vv) { setKbInset(0); return; }
        const update = () => setKbInset(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
        update();
        vv.addEventListener('resize', update);
        vv.addEventListener('scroll', update);
        return () => { vv.removeEventListener('resize', update); vv.removeEventListener('scroll', update); };
    }, [open, keyboardAware]);

    if (!show) return null;

    function handleTransitionEnd() {
        if (!animOpen) setShow(false);
    }

    // Portal to <body> (as _bottomSheet.jsx does) for two reasons: a CSS
    // transform on any ancestor — the nav pane's slide animation — would
    // otherwise become the containing block for our position:fixed overlay and
    // trap it, and rendering inline leaves the overlay a descendant of the
    // page's own scroll container, which hands a drag a second route into the
    // page below.
    return createPortal(
        <div
            ref={overlayRef}
            className={`bottom-sheet-overlay${animOpen ? ' open' : ''}`}
            style={kbInset ? { paddingBottom: kbInset } : undefined}
            onClick={onClose}
        >
            <div
                className="bottom-sheet"
                onTransitionEnd={handleTransitionEnd}
                onClick={e => e.stopPropagation()}
            >
                <div className="bottom-sheet-title bottom-sheet-title--multi">
                    <span>{title}</span>
                    <span className="bottom-sheet-header-actions">
                        <button className="bottom-sheet-cancel" onClick={onClose}>{t('common.close')}</button>
                    </span>
                </div>
                <div className="bottom-sheet-body">
                    {children}
                </div>
            </div>
        </div>,
        document.body
    );
}
