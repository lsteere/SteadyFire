// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// inventoryRow.test.js
// ============================================================================
// An editor that resolves a record's severity must also SHOW the reason, or the
// one screen holding the controls to repair a fault is the one that won't name
// it. Source-scanned: the rule lives in .jsx.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('★ every editor that resolves a record severity also SHOWS the reason', () => {
    // The gap this closes: the card in the list has carried the sentence for as
    // long as ReasonLine has existed, and the editor the user taps THROUGH to
    // said nothing — so the one screen holding the controls to repair the fault
    // was the one screen that would not name it.
    //
    // Scoped to EDITORS, and the scope is the rule rather than a convenience:
    // forRecord is also how a rollup is built (pageHome walks every routine and
    // watch for the home badge), and a rollup has no single record to explain.
    // An editor is the page holding one record and the controls to repair it.
    const dir   = path.join(ROOT, 'client', 'src', 'pages');
    const pages = fs.readdirSync(dir).filter(f => /^page.*Edit\.jsx$/.test(f));
    assert.ok(pages.length >= 3, 'the scan found no editors — the glob has drifted');

    const silent = pages.filter(f => {
        const src = fs.readFileSync(path.join(dir, f), 'utf8');
        return src.includes('forRecord(') && !src.includes('<ReasonLine');
    });
    assert.deepEqual(silent, [],
        `these pages ask what is broken and never say it: ${silent.join(', ')}`);
});
