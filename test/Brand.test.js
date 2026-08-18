// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Brand.test.js
// ============================================================================
// shared/Brand.js splits the product's name in two: NAME, which a person reads
// and which is free to change, and SLUG, which the operating system remembers
// and which must never change. Both halves have a failure mode that is silent
// at the time and expensive later, so both are asserted here.
//
// The whole point of the file is that a rebrand should cost one edit. These
// tests are what make that true rather than merely intended.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

import { NAME, SLUG, REPO, PREFIX, SERVICE_UNIT, SUDOERS_FILE } from '../shared/Brand.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB  = fs.readFileSync(path.join(ROOT, 'deploy/_lib.sh'), 'utf8');

// Read a top-level `KEY="value"` assignment out of the shell library.
function shellVar(name) {
    const m = LIB.match(new RegExp(`^${name}="([^"]*)"`, 'm'));
    return m ? m[1] : null;
}

// ── The second copy ─────────────────────────────────────────────────────────
// deploy/_lib.sh cannot import shared/Brand.js: install.sh prints messages and
// resolves paths before any release tarball has been unpacked, so there is
// nothing on disk to read. The duplication is deliberate and unavoidable — what
// is avoidable is the two copies drifting apart, which would show up as an
// installer that brands itself one thing and a UI that brands itself another,
// months after the edit that caused it.

test('★★ deploy/_lib.sh SLUG matches shared/Brand.js — they are a PAIR', () => {
    assert.equal(shellVar('SLUG'), SLUG);
});

test('★★ deploy/_lib.sh BRAND matches shared/Brand.js — they are a PAIR', () => {
    assert.equal(shellVar('BRAND'), NAME);
});

// ── The frozen half ─────────────────────────────────────────────────────────

test('★★ SLUG is frozen — changing it orphans every existing install', () => {
    // Not a style check. SLUG names the install prefix, the systemd unit, the
    // sudoers file and the release asset, and the update.sh that would carry a
    // change runs from the copy already on the user's disk — so it goes looking
    // for the OLD asset name and can never self-update to the new one.
    //
    // A rebrand must NOT reach this line. If you are here because a rename
    // broke it, change NAME instead; that is what NAME is for. Deleting this
    // assertion is a decision to strand existing installs, taken deliberately.
    assert.equal(SLUG, 'auto');
});

test('the OS-level names all compose from SLUG, so none can drift alone', () => {
    // These are shown to the user as copy-paste shell commands (the sudoers
    // hint on the server config page), which is precisely how a hand-written
    // literal would reach somebody's terminal before anyone noticed.
    assert.equal(PREFIX,       `/opt/${SLUG}`);
    assert.equal(SERVICE_UNIT, `${SLUG}-server.service`);
    assert.equal(SUDOERS_FILE, `/etc/sudoers.d/${SLUG}`);
});

// ── The free half ───────────────────────────────────────────────────────────

test('NAME is set and is not the slug — a brand is not a path component', () => {
    assert.ok(NAME.length > 0);
    assert.notEqual(NAME, SLUG);
});

test('REPO stays owner/name so the release URL builds', () => {
    assert.match(REPO, /^[^/\s]+\/[^/\s]+$/);
});

// install.sh and update.sh are downloaded and run STANDALONE, before any
// release exists on disk to import shared/Brand.js from, so each spells the
// repository out. Same unavoidable-duplication argument as SLUG/BRAND above,
// and the same answer: assert they agree rather than hope.
for (const script of ['deploy/install.sh', 'deploy/update.sh']) {
    test(`★ ${script} points at REPO — a rename must move all three`, () => {
        const body = fs.readFileSync(path.join(ROOT, script), 'utf8');
        assert.match(body, new RegExp(`^REPO="${REPO}"`, 'm'));
    });
}

test('★★ a fresh install does not FREEZE the repo name into its config.json', () => {
    // config.example.json is copied verbatim to become config.json at install
    // time, so any update_check.repo here is baked into that machine forever
    // and stops tracking releases. Both readers fall through to Brand.REPO when
    // the key is absent — that is what lets a repository rename reach existing
    // installs on their next update instead of stranding them on a redirect.
    // The key stays SUPPORTED (a fork sets it deliberately); it is just unset.
    const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.example.json'), 'utf8'));
    assert.equal(example.update_check?.repo, undefined);
});

// ── No literal may outlive the variable ─────────────────────────────────────

test('★ no source file spells the brand out instead of importing it', () => {
    // The failure this catches: someone adds a new branded string as a literal.
    // It works, it reads correctly, and it is invisible until the NEXT rename
    // leaves one screen saying the old name. Scoped to the trees a rename is
    // expected to sweep — docs and licence text are prose, not code.
    const dirs = ['shared', 'server/classes', 'client/src', 'deploy'];
    const skip = /node_modules|package-lock/;
    const offenders = [];

    const walk = (dir) => {
        const abs = path.join(ROOT, dir);
        if (!fs.existsSync(abs)) return;
        for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
            const rel = path.join(dir, entry.name);
            if (skip.test(rel)) continue;
            if (entry.isDirectory()) { walk(rel); continue; }
            if (!/\.(js|jsx|json|sh|template)$/.test(entry.name)) continue;
            // _lib.sh legitimately holds the second copy asserted above, and
            // Brand.js is the definition itself.
            if (rel.endsWith('deploy/_lib.sh') || rel.endsWith('shared/Brand.js')) continue;
            // A repository coordinate is not a display name: `lsteere/<brand>`
            // is a real path on GitHub that install.sh must spell out, and it
            // has its own pair assertions above. Only bare uses of the brand as
            // TEXT are offences here.
            const body = fs.readFileSync(path.join(ROOT, rel), 'utf8')
                .split('\n')
                .filter(line => !line.includes(`/${NAME}`))
                .join('\n');
            if (body.includes(NAME)) offenders.push(rel);
        }
    };
    dirs.forEach(walk);

    assert.deepEqual(offenders, [],
        `these spell "${NAME}" out instead of importing NAME from shared/Brand.js`);
});
