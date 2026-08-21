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
// the PANE itself, which is why every pushed pane carries `nav-pane--stacked`
// (its own full-screen opaque layer). Animating the pane rather than the page
// inside it is what keeps the two halves of the transition in lockstep: the
// pane is there from the first frame, whereas the page's own container arrives
// late whenever its lazy chunk is still loading. The root pane (Home) is index
// 0, lives in normal flow under the app header and so is never --stacked; it
// stays static and pushed pages simply slide over it.
//
// Pane keys are `${index}-${page}[-editKey]`: indices are stable because the
// stack only ever appends (push) or drops its last entry (pop), so a retained
// pane keeps its key and its React instance; a new page type at an index, or an
// editor re-opened with a fresh _editKey, gets a new key and remounts. The
// leaving pane on a pop is re-rendered with its ORIGINAL key (appended after the
// stack) so React preserves its instance — it slides out showing real content,
// not a remounted blank — then it is dropped when the animation ends.

import { useRef, useState, useLayoutEffect, Suspense } from 'react';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock.js';

const DURATION = 300; // keep in sync with the nav-* keyframes in index.css

const keyOf = (d, i) => `${i}-${d.page}${d._editKey ? `-${d._editKey}` : ''}`;

// Shown while a lazy-loaded page chunk is fetched (route pages are code-split in
// App.jsx). Per-pane so only the incoming page shows the spinner — the covered
// page stays visible behind it. Reuses the shell's .connection-spinner, and the
// same full-screen container the real page will render, so the placeholder sits
// at the page layer (over the sticky header) exactly as the page does.
const PageFallback = () => (
    <div className="drawer-container--fullscreen row center-x">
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

    // ★ Freeze the document while anything is stacked over the root.
    //
    // The root pane stays in NORMAL FLOW (see the header note), so its full
    // height — often well past the viewport — remains part of the document even
    // when it is completely hidden behind a stacked pane. Nothing was stopping
    // that document from scrolling underneath the overlay, and it did: caught
    // in the wild at scrollY 551 behind a `fixed; inset:0` pane.
    //
    // Two things fall out of that, and the second is the one that bites:
    //   · A stacked pane's own scroller only consumes a gesture when its content
    //     overflows. On a short page — a Groups or Kits tab with a handful of
    //     cards — there is nothing to scroll, so every wheel/touch chains
    //     straight through to the document behind.
    //   · On a phone, that document scroll drives the ADDRESS BAR. A
    //     `fixed; inset:0` pane is sized to the LAYOUT viewport, so once the bar
    //     hides, the visual viewport is taller than the pane and a strip of the
    //     page behind shows at the bottom — scrolling, because the document is
    //     what is moving. That is the "background page on the bottom half" bug,
    //     and it is why it reproduces on a phone but barely on a desktop.
    //
    // ⚠ Includes `exiting` on purpose: releasing the lock the moment the stack
    // shortens would restore the saved scroll mid-animation and jump the page
    // out from under the pane still sliding off it.
    //
    // The hook is ref-counted at module scope precisely so this composes with
    // the overlays (bottom sheets, confirms) that already lock — its own header
    // named this caller as the reason, and it simply had never been wired up.
    useBodyScrollLock(stack.length > 1 || !!exiting);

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

    // `stacked` marks every pane above the root: those are the full-screen
    // layers that slide. The root pane (index 0) is excluded so Home keeps its
    // place in normal document flow beneath the app header.
    function paneClass(key, stacked) {
        const base = stacked ? 'nav-pane nav-pane--stacked' : 'nav-pane';
        if (!anim) return base;
        if (key === anim.enterKey)   return `${base} nav-pane--enter`;
        if (key === anim.coverKey)   return `${base} nav-pane--cover`;
        if (key === anim.exitKey)    return `${base} nav-pane--exit`;
        if (key === anim.uncoverKey) return `${base} nav-pane--uncover`;
        return base;
    }

    return (
        <>
            {stack.map((descriptor, i) => {
                const active = i === topIndex;
                const key = keyOf(descriptor, i);
                return (
                    <div key={key} className={paneClass(key, i > 0)} {...(active ? null : { inert: '' })}>
                        <Suspense fallback={<PageFallback />}>
                            {renderPage(descriptor, active)}
                        </Suspense>
                    </div>
                );
            })}

            {/* The pane being popped, kept mounted (original key) until it has
                finished sliding out. Rendered last so it sits on top. Always
                stacked — the root pane can never be the one popped. */}
            {exiting && (
                <div key={exiting.key} className={paneClass(exiting.key, true)} inert="">
                    <Suspense fallback={<PageFallback />}>
                        {renderPage(exiting.descriptor, false)}
                    </Suspense>
                </div>
            )}
        </>
    );
}
