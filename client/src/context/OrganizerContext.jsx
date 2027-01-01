// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// OrganizerContext.jsx
// ============================================================================
// The ONE working set of organizer entries for the whole client, and every way to change
// it. The Organizer page, Home (favourited entries + High Priority) and the quick
// capture button all read and write through here, so a check-off on Home is the
// same mutation as one on the Organizer page and every surface sees it at once.
// Before this, each kept its own copy over the shared on-device cache and only
// noticed the others' writes on its next sync.
//
// On-device storage stays the source of truth (utils/organizer.js); this layer
// hydrates it once, keeps it in React state, and syncs — debounced after an
// edit, immediately on reconnect and on ORGANIZER_CHANGED.
//
// What is page UI stays on the page: filters, the share and move sheets, which
// card or item grabs focus. The collapse map is here because Home and the Organizer
// page draw the same cards and a card folded in one should be folded in both.
//
// Usage:
//   Provider — <OrganizerProvider send={send} connected={connected}> inside
//              UserContext and OrganizerEventsContext (it reads both)
//   Consumer — const organizer = useOrganizer()

import { createContext, useContext, useState, useEffect, useRef, useMemo } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useUser } from './UserContext.js';
import { useFeature } from '../hooks/useFeature.js';
import { useSubscribeOrganizerEvents } from './EventChannels.js';
import {
    loadEntries, saveEntries, syncEntries, visibleEntries, visibleDates, highPriorityItems,
    makeEntry, makeItem, now, archiveEntry, unarchiveEntry, hydrateEntries,
    ORGANIZER_COLLAPSED_KEY, loadDateNotices, saveDateNotices,
} from '../utils/organizer.js';
import { snoozeStart, dismissedUntil, SNOOZE_DISMISS } from '../utils/dates.js';
import { houseToday } from '../utils/display.js';
import { loadCollapsed, saveCollapsed } from '../utils/localPrefs.js';

const OrganizerContext = createContext(null);

export function useOrganizer() {
    return useContext(OrganizerContext);
}

