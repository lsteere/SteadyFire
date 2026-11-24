// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageOrganizer.jsx
// ============================================================================
// Local-first notes & to-do lists. On-device storage is the source of truth;
// the server is a sync + per-card share backend (see utils/organizer.js). The cards
// and every change to them come from OrganizerContext, which Home shares; this page
// owns only its own UI — filters, the archive view, the share and move sheets.
// Three tabs: Notes, Reminders (DatesList, below) and Archived.
//
//   • Add a text note or a to-do checklist
//   • Long-press a card title to rename it
//   • Card header → Share (owner only)
//   • To-do items: tap the box to check, swipe left to remove

import { useState, useEffect, useMemo } from 'react';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import { useFilterFlash }     from '../hooks/useFilterFlash.js';
import { COMMANDS } from '../../../shared/Shared.js';
import { filterEntries, NOTE_FILTERS, fetchArchived, ORGANIZER_FILTERS_KEY,
         shareValuesOf, toggleShareValue, sharedWithOf } from '../utils/organizer.js';
import { loadFilters, saveFilters, loadString, saveString } from '../utils/localPrefs.js';
import Page          from '../parts/page.jsx';
import Sheet, { CLEAR_FILTERS_VALUE, clearFiltersOption, newItemOption } from '../parts/sheet.jsx';
import FilterButton  from '../parts/buttonFilter.jsx';
import BarTabs       from '../parts/barTabs.jsx';
import { useOrganizer }  from '../context/OrganizerContext.jsx';
import { useUser }   from '../context/UserContext.js';
import NoteCard      from '../cards/cardNote.jsx';
import HighPriorityCard, { HP_COLLAPSE_KEY } from '../cards/cardHighPriority.jsx';
import { ArchivedCard, ArchivedItemCard }    from '../cards/cardArchived.jsx';
import { AddIcon, SortIcon, ArchiveIcon, IssueIcon, ReminderIcon, CalendarGridIcon, EveryDayIcon,
         ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useFeature }    from '../hooks/useFeature.js';
import SwipeRow          from '../parts/rowSwipe.jsx';
import DateRow           from '../parts/rowDate.jsx';
import DateRowList, { OverlapMark } from '../parts/listDateRows.jsx';
import DateSheet         from '../parts/sheetDate.jsx';
import { dateRows, byOccurrence, daysOf, overlapPairs, overlapNotes, nextReminderEdge, cellTimes,
         reminderPhase, calendarWeeks, noticeText, dayAwayText } from '../utils/dates.js';
import { addDays, weekdayOf, NOTICE_DAYS } from '../../../shared/DateRules.js';
import { houseNow, formatWallMonth, formatWallDate, formatWallWeekday } from '../utils/display.js';
import { useWakeAt }     from '../hooks/useWakeAt.js';
import styles        from './pageOrganizer.module.css';
import { useT }      from '../context/I18nContext.jsx';

// ── sortArchived ────────────────────────────────────────────────────────────────
// Merge archived whole-cards and archived to-do items into one list, tagged by
// kind, and order it by the chosen key: 'date' → most-recently-archived first
// (the default); 'name' → by card title (item cards use their source card's
// title). Cards and items interleave so the sort applies across both.
function sortArchived(cards, items, sortBy) {
    const entries = [
        ...cards.map(card => ({ kind: 'card', card })),
        ...items.map(item => ({ kind: 'item', item })),
    ];
    const nameOf = e => (e.kind === 'card' ? e.card.title : e.item.entry_title) || '';
    const dateOf = e => (e.kind === 'card' ? e.card.archived_at : e.item.archived_at) || 0;
    return entries.sort((a, b) => sortBy === 'name'
        ? nameOf(a).localeCompare(nameOf(b))
        : dateOf(b) - dateOf(a));
}

// ── OrganizerPage ─────────────────────────────────────────────────────────────

// The Reminders tab's three views (DatesList), remembered on this device.
const DATES_VIEW_KEY = 'reminders_view';
const DATES_VIEWS = [
    { key: 'reminders', Icon: ReminderIcon },
    { key: 'calendar',  Icon: CalendarGridIcon },
    { key: 'list',      Icon: EveryDayIcon },
];

