// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _collapseCard.jsx — collapsible card with a chevron header (Watches pattern)
// ============================================================================
// Works in two modes:
//   • Uncontrolled (default) — omit `expanded`; the card owns its open state
//     (`defaultExpanded` sets the initial value). Use this for the common case:
//     "make this card collapsible" is then a one-line wrap. Pass a `persistKey`
//     to remember the user's open/closed choice across sessions (localStorage).
//   • Controlled — pass `expanded` (+ `onToggle`) when the caller needs to force
//     the card open while inner work is in progress (see WatchesSection) or tie
//     collapse to its own state lifecycle (see the device page Timer card).
//
// Props:
//   title           — header label
//   summary         — optional dim text next to the title while collapsed
//   expanded        — controlled open state (omit for uncontrolled)
//   defaultExpanded — initial open state when uncontrolled (default false)
//   persistKey      — when set (uncontrolled), the open state is saved to and
//                     recalled from localStorage under this key
//   onToggle        — chevron / header click (always fired; required when controlled)
//   headerLeft      — optional content before the chevron (shown open or collapsed)
//   headerRight     — optional content at the right of the header while expanded
//   children        — card body, rendered only while expanded

import { useState } from 'react';
import { ChevyRightIcon } from '../utils/Icons.jsx';
import { loadFlag, saveFlag } from '../utils/localPrefs.js';
import { useT } from '../context/I18nContext.jsx';

// Shared chevron toggle button — the one collapse affordance reused by this
// card and by the notes page's bespoke cards (NoteCard / HighPriorityCard /
// archived cards), which can't adopt CollapseCard wholesale (swipe wrapper,
// rich always-visible headers). `open` drives the rotation; both click and
// pointer-down stop propagation so the button is safe inside a clickable header
// (CollapseCard) and inside a swipe-to-dismiss card (notes) alike.
export function CollapseChevron({ open, onToggle }) {
    const { t } = useT();
    return (
        <button
            className="btn btn-icon"
            title={open ? t('common.collapse') : t('common.expand')}
            onClick={e => { e.stopPropagation(); onToggle(); }}
            onPointerDown={e => e.stopPropagation()}
            style={{ flexShrink: 0, transition: 'transform var(--t)', transform: open ? 'rotate(90deg)' : 'none' }}
        ><ChevyRightIcon /></button>
    );
}

// Per-card collapse state is a single persisted boolean under a namespaced key
// ('collapse:<persistKey>'), stored via the shared flag helpers in localPrefs.
function readPersisted(key, fallback) {
    if (!key) return fallback;
    return loadFlag(`collapse:${key}`, fallback);
}

// Uncontrolled open/closed state with optional localStorage persistence — the
// reusable core behind CollapseCard, exported so bespoke headers (e.g. the
// group device card) can adopt the same collapse + persist behaviour without
// duplicating the storage logic. Returns [open, toggle].
export function useCollapsed(persistKey, defaultExpanded = false) {
    const [open, setOpen] = useState(() => readPersisted(persistKey, defaultExpanded));
    function toggle() {
        setOpen(o => {
            const next = !o;
            if (persistKey) saveFlag(`collapse:${persistKey}`, next);
            return next;
        });
    }
    return [open, toggle];
}

export default function CollapseCard({ title, summary, expanded, defaultExpanded = false, persistKey, onToggle, headerLeft, headerRight, children }) {
    const isControlled = expanded !== undefined;
    const [internalOpen, toggleInternal] = useCollapsed(persistKey, defaultExpanded);
    const open = isControlled ? expanded : internalOpen;

    function toggle() {
        if (!isControlled) toggleInternal();
        onToggle?.();
    }

    return (
        <div className="card">
            <div className="card-header--sticky"
                 style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', cursor: 'pointer' }}
                 onClick={toggle}>
                {headerLeft}
                <CollapseChevron open={open} onToggle={toggle} />
                <span className="font-lg dim">{title}</span>
                {!open && summary && <span className="font-md dim">{summary}</span>}
                {open && headerRight}
            </div>
            {open && children}
        </div>
    );
}
