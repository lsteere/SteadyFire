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
// Returns:
//   pageStack         — the current stack (array of descriptors)
//   currentPage       — the top descriptor (the visible page)
//   pushPage(desc)    — push a new page (+ a history entry)
//   popPage()         — go back one page (via history.back → popstate)
//   goHome()          — collapse the whole stack back to the root in one step
//   applyRestoredStack(stack) — restore a saved stack (rebuilds history entries)
//   navGuardRef       — a page sets .current to a fn returning false to block back
//   pageStackRef      — live ref to the stack (for callers that read it in events)

import { useState, useRef, useEffect } from 'react';

export const STACK_KEY = 'auto_page_stack';
const ROOT_PAGE  = 'favorites';
const rootStack  = () => [{ page: ROOT_PAGE }];

export function useNavStack() {
    // Initialized eagerly from sessionStorage so a full page reload (PWA restart,
    // service worker refresh) never shows a flash of the root page before the
    // WebSocket connects and the saved stack is restored.
    const [pageStack, setPageStack] = useState(() => {
        try {
            const saved = JSON.parse(sessionStorage.getItem(STACK_KEY));
            if (Array.isArray(saved) && saved.length > 1 && saved[0]?.page === ROOT_PAGE) {
                return saved;
            }
        } catch { /* ignore */ }
        return rootStack();
    });
    const pageStackRef = useRef(pageStack);
    useEffect(() => { pageStackRef.current = pageStack; }, [pageStack]);

    // A page can set navGuardRef.current to a function that returns false to
    // block back-navigation (e.g. the routine editor confirming unsaved changes).
    const navGuardRef = useRef(null);

    const currentPage = pageStack[pageStack.length - 1];

    function pushPage(descriptor) {
        history.pushState({ depth: pageStackRef.current.length }, '');
        setPageStack(prev => [...prev, descriptor]);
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
        sessionStorage.removeItem(STACK_KEY);
    }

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
    useEffect(() => {
        if (pageStack.length > 1) sessionStorage.setItem(STACK_KEY, JSON.stringify(pageStack));
        else                      sessionStorage.removeItem(STACK_KEY);
    }, [pageStack]);

    function applyRestoredStack(stack) {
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
        applyRestoredStack,
        navGuardRef,
        pageStackRef,
    };
}