// Sentinel target for the "move item" picker: create a fresh to-do list and drop
// the item into it (routed in handleMoveSelect, distinct from a real entry_id).
const MOVE_TO_NEW_LIST = '__new_list__';

export default function OrganizerPage({ open, send, connected, user, onClose, showToast, favorites, onToggleFavorite,
                                       initialView, openDate }) {
    const { t, tError } = useT();
    const user_id = user?.user_id;
    const organizer = useOrganizer();
    const { entries, visible, highPriority, collapsed, toggleCollapsed,
            patchEntry, patchItem, patchItems, toggleItemField } = organizer;
    const { settings, updateSetting } = useUser();
    const [users, setUsers] = useState([]);
    // Current working set vs. the server-paged archive history (a distinct view,
    // not a filter — different data source).
    const [view, setView] = useState(initialView === 'dates' ? 'dates' : 'current');   // 'current' | 'dates' | 'archived'
    const [archived,        setArchived]        = useState([]);
    const [archivedItems,   setArchivedItems]   = useState([]);
    const [archivedLoading, setArchivedLoading] = useState(false);
    const [archivedError,   setArchivedError]   = useState(false);
    // Archived view sort: 'date' (newest archived first, the default) | 'name'.
    const [archiveSort,     setArchiveSort]     = useState('date');
    const [archiveSortOpen, setArchiveSortOpen] = useState(false);
    // Local-only UI preference: active header filters (persisted, see localPrefs).
    // A stored value no longer offered (the retired "Flagged for AI only") is
    // dropped, or it would count as an active filter nobody can clear.
    const [filters, setFilters] = useState(() => loadFilters(ORGANIZER_FILTERS_KEY)
        .filter(v => NOTE_FILTERS.some(o => o.value === v)));

    // Flash the filter icon on open when persisted filters are already active.
    const filterFlashing = useFilterFlash(open, filters.length > 0);

    const [typeSheetOpen,   setTypeSheetOpen]   = useState(false);
    const [filterSheetOpen, setFilterSheetOpen] = useState(false);
    const [shareCardId,    setShareCardId]    = useState(null);
    const [shareValues,    setShareValues]    = useState([]);
    // The to-do item awaiting a move: { entry_id, item }. Opens the target picker.
    const [moveTarget,     setMoveTarget]     = useState(null);
    // id (entry_id or item_id) of a just-created note/item that should grab focus.
    const [focusId,        setFocusId]        = useState(null);

    // ── Dates (design/Dates_Design.md §5.2) ──────────────────────────────────
    // ★ The switch removes ADDING (＋ and Show on my list…); dates already kept
    //   stay listed and editable, and the tab stays while there are any (D15).
    const datesOn  = useFeature('dates');
    // Now on the HOUSE clock (D13). The page redraws at the next moment a
    // reminder's tint or words change, and at midnight.
    const now      = houseNow(settings);
    const today    = now.slice(0, 10);
    const dateList = useMemo(() => dateRows({
        dates: organizer.dates, dateNotices: organizer.dateNotices, user_id, today,
    }), [organizer.dates, organizer.dateNotices, user_id, today]);
    useWakeAt(nextReminderEdge(dateList, now), now);
    const showDatesTab = datesOn || dateList.length > 0;
    // The date being added ({ entry: null }, with `day` when a date line was
    // tapped) or changed ({ entry }), or null.
    const [dateSheet,  setDateSheet]  = useState(null);
    // How the Reminders tab draws every month card (DATES_VIEWS), remembered
    // on this device.
    const [datesView, setDatesView] = useState(() => {
        const v = loadString(DATES_VIEW_KEY, 'reminders');
        return DATES_VIEWS.some(V_ => V_.key === v) ? v : 'reminders';
    });
    function chooseDatesView(v) {
        setDatesView(v);
        saveString(DATES_VIEW_KEY, v);
    }

    // The date whose Coming Up choice is being made, or null — opened from the
    // "Show on Coming Up" line every row carries (user, 2026-11-23). Your own
    // reminder's notice is the reminder's, kept as you go like any change to it;
    // a shared reminder's is yours alone and a house date's is yours too, both
    // kept on the server, so they follow you to every phone and need a
    // connection. Only a house date can be hidden.
    const [noticeRow, setNoticeRow] = useState(null);
    function openNotice(R_) {
        if (R_.kind !== 'own' && !connected) { showToast?.(t('dates.notice_offline')); return; }
        setNoticeRow(R_);
    }
    // A house date has no sheet of its own: its row opens its Coming Up choice.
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
                value === _DONT_SHOW ? { hidden: true } : { notice_days: value });
        } catch (err) {
            showToast?.(tError(err));
        }
    }

    // Opened from a Coming Up line: that date's sheet, or a house date's
    // Coming Up choice — once.
    const [openedDate, setOpenedDate] = useState(null);
    useEffect(() => {
        if (!open || !openDate || openedDate === openDate) return;
        const R_ = dateList.find(r => r.subject_cid === openDate);
        if (!R_) return;
        setOpenedDate(openDate);
        openDateRow(R_);
    }, [open, openDate, dateList]); // eslint-disable-line react-hooks/exhaustive-deps

    // Whole-card drag-reorder across the 2D card grid. Reorders the visible list
    // and renumbers `sort` (the field visibleEntries orders by, which syncs).
    const cardDnd = useDragReorder('note-card', (from, to) => organizer.reorderEntries(visible, from, to));

    // Archived history lives on the server (pulled on demand for the toggle).
    async function loadArchived() {
        if (!connected || !user_id) { setArchivedError(true); return; }
        setArchivedLoading(true);
        setArchivedError(false);
        try {
            // Send pending changes first: an entry archived a moment ago is
            // still only on this phone until the next sync, and would be
            // missing from the archive the server returns.
            await organizer.sync();
            const [cards, itemsRes] = await Promise.all([
                fetchArchived(send, user_id),
                send(COMMANDS.ORGANIZER_GET_ARCHIVED_ITEMS, { user_id }),
            ]);
            setArchived(cards);
            setArchivedItems(itemsRes?.items || []);
        } catch  { setArchivedError(true); }
        finally  { setArchivedLoading(false); }
    }

    // Sync fresh on open / reconnect (the provider also syncs on its own) and
    // load the people a card can be shared with.
    useEffect(() => {
        if (!open || !connected) return;
        organizer.sync();
        send(COMMANDS.USER_GET_ALL).then(r => setUsers(r.users || [])).catch(() => {});
    }, [open, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    // Pull the archive whenever the Archived view is shown (fresh each switch).
    useEffect(() => {
        if (open && view === 'archived') loadArchived();
    }, [open, view, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    function addEntry(type) {
        setFocusId(organizer.addEntry(type).entry_id);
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

    // ── Archive view ──────────────────────────────────────────────────────────
    // Deletes and archives commit directly (no confirm): the slide's cancel
    // window (SwipeRow) already gives a recovery chance.

    function unarchive(card) {
        organizer.restoreEntry(card);
        setArchived(prev => prev.filter(c => c.entry_id !== card.entry_id));
    }

    async function unarchiveItem(item) {
        try {
            await send(COMMANDS.ORGANIZER_UNARCHIVE_ITEM, { item_id: item.item_id });
            setArchivedItems(prev => prev.filter(i => i.item_id !== item.item_id));
            organizer.sync();   // pull it back into its active card
        } catch { /* ignore */ }
    }

    // Delete from the archive, for good — after the slide's cancel window, like
    // every other delete on this page. The server does it: archived cards and
    // items sit outside the sync window.
    async function deleteArchivedCard(card) {
        try {
            await send(COMMANDS.ORGANIZER_DELETE_ARCHIVED, { entry_id: card.entry_id });
            setArchived(prev => prev.filter(c => c.entry_id !== card.entry_id));
        } catch (err) {
            showToast?.(tError(err));
        }
    }
    async function deleteArchivedItem(item) {
        try {
            await send(COMMANDS.ORGANIZER_DELETE_ARCHIVED_ITEM, { item_id: item.item_id });
            setArchivedItems(prev => prev.filter(i => i.item_id !== item.item_id));
        } catch (err) {
            showToast?.(tError(err));
        }
    }

    // ── Share picker ──────────────────────────────────────────────────────────

    function openShare(card) {
        setShareCardId(card.entry_id);
        setShareValues(shareValuesOf(card.shared_with));
    }
    function commitShare() {
        patchEntry(shareCardId, { shared_with: sharedWithOf(shareValues) });
        setShareCardId(null);
    }

    const shareOptions = [
        { value: 'all', label: t('notes.everyone') },
        { header: true, label: t('notes.users') },
        ...users
            .filter(u => u.user_id !== user_id)
            .map(u => ({ value: u.user_id, label: u.display_name || u.email })),
    ];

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
            onAdd={view === 'current' ? () => setTypeSheetOpen(true)
                 : view === 'dates' && datesOn ? () => setDateSheet({ entry: null })
                 : undefined}
        >
            <BarTabs active={view} onChange={setView}
                     tabs={['current', ...(showDatesTab ? ['dates'] : []), 'archived'].map(k => ({
                key: k, label: t(`notes.tab_${k}`),
            }))}>
                <div className="row-actions ml-auto">
                    {view === 'current' && (
                        <FilterButton
                            count={filters.length}
                            flashing={filterFlashing}
                            title={t('notes.filter')}
                            onClick={() => setFilterSheetOpen(true)}
                        />
                    )}
                </div>
            </BarTabs>

            {view === 'dates' ? (
                <DatesList rows={dateList} now={now} user_id={user_id} mode={datesView} onMode={chooseDatesView}
                    onOpen={openDateRow} onNotice={openNotice}
                    onAdd={datesOn ? day => setDateSheet({ entry: null, day }) : null}
                    onDelete={R_ => organizer.deleteEntry(R_.entry.entry_id)}
                    onArchive={R_ => organizer.archiveEntryById(R_.entry.entry_id)} />
            ) : view === 'archived' ? (
                <main className="card-grid">
                    {archivedLoading ? (
                        <div className="empty-state"><p>{t('notes.loading_archive')}</p></div>
                    ) : archivedError ? (
                        <div className="empty-state">
                            <h2>{t('notes.archive_unavailable')}</h2>
                            <p>{t('notes.archive_unavailable_hint')}</p>
                        </div>
                    ) : (archived.length === 0 && archivedItems.length === 0) ? (
                        <div className="empty-state">
                            <h2>{t('notes.nothing_archived')}</h2>
                            <p>{t('notes.nothing_archived_hint')}</p>
                        </div>
                    ) : (<>
                        <div className="grid-toolbar">
                            <div className="row-actions ml-auto">
                                <button
                                    className="drawer-toggle"
                                    onClick={() => setArchiveSortOpen(true)}
                                    title={t('notes.sort')}
                                >
                                    <SortIcon />{` = ${t(`notes.sort_${archiveSort === 'name' ? 'card_name' : 'archive_date'}`)}`}
                                </button>
                            </div>
                        </div>
                        {sortArchived(archived, archivedItems, archiveSort).map(entry => (
                            entry.kind === 'card'
                                ? <ArchivedCard key={`c-${entry.card.entry_id}`} card={entry.card}
                                      onUnarchive={() => unarchive(entry.card)}
                                      // Owner only, as a live card's delete is.
                                      onDelete={entry.card.owner_user_id === user_id ? () => deleteArchivedCard(entry.card) : null}
                                      onBlockedDelete={() => showToast?.(t('notes.archive_delete_owner_only'))} />
                                : <ArchivedItemCard key={`i-${entry.item.item_id}`} item={entry.item}
                                      onUnarchive={() => unarchiveItem(entry.item)}
                                      onDelete={() => deleteArchivedItem(entry.item)} />
                        ))}
                        <Sheet
                            open={archiveSortOpen}
                            title={t('notes.sort_by')}
                            options={[
                                { value: 'name', label: t('notes.sort_card_name') },
                                { value: 'date', label: t('notes.sort_archive_date') },
                            ]}
                            value={archiveSort}
                            onSelect={opt => { setArchiveSort(opt); setArchiveSortOpen(false); }}
                            onClose={() => setArchiveSortOpen(false)}
                        />
                    </>)}
                </main>
            ) : (<>
            {filtersActive && (
                <div className={styles.filterNotice}>{t('notes.sort_disabled')}</div>
            )}

            <main className="card-grid">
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
                        <p>{visible.length === 0
                            ? <>{t('notes.empty_hint_1')}<AddIcon />{t('notes.empty_hint_2')}</>
                            : t('notes.no_match_filters')}</p>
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
                        onBody={body => patchEntry(card.entry_id, { body })}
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
                        onShare={() => openShare(card)}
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
                options={[
                    ...(noticeRow?.kind === 'house' ? [{ value: _DONT_SHOW, label: t('dates.dont_show') }] : []),
                    ...NOTICE_DAYS.map(n => ({ value: n, label: noticeText(n, t) })),
                ]}
                value={noticeRow ? (noticeRow.hidden ? _DONT_SHOW : noticeRow.notice) : null}
                onSelect={chooseNotice}
                onClose={() => setNoticeRow(null)}
            />

            {/* New-note type chooser */}
            <Sheet
                open={typeSheetOpen}
                title={t('fab.new_note')}
                options={[
                    { value: 'text', label: t('notes.type_text'), action: true },
                    { value: 'todo', label: t('notes.type_todo'), action: true },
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
            <Sheet
                open={shareCardId != null}
                title={t('notes.share_with')}
                multiSelect
                options={shareOptions}
                values={shareValues}
                onSelect={v => setShareValues(prev => toggleShareValue(prev, v))}
                onClose={commitShare}
                onCancel={() => setShareCardId(null)}
            />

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

// ── DatesList ─────────────────────────────────────────────────────────────────
// The Reminders tab: a card for every month from the earlier of your first
// reminder and this month, through the later of your last reminder and eleven
// months from now — a year ahead always, further when a reminder is. Each card
// lists its days as date lines with that day's reminders under them; a reminder
// of several days is under each of them (rowDate.jsx says "Day 2 of 3").
// Each date is at its current or next occurrence — or, for a one-time date that
// has ended, its own days (D11: kept until someone archives it).
// ★ A reminder NEVER moves off its month card (user, 2026-11-16): how near it
//   is borders its row instead (rowDate.jsx). There is no Now or Past card, so
//   a month that is over stays above this one until its reminders are archived.
// ★ THREE VIEWS (DATES_VIEWS), chosen once for every card on a toolbar under
//   the tab line and remembered on this device (user, 2026-11-17): only the
//   days with reminders, every day as a list, or the month as a calendar. The
//   buttons are plain icon buttons like the Notes tab's filter; the chosen one
//   is FILLED, as the nav bar marks its page — never a colour change alone.
// ★ The calendar is a grid from Sunday, as wide as the page. Every reminder is
//   a bar — start time, end time where there is room, the name cut at the
//   bar's end — one unbroken bar across the days it spans, and a week grows to
//   fit its bars (utils/dates.js calendarWeeks). Tapping a day shows that day
//   under the grid, the way the lists draw it.
// ★ Tapping a date line adds a reminder on that day, while the dates feature
//   is on (D15: the switch removes adding).
// ★ An overlap's warning is laid over the pair, centred across their two rows
//   (parts/listDateRows.jsx) or their two bars, under each day their times
//   cross (utils/dates.js overlapNotes), and counted on the month's title, so
//   a collapsed card still says it has one.
// A date is a line, never a card (D1). Your own dates slide like a card does:
// left deletes, right archives; a date shared with you, or a house date, does
// not.
const MONTHS_AHEAD = 11;

// The "Don't show" choice in a house date's Coming Up picker.
const _DONT_SHOW = '__dont_show__';

function _addMonths(month, n) {
    const [y, m] = month.split('-').map(Number);
    const i = y * 12 + (m - 1) + n;
    return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`;
}

function DatesList({ rows, now, user_id, mode, onMode, onOpen, onNotice, onAdd, onDelete, onArchive }) {
    const { t } = useT();
    const { settings } = useUser();
    // The day picked on each calendar card ({ [month]: day }), for this visit.
    const [picked, setPicked] = useState({});
    const today = now.slice(0, 10);

    if (rows.length === 0) {
        return (
            <main className="card-grid">
                <div className="empty-state">
                    <h2>{t('dates.none')}</h2>
                    {onAdd && <p>{t('notes.empty_hint_1')}<AddIcon />{t('dates.empty_hint_2')}</p>}
                </div>
            </main>
        );
    }

    // A hidden house date is in List view only — the one place it can be shown
    // again (user, 2026-11-23).
    const listed = rows.filter(R_ => (R_.occ || R_.kind !== 'house') && (!R_.hidden || mode === 'list'))
                       .sort(byOccurrence);
    const pairs  = overlapPairs(rows, now);
    const notes  = overlapNotes(pairs, listed);
    const byDay = new Map();
    for (const R_ of listed) {
        for (const day of daysOf(R_)) {
            if (!byDay.has(day)) byDay.set(day, []);
            byDay.get(day).push(R_);
        }
    }
    const overlapDays = new Set(pairs.flatMap(P_ => P_.days));
    const listedDays = [...byDay.keys()].sort();
    const thisMonth  = today.slice(0, 7);
    const first = listedDays.length && listedDays[0].slice(0, 7) < thisMonth ? listedDays[0].slice(0, 7) : thisMonth;
    const ahead = _addMonths(thisMonth, MONTHS_AHEAD);
    const lastListed = listedDays.length ? listedDays[listedDays.length - 1].slice(0, 7) : thisMonth;
    const last  = lastListed > ahead ? lastListed : ahead;
    const months = [];
    for (let m = first; m <= last; m = _addMonths(m, 1)) months.push(m);

    // One reminder under one day (DateRowList keys and wraps it).
    const line = (R_, day, overlaps) => {
        const row = <DateRow row={R_} now={now} day={day} overlaps={overlaps}
                             onNotice={() => onNotice(R_)} onClick={() => onOpen(R_)} />;
        if (R_.kind !== 'own' || R_.entry.owner_user_id !== user_id) return row;
        return (
            <SwipeRow onDelete={() => onDelete(R_)}
                      onSwipeRight={() => onArchive(R_)} rightLabel="notes.archiving" rightIcon={<ArchiveIcon />}>
                {row}
            </SwipeRow>
        );
    };

    const dayBlock = day => (
        <div key={day}>
            <div className={`row items-start gap-sm py-xs font-sm${day === today ? '' : ' dim'}${onAdd ? ' pointer' : ''}`}
                 onClick={onAdd ? () => onAdd(day) : undefined}>
                <span className="flex-1 min-w-0">{formatWallDate(day, today)}</span>
                {day >= today && <span className="shrink-0 text-right">{dayAwayText(day, today, t)}</span>}
            </div>
            {byDay.has(day)
                ? <DateRowList rows={byDay.get(day)} notes={notes} day={day} className="pl-lg"
                               renderRow={(R_, overlaps) => line(R_, day, overlaps)} />
                : <div className="pl-lg dim font-sm">{t('dates.day_none')}</div>}
        </div>
    );

    // The month as a grid from Sunday, then the picked day under it: today on
    // this month's card; on any other, nothing until a day is tapped.
    const calendar = (month, days) => {
        const lead  = weekdayOf(days[0]);
        const sel   = picked[month] ?? (today.startsWith(month) ? today : null);
        const weeks = calendarWeeks(listed, month, pairs);
        // A week is one grid: each day's button fills its column under every
        // line (it is what a tap lands on); the day numbers, the bars and the
        // overlap warnings are laid over it and let taps through.
        return (<>
            <div className={styles.monthGrid}>
                <div className={styles.week}>
                    {Array.from({ length: 7 }, (_, i) => (
                        <div key={i} className={styles.weekday}>{formatWallWeekday(addDays(days[0], i - lead))}</div>
                    ))}
                </div>
                {weeks.map((W_, w) => (
                    <div key={w} className={styles.week}>
                        {W_.days.map((day, c) => {
                            if (!day) return null;
                            const here = byDay.get(day) ?? [];
                            const label = [formatWallDate(day, today),
                                ...(here.length ? [here.map(R_ => R_.name || t('dates.untitled')).join(', ')] : []),
                                ...(overlapDays.has(day) ? [t('dates.overlap_label')] : [])].join(' · ');
                            return (
                                <button key={day} type="button" className={styles.dayCell}
                                        style={{ gridColumn: c + 1, gridRow: `1 / span ${W_.lanes + 2}` }}
                                        aria-pressed={day === sel}
                                        aria-label={label} title={label}
                                        onClick={() => setPicked(P_ => ({ ...P_, [month]: day }))} />
                            );
                        })}
                        {W_.days.map((day, c) => day && (
                            <span key={`n${day}`} className={styles.dayHead} aria-hidden="true"
                                  style={{ gridColumn: c + 1, gridRow: 1 }}
                                  data-today={day === today || undefined}
                                  data-past={day < today || undefined}
                                  data-picked={day === sel || undefined}>
                                {Number(day.slice(8))}
                            </span>
                        ))}
                        {W_.bars.map(B_ => {
                            const T_ = cellTimes(B_.R_, B_.first, settings);
                            return (
                                <span key={B_.R_.key} className={styles.dayEntry} aria-hidden="true"
                                      style={{ gridColumn: `${B_.c1 + 1} / ${B_.c2 + 2}`, gridRow: B_.lane + 2 }}
                                      data-phase={reminderPhase(B_.R_, now) ?? undefined}
                                      data-cont-start={B_.contStart || undefined}
                                      data-cont-end={B_.contEnd || undefined}>
                                    {T_ && <span className={styles.entryTime}>
                                        {T_.start}{T_.end && <span className={styles.entryEnd}>–{T_.end}</span>}
                                    </span>}
                                    <span className={styles.entryName}>{B_.R_.name || t('dates.untitled')}</span>
                                </span>
                            );
                        })}
                        {W_.marks.map(M_ => (
                            <OverlapMark key={M_.key}
                                         style={{ gridColumn: M_.c + 1, gridRow: `${M_.from + 2} / ${M_.to + 3}` }}>
                                <IssueIcon size={ICON_SIZE_SM} tone="inherit" aria-hidden="true" />
                            </OverlapMark>
                        ))}
                    </div>
                ))}
            </div>
            {sel && dayBlock(sel)}
        </>);
    };

    const monthCard = month => {
        const days = [];
        for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) days.push(d);
        const shown = mode === 'reminders' ? days.filter(d => byDay.has(d)) : days;
        // Each overlapping pair once, in the month their times cross.
        const count = pairs.filter(P_ => P_.days.some(d => d.startsWith(month))).length;
        return (
            <div key={month} className={`card${mode === 'calendar' ? ` ${styles.wideCard}` : ''}`}>
                <div className="section-header">
                    <div className="drawer-section-title font-lg fw-bold dim">
                        {formatWallMonth(`${month}-01`)}
                        {count > 0 && ` · ${count === 1 ? t('dates.overlap_one') : t('dates.overlap_many', { n: count })}`}
                    </div>
                </div>
                {mode === 'calendar' ? calendar(month, days)
                    : shown.length > 0 ? shown.map(dayBlock)
                    : <div className="dim font-sm">{t('dates.month_none')}</div>}
            </div>
        );
    };

    return (
        <main className="card-grid">
            <div className="grid-toolbar">
                <div className="row-actions ml-auto">
                    {DATES_VIEWS.map(({ key, Icon }) => (
                        <button key={key} type="button"
                                className={`btn btn-icon${mode === key ? ' btn-primary' : ''}`}
                                aria-pressed={mode === key}
                                title={t(`dates.view_${key}`)}
                                aria-label={t(`dates.view_${key}`)}
                                onClick={() => onMode(key)}>
                            <Icon />
                        </button>
                    ))}
                </div>
            </div>
            {months.map(monthCard)}
        </main>
    );
}
