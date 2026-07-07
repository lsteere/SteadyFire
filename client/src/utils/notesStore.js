// ============================================================================
// notesStore.js
// ============================================================================
// Local-first storage for the Notes feature. The device holds the recent
// working set; the server is a sync + share backend and the home of the
// archive (pulled on demand). On-device persistence is IndexedDB (no ~5 MB
// localStorage cap), fronted by a hydrate-once in-memory cache so the rest of
// the app keeps a simple synchronous loadCards()/saveCards() API.
//
// Call hydrateCards() once before reading/writing (it loads the cache and, on
// first run, migrates the legacy localStorage blob). loadCards() returns the
// cache; saveCards() updates it and write-throughs to IndexedDB.
//
// A card is one of:
//   { type: 'text', body }          — a free-text note
//   { type: 'todo', items: [...] }  — a checklist
//
// Sync model: last-write-wins per card, keyed by `updated_at` (epoch ms).
// Deletes are tombstones (deleted = 1) so a removal propagates instead of
// reappearing on the next sync. `dirty` is a local-only flag marking cards
// changed since the last successful push — it never goes to the server.

import { COMMANDS } from '../../../shared/Shared.js';
import { buildUUID } from '../../../shared/Utils.js';

export function now() {
    return Date.now();
}

// ── IndexedDB-backed store (hydrate-once cache) ───────────────────────────────
// The whole card list is one IndexedDB value under a fixed key — the same shape
// as the old localStorage blob, but without the ~5 MB cap. A module-level cache
// keeps loadCards()/saveCards() synchronous for callers; hydrateCards() fills it
// once (migrating the legacy localStorage blob on first run) and MUST be awaited
// before the first read/write so a cold cache can't overwrite stored data.

const _DB_NAME    = 'auto_notes';
const _DB_VERSION = 1;
const _STORE      = 'kv';
const _CARDS_KEY  = 'cards';
const _LEGACY_KEY = 'auto_notes';   // old localStorage blob (one-time migration)

let _cache    = [];
let _hydrated = false;
let _dbPromise = null;

function _idbUsable() {
    try { return typeof indexedDB !== 'undefined' && indexedDB !== null; }
    catch { return false; }
}

function _openDb() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(_DB_NAME, _DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(_STORE)) db.createObjectStore(_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror   = () => reject(req.error);
    });
    return _dbPromise;
}

function _idbGet(key) {
    return _openDb().then(db => new Promise((resolve, reject) => {
        const req = db.transaction(_STORE, 'readonly').objectStore(_STORE).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror   = () => reject(req.error);
    }));
}

