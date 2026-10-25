// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, actingUserId } from './_shared.js';
import { COMMANDS, ERRORS, EVENTS, CAP } from '../../../../shared/Shared.js';
import { buildCid, log } from '../../../../shared/Utils.js';
import { ENTITY } from '../../../../shared/cid.js';
import { noteTextLocked } from '../../../../shared/Notes.js';
import path from 'path';

// ============================================================================
// NOTE HANDLERS — local-first notes; this is the sync + per-card share backend
// ============================================================================

export function noteHandlers(app) {

    // shared_with on the wire is null | 'all' | number[]; stored as TEXT.
    function _serializeShare(shared_with) {
        if (shared_with === 'all')        return 'all';
        if (Array.isArray(shared_with))   return JSON.stringify(shared_with);
        return null;
    }

    function _deserialize(row) {
        let shared_with = null;
        if (row.shared_with === 'all')    shared_with = 'all';
        else if (row.shared_with)         { try { shared_with = JSON.parse(row.shared_with); } catch { shared_with = null; } }
        // items are sourced from note_item via _attachItems on every read path;
        // text cards have none. The note.items JSON column has been dropped.
        return {
            card_id:       row.card_id,
            owner_user_id: row.owner_user_id,
            type:          row.type,
            title:         row.title,
            body:          row.body ?? '',
            items:         [],
            shared_with,
            sort:          row.sort ?? 0,
            updated_at:    Number(row.updated_at),
            deleted:       row.deleted ? 1 : 0,
            flagged:       row.flagged ? 1 : 0,                       // user-owned, synced
            reply:         row.reply ?? null,                        // user-owned, synced (AI reads)
            status:        row.status ?? null,                       // AI-owned, display-only
            status_at:     row.status_at != null ? Number(row.status_at) : null,
            archived:      row.archived ? 1 : 0,                      // user-owned, synced
            archived_at:   row.archived_at != null ? Number(row.archived_at) : null,
            archived_by:   row.archived_by ?? null,
            conflict:      row.conflict ? 1 : 0,                      // server-set: unresolved merged sections
        };
    }

    function _canSee(card, user_id) {
        if (card.owner_user_id === user_id)   return true;
        if (card.shared_with === 'all')       return true;
        if (Array.isArray(card.shared_with))  return card.shared_with.includes(user_id);
        return false;
    }

    // ── Phase 2 conflict-preserving 3-way merge ──────────────────────────────
    // base = what the pushing client last synced (ancestor); mine = the incoming
    // card; theirs = the stored state. Concurrent edits are preserved, not
    // clobbered: text bodies become inline author sections, a to-do item edited
    // two ways becomes two rows. Falls back to last-write-wins when there's no
    // ancestor (a brand-new card or a pre-base client).

    const _CONFLICT_HEADER = '⚠ Unresolved edits — keep what you want and delete the rest';

    function _normItem(it) {
        return { item_id: it.item_id, text: it.text ?? '', done: it.done ? 1 : 0, flagged: it.flagged ? 1 : 0,
                 high_priority: it.high_priority ? 1 : 0 };
    }
    // Short shared tag linking the two copies of a conflict.
    function _shortId() {
        return Math.random().toString(36).slice(2, 6).toUpperCase();
    }
    // Mine's chosen version of an item — stamped with the editor so the next
    // conflict can attribute it. Carries no conflict marker, so editing an item
    // is what clears its flag.
    function _mineItem(m, user_id) {
        return { ..._normItem(m), edited_by: user_id };
    }
    // Keep a stored ("theirs") item, carrying its author plus any conflict marker
    // + group forward so a duplicate stays flagged across syncs until resolved.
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
        const mine   = Array.isArray(mineItems)   ? mineItems   : [];
        const theirs = Array.isArray(theirsItems) ? theirsItems : [];
        if (!base) return { items: mine.map(it => _mineItem(it, mineUser)), conflict: 0 };

        const baseMap   = new Map((base.items || []).map(it => [it.item_id, it]));
        const theirsMap = new Map(theirs.map(it => [it.item_id, it]));
        const out  = [];
        const seen = new Set();

        for (const m of mine) {
            seen.add(m.item_id);
            const b = baseMap.get(m.item_id);
            const t = theirsMap.get(m.item_id);
            if (t) {
                const mChanged = !b || _itemChanged(b, m);
                const tChanged = !b || _itemChanged(b, t);
                if (t.conflict) {
                    out.push(_keepTheirs(t));                                          // divergence already captured on theirs → keep it, don't mint a new pair
                } else if (mChanged && tChanged && _itemChanged(m, t)) {
                    const cg = _shortId();                                             // same-item conflict → flag BOTH copies
                    out.push({ ..._keepTheirs(t), conflict: 1, conflict_group: cg });
                    out.push({ ..._mineItem(m, mineUser), item_id: buildCid(ENTITY.ITEM), conflict: 1, conflict_group: cg });
                } else if (mChanged) {
                    out.push(_mineItem(m, mineUser));                                  // mine changed → mine (clears conflict)
                } else {
                    out.push(_keepTheirs(t));                                          // theirs changed (or neither)
                }
            } else if (!b) {
                out.push(_mineItem(m, mineUser));                                      // I added it
            } else if (_itemChanged(b, m)) {
                out.push(_mineItem(m, mineUser));                                      // they deleted, I edited → keep mine
            }
            // else: they deleted, I didn't touch → drop
        }
        for (const t of theirs) {
            if (seen.has(t.item_id)) continue;
            const b = baseMap.get(t.item_id);
            if (!b) out.push(_keepTheirs(t));                                          // they added concurrently → keep
            else if (_itemChanged(b, t)) out.push(_keepTheirs(t));                     // I deleted, they edited → keep theirs
            // else: I deleted, they didn't touch → drop
        }

        // A conflict is resolved once only one copy of a group survives (the user
        // edited or deleted the other) — clear the marker on the lone survivor.
        const counts = {};
        for (const it of out) if (it.conflict_group) counts[it.conflict_group] = (counts[it.conflict_group] || 0) + 1;
        for (const it of out) {
            if (it.conflict_group && counts[it.conflict_group] < 2) { it.conflict = 0; it.conflict_group = null; }
        }

        // flagged / high_priority are user-owned, last-write-wins markers — never
        // merged or conflict-driving. The text/done merge above keeps the "theirs"
        // copy for an unchanged-text item, which would revert a marker-only toggle
        // (e.g. starring an item), so re-assert mine's markers on any surviving
        // item the pushing client still has when mine is the newer card.
        if (mineNewer) {
            const mineMap = new Map(mine.map(it => [it.item_id, it]));
            for (const it of out) {
                const m = mineMap.get(it.item_id);
                if (m && !it.conflict) {
                    it.flagged       = m.flagged ? 1 : 0;
                    it.high_priority = m.high_priority ? 1 : 0;
                }
            }
        }
        return { items: out, conflict: out.some(it => it.conflict) ? 1 : 0 };
    }

    // Compute the final stored state of one card from base / mine / theirs.
    // Body and items merge per above; other fields are last-write-wins by
    // updated_at. status / status_at stay AI-owned (handled outside this).
    async function _resolveCard(c, existing, user_id) {
        const mineNewer = !existing || Number(c.updated_at) >= Number(existing.updated_at);
        const pick = (a, b) => (mineNewer ? a : b);

        if (!existing) {
            return {
                type: c.type, title: c.title ?? null, body: c.body ?? null,
                items: Array.isArray(c.items) ? c.items.map(_normItem) : [],
                shared_with_ser: _serializeShare(c.shared_with), sort: c.sort ?? 0,
                updated_at: c.updated_at, deleted: c.deleted ? 1 : 0, flagged: c.flagged ? 1 : 0,
                reply: c.reply ?? null, archived: c.archived ? 1 : 0,
                archived_at: c.archived_at ?? null, archived_by: c.archived_by ?? null,
                edited_by: user_id, conflict: 0,
            };
        }

        let body = pick(c.body ?? null, existing.body ?? null);
        let items = Array.isArray(c.items) ? c.items.map(_normItem) : [];
        let conflict = 0;

        if (!c.deleted && c.type === 'text' && c.base) {
            const names = await _namesFor([user_id, existing.edited_by]);
            const r = _mergeBody(c.base, c.body, existing.body,
                existing.updated_at, names.get(user_id) || 'You', names.get(existing.edited_by) || 'Someone');
            body = r.body; conflict = r.conflict;
        } else if (!c.deleted && c.type === 'todo' && c.base) {
            const theirsItems = await app.Database.all(
                `SELECT item_id, text, done, flagged, high_priority, conflict, edited_by, conflict_group FROM note_item WHERE card_id = ? AND archived = 0 ORDER BY sort`,
                [c.card_id]);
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
            flagged: pick(c.flagged ? 1 : 0, existing.flagged ? 1 : 0),
            reply: pick(c.reply ?? null, existing.reply ?? null),
            archived: pick(c.archived ? 1 : 0, existing.archived ? 1 : 0),
            archived_at: pick(c.archived_at ?? null, existing.archived_at ?? null),
            archived_by: pick(c.archived_by ?? null, existing.archived_by ?? null),
            edited_by: user_id, conflict,
        };
    }

    // Reconcile a card's note_item rows to the merged item set. Upserts each
    // (carrying conflict / edited_by) and prunes active rows no longer present —
    // archived rows are never pruned, preserving per-item archive history.
    async function _writeItems(card_id, items, updated_at, user_id, can_flag) {
        const barred = await _barredMoves(card_id, items, user_id, can_flag);
        items = items.filter(it => !barred.has(it.item_id));
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            if (!it.item_id) continue;
            await app.Database.run(
                `INSERT INTO note_item (item_id, card_id, text, done, flagged, high_priority, sort, updated_at, conflict, edited_by, conflict_group)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (item_id) DO UPDATE SET
                     card_id        = EXCLUDED.card_id,
                     text           = EXCLUDED.text,
                     done           = EXCLUDED.done,
                     flagged        = EXCLUDED.flagged,
                     high_priority  = EXCLUDED.high_priority,
                     sort           = EXCLUDED.sort,
                     updated_at     = EXCLUDED.updated_at,
                     conflict       = EXCLUDED.conflict,
                     edited_by      = EXCLUDED.edited_by,
                     conflict_group = EXCLUDED.conflict_group`,
                [it.item_id, card_id, it.text ?? null, it.done ? 1 : 0, it.flagged ? 1 : 0, it.high_priority ? 1 : 0,
                 i, updated_at, it.conflict ? 1 : 0, it.edited_by ?? null, it.conflict_group ?? null]
            );
        }
        const ids = items.map(it => it.item_id).filter(Boolean);
        if (ids.length) {
            const ph = ids.map(() => '?').join(', ');
            await app.Database.run(
                `DELETE FROM note_item WHERE card_id = ? AND archived = 0 AND item_id NOT IN (${ph})`,
                [card_id, ...ids]);
        } else {
            await app.Database.run(`DELETE FROM note_item WHERE card_id = ? AND archived = 0`, [card_id]);
        }
    }

    // An item id already living on ANOTHER card is a move (pageNotes' moveItem
    // keeps the id), and the upsert above takes it off that card. That is only
    // the caller's to do where they could have written the source card
    // themselves — visible to them, and not a flagged card whose items they may
    // not change — or knowing an id would pull an item out of anyone's private
    // or flagged card. Barred ids are dropped from this write, so the source
    // keeps its item.
    async function _barredMoves(card_id, items, user_id, can_flag) {
        const ids = items.map(it => it.item_id).filter(Boolean);
        const barred = new Set();
        if (!ids.length) return barred;
        const ph   = ids.map(() => '?').join(', ');
        const rows = await app.Database.all(
            `SELECT item_id, card_id FROM note_item WHERE card_id <> ? AND item_id IN (${ph})`,
            [card_id, ...ids]);
        const allowed = new Map();
        for (const r of rows) {
            if (!allowed.has(r.card_id)) {
                const src = await app.Database.get(`SELECT * FROM note WHERE card_id = ?`, [r.card_id]);
                const stored = src ? await _storedCard(src) : null;
                allowed.set(r.card_id, !stored || (_canSee(stored, user_id) && !noteTextLocked(stored, can_flag)));
            }
            if (!allowed.get(r.card_id)) {
                log(app, 'WARN', 'Note', `Refused moving item ${r.item_id} out of card ${r.card_id} for ${user_id}`);
                barred.add(r.item_id);
            }
        }
        return barred;
    }

    // Archive specific to-do items (the card's `archive_item_ids`, which ride the
    // normal sync so archiving works offline). Snapshots the card title for
    // history. Must run BEFORE _writeItems so the archived rows escape its
    // active-row prune.
    async function _archiveItems(card_id, item_ids, card_title, user_id) {
        for (const id of item_ids) {
            if (!id) continue;
            await app.Database.run(
                `UPDATE note_item SET archived = 1, archived_at = ?, archived_by = ?, card_title = ?
                  WHERE item_id = ? AND card_id = ? AND archived = 0`,
                [Date.now(), user_id, card_title ?? null, id, card_id]);
        }
    }

    // Phase 2 read cutover: source each to-do card's items from note_item rows
    // (active, archived = 0) in sort order, replacing the JSON-derived items.
    // One batched query for all the cards. Mutates the card objects in place.
    async function _attachItems(cards) {
        const todoIds = cards.filter(c => c.type === 'todo').map(c => c.card_id);
        if (todoIds.length === 0) return cards;
        const ph   = todoIds.map(() => '?').join(', ');
        const rows = await app.Database.all(
            `SELECT item_id, card_id, text, done, flagged, high_priority, sort, conflict, edited_by, conflict_group
               FROM note_item
              WHERE archived = 0 AND card_id IN (${ph})
              ORDER BY card_id, sort`,
            todoIds
        );
        // Resolve author names for the conflict rows so each copy can say who it
        // came from.
        const names  = await _namesFor(rows.filter(r => r.conflict).map(r => r.edited_by));
        const byCard = new Map();
        for (const r of rows) {
            const arr  = byCard.get(r.card_id) || [];
            const item = { item_id: r.item_id, text: r.text ?? '', done: r.done ? 1 : 0, flagged: r.flagged ? 1 : 0,
                           high_priority: r.high_priority ? 1 : 0 };
            if (r.conflict) {
                item.conflict       = 1;
                item.conflict_group = r.conflict_group ?? null;
                item.editor_name    = names.get(r.edited_by) || null;
            }
            arr.push(item);
            byCard.set(r.card_id, arr);
        }
        for (const c of cards) {
            if (c.type === 'todo') c.items = byCard.get(c.card_id) || [];
        }
        return cards;
    }

    // Upsert one card: 3-way merge against the stored card (read → resolve →
    // write), then reconcile its note_item rows. The resolved values already
    // incorporate "theirs", so the upsert is unconditional (no last-write-wins
    // guard). status / status_at are AI-owned and stay omitted from the columns
    // + SET, so a client push can never overwrite what the AI wrote. Shared by
    // NOTE_SYNC and the AI create/add-items tools so there's one write path.
    async function _upsertCard(c, user_id, can_flag) {
        const existing = await app.Database.get(`SELECT * FROM note WHERE card_id = ?`, [c.card_id]);
        const stored   = existing ? await _storedCard(existing) : null;
        // A card another person keeps private is not this caller's to write.
        // Skipped rather than refused, so one stale card (unshared since the
        // client last synced) does not fail the rest of the sync.
        if (stored && !_canSee(stored, user_id)) {
            log(app, 'WARN', 'Note', `Refused a write to card ${c.card_id}: not visible to ${user_id}`);
            return null;
        }
        const locked = noteTextLocked(stored, can_flag);
        const m = await _resolveCard(c, existing, user_id);
        if (!can_flag) _keepStoredFlags(stored, m);
        if (locked)    _keepStoredText(stored, existing, m);

        await app.Database.run(
            `INSERT INTO note (card_id, owner_user_id, type, title, body, shared_with, sort, updated_at, deleted, flagged, reply, archived, archived_at, archived_by, edited_by, conflict)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (card_id) DO UPDATE SET
                 type        = EXCLUDED.type,
                 title       = EXCLUDED.title,
                 body        = EXCLUDED.body,
                 shared_with = EXCLUDED.shared_with,
                 sort        = EXCLUDED.sort,
                 updated_at  = EXCLUDED.updated_at,
                 deleted     = EXCLUDED.deleted,
                 flagged     = EXCLUDED.flagged,
                 reply       = EXCLUDED.reply,
                 archived    = EXCLUDED.archived,
                 archived_at = EXCLUDED.archived_at,
                 archived_by = EXCLUDED.archived_by,
                 edited_by   = EXCLUDED.edited_by,
                 conflict    = EXCLUDED.conflict`,
            [
                c.card_id, user_id, m.type, m.title,
                m.body, m.shared_with_ser, m.sort,
                m.updated_at, m.deleted, m.flagged, m.reply,
                m.archived, m.archived_at, m.archived_by, m.edited_by, m.conflict,
            ]
        );

        // Write the merged items to note_item (authoritative store after
        // cutover); a text note or deleted card clears its active rows.
        if (m.type === 'todo' && !m.deleted) {
            // Archive any items the client tagged (offline-capable) before the
            // prune, so they're retired to history rather than deleted.
            if (!locked && Array.isArray(c.archive_item_ids) && c.archive_item_ids.length) {
                await _archiveItems(c.card_id, c.archive_item_ids, m.title, user_id);
            }
            await _writeItems(c.card_id, m.items, m.updated_at, user_id, can_flag);
        } else {
            await app.Database.run(`DELETE FROM note_item WHERE card_id = ? AND archived = 0`, [c.card_id]);
        }
        return m;
    }

    function _canFlag(user) {
        return !!user?.caps?.has?.(CAP.DEV_TOOLS);
    }

    // A flag hands a note to the code agent as work, so only a holder of
    // dev.tools may set or clear one. The client hides the control from
    // everyone else; this is where that rule is enforced. Everyone else's
    // write keeps the flags as stored, and a new card or item starts unflagged.
    function _keepStoredFlags(stored, m) {
        m.flagged = stored?.flagged ? 1 : 0;
        const flags = new Map((stored?.items || []).map(it => [it.item_id, it.flagged ? 1 : 0]));
        for (const it of m.items) it.flagged = flags.get(it.item_id) ?? 0;
    }

    // On a flagged card (shared/Notes.js), someone without dev.tools keeps what
    // the agent reads as it stood: the title, the body, and the to-do items —
    // none added, removed or archived, no text changed. Their done and star
    // still land, as does everything else on the card.
    function _keepStoredText(stored, existing, m) {
        const mine = new Map(m.items.map(it => [it.item_id, it]));
        m.type     = stored.type;
        m.title    = existing.title ?? null;
        m.body     = existing.body ?? null;
        m.conflict = existing.conflict ? 1 : 0;
        m.items    = stored.items.map(s => {
            const it = mine.get(s.item_id);
            return it ? { ...s, done: it.done ? 1 : 0, high_priority: it.high_priority ? 1 : 0 } : s;
        });
    }

    // A stored card with its active to-do rows as stored — edited_by and the
    // conflict markers included, so a row written back unchanged stays unchanged.
    async function _storedCard(row) {
        const card = _deserialize(row);
        if (card.type === 'todo') {
            card.items = await app.Database.all(
                `SELECT item_id, text, done, flagged, high_priority, conflict, edited_by, conflict_group
                   FROM note_item WHERE card_id = ? AND archived = 0 ORDER BY sort`, [row.card_id]);
        }
        return card;
    }

    // Read one card back (deserialized + items) for an AI write tool to return,
    // and broadcast NOTES_CHANGED so connected clients re-sync live.
    async function _returnCard(card_id, owner_user_id) {
        app.broadcastEvent(EVENTS.NOTES_CHANGED, { owner_user_id });
        const row  = await app.Database.get(`SELECT * FROM note WHERE card_id = ?`, [card_id]);
        const card = _deserialize(row);
        await _attachItems([card]);
        return card;
    }

    return {

        // One round trip: upsert the client's changed cards (last-write-wins on
        // updated_at), then return every card visible to the user — including
        // tombstones so deletes propagate to their other devices.
        [COMMANDS.NOTE_SYNC]: async (params, user) => {
            const user_id  = actingUserId(params, user);
            if (!user_id) throw new CommandError(ERRORS.MISSING_PARAMS, 'user_id required');
            const can_flag = _canFlag(user);
            const incoming = Array.isArray(params.cards) ? params.cards : [];

            for (const c of incoming) {
                if (!c.card_id || c.updated_at == null) continue;
                await _upsertCard(c, user_id, can_flag);   // read → 3-way merge → write (shared path)
            }

            // Active sync window: only non-archived cards (incl. tombstones so
            // deletes propagate). Archived cards live on the server and are
            // pulled on demand via NOTE_GET_ARCHIVED — keeps the device holding
            // just the recent working set.
            const rows  = await app.Database.all(`SELECT * FROM note WHERE archived = 0`);
            const cards = rows.map(_deserialize).filter(c => _canSee(c, user_id));
            await _attachItems(cards);   // items sourced from note_item (cutover)
            return { cards };
        },

        // AI interface — create a text or to-do card. Routes through the shared
        // _upsertCard write path; the server mints the ids and timestamps so the
        // AI never has to. The human client still creates via note.sync.
        [COMMANDS.NOTE_CREATE]: {
            manifest: {
                description: 'Create a new note card for the user. type "text" makes a text note ' +
                    '(use body); type "todo" makes a to-do list (use items, an array of ' +
                    '{ text, done? }). Returns the created card.',
                effect: 'write',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner user id' },
                    type:    { type: 'string', required: true, enum: ['text', 'todo'], description: 'Card kind' },
                    title:   { type: 'string', description: 'Card title' },
                    body:    { type: 'string', description: 'Body text (text cards)' },
                    items:   { type: 'array', description: 'To-do items: array of { text, done? } (todo cards)' },
                },
                returns: { card: 'the created card' },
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
                        flagged:       it.flagged ? 1 : 0,
                        high_priority: it.high_priority ? 1 : 0,
                    }))
                    : [];
                const card = {
                    card_id:       buildCid(ENTITY.NOTE),
                    owner_user_id: user_id,
                    type:          params.type,
                    title:         params.title ?? null,
                    body:          params.body ?? null,
                    items,
                    updated_at:    now,
                };
                await _upsertCard(card, user_id, _canFlag(user));
                return { card: await _returnCard(card.card_id, user_id) };
            },
        },

        // AI interface — append to-do items to an existing to-do card the user can
        // see. Reuses _upsertCard; existing items are read back and the new ones
        // appended (server-minted ids), so nothing is lost.
        [COMMANDS.NOTE_ADD_ITEMS]: {
            manifest: {
                description: 'Append to-do items to an existing to-do card. items is an array of ' +
                    '{ text, done? }. Returns the updated card.',
                effect: 'write',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                    card_id: { type: 'string', required: true, description: 'Target to-do card id' },
                    items:   { type: 'array', required: true, description: 'Items to append: array of { text, done? }' },
                },
                returns: { card: 'the updated card' },
            },
            handler: async (params, user) => {
                const user_id = actingUserId(params, user);
                const row     = await app.Database.get(`SELECT * FROM note WHERE card_id = ?`, [params.card_id]);
                if (!row) throw new CommandError(ERRORS.NOT_FOUND, 'card not found');
                const existing = _deserialize(row);
                if (!_canSee(existing, user_id)) throw new CommandError(ERRORS.FORBIDDEN, 'not visible to user');
                if (existing.type !== 'todo')    throw new CommandError(ERRORS.INVALID_REQUEST, 'card is not a to-do');

                await _attachItems([existing]);                 // current items (note_item is authoritative)
                if (noteTextLocked(existing, _canFlag(user))) {
                    throw new CommandError(ERRORS.FORBIDDEN, 'card is flagged for the AI; only a developer can change its items');
                }
                const added = (Array.isArray(params.items) ? params.items : [])
                    .filter(it => it && it.text != null).map(it => ({
                        item_id:       buildCid(ENTITY.ITEM),
                        text:          String(it.text),
                        done:          it.done ? 1 : 0,
                        flagged:       it.flagged ? 1 : 0,
                        high_priority: it.high_priority ? 1 : 0,
                    }));
                const card = {
                    card_id:       existing.card_id,
                    owner_user_id: existing.owner_user_id,
                    type:          'todo',
                    title:         existing.title,
                    body:          existing.body,
                    items:         [...existing.items, ...added],
                    updated_at:    Date.now(),
                };
                await _upsertCard(card, user_id, _canFlag(user));
                return { card: await _returnCard(card.card_id, existing.owner_user_id) };
            },
        },

        // AI interface — list the user's active (non-archived) cards so the AI can
        // find a card's id by its title before, e.g., appending items to it. Mirrors
        // the visibility rules of the flagged/archived reads.
        [COMMANDS.NOTE_GET_ACTIVE]: {
            manifest: {
                description: 'List the user\'s active (non-archived) notes and to-dos, most recently ' +
                    'updated first. Use this to find a card\'s id by its title before adding items ' +
                    'to it. Read-only.',
                effect: 'read',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                },
                returns: { cards: 'array of active cards, each with id, title, type and items' },
            },
            handler: async (params, user) => {
                const user_id = actingUserId(params, user);
                const rows    = await app.Database.all(
                    `SELECT * FROM note WHERE archived = 0 AND deleted = 0 ORDER BY updated_at DESC`
                );
                const cards = rows.map(_deserialize).filter(c => _canSee(c, user_id));
                await _attachItems(cards);   // items from note_item (cutover)
                return { cards };
            },
        },

        // AI interface — read flagged notes/to-dos the user wants acted on.
        [COMMANDS.NOTE_GET_FLAGGED]: {
            manifest: {
                description: 'List notes and to-dos the user flagged for AI attention. ' +
                    'Returns cards where the card itself is flagged or any to-do item is flagged; ' +
                    'each card includes a flagged_items array. Read-only.',
                effect: 'read',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                },
                returns: { cards: 'array of flagged cards, each with a flagged_items array' },
            },
            handler: async (params, user) => {
                const user_id = actingUserId(params, user);
                const rows    = await app.Database.all(`SELECT * FROM note WHERE deleted = 0`);
                const visible = rows.map(_deserialize).filter(c => _canSee(c, user_id));
                await _attachItems(visible);   // items from note_item (cutover)
                const cards = [];
                for (const card of visible) {
                    const flagged_items = Array.isArray(card.items)
                        ? card.items.filter(it => it && it.flagged)
                        : [];
                    if (!card.flagged && flagged_items.length === 0) continue;
                    cards.push({ ...card, flagged_items });
                }
                return { cards };
            },
        },

        // Paged archive history — cards the user archived (not deleted), most
        // recently archived first. Modeled on the event_log paged-history query.
        // The active working set comes from NOTE_SYNC; this is the on-demand
        // server-backed tail behind the Archived view toggle.
        [COMMANDS.NOTE_GET_ARCHIVED]: {
            manifest: {
                description: 'List archived (not deleted) notes and to-dos for the user, most ' +
                    'recently archived first. Paged via limit/offset. Read-only history.',
                effect: 'read',
                params: {
                    user_id: { type: 'string', required: true, description: 'Owner/visibility user id' },
                    limit:   { type: 'integer', min: 1, max: 200, description: 'Page size (default 50)' },
                    offset:  { type: 'integer', min: 0, description: 'Rows to skip (default 0)' },
                },
                returns: { cards: 'array of archived cards, newest-archived first' },
            },
            handler: async (params, user) => {
                const user_id = actingUserId(params, user);
                const limit   = Math.min(params.limit ?? 50, 200);
                const offset  = params.offset ?? 0;
                const rows    = await app.Database.all(
                    `SELECT * FROM note
                      WHERE archived = 1 AND deleted = 0
                      ORDER BY archived_at DESC
                      LIMIT ? OFFSET ?`,
                    [limit, offset]
                );
                const cards = rows.map(_deserialize).filter(c => _canSee(c, user_id));
                await _attachItems(cards);   // items from note_item (cutover)
                const names = await _namesFor(cards.map(c => c.archived_by));
                for (const c of cards) c.archived_by_name = names.get(c.archived_by) || null;
                return { cards };
            },
        },

        // Restore an archived item — it rejoins its card's active list on the next
        // sync (active reads include only archived = 0).
        [COMMANDS.NOTE_UNARCHIVE_ITEM]: async (params, user) => {
            requireParams(params, ['item_id']);
            const card = await app.Database.get(
                `SELECT n.* FROM note_item ni JOIN note n ON n.card_id = ni.card_id WHERE ni.item_id = ?`,
                [params.item_id]);
            const stored = card ? await _storedCard(card) : null;
            if (!stored || !_canSee(stored, actingUserId(params, user))) {
                throw new CommandError(ERRORS.NOT_FOUND, 'Item not found');
            }
            if (noteTextLocked(stored, _canFlag(user))) {
                throw new CommandError(ERRORS.FORBIDDEN, 'That list is flagged for the AI; only a developer can change it');
            }
            await app.Database.run(
                `UPDATE note_item SET archived = 0, archived_at = NULL, archived_by = NULL, card_title = NULL
                  WHERE item_id = ?`,
                [params.item_id]
            );
            return { ok: true };
        },

        // Paged archived-item history (newest first), scoped to cards the user can
        // see. Each carries its source card title for context — the live title
        // from the note table (so renames are reflected), falling back to the
        // card_title snapshot taken when the item was archived.
        [COMMANDS.NOTE_GET_ARCHIVED_ITEMS]: async (params, user) => {
            const user_id = actingUserId(params, user);
            const limit   = Math.min(params.limit ?? 100, 300);
            const offset  = params.offset ?? 0;
            const rows = await app.Database.all(
                `SELECT ni.item_id, ni.card_id, ni.text, ni.done, ni.archived_at, ni.archived_by, ni.card_title,
                        n.title, n.owner_user_id, n.shared_with
                   FROM note_item ni JOIN note n ON n.card_id = ni.card_id
                  WHERE ni.archived = 1
                  ORDER BY ni.archived_at DESC
                  LIMIT ? OFFSET ?`,
                [limit, offset]
            );
            const visible = rows.filter(r => {
                if (r.owner_user_id === user_id) return true;
                if (r.shared_with === 'all')     return true;
                if (r.shared_with) { try { const a = JSON.parse(r.shared_with); return Array.isArray(a) && a.includes(user_id); } catch { return false; } }
                return false;
            });
            const names = await _namesFor(visible.map(r => r.archived_by));
            const items = visible.map(r => ({
                item_id:          r.item_id,
                card_id:          r.card_id,
                text:             r.text ?? '',
                done:             r.done ? 1 : 0,
                card_title:       r.title ?? r.card_title ?? null,
                archived_at:      r.archived_at != null ? Number(r.archived_at) : null,
                archived_by_name: names.get(r.archived_by) || null,
            }));
            return { items };
        },

    };
}
