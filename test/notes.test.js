// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// notes.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// The notes sync reconcile. Every branch in syncNotes decides whether a card
// stays on the device or goes, and getting one wrong loses a note silently —
// there is no error to read, the card is simply not there next time. The file
// states the model at its head: last-write-wins on `updated_at`, deletes are
// tombstones so a removal cannot reappear, and `dirty` is local-only.
//
// syncNotes takes its transport as an argument, so the reconcile is testable
// without a socket. Persistence is stubbed below: node has no IndexedDB, so
// saveCards falls to the localStorage branch, which is the path being seeded.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    saveCards, loadCards, syncNotes, canSee, visibleCards, flaggedCount,
    filterCards, makeCard, archiveCard, unarchiveCard,
} from '../client/src/utils/notes.js';

// notes.js reads these globals only inside functions, so stubbing after the
// import is enough. Keeps a real quota/ReferenceError out of the test output.
globalThis.localStorage = {
    _s: {},
    getItem(k) { return this._s[k] ?? null; },
    setItem(k, v) { this._s[k] = String(v); },
    removeItem(k) { delete this._s[k]; },
};

const card = (over = {}) => ({
    card_id: 'Note.1', owner_user_id: 1, type: 'text', title: 'T', body: '',
    items: [], shared_with: null, sort: 0, updated_at: 100, deleted: 0,
    flagged: 0, archived: 0, base: null, dirty: 0, ...over,
});

/** Run one sync against a canned server reply; returns [merged, pushed]. */
async function sync(local, remote, user_id = 1) {
    saveCards(local);
    let pushed = null;
    const merged = await syncNotes(async (_cmd, payload) => {
        pushed = payload.cards;
        return { cards: remote };
    }, user_id);
    return [merged, pushed];
}

// ============================================================================
// WHAT GOES UP
// ============================================================================

test('only changed cards are pushed, and `dirty` never goes with them', () => {
    return sync([card({ card_id: 'Note.1', dirty: 1 }), card({ card_id: 'Note.2', dirty: 0 })], [])
        .then(([, pushed]) => {
            assert.deepEqual(pushed.map(c => c.card_id), ['Note.1']);
            assert.equal('dirty' in pushed[0], false, 'a local-only flag reached the server');
        });
});

test('the merge ancestor rides along with the push', async () => {
    // The server does a 3-way merge (base → mine → theirs) rather than blindly
    // overwriting. Without `base` it has no ancestor and one side's edit wins whole.
    const base = { body: 'was', items: [], updated_at: 50 };
    const [, pushed] = await sync([card({ dirty: 1, body: 'now', base })], []);
    assert.deepEqual(pushed[0].base, base);
});

// ============================================================================
// WHAT SURVIVES THE ROUND TRIP
// ============================================================================

test('a dirty card the server did not echo is KEPT', async () => {
    // Local work the server has not accepted yet. Dropping it here is the silent
    // data loss this whole reconcile exists to avoid.
    const [merged] = await sync([card({ dirty: 1, body: 'unsent' })], []);
    assert.deepEqual(merged.map(c => c.card_id), ['Note.1']);
    assert.equal(merged[0].body, 'unsent');
    assert.equal(merged[0].dirty, 1, 'still owed to the server');
});

test('a CLEAN card the server did not echo is dropped', async () => {
    // The server once held it and no longer returns it — unshared from another
    // device. Keeping it would resurrect a card the owner took back.
    const [merged] = await sync([card({ dirty: 0 })], []);
    assert.deepEqual(merged, []);
});

test('an edit made DURING the round trip beats the server\'s older copy', async () => {
    // Last-write-wins on updated_at. The reply was composed before this keystroke.
    const [merged] = await sync(
        [card({ dirty: 1, body: 'typed at 200', updated_at: 200 })],
        [card({ body: 'server at 100', updated_at: 100 })]);
    assert.equal(merged[0].body, 'typed at 200');
    assert.equal(merged[0].dirty, 1, 'the newer local edit is still unsent');
});

