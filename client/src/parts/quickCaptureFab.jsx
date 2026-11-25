// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// quickCaptureFab.jsx
// ============================================================================
// A floating, repositionable quick-capture button (Settings › Preferences) for
// logging bugs / ideas without leaving the current page.
//
//   • Drag to move — snaps to the nearest edge on release; position persisted.
//     ★ What is persisted is the EDGE it rests on, not an x coordinate. An x
//     only means "which side" relative to the width it was measured at, and the
//     button re-snapped on every resize: parked at the right of a narrow window
//     and then widened, its stored x fell left of the new centre and the button
//     jumped to the LEFT edge, on top of the page's controls — where, at
//     --z-fab, it silently ate every click in its own box. Holding the edge in
//     `right: 12px` means a resize moves nothing horizontally at all, and the
//     side changes only when a person drags it.
//   • Tap → bottom sheet: pick an existing to-do list, "New note", or
//     "New reminder".
//   • To-do list → a one-line item composer; submit appends and stays open
//     for rapid entry. New note → a compact title + body composer.
//   • New reminder → the SAME reminder sheet the Organizer's ＋ opens
//     (sheetDate.jsx), starting today — one editor, so one set of rules about
//     days and times (user, 2026-11-23). Its share list is the context's.
//
// Writes through OrganizerContext (which persists on-device and syncs) — it never
// navigates, so it works from anywhere in the app.

import { useState, useEffect, useRef } from 'react';
import { useUser }       from '../context/UserContext.js';
import { useOrganizer }      from '../context/OrganizerContext.jsx';
import Sheet from './sheet.jsx';
import AutoTextarea from './inputTextarea.jsx';
import DateSheet from './sheetDate.jsx';
import { shareOptionsFor } from '../utils/organizer.js';
import { houseToday } from '../utils/display.js';
import { NotesIcon, TodoListIcon, AddIcon, ReminderIcon, BackIcon, SaveIcon } from '../utils/Icons.jsx';
import styles from './quickCaptureFab.module.css';
import { useT } from '../context/I18nContext.jsx';

const _POS_KEY  = 'auto_fab_pos';
const _SIZE     = 56;
const _MARGIN   = 12;
const _TAP_SLOP = 6;   // px of movement that turns a tap into a drag

// Which edge a drop at `x` belongs to. The ONLY place a side is decided, and it
// is only ever reached from a pointer release.
const _edgeAt  = (x, size) => (x + size / 2 < window.innerWidth / 2 ? 'left' : 'right');
const _clampY  = (y, size) => Math.max(_MARGIN, Math.min(window.innerHeight - size - _MARGIN, y));
const _clampX  = (x, size) => Math.max(_MARGIN, Math.min(window.innerWidth  - size - _MARGIN, x));

// A legacy {x, y} is DISCARDED rather than converted, and the button returns to
// its default corner. An x only means "which side" against the width it was
// saved at, and that width is not stored — so converting one could hand back the
// very side the bug put it on. One drag re-parks it, in the new shape, for good.
function _loadPos() {
    try {
        const p = JSON.parse(localStorage.getItem(_POS_KEY));
        if (!p || typeof p.y !== 'number') return null;
        if (p.edge === 'left' || p.edge === 'right') return { edge: p.edge, y: p.y };
    } catch { /* ignore */ }
    return null;
}

