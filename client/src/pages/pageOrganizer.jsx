// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageOrganizer.jsx
// ============================================================================
// Local-first notes, to-do lists and reminders. On-device storage is the source
// of truth; the server is a sync + per-card share backend (see
// utils/organizer.js). The entries and every change to them come from
// OrganizerContext, which Home shares; this page owns only its own UI —
// filters, the share and move sheets, the reminder sheet and the Show on
// Coming Up picker. Two tabs, Notes (here) and Reminders
// (parts/sectionReminders.jsx), each with one toolbar line under the tabs:
// "Archived ›" on the left (pageOrganizerArchived.jsx, for that tab's kind),
// the tab's own controls on the right — the filter, or the three views.
//
// ★ The Organizer switch (features.organizer, user 2026-11-23) covers notes and
//   reminders alike. Off, nothing can be ADDED; what this person already has
//   stays listed and editable (OrganizerContext `create` / `shown`).
//
//   • Add a text note (opens its editor, pageNoteEdit.jsx) or a to-do checklist
//   • Tap a text note's text to open its editor
//   • Card ⋮ → Rename, Favorite, Share (owner only)
//   • To-do items: tap the box to check, Edit to change, swipe left to remove

import { useState, useEffect, useMemo } from 'react';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import { useFilterFlash }     from '../hooks/useFilterFlash.js';
import { filterEntries, NOTE_FILTERS, ORGANIZER_FILTERS_KEY,
         shareOptionsFor } from '../utils/organizer.js';
import { loadFilters, saveFilters } from '../utils/localPrefs.js';
import Page          from '../parts/page.jsx';
import Sheet, { CLEAR_FILTERS_VALUE, clearFiltersOption, newItemOption } from '../parts/sheet.jsx';
import FilterButton  from '../parts/buttonFilter.jsx';
import BarTabs       from '../parts/barTabs.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import { useOrganizer }  from '../context/OrganizerContext.jsx';
import { useUser }   from '../context/UserContext.js';
import NoteCard      from '../cards/cardNote.jsx';
import SheetNoteShare from '../parts/sheetNoteShare.jsx';
import HighPriorityCard, { HP_COLLAPSE_KEY } from '../cards/cardHighPriority.jsx';
import { AddIcon, NotesIcon, TodoListIcon } from '../utils/Icons.jsx';
import ArchivedButton    from '../parts/buttonArchived.jsx';
import RemindersSection  from '../parts/sectionReminders.jsx';
import DateSheet         from '../parts/sheetDate.jsx';
import { dateRows, nextReminderEdge, noticeOptions, rowNoticeValue, NOTICE_HIDDEN } from '../utils/dates.js';
import { houseNow }      from '../utils/display.js';
import { useWakeAt }     from '../hooks/useWakeAt.js';
import styles        from './pageOrganizer.module.css';
import { useT }      from '../context/I18nContext.jsx';

// ── OrganizerPage ─────────────────────────────────────────────────────────────

// Sentinel target for the "move item" picker: create a fresh to-do list and drop
// the item into it (routed in handleMoveSelect, distinct from a real entry_id).
const MOVE_TO_NEW_LIST = '__new_list__';

