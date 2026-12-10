// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// buttonQuickNote.jsx
// ============================================================================
// The Quick Note button (My Settings › Quick Note Button), drawn by header.jsx
// to the right of every page's title, for logging bugs / ideas without leaving
// the current page. It replaced a floating, draggable button: a header button
// is never on top of a page's own controls, so it needs no position of its own.
//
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

import { useState } from 'react';
import { useUser }       from '../context/UserContext.js';
import { useOrganizer }      from '../context/OrganizerContext.jsx';
import Sheet from './sheet.jsx';
import AutoTextarea from './inputTextarea.jsx';
import DateSheet from './sheetDate.jsx';
import { shareOptionsFor } from '../utils/organizer.js';
import { houseToday } from '../utils/display.js';
import { NotesIcon, QuickNoteIcon, TodoListIcon, AddIcon, ReminderIcon, BackIcon, SaveIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function QuickNoteButton() {
    const { user, settings } = useUser();
    const { t } = useT();
    // Writes go through the one notes store, so a captured item shows on the
    // Organizer page and on a favourited Home card at once. It adds notes, so
    // the Organizer switch removes it (OrganizerContext `create`).
    const organizer = useOrganizer();
    const enabled = settings?.show_quick_note_fab === 1 && !!user && organizer.create;

    const [sheetOpen, setSheetOpen] = useState(false);
    const [step,      setStep]      = useState('choose');  // 'choose' | 'compose'
    const [target,    setTarget]    = useState(null);      // todo card object, or 'new-note'

    const [itemText,  setItemText]  = useState('');
    const [noteTitle, setNoteTitle] = useState('');
    const [noteBody,  setNoteBody]  = useState('');
    const [added,     setAdded]     = useState(0);
    const [reminderOpen, setReminderOpen] = useState(false);

    if (!enabled) return null;

    function openSheet() {
        setStep('choose'); setTarget(null);
        setItemText(''); setNoteTitle(''); setNoteBody(''); setAdded(0);
        setSheetOpen(true);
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

    return (
        <>
            <button className="btn btn-icon" onClick={openSheet} title={t('fab.quick_note')} aria-label={t('fab.quick_note')}>
                <QuickNoteIcon />
            </button>

            <Sheet open={sheetOpen} title={sheetTitle} onClose={() => setSheetOpen(false)}>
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
                    <div className="col gap-md pt-md px-lg pb-lg">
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
                    <div className="col gap-md pt-md px-lg pb-lg">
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
