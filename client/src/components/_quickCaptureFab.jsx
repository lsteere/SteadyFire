// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _quickCaptureFab.jsx
// ============================================================================
// A floating, repositionable quick-capture button (developer-mode only) for
// logging bugs / ideas without leaving the current page.
//
//   • Drag to move — snaps to the nearest edge on release; position persisted.
//   • Tap → bottom sheet: pick an existing to-do list, or "New note".
//   • To-do list → a one-line item composer; submit appends and stays open
//     for rapid entry. New note → a compact title + body composer.
//
// Writes straight to the on-device notes store and best-effort syncs — it
// never navigates, so it works from anywhere in the app.

import { useState, useEffect, useRef } from 'react';
import { useUser }       from '../context/UserContext.js';
import {
    loadCards, saveCards, visibleCards, makeCard, makeItem, now, syncNotes, hydrateCards,
} from '../utils/notes.js';
import Sheet from './_sheet.jsx';
import { NotesIcon, TodoListIcon, AddIcon } from '../utils/Icons.jsx';
import styles from './_quickCaptureFab.module.css';
import { useT } from '../context/I18nContext.jsx';

const _POS_KEY  = 'auto_fab_pos';
const _SIZE     = 56;
const _MARGIN   = 12;
const _TAP_SLOP = 6;   // px of movement that turns a tap into a drag

function _loadPos() {
    try {
        const p = JSON.parse(localStorage.getItem(_POS_KEY));
        if (p && typeof p.x === 'number' && typeof p.y === 'number') return p;
    } catch { /* ignore */ }
    return null;
}

