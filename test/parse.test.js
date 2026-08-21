// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// parse.test.js
// ============================================================================
// Every client and shared source file parses.
//
// ★ THE SUITE CANNOT LOAD A .jsx FILE, so until this existed nothing here read
// one at all. A refactor cut four pages off mid-signature — `) {` stranded at
// top level, four files that were not JavaScript — and all 665 tests passed on
// that tree, because none of them opens a page.
//
// The bundler does catch a syntax error, but it is not what gates `npm test`,
// and `npm test` is what gates deploy/make-release.sh. This closes the window
// between "the suite is green" and "the code is parseable" for the whole tree
// in about a second.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT  = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = [path.join(ROOT, 'client', 'src'), path.join(ROOT, 'shared')];

// esbuild is the client's own dependency and the only JSX parser in the repo.
// Resolved from client/ rather than the root, where it is not installed.
const require  = createRequire(path.join(ROOT, 'client', 'package.json'));
const esbuild  = require('esbuild');

function sourceFiles() {
    const out = [];
    for (const root of ROOTS) {
        if (!fs.existsSync(root)) continue;
        (function walk(dir) {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const p = path.join(dir, e.name);
                if (e.isDirectory()) walk(p);
                else if (/\.jsx?$/.test(e.name)) out.push(p);
            }
        })(root);
    }
    return out;
}

test('every client and shared source file parses', () => {
    const files = sourceFiles();
    assert.ok(files.length > 100, `the scan found only ${files.length} files — the walk has drifted`);

    const broken = [];
    for (const f of files) {
        try {
            esbuild.transformSync(fs.readFileSync(f, 'utf8'), { loader: 'jsx' });
        } catch (err) {
            const where = err.errors?.[0]?.location;
            broken.push(`${path.relative(ROOT, f)}${where ? `:${where.line}` : ''} — ${err.errors?.[0]?.text ?? err.message}`);
        }
    }
    assert.deepEqual(broken, [], `\n${broken.join('\n')}\n`);
});
