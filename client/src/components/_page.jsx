// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _page.jsx — shared shell for full-screen manager pages
// ============================================================================
// Every manager page (Routines, Alerts, Locations, …) is the same full-screen
// overlay: it locks body scroll while open, renders the standard sub-screen
// Header, and lays its content out below. This shell owns that boilerplate so
// each page only supplies its title, the header's onClose/onAdd/actions, and
// its own body.
//
// The scroll-lock hook must run every render, so it sits above the `open`
// guard; the shell returns null while closed, which lets callers drop their own
// `if (!open) return null` line.
//
// Props:
//   open     — whether the page is visible
//   title    — Header title
//   onClose  — Header back/close handler
//   onAdd    — optional Header add button handler
//   actions  — optional extra Header content (right of the title)
//   children — page body (its own <main> plus any modals/overlays)

import { useBodyScrollLock } from '../hooks/useBodyScrollLock.js';
import Header from './_header.jsx';

export default function Page({ open, title, onClose, onAdd, actions, children }) {
    useBodyScrollLock(open);
    if (!open) return null;
    return (
        <div className="drawer-container--fullscreen">
            <Header title={title} onClose={onClose} onAdd={onAdd} actions={actions} />
            {children}
        </div>
    );
}
