// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useNavStack.js
// ============================================================================
// Owns the in-app page navigation stack and keeps it in sync with browser
// history, so hardware/back-gesture and the in-app back arrow share one source
// of truth. Extracted verbatim from App.jsx — the popstate / iOS-visibility /
// sessionStorage logic documents real iOS PWA bugs, so it is moved as-is.
//
// The bottom entry (the root page) is permanent and never popped. Each push
// adds a history entry; browser back / close route through history.back() so
// the popstate listener is the single place the stack is reduced.
//
// Two guards keep the stack bounded so it can't grow without limit:
//   * Collapse-on-revisit — pushing a page that is already on the stack (same
//     destination, not a fresh editor instance) unwinds back to the existing
//     copy instead of stacking a duplicate. This kills navigation loops such as
//     service → device_catalog → service → device_catalog … which are the real
//     source of unbounded growth (mirrors iOS singleTop / Android CLEAR_TOP).
//   * Safety cap — a high ceiling (MAX_STACK) that drops the oldest entries
//     just above the pinned root. A pure runaway backstop; it should never fire
//     in normal use now that loops collapse.
//
// Returns:
//   pageStack         — the current stack (array of descriptors)
//   currentPage       — the top descriptor (the visible page)
//   pushPage(desc)    — push a new page (+ a history entry). `desc.once` holds
//                       what to do on arriving, and is not saved for a reload
//   popPage()         — go back one page (via history.back → popstate)
//   goHome()          — collapse the whole stack back to the root in one step
//   restoreSavedStack() — re-apply the stack saved before a reload (rebuilds history entries)
//   navGuardRef       — a page sets .current to a fn returning false to block back
//   pageStackRef      — live ref to the stack (for callers that read it in events)

import { useState, useRef, useEffect } from 'react';

const STACK_KEY  = 'auto_page_stack';
const ROOT_PAGE  = 'favorites';
const rootStack  = () => [{ page: ROOT_PAGE }];

// The saved stack, or null when there is none worth restoring. Every storage
// touch here is guarded: storage can be full, or denied outright (then even
// reading `sessionStorage` throws), and a stack that cannot persist only means
// a reload lands on the root page.
function _readSavedStack() {
    try {
        const saved = JSON.parse(sessionStorage.getItem(STACK_KEY));
        if (Array.isArray(saved) && saved.length > 1 && saved[0]?.page === ROOT_PAGE) return saved;
    } catch { /* ignore */ }
    return null;
}

// ★ A descriptor's `once` is what to do on ARRIVING — open this reminder, open
// this curve's editor, raise the member picker, scroll to this card — not where
// the user is. It is never saved for a reload: a page remounted by a refresh has
// forgotten that it already did it, and did it again (the reminder sheet popped
// up on every refresh of the Reminders tab). Everything else in a descriptor is
// the place, and a reload restores it.
function _saveStack(stack) {
    try {
        const places = stack.map(({ once, ...place }) => place);
        if (stack.length > 1) sessionStorage.setItem(STACK_KEY, JSON.stringify(places));
        else                  sessionStorage.removeItem(STACK_KEY);
    } catch { /* ignore */ }
}

// Runaway backstop only — collapse-on-revisit keeps normal use far below this.
const MAX_STACK  = 50;

// Two descriptors point at the same destination when they serialize identically.
// Editors carry a unique `_editKey: Date.now()` so distinct editor instances
// never compare equal (they always push a fresh page); pure navigation pages,
// built the same way at a single call site, compare equal and so collapse.
// A non-serializable descriptor (circular payload) falls back to "not equal",
// i.e. it just pushes — the safe default.
function _sameDestination(a, b) {
    try { return JSON.stringify(a) === JSON.stringify(b); }
    catch { return false; }
}

