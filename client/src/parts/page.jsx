// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// page.jsx — shared shell for full-screen manager pages
// ============================================================================
// Every manager page (Routines, Alerts, Locations, …) is the same full-screen
// page: it renders the standard sub-screen Header and lays its content out
// below. This shell owns that boilerplate so each page only supplies its title,
// the header's onClose/onAdd/actions, and its own body.
//
// The shell returns null while closed, which lets callers drop their own
// `if (!open) return null` line.
//
// It deliberately does NOT lock body scroll. A pushed page is an ordinary block
// in the document now, and the document scrolling IS the page scrolling — see
// the two-shapes note in navViewport.jsx. Locking it here would freeze the page
// the shell is drawing.
//
// Props:
//   open     — whether the page is visible
//   title    — Header title
//   titleIcon — optional glyph left of the title, saying what kind of record
//              this page edits (the schedule Do/Allow and time-curve editors)
//   onClose  — Header back/close handler
//   onAdd    — optional Header add button handler
//   actions  — optional extra Header content (right of the title)
//   menu     — false leaves the app's hamburger off this page (default true)
//   titleAction — the button right after the title: the Quick Note button when
//              not given, null for none (header.jsx)
//   severity — optional level (1-3) tinting the page's own edge, the same way a
//              card's edge is tinted. A page whose record is broken has to say so
//              at the page level too: the card said it in the list the user just
//              came from, and losing the signal on the way in reads as the
//              problem having been resolved by opening it. The device and service
//              pages have always done this; it lives HERE so every manager page
//              gets it from one place rather than each re-deciding.
//              0/undefined leaves the edge its reserved transparent — see .card.
//   children — page body (its own <main> plus any modals/overlays)

import Header from './header.jsx';
import { useConnection } from '../context/ConnectionContext.js';
import { useT } from '../context/I18nContext.jsx';

export default function Page({ open, title, titleIcon, onClose, onAdd, actions, menu = true, titleAction, severity, needsServer = false, children }) {
    const { stale } = useConnection() ?? {};
    const { t } = useT();
    if (!open) return null;
    return (
        <div
            className="drawer-container--fullscreen"
            data-severity={severity || undefined}
        >
            <Header title={title} titleIcon={titleIcon} onClose={onClose} onAdd={onAdd} actions={actions} menu={menu} titleAction={titleAction} />
            {/* A page that is nothing but live state (needsServer) says so
                rather than showing it old — see bannerConnection.jsx. */}
            {needsServer && stale
                ? <main className="card-grid"><div className="empty-state"><p>{t('conn.needs_server')}</p></div></main>
                : children}
        </div>
    );
}
