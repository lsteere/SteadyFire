// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// translationKeys.test.js
// ============================================================================
// t('some.key') with no such key in en.json builds clean and shows the bare key
// on screen. Every literal key the client asks for must exist. Keys built at
// run time (t(`mesh.quality_${q}`)) cannot be read as text and are skipped.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT   = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = path.join(ROOT, 'client/src');
const EN     = JSON.parse(fs.readFileSync(path.join(CLIENT, 'i18n/en.json'), 'utf8'));

// t('a.b'), t("a.b") or t(`a.b`) — a quoted key with no ${ in it.
const _CALL = /\bt\(\s*(['"`])([A-Za-z_]\w*(?:\.\w+)+)\1/g;

function _sourceFiles(dir) {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(..._sourceFiles(p));
        else if (/\.(js|jsx|mjs)$/.test(e.name)) out.push(p);
    }
    return out;
}

test('every literal t() key the client asks for is in en.json', () => {
    const missing = [];
    for (const file of _sourceFiles(CLIENT)) {
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, i) => {
            if (/^\s*(\/\/|\*)/.test(line)) return;     // a usage example in a comment
            for (const m of line.matchAll(_CALL)) {
                if (!(m[2] in EN)) missing.push(`${path.relative(ROOT, file)}:${i + 1} ${m[2]}`);
            }
        });
    }
    assert.deepEqual(missing, [], `keys missing from en.json:\n  ${missing.join('\n  ')}`);
});
