// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cssSyntax.test.js
// ============================================================================
// See RoutineParam.test.js for the convention; source-scanned like
// imports.test.js, since a stylesheet cannot be imported under plain node.
//
// ★ A BROKEN STYLESHEET BUILDS CLEAN. Editing a long explanatory comment in
// index.css, it is easy to leave prose stranded outside it and an orphaned `*/`
// behind — the comment closes at the FIRST `*/`, and everything after it is
// suddenly CSS. esbuild does not error on this. It recovers, drops what it
// cannot parse, and reports a successful build.
//
// What that costs is not the new rule. It is the rules NEXT TO it: the stray
// text landed between the comment and a selector list, and took out the
// working `.is-swiping .card-header--sticky { position: static }` that had been
// suspending a sticky header mid-swipe for months. The visible symptom was a
// card header dropping onto its own first row — nowhere near the edit, and with
// a green build and a green test suite either side of it.
//
// `*/` outside a comment is never valid CSS, which makes it a signature with no
// false positives rather than a heuristic. The brace and marker counts catch the
// inverse — an unclosed `/*` quietly swallowing every rule after it.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC  = path.join(ROOT, 'client', 'src');

function cssFiles(dir) {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory())          out.push(...cssFiles(p));
        else if (/\.css$/.test(e.name)) out.push(p);
    }
    return out;
}

// Blank out comments in place, preserving newlines so reported lines are real.
const stripComments = (s) =>
    s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

const rel = (f) => path.relative(ROOT, f);

test('no comment terminator is stranded outside a comment', () => {
    const stray = [];

    for (const file of cssFiles(SRC)) {
        const src  = fs.readFileSync(file, 'utf8');
        const code = stripComments(src);
        for (const m of code.matchAll(/\*\//g)) {
            const line = code.slice(0, m.index).split('\n').length;
            stray.push(`${rel(file)}:${line} — "*/" outside a comment; the text ` +
                       `above it is being parsed as CSS`);
        }
    }

    assert.deepEqual(stray, [], `\n${stray.join('\n')}\n`);
});

test('comment markers and braces balance in every stylesheet', () => {
    const bad = [];

    for (const file of cssFiles(SRC)) {
        const src  = fs.readFileSync(file, 'utf8');
        const opens  = (src.match(/\/\*/g) || []).length;
        const closes = (src.match(/\*\//g) || []).length;
        if (opens !== closes) bad.push(`${rel(file)} — ${opens} "/*" vs ${closes} "*/"`);

        const code = stripComments(src);
        const ob = (code.match(/{/g) || []).length;
        const cb = (code.match(/}/g) || []).length;
        if (ob !== cb) bad.push(`${rel(file)} — ${ob} "{" vs ${cb} "}"`);
    }

    assert.deepEqual(bad, [], `\n${bad.join('\n')}\n`);
});
