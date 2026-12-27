// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageHeader.jsx
// ============================================================================
// Home header:    <Header connected onAdd modes activeModeCid onModeActivate onModeDeactivate />
// Sub-screen:     <Header title onClose onAdd={optional} actions={optional} titleIcon={optional} menu={optional} titleAction={optional} />
//
// Both carry the Quick Note button right after the title (buttonQuickNote.jsx;
// it draws nothing unless My Settings switches it on).
//
// `menu` false leaves the app's hamburger off a sub-screen (the note editor:
// a page for writing, whose own ⋮ is the only menu it shows).
// `titleAction` is the one button after a sub-screen's title: the Quick Note
// button unless the page gives its own (the Organizer's tag — its ＋ already
// adds; user, 2026-12-22) or null for none (the note editor: a second way to
// start a note, on the page where one is being written — user, 2026-12-14).
// Not one switch with `menu`: a page may want one off without the other.

import { useRef, useLayoutEffect } from 'react';
import MenuHamburger from './menuHamburger.jsx';
import QuickNoteButton from './buttonQuickNote.jsx';
import { ConnectionPill } from './bannerConnection.jsx';
import { AddIcon, BackIcon }  from '../utils/Icons.jsx';
import { useNav } from '../context/NavContext.js';
import { useT } from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { NAME as BRAND } from '../../../shared/Brand.js';

export default function Header({ title, titleIcon, onClose, actions, onAdd, menu = true, titleAction = <QuickNoteButton /> }) {
    const { onFavorites } = useNav();
    const { t } = useT();
    // The server's name, when it has one (Server Name card): which server
    // this is, said where every page starts. See shared/Manifest.js.
    const { settings } = useUser();
    const named = settings?.server_name;

    // Publish the header's real height as --sticky-card-top so sticky card
    // headers (.card-header--sticky) pin exactly below this bar. Measured, not
    // hardcoded: the bar is rem-sized, so its height follows the browser font
    // size. Set on :root once per mount (all header variants are ~equal).
    const barRef = useRef(null);
    useLayoutEffect(() => {
        if (barRef.current) {
            document.documentElement.style.setProperty('--sticky-card-top', `${barRef.current.offsetHeight}px`);
        }
    }, []);

    if (onClose) {
        return (
            <div className="page-header" ref={barRef}>
                {/* Leading and trailing icons are each a cluster, so the header's
                    own gap is left saying one thing only: how far the TITLE sits
                    from the icons on either side of it. */}
                {/* Home is the app icon's flame — the same drawing the Home
                    header wears beside the name, so the way back to Home looks
                    like Home. Decorative (alt=""): the button's title names it. */}
                <div className="row-actions">
                    <button className="btn btn-icon" onClick={onFavorites} title={t('common.home')}><img src="/icons/flame.svg" alt="" /></button>
                    <button className="btn btn-icon" onClick={onClose} title={t('common.back')}><BackIcon /></button>
                </div>
                {/* titleIcon says what KIND of record the page is editing, and
                    it says it beside the page's own name rather than beside the
                    record's name field — one glyph, at the top, where the title
                    already answers "what am I looking at". */}
                {/* titleAction sits right after the title, so the title and it
                    share the bar's free width, not the title alone. */}
                <div className="row flex-1 min-w-0">
                    <h2 className="font-lg row">{titleIcon}{title}</h2>
                    {titleAction}
                </div>
                <div className="row-actions">
                    <ConnectionPill />
                    {actions}
                    {onAdd && <button className="btn btn-icon btn-primary" onClick={onAdd} title={t('common.add')}><AddIcon/></button>}
                    {menu && <MenuHamburger />}
                </div>
            </div>
        );
    }

    return (
        <header ref={barRef}>
            <div className="header-center">
                {/* The app icon's flame beside the name. Decorative (alt=""):
                    the name beside it already says what it is. */}
                <h1 className="font-xl row"><img src="/icons/flame.svg" alt="" />{named ? `${BRAND} - ${named}` : BRAND}</h1>
                <QuickNoteButton />
            </div>
            {/* Notes is NOT here. It is a top-level destination like the other
                five (navDestinations.js), so it is reached from the bottom nav
                bar and the hamburger, which every page carries — the header
                glyph only ever existed on Home. */}
            <div className="row-actions">
                <ConnectionPill />
                {onAdd && <button className="btn btn-icon btn-primary" onClick={onAdd} title={t('devices.add_device')}><AddIcon/></button>}
                <MenuHamburger />
            </div>
        </header>
    );
}
