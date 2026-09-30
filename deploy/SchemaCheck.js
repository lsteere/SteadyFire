// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// UPDATE SCHEMA CHECK
// ============================================================================
// Run by update.sh from the NEW release, after unpacking it and BEFORE stopping
// the running server: can this release's migrations be brought onto the
// installed database?
//
// The server asks the same question at boot and refuses — but by then update.sh
// has stopped the old server and flipped `current`, so a refused jump (skipping
// an epoch's stepping-stone release) left the house down until someone rolled
// back by hand. Asked here, the refusal changes nothing: the old release keeps
// running.
//
// The rule is Migrator's own upgradeRefusal(), so this cannot pass a database
// the boot would refuse. Exit 1 = refused (message printed); exit 0 = go ahead,
// including every case this cannot judge — the boot check still stands behind
// it.
// ============================================================================

import fs                from 'node:fs';
import path              from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync }  from 'node:sqlite';
import { readMigrations, upgradeRefusal } from '../server/classes/storage/Migrator.js';

const ROOT   = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'server');   // the server's working directory

const say = (msg) => console.log(`[SchemaCheck] ${msg}`);

function main() {
    let config;
    try {
        config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    } catch (err) {
        say(`No readable config.json (${err.message}) — not checked.`);
        return 0;
    }

    const type = String(config.db?.type || '').toLowerCase();
    if (!type.startsWith('sqlite')) {
        say(`${type || 'unknown'} database — not checked; the server still refuses an unsafe upgrade at start.`);
        return 0;
    }

    // Relative paths are relative to the server's working directory, as at boot.
    const dbPath = path.resolve(SERVER, config.db.path || './data/auto.db');
    if (!fs.existsSync(dbPath)) return 0;   // nothing to migrate yet

    let versions;
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
        const ledger = db.prepare(
            `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`).get();
        if (!ledger) return 0;              // pre-migration database, adopted at boot
        versions = db.prepare('SELECT version FROM schema_migrations').all().map(r => Number(r.version));
    } finally {
        db.close();
    }

    const refusal = upgradeRefusal(readMigrations(path.join(SERVER, 'data', 'migrations'), 'sqlite'), versions);
    if (refusal) {
        say(refusal);
        return 1;
    }
    return 0;
}

try {
    process.exit(main());
} catch (err) {
    // A check that cannot run must not block an update the boot would allow.
    say(`Could not check (${err.message}) — continuing; the server re-checks at start.`);
    process.exit(0);
}
