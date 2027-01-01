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
// Coming Up picker. Three tabs (user, 2026-12-09): To-Dos and Notes (here, one
// kind of card each) and Calendar (parts/sectionReminders.jsx — the reminders,
// holidays and special dates), each with one toolbar line under the tabs:
// "Archived ›" on the left (pageOrganizerArchived.jsx, for that tab's kind),
// the tab's own controls on the right — the filter, or the three views.
// ＋ adds the tab's own kind; there is no "which kind?" chooser. The tag after
// the title opens the categories (parts/sheetCategories.jsx), on every tab; it
// has the Quick Note button's place, which ＋ makes unneeded here (user,
// 2026-12-22).
//
// ★ The Organizer switch (features.organizer, user 2026-11-23) covers notes and
//   reminders alike. Off, nothing can be ADDED; what this person already has
//   stays listed and editable (OrganizerContext `create` / `shown`).
//
//   • Add a to-do checklist, or a text note (opens its editor, pageNoteEdit.jsx)
//   • Tap a text note's text to open its editor
//   • Card ⋮ → Rename, Favorite, Share (owner only)
//   • To-do items: tap the box to check, Edit to change, swipe left to remove

import { useState, useEffect, useMemo } from 'react';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import { useFilterFlash }     from '../hooks/useFilterFlash.js';
import { filterEntries, filtersFor, NOTE_FILTERS, ORGANIZER_FILTERS_KEY,
         shareOptionsFor, userName, completeAll, changeScopes, deleteTimes, SCOPE } from '../utils/organizer.js';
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
import { AddIcon, TodoListIcon, NotesIcon, CalendarGridIcon, CategoryIcon } from '../utils/Icons.jsx';
import ArchivedButton    from '../parts/buttonArchived.jsx';
import RemindersSection  from '../parts/sectionReminders.jsx';
import DateSheet         from '../parts/sheetDate.jsx';
import ScopeSheet        from '../parts/sheetScope.jsx';
import ItemDueSheet      from '../parts/sheetItemDue.jsx';
import CategoriesSheet   from '../parts/sheetCategories.jsx';
import { dateRows, nextReminderEdge, activeSnooze, noticeOptions, rowNoticeValue, houseNotes, rowDetails,
         timeOf, NOTICE_HIDDEN } from '../utils/dates.js';
import { isRepeating }   from '../../../shared/DateRules.js';
import { houseNow }      from '../utils/display.js';
import { useWakeAt }     from '../hooks/useWakeAt.js';
import { useToggleItem } from '../hooks/useToggleItem.js';
import styles        from './pageOrganizer.module.css';
import { useT }      from '../context/I18nContext.jsx';

// ── OrganizerPage ─────────────────────────────────────────────────────────────

// Sentinel target for the "move item" picker: create a fresh to-do list and drop
// the item into it (routed in handleMoveSelect, distinct from a real entry_id).
const MOVE_TO_NEW_LIST = '__new_list__';

// The tabs, in order, and the kind of card each of the first two draws.
const TABS = ['todos', 'notes', 'dates'];
const TAB_TYPE = { todos: 'todo', notes: 'text' };
// Each tab's glyph — the one the Quick Note menu and the Calendar view use.
const _TAB_ICONS = { todos: TodoListIcon, notes: NotesIcon, dates: CalendarGridIcon };

