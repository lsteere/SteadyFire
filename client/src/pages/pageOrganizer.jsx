// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageOrganizer.jsx
// ============================================================================
// Local-first notes & to-do lists. On-device storage is the source of truth;
// the server is a sync + per-card share backend (see utils/organizer.js). The cards
// and every change to them come from OrganizerContext, which Home shares; this page
// owns only its own UI — filters, the archive view, the share and move sheets.
//
//   • Add a text note or a to-do checklist
//   • Long-press a card title to rename it
//   • Card header → Share (owner only)
//   • To-do items: tap the box to check, swipe left to remove

import { useState, useEffect, useMemo } from 'react';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import { useFilterFlash }     from '../hooks/useFilterFlash.js';
import { COMMANDS } from '../../../shared/Shared.js';
import { filterEntries, NOTE_FILTERS, fetchArchived, ORGANIZER_FILTERS_KEY } from '../utils/organizer.js';
import { loadFilters, saveFilters } from '../utils/localPrefs.js';
import Page          from '../parts/page.jsx';
import Sheet, { CLEAR_FILTERS_VALUE, clearFiltersOption, newItemOption } from '../parts/sheet.jsx';
import FilterButton  from '../parts/buttonFilter.jsx';
import BarTabs       from '../parts/barTabs.jsx';
import { useOrganizer }  from '../context/OrganizerContext.jsx';
import { useUser }   from '../context/UserContext.js';
import NoteCard      from '../cards/cardNote.jsx';
import HighPriorityCard, { HP_COLLAPSE_KEY } from '../cards/cardHighPriority.jsx';
import { ArchivedCard, ArchivedItemCard }    from '../cards/cardArchived.jsx';
import { AddIcon, SortIcon, ArchiveIcon } from '../utils/Icons.jsx';
import { useFeature }    from '../hooks/useFeature.js';
import SwipeRow          from '../parts/rowSwipe.jsx';
import DateRow           from '../parts/rowDate.jsx';
import DateSheet         from '../parts/sheetDate.jsx';
import { dateRows, byOccurrence, inProgress } from '../utils/dates.js';
import { houseToday, formatWallMonth } from '../utils/display.js';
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
    const today    = houseToday(settings);
    const dateList = useMemo(() => dateRows({
        dates: organizer.dates, dateNotices: organizer.dateNotices, user_id, today,
    }), [organizer.dates, organizer.dateNotices, user_id, today]);
    const showDatesTab = datesOn || dateList.length > 0;
    // The date being added ({ entry: null }) or changed ({ entry }), or null.
    const [dateSheet,  setDateSheet]  = useState(null);

    // Opened from a Coming Up line: that date's sheet — once. A house date has
    // none here: which ones show is chosen only in Settings › Preferences.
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

    // Archived history lives on the server (pulled on demand for the toggle).
    async function loadArchived() {
        if (!connected || !user_id) { setArchivedError(true); return; }
        setArchivedLoading(true);
        setArchivedError(false);
        try {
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
        setShareValues(
            card.shared_with === 'all' ? ['all']
            : Array.isArray(card.shared_with) ? [...card.shared_with]
            : []
        );
    }
    function toggleShareValue(value) {
        setShareValues(prev => {
            if (value === 'all') return prev.includes('all') ? [] : ['all'];
            const base = prev.filter(v => v !== 'all');
            return base.includes(value) ? base.filter(v => v !== value) : [...base, value];
        });
    }
    function commitShare() {
        const shared_with = shareValues.includes('all') ? 'all'
            : shareValues.length ? shareValues
            : null;
        patchEntry(shareCardId, { shared_with });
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
                    {view === 'dates' ? null : view === 'current' ? (
                        <FilterButton
                            count={filters.length}
                            flashing={filterFlashing}
                            title={t('notes.filter')}
                            onClick={() => setFilterSheetOpen(true)}
                        />
                    ) : (
                        <button
                            className="drawer-toggle"
                            onClick={() => setArchiveSortOpen(true)}
                            title={t('notes.sort')}
                        >
                            <SortIcon />{` = ${t(`notes.sort_${archiveSort === 'name' ? 'card_name' : 'archive_date'}`)}`}
                        </button>
                    )}
                </div>
            </BarTabs>

            {view === 'dates' ? (
                <DatesList rows={dateList} today={today} user_id={user_id} datesOn={datesOn}
                    onOpen={R_ => R_.kind === 'house' ? showToast?.(t('dates.house_in_settings')) : setDateSheet({ entry: R_.entry })}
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
                isOwner={!dateSheet?.entry || dateSheet.entry.owner_user_id === user_id}
                myNotice={dateSheet?.entry
                    ? organizer.dateNotices.notices.find(N_ => N_.subject_cid === dateSheet.entry.entry_id)?.notice_days
                    : undefined}
                defaultNotice={settings?.default_notice_days}
                today={today}
                onCreate={fields => organizer.addEntry('date', fields)}
                onChange={fields => patchEntry(dateSheet.entry.entry_id, fields)}
                onMyNotice={n => organizer.setDateNotice(dateSheet.entry.entry_id, n)}
                onShare={() => openShare(dateSheet.entry)}
                onClose={() => setDateSheet(null)}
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
                onSelect={toggleShareValue}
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
// The Dates tab: every date this person sees, at its current or next
// occurrence — under way first, then month by month — and one-time dates that
// have ended under Past (D11: kept until someone archives them). A date is a
// line, never a card (D1). Your own dates slide like a card does: left
// deletes, right archives; a date shared with you, or a house date, does not.
function DatesList({ rows, today, user_id, datesOn, onOpen, onDelete, onArchive }) {
    const { t } = useT();
    const upcoming = rows.filter(R_ => R_.occ).sort(byOccurrence);
    const now      = upcoming.filter(R_ => inProgress(R_, today));
    const later    = upcoming.filter(R_ => !inProgress(R_, today));
    const past     = rows.filter(R_ => !R_.occ && R_.kind !== 'house')
        .sort((a, b) => (b.entry.end_date ?? b.entry.start_date).localeCompare(a.entry.end_date ?? a.entry.start_date));

    const months = [];
    for (const R_ of later) {
        const label = formatWallMonth(R_.occ.start);
        let M_ = months.find(m => m.label === label);
        if (!M_) { M_ = { label, rows: [] }; months.push(M_); }
        M_.rows.push(R_);
    }

    if (rows.length === 0) {
        return (
            <main className="card-grid">
                <div className="empty-state">
                    <h2>{t('dates.none')}</h2>
                    {datesOn && <p>{t('notes.empty_hint_1')}<AddIcon />{t('dates.empty_hint_2')}</p>}
                    {datesOn && <p>{t('dates.house_in_settings')}</p>}
                </div>
            </main>
        );
    }

    const line = R_ => {
        const row = <DateRow row={R_} today={today} onClick={() => onOpen(R_)} />;
        if (R_.kind !== 'own' || R_.entry.owner_user_id !== user_id) return <div key={R_.key}>{row}</div>;
        return (
            <SwipeRow key={R_.key} onDelete={() => onDelete(R_)}
                      onSwipeRight={() => onArchive(R_)} rightLabel="notes.archiving" rightIcon={<ArchiveIcon />}>
                {row}
            </SwipeRow>
        );
    };
    const section = (key, title, list) => list.length > 0 && (
        <div key={key} className="card">
            <div className="drawer-section-title font-lg fw-bold dim">{title}</div>
            {list.map(line)}
        </div>
    );

    return (
        <main className="card-grid">
            {section('now', t('dates.now'), now)}
            {months.map(M_ => section(M_.label, M_.label, M_.rows))}
            {section('past', t('dates.past'), past)}
        </main>
    );
}
