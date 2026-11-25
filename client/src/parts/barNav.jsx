// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// barNav.jsx — the pinned bottom bar of top-level destinations
// ============================================================================
// The seven top-level pages (navDestinations.js), icons only, pinned to the
// bottom of the viewport. A per-user setting switches it off.
//
// ★ RENDERED ONCE, BY App.jsx, OUTSIDE THE NAV PANES. It is deliberately not a
// child of the page shell: Home is the ROOT pane and sits in normal document
// flow, while the other pages are `fixed; inset:0` panes, so a bar living
// inside the shell would have to be built twice and would slide off with its
// page on every hop. One fixed element above the panes stays put while pages
// slide under it, which is also how the bar is supposed to behave — the
// destinations are peers, so the furniture that switches between them should
// not move.
//
// ★ THERE IS NO HOME BUTTON, AND THE BAR STILL SHOWS ON HOME. Those are two
// separate facts and both are deliberate. Home is not a peer of the seven: it is
// the floor of the stack rather than a push, it has no gate, and it is already
// one tap away from every sub-page via the header's own Home button — a sixth
// icon would be a second way to do a thing that is not missing. Showing the bar
// on Home is what makes the FIRST hop free; without it the bar would only ever
// help somebody already inside one of the seven. On Home no button is marked
// current, because none of them is where you are.
//
// ★ IT SHOWS ONLY WHERE ITS DESTINATIONS ARE PEERS — Home and the seven. Push
// into a record (a watch, a routine, a device) and it goes, for two reasons
// that point the same way: those pages already own their bottom edge with the
// record-lifecycle footer, and a tab tap out of a dirty editor would have to be
// routed through its unsaved-changes guard first. Letting the bar retire on the
// way in costs nothing and is what a phone user already expects.
//
// ⚠ Fewer than three destinations and it does not render at all. Devices and
// the Organizer are ungated; the other five each need a command, so a restricted
// account can be entitled to those two and nothing else — and a one- or
// two-icon "bar" reads as broken furniture rather than as a short list. The
// hamburger still offers whatever that user can reach.

import { useLayoutEffect, useRef } from 'react';
import { useNav }  from '../context/NavContext.js';
import { useUser } from '../context/UserContext.js';
import { useT }    from '../context/I18nContext.jsx';
import { visibleDestinations, isNavDestination } from '../utils/navDestinations.js';

const HOME_PAGE  = 'favorites';
const MIN_ITEMS  = 3;

export default function NavBar({ currentPage }) {
    const nav = useNav();
    const { user, settings } = useUser();
    const { t } = useT();
    const barRef = useRef(null);

    // ★ ABSENT MEANS ON. defaultSettings() only stamps a value at account
    // CREATION, so every account that already existed has no show_nav_bar key
    // at all — reading `=== 1` would have shipped the bar switched off for
    // exactly the people who never got the chance to choose. Undefined is not a
    // preference, and the answer to "no stated preference" here is the default.
    const wanted  = settings?.show_nav_bar !== 0;
    const onPeer  = currentPage === HOME_PAGE || isNavDestination(currentPage);
    const items   = visibleDestinations(user, nav.hiddenPages);
    const visible = !!user && wanted && onPeer && items.length >= MIN_ITEMS;

    // Publish the bar's real height so the page underneath can end above it —
    // measured rather than hardcoded, exactly as the header publishes
    // --sticky-card-top, because the bar is rem-sized and follows the browser
    // font size. ⚠ The cleanup is the whole point: the bar unmounts on the way
    // into an editor, and a stale height would leave that page a strip of dead
    // space at the bottom with nothing in it.
    useLayoutEffect(() => {
        const root = document.documentElement;
        if (!visible || !barRef.current) {
            root.style.setProperty('--nav-bar-height', '0px');
            return;
        }
        root.style.setProperty('--nav-bar-height', `${barRef.current.offsetHeight}px`);
        return () => root.style.setProperty('--nav-bar-height', '0px');
    }, [visible, items.length]);

    if (!visible) return null;

    return (
        <nav className="nav-bar" ref={barRef} aria-label={t('common.menu')}>
            {items.map(({ page, navKey, labelKey, Icon }) => {
                const label = t(labelKey);
                return (
                    // `aria-current` carries the active state for assistive tech
                    // AND is what the stylesheet hooks the filled pill onto, so
                    // there is no second class saying the same thing.
                    <button
                        key={page}
                        className="btn btn-icon nav-bar-btn"
                        onClick={nav[navKey]}
                        title={label}
                        aria-label={label}
                        aria-current={currentPage === page ? 'page' : undefined}
                    >
                        <Icon />
                    </button>
                );
            })}
        </nav>
    );
}
