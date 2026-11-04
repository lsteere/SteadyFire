// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// matterImports.test.js
// ============================================================================
// Once @matter/* runs in our process, any file can import it, and the app still
// builds and runs with Matter logic leaking out of its folder. Nothing else can
// see that. Only server/classes/protocol/matter/ may import the library.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const ALLOWED = /^server\/classes\/protocol\/matter\//;
const SOURCE  = /\.(js|jsx|mjs|cjs|ts|tsx)$/;
const IMPORT  = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`]@matter\//g;

// Tracked files plus new ones not yet committed.
function repoFiles() {
    return execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8' })
        .split('\0')
        .filter(f => SOURCE.test(f) && !ALLOWED.test(f) && fs.existsSync(path.join(ROOT, f)));
}

test('only protocol/matter/ imports @matter/*', () => {
    const found = [];
    for (const file of repoFiles()) {
        const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
        for (const match of text.matchAll(IMPORT)) {
            found.push(`${file}:${text.slice(0, match.index).split('\n').length}`);
        }
    }
    assert.deepEqual(found, [], `Move this into server/classes/protocol/matter/:\n${found.join('\n')}`);
});