export default function QuickCaptureFab({ send, connected }) {
    const { user, settings } = useUser();
    const { t } = useT();
    const enabled = settings?.show_quick_note_fab === 1 && !!user;

    const [pos,      setPos]      = useState(() => _loadPos());
    const [dragging, setDragging] = useState(false);
    const dragRef = useRef(null);

    const [sheetOpen, setSheetOpen] = useState(false);
    const [step,      setStep]      = useState('choose');  // 'choose' | 'compose'
    const [target,    setTarget]    = useState(null);      // todo card object, or 'new-note'
    const openedAtRef = useRef(0);

    const [itemText,  setItemText]  = useState('');
    const [noteTitle, setNoteTitle] = useState('');
    const [noteBody,  setNoteBody]  = useState('');
    const [added,     setAdded]     = useState(0);

    // Default the position (bottom-right) once we know the viewport, and keep it
    // on-screen across viewport changes.
    useEffect(() => {
        setPos(p => _clamp(p ?? { x: window.innerWidth - _SIZE - _MARGIN, y: window.innerHeight - _SIZE - 96 }));
        function onResize() { setPos(p => (p ? _snap(_clamp(p)) : p)); }
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    // Warm the notes cache so the to-do target list is populated and writes never
    // race a cold cache. The state bump re-renders once hydration completes.
    const [, setHydrated] = useState(false);
    useEffect(() => {
        if (enabled) hydrateCards().then(() => setHydrated(true));
    }, [enabled]);

    if (!enabled) return null;

    // ── Geometry ──────────────────────────────────────────────────────────────

    function _clamp(p) {
        return {
            x: Math.max(_MARGIN, Math.min(window.innerWidth  - _SIZE - _MARGIN, p.x)),
            y: Math.max(_MARGIN, Math.min(window.innerHeight - _SIZE - _MARGIN, p.y)),
        };
    }
    function _snap(p) {
        const onLeft = p.x + _SIZE / 2 < window.innerWidth / 2;
        return { x: onLeft ? _MARGIN : window.innerWidth - _SIZE - _MARGIN, y: p.y };
    }

    // ── Drag (tap vs move) ──────────────────────────────────────────────────────

    function onPointerDown(e) {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        dragRef.current = { startX: e.clientX, startY: e.clientY, offX: e.clientX - pos.x, offY: e.clientY - pos.y, moved: false };
    }
    function onPointerMove(e) {
        const d = dragRef.current;
        if (!d) return;
        if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > _TAP_SLOP) {
            d.moved = true;
            setDragging(true);
        }
        if (d.moved) setPos(_clamp({ x: e.clientX - d.offX, y: e.clientY - d.offY }));
    }
    function onPointerUp() {
        const d = dragRef.current;
        dragRef.current = null;
        if (!d) return;
        if (!d.moved) { openSheet(); return; }
        setDragging(false);
        setPos(p => {
            const snapped = _snap(p);
            try { localStorage.setItem(_POS_KEY, JSON.stringify(snapped)); } catch { /* ignore */ }
            return snapped;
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
    function bestEffortSync() {
        if (connected) syncNotes(send, user.user_id).catch(() => {});
    }

    const todoLists = visibleCards(loadCards(), user.user_id).filter(c => c.type === 'todo');

    async function addItem() {
        const text = itemText.trim();
        if (!text) return;
        await hydrateCards();   // never write over a cold cache
        saveCards(loadCards().map(c =>
            c.card_id === target.card_id
                ? { ...c, items: [...(c.items || []), makeItem(text)], updated_at: now(), dirty: 1 }
                : c
        ));
        setItemText(''); setAdded(n => n + 1);
        bestEffortSync();
    }

    async function saveNote() {
        const title = noteTitle.trim();
        const body  = noteBody.trim();
        if (!title && !body) { setSheetOpen(false); return; }
        await hydrateCards();   // never write over a cold cache
        const cards   = loadCards();
        const maxSort = cards.reduce((m, c) => Math.max(m, c.sort ?? 0), 0);
        const card    = { ...makeCard('text', user.user_id, maxSort + 1), title: title || t('fab.note_fallback'), body };
        saveCards([...cards, card]);
        bestEffortSync();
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
                className={`${styles.fab}${dragging ? ' ' + styles.dragging : ''}`}
                style={{ left: pos.x, top: pos.y }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                title={t('fab.quick_note')}
                aria-label={t('fab.quick_note')}
            >
                <NotesIcon />
            </button>

            <Sheet open={sheetOpen} title={sheetTitle} onClose={closeSheet} keyboardAware>
                {step === 'choose' ? (
                    <div className={styles.chooser}>
                        {todoLists.length > 0 && <div className="drawer-section-title">{t('fab.add_to_todo')}</div>}
                        {todoLists.map(c => (
                            <div key={c.card_id} className="drawer-item" onClick={() => { setTarget(c); setAdded(0); setStep('compose'); }}>
                                <TodoListIcon /> {c.title}
                            </div>
                        ))}
                        <div className="drawer-divider" />
                        <div className="drawer-item" onClick={() => { setTarget('new-note'); setStep('compose'); }}>
                            <NotesIcon /> {t('fab.new_note')}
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
                        <textarea
                            className={styles.noteBody}
                            placeholder={t('fab.body_placeholder')}
                            value={noteBody}
                            onChange={e => setNoteBody(e.target.value)}
                        />
                        <div className={styles.composerActions}>
                            <button className="btn btn-secondary" onClick={() => setStep('choose')}>{t('common.back')}</button>
                            <button className="btn btn-primary" onClick={saveNote}>{t('common.save')}</button>
                        </div>
                    </div>
                ) : (
                    <div className={styles.composer}>
                        <div className={styles.addRow}>
                            <input
                                className="row-name-input"
                                style={{ flex: 1 }}
                                autoFocus
                                placeholder={t('fab.add_item_placeholder')}
                                value={itemText}
                                onChange={e => setItemText(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') addItem(); }}
                            />
                            <button className="btn btn-icon" style={{ flexShrink: 0 }} title={t('fab.add_item')} onClick={addItem}><AddIcon /></button>
                        </div>
                        {added > 0 && <div className="font-sm dim">{t('fab.items_added', { count: added })}</div>}
                        <div className={styles.composerActions}>
                            <button className="btn btn-secondary" onClick={() => setStep('choose')}>{t('common.back')}</button>
                            <button className="btn btn-primary" onClick={() => { addItem(); setSheetOpen(false); }}>{t('common.done')}</button>
                        </div>
                    </div>
                )}
            </Sheet>
        </>
    );
}