test('otherwise the server is authoritative, and becomes the new ancestor', async () => {
    const remote = card({ body: 'server', updated_at: 300,
                          items: [{ item_id: 'Item.1', text: 'x', done: true, flagged: true }] });
    const [merged] = await sync([card({ dirty: 1, body: 'local', updated_at: 200 })], [remote]);
    assert.equal(merged[0].body, 'server');
    assert.equal(merged[0].dirty, 0, 'accepting the server leaves nothing owed');
    // base is refreshed to what was just accepted, with flags normalized to 0/1 —
    // it is compared against later, and true !== 1.
    assert.equal(merged[0].base.body, 'server');
    assert.equal(merged[0].base.updated_at, 300);
    assert.deepEqual(merged[0].base.items,
                     [{ item_id: 'Item.1', text: 'x', done: 1, flagged: 1, high_priority: 0 }]);
});

test('on a TIE the server wins, or the card stays dirty forever', async () => {
    // Only a STRICTLY newer local copy is kept. If a tie went to the local card
    // it would never be accepted, never clear `dirty`, and re-push on every sync
    // — its updated_at is what it would have to change to escape, and it doesn't.
    const [merged] = await sync([card({ dirty: 1, body: 'local',  updated_at: 300 })],
                                [card({          body: 'server', updated_at: 300 })]);
    assert.equal(merged[0].body, 'server');
    assert.equal(merged[0].dirty, 0);
});

test('a card only the server has arrives clean', async () => {
    const [merged] = await sync([], [card({ card_id: 'Note.9', body: 'shared with me' })]);
    assert.deepEqual(merged.map(c => c.card_id), ['Note.9']);
    assert.equal(merged[0].dirty, 0);
    assert.equal(merged[0].base.body, 'shared with me');
});

// ============================================================================
// WHAT LEAVES THE DEVICE
// ============================================================================

test('an acknowledged tombstone is pruned, an unsent one is not', async () => {
    // A delete propagates as a tombstone so it cannot reappear on the next sync.
    // It may only leave the device once the server has echoed it back.
    const [gone] = await sync([card({ deleted: 1, dirty: 0 })], [card({ deleted: 1 })]);
    assert.deepEqual(gone, [], 'acknowledged tombstone stayed on the device');

    const [held] = await sync([card({ deleted: 1, dirty: 1 })], []);
    assert.deepEqual(held.map(c => c.card_id), ['Note.1'], 'unsent delete was forgotten');
});

test('an archived card leaves the working set without being lost', async () => {
    // NOTE_SYNC returns only archived = 0, so the server does not echo it. A
    // resolved round trip means it was stored — it leaves the device and lives
    // on in the server archive, reachable through fetchArchived.
    const [merged] = await sync([card({ archived: 1, dirty: 1 })], []);
    assert.deepEqual(merged, []);
});

test('the reconcile writes through, so the next read agrees with it', async () => {
    // The seed and the result deliberately differ — the clean local card is
    // dropped and a server-only card takes its place. Asserting a list that
    // survived the merge unchanged would pass whether or not anything was saved.
    await sync([card({ card_id: 'Note.1', dirty: 0 })], [card({ card_id: 'Note.9' })]);
    assert.deepEqual(loadCards().map(c => c.card_id), ['Note.9']);
});

// ============================================================================
// VISIBILITY
// ============================================================================

test('a user sees their own cards, and what was shared with them', () => {
    assert.equal(canSee(card({ owner_user_id: 1 }), 1), true);
    assert.equal(canSee(card({ owner_user_id: 2 }), 1), false);
    assert.equal(canSee(card({ owner_user_id: 2, shared_with: 'all' }), 1), true);
    assert.equal(canSee(card({ owner_user_id: 2, shared_with: [1, 3] }), 1), true);
    assert.equal(canSee(card({ owner_user_id: 2, shared_with: [3] }), 1), false);
});

