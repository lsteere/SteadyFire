// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheet.jsx
// ============================================================================
// A bottom sheet that slides up from the bottom of the screen.
// Used as a mobile-friendly alternative to <select> dropdowns.
//
// By default every sheet shows a top-right ✕ (dismiss without committing);
// tapping the overlay does the same. Pass showCancel={false} to hide it (the
// overlay/Done still dismiss). Multi-select sheets additionally show a Done
// button that confirms the current selection: a ✓, or the floppy (titled Save)
// when the caller passes doneSaves because its onClose writes the selection
// down (Save rules rule 5 — the icon says whether the press keeps anything).
//
// requireDone makes Done the ONLY way out: it shows the button and stops the
// overlay tap from dismissing. For sheets whose content is already applied to a
// device as it is touched — the color picker — where a stray tap outside is a
// dismissal nobody asked for, and where there is nothing to discard anyway.
//
// Options may be:
//   { value, label, icon? }   — a selectable row (icon is a ReactNode before the label)
//   { header: true, label }   — a non-selectable category label
//   { value, label, action: true } — a tappable action row with no checkmark
//   { note: true, label }     — a grey line that cannot be tapped, saying a
//                     section is empty ("Nothing plugged in"). Not a header:
//                     drawn as one, it read as a third heading.
//   any of the above + detail — a second, grey line under the label (an
//                     address, who still needs it), so the row's notes do not
//                     run on after its name.
//   any of the above + after — a ReactNode drawn right after the label (a
//                     looping sound's ∞). Not part of the label, which search
//                     reads as text.
//   any of the above + trailing — a ReactNode drawn at the row's right edge
//                     (the Sound list's sample button). A SIBLING of the row's
//                     button, never inside it: a button may not hold a button.
//
// Props (single-select mode — default):
//   open            — whether the sheet is visible
//   title           — optional header label
//   help            — optional ⓘ (a HelpButton) explaining the sheet, right
//                     after the title — it annotates the title, as on a
//                     CollapseCard. Its own sheet slides up over this one.
//   options         — array of option entries (see above)
//   value           — currently selected value (highlights active item)
//   onSelect(value) — called when an option is tapped; sheet closes automatically
//   onClose         — called when the sheet is dismissed
//   onCancel        — optional; called instead of onClose for Cancel/overlay dismissals
//   headerActions   — optional buttons drawn in the title bar, before Done/Cancel
//                     (the date sheet's ✕ and Save, which pass showCancel={false})
//
// Props (multi-select mode):
//   multiSelect     — enable multi-select mode
//   values          — array of currently selected values
//   onSelect(value) — called when an option is tapped; sheet stays open
//   onClose         — called when Done is tapped (commit)
//   onCancel        — optional; called for Cancel/overlay (discard)
//   doneSaves       — onClose WRITES the selection (a save-as-you-go page), so
//                     Done wears the floppy; without it Done is ✓ (a draft, or
//                     a sheet that applied each tap already)
//
// Props (content mode):
//   children        — free-form content (e.g. help prose via <HelpBody>) rendered
//                     in the body instead of a picklist. Reuses the same slide-up
//                     shell; the search box is suppressed, and so is Done unless
//                     requireDone asks for it. The title bar's dismiss button and
//                     overlay-tap still dismiss (onClose).
//
// The dismiss ✕ is titled from the MODE, not by the caller: a picklist says
// "Cancel" (leaving without choosing IS the cancel), free-form content says
// "Close" (a sheet of prose, a log, or a field with its own Save has nothing to
// cancel). The timer sheet is why this is not simply always "Cancel" — its body
// carries a Cancel button that cancels the running timer.

import { useState, useEffect, useRef } from 'react';
import { flushSync, createPortal } from 'react-dom';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock.js';
import { useTouchScrollContain } from '../hooks/useTouchScrollContain.js';
import { useKeyboardInset } from '../hooks/useKeyboardInset.js';
import { useT } from '../context/I18nContext.jsx';
import { locationPathFull } from '../utils/labels.js';
import { CancelIcon, CheckIcon, SaveIcon } from '../utils/Icons.jsx';

// Any picklist with more than this many real (selectable) rows auto-shows the
// search box, even without the `searchable` prop. Header/action rows don't count.
const _SEARCH_THRESHOLD = 12;

