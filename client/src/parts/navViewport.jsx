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
// ★ A pane has TWO SHAPES, and which one it is in is the whole design:
//
//   IN FLOW — exactly one pane, the one the user is on. It is an ordinary block
//     in the document, so THE DOCUMENT IS ITS SCROLLER. That is the point: a
//     mobile browser hides and re-shows its address bar for the root scroller
//     and for nothing else, so a page that scrolls an inner `overflow-y: auto`
//     box gets frozen browser chrome no matter how far it scrolls. Home used to
//     be the only page in flow, which is why it was the only page whose chrome
//     moved.
//   A LAYER — every other pane: `position: fixed; inset: 0`, holding its own
//     scroll offset in its own `scrollTop`, and `visibility: hidden` unless it
//     is taking part in the slide that is running. Out of flow, so a covered
//     page contributes no document height and cannot be scrolled into view
//     behind the page on top of it.
//
// Ownership of the document changes at the moment of the push/pop, not at the
// end of the slide: the incoming page goes into flow immediately so the document
// never collapses to nothing mid-animation (it would, if every pane were a
// layer — and a document that briefly cannot scroll makes the address bar
// re-appear and resize the viewport under the slide). `scrollMap` carries each
// pane's offset across the swap, since a pane in flow has no `scrollTop` of its
// own to remember it in.
//
// Slide (iOS-style parallax): on push the incoming page slides in full-width
// from the right while the covered page parallaxes ~30% left and dims; on pop
// the leaving page slides back off to the right while the revealed page
// un-parallaxes. Driven by CSS keyframe animations (see index.css) applied to
// the PANE itself. Animating the pane rather than the page inside it is what
// keeps the two halves of the transition in lockstep: the pane is there from the
// first frame, whereas the page's own container arrives late whenever its lazy
// chunk is still loading. Which of the two slides paints on top is settled by
// DOM ORDER at a single z-index (see `nav-pane--lifted`): the incoming pane is
// later in the stack than the one it covers, and the exiting pane is rendered
// after the whole stack.
//
// Pane keys are `${index}-${page}[-editKey]`: indices are stable because the
// stack only ever appends (push) or drops its last entry (pop), so a retained
// pane keeps its key and its React instance; a new page type at an index, or an
// editor re-opened with a fresh _editKey, gets a new key and remounts. The
// leaving pane on a pop is re-rendered with its ORIGINAL key (appended after the
// stack) so React preserves its instance — it slides out showing real content,
// not a remounted blank — then it is dropped when the animation ends.

import { useRef, useState, useEffect, useLayoutEffect, Suspense } from 'react';
import { documentScrollY, scrollDocumentTo } from '../hooks/useBodyScrollLock.js';

const DURATION = 300; // keep in sync with the nav-* keyframes in index.css

const keyOf = (d, i) => `${i}-${d.page}${d._editKey ? `-${d._editKey}` : ''}`;

