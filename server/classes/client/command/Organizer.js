// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, actingUserId } from './_shared.js';
import { COMMANDS, ERRORS, EVENTS } from '../../../../shared/Shared.js';
import { buildCid, log } from '../../../../shared/Utils.js';
import { ENTITY } from '../../../../shared/cid.js';
import { CATEGORY_COLORS, MAX_CATEGORY_NAME } from '../../../../shared/Categories.js';
import { canSeeEntry } from '../../../../shared/EntryAccess.js';
import {
    dateProblem, ymdOf, parseYmd, isClock, isMoment, NOTICE_DAYS, DEFAULT_HOUSE_NOTICE_DAYS,
    repeatFields, isRepeating, NO_REPEAT,
} from '../../../../shared/DateRules.js';

// ============================================================================
// ORGANIZER HANDLERS — local-first organizer entries (text notes, to-do lists);
// this is the sync + per-entry share backend
// ============================================================================

// Every house date a person sees: the server's own special dates and the
// holidays of every set switched on. Sets overlap (New Year's Day is in more
// than one), and a date that falls on the same day under the same name is ONE
// line on the Organizer, the first one the calendar lists.
function _houseDates(app) {
    const seen = new Set();
    return app.Calendar.offeredRules().filter(R_ => {
        const key = [R_.name, R_.rule, R_.month, R_.day, R_.weekday, R_.nth, R_.year, R_.rule_offset_days].join('|');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

export function organizerHandlers(app) {

    // shared_with on the wire is null | 'all' | number[]; stored as TEXT.
    function _serializeShare(shared_with) {
        if (shared_with === 'all')        return 'all';
        if (Array.isArray(shared_with))   return JSON.stringify(shared_with);
        return null;
    }

    // A date's own fields (design/Dates_Design.md §3.1), normalised from the wire
    // or a stored row. Last-write-wins like the title; checked by dateProblem.
    function _dateFields(src) {
        const text = v => (typeof v === 'string' && v !== '' ? v : null);
        return {
            start_date:     text(src.start_date),
            start_time:     text(src.start_time),
            end_date:       text(src.end_date),
            end_time:       text(src.end_time),
            notice_days:    src.notice_days != null ? Number(src.notice_days) : null,
            ...repeatFields(src),
            // A note on one year of a holiday or special date (migration 5035).
            special_date_cid: text(src.special_date_cid),
            category_cid:     text(src.category_cid),
        };
    }

    // Those same columns, for the statement that writes them.
    const _DATE_COLUMNS = Object.keys(_dateFields({}));

    // The skipped days of a repeating reminder, as real days in order.
    function _skipDays(list) {
        return [...new Set((Array.isArray(list) ? list : []).filter(parseYmd))].sort();
    }

    // The stored TEXT back to the wire's null | 'all' | id[].
    function _shareOf(text) {
        if (text === 'all') return 'all';
        if (!text)          return null;
        try { return JSON.parse(text); } catch { return null; }
    }

    function _deserialize(row) {
        const shared_with = _shareOf(row.shared_with);
        // items are sourced from organizer_item via _attachItems on every read path;
        // text entries have none. The old items JSON column has been dropped.
        return {
            entry_id:       row.entry_id,
            owner_user_id: row.owner_user_id,
            type:          row.type,
            title:         row.title,
            body:          row.body ?? '',
            items:         [],
            shared_with,
            sort:          row.sort ?? 0,
            updated_at:    Number(row.updated_at),
            deleted:       row.deleted ? 1 : 0,
            archived:      row.archived ? 1 : 0,                      // user-owned, synced
            archived_at:   row.archived_at != null ? Number(row.archived_at) : null,
            archived_by:   row.archived_by ?? null,
            conflict:      row.conflict ? 1 : 0,                      // server-set: unresolved merged sections
            ...(row.type === 'date' ? { ..._dateFields(row), skip_days: [] } : {}),
        };
    }

    // Is a new note's day one its special date falls on? A one-day, one-time
    // reminder on a date the server has (any date, a set switched off
    // included — Calendar.dateOf), on a day it falls in that year.
    function _fallsOn(c) {
        if (isRepeating(c) || c.end_date || c.start_time) return false;
        const year = Number(String(c.start_date ?? '').slice(0, 4));
        const day  = year ? app.Calendar.dateOf(c.special_date_cid, year) : null;
        return !!day && ymdOf(day) === c.start_date;
    }

    // The entry an item is on, or a refusal: an item whose entry this person
    // cannot see is not found, never forbidden. `where` narrows which items count.
    async function _requireItemVisible(item_id, user_id, where = '') {
        const entry = await app.Database.get(
            `SELECT e.* FROM organizer_item i JOIN organizer_entry e ON e.entry_id = i.entry_id
              WHERE i.item_id = ? ${where}`,
            [item_id]);
        if (!entry || !canSeeEntry(_deserialize(entry), user_id)) {
            throw new CommandError(ERRORS.NOT_FOUND, 'Item not found');
        }
    }

    // The date a person's own choice (a notice, a snooze) is about, or a refusal:
    // a special date the server offers, or a reminder this person can see. The
    // reminder's row comes back; a special date has none.
    async function _requireDate(subject_cid, user_id) {
        if (subject_cid.startsWith(`${ENTITY.SPECIAL_DATE}.`)) {
            if (!app.Calendar.ruleOf(subject_cid)) {
                throw new CommandError(ERRORS.NOT_FOUND, 'That date is no longer on the calendar');
            }
            return null;
        }
        if (!subject_cid.startsWith(`${ENTITY.ENTRY}.`)) {
            throw new CommandError(ERRORS.INVALID_REQUEST, 'Not a date');
        }
        const row = await app.Database.get(
            `SELECT * FROM organizer_entry WHERE entry_id = ? AND type = 'date' AND deleted = 0`, [subject_cid]);
        if (!row || !canSeeEntry(_deserialize(row), user_id)) {
            throw new CommandError(ERRORS.NOT_FOUND, 'Reminder not found');
        }
        return row;
    }

    // One person's own choices about their dates changed: their other devices
    // read them again.
    function _tellChoicesChanged(user_id) {
        app.broadcastEvent(EVENTS.ORGANIZER_CHANGED, { owner_user_id: user_id, choices: true }, { user_id });
    }

    async function _category(category_cid) {
        return await app.Database.get(
            `SELECT category_cid, name, color, kind FROM organizer_category WHERE category_cid = ?`, [category_cid]);
    }

    // Every category as one person sees it: the colour they chose, or the one it
    // was made with (migration 6004).
    async function _categoriesFor(user_id) {
        return await app.Database.all(
            `SELECT C.category_cid, C.name, COALESCE(M.color, C.color) AS color, C.kind
               FROM organizer_category C
               LEFT JOIN organizer_category_color M ON M.category_cid = C.category_cid AND M.user_id = ?`,
            [user_id ?? null]);
    }

    // canSeeEntry as a WHERE clause over organizer_entry `alias`, for a paged read:
    // a LIMIT must count only what this person can see, or everyone else's
    // archiving uses up their page. A shared list is stored as JSON text
    // (["User.…", …]), so a person is on it exactly when their QUOTED id is in
    // it. It only narrows the candidates — canSeeEntry still decides each row.
    function _visibleWhere(alias, user_id) {
        const quoted = JSON.stringify(String(user_id)).replace(/[\\%_]/g, c => `\\${c}`);
        return {
            sql:    `(${alias}.owner_user_id = ? OR ${alias}.shared_with = 'all' OR ${alias}.shared_with LIKE ? ESCAPE '\\')`,
            params: [user_id, `%${quoted}%`],
        };
    }

    // limit/offset as whole numbers in range, whatever was sent: SQLite reads a
    // negative LIMIT as "no limit", which would be the whole history in one reply.
    function _page(params, fallback, max) {
        return {
            limit:  Math.min(Math.max(parseInt(params.limit ?? fallback, 10) || fallback, 1), max),
            offset: Math.max(parseInt(params.offset ?? 0, 10) || 0, 0),
        };
    }

    // An archive read's kind: 'dates' is reminders, 'notes' everything else;
    // 'todo' and 'text' are one tab's each (the To-Dos and Notes tabs, user
    // 2026-12-09).
    const _KIND_WHERE = {
        dates: `AND e.type = 'date'`, notes: `AND e.type <> 'date'`,
        todo:  `AND e.type = 'todo'`, text:  `AND e.type = 'text'`,
    };

    // ── Phase 2 conflict-preserving 3-way merge ──────────────────────────────
    // base = what the pushing client last synced (ancestor); mine = the incoming
    // entry; theirs = the stored state. Concurrent edits are preserved, not
    // clobbered: text bodies become inline author sections, a to-do item edited
    // two ways becomes two rows. Falls back to last-write-wins when there's no
    // ancestor (a brand-new entry or a pre-base client).

    const _CONFLICT_HEADER = '⚠ Unresolved edits — keep what you want and delete the rest';

    function _normItem(it) {
        return { item_id: it.item_id, text: it.text ?? '', done: it.done ? 1 : 0,
                 high_priority: it.high_priority ? 1 : 0, ..._dueFields(it) };
    }

    // An item's due date (migration 5036), as stored: a real day or none; a
    // time only with a day; a notice only one of those offered. Something
    // malformed is dropped rather than refused — the item itself still syncs.
    // Its repeat goes with it (migration 5055): checking a repeating item off
    // moves the date and says when it was done, in one change.
    function _dueFields(it) {
        const due_date = parseYmd(it.due_date) ? it.due_date : null;
        const Repeat_  = due_date ? repeatFields(it) : { ...NO_REPEAT };
        const repeats  = Repeat_.repeat_unit != null;
        return {
            due_date,
            due_time:    due_date && isClock(it.due_time) ? it.due_time : null,
            notice_days: due_date && NOTICE_DAYS.includes(Number(it.notice_days)) ? Number(it.notice_days) : null,
            ...Repeat_,
            repeat_from:  !repeats ? null : it.repeat_from === 'done' ? 'done' : 'due',
            repeat_start: !repeats ? null : parseYmd(it.repeat_start) ? it.repeat_start : due_date,
            last_done_on: repeats && parseYmd(it.last_done_on) ? it.last_done_on : null,
        };
    }
    // Those same columns, for every statement that reads or writes them.
    const _DUE_COLUMNS = Object.keys(_dueFields({}));
    // Has the due date, or its repeat, changed between two copies of an item?
    function _dueChanged(a, b) {
        const A_ = _dueFields(a), B_ = _dueFields(b);
        return Object.keys(A_).some(k => A_[k] !== B_[k]);
    }
    // The due date merges on its own: whichever side changed it wins, mine when
    // both did — a date is not worth a duplicate row. `out` is the copy chosen
    // for everything else.
    function _withDue(out, b, m, t) {
        const src = b && !_dueChanged(b, m) ? t : m;
        return { ...out, ..._dueFields(src) };
    }
    // A client from before repeats sends an item without them, which must not
    // clear them: they are the stored copy's.
    function _knownRepeat(m, t) {
        if (m.repeat_unit !== undefined || !t) return m;
        const { due_date, due_time, notice_days, ...Repeat_ } = _dueFields(t);
        return { ...m, ...Repeat_ };
    }
    // Short shared tag linking the two copies of a conflict.
    function _shortId() {
        return Math.random().toString(36).slice(2, 6).toUpperCase();
    }
    // Mine's chosen version of an item — stamped with the editor so the next
    // conflict can attribute it. Carries no conflict marker, so editing an item
    // is what clears its conflict marker.
    function _mineItem(m, user_id) {
        return { ..._normItem(m), edited_by: user_id };
    }
    // Keep a stored ("theirs") item, carrying its author plus any conflict marker
    // + group forward so a duplicate stays marked across syncs until resolved.
    function _keepTheirs(t) {
        const o = _normItem(t);
        o.edited_by = t.edited_by ?? null;
        if (t.conflict) { o.conflict = 1; o.conflict_group = t.conflict_group ?? null; }
        return o;
    }
    // A meaningful (conflict-driving) content change — text or done state.
    function _itemChanged(a, b) {
        return (a.text ?? '') !== (b.text ?? '') || (a.done ? 1 : 0) !== (b.done ? 1 : 0);
    }

    // Resolve user_id → display name for section headers.
    async function _namesFor(ids) {
        const uniq = [...new Set(ids.filter(Boolean))];
        if (uniq.length === 0) return new Map();
        const ph   = uniq.map(() => '?').join(', ');
        const rows = await app.Database.all(
            `SELECT user_id, display_name, email FROM user_account WHERE user_id IN (${ph})`, uniq);
        return new Map(rows.map(r => [r.user_id, r.display_name || r.email || 'Someone']));
    }

    // Text body 3-way → { body, conflict }.
    function _mergeBody(base, mineBody, theirsBody, theirsUpdatedAt, mineName, theirsName) {
        if (!base) return { body: mineBody ?? '', conflict: 0 };
        const B = base.body ?? '', M = mineBody ?? '', T = theirsBody ?? '';
        const serverChanged = T !== B && Number(theirsUpdatedAt) > Number(base.updated_at);
        const mineChanged   = M !== B;
        if (serverChanged && mineChanged && M !== T) {
            return {
                body: `${_CONFLICT_HEADER}\n\n── ${theirsName} ──\n${T}\n\n── ${mineName} ──\n${M}`,
                conflict: 1,
            };
        }
        if (serverChanged && !mineChanged) return { body: T, conflict: 0 };
        return { body: M, conflict: 0 };
    }

    // To-do items 3-way (union by item_id) → { items, conflict }. Mine's order is
    // preserved; concurrently-added items append. A same-item divergence keeps
    // theirs and adds mine as a duplicate row (tagged); edit-vs-delete keeps the
    // edit.
    function _mergeItems(base, mineItems, theirsItems, mineUser, mineNewer) {
        const theirs = Array.isArray(theirsItems) ? theirsItems : [];
        const theirsMap = new Map(theirs.map(it => [it.item_id, it]));
        const known  = it => _knownRepeat(it, theirsMap.get(it.item_id));
        const mine   = (Array.isArray(mineItems) ? mineItems : []).map(known);
        if (!base) return { items: mine.map(it => _mineItem(it, mineUser)), conflict: 0 };

        const baseMap   = new Map((base.items || []).map(it => [it.item_id, known(it)]));
        const out  = [];
        const seen = new Set();

        for (const m of mine) {
            seen.add(m.item_id);
            const b = baseMap.get(m.item_id);
            const t = theirsMap.get(m.item_id);
            if (t) {
                const mChanged = !b || _itemChanged(b, m);
                const tChanged = !b || _itemChanged(b, t);
                const mDue     = !b || _dueChanged(b, m);
                if (t.conflict) {
                    out.push(_keepTheirs(t));                                          // divergence already captured on theirs → keep it, don't mint a new pair
                } else if (mChanged && tChanged && _itemChanged(m, t)) {
                    const cg = _shortId();                                             // same-item conflict → mark BOTH copies
                    out.push({ ..._keepTheirs(t), conflict: 1, conflict_group: cg });
                    out.push({ ..._mineItem(m, mineUser), item_id: buildCid(ENTITY.ITEM), conflict: 1, conflict_group: cg });
                } else if (mChanged) {
                    out.push(_withDue(_mineItem(m, mineUser), b, m, t));               // mine changed → mine (clears conflict)
                } else if (mDue) {
                    out.push({ ..._keepTheirs(t), ..._dueFields(m) });                 // only my due date changed → theirs with it
                } else {
                    out.push(_keepTheirs(t));                                          // theirs changed (or neither)
                }
            } else if (!b) {
                out.push(_mineItem(m, mineUser));                                      // I added it
            } else if (_itemChanged(b, m) || _dueChanged(b, m)) {
                out.push(_mineItem(m, mineUser));                                      // they deleted, I edited → keep mine
            }
            // else: they deleted, I didn't touch → drop
        }
        for (const t of theirs) {
            if (seen.has(t.item_id)) continue;
            const b = baseMap.get(t.item_id);
            if (!b) out.push(_keepTheirs(t));                                          // they added concurrently → keep
            else if (_itemChanged(b, t) || _dueChanged(b, t)) out.push(_keepTheirs(t)); // I deleted, they edited → keep theirs
            // else: I deleted, they didn't touch → drop
        }

        // A conflict is resolved once only one copy of a group survives (the user
        // edited or deleted the other) — clear the marker on the lone survivor.
        const counts = {};
        for (const it of out) if (it.conflict_group) counts[it.conflict_group] = (counts[it.conflict_group] || 0) + 1;
        for (const it of out) {
            if (it.conflict_group && counts[it.conflict_group] < 2) { it.conflict = 0; it.conflict_group = null; }
        }

        // high_priority is a user-owned, last-write-wins marker — never
        // merged or conflict-driving. The text/done merge above keeps the "theirs"
        // copy for an unchanged-text item, which would revert a marker-only toggle
        // (e.g. starring an item), so re-assert mine's markers on any surviving
        // item the pushing client still has when mine is the newer entry.
        if (mineNewer) {
            const mineMap = new Map(mine.map(it => [it.item_id, it]));
            for (const it of out) {
                const m = mineMap.get(it.item_id);
                if (m && !it.conflict) it.high_priority = m.high_priority ? 1 : 0;
            }
        }
        return { items: out, conflict: out.some(it => it.conflict) ? 1 : 0 };
    }

    // Compute the final stored state of one entry from base / mine / theirs.
    // Body and items merge per above; other fields are last-write-wins by
    // updated_at.
    async function _resolveEntry(c, existing, user_id) {
        const mineNewer = !existing || Number(c.updated_at) >= Number(existing.updated_at);
        const pick = (a, b) => (mineNewer ? a : b);

        if (!existing) {
            return {
                type: c.type, title: c.title ?? null, body: c.body ?? null,
                items: Array.isArray(c.items) ? c.items.map(_normItem) : [],
                shared_with_ser: _serializeShare(c.shared_with), sort: c.sort ?? 0,
                updated_at: c.updated_at, deleted: c.deleted ? 1 : 0, archived: c.archived ? 1 : 0,
                archived_at: c.archived_at ?? null, archived_by: c.archived_by ?? null,
                edited_by: user_id, conflict: 0,
                ..._dateFields(c),
            };
        }

        let body = pick(c.body ?? null, existing.body ?? null);
        let items = Array.isArray(c.items) ? c.items.map(_normItem) : [];
        let conflict = 0;

        // A date's details are a body like a text note's, merged the same way.
        if (!c.deleted && (c.type === 'text' || c.type === 'date') && c.base) {
            const names = await _namesFor([user_id, existing.edited_by]);
            const r = _mergeBody(c.base, c.body, existing.body,
                existing.updated_at, names.get(user_id) || 'You', names.get(existing.edited_by) || 'Someone');
            body = r.body; conflict = r.conflict;
        } else if (!c.deleted && c.type === 'todo' && c.base) {
            const theirsItems = await app.Database.all(
                `SELECT item_id, text, done, high_priority, conflict, edited_by, conflict_group, ${_DUE_COLUMNS.join(', ')}
                   FROM organizer_item WHERE entry_id = ? AND archived = 0 ORDER BY sort`,
                [c.entry_id]);
            const r = _mergeItems(c.base, c.items, theirsItems, user_id, mineNewer);
            items = r.items; conflict = r.conflict;
        }

        return {
            type: c.type,
            title: pick(c.title ?? null, existing.title ?? null),
            body,
            items,
            shared_with_ser: mineNewer ? _serializeShare(c.shared_with) : existing.shared_with,
            sort: pick(c.sort ?? 0, existing.sort ?? 0),
            updated_at: Math.max(Number(c.updated_at), Number(existing.updated_at)),
            deleted: pick(c.deleted ? 1 : 0, existing.deleted ? 1 : 0),
            archived: pick(c.archived ? 1 : 0, existing.archived ? 1 : 0),
            archived_at: pick(c.archived_at ?? null, existing.archived_at ?? null),
            archived_by: pick(c.archived_by ?? null, existing.archived_by ?? null),
            edited_by: user_id, conflict,
            ...(mineNewer ? _dateFields(c) : _dateFields(existing)),
        };
    }

    // A repeating reminder's skipped days, merged as a SET: what this client added
    // and put back since it last synced (`base`), over what is stored — so two
    // people skipping different days keep both. One that does not send them (a
    // client from before repeats) changes nothing; one that no longer repeats has
    // none.
    async function _writeSkips(c, m) {
        const entry_id = c.entry_id;
        if (m.repeat_unit == null || m.deleted) {
            await app.Database.run(`DELETE FROM organizer_date_skip WHERE entry_id = ?`, [entry_id]);
            return;
        }
        if (c.skip_days === undefined) return;
        const mine = _skipDays(c.skip_days), base = _skipDays(c.base?.skip_days);
        for (const day of base.filter(d => !mine.includes(d))) {
            await app.Database.run(`DELETE FROM organizer_date_skip WHERE entry_id = ? AND skip_day = ?`, [entry_id, day]);
        }
        for (const day of mine.filter(d => !base.includes(d))) {
            await app.Database.run(
                `INSERT INTO organizer_date_skip (entry_id, skip_day) VALUES (?, ?) ON CONFLICT DO NOTHING`, [entry_id, day]);
        }
    }

    // Reconcile an entry's organizer_item rows to the merged item set. Upserts each
    // (carrying conflict / edited_by) and prunes active rows no longer present —
    // archived rows are never pruned, preserving per-item archive history.
    async function _writeItems(entry_id, items, updated_at, user_id) {
        const barred = await _barredMoves(entry_id, items, user_id);
        items = items.filter(it => !barred.has(it.item_id));
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            if (!it.item_id) continue;
            await app.Database.run(
                `INSERT INTO organizer_item (item_id, entry_id, text, done, high_priority, sort, updated_at, conflict, edited_by, conflict_group,
                                             ${_DUE_COLUMNS.join(', ')})
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${_DUE_COLUMNS.map(() => '?').join(', ')})
                 ON CONFLICT (item_id) DO UPDATE SET
                     entry_id        = EXCLUDED.entry_id,
                     text           = EXCLUDED.text,
                     done           = EXCLUDED.done,
                     high_priority  = EXCLUDED.high_priority,
                     sort           = EXCLUDED.sort,
                     updated_at     = EXCLUDED.updated_at,
                     conflict       = EXCLUDED.conflict,
                     edited_by      = EXCLUDED.edited_by,
                     conflict_group = EXCLUDED.conflict_group,
                     ${_DUE_COLUMNS.map(c => `${c} = EXCLUDED.${c}`).join(', ')}`,
                [it.item_id, entry_id, it.text ?? null, it.done ? 1 : 0, it.high_priority ? 1 : 0,
                 i, updated_at, it.conflict ? 1 : 0, it.edited_by ?? null, it.conflict_group ?? null,
                 ...(D_ => _DUE_COLUMNS.map(c => D_[c]))(_dueFields(it))]
            );
        }
        // removed-names: (both deletes) only a person's own snooze names an item,
        // and it goes with it — nothing ever has to say what the item was called.
        const ids = items.map(it => it.item_id).filter(Boolean);
        if (ids.length) {
            const ph = ids.map(() => '?').join(', ');
            await app.Database.run(
                `DELETE FROM organizer_item WHERE entry_id = ? AND archived = 0 AND item_id NOT IN (${ph})`,
                [entry_id, ...ids]);
        } else {
            await app.Database.run(`DELETE FROM organizer_item WHERE entry_id = ? AND archived = 0`, [entry_id]);
        }
    }

    // An item id already living on ANOTHER entry is a move (pageOrganizer's moveItem
    // keeps the id), and the upsert above takes it off that entry. That is only
    // the caller's to do where they could have written the source entry
    // themselves — visible to them — or knowing an id would pull an item out of
    // anyone's private entry. Barred ids are dropped from this write, so the
    // source keeps its item.
    async function _barredMoves(entry_id, items, user_id) {
        const ids = items.map(it => it.item_id).filter(Boolean);
        const barred = new Set();
        if (!ids.length) return barred;
        const ph   = ids.map(() => '?').join(', ');
        const rows = await app.Database.all(
            `SELECT item_id, entry_id FROM organizer_item WHERE entry_id <> ? AND item_id IN (${ph})`,
            [entry_id, ...ids]);
        const allowed = new Map();
        for (const r of rows) {
            if (!allowed.has(r.entry_id)) {
                const src = await app.Database.get(`SELECT * FROM organizer_entry WHERE entry_id = ?`, [r.entry_id]);
                allowed.set(r.entry_id, !src || canSeeEntry(_deserialize(src), user_id));
            }
            if (!allowed.get(r.entry_id)) {
                log(app, 'WARN', 'Organizer', `Refused moving item ${r.item_id} out of entry ${r.entry_id} for ${user_id}`);
                barred.add(r.item_id);
            }
        }
        return barred;
    }

    // Archive specific to-do items (the entry's `archive_item_ids`, which ride the
    // normal sync so archiving works offline). Snapshots the entry title for
    // history. Must run BEFORE _writeItems so the archived rows escape its
    // active-row prune.
    async function _archiveItems(entry_id, item_ids, entry_title, user_id) {
        for (const id of item_ids) {
            if (!id) continue;
            await app.Database.run(
                `UPDATE organizer_item SET archived = 1, archived_at = ?, archived_by = ?, entry_title = ?
                  WHERE item_id = ? AND entry_id = ? AND archived = 0`,
                [Date.now(), user_id, entry_title ?? null, id, entry_id]);
        }
    }

    // Phase 2 read cutover: source each to-do entry's items from organizer_item rows
    // (active, archived = 0) in sort order, replacing the JSON-derived items.
    // One batched query for all the entries. Mutates the entry objects in place.
    // A reminder's skipped days are rows of their own too, and come the same way.
    async function _attachItems(entries) {
        const repeating = entries.filter(c => c.type === 'date' && c.repeat_unit != null);
        if (repeating.length) {
            const skips = await app.Database.all(
                `SELECT entry_id, skip_day FROM organizer_date_skip
                  WHERE entry_id IN (${repeating.map(() => '?').join(', ')}) ORDER BY skip_day`,
                repeating.map(c => c.entry_id));
            for (const c of repeating) c.skip_days = skips.filter(S_ => S_.entry_id === c.entry_id).map(S_ => S_.skip_day);
        }
        const todoIds = entries.filter(c => c.type === 'todo').map(c => c.entry_id);
        if (todoIds.length === 0) return entries;
        const ph   = todoIds.map(() => '?').join(', ');
        const rows = await app.Database.all(
            `SELECT item_id, entry_id, text, done, high_priority, sort, conflict, edited_by, conflict_group,
                    ${_DUE_COLUMNS.join(', ')}
               FROM organizer_item
              WHERE archived = 0 AND entry_id IN (${ph})
              ORDER BY entry_id, sort`,
            todoIds
        );
        // Resolve author names for the conflict rows so each copy can say who it
        // came from.
        const names  = await _namesFor(rows.filter(r => r.conflict).map(r => r.edited_by));
        const byEntry = new Map();
        for (const r of rows) {
            const arr  = byEntry.get(r.entry_id) || [];
            const item = { item_id: r.item_id, text: r.text ?? '', done: r.done ? 1 : 0,
                           high_priority: r.high_priority ? 1 : 0, ..._dueFields(r) };
            if (r.conflict) {
                item.conflict       = 1;
                item.conflict_group = r.conflict_group ?? null;
                item.editor_name    = names.get(r.edited_by) || null;
            }
            arr.push(item);
            byEntry.set(r.entry_id, arr);
        }
        for (const c of entries) {
            if (c.type === 'todo') c.items = byEntry.get(c.entry_id) || [];
        }
        return entries;
    }

    // Upsert one entry: 3-way merge against the stored entry (read → resolve →
    // write), then reconcile its organizer_item rows. The resolved values already
    // incorporate "theirs", so the upsert is unconditional (no last-write-wins
    // guard). Shared by ORGANIZER_SYNC and the AI create/add-items tools so there's
    // one write path.
    async function _upsertEntry(c, user_id) {
        const existing = await app.Database.get(`SELECT * FROM organizer_entry WHERE entry_id = ?`, [c.entry_id]);
        // An entry another person keeps private is not this caller's to write.
        // Skipped rather than refused, so one stale entry (unshared since the
        // client last synced) does not fail the rest of the sync.
        if (existing && !canSeeEntry(_deserialize(existing), user_id)) {
            log(app, 'WARN', 'Organizer', `Refused a write to entry ${c.entry_id}: not visible to ${user_id}`);
            return null;
        }
        // A new entry belongs to whoever made it, which need not be who is signed
        // in: a phone two people use can still hold one that the first made
        // offline. Stored under this caller it would be theirs, private text and
        // all. Skipped, so the phone keeps it for its owner.
        if (!existing && c.owner_user_id != null && c.owner_user_id !== user_id) {
            log(app, 'WARN', 'Organizer', `Refused new entry ${c.entry_id} from ${user_id}: it belongs to someone else`);
            return null;
        }
        // The client's clock decides last-write-wins, so a time in the future
        // would win every comparison after it — the owner's later edits to the
        // title or sharing would lose to it indefinitely. No edit is newer than now.
        const now = Date.now();
        if (Number(c.updated_at) > now) c = { ...c, updated_at: now };

        // ★ DELETING, SHARING, ARCHIVING AND THE TYPE ARE THE OWNER'S. Someone a
        // entry is shared with edits its text and items; the app offers them
        // nothing else (cardNote.jsx isOwner), and the server holds the same
        // line. A push that tries to delete or retype it is skipped like the
        // invisible entry above: the sync's reply carries the stored entry back.
        if (existing && existing.owner_user_id !== user_id) {
            if ((c.deleted && !existing.deleted) || c.type !== existing.type) {
                log(app, 'WARN', 'Organizer', `Refused a delete or type change to entry ${c.entry_id}: ${user_id} is not its owner`);
                return null;
            }
            c = {
                ...c,
                deleted:     existing.deleted ? 1 : 0,
                shared_with: _deserialize(existing).shared_with,
                archived:    existing.archived ? 1 : 0,
                archived_at: existing.archived_at ?? null,
                archived_by: existing.archived_by ?? null,
            };
        }
        // A note on a holiday or special date is tied to it when it is made,
        // and stays tied: a later push cannot move it to another date.
        if (c.type === 'date') {
            c = { ...c, special_date_cid: existing ? (existing.special_date_cid ?? null) : (c.special_date_cid || null) };
            if (!existing && c.special_date_cid && !_fallsOn(c)) {
                log(app, 'WARN', 'Organizer', `Refused note ${c.entry_id} for ${user_id}: ${c.special_date_cid} does not fall on ${c.start_date}`);
                return null;
            }
        }
        // A category deleted since the phone last heard is none. A client from
        // before categories does not send the field, which must not clear it.
        if (c.type === 'date') {
            if (c.category_cid === undefined) c = { ...c, category_cid: existing?.category_cid ?? null };
            else if (c.category_cid && !await _category(c.category_cid)) c = { ...c, category_cid: null };
        }
        // One from before repeats says `repeats_yearly` instead. That can still
        // turn every year on or off, and leaves any other repeat alone.
        if (c.type === 'date' && c.repeat_unit === undefined && existing?.repeat_unit
            && !(existing.repeat_unit === 'year' && Number(existing.repeat_every) === 1)) {
            c = { ...c, ...repeatFields(existing) };
        }
        // A date the editor would refuse never syncs in (the editor asks the same
        // dateProblem). Skipped like the refusals above; the client keeps it.
        if (c.type === 'date' && !c.deleted) {
            const why = dateProblem(_dateFields(c));
            if (why) {
                log(app, 'WARN', 'Organizer', `Refused date ${c.entry_id} for ${user_id}: ${why}`);
                return null;
            }
        }
        const m = await _resolveEntry(c, existing, user_id);

        await app.Database.run(
            `INSERT INTO organizer_entry (entry_id, owner_user_id, type, title, body, shared_with, sort, updated_at, deleted, archived, archived_at, archived_by, edited_by, conflict,
                                          ${_DATE_COLUMNS.join(', ')})
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${_DATE_COLUMNS.map(() => '?').join(', ')})
             ON CONFLICT (entry_id) DO UPDATE SET
                 type        = EXCLUDED.type,
                 title       = EXCLUDED.title,
                 body        = EXCLUDED.body,
                 shared_with = EXCLUDED.shared_with,
                 sort        = EXCLUDED.sort,
                 updated_at  = EXCLUDED.updated_at,
                 deleted     = EXCLUDED.deleted,
                 archived    = EXCLUDED.archived,
                 archived_at = EXCLUDED.archived_at,
                 archived_by = EXCLUDED.archived_by,
                 edited_by   = EXCLUDED.edited_by,
                 conflict    = EXCLUDED.conflict,
                 ${_DATE_COLUMNS.map(k => `${k} = EXCLUDED.${k}`).join(', ')}`,
            [
                c.entry_id, user_id, m.type, m.title,
                m.body, m.shared_with_ser, m.sort,
                m.updated_at, m.deleted,
                m.archived, m.archived_at, m.archived_by, m.edited_by, m.conflict,
                ..._DATE_COLUMNS.map(k => m[k]),
            ]
        );

        if (m.type === 'date') await _writeSkips(c, m);

        // Write the merged items to organizer_item (authoritative store after
        // cutover); a text note or deleted entry clears its active rows.
        if (m.type === 'todo' && !m.deleted) {
            // Archive any items the client tagged (offline-capable) before the
            // prune, so they're retired to history rather than deleted.
            if (Array.isArray(c.archive_item_ids) && c.archive_item_ids.length) {
                await _archiveItems(c.entry_id, c.archive_item_ids, m.title, user_id);
            }
            await _writeItems(c.entry_id, m.items, m.updated_at, user_id);
        } else {
            // removed-names: only a person's own snooze names an item (_writeItems).
            await app.Database.run(`DELETE FROM organizer_item WHERE entry_id = ? AND archived = 0`, [c.entry_id]);
        }
        return m;
    }

    // Read one entry back (deserialized + items) for an AI write tool to return,
    // and broadcast ORGANIZER_CHANGED so connected clients re-sync live.
    async function _returnEntry(entry_id, owner_user_id) {
        app.broadcastEvent(EVENTS.ORGANIZER_CHANGED, { owner_user_id });
        const row  = await app.Database.get(`SELECT * FROM organizer_entry WHERE entry_id = ?`, [entry_id]);
        const entry = _deserialize(row);
        await _attachItems([entry]);
        return entry;
    }

    return {

        // One round trip: upsert the client's changed entries (last-write-wins on
        // updated_at), then return every entry visible to the user — including
        // tombstones so deletes propagate to their other devices.
        //
        // ★ A client from before the organizer rename (migration 5005) still calls
        // `note.sync` with `cards`. That command no longer exists, so its sync fails
        // and throws BEFORE it writes its cache: its unsynced edits wait until the
        // tab reloads and the new client converts them (utils/organizer.js). It must
        // never RECEIVE `entries` — it matches by card_id, finds none, and drops them.
        [COMMANDS.ORGANIZER_SYNC]: async (params, user) => {
            const user_id  = actingUserId(params, user);
            if (!user_id) throw new CommandError(ERRORS.MISSING_PARAMS, 'user_id required');
            const incoming = Array.isArray(params.entries) ? params.entries : [];

            for (const c of incoming) {
                if (!c.entry_id || c.updated_at == null) continue;
                await _upsertEntry(c, user_id);   // read → 3-way merge → write (shared path)
            }

            // Active sync window: only non-archived entries (incl. tombstones so
            // deletes propagate). Archived entries live on the server and are
            // pulled on demand via ORGANIZER_GET_ARCHIVED — keeps the device holding
            // just the recent working set.
            const rows  = await app.Database.all(`SELECT * FROM organizer_entry WHERE archived = 0`);
            const entries = rows.map(_deserialize).filter(c => canSeeEntry(c, user_id));
            await _attachItems(entries);   // items sourced from organizer_item (cutover)
            return { entries };
        },

        // AI interface — create a text or to-do entry. Routes through the shared
        // _upsertEntry write path; the server mints the ids and timestamps so the
        // AI never has to. The human client still creates via organizer.sync.
        [COMMANDS.ORGANIZER_CREATE]: {
            manifest: {
                description: 'Create a new organizer entry for the user. type "text" makes a text note ' +
                    '(use body); type "todo" makes a to-do list (use items, an array of ' +
                    '{ text, done? }). Returns the created entry.',
                effect: 'write',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner user id' },
                    type:    { type: 'string', required: true, enum: ['text', 'todo'], description: 'Entry kind' },
                    title:   { type: 'string', description: 'Entry title' },
                    body:    { type: 'string', description: 'Body text (text entries)' },
                    items:   { type: 'array', description: 'To-do items: array of { text, done? } (todo entries)' },
                },
                returns: { entry: 'the created entry' },
            },
            handler: async (params, user) => {
                const user_id = actingUserId(params, user);
                if (!user_id) throw new CommandError(ERRORS.MISSING_PARAMS, 'user_id required');
                const now   = Date.now();
                const items = params.type === 'todo' && Array.isArray(params.items)
                    ? params.items.filter(it => it && it.text != null).map(it => ({
                        item_id:       buildCid(ENTITY.ITEM),
                        text:          String(it.text),
                        done:          it.done ? 1 : 0,
                        high_priority: it.high_priority ? 1 : 0,
                    }))
                    : [];
                const entry = {
                    entry_id:       buildCid(ENTITY.ENTRY),
                    owner_user_id: user_id,
                    type:          params.type,
                    title:         params.title ?? null,
                    body:          params.body ?? null,
                    items,
                    updated_at:    now,
                };
                await _upsertEntry(entry, user_id);
                return { entry: await _returnEntry(entry.entry_id, user_id) };
            },
        },

        // AI interface — append to-do items to an existing to-do entry the user can
        // see. Reuses _upsertEntry; existing items are read back and the new ones
        // appended (server-minted ids), so nothing is lost.
        [COMMANDS.ORGANIZER_ADD_ITEMS]: {
            manifest: {
                description: 'Append to-do items to an existing to-do entry. items is an array of ' +
                    '{ text, done? }. Returns the updated entry.',
                effect: 'write',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                    entry_id: { type: 'string', required: true, description: 'Target to-do entry id' },
                    items:   { type: 'array', required: true, description: 'Items to append: array of { text, done? }' },
                },
                returns: { entry: 'the updated entry' },
            },
            handler: async (params, user) => {
                const user_id = actingUserId(params, user);
                const row     = await app.Database.get(`SELECT * FROM organizer_entry WHERE entry_id = ?`, [params.entry_id]);
                if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'entry not found');
                const existing = _deserialize(row);
                if (!canSeeEntry(existing, user_id)) throw new CommandError(ERRORS.FORBIDDEN, 'not visible to user');
                if (existing.type !== 'todo')    throw new CommandError(ERRORS.INVALID_REQUEST, 'entry is not a to-do');

                await _attachItems([existing]);                 // current items (organizer_item is authoritative)
                const added = (Array.isArray(params.items) ? params.items : [])
                    .filter(it => it && it.text != null).map(it => ({
                        item_id:       buildCid(ENTITY.ITEM),
                        text:          String(it.text),
                        done:          it.done ? 1 : 0,
                        high_priority: it.high_priority ? 1 : 0,
                    }));
                const entry = {
                    entry_id:       existing.entry_id,
                    owner_user_id: existing.owner_user_id,
                    type:          'todo',
                    title:         existing.title,
                    body:          existing.body,
                    items:         [...existing.items, ...added],
                    updated_at:    Date.now(),
                };
                await _upsertEntry(entry, user_id);
                return { entry: await _returnEntry(entry.entry_id, existing.owner_user_id) };
            },
        },

        // AI interface — list the user's active (non-archived) entries so the AI can
        // find an entry's id by its title before, e.g., appending items to it. Mirrors
        // the visibility rules of the archived reads.
        [COMMANDS.ORGANIZER_GET_ACTIVE]: {
            manifest: {
                description: 'List the user\'s active (non-archived) notes and to-dos, most recently ' +
                    'updated first. Use this to find an entry\'s id by its title before adding items ' +
                    'to it. Read-only.',
                effect: 'read',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                },
                returns: { entries: 'array of active entries, each with id, title, type and items' },
            },
            handler: async (params, user) => {
                const user_id = actingUserId(params, user);
                const rows    = await app.Database.all(
                    `SELECT * FROM organizer_entry WHERE archived = 0 AND deleted = 0 ORDER BY updated_at DESC`
                );
                const entries = rows.map(_deserialize).filter(c => canSeeEntry(c, user_id));
                await _attachItems(entries);   // items from organizer_item (cutover)
                return { entries };
            },
        },

        // Paged archive history — entries the user archived (not deleted), most
        // recently archived first. Modeled on the event_log paged-history query.
        // The active working set comes from ORGANIZER_SYNC; this is the on-demand
        // server-backed tail behind the Archived view toggle.
        [COMMANDS.ORGANIZER_GET_ARCHIVED]: {
            manifest: {
                description: 'List archived (not deleted) notes, to-dos and reminders the user can ' +
                    'see, most recently archived first. Paged via limit/offset. Read-only history.',
                effect: 'read',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                    kind:    { type: 'string', enum: ['notes', 'dates', 'todo', 'text'], description: 'Only notes and to-dos, only reminders, only to-do lists or only text notes (default all)' },
                    limit:   { type: 'integer', min: 1, max: 200, description: 'Page size (default 50)' },
                    offset:  { type: 'integer', min: 0, description: 'Rows to skip (default 0)' },
                },
                returns: { entries: 'array of archived entries, newest-archived first' },
            },
            handler: async (params, user) => {
                const user_id = actingUserId(params, user);
                const { limit, offset } = _page(params, 50, 200);
                // The kind and who can see it are asked IN the query, so the
                // page is this person's newest of that kind — not the server's
                // newest of every kind, filtered afterwards.
                const vis  = _visibleWhere('e', user_id);
                const rows = await app.Database.all(
                    `SELECT e.* FROM organizer_entry e
                      WHERE e.archived = 1 AND e.deleted = 0 ${_KIND_WHERE[params.kind] ?? ''} AND ${vis.sql}
                      ORDER BY e.archived_at DESC
                      LIMIT ? OFFSET ?`,
                    [...vis.params, limit, offset]
                );
                const entries = rows.map(_deserialize).filter(c => canSeeEntry(c, user_id));
                await _attachItems(entries);   // items from organizer_item (cutover)
                const names = await _namesFor(entries.map(c => c.archived_by));
                for (const c of entries) c.archived_by_name = names.get(c.archived_by) || null;
                return { entries };
            },
        },

        // Restore an archived item — it rejoins its entry's active list on the next
        // sync (active reads include only archived = 0).
        [COMMANDS.ORGANIZER_UNARCHIVE_ITEM]: async (params, user) => {
            requireParams(params, ['item_id']);
            await _requireItemVisible(params.item_id, actingUserId(params, user));
            await app.Database.run(
                `UPDATE organizer_item SET archived = 0, archived_at = NULL, archived_by = NULL, entry_title = NULL
                  WHERE item_id = ?`,
                [params.item_id]
            );
            return { ok: true };
        },

        // Delete an archived entry from the Archived view. Archived entries are outside
        // the sync window, so the client cannot tombstone one through organizer.sync the
        // way it deletes a live entry; this is that same delete, done here. Owner
        // only, as a live entry's delete is. Soft, like every entry delete (deleted =
        // 1), and its active item rows go with it as _upsertEntry does for a deleted
        // entry; items archived on their own stay in their history.
        [COMMANDS.ORGANIZER_DELETE_ARCHIVED]: async (params, user) => {
            requireParams(params, ['entry_id']);
            const row = await app.Database.get(
                `SELECT * FROM organizer_entry WHERE entry_id = ? AND archived = 1 AND deleted = 0`, [params.entry_id]);
            if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'Archived entry not found');
            if (row.owner_user_id !== actingUserId(params, user)) {
                throw new CommandError(ERRORS.FORBIDDEN, 'Only the owner can delete an entry');
            }
            await app.Database.run(`UPDATE organizer_entry SET deleted = 1, updated_at = ? WHERE entry_id = ?`,
                [Date.now(), params.entry_id]);
            await app.Database.run(`DELETE FROM organizer_date_skip WHERE entry_id = ?`, [params.entry_id]);
            // removed-names: only a person's own snooze names an item (_writeItems).
            await app.Database.run(`DELETE FROM organizer_item WHERE entry_id = ? AND archived = 0`, [params.entry_id]);
            return { ok: true };
        },

        // Delete one archived to-do item for good. Anyone who can see its entry may,
        // as anyone who can see a live entry may delete its items.
        [COMMANDS.ORGANIZER_DELETE_ARCHIVED_ITEM]: async (params, user) => {
            requireParams(params, ['item_id']);
            await _requireItemVisible(params.item_id, actingUserId(params, user), 'AND i.archived = 1');
            // removed-names: only a person's own snooze names an item (_writeItems).
            await app.Database.run(`DELETE FROM organizer_item WHERE item_id = ? AND archived = 1`, [params.item_id]);
            return { ok: true };
        },

        // Paged archived-item history (newest first), scoped to entries the user can
        // see. Each carries its source entry title for context — the live title
        // from the organizer_entry table (so renames are reflected), falling back to the
        // entry_title snapshot taken when the item was archived.
        [COMMANDS.ORGANIZER_GET_ARCHIVED_ITEMS]: async (params, user) => {
            const user_id = actingUserId(params, user);
            const { limit, offset } = _page(params, 100, 300);
            const vis  = _visibleWhere('e', user_id);
            const rows = await app.Database.all(
                `SELECT i.item_id, i.entry_id, i.text, i.done, i.archived_at, i.archived_by, i.entry_title,
                        e.title, e.owner_user_id, e.shared_with
                   FROM organizer_item i JOIN organizer_entry e ON e.entry_id = i.entry_id
                  WHERE i.archived = 1 AND ${vis.sql}
                  ORDER BY i.archived_at DESC
                  LIMIT ? OFFSET ?`,
                [...vis.params, limit, offset]
            );
            const visible = rows.filter(r =>
                canSeeEntry({ owner_user_id: r.owner_user_id, shared_with: _shareOf(r.shared_with) }, user_id));
            const names = await _namesFor(visible.map(r => r.archived_by));
            const items = visible.map(r => ({
                item_id:          r.item_id,
                entry_id:          r.entry_id,
                text:             r.text ?? '',
                done:             r.done ? 1 : 0,
                entry_title:       r.title ?? r.entry_title ?? null,
                archived_at:      r.archived_at != null ? Number(r.archived_at) : null,
                archived_by_name: names.get(r.archived_by) || null,
            }));
            return { items };
        },

        // ── Dates: a person's notices (design/Dates_Design.md §3.2, §6) ──────────
        // A row is a choice this person made: how early a house date or a date
        // shared with them reaches Coming Up, or — a house date only — that it is
        // hidden. `house` is EVERY date the server offers (the server's own special
        // dates and the holidays of every set switched on), with the fields its
        // rule reads so the phone can resolve its day offline
        // (shared/DateRules.js). A house date with no row is on Coming Up on the
        // day (user, 2026-11-23).
        [COMMANDS.ORGANIZER_GET_DATE_NOTICES]: async (params, user) => {
            const user_id = actingUserId(params, user);
            const notices = await app.Database.all(
                `SELECT subject_cid, notice_days, hidden FROM organizer_date_notice WHERE user_id = ?`, [user_id]);
            return {
                notices: notices.map(N_ => ({
                    subject_cid: N_.subject_cid,
                    notice_days: Number(N_.notice_days),
                    hidden:      N_.hidden ? 1 : 0,
                })),
                snoozes: await app.Database.all(
                    `SELECT subject_cid, until_at, starts_at FROM organizer_snooze WHERE user_id = ?`, [user_id]),
                // The server's one list, in this person's colours.
                categories: await _categoriesFor(user_id),
                house: _houseDates(app),
            };
        },

        // Set one notice, clear it (notice_days: null — back to the default), or
        // hide a house date (hidden: true, which keeps the notice it had). A
        // special date may be any one the server offers; a date entry must be one
        // shared WITH the caller — the owner's notice lives on the entry itself,
        // and a shared date cannot be hidden.
        [COMMANDS.ORGANIZER_SET_DATE_NOTICE]: async (params, user) => {
            requireParams(params, ['subject_cid']);
            const user_id     = actingUserId(params, user);
            const subject_cid = String(params.subject_cid);
            const hiding      = params.hidden === true;
            const clearing    = !hiding && params.notice_days == null;

            // Clearing the choice for a special date no longer offered is allowed.
            const gone = clearing && subject_cid.startsWith(`${ENTITY.SPECIAL_DATE}.`);
            const row  = gone ? null : await _requireDate(subject_cid, user_id);
            if (row?.owner_user_id === user_id) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Your own reminder keeps its notice on the reminder');
            }
            if (row && hiding) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Only a holiday or special date can be hidden');
            }

            if (clearing) {
                await app.Database.run(
                    `DELETE FROM organizer_date_notice WHERE user_id = ? AND subject_cid = ?`, [user_id, subject_cid]);
                _tellChoicesChanged(user_id);
                return { ok: true };
            }
            if (hiding) {
                await app.Database.run(
                    `INSERT INTO organizer_date_notice (user_id, subject_cid, notice_days, hidden) VALUES (?, ?, ?, 1)
                     ON CONFLICT (user_id, subject_cid) DO UPDATE SET hidden = 1`,
                    // A hidden date has no notice in force; this only fills the column.
                    [user_id, subject_cid, DEFAULT_HOUSE_NOTICE_DAYS]);
                _tellChoicesChanged(user_id);
                return { ok: true };
            }
            const notice_days = Number(params.notice_days);
            if (!NOTICE_DAYS.includes(notice_days)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Not one of the notices offered');
            }
            await app.Database.run(
                `INSERT INTO organizer_date_notice (user_id, subject_cid, notice_days, hidden) VALUES (?, ?, ?, 0)
                 ON CONFLICT (user_id, subject_cid) DO UPDATE SET notice_days = EXCLUDED.notice_days, hidden = 0`,
                [user_id, subject_cid, notice_days]);
            _tellChoicesChanged(user_id);
            return { ok: true };
        },

        // Put one line of this person's Coming Up away until `until_at`, or for good
        // (dismissed: true, kept with no until_at — migration 5054), or bring it
        // back (neither). `starts_at` is the start they saw, so moving
        // the reminder ends the snooze (migration 5048). Which times are offered
        // is the app's (utils/dates.js snoozeOptions).
        [COMMANDS.ORGANIZER_SET_SNOOZE]: async (params, user) => {
            requireParams(params, ['subject_cid']);
            const user_id     = actingUserId(params, user);
            const subject_cid = String(params.subject_cid);
            const dismissing  = params.dismissed === true;

            if (!dismissing && params.until_at == null) {
                await app.Database.run(
                    `DELETE FROM organizer_snooze WHERE user_id = ? AND subject_cid = ?`, [user_id, subject_cid]);
                _tellChoicesChanged(user_id);
                return { ok: true };
            }

            const { starts_at } = params;
            const until_at = dismissing ? null : params.until_at;
            if (!(dismissing || isMoment(until_at)) || !(parseYmd(starts_at) || isMoment(starts_at))) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Not a time to snooze until');
            }
            if (subject_cid.startsWith(`${ENTITY.ITEM}.`)) {
                await _requireItemVisible(subject_cid, user_id, 'AND i.archived = 0 AND i.due_date IS NOT NULL');
            } else {
                await _requireDate(subject_cid, user_id);
            }
            await app.Database.run(
                `INSERT INTO organizer_snooze (user_id, subject_cid, until_at, starts_at) VALUES (?, ?, ?, ?)
                 ON CONFLICT (user_id, subject_cid) DO UPDATE SET until_at = EXCLUDED.until_at, starts_at = EXCLUDED.starts_at`,
                [user_id, subject_cid, until_at, starts_at]);
            _tellChoicesChanged(user_id);
            return { ok: true };
        },

        // ── Categories: the colours of the Calendar (shared/Categories.js) ────────
        // One list for the whole server, kept by anyone with the Organizer; the
        // colour each wears is the caller's own (migration 6004). A new one's
        // colour is where everyone starts, and is never changed after. The three
        // with a kind are always there: only their colour changes.
        [COMMANDS.ORGANIZER_SAVE_CATEGORY]: async (params, user) => {
            requireParams(params, ['color']);
            const user_id = actingUserId(params, user);
            const color   = String(params.color);
            if (!CATEGORY_COLORS.includes(color)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, 'Not one of the colors offered');
            }
            const existing = params.category_cid
                ? (await _categoriesFor(user_id)).find(C_ => C_.category_cid === String(params.category_cid)) : null;
            if (params.category_cid && !existing) {
                throw new CommandError(ERRORS.NOT_FOUND, 'That category was deleted');
            }
            const name = existing?.kind ? null : String(params.name ?? '').trim();
            if (name !== null) {
                if (!name || name.length > MAX_CATEGORY_NAME) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, `A category needs a name of up to ${MAX_CATEGORY_NAME} characters`);
                }
                const others = await app.Database.all(`SELECT category_cid, name FROM organizer_category WHERE kind IS NULL`);
                if (others.some(C_ => C_.category_cid !== existing?.category_cid
                                   && C_.name.toLowerCase() === name.toLowerCase())) {
                    throw new CommandError(ERRORS.INVALID_REQUEST, `There is already a category called ${name}`);
                }
            }
            if (!existing) {
                const category_cid = buildCid(ENTITY.CATEGORY);
                await app.Database.run(
                    `INSERT INTO organizer_category (category_cid, name, color, kind) VALUES (?, ?, ?, NULL)`,
                    [category_cid, name, color]);
                app.broadcastEvent(EVENTS.ORGANIZER_CHANGED, { choices: true });
                return { category_cid };
            }
            const { category_cid } = existing;
            const renamed   = name !== existing.name;
            const recolored = color !== existing.color;
            await app.Database.transaction(async (tx) => {
                if (renamed) {
                    await tx.run(`UPDATE organizer_category SET name = ? WHERE category_cid = ?`, [name, category_cid]);
                }
                if (recolored) {
                    await tx.run(
                        `INSERT INTO organizer_category_color (user_id, category_cid, color) VALUES (?, ?, ?)
                         ON CONFLICT (user_id, category_cid) DO UPDATE SET color = EXCLUDED.color`,
                        [user_id, category_cid, color]);
                }
            });
            // A name is everyone's to hear about, a colour only this person's.
            if (renamed)        app.broadcastEvent(EVENTS.ORGANIZER_CHANGED, { choices: true });
            else if (recolored) _tellChoicesChanged(user_id);
            return { category_cid };
        },

        // `reminders`: how many are in it — everyone's, as a count alone, since
        // other people's reminders are not the caller's to read. They stay, in
        // no category (CidReferences, after this command).
        [COMMANDS.ORGANIZER_DELETE_CATEGORY]: async (params) => {
            requireParams(params, ['category_cid']);
            const category_cid = String(params.category_cid);
            const existing = await _category(category_cid);
            if (!existing)     throw new CommandError(ERRORS.NOT_FOUND, 'That category was deleted');
            if (existing.kind) throw new CommandError(ERRORS.INVALID_REQUEST, 'This one is always there; only its color can be changed');
            const used = await app.Database.get(
                `SELECT COUNT(*) AS n FROM organizer_entry WHERE category_cid = ? AND deleted = 0`, [category_cid]);
            if (params.force ?? true) {
                // removed-names: only a reminder names a category, and it is
                // emptied with it — nothing ever has to say what it was called.
                await app.Database.run(`DELETE FROM organizer_category WHERE category_cid = ?`, [category_cid]);
                app.broadcastEvent(EVENTS.ORGANIZER_CHANGED, { choices: true });
            }
            return { reminders: Number(used?.n ?? 0) };
        },

    };
}
