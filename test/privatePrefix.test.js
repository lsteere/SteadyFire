// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// privatePrefix.test.js
// ============================================================================
// `_` means one thing everywhere: callers outside the boundary must not reach
// it. In server code the boundary is the class (_method, _CONST). In client
// code it is the DIRECTORY — so a `_`-prefixed module may only be imported by
// its neighbours.
//
// ★ THE PREFIX USED TO MEAN THE OPPOSITE HERE. It marked "reusable component",
// which put it on the most public files in the client — _page.jsx had twenty
// importers, _bottomSheet.jsx twenty-six. Once pages/ cards/ controls/ parts/
// existed the folders carried that, freeing the prefix to say what it says in
// every other file in the repo.
//
// Nothing enforces a directory in JavaScript — but nothing enforces _method()
// either. Both are conventions, and a convention with no detector is one that
// erodes silently: reaching across costs nothing, breaks nothing, and shows up
// in no build.
//
// ⚠ test/ IS EXEMPT. A test's job is to check the inside; two of these are
// imported by their own test files and that is not a violation.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC  = path.join(ROOT, 'client', 'src');

function sourceFiles(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) sourceFiles(p, out);
        else if (/\.jsx?$/.test(e.name)) out.push(p);
    }
    return out;
}

test('a _private module is imported only by its own directory', () => {
    const files = sourceFiles(SRC);
    assert.ok(files.length > 100, `the scan found only ${files.length} files — the walk has drifted`);

    const reaches = [];
    for (const f of files) {
        const src = fs.readFileSync(f, 'utf8');
        for (const m of src.matchAll(/(?:from|import\s*\()\s*['"](\.[^'"]+)['"]/g)) {
            const spec = m[1];
            if (!path.basename(spec).startsWith('_')) continue;
            const target = path.resolve(path.dirname(f), spec);
            if (path.dirname(target) !== path.dirname(f))
                reaches.push(`${path.relative(ROOT, f)} reaches into ${path.relative(ROOT, target)}`);
        }
    }
    assert.deepEqual(reaches, [], `\n${reaches.join('\n')}\n`
        + '\nEither the import belongs inside that directory, or the module is not private —\n'
        + 'drop its underscore.\n');
});

test('a module nobody outside its directory imports is marked _', () => {
    const files = sourceFiles(SRC);
    const importedFrom = new Map();          // target -> set of importing dirs

    for (const f of files) {
        const src = fs.readFileSync(f, 'utf8');
        for (const m of src.matchAll(/(?:from|import\s*\()\s*['"](\.[^'"]+)['"]/g)) {
            const target = path.resolve(path.dirname(f), m[1]);
            if (!importedFrom.has(target)) importedFrom.set(target, new Set());
            importedFrom.get(target).add(path.dirname(f));
        }
    }

    // The other direction, so the two rules cannot drift apart: a file only its
    // own neighbours use, without the prefix, is the same convention decaying
    // from the other end. Entry points and files nobody imports are not private
    // — they are just not imported.
    const unmarked = [];
    for (const [target, dirs] of importedFrom) {
        if (path.basename(target).startsWith('_')) continue;
        if (!/\.jsx?$/.test(target)) continue;
        // client/src itself is the ROOT, not a peer group — App.jsx is the app's
        // entry, reached by main.jsx beside it, and is not private to anything.
        if (path.dirname(target) === SRC) continue;
        if (dirs.size === 1 && [...dirs][0] === path.dirname(target))
            unmarked.push(path.relative(ROOT, target));
    }
    assert.deepEqual(unmarked.sort(), [], `\n${unmarked.join('\n')}\n`
        + '\nOnly this file\'s own directory imports it. Mark it _ or give it a caller.\n');
});