export default function QuickCaptureFab() {
    const { user, settings } = useUser();
    const { t } = useT();
    // It adds notes, so the Organizer switch removes it (OrganizerContext `create`).
    const { create } = useOrganizer();
    const enabled = settings?.show_quick_note_fab === 1 && !!user && create;

    const [pos,      setPos]      = useState(() => _loadPos());   // { edge, y }
    // Live x, for the length of a drag only — never persisted, because an x is
    // exactly the thing that does not survive a resize.
    const [dragX,    setDragX]    = useState(null);
    const [dragging, setDragging] = useState(false);
    const dragRef = useRef(null);
    const fabRef  = useRef(null);
    // The rendered size, measured rather than assumed: _SIZE is the reserved box
    // and the CSS decides the real one.
    const sizeOf = () => fabRef.current?.offsetWidth || _SIZE;

    const [sheetOpen, setSheetOpen] = useState(false);
    const [step,      setStep]      = useState('choose');  // 'choose' | 'compose'
    const [target,    setTarget]    = useState(null);      // todo card object, or 'new-note'
    const openedAtRef = useRef(0);

    const [itemText,  setItemText]  = useState('');
    const [noteTitle, setNoteTitle] = useState('');
    const [noteBody,  setNoteBody]  = useState('');
    const [added,     setAdded]     = useState(0);
    const [reminderOpen, setReminderOpen] = useState(false);

    // Default the position (bottom-right) once we know the viewport, and keep it
    // on-screen across viewport changes.
    useEffect(() => {
        const keepOnScreen = p => ({ edge: p.edge, y: _clampY(p.y, sizeOf()) });
        setPos(p => keepOnScreen(p ?? { edge: 'right', y: window.innerHeight - _SIZE - 96 }));
        // ⚠ y ONLY. Re-deciding the edge here is what put the button on top of
        // the page — see the note at the top of the file.
        function onResize() { setPos(p => (p ? keepOnScreen(p) : p)); }
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    // Writes go through the one notes store, so a captured item shows on the
    // Organizer page and on a favourited Home card at once.
    const organizer = useOrganizer();

    if (!enabled) return null;

    // ── Drag (tap vs move) ──────────────────────────────────────────────────────

    function onPointerDown(e) {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        // Grab the offset from where the button actually IS, not from a stored
        // coordinate — at rest it is placed by its edge and has no x of its own.
        const r = e.currentTarget.getBoundingClientRect();
        dragRef.current = {
            startX: e.clientX, startY: e.clientY,
            offX: e.clientX - r.left, offY: e.clientY - r.top,
            moved: false, x: null,
        };
    }
    function onPointerMove(e) {
        const d = dragRef.current;
        if (!d) return;
        if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > _TAP_SLOP) {
            d.moved = true;
            setDragging(true);
        }
        if (d.moved) {
            const size = sizeOf();
            d.x = _clampX(e.clientX - d.offX, size);
            setDragX(d.x);
            setPos(p => ({ edge: p.edge, y: _clampY(e.clientY - d.offY, size) }));
        }
    }
    function onPointerUp() {
        const d = dragRef.current;
        dragRef.current = null;
        if (!d) return;
        if (!d.moved) { openSheet(); return; }
        setDragging(false);
        setDragX(null);
        setPos(p => {
            // The drop decides the side. Read it off the drag's own last x, which
            // is the only x that ever means anything, and then let it go.
            const next = { edge: d.x == null ? p.edge : _edgeAt(d.x, sizeOf()), y: p.y };
            try { localStorage.setItem(_POS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
            return next;
        });
    }

    // ── Capture flow ────────────────────────────────────────────────────────────

    function openSheet() {
        setStep('choose'); setTarget(null);
        setItemText(''); setNoteTitle(''); setNoteBody(''); setAdded(0);
        openedAtRef.current = Date.now();
        setSheetOpen(true);
    }
    // Ignore the trailing "ghost" click from the opening tap (which would land on
    // the freshly-mounted backdrop and close the sheet immediately).
    function closeSheet() {
        if (Date.now() - openedAtRef.current < 400) return;
        setSheetOpen(false);
    }
    const todoLists = organizer.visible.filter(c => c.type === 'todo');

    function addItem() {
        const text = itemText.trim();
        if (!text) return;
        organizer.addItem(target.entry_id, text);
        setItemText(''); setAdded(n => n + 1);
    }

    function saveNote() {
        const title = noteTitle.trim();
        const body  = noteBody.trim();
        if (!title && !body) { setSheetOpen(false); return; }
        organizer.addEntry('text', { title: title || t('fab.note_fallback'), body });
        setSheetOpen(false);
    }

    const sheetTitle = step === 'choose'
        ? t('fab.quick_capture')
        : target === 'new-note' ? t('fab.new_note') : t('fab.add_to', { title: target.title });

    // ── Render ──────────────────────────────────────────────────────────────────

    if (!pos) return null;   // position not measured yet (first paint)

    return (
        <>
            <button
                ref={fabRef}
                className={`${styles.fab}${dragging ? ' ' + styles.dragging : ''}`}
                /* At rest the edge holds it: `right: 12px` needs no recompute when
                   the viewport changes width. Only a drag positions it by x. */
                style={dragX != null
                    ? { left: dragX, top: pos.y }
                    : { [pos.edge]: _MARGIN, top: pos.y }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                title={t('fab.quick_note')}
                aria-label={t('fab.quick_note')}
            >
                <NotesIcon />
            </button>

            <Sheet open={sheetOpen} title={sheetTitle} onClose={closeSheet}>
                {step === 'choose' ? (
                    <div className="p-sm pb-md">
                        {todoLists.length > 0 && <div className="drawer-section-title">{t('fab.add_to_todo')}</div>}
                        {todoLists.map(c => (
                            <div key={c.entry_id} className="drawer-item" onClick={() => { setTarget(c); setAdded(0); setStep('compose'); }}>
                                <TodoListIcon /> {c.title}
                            </div>
                        ))}
                        <div className="drawer-divider" />
                        <div className="drawer-item" onClick={() => { setTarget('new-note'); setStep('compose'); }}>
                            <NotesIcon /> {t('fab.new_note')}
                        </div>
                        <div className="drawer-item" onClick={() => { setSheetOpen(false); setReminderOpen(true); }}>
                            <ReminderIcon /> {t('fab.new_reminder')}
                        </div>
                    </div>
                ) : target === 'new-note' ? (
                    <div className={styles.composer}>
                        <input
                            className="row-name-input"
                            autoFocus
                            placeholder={t('fab.title_placeholder')}
                            value={noteTitle}
                            onChange={e => setNoteTitle(e.target.value)}
                        />
                        <AutoTextarea
                            minRows={3}
                            placeholder={t('fab.body_placeholder')}
                            value={noteBody}
                            onChange={e => setNoteBody(e.target.value)}
                        />
                        <div className="form-actions row-actions">
                            <button className="btn btn-icon" title={t('common.back')} onClick={() => setStep('choose')}><BackIcon /></button>
                            <button className="btn btn-icon" title={t('common.save')} onClick={saveNote}><SaveIcon /></button>
                        </div>
                    </div>
                ) : (
                    <div className={styles.composer}>
                        <div className="row">
                            <input
                                className="row-name-input flex-1"
                                autoFocus
                                placeholder={t('fab.add_item_placeholder')}
                                value={itemText}
                                onChange={e => setItemText(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') addItem(); }}
                            />
                            <button className="btn btn-icon shrink-0" title={t('fab.add_item')} onClick={addItem}><AddIcon /></button>
                        </div>
                        {added > 0 && <div className="font-sm dim">{t('fab.items_added', { count: added })}</div>}
                        <div className="form-actions row-actions">
                            <button className="btn btn-icon" title={t('common.back')} onClick={() => setStep('choose')}><BackIcon /></button>
                            <button className="btn btn-icon" title={t('common.save')} onClick={() => { addItem(); setSheetOpen(false); }}><SaveIcon /></button>
                        </div>
                    </div>
                )}
            </Sheet>

            {/* A new reminder, in the Organizer's own sheet. Kept on the phone
                and synced like any entry, so it works offline too. */}
            <DateSheet
                open={reminderOpen}
                entry={null}
                isOwner
                defaultNotice={settings?.default_notice_days}
                today={houseToday(settings)}
                onCreate={fields => organizer.addEntry('date', fields)}
                shareOptions={shareOptionsFor(organizer.users, user?.user_id, t)}
                users={organizer.users}
                onClose={() => setReminderOpen(false)}
            />
        </>
    );
}
