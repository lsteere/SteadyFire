// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageNotes.jsx
// ============================================================================
// Local-first notes & to-do lists. On-device storage is the source of truth;
// the server is a sync + per-card share backend (see utils/notes.js).
//
//   • Add a text note or a to-do checklist
//   • Long-press a card title to rename it
//   • Card header → Share (owner only); text notes also get Flag for AI
//   • To-do items: tap the box to check, flag for AI, swipe left to remove
//
// AI loop: `flagged` is user-owned and syncs to the server so the notes agent can
// read flagged cards/items (note.getFlagged). The conversation with the agent
// lives in the chat window at the top of the page (NotesChat) — a server-backed
// append-only thread. Posting a message wakes the agent.

import { useState, useEffect, useRef } from 'react';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import { useFilterFlash }     from '../hooks/useFilterFlash.js';
import { COMMANDS, userCan, CAP } from '../../../shared/Shared.js';
import { noteTextLocked } from '../../../shared/Notes.js';
import {
    loadCards, saveCards, syncNotes, visibleCards, filterCards, flaggedCount, makeCard, makeItem, now,
    NOTE_FILTERS, archiveCard, unarchiveCard, fetchArchived, hydrateCards,
} from '../utils/notes.js';
import { loadCollapsed, saveCollapsed, loadFilters, saveFilters } from '../utils/localPrefs.js';
import Page          from '../parts/page.jsx';
import BottomSheet, { CLEAR_FILTERS_VALUE, clearFiltersOption, newItemOption } from '../parts/bottomSheet.jsx';
import FilterButton  from '../parts/filterButton.jsx';
import NotesChat     from '../parts/notesChat.jsx';
import { useSubscribeNotesEvents } from '../context/NotesEventsContext.js';
import NoteCard      from '../cards/cardNote.jsx';
import HighPriorityCard, { HP_COLLAPSE_KEY } from '../cards/cardHighPriority.jsx';
import { ArchivedCard, ArchivedItemCard }    from '../cards/cardArchived.jsx';
import { AddIcon, SortIcon } from '../utils/Icons.jsx';
import styles        from './pageNotes.module.css';
import { useT }      from '../context/I18nContext.jsx';

// localStorage keys for the notes view preferences (see utils/localPrefs.js).
const _NOTES_COLLAPSED_KEY = 'auto_notes_collapsed';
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

