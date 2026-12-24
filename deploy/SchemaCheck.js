// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// UPDATE SCHEMA CHECK
// ============================================================================
// Run by update.sh from the NEW release, after unpacking it and BEFORE stopping
// the running server: can this release's migrations be brought onto the
// installed database? A database behind by whole epochs usually can: the
// release carries the migrations it lacks (planMigrations).
//
// The server asks the same question at boot and refuses — but by then update.sh
// has stopped the old server and flipped `current`, so a refused jump (skipping
// an epoch's stepping-stone release) left the server down until someone rolled
// back by hand. Asked here, the refusal changes nothing: the old release keeps
// running.
//
// The rule is Migrator's own planMigrations(), so this cannot pass a database
// the boot would refuse. Exit 1 = refused (message printed); exit 0 = go ahead,
// including every case this cannot judge — the boot check still stands behind
// it.
//
// A refusal that names a stepping stone is not the end: the box is taken
// through it first (SteppingStone.js), as many epochs as it missed, and then
// told to go ahead. Only a step that cannot be taken refuses — with the
// commands to take it by hand.
//
// --check-only answers without taking any step: exit 2 = a stepping stone is
// needed first (its message printed). Nothing is downloaded or installed.
// ★★ A CONTRACT BETWEEN RELEASES. The server update from the app runs THIS
// file — the new release's — from the runner of the release before it, which
// refuses a stepping stone rather than take one (design/Server_Update_Design.md
// D10, §15). Never remove the flag: a SchemaCheck that did not know it would
// ignore it and step through, restarting the server under the runner.
// ============================================================================

import fs                from 'node:fs';
import path              from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync }  from 'node:sqlite';
import { readStream, planMigrations } from '../server/classes/storage/Migrator.js';
import { SLUG, REPO } from '../shared/Brand.js';
import { stepThrough, currentRelease } from './SteppingStone.js';
import { prefixOf } from './Install.js';

const ROOT   = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'server');   // the server's working directory

const say = (msg) => console.log(`[SchemaCheck] ${msg}`);

const PREFIX_ = prefixOf(ROOT);

// See the header: answer, never step.
const _CHECK_ONLY = process.argv.slice(2).includes('--check-only');
const _EXIT_STEPPING_STONE = 2;

// Once a stepping stone has been started the database may be between epochs,
// so from then on a check that breaks must STOP the update, not wave it on.
let stepping = false;

/**
 * The commands that take this box to the stepping-stone release and back here.
 * ★ --tarball, not a "--version" option: the update.sh running this check is
 * the INSTALLED one, which can be any older release — a new option would not
 * exist on the very boxes that need it. Every update.sh has --tarball.
 *
 * The repository is update.sh's own default.
 */
function steppingStoneSteps(release) {
    const file     = `${SLUG}-${release.replace(/^v/, '')}.tar.gz`;
    const update   = `sudo bash ${PREFIX_}/current/deploy/update.sh`;
    return [
        `To update in two steps, run these on this server:`,
        `  curl -fL -o /tmp/${file} https://github.com/${REPO}/releases/download/${release}/${file}`,
        `  ${update} --tarball /tmp/${file}`,
        `Wait about a minute for it to start, then run the update again:`,
        `  ${update}`,
    ];
}

function schemaVersions(dbPath) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
        const ledger = db.prepare(
            `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`).get();
        if (!ledger) return null;           // pre-migration database, adopted at boot
        return db.prepare('SELECT version FROM schema_migrations').all().map(r => Number(r.version));
    } finally {
        db.close();
    }
}

async function main() {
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

    const Stream_ = readStream(path.join(SERVER, 'data', 'migrations'), 'sqlite');
    const taken = new Set();
    for (;;) {
        const versions = schemaVersions(dbPath);
        if (!versions) return 0;
        const { refusal } = planMigrations(Stream_, versions);
        if (!refusal) {
            if (stepping) say(`Database ready — carrying on with this update.`);
            return 0;
        }
        // A stepping stone already taken that did not get the database across
        // would only be taken again.
        if (!refusal.release || taken.has(refusal.release)) {
            say(refusal.message);
            return 1;
        }
        if (_CHECK_ONLY) {
            // Shown on the Server Update card. One line: the runner keeps the
            // last. Runners through 0.18.1 add "Update from a terminal." after
            // it, so the command is quoted and never comes last.
            say(`This update has to go through ${refusal.release} first, which can't be done from the app. ` +
                `On the server, run "sudo bash ${PREFIX_}/current/deploy/update.sh" — it installs everything needed.`);
            return _EXIT_STEPPING_STONE;
        }
        say(`${refusal.why} Updating to ${refusal.release} first, then on to this release.`);
        taken.add(refusal.release);

        stepping = true;
        const crossed = await stepThrough({
            release: refusal.release, through: refusal.through,
            prefix: PREFIX_, root: ROOT, db: { ...config.db, path: dbPath }, say,
        });
        if (!crossed) {
            const now = currentRelease(PREFIX_);
            if (now) say(`This server is on ${now}.`);
            // Installed but not finished migrating: the next update carries on.
            if (now === refusal.release.replace(/^v/, '')) {
                say(`Once it has finished starting, run the update again:`);
                say(`  sudo bash ${PREFIX_}/current/deploy/update.sh`);
            } else {
                for (const line of steppingStoneSteps(refusal.release)) say(line);
            }
            return 1;
        }
    }
}

try {
    process.exit(await main() || 0);
} catch (err) {
    if (stepping) {
        say(`Stopped while updating through a stepping stone (${err.message}).`);
        say(`This server is on ${currentRelease(PREFIX_) ?? 'an earlier release'}. Run the update again to carry on.`);
        process.exit(1);
    }
    // A check that cannot run must not block an update the boot would allow.
    say(`Could not check (${err.message}) — continuing; the server re-checks at start.`);
    process.exit(0);
}