// Backstop for the unmount: the slide-down is `transition: transform var(--t)`
// (0.3s) plus a margin. A transition that never RAN fires no transitionend —
// see the close branch of the mount effect.
const _UNMOUNT_MS = 350;

// Shared "Clear Filters" action row for filter sheets. Prepend it to the
// options list so it sits at the top; `active` = whether any filter is set
// (the row is omitted when nothing is filtered). Compare a tapped value against
// CLEAR_FILTERS_VALUE in the sheet's onSelect to route it.
export const CLEAR_FILTERS_VALUE = '__clear__';
// These helpers are module-level (not components) so they can't call useT().
// Instead they carry a labelKey (+ optional labelVars) that Sheet
// resolves with t() at render time.
export const clearFiltersOption = (active) =>
    active ? [{ value: CLEAR_FILTERS_VALUE, labelKey: 'common.clear_filters', action: true }] : [];

// Shared "＋ New <noun>…" creation row for pickers that can spawn a new item.
// Drop it into an options list (anywhere — `atTop` hoists it to the front and
// draws a divider below it). `noun` should already be translated by the caller
// (e.g. t('noun.schedule')). Spread the conditional form so the row only shows
// when the host wires a create callback:
//   ...newItemOption(ADD_SCHEDULE, t('noun.schedule'), !!onCreateSchedule)
export const newItemOption = (value, noun, enabled = true) =>
    enabled ? [{ value, labelKey: 'picker.new_item', labelVars: { noun }, action: true, atTop: true }] : [];

// Shared location-picker options: "— No location —" first, then every location
// by its full " › " path, alphabetical. Pass addNew:true to include the
// "＋ New location…" action row (value = ADD_LOCATION) — only for hosts that
// can push the location editor.
export const ADD_LOCATION = '__add_location__';
export function locationOptions(locations, t, { addNew = false } = {}) {
    const opts = [{ value: null, label: t('detail.no_location') }];
    for (const loc of (locations || [])) {
        opts.push({ value: loc.location_id, label: locationPathFull(loc.location_id, locations) });
    }
    opts.sort((a, b) => {
        if (a.value === null) return -1;
        if (b.value === null) return 1;
        return a.label.localeCompare(b.label);
    });
    if (addNew) opts.push(...newItemOption(ADD_LOCATION, t('noun.location')));
    return opts;
}

