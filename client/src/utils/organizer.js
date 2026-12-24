// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// organizer.js
// ============================================================================
// The Organizer data layer: entry model, local-first persistence, and server
// sync. The device holds the recent working set; the server is a sync + share
// backend and the home of the archive (pulled on demand). On-device persistence
// is IndexedDB (no ~5 MB localStorage cap), fronted by a hydrate-once in-memory
// cache so the rest of the app keeps a simple synchronous
// loadEntries()/saveEntries() API. Generic on-device view preferences (collapse
// state, header filters) use utils/localPrefs.js under the keys exported here.
//
// Call hydrateEntries() once before reading/writing (it loads the cache and, on
// first run, converts what an older client stored). loadEntries() returns the
// cache; saveEntries() updates it and write-throughs to IndexedDB.
//
// An entry is one of:
//   { type: 'text', body }          — a free-text note
//   { type: 'todo', items: [...] }  — a to-do list
//   { type: 'date', start_date, … } — a date (design/Dates_Design.md). NEVER
//                                      drawn as a card: see isDate below.
//
// Sync model: last-write-wins per entry, keyed by `updated_at` (epoch ms).
// Deletes are tombstones (deleted = 1) so a removal propagates instead of
// reappearing on the next sync. `dirty` is a local-only flag marking entries
// changed since the last successful push — it never goes to the server.

import { COMMANDS } from '../../../shared/Shared.js';
import { buildCid } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { canSeeEntry } from '../../../shared/EntryAccess.js';
import { NO_REPEAT, repeatFields, isRepeating, entryOccurrence, fallsOnRepeat, firstTimeOf, nextDueDate,
         addDays, daysBetween, parseYmd } from '../../../shared/DateRules.js';
import { loadCollapsed, saveCollapsed, loadList, saveList, loadString, saveString, removeKey } from './localPrefs.js';

export function now() {
    return Date.now();
}

// On-device preference keys (utils/localPrefs.js). OrganizerContext owns the
// collapse map (shared by the Organizer page and Home), pageOrganizer the
// header filters.
export const ORGANIZER_COLLAPSED_KEY = 'auto_organizer_collapsed';
export const ORGANIZER_FILTERS_KEY   = 'auto_organizer_filters';
const _DATE_NOTICES_KEY              = 'auto_organizer_date_notices';

// A person's date notices and snoozes, the categories, and every house date (organizer.getDateNotices),
// kept on the phone so Coming Up still shows them offline. Stamped with whose
// they are, so the next person to sign in on this phone never sees them.
export function loadDateNotices(user_id) {
    try {
        const V_ = JSON.parse(loadString(_DATE_NOTICES_KEY, 'null'));
        if (V_ && V_.user_id === user_id) return { notices: V_.notices ?? [], house: V_.house ?? [], snoozes: V_.snoozes ?? [], categories: V_.categories ?? [] };
    } catch { /* fall through */ }
    return { notices: [], house: [], snoozes: [], categories: [] };
}
export function saveDateNotices(user_id, V_) {
    saveString(_DATE_NOTICES_KEY, JSON.stringify({ user_id, ...V_ }));
}

// ── IndexedDB-backed store (hydrate-once cache) ───────────────────────────────
// The whole entry list is one IndexedDB value under a fixed key. A module-level
// cache keeps loadEntries()/saveEntries() synchronous for callers;
// hydrateEntries() fills it once and MUST be awaited before the first
// read/write so a cold cache can't overwrite stored data.

const _DB_NAME     = 'auto_organizer';
const _DB_VERSION  = 1;
const _STORE       = 'kv';
const _ENTRIES_KEY = 'entries';
const _LS_KEY      = 'auto_organizer';   // fallback when IndexedDB is unavailable

let _cache    = [];
let _hydrated = false;
let _forgotten = false;   // forgetEntries has run: nothing is written again before the reload
let _dbPromise = null;

