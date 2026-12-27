// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useKeyboardInset.js
// ============================================================================
// How many pixels of the layout viewport cannot be seen right now, as
// { top, bottom }: `bottom` is what the on-screen keyboard covers, `top` what
// slid off when the browser moved the view up to reach a field. Both are 0 with
// no keyboard up, and while `active` is false.
//
// Mobile browsers lay the keyboard OVER the page rather than shrinking it (the
// page does not opt into `interactive-widget=resizes-content`), so anything
// pinned to the bottom of the screen sits behind the keyboard unless it lifts
// itself by `bottom`. The bottom sheet pads its overlay by both, so it fits in
// what is left; the editor bar rides on top of the keyboard by `bottom`. (While
// the page is pinch-zoomed it also keeps such a thing at the visible bottom
// edge, which is where it belongs.)

import { useEffect, useState } from 'react';

const _NONE = Object.freeze({ top: 0, bottom: 0 });

export function useKeyboardInset(active = true) {
    const [inset, setInset] = useState(_NONE);

    useEffect(() => {
        const vv = window.visualViewport;
        if (!active || !vv) { setInset(_NONE); return; }
        const update = () => {
            const top    = Math.max(0, vv.offsetTop);
            const bottom = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
            // The same object when nothing moved, so nothing renders again.
            setInset(prev => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
        };
        update();
        vv.addEventListener('resize', update);
        vv.addEventListener('scroll', update);
        return () => { vv.removeEventListener('resize', update); vv.removeEventListener('scroll', update); };
    }, [active]);

    return inset;
}
