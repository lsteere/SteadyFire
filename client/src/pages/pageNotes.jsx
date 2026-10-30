// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageNotes.jsx
// ============================================================================
// Local-first notes & to-do lists. On-device storage is the source of truth;
// the server is a sync + per-card share backend (see utils/notes.js). The cards
// and every change to them come from NotesContext, which Home shares; this page
// owns only its own UI — filters, the archive view, the share and move sheets.
//
//   • Add a text note or a to-do checklist
//   • Long-press a card title to rename it
//   • Card header → Share (owner only)
//   • To-do items: tap the box to check, swipe left to remove

import { useState, useEffect } from 'react';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import { useFilterFlash }     from '../hooks/useFilterFlash.js';
import { COMMANDS } from '../../../shared/Shared.js';
import { filterCards, NOTE_FILTERS, fetchArchived } from '../utils/notes.js';
import { loadFilters, saveFilters } from '../utils/localPrefs.js';
import Page          from '../parts/page.jsx';
import Sheet, { CLEAR_FILTERS_VALUE, clearFiltersOption, newItemOption } from '../parts/sheet.jsx';
import FilterButton  from '../parts/buttonFilter.jsx';
import { useNotes }  from '../context/NotesContext.jsx';
import { useUser }   from '../context/UserContext.js';
import NoteCard      from '../cards/cardNote.jsx';
import HighPriorityCard, { HP_COLLAPSE_KEY } from '../cards/cardHighPriority.jsx';
import { ArchivedCard, ArchivedItemCard }    from '../cards/cardArchived.jsx';
import { AddIcon, SortIcon } from '../utils/Icons.jsx';
import styles        from './pageNotes.module.css';
import { useT }      from '../context/I18nContext.jsx';

// localStorage key for the header filters (see utils/localPrefs.js).
const _NOTES_FILTERS_KEY   = 'auto_notes_filters';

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
    const nameOf = e => (e.kind === 'card' ? e.card.title : e.item.card_title) || '';
    const dateOf = e => (e.kind === 'card' ? e.card.archived_at : e.item.archived_at) || 0;
    return entries.sort((a, b) => sortBy === 'name'
        ? nameOf(a).localeCompare(nameOf(b))
        : dateOf(b) - dateOf(a));
}

// ── NotesPage ─────────────────────────────────────────────────────────────────

// Sentinel target for the "move item" picker: create a fresh to-do list and drop
// the item into it (routed in handleMoveSelect, distinct from a real card_id).
const MOVE_TO_NEW_LIST = '__new_list__';

