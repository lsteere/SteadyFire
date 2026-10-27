// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// STEPPING STONES
// ============================================================================
// A database too old for this release (it missed a consolidated epoch) is taken
// through the last release of each epoch it missed, then handed back so the
// update in progress carries on to this one. Called by SchemaCheck.js, which
// update.sh runs from the NEW release before it stops anything.
//
// ★ Here, and not in update.sh, because the update.sh that is running is the
// INSTALLED one — any older release. It cannot learn to do this, but it always
// runs the new release's SchemaCheck.js, so a box on any release gets it.
//
// Each stepping stone is installed by ITS OWN update.sh, from its own tarball:
// the release exactly as it shipped and was tested, units, sudoers and its
// matterjs-server pin included. Then it migrates:
//   • the service runs this install → its restart boots the stepping stone,
//     and we wait for the ledger to reach the far side of the epoch;
//   • anything else (a scratch prefix, no service, service stopped) → the
//     nested update gets --no-systemd and the stepping stone's own Migrator is
//     run here. Nothing outside the prefix is touched.
//
// A step that fails leaves the box on the last release it reached, running —
// every stepping stone is a release that works on its own.
// ============================================================================

import fs                from 'node:fs';
import os                from 'node:os';
import path              from 'node:path';
import { spawnSync }     from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { DatabaseSync }  from 'node:sqlite';
import { SLUG, REPO, SERVICE_UNIT } from '../shared/Brand.js';

// How long a booting stepping stone may take to finish migrating. A Pi with
// many migrations to apply needs well under a minute; this is the give-up line.
const _WAIT_MS = 10 * 60 * 1000;
const _POLL_MS = 2000;

/**
 * Install `release` onto the install at `prefix` and migrate its database to
 * `through`. True when the database got there.
 *
 * @param {object} p
 * @param {string} p.release - the stepping stone's tag ("v0.6.0-alpha")
 * @param {number} p.through - the schema version it must reach
 * @param {string} p.prefix  - the install root
 * @param {string} p.root    - the release running this check (for _lib.sh)
 * @param {object} p.db      - config.db with an absolute path
 * @param {Function} p.say
 */
export async function stepThrough({ release, through, prefix, root, db, say }) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), `${SLUG}-stepping-`));
    try {
        const tarball = path.join(work, `${SLUG}-${release.replace(/^v/, '')}.tar.gz`);
        say(`Fetching ${release}…`);
        // The same lookup and download update.sh uses — the API asset URL, with
        // GITHUB_TOKEN when it is set — so wherever this update could be
        // fetched, its stepping stone can be too.
        if (!_run('bash', ['-c',
                'set -e; . "$1"; REPO="$2"; github_release_by_tag "$3"; download_release_asset "$URL" "$4"',
                '_', path.join(root, 'deploy', '_lib.sh'), REPO, release, tarball])) {
            say(`Could not download ${release}.`);
            return false;
        }

        const unpacked = path.join(work, 'release');
        fs.mkdirSync(unpacked);
        if (!_run('tar', ['-xzf', tarball, '-C', unpacked])) return false;

        const service = _serviceRuns(prefix);
        say(`Installing ${release} with its own updater…`);
        if (!_run('bash', [path.join(unpacked, 'deploy', 'update.sh'),
                '--tarball', tarball, '--prefix', prefix, ...(service ? [] : ['--no-systemd'])])) {
            say(`The update to ${release} did not finish.`);
            return false;
        }

        return service
            ? await _waitForSchema(db.path, through, release, say)
            : await _migrateHere(prefix, db, release, say);
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }
}

/** The release `current` points at, for saying where a stopped chain left the box. */
export function currentRelease(prefix) {
    try { return path.basename(fs.realpathSync(path.join(prefix, 'current'))); }
    catch { return null; }
}

function _run(cmd, args) {
    return spawnSync(cmd, args, { stdio: 'inherit' }).status === 0;
}

// Is the system service running THIS install? Its working directory is
// <prefix>/current/server when it is; on a machine whose service belongs to
// another install, restarting it would boot the wrong thing.
function _serviceRuns(prefix) {
    try {
        const unit = fs.readFileSync(`/etc/systemd/system/${SERVICE_UNIT}`, 'utf8');
        const workdir = unit.match(/^WorkingDirectory=(.+)$/m)?.[1]?.trim();
        if (!workdir) return false;
        if (fs.realpathSync(workdir) !== fs.realpathSync(path.join(prefix, 'current', 'server'))) return false;
        return spawnSync('systemctl', ['is-active', '--quiet', SERVICE_UNIT]).status === 0;
    } catch {
        return false;
    }
}

function _schemaHead(dbPath) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try { return Number(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v) || 0; }
    finally { db.close(); }
}

async function _waitForSchema(dbPath, through, release, say) {
    say(`Waiting for ${release} to start and bring the database up to date…`);
    const until = Date.now() + _WAIT_MS;
    while (Date.now() < until) {
        try { if (_schemaHead(dbPath) >= through) return true; } catch { /* mid-migration; ask again */ }
        await new Promise(r => setTimeout(r, _POLL_MS));
    }
    say(`${release} did not finish updating the database in time — check its log.`);
    return false;
}

// No service will boot the stepping stone, so its own Migrator runs here, the
// way its Server.js runs it. As root under sudo, so whatever it creates in the
// data directory (the backup, -wal, -shm) goes back to the install's owner.
async function _migrateHere(prefix, db, release, say) {
    const server = path.join(prefix, 'current', 'server');
    try {
        const { Database } = await import(pathToFileURL(path.join(server, 'classes', 'storage', 'SQLite.js')));
        const { Migrator } = await import(pathToFileURL(path.join(server, 'classes', 'storage', 'Migrator.js')));
        const App = { log: () => {} };
        const Db_ = new Database(App, db);
        await Db_.connect();
        await new Migrator(App, Db_, { appVersion: release.replace(/^v/, '') }).migrate();
        await Db_.close?.();
    } catch (err) {
        say(`${release} could not update the database: ${err.message}`);
        return false;
    } finally {
        _giveBack(path.dirname(db.path), prefix);
    }
    return true;
}

function _giveBack(dir, prefix) {
    if (process.getuid?.() !== 0) return;
    const { uid, gid } = fs.statSync(prefix);
    for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        if (fs.statSync(file).uid === 0) fs.chownSync(file, uid, gid);
    }
}
