// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _navViewport.jsx
// ============================================================================
// Renders the navigation stack as a set of layered panes — one per live stack
// entry — so a covered page stays MOUNTED behind the active one. That gives:
//   • exact state/scroll preservation (the covered page's DOM is never torn
//     down, so its scroll position is literally still there when revealed), and
//   • both the outgoing and incoming pages present during a push/pop, which the
//     slide transition needs.
//
// Slide (iOS-style parallax): on push the incoming page slides in full-width
// from the right while the covered page parallaxes ~30% left and dims; on pop
// the leaving page slides back off to the right while the revealed page
// un-parallaxes. Driven by CSS keyframe animations (see index.css) applied to
// each page's `.drawer-container--fullscreen`. Home (no such container) and the
// commission modal don't match the selector, so they stay static and the page
// simply slides in/out over them.
//
// Pane keys are `${index}-${page}[-editKey]`: indices are stable because the
// stack only ever appends (push) or drops its last entry (pop), so a retained
// pane keeps its key and its React instance; a new page type at an index, or an
// editor re-opened with a fresh _editKey, gets a new key and remounts. The
// leaving pane on a pop is re-rendered with its ORIGINAL key (appended after the
// stack) so React preserves its instance — it slides out showing real content,
// not a remounted blank — then it is dropped when the animation ends.

import { useRef, useState, useLayoutEffect, Suspense } from 'react';

const DURATION = 300; // keep in sync with the nav-* keyframes in index.css

const keyOf = (d, i) => `${i}-${d.page}${d._editKey ? `-${d._editKey}` : ''}`;

// Shown while a lazy-loaded page chunk is fetched (route pages are code-split in
// App.jsx). Per-pane so only the incoming page shows the spinner — the covered
// page stays visible behind it. Reuses the shell's .connection-spinner.
const PageFallback = () => (
    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', padding: 'var(--space-2xl)' }}>
        <div className="connection-spinner" />
    </div>
);

export default function NavViewport({ stack, renderPage }) {
    const prevRef         = useRef(stack);
    const timerRef        = useRef(null);
    // anim: which keys are animating and how, for the current push/pop.
    const [anim,    setAnim]    = useState(null);
    // exiting: the just-popped pane, kept mounted (with its original key) until
    // its slide-out finishes.
    const [exiting, setExiting] = useState(null);

    useLayoutEffect(() => {
        const prev = prevRef.current;
        const next = stack;
        prevRef.current = next;

        // No structural change, or a same-length replace/restore: no animation.
        if (prev === next || prev.length === next.length) return;

        clearTimeout(timerRef.current);

        if (next.length > prev.length) {
            // PUSH — new top slides in; previous top parallaxes left.
            const topIdx = next.length - 1;
            setAnim({
                enterKey: keyOf(next[topIdx], topIdx),
                coverKey: keyOf(next[topIdx - 1], topIdx - 1),
            });
            setExiting(null);
        } else {
            // POP — old top slides out; revealed top un-parallaxes.
            const oldTopIdx = prev.length - 1;
            const newTopIdx = next.length - 1;
            setExiting({ descriptor: prev[oldTopIdx], key: keyOf(prev[oldTopIdx], oldTopIdx) });
            setAnim({
                exitKey:    keyOf(prev[oldTopIdx], oldTopIdx),
                uncoverKey: keyOf(next[newTopIdx], newTopIdx),
            });
        }

        timerRef.current = setTimeout(() => { setAnim(null); setExiting(null); }, DURATION + 60);
    }, [stack]);

    const topIndex = stack.length - 1;

    function paneClass(key) {
        if (!anim) return 'nav-pane';
        if (key === anim.enterKey)   return 'nav-pane nav-pane--enter';
        if (key === anim.coverKey)   return 'nav-pane nav-pane--cover';
        if (key === anim.exitKey)    return 'nav-pane nav-pane--exit';
        if (key === anim.uncoverKey) return 'nav-pane nav-pane--uncover';
        return 'nav-pane';
    }

    return (
        <>
            {stack.map((descriptor, i) => {
                const active = i === topIndex;
                const key = keyOf(descriptor, i);
                return (
                    <div key={key} className={paneClass(key)} {...(active ? null : { inert: '' })}>
                        <Suspense fallback={<PageFallback />}>
                            {renderPage(descriptor, active)}
                        </Suspense>
                    </div>
                );
            })}

            {/* The pane being popped, kept mounted (original key) until it has
                finished sliding out. Rendered last so it sits on top. */}
            {exiting && (
                <div key={exiting.key} className={paneClass(exiting.key)} inert="">
                    <Suspense fallback={<PageFallback />}>
                        {renderPage(exiting.descriptor, false)}
                    </Suspense>
                </div>
            )}
        </>
    );
}