export default function OrganizerPage({ open, connected, user, onClose, showToast, favorites, onToggleFavorite,
                                       initialView, openDate, onOpenArchived, onOpenNote }) {
    const { t, tError } = useT();
    const user_id = user?.user_id;
    const organizer = useOrganizer();
    const { entries, visible, highPriority, collapsed, toggleCollapsed,
            patchEntry, patchItem, patchItems, toggleItemField } = organizer;
    const { settings, updateSetting } = useUser();
    const users = organizer.users;
    const [view, setView] = useState(TABS.includes(initialView) ? initialView : 'todos');
    // The kind of card this tab draws ('todo' | 'text'); none on Calendar.
    const type = TAB_TYPE[view] ?? null;
    // May anything be added? (the Organizer switch — OrganizerContext)
    const canAdd = organizer.create;
    // Local-only UI preference: active header filters (persisted, see localPrefs).
    // A stored value no longer offered (the retired "Flagged for AI only") is
    // dropped, or it would count as an active filter nobody can clear.
    const [filters, setFilters] = useState(() => loadFilters(ORGANIZER_FILTERS_KEY)
        .filter(v => NOTE_FILTERS.some(o => o.value === v)));

    // The filters this tab offers, and those of them in force. One stored list
    // serves both tabs; Shared only applies on each.
    const offered    = type ? filtersFor(type) : [];
    const tabFilters = filters.filter(v => offered.some(o => o.value === v));

    // Flash the filter icon on open when persisted filters are already active.
    const filterFlashing = useFilterFlash(open, tabFilters.length > 0);

    const [filterSheetOpen, setFilterSheetOpen] = useState(false);
    const [categoriesOpen,  setCategoriesOpen]  = useState(false);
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
        houseNotice: settings?.house_notice_days, todos: organizer.todos,
    }), [organizer.dates, organizer.dateNotices, user_id, today, settings?.house_notice_days, organizer.todos]);
    useWakeAt(nextReminderEdge(dateList, now), now);
    const toggleItem = useToggleItem(showToast);
    const showDatesTab = canAdd || dateList.length > 0;
    // The date being added ({ entry: null }, with `day` when a day's ＋ was
    // tapped) or changed ({ entry, row: its row at the time tapped }), or a holiday or special date opened at
    // one of its days ({ house: its row at that day }), or null.
    const [dateSheet,  setDateSheet]  = useState(null);
    // A holiday's sheet edits YOUR note on that day, and shows those shared
    // with you (utils/dates.js houseNotes).
    const houseSheet = dateSheet?.house ?? null;
    const notesHere  = houseSheet
        ? houseNotes(organizer.dates, houseSheet.subject_cid, houseSheet.occ.start, user_id)
        : null;
    const sheetEntry = houseSheet ? notesHere.mine : (dateSheet?.entry ?? null);

    // A row's Details as the Calendar tab draws them: whose they are only when
    // they are someone else's on a holiday (a shared reminder's are its own).
    const detailsOf = R_ => rowDetails(R_, organizer.dates, user_id).map(E_ => ({
        key:  E_.entry_id,
        body: E_.body,
        who:  R_.kind === 'house' && E_.owner_user_id !== user_id
            ? (userName(users, E_.owner_user_id) || t('dates.someone')) : null,
    }));

    // The row an open sheet is about, when it is snoozed on Coming Up or
    // dismissed from it — with the
    // way to bring it back, since nothing on Home shows it. A holiday's sheet, or a
    // repeating reminder's, is about the day it was opened at, and only that one
    // can be snoozed.
    function snoozeOf(subject_cid, R_ = null) {
        const live = dateList.find(r => r.subject_cid === subject_cid);
        const row  = live && R_ ? { ...R_, snooze: live.snooze } : live;
        return {
            snooze:    activeSnooze(row, now),
            onShowNow: async () => {
                if (!connected) { showToast?.(t('dates.notice_offline')); return; }
                try { await organizer.setSnooze(row, null); }
                catch (err) { showToast?.(tError(err)); }
            },
        };
    }

    // The date whose Coming Up choice is being made, or null — opened from the
    // "Show on Coming Up" line every row in List view carries (user, 2026-11-24).
    // A holiday's sheet offers the same choice (user, 2026-12-09). Your own
    // reminder's notice is the reminder's, kept as you go like any change to it;
    // a shared reminder's is yours alone and a house date's is yours too, both
    // kept on the server, so they follow you to every phone and need a
    // connection. Only a house date can be hidden.
    const [noticeRow, setNoticeRow] = useState(null);
    function openNotice(R_) {
        // Kept on the server: a shared reminder's and a holiday's. Your own
        // reminder's and a due item's are kept as you go, like any change.
        if ((R_.kind === 'shared' || R_.kind === 'house') && !connected) { showToast?.(t('dates.notice_offline')); return; }
        setNoticeRow(R_);
    }
    // Every row opens its sheet; a holiday or special date's opens at the day
    // tapped (user, 2026-12-09 — until then a holiday opened nothing). A due
    // to-do opens its list instead, on the To-Dos tab, with it in view.
    function openDateRow(R_) {
        if (R_.kind === 'todo') { revealItem(R_); return; }
        setDateSheet(R_.kind === 'house' ? { house: R_ } : { entry: R_.entry, row: R_ });
    }

    // Your own reminder slid left. A repeating one asks which of its times go
    // (ScopeSheet); the reminder goes with the last of them.
    const [deleting, setDeleting] = useState(null);
    function deleteRow(R_, scope) {
        const { entry } = R_, opened = timeOf(R_).start;
        const scopes = isRepeating(entry) ? changeScopes(entry, opened) : [SCOPE.ALL];
        if (!scope && scopes.length > 1) { setDeleting({ R_, scopes }); return; }
        setDeleting(null);
        const patch = deleteTimes(entry, opened, scope);
        if (patch) patchEntry(entry.entry_id, patch);
        else       organizer.deleteEntry(entry.entry_id);
    }

    // The to-do item to bring into view on the To-Dos tab, or null: its card
    // is opened if folded, then it is scrolled to once drawn.
    const [revealId, setRevealId] = useState(null);
    function revealItem(R_) {
        setView('todos');
        if (collapsed[R_.list.entry_id]) toggleCollapsed(R_.list.entry_id);
        setRevealId(R_.item.item_id);
    }
    useEffect(() => {
        if (!revealId || view !== 'todos') return;
        const frame = requestAnimationFrame(() => {
            // Its own list's copy: a starred item is in High Priority too, above.
            const all = document.querySelectorAll(`[data-item-id="${revealId}"]`);
            all[all.length - 1]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            setRevealId(null);
        });
        return () => cancelAnimationFrame(frame);
    }, [revealId, view]);

    // The to-do item whose due date is being set ({ entry_id, item_id }), or
    // null — read live, so the sheet shows the item as it stands.
    const [dueFor, setDueFor] = useState(null);
    const dueItem = dueFor
        ? organizer.todos.find(c => c.entry_id === dueFor.entry_id)?.items?.find(it => it.item_id === dueFor.item_id) ?? null
        : null;
    async function chooseNotice(value) {
        const R_ = noticeRow;
        setNoticeRow(null);
        try {
            if (R_.kind === 'own') patchEntry(R_.subject_cid, { notice_days: value });
            else if (R_.kind === 'todo') patchItem(R_.list.entry_id, R_.item.item_id, { notice_days: value });
            else await organizer.setDateNotice(R_.subject_cid,
                value === NOTICE_HIDDEN ? { hidden: true } : { notice_days: value });
        } catch (err) {
            showToast?.(tError(err));
        }
    }

    // Opened from a Coming Up line: that date's sheet — once. A holiday's
    // opens at the day Coming Up shows it for, its next (user, 2026-12-09).
    const [openedDate, setOpenedDate] = useState(null);
    useEffect(() => {
        if (!open || !openDate || openedDate === openDate) return;
        const R_ = dateList.find(r => r.subject_cid === openDate);
        if (!R_ || (R_.kind === 'house' && !R_.occ)) return;
        setOpenedDate(openDate);
        openDateRow(R_);
    }, [open, openDate, dateList]); // eslint-disable-line react-hooks/exhaustive-deps

    // Whole-card drag-reorder across the 2D card grid. Reorders the visible list
    // and renumbers `sort` (the field visibleEntries orders by, which syncs).
    // One tab's cards are renumbered among themselves: the other tab's never
    // share its list.
    const cardDnd = useDragReorder('note-card', (from, to) =>
        organizer.reorderEntries(visible.filter(c => c.type === type), from, to));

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

    // Clear this tab's active filters (shown as an action row when any are set).
    function clearFilters() {
        const next = filters.filter(v => !tabFilters.includes(v));
        setFilters(next);
        saveFilters(ORGANIZER_FILTERS_KEY, next);
        setFilterSheetOpen(false);
    }

    // The reminder sheet's share choices (a reminder shares like a note).
    const shareOptions = shareOptionsFor(users, user_id, t);

    // ── Render ────────────────────────────────────────────────────────────────

    const shown   = type ? filterEntries(entries, user_id, tabFilters, type) : [];
    // This tab's cards before any filter, which drag-reorder renumbers.
    const ofType  = visible.filter(c => c.type === type);
    // Eligible move targets: every visible to-do list except the item's own card
    // (owned or shared — recipients can already edit shared to-do lists' items).
    const moveTargets = moveTarget
        ? visible.filter(c => c.type === 'todo' && c.entry_id !== moveTarget.entry_id)
        : [];
    // Drag-reorder maps rendered indices onto the stored arrays, which only holds
    // when the rendered list mirrors the unfiltered order — so disable it filtered.
    const filtersActive = tabFilters.length > 0;

    return (
        <Page
            open={open}
            title={t('nav.organizer')}
            onClose={onClose}
            onAdd={!canAdd ? undefined
                 : type ? () => addEntry(type)
                 : () => setDateSheet({ entry: null })}
            titleAction={
                <button type="button" className="btn btn-icon" title={t('dates.categories')}
                        aria-label={t('dates.categories')} onClick={() => setCategoriesOpen(true)}>
                    <CategoryIcon />
                </button>
            }
            actions={
                // Notes are plain text in the database and its backups — say
                // so where people write them, and where to keep secrets instead.
                <HelpButton title={t('help.organizer.title')}>
                    <HelpBody lead={t('help.organizer.lead')} />
                </HelpButton>
            }
        >
            <BarTabs active={view} onChange={setView}
                     tabs={TABS.filter(k => k !== 'dates' || showDatesTab).map(k => ({
                key: k, label: t(`notes.tab_${k}`), Icon: _TAB_ICONS[k],
            }))} />

            {view === 'dates' ? (
                <RemindersSection rows={dateList} now={now} user_id={user_id}
                    onOpen={openDateRow} onNotice={openNotice}
                    onArchived={() => onOpenArchived?.('dates')}
                    onAdd={canAdd ? day => setDateSheet({ entry: null, day }) : null}
                    onDelete={deleteRow}
                    onArchive={R_ => organizer.archiveEntryById(R_.entry.entry_id)}
                    detailsOf={detailsOf}
                    onToggleDone={R_ => toggleItem(R_.list.entry_id, R_.item)} />
            ) : (<>
            {filtersActive && (
                <div className={styles.filterNotice}>{t('notes.sort_disabled')}</div>
            )}

            <main className="card-grid">
                <div className="grid-toolbar">
                    <ArchivedButton onClick={() => onOpenArchived?.(type)} />
                    <div className="row-actions ml-auto">
                        <FilterButton
                            count={tabFilters.length}
                            flashing={filterFlashing}
                            title={t('notes.filter')}
                            onClick={() => setFilterSheetOpen(true)}
                        />
                    </div>
                </div>
                {type === 'todo' && highPriority.length > 0 && (
                    <HighPriorityCard
                        items={highPriority}
                        onItem={patchItem}
                        onToggleItem={toggleItem}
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
                        <h2>{ofType.length === 0 ? t(`notes.none_${type}`) : t('notes.no_matches')}</h2>
                        {/* No "tap ＋" hint while nothing can be added. */}
                        {(ofType.length > 0 || canAdd) && <p>{ofType.length === 0
                            ? <>{t('notes.empty_hint_1')}<AddIcon />{t(`notes.empty_hint_${type}`)}</>
                            : t('notes.no_match_filters')}</p>}
                    </div>
                ) : shown.map((card, index) => (
                    <NoteCard
                        key={card.entry_id}
                        card={card}
                        index={index}
                        cardDnd={cardDnd}
                        canReorderCards={!filtersActive && shown.length > 1}
                        cardCount={shown.length}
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
                            completeAll(items, today))}
                        onItem={(item_id, patch) => patchItem(card.entry_id, item_id, patch)}
                        onToggleItem={item => toggleItem(card.entry_id, item)}
                        onDeleteItems={ids => organizer.deleteItems(card.entry_id, ids)}
                        onArchiveItems={ids => organizer.archiveItems(card.entry_id, ids)}
                        onBlockedArchiveItem={() => showToast?.(t('notes.item_archive_blocked'))}
                        onReorderItems={(from, to) => organizer.reorderItems(card.entry_id, from, to)}
                        onMoveItem={item => setMoveTarget({ entry_id: card.entry_id, item })}
                        onItemDue={item => setDueFor({ entry_id: card.entry_id, item_id: item.item_id })}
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

            <CategoriesSheet open={categoriesOpen} showToast={showToast} onClose={() => setCategoriesOpen(false)} />

            {/* Add or change one date */}
            <DateSheet
                open={dateSheet != null}
                entry={sheetEntry}
                occ={dateSheet?.row ? timeOf(dateSheet.row) : undefined}
                house={houseSheet}
                others={notesHere?.others}
                startDate={dateSheet?.day}
                isOwner={!sheetEntry || sheetEntry.owner_user_id === user_id}
                myNotice={sheetEntry
                    ? organizer.dateNotices.notices.find(N_ => N_.subject_cid === sheetEntry.entry_id)?.notice_days
                    : undefined}
                defaultNotice={settings?.default_notice_days}
                today={today}
                {...snoozeOf(houseSheet?.subject_cid ?? sheetEntry?.entry_id, houseSheet ?? dateSheet?.row)}
                onCreate={fields => organizer.addEntry('date', fields)}
                onChange={fields => patchEntry(sheetEntry.entry_id, fields)}
                onDelete={() => organizer.deleteEntry(sheetEntry.entry_id)}
                onMyNotice={houseSheet
                    ? v => (connected
                        ? organizer.setDateNotice(houseSheet.subject_cid,
                            v === NOTICE_HIDDEN ? { hidden: true } : { notice_days: v })
                        : Promise.reject(new Error(t('dates.notice_offline'))))
                    : n => organizer.setDateNotice(sheetEntry.entry_id, { notice_days: n })}
                shareOptions={shareOptions}
                users={users}
                onClose={() => setDateSheet(null)}
            />

            <ScopeSheet title={t('dates.scope_delete')} scopes={deleting?.scopes ?? null}
                        onPick={scope => deleteRow(deleting.R_, scope)} onClose={() => setDeleting(null)} />

            {/* A to-do item's due date */}
            <ItemDueSheet
                open={dueItem != null}
                item={dueItem}
                defaultNotice={settings?.default_notice_days}
                today={today}
                {...snoozeOf(dueItem?.item_id)}
                onSave={fields => patchItem(dueFor.entry_id, dueFor.item_id, fields)}
                onClose={() => setDueFor(null)}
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

            {/* Header filter pick-list (persisted, multi-select) */}
            <Sheet
                open={filterSheetOpen}
                title={t('notes.filter')}
                multiSelect
                showCancel={false}
                options={[
                    ...clearFiltersOption(tabFilters.length),
                    ...offered,
                ]}
                values={tabFilters}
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
