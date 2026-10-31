// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// NotesContext.jsx
// ============================================================================
// The ONE working set of notes for the whole client, and every way to change
// it. The Organizer page, Home (favourited cards + High Priority) and the quick
// capture button all read and write through here, so a check-off on Home is the
// same mutation as one on the Organizer page and every surface sees it at once.
// Before this, each kept its own copy over the shared on-device cache and only
// noticed the others' writes on its next sync.
//
// On-device storage stays the source of truth (utils/notes.js); this layer
// hydrates it once, keeps it in React state, and syncs — debounced after an
// edit, immediately on reconnect and on NOTES_CHANGED.
//
// What is page UI stays on the page: filters, the share and move sheets, which
// card or item grabs focus. The collapse map is here because Home and the Notes
// page draw the same cards and a card folded in one should be folded in both.
//
// Usage:
//   Provider — <NotesProvider send={send} connected={connected}> inside
//              UserContext and NotesEventsContext (it reads both)
//   Consumer — const notes = useNotes()

import { createContext, useContext, useState, useEffect, useRef, useMemo } from 'react';
import { useUser } from './UserContext.js';
import { useSubscribeNotesEvents } from './NotesEventsContext.js';
import {
    loadCards, saveCards, syncNotes, visibleCards, highPriorityEntries,
    makeCard, makeItem, now, archiveCard, unarchiveCard, hydrateCards,
} from '../utils/notes.js';
import { loadCollapsed, saveCollapsed } from '../utils/localPrefs.js';

// localStorage key for the collapse map (see utils/localPrefs.js).
const _NOTES_COLLAPSED_KEY = 'auto_notes_collapsed';

const NotesContext = createContext(null);

export function useNotes() {
    return useContext(NotesContext);
}

export function NotesProvider({ send, connected, children }) {
    const { user } = useUser() ?? {};
    const user_id = user?.user_id;

    const [cards,     setCards]     = useState(() => loadCards());
    const [collapsed, setCollapsed] = useState(() => loadCollapsed(_NOTES_COLLAPSED_KEY));
    // A write before hydration would replace the stored set with an empty one.
    const hydratedRef = useRef(false);
    const syncTimer   = useRef(null);

    // ── Sync ────────────────────────────────────────────────────────────────
    // Degrades to on-device only when the server is unreachable.

    async function sync() {
        if (!connected || !user_id || !hydratedRef.current) return;
        try {
            setCards(await syncNotes(send, user_id));
        } catch { /* stay local */ }
    }
    function scheduleSync() {
        if (!connected || !user_id) return;
        clearTimeout(syncTimer.current);
        syncTimer.current = setTimeout(sync, 1200);
    }

    // Hydrate the on-device cache once (works offline), then sync whenever the
    // connection or the signed-in user changes.
    useEffect(() => {
        let cancelled = false;
        hydrateCards().then(loaded => {
            if (cancelled) return;
            hydratedRef.current = true;
            setCards(loaded);
            sync();
        });
        return () => { cancelled = true; };
    }, [connected, user_id]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => () => clearTimeout(syncTimer.current), []);

    // Live re-sync when the server reports a card changed.
    useSubscribeNotesEvents((data) => {
        if (data?.owner_user_id && user_id && data.owner_user_id !== user_id) return;
        sync();
    });

    // ── Mutations (on-device storage is the source of truth) ─────────────────

    function commit(updater) {
        if (!hydratedRef.current) return;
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
    // both routes mutate items the same way.
    function patchItem(card_id, item_id, patch) {
        patchItems(card_id, items => items.map(it => it.item_id === item_id ? { ...it, ...patch } : it));
    }
    function toggleItemField(card_id, item_id, field) {
        patchItems(card_id, items => items.map(it => it.item_id === item_id ? { ...it, [field]: it[field] ? 0 : 1 } : it));
    }

    // A new card goes after every other. `fields` overrides the factory's
    // defaults (quick capture's typed title and body). Returns the card so the
    // caller can focus it.
    function _nextSort() {
        return loadCards().reduce((m, c) => Math.max(m, c.sort ?? 0), 0) + 1;
    }
    function addCard(type, fields = {}) {
        const card = { ...makeCard(type, user_id, _nextSort()), ...fields };
        commit(prev => [...prev, card]);
        return card;
    }

    // Append an item to a to-do card. Returns it so the caller can focus it.
    function addItem(card_id, text = '') {
        const item = makeItem(text);
        patchItems(card_id, items => [...items, item]);
        return item;
    }

    // Drag-reorder whole cards: move the dragged card within `ordered` (the list
    // the caller is drawing), then renumber those cards' `sort` 1..N — bumping
    // only those whose position actually changed, so unrelated cards are not
    // needlessly re-synced.
    function reorderCards(ordered, from, to) {
        const next = [...ordered];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        const sortById = new Map(next.map((c, i) => [c.card_id, i + 1]));
        commit(prev => prev.map(c => {
            const sort = sortById.get(c.card_id);
            return sort == null || sort === c.sort
                ? c
                : { ...c, sort, updated_at: now(), dirty: 1 };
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
    // sync unit). The item — with its done/priority state — is looked up fresh
    // from `prev` so a concurrent text edit isn't clobbered. A null `to_card_id`
    // drops the item into a brand-new to-do list, which is returned.
    function moveItem(from_card_id, item_id, to_card_id) {
        if (to_card_id === from_card_id) return null;
        const newCard = to_card_id == null ? makeCard('todo', user_id, _nextSort()) : null;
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
        return newCard;
    }

    // ── Delete / archive ─────────────────────────────────────────────────────

    function deleteCard(card_id) {
        patchCard(card_id, { deleted: 1 });
    }
    // Takes a LIST: sliding a completed row deletes every completed row, so one
    // gesture is one commit rather than N.
    function deleteItems(card_id, item_ids) {
        patchItems(card_id, items => items.filter(it => !item_ids.includes(it.item_id)));
    }

    // Archiving stamps archived/_at/_by and bumps updated_at; the card leaves the
    // working set on the next sync and lives in the server archive. Restoring
    // brings it back into the working set through the normal sync.
    function archiveCardById(card_id) {
        commit(prev => prev.map(c => c.card_id === card_id ? archiveCard(c, user_id) : c));
    }
    function restoreCard(card) {
        const restored = unarchiveCard(card);
        commit(prev => [...prev.filter(c => c.card_id !== restored.card_id), restored]);
    }

    // Archive to-do items — works offline. Drop them from the active list and tag
    // their ids in `archive_item_ids`, which rides the next sync; the server
    // archives those ids (keeping them in history) before pruning removed rows.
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

    // ── Collapse (local UI preference; the map stores only collapsed cards) ──

    function toggleCollapsed(card_id) {
        setCollapsed(prev => {
            const next = { ...prev };
            if (next[card_id]) delete next[card_id]; else next[card_id] = true;
            saveCollapsed(_NOTES_COLLAPSED_KEY, next);
            return next;
        });
    }

    const visible      = useMemo(() => visibleCards(cards, user_id), [cards, user_id]);
    const highPriority = useMemo(() => highPriorityEntries(visible), [visible]);

    const value = {
        cards, visible, highPriority, user_id,
        sync,
        patchCard, patchItems, patchItem, toggleItemField,
        addCard, addItem, reorderCards, reorderItems, moveItem,
        deleteCard, deleteItems, archiveCardById, restoreCard, archiveItems,
        collapsed, toggleCollapsed,
    };

    return <NotesContext.Provider value={value}>{children}</NotesContext.Provider>;
}