function _idbUsable() {
    try { return typeof indexedDB !== 'undefined' && indexedDB !== null; }
    catch { return false; }
}

function _openNamed(name) {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(name, _DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(_STORE)) db.createObjectStore(_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror   = () => reject(req.error);
    });
}

function _openDb() {
    if (!_dbPromise) _dbPromise = _openNamed(_DB_NAME);
    return _dbPromise;
}

function _get(db, key) {
    return new Promise((resolve, reject) => {
        const req = db.transaction(_STORE, 'readonly').objectStore(_STORE).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror   = () => reject(req.error);
    });
}

function _idbGet(key) {
    return _openDb().then(db => _get(db, key));
}

function _idbSet(key, value) {
    return _openDb().then(db => new Promise((resolve, reject) => {
        const tx = db.transaction(_STORE, 'readwrite');
        tx.objectStore(_STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror    = () => reject(tx.error);
    }));
}

function _lsGet(key) {
    try {
        const arr = JSON.parse(localStorage.getItem(key) || 'null');
        return Array.isArray(arr) ? arr : null;
    } catch { return null; }
}

// ── What a client from before the organizer rename stored ─────────────────────
// Until migration 5005 the store was `auto_notes` (key `cards`, or the
// localStorage blob of the same name), each record carried `card_id`, and ids
// were minted `Note.…`. The first load of this client converts it once —
// unsynced edits included, which is the point: they sync from here under the
// new names. The old store is deleted only after the new one is written.
// ⚠ Delete this block once no phone can still hold the old store.

const _OLD_DB_NAME  = 'auto_notes';
const _OLD_KEY      = 'cards';
const _OLD_LS_KEY   = 'auto_notes';
const _OLD_COLLAPSED_KEY = 'auto_notes_collapsed';
const _OLD_FILTERS_KEY   = 'auto_notes_filters';

function _newId(id) {
    return typeof id === 'string' && id.startsWith('Note.') ? `Entry.${id.slice(5)}` : id;
}

function _fromOldShape(record) {
    const { card_id, ...rest } = record;
    return { ...rest, entry_id: _newId(rest.entry_id ?? card_id) };
}

async function _readOldStore() {
    if (_idbUsable()) {
        try {
            const db  = await _openNamed(_OLD_DB_NAME);
            const old = await _get(db, _OLD_KEY);
            db.close();
            if (Array.isArray(old)) return old;
        } catch { /* fall through to the localStorage blob */ }
    }
    return _lsGet(_OLD_LS_KEY);
}

function _dropOldStore() {
    try { if (_idbUsable()) indexedDB.deleteDatabase(_OLD_DB_NAME); } catch { /* ignore */ }
    removeKey(_OLD_LS_KEY);
}

// The collapse map is keyed by entry id, so its keys are rewritten too. A new
// key that already exists wins — it was written by this client.
function _movePrefs() {
    if (loadString(_OLD_COLLAPSED_KEY, null) != null) {
        if (loadString(ORGANIZER_COLLAPSED_KEY, null) == null) {
            const old = loadCollapsed(_OLD_COLLAPSED_KEY);
            saveCollapsed(ORGANIZER_COLLAPSED_KEY,
                Object.fromEntries(Object.entries(old).map(([id, v]) => [_newId(id), v])));
        }
        removeKey(_OLD_COLLAPSED_KEY);
    }
    if (loadString(_OLD_FILTERS_KEY, null) != null) {
        if (loadString(ORGANIZER_FILTERS_KEY, null) == null) {
            saveList(ORGANIZER_FILTERS_KEY, loadList(_OLD_FILTERS_KEY));
        }
        removeKey(_OLD_FILTERS_KEY);
    }
}

// Load the cache once. Idempotent — returns the live cache immediately if
// already hydrated. Safe to call from every consumer before it touches entries.
export async function hydrateEntries() {
    if (_hydrated) return _cache;
    let stored = null;
    if (_idbUsable()) {
        try { stored = await _idbGet(_ENTRIES_KEY); } catch { stored = null; }
    }
    if (!Array.isArray(stored)) stored = _lsGet(_LS_KEY);

    // Only a phone with no new store yet looks for the old one. Opening the old
    // IndexedDB database creates it when it isn't there, so it is dropped after
    // any look, found or not.
    let lookedForOld = false;
    if (!Array.isArray(stored)) {
        const old = await _readOldStore();
        lookedForOld = true;
        if (Array.isArray(old)) stored = old.map(_fromOldShape);
    }
    _movePrefs();

    _cache    = Array.isArray(stored) ? stored : [];
    _hydrated = true;
    try {
        await _persist(_cache);
        if (lookedForOld) _dropOldStore();
    } catch (err) {
        console.error('[organizer] failed to persist entries', err);
    }
    return _cache;
}

export function loadEntries() {
    return _cache;
}

function _persist(entries) {
    if (_forgotten) return Promise.resolve();
    if (_idbUsable()) return _idbSet(_ENTRIES_KEY, entries);
    localStorage.setItem(_LS_KEY, JSON.stringify(entries));
    return Promise.resolve();
}

export function saveEntries(entries) {
    _cache = Array.isArray(entries) ? entries : [];
    // Surface a real persistence failure instead of silently swallowing it.
    try {
        _persist(_cache).catch(err => console.error('[organizer] failed to persist entries', err));
    } catch (err) {
        console.error('[organizer] failed to persist entries', err);
    }
}

// What sign-out waits for the server to take unsynced work before going on.
const _LAST_SYNC_MS = 5000;

/**
 * Take this person's entries off the device — at sign-out, and when the server
 * says they are no longer signed in. The caller reloads right after.
 *
 * ★ UNSYNCED WORK STAYS, because nothing else holds it. It is invisible to
 * anyone else who signs in here, is never sent as theirs (syncEntries), and goes
 * to the server when its owner signs in again.
 *
 * @param {Function} [send]    given at sign-out, to send unsynced work first
 * @param {string}   [user_id]
 */
export async function forgetEntries(send = null, user_id = null) {
    try {
        await hydrateEntries();
        if (send && user_id && _cache.some(c => c.dirty)) {
            await Promise.race([
                syncEntries(send, user_id),
                new Promise(resolve => setTimeout(resolve, _LAST_SYNC_MS)),
            ]);
        }
    } catch { /* unreachable: the unsynced work stays */ }
    const kept = _cache.filter(c => c.dirty);
    try { await _persist(kept); } catch { /* storage unavailable: nothing is kept in it */ }
    _cache = kept;
    _forgotten = true;   // a sync still in flight must not put the rest back
    removeKey(_DATE_NOTICES_KEY);
}

// ── Entry factories ──────────────────────────────────────────────────────────

export function makeEntry(type, owner_user_id, sort) {
    return {
        entry_id:       buildCid(ENTITY.ENTRY),
        owner_user_id,
        type,                                   // 'text' | 'todo' | 'date'
        title:         type === 'todo' ? 'To-do' : type === 'date' ? '' : 'Note',
        ...(type === 'date' ? {
            start_date: null, start_time: null, end_date: null, end_time: null,
            notice_days: null, ...NO_REPEAT, skip_days: [],
            special_date_cid: null,             // set: a note on that holiday or special date, that year
            category_cid: null,                 // what colours it on the Calendar
        } : {}),
        body:          '',
        items:         [],
        shared_with:   null,                    // null | 'all' | number[]
        sort,
        updated_at:    now(),
        deleted:       0,
        archived:      0,                        // user-owned; synced. 1 = in the server archive
        archived_at:   null,                     // epoch ms archived (paging / history)
        archived_by:   null,                     // user id who archived it (provenance)
        base:          null,                     // last server-synced snapshot — the 3-way merge ancestor
        dirty:         1,                        // local-only; stripped on push
    };
}

// Archive / un-archive are non-destructive and independent of delete. Both mark
// the entry dirty + bump updated_at so the change syncs. An archived entry leaves
// the active working set on the next sync (see syncEntries) and is pulled back on
// demand via fetchArchived — it lives on in the server archive forever.
export function archiveEntry(entry, user_id) {
    const t = now();
    return { ...entry, archived: 1, archived_at: t, archived_by: user_id, updated_at: t, dirty: 1 };
}

export function unarchiveEntry(entry) {
    return { ...entry, archived: 0, archived_at: null, archived_by: null, updated_at: now(), dirty: 1 };
}

export function makeItem(text = '') {
    return { item_id: buildCid(ENTITY.ITEM), text, done: 0, high_priority: 0 };
}

// What a to-do item's due date is made of, its repeat included: what the sheet
// writes, what a sync compares, and what Remove due date clears.
export const NO_DUE = Object.freeze({
    due_date: null, due_time: null, notice_days: null, ...NO_REPEAT,
    repeat_from: null, repeat_start: null, last_done_on: null,
});

/**
 * The change that checks an item off or back on — the one rule for every place
 * a to-do's circle is tapped (its list, High Priority, the Calendar; all through
 * hooks/useToggleItem.js). Checking off takes its star away: High Priority is for
 * what is left. ★ A REPEATING item is not finished with: it moves to its next due
 * date and stays on the list, until its last one (design §24.4).
 */
export function toggleDonePatch(item, today) {
    if (item.done) return { done: 0 };
    const next = nextDueDate(item, today);
    if (next) return { due_date: next, last_done_on: today, high_priority: 0 };
    return { done: 1, high_priority: 0, ...(isRepeating(item) ? { last_done_on: today } : {}) };
}

/** Every item of a list checked off (Mark all complete), repeating ones moved on. */
export function completeAll(items, today) {
    return items.map(it => (it.done ? it : { ...it, ...toggleDonePatch(it, today) }));
}

// ── Changing a repeating reminder (design §24.3) ────────────────────────────
// It is opened AT one of its times, and a change can be for that one, for it and
// later ones, or for every one.

export const SCOPE = Object.freeze({ ONE: 'one', LATER: 'later', ALL: 'all' });

/**
 * Which of SCOPE a change to the time on `opened` can be for. `repeatEdited`: the
 * repeat itself changed, so it cannot be for one. `sameDay`: the day did not.
 */
export function changeScopes(entry, opened, { repeatEdited = false, sameDay = false } = {}) {
    const first = entry.start_date;
    const others = entryOccurrence({ ...entry, skip_days: [...(entry.skip_days ?? []), opened] }, first);
    if (!others) return [SCOPE.ALL];                       // its only time
    const earlier = entryOccurrence(entry, first).start < opened;
    // One on the 31st, opened at its February 28th: going on from here it would be
    // on the 28th for good.
    const F_ = repeatFields(entry);
    const short = sameDay && !repeatEdited
        && (F_.repeat_month_by === 'date' || F_.repeat_unit === 'year')
        && parseYmd(opened).day !== parseYmd(first).day;
    return [
        ...(repeatEdited ? [] : [SCOPE.ONE]),
        ...(earlier && !short ? [SCOPE.LATER] : []),
        SCOPE.ALL,
    ];
}

/** The times of `entry` before the one on `opened`, as fields of their own. */
function _earlierPart(entry, opened) {
    return {
        ...repeatFields(entry),
        repeat_until: addDays(opened, -1),
        skip_days:    (entry.skip_days ?? []).filter(d => d < opened),
    };
}

// A copy belongs to whoever made it, and everyone who had the reminder keeps it:
// made by someone it was shared with, that is the owner too.
function _copyShare(entry, shared_with, user_id) {
    if (entry.owner_user_id === user_id || shared_with === 'all') return shared_with;
    return [...new Set([...(shared_with ?? []), entry.owner_user_id])].filter(id => id !== user_id);
}

/**
 * What a change to the time on `opened` does: { patch } to the reminder, and
 * { copy }, the fields of a second one, or null.
 *
 * ★ The reminder keeps its id on the LATER part: other people's notices and a
 *   snooze name it, and stay with the part still running.
 *
 * @param {object} entry
 * @param {string} opened   the day of the time that was opened
 * @param {object} fields   the reminder as changed, at that time
 * @param {object} once     the same as a one-time reminder (SCOPE.ONE)
 * @param {string} scope
 * @param {string} user_id
 * @param {boolean} [ruleKept]  neither the day nor the repeat changed
 */
export function changeRepeating(entry, opened, fields, once, scope, user_id, ruleKept = false) {
    const shared_with = _copyShare(entry, fields.shared_with, user_id);
    const skips = fields.skip_days ?? entry.skip_days ?? [];
    if (scope === SCOPE.ONE) {
        return { patch: { skip_days: [...skips, opened].sort() }, copy: { ...once, shared_with } };
    }
    const New_ = { ...fields };
    if (scope === SCOPE.ALL) {
        const start = ruleKept ? entry.start_date : firstTimeOf(entry, opened, fields);
        if (New_.end_date) New_.end_date = addDays(start, daysBetween(New_.start_date, New_.end_date));
        New_.start_date = start;
    }
    // A skipped day means nothing to a rule that no longer falls on it.
    New_.skip_days = skips.filter(d => fallsOnRepeat(New_, New_.start_date, d));
    if (scope === SCOPE.ALL) return { patch: New_, copy: null };
    const { title, body, category_cid = null, start_date, start_time, end_date, end_time, notice_days } = entry;
    return {
        patch: New_,
        copy: { title, body, category_cid, start_date, start_time, end_date, end_time, notice_days,
                ..._earlierPart(entry, opened), shared_with },
    };
}

/**
 * What deleting the time on `opened` does to a repeating reminder, as a patch —
 * or null when every one goes, which is the reminder's own delete.
 */
export function deleteTimes(entry, opened, scope) {
    if (scope === SCOPE.ONE)   return { skip_days: [...(entry.skip_days ?? []), opened].sort() };
    if (scope === SCOPE.LATER) return _earlierPart(entry, opened);
    return null;
}

// ── Sharing ─────────────────────────────────────────────────────────────────
// shared_with is null | 'all' | user_id[]. The share picker works on a list of
// values ('all' or user ids); these turn one into the other, and say who an
// entry is shared with. One rule for the note cards' share sheet and the date
// sheet.

export function shareValuesOf(shared_with) {
    if (shared_with === 'all')       return ['all'];
    if (Array.isArray(shared_with))  return [...shared_with];
    return [];
}

// 'Everyone' and particular people exclude each other.
export function toggleShareValue(values, value) {
    if (value === 'all') return values.includes('all') ? [] : ['all'];
    const base = values.filter(v => v !== 'all');
    return base.includes(value) ? base.filter(v => v !== value) : [...base, value];
}

export function sharedWithOf(values) {
    if (values.includes('all')) return 'all';
    return values.length ? values : null;
}

/** Who an entry is shared with, in words: "Everyone", "Alex, Sam", "Not shared". */
/** A person's name as the Organizer shows it, or null when they are not in `users`. */
export function userName(users, id) {
    const U_ = (users ?? []).find(u => u.user_id === id);
    return U_ ? (U_.display_name || U_.email) : null;
}

export function shareText(shared_with, users, t) {
    if (shared_with === 'all') return t('notes.everyone');
    const names = (Array.isArray(shared_with) ? shared_with : [])
        .map(id => userName(users, id))
        .filter(Boolean);
    return names.length ? names.join(', ') : t('notes.not_shared');
}

/**
 * The share picker's rows: Everyone, then each other person in the house. One
 * builder for every sheet that shares an entry (the Organizer page, the
 * Quick Note button's reminder).
 */
export function shareOptionsFor(users, user_id, t) {
    return [
        { value: 'all', label: t('notes.everyone') },
        { header: true, label: t('notes.users') },
        ...(users ?? [])
            .filter(u => u.user_id !== user_id)
            .map(u => ({ value: u.user_id, label: u.display_name || u.email })),
    ];
}

// ── Visibility ──────────────────────────────────────────────────────────────
// Who may see an entry is shared/EntryAccess.js, the server's rule too.

// ★★ A date is an entry but never a card (D1). This is the ONE rule that keeps
// it out of everything drawn from the cards — the Organizer grid, Home's note
// cards, the filters, High Priority, the Quick Note button, the move-item picker all
// read visibleEntries — and puts it in visibleDates instead.
export function isDate(entry) {
    return entry?.type === 'date';
}

function _live(c, user_id) {
    return !c.deleted && !c.archived && canSeeEntry(c, user_id);
}

export function visibleEntries(entries, user_id) {
    return entries
        .filter(c => !isDate(c) && _live(c, user_id))
        .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
}

export function visibleDates(entries, user_id) {
    return entries.filter(c => isDate(c) && _live(c, user_id));
}

// The High Priority pickup list: every starred, not-yet-done item across the
// visible to-do lists (independent of any header filter). Each row remembers
// its source entry so edits route back to it. Takes the VISIBLE list, so the
// Organizer page and Home draw the same card from the same rule.
export function highPriorityItems(visible) {
    return visible
        .filter(c => c.type === 'todo')
        .flatMap(c => (c.items || [])
            .filter(it => it.high_priority && !it.done)
            .map(item => ({ entry: c, item })));
}

// ── Filtering ─────────────────────────────────────────────────────────────────
// Header filter pick-list options. Multi-select; an empty selection shows
// everything. Item-level filters (hideDone, showDoneOnly) prune the items inside a
// to-do entry; an entry whose list empties out drops away. To-Dos and Notes are
// two tabs (user, 2026-12-09), so there is no Type filter: each tab offers the
// filters that apply to it (`types`), from one stored list.

// labelKey is resolved by Sheet via t() at render.
export const NOTE_FILTERS = [
    { value: 'hideDone',     labelKey: 'notefilter.hide_done', types: ['todo'] },
    { value: 'showDoneOnly', labelKey: 'notefilter.show_done', types: ['todo'] },
    { value: 'sharedOnly',   labelKey: 'notefilter.shared',    types: ['todo', 'text'] },
];

/** The filters one tab offers ('todo' | 'text'). */
export function filtersFor(type) {
    return NOTE_FILTERS.filter(F_ => F_.types.includes(type));
}

// Apply the active header filters on top of visibleEntries, for one type of entry.
// Returns a new entry list (to-do entries may be returned with a pruned `items`
// array — originals untouched).
export function filterEntries(entries, user_id, filters = [], type) {
    const f     = new Set(filters);
    const itemFilterActive = f.has('hideDone') || f.has('showDoneOnly');

    return visibleEntries(entries, user_id).reduce((out, entry) => {
        if (entry.type !== type)                              return out;
        if (f.has('sharedOnly') && entry.shared_with == null) return out;

        if (entry.type === 'todo') {
            const original = entry.items || [];
            let items = original;
            if (f.has('hideDone'))     items = items.filter(it => !it.done);
            if (f.has('showDoneOnly')) items = items.filter(it => it.done);
            // Drop an entry only when it HAD items that the filters all removed —
            // an entry whose original list is empty (e.g. a brand-new entry) stays.
            if (itemFilterActive && original.length > 0 && items.length === 0) return out;
            out.push({ ...entry, items });
        } else {
            out.push(entry);
        }
        return out;
    }, []);
}

// ── Sync ────────────────────────────────────────────────────────────────────
// One round trip: push locally-changed entries (incl. tombstones + their `base`
// ancestor), receive every visible entry, then reconcile and persist. Returns the
// merged entry list. Throws if the round trip fails (caller stays offline).
//
// `base` is the last server-acknowledged snapshot of an entry. It rides each push
// so the server can do a 3-way merge (base → mine → theirs) instead of blindly
// overwriting. It's refreshed to the server's version every time the client
// accepts an authoritative entry, and left untouched while local edits are
// pending (so it stays the common ancestor).

function _baseOf(entry) {
    return {
        body:       entry.body ?? '',
        items:      (entry.items || []).map(it => ({
            item_id: it.item_id, text: it.text ?? '', done: it.done ? 1 : 0,
            high_priority: it.high_priority ? 1 : 0,
            ...Object.fromEntries(Object.keys(NO_DUE).map(k => [k, it[k] ?? null])),
        })),
        skip_days:  entry.skip_days ?? [],
        updated_at: entry.updated_at,
    };
}

// May this person send this entry? Their own, or one the server already shares
// with them. ★★ Anything else dirty on the device was left by someone else who
// used it and signed out before it synced: sent from here, the server would take
// it as a new entry of THIS person's, private text and all.
function _maySend(entry, user_id) {
    return entry.owner_user_id === user_id || (entry.base != null && canSeeEntry(entry, user_id));
}

export async function syncEntries(send, user_id) {
    const local = loadEntries();

    // Strip the local-only `dirty` flag before sending; `base` rides along.
    const outgoing = local.filter(c => c.dirty && _maySend(c, user_id)).map(({ dirty, ...c }) => c);

    const { entries: remote = [] } = await send(COMMANDS.ORGANIZER_SYNC, { user_id, entries: outgoing });

    const remoteById = new Map(remote.map(c => [c.entry_id, c]));
    const seen       = new Set();
    const result     = [];

    for (const l of local) {
        seen.add(l.entry_id);
        const r = remoteById.get(l.entry_id);
        if (!r) {
            // Someone else's unsent work: untouched until they sign in here again.
            if (l.dirty && !_maySend(l, user_id)) { result.push(l); continue; }
            // Archived entries drop out of the active window (ORGANIZER_SYNC returns
            // only archived = 0), so they aren't echoed. A resolved round trip
            // means the server stored it — clear dirty so it's pruned below and
            // leaves the local working set, but stays in the server archive.
            if (l.archived) { result.push({ ...l, dirty: 0 }); continue; }
            // Dirty = local work the server hasn't accepted yet — keep it.
            if (l.dirty) { result.push(l); continue; }
            // Clean and not echoed: the server once held this entry and no longer
            // returns it — archived or unshared from another device. Drop it.
            continue;
        }
        if (l.updated_at > r.updated_at) result.push(l);                           // local edited mid-sync
        else                             result.push({ ...r, dirty: 0, base: _baseOf(r) }); // server authoritative
    }
    for (const r of remote) {
        if (!seen.has(r.entry_id)) result.push({ ...r, dirty: 0, base: _baseOf(r) });
    }

    // Drop from the working set anything the server has acknowledged that no
    // longer belongs on the device: tombstones (deleted) and archived entries.
    // Both still exist server-side; archived is reachable via fetchArchived.
    const pruned = result.filter(c => !((c.deleted || c.archived) && !c.dirty));
    saveEntries(pruned);
    return pruned;
}

// ── Archive retrieval (server-paged history) ──────────────────────────────────
// The archived tail lives on the server, not on the device. Pull a page on
// demand for the Archived page — newest-archived first. Read-only here;
// un-archiving an entry goes back through the normal sync via unarchiveEntry.

// One kind ('notes' | 'dates'), asked of the server so its page is this
// person's newest of that kind.
export async function fetchArchived(send, user_id, { kind, limit = 50, offset = 0 } = {}) {
    const { entries = [] } = await send(COMMANDS.ORGANIZER_GET_ARCHIVED, { user_id, kind, limit, offset });
    return entries;
}
