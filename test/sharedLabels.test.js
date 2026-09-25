// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sharedLabels.test.js
// ============================================================================
// Some English words live twice: in a shared table, for text the SERVER writes
// (a routine's {if_value}, a watch's derived name), and in en.json, for the
// app. Nothing links the two, so a rename in one leaves the other saying the
// old word — the same condition worded one way on screen and another in a name.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

import { SUBSYSTEMS }  from '../shared/Subsystems.js';
import { COMPARISONS } from '../shared/Severity.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const EN   = JSON.parse(fs.readFileSync(path.join(ROOT, 'client/src/i18n/en.json'), 'utf8'));

test('every subsystem label matches its English en.json name', () => {
    for (const S_ of SUBSYSTEMS) {
        if (!S_.i18n) continue;
        assert.equal(EN[S_.i18n], S_.label, `${S_.key}: en.json "${S_.i18n}" vs label`);
    }
});

test('every comparison\'s words match its English en.json words', () => {
    for (const C_ of COMPARISONS) {
        assert.equal(EN[C_.i18n], C_.words, `${C_.op}: en.json "${C_.i18n}" vs words`);
    }
});
