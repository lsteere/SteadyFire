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
// ★ THE PREFIX IS A DECLARATION THE AUTHOR MAKES, NEVER A FACT DERIVED FROM WHO
// CALLS. This test shipped with a second rule that flagged any module only its
// own directory imported and demanded the prefix. That is a measurement wearing
// a rule's clothes: call sites move constantly, so an edit in an unrelated file
// could change whether a module was "private" without anyone touching it, and
// the fix on offer was a rename cascade. It is gone.
//
// The rule below fails only because of an import the developer just wrote, and
// the answer is a decision — is this actually part of the module's surface? —
// exactly as it would be for obj._method(). Nothing enforces a directory in
// JavaScript, but nothing enforces _method() either; both are conventions, and
// a convention with no detector erodes silently.
//
// ⚠ test/ IS EXEMPT. A test's job is to check the inside; both private modules
// here are imported by their own test files and that is not a violation.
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
