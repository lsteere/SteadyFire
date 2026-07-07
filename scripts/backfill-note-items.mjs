// ============================================================================
// backfill-note-items.mjs
// ============================================================================
// One-shot, idempotent Phase 2 backfill: expand every to-do card's items JSON
// array into note_item rows. Each item keeps its existing stable item_id, so
// re-running is a no-op (ON CONFLICT DO NOTHING). The note.items JSON stays
// authoritative through the transition — this only seeds the new table.
//
// JSON is split in JS (not SQL) so the script stays database-neutral; it reuses
// the project's own DB adapter for the same reason.
//
//   usage: node --env-file=.env scripts/backfill-note-items.mjs [--dry-run]
// ============================================================================

import { readFileSync }    from 'fs';
import { fileURLToPath }   from 'url';
import path, { dirname }   from 'path';
import { randomUUID }      from 'crypto';
import { Database }        from '../server/classes/storage/Postgresql.js';

const _dir   = dirname(fileURLToPath(import.meta.url));
const ROOT   = path.resolve(_dir, '..');
const dryRun = process.argv.includes('--dry-run');

const config = JSON.parse(readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const db = new Database(null, { ...config.db, password: process.env.DB_PASSWORD || '' });

await db.connect();

const cards = await db.all(
    `SELECT card_id, title, items, updated_at FROM note WHERE type = 'todo' AND deleted = 0`
);

let cardCount = 0, itemCount = 0, inserted = 0;

for (const card of cards) {
    let items = [];
    try { items = JSON.parse(card.items || '[]'); } catch { items = []; }
    if (!Array.isArray(items) || items.length === 0) continue;
    cardCount++;

    for (let i = 0; i < items.length; i++) {
        const it = items[i] || {};
        itemCount++;
        const item_id = it.item_id || randomUUID();   // defensive: pre-id items
        if (dryRun) continue;
        const res = await db.run(
            `INSERT INTO note_item (item_id, card_id, text, done, flagged, sort, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (item_id) DO NOTHING`,
            [item_id, card.card_id, it.text ?? null, it.done ? 1 : 0, it.flagged ? 1 : 0, i, Number(card.updated_at)]
        );
        inserted += res.changes || 0;
    }
}

console.log(`${dryRun ? '[dry-run] ' : ''}to-do cards: ${cardCount}, items seen: ${itemCount}, rows inserted: ${inserted}`);
await db.close();
