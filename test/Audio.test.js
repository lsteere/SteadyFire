// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Audio.test.js
// ============================================================================
// Migration 2020 made the file name the only way to name a sound. A shorthand
// like sound_type: 'chime' is an ordinary string until it is looked up in a map
// keyed by filename, and then every speaker test fails with "Sound not found".
// `sound_type` carries 'file' or 'tts'; a sound is named by `sound_id`.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('no source names a sound where a sound KIND belongs', () => {
    const files = [];
    for (const root of [path.join(ROOT, 'client', 'src'), path.join(ROOT, 'server')]) {
        if (!fs.existsSync(root)) continue;
        (function walk(dir) {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                if (e.name === 'node_modules') continue;
                const p = path.join(dir, e.name);
                if (e.isDirectory()) walk(p);
                else if (/\.jsx?$/.test(e.name)) files.push(p);
            }
        })(root);
    }

    const offenders = [];
    for (const f of files) {
        // Prose says 'chime' constantly, and correctly — strip comments first.
        const src = fs.readFileSync(f, 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, ' ')
            .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
        for (const m of src.matchAll(/sound_type:\s*'([^']*)'/g)) {
            if (m[1] !== 'file' && m[1] !== 'tts') {
                offenders.push(`${path.relative(ROOT, f)}: sound_type: '${m[1]}'`);
            }
        }
    }

    assert.deepEqual(offenders, [], 'sound_type is a kind; name the sound in sound_id, with its .wav');
});