// Shown while a lazy-loaded page chunk is fetched (route pages are code-split in
// App.jsx). Per-pane so only the incoming page shows the spinner — the covered
// page stays visible behind it. Reuses the shell's .connection-spinner, and the
// same full-screen container the real page will render, so the placeholder sits
// at the page layer exactly as the page does.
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

    // The scroll offset each pane that is NOT in flow is holding until it comes
    // back. A pane in flow has no scrollTop of its own to keep it in, so it
    // cannot simply be read off the DOM at the moment of the swap.
    const viewportRef = useRef(null);
    const scrollMap   = useRef(new Map());

    // ⚠ The document scroll as of the last frame the user saw, tracked from a
    // listener rather than read at transition time. By the time the layout
    // effect below runs, React has already committed the new stack: the page
    // being left has left normal flow, the document has resized around whatever
    // replaced it, and the document scroll has been clamped to the NEW page. The
    // number we need to save is the one from before that commit.
    const scrollYRef = useRef(0);
    useEffect(() => {
        const onScroll = () => { scrollYRef.current = documentScrollY(); };
        window.addEventListener('scroll', onScroll, { passive: true });
        return () => window.removeEventListener('scroll', onScroll);
    }, []);

    // Hand the document to `y` and remember that we did. Both halves matter: the
    // move goes through the scroll lock (a page can change under a held one — see
    // its note), and the listener above will not fire for a move made while the
    // document is pinned, so nothing else would update the ref.
    function handDocumentTo(y) {
        scrollDocumentTo(y);
        scrollYRef.current = y;
    }

    const topIndex = stack.length - 1;
    const topKey   = keyOf(stack[topIndex], topIndex);

    useLayoutEffect(() => {
        const prev = prevRef.current;
        const next = stack;
        prevRef.current = next;

        // No structural change, or a same-length replace/restore: no animation.
        if (prev === next || prev.length === next.length) return;

        clearTimeout(timerRef.current);
        const leavingY = scrollYRef.current;

        if (next.length > prev.length) {
            // PUSH — new top slides in; previous top parallaxes left.
            const topIdx   = next.length - 1;
            const coverKey = keyOf(next[topIdx - 1], topIdx - 1);
            // The page being covered hands the document back and keeps its place
            // in the offset it will be restored from.
            scrollMap.current.set(coverKey, leavingY);
            handDocumentTo(0);
            setAnim({ enterKey: keyOf(next[topIdx], topIdx), coverKey });
            setExiting(null);
        } else {
            // POP — old top slides out; revealed top un-parallaxes. A goHome()
            // drops several entries at once; the same two panes animate.
            const oldTopIdx  = prev.length - 1;
            const newTopIdx  = next.length - 1;
            const exitKey    = keyOf(prev[oldTopIdx], oldTopIdx);
            const uncoverKey = keyOf(next[newTopIdx], newTopIdx);
            scrollMap.current.set(exitKey, leavingY);
            // The revealed page takes the document back at the offset it left.
            handDocumentTo(scrollMap.current.get(uncoverKey) || 0);
            scrollMap.current.delete(uncoverKey);
            setExiting({ descriptor: prev[oldTopIdx], key: exitKey });
            setAnim({ exitKey, uncoverKey });
        }

        timerRef.current = setTimeout(() => { setAnim(null); setExiting(null); }, DURATION + 60);
    }, [stack]);

    // Put every layer on the pixels it is holding. Runs after EVERY render, not
    // just on a stack change: the exiting pane is mounted by the setState above,
    // so it does not exist yet when that effect runs, and it has to land on its
    // saved offset before the frame it slides out on is painted.
    useLayoutEffect(() => {
        const live = new Set();
        for (const el of viewportRef.current?.children || []) {
            const key = el.dataset.paneKey;
            live.add(key);
            if (key === topKey) continue;       // in flow — the document holds it
            const want = scrollMap.current.get(key) || 0;
            if (el.scrollTop !== want) el.scrollTop = want;
        }
        // Offsets for panes goHome() dropped several at a time without ever
        // revealing them.
        for (const key of scrollMap.current.keys()) {
            if (!live.has(key)) scrollMap.current.delete(key);
        }
    });

    // `inFlow` is the single pane that owns the document. `--lifted` gives it a
    // z-index for the length of the slide only, so the layer it is sliding over
    // (push) or being slid off by (pop) orders against it — both are at the same
    // level, and DOM order decides. Idle it carries no z-index at all, so a
    // `position: fixed` child (the card kebab menu) is free to rise over the nav
    // bar instead of being trapped in the pane's stacking context.
    function paneClass(key, inFlow) {
        let cls = inFlow ? 'nav-pane' : 'nav-pane nav-pane--layer';
        if (!anim) return cls;
        if (inFlow) cls += ' nav-pane--lifted';
        if (key === anim.enterKey)   return `${cls} nav-pane--enter`;
        if (key === anim.coverKey)   return `${cls} nav-pane--cover`;
        if (key === anim.exitKey)    return `${cls} nav-pane--exit`;
        if (key === anim.uncoverKey) return `${cls} nav-pane--uncover`;
        return cls;
    }

    return (
        <div className="nav-viewport" ref={viewportRef}>
            {stack.map((descriptor, i) => {
                const active = i === topIndex;
                const key = keyOf(descriptor, i);
                return (
                    <div
                        key={key}
                        data-pane-key={key}
                        className={paneClass(key, active)}
                        {...(active ? null : { inert: '' })}
                    >
                        <Suspense fallback={<PageFallback />}>
                            {renderPage(descriptor, active)}
                        </Suspense>
                    </div>
                );
            })}

            {/* The pane being popped, kept mounted (original key) until it has
                finished sliding out. Rendered last so it sits on top. Always a
                layer — the pane in flow is the one being revealed under it. */}
            {exiting && (
                <div
                    key={exiting.key}
                    data-pane-key={exiting.key}
                    className={paneClass(exiting.key, false)}
                    inert=""
                >
                    <Suspense fallback={<PageFallback />}>
                        {renderPage(exiting.descriptor, false)}
                    </Suspense>
                </div>
            )}
        </div>
    );
}
