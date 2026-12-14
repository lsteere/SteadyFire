// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useKeyboardInset.js
// ============================================================================
// How many pixels at the bottom of the layout viewport the on-screen keyboard
// covers right now — 0 with no keyboard up, and 0 while `active` is false.
//
// Mobile browsers lay the keyboard OVER the page rather than shrinking it (the
// page does not opt into `interactive-widget=resizes-content`), so anything
// pinned to the bottom of the screen sits behind the keyboard unless it lifts
// itself by this much. The bottom sheet pads its overlay by it; the editor bar
// rides on top of the keyboard by it. (While the page is pinch-zoomed it also
// keeps such a thing at the visible bottom edge, which is where it belongs.)

import { useEffect, useState } from 'react';

export function useKeyboardInset(active = true) {
    const [inset, setInset] = useState(0);

    useEffect(() => {
        const vv = window.visualViewport;
        if (!active || !vv) { setInset(0); return; }
        const update = () => setInset(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
        update();
        vv.addEventListener('resize', update);
        vv.addEventListener('scroll', update);
        return () => { vv.removeEventListener('resize', update); vv.removeEventListener('scroll', update); };
    }, [active]);

    return inset;
}
