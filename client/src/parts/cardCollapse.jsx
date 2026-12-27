// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardCollapse.jsx — collapsible card with a chevron header (Watches pattern)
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
//   summaryBelow    — render that summary on its own line UNDER the title rather
//                     than beside it, for a summary too substantial to sit in the
//                     title's margin (the System Monitor's three readings)
//   summaryOpen     — keep the summary while expanded too, for one that is the
//                     card's headline facts rather than a stand-in for its body
//                     (whether remote access is up)
//   expanded        — controlled open state (omit for uncontrolled)
//   defaultExpanded — initial open state when uncontrolled (default false)
//   persistKey      — when set (uncontrolled), the open state is saved to and
//                     recalled from localStorage under this key
//   focus           — deep-link token (see useFocusTarget): when it turns truthy
//                     the card opens, scrolls into view and flashes
//   onToggle        — chevron / header click (always fired; required when controlled)
//   headerLeft      — optional content before the chevron (shown open or collapsed)
//   titleIcon       — a glyph naming the card, rendered against the TITLE. Not
//                     headerLeft: that slot sits outside the chevron and answers
//                     "what else belongs in this header" (the icon picker's live
//                     preview swatch), which is a different question from "what
//                     marks this card's name". Put an icon there and the collapse
//                     affordance lands between the glyph and the words it labels.
//   help            — the ⓘ that explains this card (a HelpButton). It sits
//                     IMMEDIATELY AFTER the title, open or collapsed, because it
//                     annotates the title — it is not one of the card's actions.
//                     Callers used to pass it through headerRight wrapped in
//                     `ml-auto`, which flung it to the far edge where it read as
//                     a control of the card rather than a note on its name, and
//                     hid it whenever the card was collapsed.
//   headerRight     — optional content at the right of the header while expanded
//                     — the card's ACTIONS (an ＋, a toggle). Not for help.
//   children        — card body, rendered only while expanded

import { useState, useEffect } from 'react';
import { ChevyRightIcon } from '../utils/Icons.jsx';
import { loadFlag, saveFlag } from '../utils/localPrefs.js';
import { cardActivate } from '../utils/helpers.js';
import { useFocusTarget } from '../hooks/useFocusTarget.js';
import { useT } from '../context/I18nContext.jsx';

// Shared chevron toggle button — the one collapse affordance reused by this
// card and by the Organizer page's bespoke cards (NoteCard / HighPriorityCard /
// archived cards), which can't adopt CollapseCard wholesale (swipe wrapper,
// rich always-visible headers). `open` drives the rotation; the click stops
// propagation so a clickable header (CollapseCard) does not toggle twice. Its
// pointer-down is left to bubble: a sliding row decides for itself whether a
// press on a button is its own (isControlTarget / holdOnControls in useSwipeRow).
export function CollapseChevron({ open, onToggle }) {
    const { t } = useT();
    return (
        <button
            className="btn btn-icon"
            title={open ? t('common.collapse') : t('common.expand')}
            onClick={e => { e.stopPropagation(); onToggle(); }}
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
// duplicating the storage logic. Returns [open, toggle, set] — `set` is the one
// writer, so a programmatic open (a deep link) persists exactly like a tap.
export function useCollapsed(persistKey, defaultExpanded = false) {
    const [open, setOpen] = useState(() => readPersisted(persistKey, defaultExpanded));
    function set(next) {
        setOpen(next);
        if (persistKey) saveFlag(`collapse:${persistKey}`, next);
    }
    function toggle() {
        setOpen(o => {
            const next = !o;
            if (persistKey) saveFlag(`collapse:${persistKey}`, next);
            return next;
        });
    }
    return [open, toggle, set];
}

export default function CollapseCard({ title, summary, summaryBelow = false, summaryOpen = false, expanded, defaultExpanded = false, persistKey, focus = null, onToggle, headerLeft, titleIcon, help, headerRight, children }) {
    const isControlled = expanded !== undefined;
    const [internalOpen, toggleInternal, setInternalOpen] = useCollapsed(persistKey, defaultExpanded);
    const open = isControlled ? expanded : internalOpen;
    const [focusRef, focusClass] = useFocusTarget(focus);

    // A deep link that names this card opens it as well as scrolling to it —
    // landing on a collapsed card reads as if the link went nowhere. Controlled
    // cards are the caller's to open.
    useEffect(() => {
        if (focus && !isControlled) setInternalOpen(true);
    }, [focus]);

    function toggle() {
        if (!isControlled) toggleInternal();
        onToggle?.();
    }

    // The title line. Beside it sits a summary short enough to belong there — a
    // count pill, a number, a chosen icon's name. `summaryBelow` is for the one
    // that is not: a summary of its own that would crowd the title off a phone,
    // or read as a subtitle when it is a reading in its own right.
    const showSummary = !!summary && (summaryOpen || !open);
    const titleLine = (
        <>
            {headerLeft}
            <CollapseChevron open={open} onToggle={toggle} />
            {titleIcon}
            <span className="font-lg dim">{title}</span>
            {help}
            {!summaryBelow && showSummary && <span className="font-md dim">{summary}</span>}
            {open && headerRight}
        </>
    );

    return (
        <div ref={focusRef} className={focusClass ? `card ${focusClass}` : 'card'}>
            {/* A column header when the summary needs its own line, a row when it
                does not — the same two shapes the telemetry card's header already
                uses. Either way it is ONE header: the whole thing stays the
                collapse target, so tapping the summary opens the card like
                tapping the title does. */}
            <div className={`card-header--sticky pointer ${summaryBelow ? 'col gap-xs' : 'row'}`}
                 onClick={cardActivate(toggle)}>
                {summaryBelow ? <div className="row">{titleLine}</div> : titleLine}
                {summaryBelow && showSummary && <span className="font-md dim">{summary}</span>}
            </div>
            {open && children}
        </div>
    );
}
