// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// migrationLib.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ A generated seed must not carry install-stamped columns. Dumping them
// hard-codes the moment the generator ran, so every fresh install claims its
// rows were created then; NULLing them is worse, because those columns are NOT
// NULL and `INSERT OR IGNORE` then drops the row with no error at all.
//
// This has now cost two consolidations. The tell is subtle: SQLite reports
// `DEFAULT (strftime('…','now'))` as bare `strftime('…','now')` with the parens
// stripped, so a check that keys on the paren silently classifies it as a
// literal and the seed looks fine right up until someone reads a timestamp.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { isLiteralDefault } from '../server/tools/migrationLib.mjs';

test('a computed default is never mistaken for a literal', () => {
    // Exactly as PRAGMA table_info reports them — parens already stripped.
    assert.equal(isLiteralDefault("strftime('%Y-%m-%dT%H:%M:%fZ','now')"), false);
    assert.equal(isLiteralDefault('CURRENT_TIMESTAMP'), false);
    assert.equal(isLiteralDefault('CURRENT_DATE'),      false);
    assert.equal(isLiteralDefault("datetime('now')"),   false);
    assert.equal(isLiteralDefault("(strftime('%s','now'))"), false);   // parens kept
});

test('ordinary literal defaults stay in the seed', () => {
    // Over-omitting is harmless but silently drops shipped values, so the
    // whitelist has to actually admit the everyday cases.
    for (const d of ['0', '1', '-1', '3.14', "'normal'", "'user'", 'NULL', "X'00ff'"]) {
        assert.equal(isLiteralDefault(d), true, `${d} should be literal`);
    }
    // A quoted JSON blob is still just a string — user_account.settings ships one.
    assert.equal(isLiteralDefault(`'{"theme":"light","timezone":null}'`), true);
    // A string containing an apostrophe, SQL-escaped by doubling.
    assert.equal(isLiteralDefault("'it''s fine'"), true);
});

test('no default at all is not a computed default', () => {
    // Most columns have no DEFAULT; they must be dumped, not omitted.
    assert.equal(isLiteralDefault(null),      true);
    assert.equal(isLiteralDefault(undefined), true);
});