function _idbSet(key, value) {
    return _openDb().then(db => new Promise((resolve, reject) => {
        const tx = db.transaction(_STORE, 'readwrite');
        tx.objectStore(_STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror    = () => reject(tx.error);
    }));
}

function _loadLegacy() {
    try {
        const arr = JSON.parse(localStorage.getItem(_LEGACY_KEY) || '[]');
        return Array.isArray(arr) ? arr : [];
    } catch { return []; }
}

// Load the cache once. Reads IndexedDB; falls back to (and migrates from) the
// legacy localStorage blob. Idempotent — returns the live cache immediately if
// already hydrated. Safe to call from every consumer before it touches cards.
export async function hydrateCards() {
    if (_hydrated) return _cache;
    let stored = null;
    if (_idbUsable()) {
        try { stored = await _idbGet(_CARDS_KEY); } catch { stored = null; }
    }
    if (!Array.isArray(stored)) stored = _loadLegacy();   // first run / IDB unavailable
    _cache    = Array.isArray(stored) ? stored : [];
    _hydrated = true;
    // Seed IndexedDB so subsequent sessions read from it (off the localStorage cap).
    if (_idbUsable()) _idbSet(_CARDS_KEY, _cache).catch(() => {});
    return _cache;
}

export function loadCards() {
    return _cache;
}

export function saveCards(cards) {
    _cache = Array.isArray(cards) ? cards : [];
    if (_idbUsable()) {
        // Surface a real persistence failure instead of silently swallowing it
        // (the old localStorage path hid quota errors).
        _idbSet(_CARDS_KEY, _cache).catch(err =>
            console.error('[notes] failed to persist cards to IndexedDB', err));
    } else {
        try { localStorage.setItem(_LEGACY_KEY, JSON.stringify(_cache)); }
        catch (err) { console.error('[notes] failed to persist cards', err); }
    }
}

// ── Card collapse state ───────────────────────────────────────────────────────
// Purely local UI preference: which cards are collapsed (body hidden). Kept out
// of the sync model. Map holds only collapsed cards ({ [card_id]: true });
// absence = expanded.

const _COLLAPSED_KEY = 'auto_notes_collapsed';

export function loadCollapsed() {
    try {
        const o = JSON.parse(localStorage.getItem(_COLLAPSED_KEY) || '{}');
        return o && typeof o === 'object' ? o : {};
    } catch {
        return {};
    }
}

export function saveCollapsed(map) {
    try {
        localStorage.setItem(_COLLAPSED_KEY, JSON.stringify(map));
    } catch { /* ignore */ }
}

// ── Header filter state ───────────────────────────────────────────────────────
// Purely local UI preference, persisted like collapse state: an array of active
// filter keys (see NOTE_FILTERS). Kept out of the sync model.

const _FILTERS_KEY = 'auto_notes_filters';

export function loadFilters() {
    try {
        const a = JSON.parse(localStorage.getItem(_FILTERS_KEY) || '[]');
        return Array.isArray(a) ? a : [];
    } catch {
        return [];
    }
}

export function saveFilters(filters) {
    try {
        localStorage.setItem(_FILTERS_KEY, JSON.stringify(filters));
    } catch { /* ignore */ }
}

// ── Card factories ──────────────────────────────────────────────────────────

export function makeCard(type, owner_user_id, sort) {
    return {
        card_id:       buildUUID('Note'),
        owner_user_id,
        type,                                   // 'text' | 'todo'
        title:         type === 'todo' ? 'To-do' : 'Note',
        body:          '',
        items:         [],
        shared_with:   null,                    // null | 'all' | number[]
        sort,
        updated_at:    now(),
        deleted:       0,
        flagged:       0,                        // user-owned; synced (AI reads it)
        archived:      0,                        // user-owned; synced. 1 = in the server archive
        archived_at:   null,                     // epoch ms archived (paging / history)
        archived_by:   null,                     // user id who archived it (provenance)
        base:          null,                     // last server-synced snapshot — the 3-way merge ancestor
        dirty:         1,                        // local-only; stripped on push
    };
}

// Archive / un-archive are non-destructive and independent of delete. Both mark
// the card dirty + bump updated_at so the change syncs. An archived card leaves
// the active working set on the next sync (see syncNotes) and is pulled back on
// demand via fetchArchived — it lives on in the server archive forever.
export function archiveCard(card, user_id) {
    const t = now();
    return { ...card, archived: 1, archived_at: t, archived_by: user_id, updated_at: t, dirty: 1 };
}

export function unarchiveCard(card) {
    return { ...card, archived: 0, archived_at: null, archived_by: null, updated_at: now(), dirty: 1 };
}

export function makeItem(text = '') {
    return { item_id: buildUUID('Item'), text, done: 0, high_priority: 0 };
}

// ── Visibility ──────────────────────────────────────────────────────────────
// A user sees their own cards plus any card shared with them ('all' or by id).

export function canSee(card, user_id) {
    if (card.owner_user_id === user_id)        return true;
    if (card.shared_with === 'all')            return true;
    if (Array.isArray(card.shared_with))       return card.shared_with.includes(user_id);
    return false;
}

export function visibleCards(cards, user_id) {
    return cards
        .filter(c => !c.deleted && !c.archived && canSee(c, user_id))
        .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
}

// Total flags awaiting the AI across the user's visible cards: each flagged card
// plus each flagged to-do item. Drives the count badge in the chat header.
export function flaggedCount(cards, user_id) {
    return visibleCards(cards, user_id).reduce(
        (n, c) => n + (c.flagged ? 1 : 0) + (c.items || []).filter(it => it.flagged).length,
        0,
    );
}

// ── Filtering ─────────────────────────────────────────────────────────────────
// Header filter pick-list options. Multi-select; an empty selection shows
// everything. Item-level filters (hideDone, flaggedOnly) prune the items inside a
// to-do card; a card whose list empties out drops away.

// labelKey is resolved by BottomSheet via t() at render.
export const NOTE_FILTERS = [
    { value: 'hideDone',     labelKey: 'notefilter.hide_done' },
    { value: 'showDoneOnly', labelKey: 'notefilter.show_done' },
    { value: 'flaggedOnly',  labelKey: 'notefilter.flagged' },
    { value: 'sharedOnly',   labelKey: 'notefilter.shared' },
    { header: true, labelKey: 'notefilter.type_header' },
    { value: 'typeTodo',     labelKey: 'notefilter.type_todo' },
    { value: 'typeText',     labelKey: 'notefilter.type_text' },
];

// Apply the active header filters on top of visibleCards. Returns a new card list
// (to-do cards may be returned with a pruned `items` array — originals untouched).
export function filterCards(cards, user_id, filters = []) {
    const f     = new Set(filters);
    const types = [];
    if (f.has('typeTodo')) types.push('todo');
    if (f.has('typeText')) types.push('text');
    const itemFilterActive = f.has('hideDone') || f.has('showDoneOnly') || f.has('flaggedOnly');

    return visibleCards(cards, user_id).reduce((out, card) => {
        if (types.length && !types.includes(card.type))      return out;
        if (f.has('sharedOnly') && card.shared_with == null) return out;

        if (card.type === 'todo') {
            const original = card.items || [];
            let items = original;
            if (f.has('hideDone'))     items = items.filter(it => !it.done);
            if (f.has('showDoneOnly')) items = items.filter(it => it.done);
            if (f.has('flaggedOnly'))  items = items.filter(it => it.flagged);
            // Drop a card only when it HAD items that the filters all removed —
            // a card whose original list is empty (e.g. a brand-new card) stays.
            // A flagged card also stays even if no items survive the item filters.
            if (itemFilterActive && original.length > 0 && items.length === 0 && !(f.has('flaggedOnly') && card.flagged)) return out;
            out.push({ ...card, items });
        } else {
            if (f.has('flaggedOnly') && !card.flagged) return out;
            out.push(card);
        }
        return out;
    }, []);
}

// ── Sync ────────────────────────────────────────────────────────────────────
// One round trip: push locally-changed cards (incl. tombstones + their `base`
// ancestor), receive every visible card, then reconcile and persist. Returns the
// merged card list. Throws if the round trip fails (caller stays offline).
//
// `base` is the last server-acknowledged snapshot of a card. It rides each push
// so the server can do a 3-way merge (base → mine → theirs) instead of blindly
// overwriting. It's refreshed to the server's version every time the client
// accepts an authoritative card, and left untouched while local edits are
// pending (so it stays the common ancestor).

function _baseOf(card) {
    return {
        body:       card.body ?? '',
        items:      (card.items || []).map(it => ({
            item_id: it.item_id, text: it.text ?? '', done: it.done ? 1 : 0, flagged: it.flagged ? 1 : 0,
            high_priority: it.high_priority ? 1 : 0,
        })),
        updated_at: card.updated_at,
    };
}

export async function syncNotes(send, user_id) {
    const local = loadCards();

    // Strip the local-only `dirty` flag before sending; `base` rides along.
    const outgoing = local.filter(c => c.dirty).map(({ dirty, ...c }) => c);

    const { cards: remote = [] } = await send(COMMANDS.NOTE_SYNC, { user_id, cards: outgoing });

    const remoteById = new Map(remote.map(c => [c.card_id, c]));
    const seen       = new Set();
    const result     = [];

    for (const l of local) {
        seen.add(l.card_id);
        const r = remoteById.get(l.card_id);
        if (!r) {
            // Archived cards drop out of the active window (NOTE_SYNC returns
            // only archived = 0), so they aren't echoed. A resolved round trip
            // means the server stored it — clear dirty so it's pruned below and
            // leaves the local working set, but stays in the server archive.
            if (l.archived) { result.push({ ...l, dirty: 0 }); continue; }
            // Dirty = local work the server hasn't accepted yet — keep it.
            if (l.dirty) { result.push(l); continue; }
            // Clean and not echoed: the server once held this card and no longer
            // returns it — archived or unshared from another device. Drop it.
            continue;
        }
        if (l.updated_at > r.updated_at) result.push(l);                           // local edited mid-sync
        else                             result.push({ ...r, dirty: 0, base: _baseOf(r) }); // server authoritative
    }
    for (const r of remote) {
        if (!seen.has(r.card_id)) result.push({ ...r, dirty: 0, base: _baseOf(r) });
    }

    // Drop from the working set anything the server has acknowledged that no
    // longer belongs on the device: tombstones (deleted) and archived cards.
    // Both still exist server-side; archived is reachable via fetchArchived.
    const pruned = result.filter(c => !((c.deleted || c.archived) && !c.dirty));
    saveCards(pruned);
    return pruned;
}

// ── Archive retrieval (server-paged history) ──────────────────────────────────
// The archived tail lives on the server, not on the device. Pull a page on
// demand for the Archived view toggle — newest-archived first. Read-only here;
// un-archiving a card goes back through the normal sync via unarchiveCard.

export async function fetchArchived(send, user_id, { limit = 50, offset = 0 } = {}) {
    const { cards = [] } = await send(COMMANDS.NOTE_GET_ARCHIVED, { user_id, limit, offset });
    return cards;
}