export function OrganizerProvider({ send, connected, children }) {
    const { user, settings } = useUser() ?? {};
    const user_id = user?.user_id;

    const [entries,   setEntries]   = useState(() => loadEntries());
    const [collapsed, setCollapsed] = useState(() => loadCollapsed(ORGANIZER_COLLAPSED_KEY));
    // This person's date notices and every house date (design/Dates_Design.md
    // §3.2). Server-held, cached on the phone for offline Coming Up.
    const [dateNotices, setDateNotices] = useState(() => loadDateNotices(user_id));
    // The people an entry can be shared with — read by the Organizer page and
    // the Quick Note button alike, so neither keeps its own copy. Fetched
    // whenever the connection or the person changes; empty while offline.
    const [users, setUsers] = useState([]);
    useEffect(() => {
        if (!connected || !user_id) return;
        send(COMMANDS.USER_GET_ALL).then(r => setUsers(r?.users || [])).catch(() => {});
    }, [connected, user_id]); // eslint-disable-line react-hooks/exhaustive-deps
    // A write before hydration would replace the stored set with an empty one.
    const hydratedRef = useRef(false);
    // The same fact for renders: `entries` is a placeholder until the device
    // store has been read. A reader that treats "not in the list" as gone (the
    // note editor) must wait for this.
    const [hydrated, setHydrated] = useState(false);
    const syncTimer   = useRef(null);

    // ── Sync ────────────────────────────────────────────────────────────────
    // Degrades to on-device only when the server is unreachable.

    async function refreshDateNotices() {
        if (!connected || !user_id) return;
        try {
            const r = await send(COMMANDS.ORGANIZER_GET_DATE_NOTICES, {});
            const V_ = { notices: r?.notices ?? [], house: r?.house ?? [], snoozes: r?.snoozes ?? [],
                         categories: r?.categories ?? [] };
            saveDateNotices(user_id, V_);
            setDateNotices(V_);
        } catch { /* keep the cached copy */ }
    }

    // This person's choice for a special date or a date shared with them:
    // { notice_days } sets how early (null clears it, back to the default), and
    // { hidden: true } hides a house date. Needs a connection; throws so the
    // caller can say so.
    async function setDateNotice(subject_cid, choice) {
        await send(COMMANDS.ORGANIZER_SET_DATE_NOTICE, { subject_cid, ...choice });
        await refreshDateNotices();
    }

    // Put a Coming Up line away until `until_at` ('YYYY-MM-DD HH:MM'), or for
    // good (SNOOZE_DISMISS), or bring it back (null). Kept on the server, so every device of this person's
    // agrees; needs a connection, and throws so the caller can say so. The sync
    // first: a reminder made a moment ago is not on the server yet, and one
    // that is not there cannot be snoozed.
    async function setSnooze(R_, until_at) {
        if (until_at) await sync();
        // A repeating to-do is dismissed only until its next time (dismissedUntil).
        if (until_at === SNOOZE_DISMISS) until_at = dismissedUntil(R_, houseToday(settings)) ?? SNOOZE_DISMISS;
        await send(COMMANDS.ORGANIZER_SET_SNOOZE, {
            subject_cid: R_.subject_cid, starts_at: snoozeStart(R_),
            ...(until_at === SNOOZE_DISMISS ? { dismissed: true } : { until_at }),
        });
        await refreshDateNotices();
    }

    // Add a category, or change one's name (everyone's) or colour (this
    // person's). Kept on the server, so this needs a connection and throws.
    // Answers with its cid.
    async function saveCategory(fields) {
        const { category_cid } = await send(COMMANDS.ORGANIZER_SAVE_CATEGORY, fields);
        await refreshDateNotices();
        return category_cid;
    }

    // A sync sends every pending change, so it supersedes one already scheduled.
    // Awaiting it is how a reader of the SERVER (the Archived page) sees changes
    // made a moment ago, before the scheduled sync would have sent them.
    async function sync() {
        clearTimeout(syncTimer.current);
        if (!connected || !user_id || !hydratedRef.current) return;
        try {
            setEntries(await syncEntries(send, user_id));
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
        hydrateEntries().then(loaded => {
            if (cancelled) return;
            hydratedRef.current = true;
            setEntries(loaded);
            setHydrated(true);
            // Hydrating may have moved an older client's collapse map to its new key.
            setCollapsed(loadCollapsed(ORGANIZER_COLLAPSED_KEY));
            setDateNotices(loadDateNotices(user_id));
            sync();
            refreshDateNotices();
        });
        return () => { cancelled = true; };
    }, [connected, user_id]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => () => clearTimeout(syncTimer.current), []);

    // Live re-sync when the server reports an entry changed.
    useSubscribeOrganizerEvents((data) => {
        if (data?.owner_user_id && user_id && data.owner_user_id !== user_id) return;
        // This person's own notices and snoozes, chosen on another device, or
        // the server's categories, changed by anyone.
        if (data?.choices) { refreshDateNotices(); return; }
        sync();
    });

    // ── Mutations (on-device storage is the source of truth) ─────────────────

    function commit(updater) {
        if (!hydratedRef.current) return;
        setEntries(prev => {
            const next = updater(prev);
            saveEntries(next);
            return next;
        });
        scheduleSync();
    }

    function patchEntry(entry_id, patch) {
        commit(prev => prev.map(c =>
            c.entry_id === entry_id ? { ...c, ...patch, updated_at: now(), dirty: 1 } : c
        ));
    }

    function patchItems(entry_id, itemUpdater) {
        commit(prev => prev.map(c =>
            c.entry_id === entry_id
                ? { ...c, items: itemUpdater(c.items || []), updated_at: now(), dirty: 1 }
                : c
        ));
    }

    // Single-item helpers, shared by a to-do entry and the High Priority entry so
    // both routes mutate items the same way.
    function patchItem(entry_id, item_id, patch) {
        patchItems(entry_id, items => items.map(it => it.item_id === item_id ? { ...it, ...patch } : it));
    }
    function toggleItemField(entry_id, item_id, field) {
        patchItems(entry_id, items => items.map(it => it.item_id === item_id ? { ...it, [field]: it[field] ? 0 : 1 } : it));
    }

    // A new entry goes after every other. `fields` overrides the factory's
    // defaults (the Quick Note button's typed title and body). Returns the entry so the
    // caller can focus it.
    function _nextSort() {
        return loadEntries().reduce((m, c) => Math.max(m, c.sort ?? 0), 0) + 1;
    }
    function addEntry(type, fields = {}) {
        const entry = { ...makeEntry(type, user_id, _nextSort()), ...fields };
        commit(prev => [...prev, entry]);
        return entry;
    }

    // Append an item to a to-do entry. Returns it so the caller can focus it.
    function addItem(entry_id, text = '') {
        const item = makeItem(text);
        patchItems(entry_id, items => [...items, item]);
        return item;
    }

    // Drag-reorder whole entries: move the dragged entry within `ordered` (the list
    // the caller is drawing), then renumber those entries' `sort` 1..N — bumping
    // only those whose position actually changed, so unrelated entries are not
    // needlessly re-synced.
    function reorderEntries(ordered, from, to) {
        const next = [...ordered];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        const sortById = new Map(next.map((c, i) => [c.entry_id, i + 1]));
        commit(prev => prev.map(c => {
            const sort = sortById.get(c.entry_id);
            return sort == null || sort === c.sort
                ? c
                : { ...c, sort, updated_at: now(), dirty: 1 };
        }));
    }

    // Drag-reorder to-do items within one entry (array order is the item order).
    function reorderItems(entry_id, from, to) {
        patchItems(entry_id, items => {
            const arr = [...items];
            const [moved] = arr.splice(from, 1);
            arr.splice(to, 0, moved);
            return arr;
        });
    }

    // Move a to-do item to another entry: splice it out of the source and append
    // to the target, marking both dirty so the change syncs (each entry is its own
    // sync unit). The item — with its done/priority state — is looked up fresh
    // from `prev` so a concurrent text edit isn't clobbered. A null `to_entry_id`
    // drops the item into a brand-new to-do list, which is returned.
    function moveItem(from_entry_id, item_id, to_entry_id) {
        if (to_entry_id === from_entry_id) return null;
        const newEntry = to_entry_id == null ? makeEntry('todo', user_id, _nextSort()) : null;
        commit(prev => {
            const src = prev.find(c => c.entry_id === from_entry_id);
            const moving = (src?.items || []).find(it => it.item_id === item_id);
            if (!moving) return prev;
            const dropped = prev.map(c => c.entry_id === from_entry_id
                ? { ...c, items: (c.items || []).filter(it => it.item_id !== item_id), updated_at: now(), dirty: 1 }
                : c);
            if (newEntry) return [...dropped, { ...newEntry, items: [moving] }];
            return dropped.map(c => c.entry_id === to_entry_id
                ? { ...c, items: [...(c.items || []), moving], updated_at: now(), dirty: 1 }
                : c);
        });
        return newEntry;
    }

    // ── Delete / archive ─────────────────────────────────────────────────────

    function deleteEntry(entry_id) {
        patchEntry(entry_id, { deleted: 1 });
    }
    // Takes a LIST, as archiveItems does: "Delete completed" is one commit.
    function deleteItems(entry_id, item_ids) {
        patchItems(entry_id, items => items.filter(it => !item_ids.includes(it.item_id)));
    }

    // Archiving stamps archived/_at/_by and bumps updated_at; the entry leaves the
    // working set on the next sync and lives in the server archive. Restoring
    // brings it back into the working set through the normal sync.
    function archiveEntryById(entry_id) {
        commit(prev => prev.map(c => c.entry_id === entry_id ? archiveEntry(c, user_id) : c));
    }
    function restoreEntry(entry) {
        const restored = unarchiveEntry(entry);
        commit(prev => [...prev.filter(c => c.entry_id !== restored.entry_id), restored]);
    }

    // Archive to-do items — works offline. Drop them from the active list and tag
    // their ids in `archive_item_ids`, which rides the next sync; the server
    // archives those ids (keeping them in history) before pruning removed rows.
    // Takes a LIST: "Archive completed" is one commit, not one per item.
    function archiveItems(entry_id, item_ids) {
        commit(prev => prev.map(c =>
            c.entry_id === entry_id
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

    // ── Collapse (local UI preference; the map stores only collapsed entries) ──

    function toggleCollapsed(entry_id) {
        setCollapsed(prev => {
            const next = { ...prev };
            if (next[entry_id]) delete next[entry_id]; else next[entry_id] = true;
            saveCollapsed(ORGANIZER_COLLAPSED_KEY, next);
            return next;
        });
    }

    const visible      = useMemo(() => visibleEntries(entries, user_id), [entries, user_id]);
    const dates        = useMemo(() => visibleDates(entries, user_id), [entries, user_id]);
    // The visible to-do lists, whose items with a due date are on the Calendar
    // and Coming Up (utils/dates.js dateRows).
    const todos        = useMemo(() => visible.filter(c => c.type === 'todo'), [visible]);
    const highPriority = useMemo(() => highPriorityItems(visible), [visible]);

    // ★ The Organizer switch (features.organizer, user 2026-11-23) — notes and
    // reminders alike, by the rule every switch follows: off removes the way
    // to ADD, never the way to REACH. `create`: may anything new be added.
    // `shown`: is the Organizer offered at all — while on, or while this
    // person has something in it. Holidays and special dates are the SERVER's,
    // not this person's, so off they are left out altogether: otherwise any
    // holiday set switched on would keep the Organizer and Coming Up showing,
    // and the switch would do nothing.
    const create = useFeature('organizer');
    const shown  = create || visible.length > 0 || dates.length > 0;
    const notices = useMemo(() => create ? dateNotices : { ...dateNotices, house: [] }, [create, dateNotices]);

    const value = {
        entries, hydrated, visible, highPriority, user_id, create, shown, users,
        dates, todos, dateNotices: notices, setDateNotice, setSnooze, refreshDateNotices,
        send, categories: dateNotices.categories, saveCategory,
        sync,
        patchEntry, patchItems, patchItem, toggleItemField,
        addEntry, addItem, reorderEntries, reorderItems, moveItem,
        deleteEntry, deleteItems, archiveEntryById, restoreEntry, archiveItems,
        collapsed, toggleCollapsed,
    };

    return <OrganizerContext.Provider value={value}>{children}</OrganizerContext.Provider>;
}