export default function Sheet({ open, title, help, options = [], value, values, onSelect, onClose, onCancel, multiSelect = false, searchable = false, showCancel = true, requireDone = false, doneSaves = false, scrollToActive = false, headerActions = null, children }) {
    const { t } = useT();
    // Resolve an option's display label: labelKey (+ labelVars) wins over a
    // literal label so module-level helpers can defer translation to here.
    const optLabel = (o) => (o.labelKey ? t(o.labelKey, o.labelVars) : o.label);
    const [show,     setShow]     = useState(false);
    const [animOpen, setAnimOpen] = useState(false);
    const [search,   setSearch]   = useState('');
    // Fit the sheet in what the on-screen keyboard leaves visible, by padding the
    // overlay by the parts that are not (index.css .bottom-sheet stops at what is
    // left, so its title and Save stay on screen). Not opt-in: with no keyboard
    // up both are 0, so a sheet without a text field is untouched, and no caller
    // wants its field left underneath the keyboard.
    const { top: hiddenTop, bottom: hiddenBottom } = useKeyboardInset(show);
    const bodyRef    = useRef(null);
    const overlayRef = useRef(null);

    // While it slides away, the sheet shows what it showed when it was open. A
    // caller closes by letting go of its subject ("which date" → null), so its
    // content for that third of a second is a blank "new" form — whose name
    // field, mounting with autoFocus, brought up the phone's keyboard and
    // scrolled the page behind (user, 2026-12-22). The options stay live: a pick
    // moves its tick in the same render that closes the sheet.
    const held = useRef(null);
    if (open) held.current = { title, help, children, headerActions };
    else if (held.current) ({ title, help, children, headerActions } = held.current);

    // Hold the body scroll lock while mounted (like every other overlay). The
    // sheet is a portaled position:fixed layer; without the lock, a scroll that
    // chains past the list moves the document's root scroller, which visually
    // drags the fixed sheet away from the bottom edge on mobile.
    useBodyScrollLock(show);

    // Keep wheel and touch gestures from escaping the sheet — chaining out makes
    // it appear to "peel away" from the bottom edge, and on browsers that hide
    // their address bar on a drag (Samsung Internet, DuckDuckGo) it shifts the
    // page behind the sheet. Must be a native non-passive listener: React
    // registers onWheel/onTouchMove passive, where preventDefault is a no-op.
    useTouchScrollContain(overlayRef, show);

    // A sheet made shorter by the keyboard can leave the field being typed in past
    // its edge, and the browser has already done its own scrolling by then. Move
    // the body just far enough to show it. (scrollTop, not scrollIntoView, which
    // may also move the view behind the sheet.) A field taller than the body is
    // left to the browser, which follows the cursor.
    useEffect(() => {
        const body  = bodyRef.current;
        const field = document.activeElement;
        if ((!hiddenTop && !hiddenBottom) || !body?.contains(field)) return;
        const Body_  = body.getBoundingClientRect();
        const Field_ = field.getBoundingClientRect();
        if (Field_.height > Body_.height) return;
        if (Field_.top < Body_.top)            body.scrollTop -= Body_.top - Field_.top;
        else if (Field_.bottom > Body_.bottom) body.scrollTop += Field_.bottom - Body_.bottom;
    }, [hiddenTop, hiddenBottom]);

    // Everything the close has to undo, in one place: both routes out of the
    // slide-down (the transition's end and the timeout below) land here.
    function finishClose() {
        setShow(false);
        setSearch('');
        held.current = null;
    }

    useEffect(() => {
        if (open) {
            // flushSync forces React to commit setShow(true) to the DOM synchronously
            // before the rAF fires. Without this, React 18's automatic batching can
            // merge both state updates into one render — the element arrives already
            // open with no starting state to transition from, causing an instant pop.
            flushSync(() => setShow(true));
            const raf = requestAnimationFrame(() => {
                setAnimOpen(true);
                // Bring the selected row into view (the list otherwise opens
                // scrolled to the top, hiding a selection far down). Done here,
                // a frame after mount, so the body is laid out and measurable.
                // Manual scrollTop (not scrollIntoView): the panel is mid-open
                // transform, which scrollIntoView mishandles but rect deltas don't.
                if (scrollToActive) {
                    const body = bodyRef.current;
                    const el   = body?.querySelector('.bottom-sheet-item.active');
                    if (body && el) {
                        const bodyRect = body.getBoundingClientRect();
                        const elRect   = el.getBoundingClientRect();
                        body.scrollTop += (elRect.top - bodyRect.top)
                            - (body.clientHeight - el.clientHeight) / 2;
                    }
                }
            });
            // Cancel the frame on the way out. A sheet opened and closed again
            // inside one frame would otherwise slide UP after the close, leaving
            // it standing open with its caller believing it shut — and nothing
            // dismisses it, because every exit just re-sets an already-false
            // `open`. The overlay covers the app and holds the body scroll lock,
            // so the page reads as frozen until a reload.
            return () => cancelAnimationFrame(raf);
        }
        // Closing: play the slide-down, then unmount. Driven by a timeout as
        // well as by transitionend, which never arrives if the transition did
        // not run at all (the same within-one-frame open/close).
        setAnimOpen(false);
        const timer = setTimeout(finishClose, _UNMOUNT_MS);
        return () => clearTimeout(timer);
    }, [open]);

    if (!show) return null;

    function handleTransitionEnd() {
        if (!animOpen) finishClose();
    }

    // Cancel / overlay dismissals discard; fall back to onClose when no onCancel.
    const dismiss = onCancel ?? onClose;

    // Show the search box when the caller opts in, or automatically once the
    // list exceeds the threshold (counting only real selectable rows, not
    // category headers or action rows like "＋ New…"/"Clear Filters").
    // Never in content mode — `children` is free-form prose, not a picklist.
    const showSearch = !children && (searchable
        || options.filter(o => !o.header && !o.note && !o.action).length > _SEARCH_THRESHOLD);

    const matchedOptions = showSearch && search.trim()
        ? options.filter(o => o.action || (!o.header && !o.note && optLabel(o).toLowerCase().includes(search.toLowerCase())))
        : options;

    // Hoist "atTop" rows (e.g. "＋ New …") to the front so creation is always
    // reachable without scrolling; relative order is otherwise preserved.
    const visibleOptions = matchedOptions.some(o => o.atTop)
        ? [...matchedOptions.filter(o => o.atTop), ...matchedOptions.filter(o => !o.atTop)]
        : matchedOptions;

    // Portal to <body> for two reasons: a CSS transform on any ancestor — the
    // nav pane's slide animation — would otherwise become the containing block
    // for our position:fixed overlay and trap it, and rendering inline leaves
    // the overlay a descendant of the page's own scroll container, which hands a
    // drag a second route into the page below.
    return createPortal(
        <div
            ref={overlayRef}
            className={`bottom-sheet-overlay${animOpen ? ' open' : ''}`}
            style={hiddenTop || hiddenBottom ? { paddingTop: hiddenTop, paddingBottom: hiddenBottom } : undefined}
            onClick={requireDone ? undefined : dismiss}
        >
            <div
                className="bottom-sheet"
                onTransitionEnd={handleTransitionEnd}
                onClick={e => e.stopPropagation()}
            >
                <div className="bottom-sheet-title bottom-sheet-title--multi">
                    {help ? <span className="row gap-xs">{title}{help}</span> : <span>{title}</span>}
                    <span className="bottom-sheet-header-actions">
                        {headerActions}
                        {/* ✕ before ✓, as every ✕ / ✓ pair in the app reads. */}
                        {showCancel && (
                            <button className="btn btn-icon" title={children ? t('common.close') : t('common.cancel')} onClick={dismiss}>
                                <CancelIcon />
                            </button>
                        )}
                        {(multiSelect || requireDone) && (
                            <button className="btn btn-icon" title={doneSaves ? t('common.save') : t('common.done')} onClick={onClose}>
                                {doneSaves ? <SaveIcon /> : <CheckIcon />}
                            </button>
                        )}
                    </span>
                </div>
                {showSearch && (
                    <div className="pt-sm px-md pb-xs">
                        <input
                            className="row-name-input"
                            style={{ width: '100%', boxSizing: 'border-box' }}
                            placeholder={`${t('common.search')}…`}
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                        />
                    </div>
                )}
                <div className="bottom-sheet-body" ref={bodyRef}>
                    {children ?? visibleOptions.map((opt, i) => {
                        if (opt.header) {
                            return <div key={`header-${opt.label}-${i}`} className="filter-category">{optLabel(opt)}</div>;
                        }
                        if (opt.note) {
                            return <div key={`note-${opt.label}-${i}`} className="bottom-sheet-item dim" data-static>{optLabel(opt)}</div>;
                        }
                        const isActive = multiSelect
                            ? (values || []).includes(opt.value)
                            : value === opt.value;
                        const itemClass = `bottom-sheet-item${isActive ? ' active' : ''}${opt.action ? ' bottom-sheet-item--action' : ''}${opt.atTop ? ' bottom-sheet-item--top' : ''}`;
                        const pick = () => {
                            onSelect(opt.value);
                            if (!multiSelect && !opt.action) onClose();
                        };
                        const after = opt.after && <span className="row-inline" style={{ marginLeft: 'var(--space-xs)' }}>{opt.after}</span>;
                        const content = <>
                            {multiSelect && !opt.action && (
                                <span className="bottom-sheet-check">{isActive ? '✓' : ''}</span>
                            )}
                            {opt.icon && (
                                <span className="bottom-sheet-icon" style={{ display: 'inline-flex', alignItems: 'center', marginRight: 'var(--space-sm)' }}>
                                    {opt.icon}
                                </span>
                            )}
                            {opt.detail ? (
                                <span className="col gap-xs">
                                    <span>{optLabel(opt)}{after}</span>
                                    <span className="font-sm dim">{opt.detail}</span>
                                </span>
                            ) : <>{optLabel(opt)}{after}</>}
                        </>;
                        if (!opt.trailing) {
                            return (
                                <button key={opt.value ?? '__null__'} className={itemClass} onClick={pick}>
                                    {content}
                                </button>
                            );
                        }
                        // The row keeps its look on the wrapper and the whole of
                        // it still picks — a tap on its padding included — while
                        // the trailing control stops its own tap from picking.
                        return (
                            <div key={opt.value ?? '__null__'} className={`${itemClass} row`} onClick={pick}>
                                <button className="btn-bare grow" style={{ color: 'inherit', font: 'inherit', textAlign: 'left' }}>
                                    {content}
                                </button>
                                <span className="shrink-0" onClick={e => e.stopPropagation()}>{opt.trailing}</span>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>,
        document.body
    );
}
