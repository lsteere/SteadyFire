// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// paletteLayer.test.js
// ============================================================================
// A component must reach Layer 2 (semantic tokens), never Layer 1 (the raw
// palette). A palette reference is pinned to a value, so it cannot follow a
// theme — which is exactly how a page ends up half-responding to the light
// switch. Nothing else detects it: every value is valid CSS, the bundler is
// happy, and the page looks right in whichever theme it was written in.
//
// The three exceptions are declared, not discovered — see the header of
// index.css for why each one must NOT follow a theme.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC  = path.join(ROOT, 'client', 'src');

// index.css IS Layer 2 — it is where palette values are supposed to be read.
const TOKEN_FILE = path.join(SRC, 'index.css');

// Exception 1 — the service artwork palette. Pinned to what the
// service_images .svg set is drawn in; an <img> SVG cannot follow a token.
const ARTWORK = /^--palette-(artwork-[a-z]+|icon)$/;

// Exceptions 2 and 3 — a runtime-built swatch reference, and a raw picker
// gradient with no semantic role.
const ALLOWED_FILES = [
    path.join(SRC, 'utils', 'severityColors.js'),
    path.join(SRC, 'utils', 'color.js'),
];

function sourceFiles(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) sourceFiles(p, out);
        else if (/\.(jsx?|css)$/.test(e.name)) out.push(p);
    }
    return out;
}

test('a component reads Layer 2 tokens, never the raw palette', () => {
    const files = sourceFiles(SRC).filter(f => f !== TOKEN_FILE);
    assert.ok(files.length > 100, `the scan found only ${files.length} files — the walk has drifted`);

    const reaches = [];
    for (const f of files) {
        if (ALLOWED_FILES.includes(f)) continue;
        const src = fs.readFileSync(f, 'utf8');
        for (const m of src.matchAll(/var\(\s*(--palette-[a-z0-9-]+)/g)) {
            if (ARTWORK.test(m[1])) continue;
            const line = src.slice(0, m.index).split('\n').length;
            reaches.push(`${path.relative(ROOT, f)}:${line} reads ${m[1]} directly`);
        }
    }
    assert.deepEqual(reaches, [],
        `these need a semantic token in index.css instead:\n  ${reaches.join('\n  ')}`);
});

// An allowlist nobody re-checks quietly grows into the rule it was excusing.
test('every palette exception is still real', () => {
    for (const f of ALLOWED_FILES) {
        assert.ok(fs.existsSync(f), `${path.relative(ROOT, f)} is allowlisted but gone — drop the entry`);
        assert.match(fs.readFileSync(f, 'utf8'), /var\(\s*--palette-/,
            `${path.relative(ROOT, f)} no longer reads the palette — drop the entry`);
    }
});