export default function NotesPage({ open, send, connected, user, onClose, showToast, favorites, onToggleFavorite }) {
    const { t, tError } = useT();
    const user_id = user?.user_id;
    const notes = useNotes();
    const { cards, visible, highPriority, collapsed, toggleCollapsed,
            patchCard, patchItem, patchItems, toggleItemField } = notes;
    const { settings, updateSetting } = useUser();
    const [users, setUsers] = useState([]);
    // Current working set vs. the server-paged archive history (a distinct view,
    // not a filter — different data source).
    const [view, setView] = useState('current');          // 'current' | 'archived'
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
    const [filters, setFilters] = useState(() => loadFilters(_NOTES_FILTERS_KEY)
        .filter(v => NOTE_FILTERS.some(o => o.value === v)));

    // Flash the filter icon on open when persisted filters are already active.
    const filterFlashing = useFilterFlash(open, filters.length > 0);

    const [typeSheetOpen,   setTypeSheetOpen]   = useState(false);
    const [filterSheetOpen, setFilterSheetOpen] = useState(false);
    const [shareCardId,    setShareCardId]    = useState(null);
    const [shareValues,    setShareValues]    = useState([]);
    // The to-do item awaiting a move: { card_id, item }. Opens the target picker.
    const [moveTarget,     setMoveTarget]     = useState(null);
    // id (card_id or item_id) of a just-created note/item that should grab focus.
    const [focusId,        setFocusId]        = useState(null);

    // Whole-card drag-reorder across the 2D card grid. Reorders the visible list
    // and renumbers `sort` (the field visibleCards orders by, which syncs).
    const cardDnd = useDragReorder('note-card', (from, to) => notes.reorderCards(visible, from, to));

    // Archived history lives on the server (pulled on demand for the toggle).
    async function loadArchived() {
        if (!connected || !user_id) { setArchivedError(true); return; }
        setArchivedLoading(true);
        setArchivedError(false);
        try {
            const [cards, itemsRes] = await Promise.all([
                fetchArchived(send, user_id),
                send(COMMANDS.NOTE_GET_ARCHIVED_ITEMS, { user_id }),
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
        notes.sync();
        send(COMMANDS.USER_GET_ALL).then(r => setUsers(r.users || [])).catch(() => {});
    }, [open, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    // Pull the archive whenever the Archived view is shown (fresh each switch).
    useEffect(() => {
        if (open && view === 'archived') loadArchived();
    }, [open, view, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    function addCard(type) {
        setFocusId(notes.addCard(type).card_id);
    }

    // Route a target pick from the move sheet, then dismiss it. A fresh list
    // grabs focus so the user can name it right away.
    function handleMoveSelect(value) {
        if (moveTarget) {
            const newCard = notes.moveItem(moveTarget.card_id, moveTarget.item.item_id,
                                           value === MOVE_TO_NEW_LIST ? null : value);
            if (newCard) setFocusId(newCard.card_id);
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
            saveFilters(_NOTES_FILTERS_KEY, next);
            return next;
        });
    }

    // Clear all active header filters (shown as an action row when any are set).
    function clearFilters() {
        setFilters([]);
        saveFilters(_NOTES_FILTERS_KEY, []);
        setFilterSheetOpen(false);
    }

    // ── Archive view ──────────────────────────────────────────────────────────
    // Deletes and archives commit directly (no confirm): the slide's cancel
    // window (SwipeRow) already gives a recovery chance.

    function unarchive(card) {
        notes.restoreCard(card);
        setArchived(prev => prev.filter(c => c.card_id !== card.card_id));
    }

    async function unarchiveItem(item) {
        try {
            await send(COMMANDS.NOTE_UNARCHIVE_ITEM, { item_id: item.item_id });
            setArchivedItems(prev => prev.filter(i => i.item_id !== item.item_id));
            notes.sync();   // pull it back into its active card
        } catch { /* ignore */ }
    }

    // Delete from the archive, for good — after the slide's cancel window, like
    // every other delete on this page. The server does it: archived cards and
    // items sit outside the sync window.
    async function deleteArchivedCard(card) {
        try {
            await send(COMMANDS.NOTE_DELETE_ARCHIVED, { card_id: card.card_id });
            setArchived(prev => prev.filter(c => c.card_id !== card.card_id));
        } catch (err) {
            showToast?.(tError(err));
        }
    }
    async function deleteArchivedItem(item) {
        try {
            await send(COMMANDS.NOTE_DELETE_ARCHIVED_ITEM, { item_id: item.item_id });
            setArchivedItems(prev => prev.filter(i => i.item_id !== item.item_id));
        } catch (err) {
            showToast?.(tError(err));
        }
    }

    // ── Share picker ──────────────────────────────────────────────────────────

    function openShare(card) {
        setShareCardId(card.card_id);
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
        patchCard(shareCardId, { shared_with });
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

    const shown = filterCards(cards, user_id, filters);
    // Eligible move targets: every visible to-do list except the item's own card
    // (owned or shared — recipients can already edit shared to-do lists' items).
    const moveTargets = moveTarget
        ? visible.filter(c => c.type === 'todo' && c.card_id !== moveTarget.card_id)
        : [];
    // Drag-reorder maps rendered indices onto the stored arrays, which only holds
    // when the rendered list mirrors the unfiltered order — so disable it filtered.
    const filtersActive = filters.length > 0;

    return (
        <Page
            open={open}
            title={t('nav.notes')}
            onClose={onClose}
            onAdd={view === 'current' ? () => setTypeSheetOpen(true) : undefined}
        >
            <div className="tab-bar">
                <button
                    className={`tab${view === 'current' ? ' tab-active' : ''}`}
                    onClick={() => setView('current')}
                >{t('notes.tab_current')}</button>
                <button
                    className={`tab${view === 'archived' ? ' tab-active' : ''}`}
                    onClick={() => setView('archived')}
                >{t('notes.tab_archived')}</button>
                <div className="row-actions ml-auto px-md">
                    {view === 'current' ? (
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
            </div>

            {view === 'archived' ? (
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
                                ? <ArchivedCard key={`c-${entry.card.card_id}`} card={entry.card}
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
                        entries={highPriority}
                        onItem={patchItem}
                        onItemStar={(card_id, item_id) => toggleItemField(card_id, item_id, 'high_priority')}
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
                        key={card.card_id}
                        card={card}
                        index={index}
                        cardDnd={cardDnd}
                        canReorderCards={!filtersActive && shown.length > 1}
                        reorderEnabled={!filtersActive}
                        isOwner={card.owner_user_id === user_id}
                        onTitle={title => patchCard(card.card_id, { title })}
                        onBody={body => patchCard(card.card_id, { body })}
                        onAddItem={() => {
                            // A collapsed card hides its body, so the new item would never
                            // mount to receive focus — expand it first, then add + focus.
                            if (collapsed[card.card_id]) toggleCollapsed(card.card_id);
                            setFocusId(notes.addItem(card.card_id).item_id);
                        }}
                        onMarkAllComplete={() => patchItems(card.card_id, items =>
                            items.map(it => ({ ...it, done: 1, high_priority: 0 })))}
                        onItem={(item_id, patch) => patchItem(card.card_id, item_id, patch)}
                        onRemoveItems={ids => notes.deleteItems(card.card_id, ids)}
                        onArchiveItems={ids => notes.archiveItems(card.card_id, ids)}
                        onBlockedArchiveItem={() => showToast?.(t('notes.item_archive_blocked'))}
                        onReorderItems={(from, to) => notes.reorderItems(card.card_id, from, to)}
                        onMoveItem={item => setMoveTarget({ card_id: card.card_id, item })}
                        onShare={() => openShare(card)}
                        onDelete={() => notes.deleteCard(card.card_id)}
                        onArchive={() => notes.archiveCardById(card.card_id)}
                        favorites={favorites}
                        onToggleFavorite={onToggleFavorite}
                        onItemStar={item_id => toggleItemField(card.card_id, item_id, 'high_priority')}
                        onBlockedDelete={() => showToast?.(t('notes.card_delete_blocked'))}
                        collapsed={!!collapsed[card.card_id]}
                        onToggleCollapsed={() => toggleCollapsed(card.card_id)}
                        focusId={focusId}
                        clearFocus={() => setFocusId(null)}
                    />
                ))}
            </main>
            </>)}

            {/* New-note type chooser */}
            <Sheet
                open={typeSheetOpen}
                title={t('fab.new_note')}
                options={[
                    { value: 'text', label: t('notes.type_text'), action: true },
                    { value: 'todo', label: t('notes.type_todo'), action: true },
                ]}
                onSelect={type => { addCard(type); setTypeSheetOpen(false); }}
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
                    ...moveTargets.map(c => ({ value: c.card_id, label: c.title || t('notes.untitled') })),
                ]}
                onSelect={handleMoveSelect}
                onClose={() => setMoveTarget(null)}
            />
        </Page>
    );
}
