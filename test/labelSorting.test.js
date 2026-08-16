// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// labelSorting.test.js
// ============================================================================
// See RoutineParam.test.js for the convention; this one reads source rather than
// importing it, like toggleSwitch.test.js, because the rule it enforces lives in
// .jsx render code.
//
// ★ A NAME THAT CAN AUTO-DERIVE CANNOT BE SORTED WITH A RAW localeCompare. The
// auto marker "·" is stored at the FRONT of the name (shared/Utils.js
// AUTO_NAME_PREFIX), and it sorts ahead of every letter — so a raw compare
// clumps every auto-named row at the top and the list is alphabetical in name
// only. helpers.js compareLabels() exists for exactly this and strips the marker
// before comparing.
//
// Nothing enforced that. compareLabels was written and adopted in five places,
// and the Device Manager — the longest name list in the product, and the one
// where devices name themselves — kept its raw compare in BOTH of its sort
// paths: the default by-name sort and the bridge grouping key (a bridge is
// itself a device, so its key is a device label too). Sorting looked like it was
// working, because the rows were ordered; they were just ordered by a character
// nobody can see.
//
// The scan is deliberately narrow: it flags a localeCompare applied on the same
// line as deviceLabel()/serviceLabel(), the two helpers that are DEFINED to
// return text that may carry the marker. Names reached another way (a location,
// a device type, a cluster) are genuinely raw and are not the subject here.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC  = path.join(ROOT, 'client', 'src');

function sourceFiles(dir) {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory())             out.push(...sourceFiles(p));
        else if (/\.jsx?$/.test(e.name)) out.push(p);
    }
    return out;
}

// ⚠ THE ASSERTION THAT WOULD HAVE CAUGHT THE DEVICE MANAGER. Both offending
// lines read `deviceLabel(a).localeCompare(deviceLabel(b))` — the helper that
// hands back a marked name, compared as-is.
test('a name that can auto-derive is never sorted with a raw localeCompare', () => {
    const raw = [];

    for (const file of sourceFiles(SRC)) {
        const src = fs.readFileSync(file, 'utf8');
        src.split('\n').forEach((line, i) => {
            if (!line.includes('.localeCompare(')) return;
            if (!/\b(?:deviceLabel|serviceLabel)\s*\(/.test(line)) return;
            raw.push(`${path.relative(ROOT, file)}:${i + 1} — sort through compareLabels(), not localeCompare:\n    ${line.trim()}`);
        });
    }

    assert.deepEqual(raw, [], `\n${raw.join('\n')}\n`);
});