export default function NotesPage({ open, send, connected, user, aiAgent = false, onClose, showToast }) {
    const { t } = useT();
    const user_id = user?.user_id;
    // The AI surface — the chat card, the per-note flag icons, the "Flagged for
    // AI only" filter — needs BOTH permission and a reason to exist.
    //
    //   dev.tools  who is allowed to talk to an agent
    //   aiAgent    whether there is an agent to talk to (an 'ai' account holding
    //              a live session token — see UserService.hasActiveAiAgent)
    //
    // ★ The second half is the one that was missing. Every install shipped a
    // seeded 'Claude Code' account and every first account was made `dev`, so a
    // brand-new user opened Notes to a chat window wired to nothing and flag
    // icons that fed an agent that would never read them. Permission alone was
    // never the right question: flagging a note FOR an agent is meaningless
    // without the agent, and that is true of a developer's box too.
    const showAi = userCan(user, CAP.DEV_TOOLS) && aiAgent;
    // Whether this person may change what the AI reads on a flagged card.
    const canEditFlagged = userCan(user, CAP.DEV_TOOLS);

    const [cards, setCards] = useState(() => loadCards());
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
    // Local-only UI preference: which cards are collapsed (body hidden).
    const [collapsed, setCollapsed] = useState(() => loadCollapsed(_NOTES_COLLAPSED_KEY));
    // Local-only UI preference: active header filters (persisted, see localPrefs).
    const [filters, setFilters] = useState(() => loadFilters(_NOTES_FILTERS_KEY));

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

    const syncTimer = useRef(null);

    // Whole-card drag-reorder across the 2D card grid. Reorders the visible list
    // and renumbers `sort` (the field visibleCards orders by, which syncs).
    const cardDnd = useDragReorder('note-card', (from, to) => reorderCards(from, to));

    // ── Sync ────────────────────────────────────────────────────────────────
    // Debounced after edits; immediate on open / reconnect. Degrades to pure
    // localStorage if the server is unreachable (or doesn't yet support notes).

    async function runSync() {
        if (!connected || !user_id) return;
        try {
            setCards(await syncNotes(send, user_id));
        } catch { /* stay local */ }
    }
    function scheduleSync() {
        if (!connected || !user_id) return;
        clearTimeout(syncTimer.current);
        syncTimer.current = setTimeout(runSync, 1200);
    }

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

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        // Hydrate the on-device cache first (works offline); then sync if online.
        hydrateCards().then(loaded => {
            if (cancelled) return;
            setCards(loaded);
            if (connected) {
                runSync();
                send(COMMANDS.USER_GET_ALL).then(r => setUsers(r.users || [])).catch(() => {});
            }
        });
        return () => { cancelled = true; };
    }, [open, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    // Pull the archive whenever the Archived view is shown (fresh each switch).
    useEffect(() => {
        if (open && view === 'archived') loadArchived();
    }, [open, view, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => () => clearTimeout(syncTimer.current), []);

    // Live re-sync when the server reports a card changed (e.g. the AI created
    // one). Reuses the notes event channel; ignores chat-message payloads.
    useSubscribeNotesEvents((data) => {
        if (!data?.notes_changed || !open) return;
        if (data.owner_user_id && user_id && data.owner_user_id !== user_id) return;
        runSync();
    });

    // ── Mutations (localStorage is source of truth) ───────────────────────────

    function commit(updater) {
        setCards(prev => {
            const next = updater(prev);
            saveCards(next);
            return next;
        });
        scheduleSync();
    }

    function patchCard(card_id, patch) {
        commit(prev => prev.map(c =>
            c.card_id === card_id ? { ...c, ...patch, updated_at: now(), dirty: 1 } : c
        ));
    }

    function patchItems(card_id, itemUpdater) {
        commit(prev => prev.map(c =>
            c.card_id === card_id
                ? { ...c, items: itemUpdater(c.items || []), updated_at: now(), dirty: 1 }
                : c
        ));
    }

    // Single-item helpers, shared by a to-do card and the High Priority card so
    // both routes mutate items the same way (no duplicated map/spread logic).
    function patchItem(card_id, item_id, patch) {
        patchItems(card_id, items => items.map(it => it.item_id === item_id ? { ...it, ...patch } : it));
    }
    function toggleItemField(card_id, item_id, field) {
        patchItems(card_id, items => items.map(it => it.item_id === item_id ? { ...it, [field]: it[field] ? 0 : 1 } : it));
    }

    function addCard(type) {
        const maxSort = cards.reduce((m, c) => Math.max(m, c.sort ?? 0), 0);
        const card = makeCard(type, user_id, maxSort + 1);
        commit(prev => [...prev, card]);
        setFocusId(card.card_id);
    }

    // Drag-reorder whole cards: move the dragged card within the visible order,
    // then renumber every visible card's `sort` 1..N (bumping only those whose
    // position actually changed so unrelated cards aren't needlessly re-synced).
    function reorderCards(from, to) {
        const ordered = [...visible];
        const [moved] = ordered.splice(from, 1);
        ordered.splice(to, 0, moved);
        const sortById = new Map(ordered.map((c, i) => [c.card_id, i + 1]));
        commit(prev => prev.map(c => {
            const next = sortById.get(c.card_id);
            return next == null || next === c.sort
                ? c
                : { ...c, sort: next, updated_at: now(), dirty: 1 };
        }));
    }

    // Drag-reorder to-do items within one card (array order is the item order).
    function reorderItems(card_id, from, to) {
        patchItems(card_id, items => {
            const arr = [...items];
            const [moved] = arr.splice(from, 1);
            arr.splice(to, 0, moved);
            return arr;
        });
    }

    // Move a to-do item to another card: splice it out of the source and append
    // to the target, marking both dirty so the change syncs (each card is its own
    // sync unit). The item — with its done/flagged/priority state — is looked up
    // fresh from `prev` so a concurrent text edit isn't clobbered. `to_card_id`
    // may be MOVE_TO_NEW_LIST, which drops the item into a brand-new to-do list.
    function moveItem(from_card_id, item_id, to_card_id) {
        if (to_card_id === from_card_id) return;
        const newCard = to_card_id === MOVE_TO_NEW_LIST
            ? makeCard('todo', user_id, cards.reduce((m, c) => Math.max(m, c.sort ?? 0), 0) + 1)
            : null;
        commit(prev => {
            const src = prev.find(c => c.card_id === from_card_id);
            const moving = (src?.items || []).find(it => it.item_id === item_id);
            if (!moving) return prev;
            const dropped = prev.map(c => c.card_id === from_card_id
                ? { ...c, items: (c.items || []).filter(it => it.item_id !== item_id), updated_at: now(), dirty: 1 }
                : c);
            if (newCard) return [...dropped, { ...newCard, items: [moving] }];
            return dropped.map(c => c.card_id === to_card_id
                ? { ...c, items: [...(c.items || []), moving], updated_at: now(), dirty: 1 }
                : c);
        });
        // Focus a freshly created list so the user can name it right away.
        if (newCard) setFocusId(newCard.card_id);
    }

    // Route a target pick from the move sheet, then dismiss it.
    function handleMoveSelect(value) {
        if (moveTarget) moveItem(moveTarget.card_id, moveTarget.item.item_id, value);
        setMoveTarget(null);
    }

    // Collapse/expand a whole card's body (text note or to-do list). Local UI
    // preference only — card content is untouched. Map stores only collapsed cards.
    function toggleCollapsed(card_id) {
        setCollapsed(prev => {
            const next = { ...prev };
            if (next[card_id]) delete next[card_id]; else next[card_id] = true;
            saveCollapsed(_NOTES_COLLAPSED_KEY, next);
            return next;
        });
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

    // ── Delete (card or item) ─────────────────────────────────────────────────
    // No confirm dialog: the swipe-to-delete grace window (UndoOverlay) already
    // gives a recovery chance, so deletes commit directly.

    function deleteCard(card_id) {
        patchCard(card_id, { deleted: 1 });
    }
    // Takes a LIST: sliding a completed row deletes every completed row, so one
    // gesture is one commit rather than N.
    function deleteItems(card_id, item_ids) {
        patchItems(card_id, items => items.filter(it => !item_ids.includes(it.item_id)));
    }

    // ── Archive (card) — non-destructive; reversible via un-archive ───────────
    // Archiving stamps archived/_at/_by and bumps updated_at; the card leaves the
    // working set on the next sync and lives in the server archive. Un-archiving
    // brings it back into the working set through the normal sync.

    function archiveCardById(card_id) {
        commit(prev => prev.map(c => c.card_id === card_id ? archiveCard(c, user_id) : c));
    }

    function unarchive(card) {
        const restored = unarchiveCard(card);
        commit(prev => [...prev.filter(c => c.card_id !== restored.card_id), restored]);
        setArchived(prev => prev.filter(c => c.card_id !== card.card_id));
    }

    // Archive to-do items — works offline. Drop them from the active list and tag
    // their ids in `archive_item_ids`, which rides the next sync; the server
    // archives those ids (keeping them in history) before pruning removed rows.
    // Takes a LIST for the same reason deleteItems does.
    function archiveItems(card_id, item_ids) {
        commit(prev => prev.map(c =>
            c.card_id === card_id
                ? {
                    ...c,
                    items:            (c.items || []).filter(it => !item_ids.includes(it.item_id)),
                    archive_item_ids: [...(c.archive_item_ids || []), ...item_ids],
                    updated_at:       now(),
                    dirty:            1,
                }
                : c
        ));
    }

    async function unarchiveItem(item) {
        try {
            await send(COMMANDS.NOTE_UNARCHIVE_ITEM, { item_id: item.item_id });
            setArchivedItems(prev => prev.filter(i => i.item_id !== item.item_id));
            runSync();   // pull it back into its active card
        } catch { /* ignore */ }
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

    const visible = visibleCards(cards, user_id);
    const shown = filterCards(cards, user_id, filters);
    const flagCount = flaggedCount(cards, user_id);
    // High-priority pickup list: every starred, not-yet-done item across the
    // user's visible to-do cards (independent of the header filters). Each entry
    // remembers its source card so edits route back to it.
    const highPriority = visible
        .filter(c => c.type === 'todo')
        .flatMap(c => (c.items || [])
            .filter(it => it.high_priority && !it.done)
            .map(item => ({ card: c, item })));
    // Eligible move targets: every visible to-do list except the item's own card
    // (owned or shared — recipients can already edit shared to-do lists' items),
    // and none flagged for the AI that this person may not change.
    const moveTargets = moveTarget
        ? visible.filter(c => c.type === 'todo' && c.card_id !== moveTarget.card_id
                           && !noteTextLocked(c, canEditFlagged))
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
            {showAi && <NotesChat send={send} connected={connected} user={user} flagCount={flagCount} />}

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
                                ? <ArchivedCard key={`c-${entry.card.card_id}`} card={entry.card} onUnarchive={() => unarchive(entry.card)} />
                                : <ArchivedItemCard key={`i-${entry.item.item_id}`} item={entry.item} onUnarchive={() => unarchiveItem(entry.item)} />
                        ))}
                        <BottomSheet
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
                        canFlag={showAi}
                        canEditFlagged={canEditFlagged}
                        onItem={patchItem}
                        onItemFlag={(card_id, item_id) => toggleItemField(card_id, item_id, 'flagged')}
                        onItemStar={(card_id, item_id) => toggleItemField(card_id, item_id, 'high_priority')}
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
                        canFlag={showAi}
                        locked={noteTextLocked(card, canEditFlagged)}
                        isOwner={card.owner_user_id === user_id}
                        onTitle={title => patchCard(card.card_id, { title })}
                        onBody={body => patchCard(card.card_id, { body })}
                        onAddItem={() => {
                            // A collapsed card hides its body, so the new item would never
                            // mount to receive focus — expand it first, then add + focus.
                            if (collapsed[card.card_id]) toggleCollapsed(card.card_id);
                            const item = makeItem();
                            patchItems(card.card_id, items => [...items, item]);
                            setFocusId(item.item_id);
                        }}
                        onMarkAllComplete={() => patchItems(card.card_id, items =>
                            items.map(it => ({ ...it, done: 1, flagged: 0, high_priority: 0 })))}
                        onItem={(item_id, patch) => patchItem(card.card_id, item_id, patch)}
                        onRemoveItems={ids => deleteItems(card.card_id, ids)}
                        onArchiveItems={ids => archiveItems(card.card_id, ids)}
                        onBlockedArchiveItem={() => showToast?.(t('notes.item_archive_blocked'))}
                        onReorderItems={(from, to) => reorderItems(card.card_id, from, to)}
                        onMoveItem={item => setMoveTarget({ card_id: card.card_id, item })}
                        onShare={() => openShare(card)}
                        onDelete={() => deleteCard(card.card_id)}
                        onArchive={() => archiveCardById(card.card_id)}
                        onFlag={() => patchCard(card.card_id, { flagged: card.flagged ? 0 : 1 })}
                        onItemFlag={item_id => toggleItemField(card.card_id, item_id, 'flagged')}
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
            <BottomSheet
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
            <BottomSheet
                open={filterSheetOpen}
                title={t('notes.filter')}
                multiSelect
                showCancel={false}
                options={[
                    ...clearFiltersOption(filters.length),
                    ...(showAi ? NOTE_FILTERS : NOTE_FILTERS.filter(o => o.value !== 'flaggedOnly')),
                ]}
                values={filters}
                onSelect={v => v === CLEAR_FILTERS_VALUE ? clearFilters() : toggleFilter(v)}
                onClose={() => setFilterSheetOpen(false)}
            />

            {/* Per-card share picker */}
            <BottomSheet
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
            <BottomSheet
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