export default function OrganizerPage({ open, connected, user, onClose, showToast, favorites, onToggleFavorite,
                                       initialView, openDate, onOpenArchived, onOpenNote }) {
    const { t, tError } = useT();
    const user_id = user?.user_id;
    const organizer = useOrganizer();
    const { entries, visible, highPriority, collapsed, toggleCollapsed,
            patchEntry, patchItem, patchItems, toggleItemField } = organizer;
    const { settings, updateSetting } = useUser();
    const users = organizer.users;
    const [view, setView] = useState(initialView === 'dates' ? 'dates' : 'current');   // 'current' | 'dates'
    // May anything be added? (the Organizer switch — OrganizerContext)
    const canAdd = organizer.create;
    // Local-only UI preference: active header filters (persisted, see localPrefs).
    // A stored value no longer offered (the retired "Flagged for AI only") is
    // dropped, or it would count as an active filter nobody can clear.
    const [filters, setFilters] = useState(() => loadFilters(ORGANIZER_FILTERS_KEY)
        .filter(v => NOTE_FILTERS.some(o => o.value === v)));

    // Flash the filter icon on open when persisted filters are already active.
    const filterFlashing = useFilterFlash(open, filters.length > 0);

    const [typeSheetOpen,   setTypeSheetOpen]   = useState(false);
    const [filterSheetOpen, setFilterSheetOpen] = useState(false);
    // The card whose sharing is being chosen (SheetNoteShare), or null.
    const [shareCardId,    setShareCardId]    = useState(null);
    // The to-do item awaiting a move: { entry_id, item }. Opens the target picker.
    const [moveTarget,     setMoveTarget]     = useState(null);
    // id (entry_id or item_id) of a just-created note/item that should grab focus.
    const [focusId,        setFocusId]        = useState(null);

    // ── Dates (design/Dates_Design.md §5.2) ──────────────────────────────────
    // ★ The Organizer switch removes ADDING; reminders already kept stay listed
    //   and editable, and the tab stays while there are any (D15). Holidays and
    //   special dates are the server's, not this person's: with the switch off
    //   the context leaves them out, so they never keep the tab on their own.
    // Now on the SERVER clock (D13). The page redraws at the next moment a
    // reminder's tint or words change, and at midnight.
    const now      = houseNow(settings);
    const today    = now.slice(0, 10);
    const dateList = useMemo(() => dateRows({
        dates: organizer.dates, dateNotices: organizer.dateNotices, user_id, today,
        houseNotice: settings?.house_notice_days,
    }), [organizer.dates, organizer.dateNotices, user_id, today, settings?.house_notice_days]);
    useWakeAt(nextReminderEdge(dateList, now), now);
    const showDatesTab = canAdd || dateList.length > 0;
    // The date being added ({ entry: null }, with `day` when a day's ＋ was
    // tapped) or changed ({ entry }), or null.
    const [dateSheet,  setDateSheet]  = useState(null);

    // The date whose Coming Up choice is being made, or null — opened from the
    // "Show on Coming Up" line every row in List view carries (user, 2026-11-24),
    // and from a house date's row in that view. Your own
    // reminder's notice is the reminder's, kept as you go like any change to it;
    // a shared reminder's is yours alone and a house date's is yours too, both
    // kept on the server, so they follow you to every phone and need a
    // connection. Only a house date can be hidden.
    const [noticeRow, setNoticeRow] = useState(null);
    function openNotice(R_) {
        if (R_.kind !== 'own' && !connected) { showToast?.(t('dates.notice_offline')); return; }
        setNoticeRow(R_);
    }
    // A house date has no sheet of its own: its row opens its Coming Up choice
    // (List view only — the other views pass no tap for it).
    function openDateRow(R_) {
        if (R_.kind === 'house') openNotice(R_);
        else setDateSheet({ entry: R_.entry });
    }
    async function chooseNotice(value) {
        const R_ = noticeRow;
        setNoticeRow(null);
        try {
            if (R_.kind === 'own') patchEntry(R_.subject_cid, { notice_days: value });
            else await organizer.setDateNotice(R_.subject_cid,
                value === NOTICE_HIDDEN ? { hidden: true } : { notice_days: value });
        } catch (err) {
            showToast?.(tError(err));
        }
    }

    // Opened from a Coming Up line: that date's sheet — once. A house date has
    // no sheet, so its line opens the Reminders tab and nothing on it: its
    // Coming Up choice is the List view's (user, 2026-11-24).
    const [openedDate, setOpenedDate] = useState(null);
    useEffect(() => {
        if (!open || !openDate || openedDate === openDate) return;
        const R_ = dateList.find(r => r.subject_cid === openDate);
        if (!R_) return;
        setOpenedDate(openDate);
        if (R_.kind !== 'house') setDateSheet({ entry: R_.entry });
    }, [open, openDate, dateList]); // eslint-disable-line react-hooks/exhaustive-deps

    // Whole-card drag-reorder across the 2D card grid. Reorders the visible list
    // and renumbers `sort` (the field visibleEntries orders by, which syncs).
    const cardDnd = useDragReorder('note-card', (from, to) => organizer.reorderEntries(visible, from, to));

    // Sync fresh on open / reconnect (the provider also syncs on its own), and
    // re-read the house dates: a holiday set switched on or off elsewhere
    // reaches this phone only when something asks.
    useEffect(() => {
        if (!open || !connected) return;
        organizer.sync();
        organizer.refreshDateNotices();
    }, [open, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    // A new text note opens straight into its editor; a new to-do list names
    // itself in its card.
    function addEntry(type) {
        const entry = organizer.addEntry(type);
        if (type === 'text') onOpenNote?.(entry.entry_id, { focus: true });
        else setFocusId(entry.entry_id);
    }

    // Route a target pick from the move sheet, then dismiss it. A fresh list
    // grabs focus so the user can name it right away.
    function handleMoveSelect(value) {
        if (moveTarget) {
            const newCard = organizer.moveItem(moveTarget.entry_id, moveTarget.item.item_id,
                                           value === MOVE_TO_NEW_LIST ? null : value);
            if (newCard) setFocusId(newCard.entry_id);
        }
        setMoveTarget(null);
    }

    // Toggle a header filter on/off (multi-select). Persisted like collapse state.
    function toggleFilter(value) {
        setFilters(prev => {
            let next = prev.includes(value) ? prev.filter(v => v !== value) : [...prev, value];
            // Hide-completed and Show-completed are contradictory — selecting one clears the other.
            if (value === 'hideDone')     next = next.filter(v => v !== 'showDoneOnly');
            if (value === 'showDoneOnly') next = next.filter(v => v !== 'hideDone');
            saveFilters(ORGANIZER_FILTERS_KEY, next);
            return next;
        });
    }

    // Clear all active header filters (shown as an action row when any are set).
    function clearFilters() {
        setFilters([]);
        saveFilters(ORGANIZER_FILTERS_KEY, []);
        setFilterSheetOpen(false);
    }

    // The reminder sheet's share choices (a reminder shares like a note).
    const shareOptions = shareOptionsFor(users, user_id, t);

    // ── Render ────────────────────────────────────────────────────────────────

    const shown = filterEntries(entries, user_id, filters);
    // Eligible move targets: every visible to-do list except the item's own card
    // (owned or shared — recipients can already edit shared to-do lists' items).
    const moveTargets = moveTarget
        ? visible.filter(c => c.type === 'todo' && c.entry_id !== moveTarget.entry_id)
        : [];
    // Drag-reorder maps rendered indices onto the stored arrays, which only holds
    // when the rendered list mirrors the unfiltered order — so disable it filtered.
    const filtersActive = filters.length > 0;

    return (
        <Page
            open={open}
            title={t('nav.organizer')}
            onClose={onClose}
            onAdd={!canAdd ? undefined
                 : view === 'current' ? () => setTypeSheetOpen(true)
                 : () => setDateSheet({ entry: null })}
            actions={
                // Notes are plain text in the database and its backups — say
                // so where people write them, and where to keep secrets instead.
                <HelpButton title={t('help.organizer.title')}>
                    <HelpBody lead={t('help.organizer.lead')} />
                </HelpButton>
            }
        >
            <BarTabs active={view} onChange={setView}
                     tabs={['current', ...(showDatesTab ? ['dates'] : [])].map(k => ({
                key: k, label: t(`notes.tab_${k}`),
            }))} />

            {view === 'dates' ? (
                <RemindersSection rows={dateList} now={now} user_id={user_id}
                    onOpen={openDateRow} onNotice={openNotice}
                    onArchived={() => onOpenArchived?.('dates')}
                    onAdd={canAdd ? day => setDateSheet({ entry: null, day }) : null}
                    onDelete={R_ => organizer.deleteEntry(R_.entry.entry_id)}
                    onArchive={R_ => organizer.archiveEntryById(R_.entry.entry_id)} />
            ) : (<>
            {filtersActive && (
                <div className={styles.filterNotice}>{t('notes.sort_disabled')}</div>
            )}

            <main className="card-grid">
                <div className="grid-toolbar">
                    <ArchivedButton onClick={() => onOpenArchived?.('notes')} />
                    <div className="row-actions ml-auto">
                        <FilterButton
                            count={filters.length}
                            flashing={filterFlashing}
                            title={t('notes.filter')}
                            onClick={() => setFilterSheetOpen(true)}
                        />
                    </div>
                </div>
                {highPriority.length > 0 && (
                    <HighPriorityCard
                        items={highPriority}
                        onItem={patchItem}
                        onItemStar={(entry_id, item_id) => toggleItemField(entry_id, item_id, 'high_priority')}
                        onHome={!!settings.home_high_priority}
                        onToggleHome={() => updateSetting('home_high_priority', settings.home_high_priority ? 0 : 1)}
                        collapsed={!!collapsed[HP_COLLAPSE_KEY]}
                        onToggleCollapsed={() => toggleCollapsed(HP_COLLAPSE_KEY)}
                        focusId={focusId}
                        clearFocus={() => setFocusId(null)}
                    />
                )}
                {shown.length === 0 ? (
                    <div className="empty-state">
                        <h2>{visible.length === 0 ? t('notes.no_notes') : t('notes.no_matches')}</h2>
                        {/* No "tap ＋" hint while nothing can be added. */}
                        {(visible.length > 0 || canAdd) && <p>{visible.length === 0
                            ? <>{t('notes.empty_hint_1')}<AddIcon />{t('notes.empty_hint_2')}</>
                            : t('notes.no_match_filters')}</p>}
                    </div>
                ) : shown.map((card, index) => (
                    <NoteCard
                        key={card.entry_id}
                        card={card}
                        index={index}
                        cardDnd={cardDnd}
                        canReorderCards={!filtersActive && shown.length > 1}
                        reorderEnabled={!filtersActive}
                        isOwner={card.owner_user_id === user_id}
                        onTitle={title => patchEntry(card.entry_id, { title })}
                        onOpen={card.type === 'text' ? () => onOpenNote?.(card.entry_id) : null}
                        onAddItem={() => {
                            // A collapsed card hides its body, so the new item would never
                            // mount to receive focus — expand it first, then add + focus.
                            if (collapsed[card.entry_id]) toggleCollapsed(card.entry_id);
                            setFocusId(organizer.addItem(card.entry_id).item_id);
                        }}
                        onMarkAllComplete={() => patchItems(card.entry_id, items =>
                            items.map(it => ({ ...it, done: 1, high_priority: 0 })))}
                        onItem={(item_id, patch) => patchItem(card.entry_id, item_id, patch)}
                        onRemoveItems={ids => organizer.deleteItems(card.entry_id, ids)}
                        onArchiveItems={ids => organizer.archiveItems(card.entry_id, ids)}
                        onBlockedArchiveItem={() => showToast?.(t('notes.item_archive_blocked'))}
                        onReorderItems={(from, to) => organizer.reorderItems(card.entry_id, from, to)}
                        onMoveItem={item => setMoveTarget({ entry_id: card.entry_id, item })}
                        onShare={() => setShareCardId(card.entry_id)}
                        onDelete={() => organizer.deleteEntry(card.entry_id)}
                        onArchive={() => organizer.archiveEntryById(card.entry_id)}
                        favorites={favorites}
                        onToggleFavorite={onToggleFavorite}
                        onItemStar={item_id => toggleItemField(card.entry_id, item_id, 'high_priority')}
                        onBlockedDelete={() => showToast?.(t('notes.card_delete_blocked'))}
                        collapsed={!!collapsed[card.entry_id]}
                        onToggleCollapsed={() => toggleCollapsed(card.entry_id)}
                        focusId={focusId}
                        clearFocus={() => setFocusId(null)}
                    />
                ))}
            </main>
            </>)}

            {/* Add or change one date */}
            <DateSheet
                open={dateSheet != null}
                entry={dateSheet?.entry ?? null}
                startDate={dateSheet?.day}
                isOwner={!dateSheet?.entry || dateSheet.entry.owner_user_id === user_id}
                myNotice={dateSheet?.entry
                    ? organizer.dateNotices.notices.find(N_ => N_.subject_cid === dateSheet.entry.entry_id)?.notice_days
                    : undefined}
                defaultNotice={settings?.default_notice_days}
                today={today}
                onCreate={fields => organizer.addEntry('date', fields)}
                onChange={fields => patchEntry(dateSheet.entry.entry_id, fields)}
                onMyNotice={n => organizer.setDateNotice(dateSheet.entry.entry_id, { notice_days: n })}
                shareOptions={shareOptions}
                users={users}
                onClose={() => setDateSheet(null)}
            />

            {/* A date's Coming Up choice */}
            <Sheet
                open={noticeRow != null}
                title={noticeRow?.name || t('dates.untitled')}
                options={noticeOptions(t, { canHide: noticeRow?.kind === 'house' })}
                value={noticeRow ? rowNoticeValue(noticeRow) : null}
                onSelect={chooseNotice}
                onClose={() => setNoticeRow(null)}
            />

            {/* New-note type chooser */}
            <Sheet
                open={typeSheetOpen}
                title={t('fab.new_note')}
                options={[
                    { value: 'text', label: t('notes.type_text'), icon: <NotesIcon />,    action: true },
                    { value: 'todo', label: t('notes.type_todo'), icon: <TodoListIcon />, action: true },
                ]}
                onSelect={type => { addEntry(type); setTypeSheetOpen(false); }}
                onClose={() => setTypeSheetOpen(false)}
            />

            {/* Header filter pick-list (persisted, multi-select) */}
            <Sheet
                open={filterSheetOpen}
                title={t('notes.filter')}
                multiSelect
                showCancel={false}
                options={[
                    ...clearFiltersOption(filters.length),
                    ...NOTE_FILTERS,
                ]}
                values={filters}
                onSelect={v => v === CLEAR_FILTERS_VALUE ? clearFilters() : toggleFilter(v)}
                onClose={() => setFilterSheetOpen(false)}
            />

            {/* Per-card share picker */}
            <SheetNoteShare card={shareCardId ? visible.find(c => c.entry_id === shareCardId) ?? null : null}
                            onClose={() => setShareCardId(null)} />

            {/* Move-item target picker: pick another to-do list, or spin up a new one */}
            <Sheet
                open={moveTarget != null}
                title={t('notes.move_to')}
                options={[
                    ...newItemOption(MOVE_TO_NEW_LIST, t('noun.list'), true),
                    ...moveTargets.map(c => ({ value: c.entry_id, label: c.title || t('notes.untitled') })),
                ]}
                onSelect={handleMoveSelect}
                onClose={() => setMoveTarget(null)}
            />
        </Page>
    );
}
