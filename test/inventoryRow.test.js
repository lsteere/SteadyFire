// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// inventoryRow.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// How a System Monitor row decides what it says and where it goes. This shipped
// wrong once: rows broken by a missing home location were filed under
// "Schedule · Does nothing" beside genuinely half-built records, and clicking
// one opened the editor of a record that had nothing wrong with it. Both
// symptoms came from the same omission — the row carried its SITUATION but not
// its REASON, and several different faults share one situation.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

import { brokenRowPresentation } from '../client/src/components/_inventoryRow.js';
import { SITUATIONS } from '../shared/Severity.js';

// The strip's real map, and a translator that echoes keys so the assertions
// read as the keys chosen rather than as English that may be reworded.
const SITUATION_KEY = {
    [SITUATIONS.RECORD_DANGLING]:       'monitor.why_dangling',
    [SITUATIONS.TARGET_UNAVAILABLE]:    'monitor.why_unavailable',
    [SITUATIONS.RECORD_NOT_CONFIGURED]: 'monitor.why_not_configured',
};
const t = (k) => k;

test('a location-broken row is grouped by its CAUSE, not by its kind', () => {
    // ★ The bug. Both of these are RECORD_NOT_CONFIGURED, and a schedule and a
    // curve are different kinds of record — but one unset setting stopped them
    // both, so they belong under one heading that names that setting.
    const schedule = brokenRowPresentation(
        { function: 'schedule', situation: SITUATIONS.RECORD_NOT_CONFIGURED,
          reason: 'broken.no_home_location' }, t, SITUATION_KEY);
    const curve = brokenRowPresentation(
        { function: 'curve', situation: SITUATIONS.RECORD_NOT_CONFIGURED,
          reason: 'broken.no_home_location' }, t, SITUATION_KEY);

    // ONE key for both, so the two can never be worded differently.
    assert.equal(schedule.group, 'broken.no_home_location');
    assert.equal(curve.group,    'broken.no_home_location');
    assert.equal(schedule.group, curve.group);
});

test('a location-broken row goes to the SETTING, never to its own editor', () => {
    // Opening the schedule editor to fix a missing home location is a wrong
    // instruction, not merely a longer route: there is nothing to change there.
    const r = brokenRowPresentation(
        { function: 'schedule', situation: SITUATIONS.RECORD_NOT_CONFIGURED,
          reason: 'broken.no_home_location' }, t, SITUATION_KEY);
    assert.equal(r.fix, 'location');
});

test('a record broken by its OWN emptiness keeps the kind · why grammar', () => {
    // The regression guard in the other direction: this rule must not swallow
    // every not_configured row into the location heading.
    const r = brokenRowPresentation(
        { function: 'watch', situation: SITUATIONS.RECORD_NOT_CONFIGURED,
          reason: 'watch.broken_no_source' }, t, SITUATION_KEY);
    assert.equal(r.group, 'monitor.fn_watch · monitor.why_not_configured');
    assert.equal(r.fix, null);
});

test('dangling and unavailable rows are untouched, and still open their record', () => {
    const dangling = brokenRowPresentation(
        { function: 'routine', situation: SITUATIONS.RECORD_DANGLING,
          reason: 'cardroutine.broken_orphaned' }, t, SITUATION_KEY);
    assert.equal(dangling.group, 'monitor.fn_routine · monitor.why_dangling');
    assert.equal(dangling.fix, null);

    const dark = brokenRowPresentation(
        { function: 'watch', situation: SITUATIONS.TARGET_UNAVAILABLE,
          reason: 'watch.broken_offline' }, t, SITUATION_KEY);
    assert.equal(dark.group, 'monitor.fn_watch · monitor.why_unavailable');
    assert.equal(dark.fix, null);
});

test('a row with no reason at all still groups and still opens its record', () => {
    // Rows from an older server carry no `reason`. They must degrade to the old
    // behaviour rather than landing in the location bucket.
    const r = brokenRowPresentation(
        { function: 'watch', situation: SITUATIONS.RECORD_DANGLING }, t, SITUATION_KEY);
    assert.equal(r.fix, null);
    assert.equal(r.group, 'monitor.fn_watch · monitor.why_dangling');
});

// ── The reason reaches the PAGE, not only the card ──────────────────────────
// Source-scanned rather than imported, like toggleSwitch.test.js — the rule
// lives in .jsx. See that file for why a dumb scan is the right tool here.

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
    const dir   = path.join(ROOT, 'client', 'src', 'components', 'pages');
    const pages = fs.readdirSync(dir).filter(f => /^page.*Edit\.jsx$/.test(f));
    assert.ok(pages.length >= 3, 'the scan found no editors — the glob has drifted');

    const silent = pages.filter(f => {
        const src = fs.readFileSync(path.join(dir, f), 'utf8');
        return src.includes('forRecord(') && !src.includes('<ReasonLine');
    });
    assert.deepEqual(silent, [],
        `these pages ask what is broken and never say it: ${silent.join(', ')}`);
});