export function useNavStack() {
    // Initialized eagerly from sessionStorage so a full page reload (PWA restart,
    // service worker refresh) never shows a flash of the root page before the
    // WebSocket connects and the saved stack is restored.
    const [pageStack, setPageStack] = useState(() => _readSavedStack() ?? rootStack());
    const pageStackRef = useRef(pageStack);
    useEffect(() => { pageStackRef.current = pageStack; }, [pageStack]);

    // A page can set navGuardRef.current to a function that returns false to
    // block back-navigation (e.g. the routine editor confirming unsaved changes).
    const navGuardRef = useRef(null);

    // Number of upcoming popstate events to swallow. Collapse-on-revisit unwinds
    // history with a single history.go(delta), which fires exactly one popstate
    // echo; we reduce the stack ourselves, so that echo must be ignored rather
    // than pop a further entry. A counter (not a time window) means we never
    // accidentally eat a genuine, fast back-button press.
    const skipPopRef = useRef(0);

    const currentPage = pageStack[pageStack.length - 1];

    function pushPage(descriptor) {
        const stack = pageStackRef.current;

        // Collapse-on-revisit: if this destination is already on the stack,
        // unwind back to it instead of stacking a duplicate.
        const existingIdx = stack.findIndex(p => _sameDestination(p, descriptor));
        if (existingIdx >= 0) {
            const delta = existingIdx - (stack.length - 1); // <= 0
            if (delta === 0) return;                         // already on top
            skipPopRef.current += 1;                         // swallow the go() echo
            history.go(delta);
            setPageStack(stack.slice(0, existingIdx + 1));
            return;
        }

        history.pushState({ depth: stack.length }, '');
        setPageStack(prev => {
            const next = [...prev, descriptor];
            if (next.length <= MAX_STACK) return next;
            // Runaway guard: keep the pinned root plus the most recent pages.
            return [next[0], ...next.slice(next.length - MAX_STACK + 1)];
        });
    }

    function popPage() {
        // Route through history so the browser stays in sync — the popstate
        // listener below performs the actual stack reduction.
        if (pageStackRef.current.length > 1) history.back();
    }

    // Collapse the whole stack back to the root in one step instead of pushing
    // another entry — keeps depth bounded and makes Back intuitive after tapping
    // Home. Unwinds browser history by the current depth, then resets to the
    // single root entry (subsequent popstate slices become no-ops at length 1).
    function goHome() {
        const depth = pageStackRef.current.length - 1;
        if (depth <= 0) return; // already home
        // Respect a page's unsaved-changes guard, exactly like back-navigation.
        // The guard may block (show its prompt) and is handed goHome itself so it
        // can re-run this collapse once the user confirms discard.
        if (navGuardRef.current && !navGuardRef.current(goHome)) return;
        history.go(-depth);
        setPageStack(rootStack());
        _saveStack(rootStack());
    }

    // The stack restores each page's scroll itself (navViewport.jsx hands the
    // document from pane to pane), so the browser must not also try: with
    // 'auto' it re-applies its own remembered offset on the popstate that pops
    // the page, a frame after we have already put the revealed page where it
    // belongs, and the later write wins.
    useEffect(() => {
        if (!('scrollRestoration' in history)) return;
        const previous = history.scrollRestoration;
        history.scrollRestoration = 'manual';
        return () => { history.scrollRestoration = previous; };
    }, []);

    useEffect(() => {
        // Mobile browsers (especially iOS Safari PWA) fire a spurious popstate
        // event when the app regains focus from the background, navigating the
        // history back to the initial entry. This pops the page stack back to
        // the root even though the user didn't press back.
        //
        // Guard: ignore any popstate that fires within 400 ms of the page
        // becoming visible. Intentional back-button presses take longer than
        // that to register after the user has just focused the app.
        let suppressUntil = 0;
        const onVisible = () => { if (!document.hidden) suppressUntil = Date.now() + 400; };
        document.addEventListener('visibilitychange', onVisible);

        const onPopState = () => {
            if (Date.now() < suppressUntil) return;
            // Echo from a collapse-on-revisit history.go — the stack was already
            // reduced by pushPage, so this event must not pop a further entry.
            if (skipPopRef.current > 0) { skipPopRef.current -= 1; return; }
            if (navGuardRef.current && !navGuardRef.current()) {
                // A page blocked the pop (e.g. the routine editor is confirming
                // discard). Re-add the entry we just left so it stays put.
                history.pushState({ depth: pageStackRef.current.length }, '');
                return;
            }
            setPageStack(prev => prev.length > 1 ? prev.slice(0, -1) : prev);
        };
        window.addEventListener('popstate', onPopState);
        return () => {
            window.removeEventListener('popstate', onPopState);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, []);

    // Persist the current stack so browser refresh restores where the user was.
    useEffect(() => { _saveStack(pageStack); }, [pageStack]);

    function restoreSavedStack() {
        const stack = _readSavedStack();
        if (!stack) return;
        for (let i = 1; i < stack.length; i++) {
            history.pushState({ depth: i }, '');
        }
        setPageStack(stack);
    }

    return {
        pageStack,
        currentPage,
        pushPage,
        popPage,
        goHome,
        restoreSavedStack,
        navGuardRef,
        pageStackRef,
    };
}