test('deleted and archived cards are not shown, and order is the sort field', () => {
    const cards = [card({ card_id: 'c', sort: 2 }), card({ card_id: 'a', sort: 0 }),
                   card({ card_id: 'b', sort: 1 }), card({ card_id: 'x', deleted: 1 }),
                   card({ card_id: 'y', archived: 1 })];
    assert.deepEqual(visibleCards(cards, 1).map(c => c.card_id), ['a', 'b', 'c']);
});

test('the flag badge counts flagged cards AND flagged items', () => {
    const cards = [
        card({ card_id: 'a', flagged: 1 }),
        card({ card_id: 'b', type: 'todo', items: [{ flagged: 1 }, { flagged: 0 }, { flagged: 1 }] }),
        card({ card_id: 'c', flagged: 1, archived: 1 }),          // not visible, not counted
    ];
    assert.equal(flaggedCount(cards, 1), 3);
});

// ============================================================================
// FILTERS
// ============================================================================

test('an item filter prunes the list without touching the original card', () => {
    const cards = [card({ type: 'todo', items: [{ text: 'a', done: 1 }, { text: 'b', done: 0 }] })];
    assert.deepEqual(filterCards(cards, 1, ['hideDone'])[0].items.map(i => i.text), ['b']);
    assert.equal(cards[0].items.length, 2, 'the source card was mutated');
});

test('a card whose items all fail the filter drops — unless it never had any', () => {
    // Stated at the branch: a brand-new to-do card has an empty list by nature and
    // must not vanish the moment a filter is switched on.
    const emptied = [card({ type: 'todo', items: [{ text: 'a', done: 1 }] })];
    assert.deepEqual(filterCards(emptied, 1, ['hideDone']), []);

    const brandNew = [card({ type: 'todo', items: [] })];
    assert.equal(filterCards(brandNew, 1, ['hideDone']).length, 1);
});

test('a flagged card survives flaggedOnly even when none of its items do', () => {
    const cards = [card({ type: 'todo', flagged: 1, items: [{ text: 'a', flagged: 0 }] })];
    const out   = filterCards(cards, 1, ['flaggedOnly']);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].items, [], 'the card stays, its items still prune');
});

test('type and shared filters select rather than prune', () => {
    const cards = [card({ card_id: 'a', type: 'text' }),
                   card({ card_id: 'b', type: 'todo' }),
                   card({ card_id: 'c', type: 'text', shared_with: 'all' })];
    assert.deepEqual(filterCards(cards, 1, ['typeText']).map(c => c.card_id),   ['a', 'c']);
    assert.deepEqual(filterCards(cards, 1, ['sharedOnly']).map(c => c.card_id), ['c']);
    // An empty selection shows everything.
    assert.equal(filterCards(cards, 1, []).length, 3);
});

// ============================================================================
// ARCHIVE IS NOT DELETE
// ============================================================================

test('archiving marks the card dirty so the change syncs, and is reversible', () => {
    const c  = makeCard('text', 1, 0);
    const a  = archiveCard({ ...c, dirty: 0, updated_at: 1 }, 7);
    assert.equal(a.archived, 1);
    assert.equal(a.archived_by, 7);
    assert.equal(a.deleted, 0, 'archive is not delete');
    assert.equal(a.dirty, 1);
    assert.ok(a.updated_at > 1, 'an unchanged updated_at would lose to the server copy');

    const u = unarchiveCard(a);
    assert.equal(u.archived, 0);
    assert.equal(u.archived_at, null);
    assert.equal(u.archived_by, null);
    assert.equal(u.dirty, 1);
});

test('a new card is born dirty, or its first sync would not push it', () => {
    const c = makeCard('todo', 4, 3);
    assert.equal(c.dirty, 1);
    assert.equal(c.type, 'todo');
    assert.equal(c.owner_user_id, 4);
    assert.equal(c.base, null, 'nothing has been acknowledged yet');
});
