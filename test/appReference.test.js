// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// appReference.test.js
// ============================================================================
// Some classes hold the App as this.App, others as this.app. Using the one the
// class does not assign builds clean and throws only when that line runs, which
// for a backup's stop-and-start means at 3 AM.
//
// So every this.App / this.app a class uses must be assigned by that class or by
// one related to it through `extends`: a base class such as ProtocolAdapter uses
// the name its subclasses assign.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT  = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = [path.join(ROOT, 'server'), path.join(ROOT, 'shared')];

function sourceFiles(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) sourceFiles(p, out);
        else if (e.name.endsWith('.js')) out.push(p);
    }
    return out;
}

// The block-comment form only opens at the start of a line or after whitespace,
// so a glob such as 'foo/*' inside a string is not taken for one.
function stripComments(src) {
    return src.replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1').replace(/^\s*\/\/.*$/gm, '');
}

test('every this.App / this.app a class uses is one its family assigns', () => {
    const files = ROOTS.flatMap(root => sourceFiles(root));
    assert.ok(files.length > 100, `the scan found only ${files.length} files — the walk has drifted`);

    const Sources_  = new Map(files.map(f => [f, stripComments(fs.readFileSync(f, 'utf8'))]));
    const File_Of_  = new Map();
    for (const [f, src] of Sources_) {
        for (const m of src.matchAll(/\bclass\s+([A-Za-z_]\w*)/g)) File_Of_.set(m[1], f);
    }

    // A family is the files joined by `extends`, one root file standing for all.
    const Parent_ = new Map(files.map(f => [f, f]));
    const find    = (f) => (Parent_.get(f) === f ? f : find(Parent_.get(f)));
    for (const [f, src] of Sources_) {
        for (const m of src.matchAll(/\bextends\s+([A-Za-z_]\w*)/g)) {
            const base = File_Of_.get(m[1]);
            if (base) Parent_.set(find(f), find(base));
        }
    }

    const Assigned_ = new Map();
    for (const [f, src] of Sources_) {
        const family = find(f);
        if (!Assigned_.has(family)) Assigned_.set(family, new Set());
        for (const m of src.matchAll(/\bthis\.(App|app)\s*=(?!=)/g)) Assigned_.get(family).add(m[1]);
    }

    const wrong = [];
    for (const [f, src] of Sources_) {
        const Have_ = Assigned_.get(find(f));
        src.split('\n').forEach((line, i) => {
            for (const m of line.matchAll(/\bthis\.(App|app)\b/g)) {
                if (!Have_.has(m[1])) {
                    const have = [...Have_].map(name => `this.${name}`).join(', ') || 'neither';
                    wrong.push(`${path.relative(ROOT, f)}: this.${m[1]} — the class assigns ${have}: ${line.trim()}`);
                }
            }
        });
    }
    assert.deepEqual(wrong, []);
});
