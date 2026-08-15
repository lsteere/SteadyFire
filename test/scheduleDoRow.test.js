// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// scheduleDoRow.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// The Do-schedule round trip: watch_source rows in, editor rows out, and back.
// Every bug this file has grown was a field that survived one direction and not
// the other — silent in both cases, because the server treats a missing flag as
// ON and a missing kind as a routine.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    newScheduleDoRow, sortScheduleDoRows, scheduleDoRowsError, scheduleDoRowSig,
    scheduleDoRowsFromSources, scheduleDoRowsToSources, maskToDays, daysToMask,
} from '../client/src/components/_scheduleDoRow.js';

const at = (time, extra = {}) => ({
    fire_mode: 'schedule_do',
    time_spec: JSON.stringify({ type: 'fixed', time, ...extra }),
    enabled: 1,
    ...(extra.run ? { run: extra.run } : {}),
});

test('a PARKED time-frame survives the round trip', () => {
    // ⚠ The invariant stated at the top of _scheduleDoRow.js. The server treats
    // a missing flag as ON, so dropping it does not fail loudly — it silently
    // un-parks the row on the next save of anything else.
    const [row] = scheduleDoRowsFromSources(
        [{ fire_mode: 'schedule_do', time_spec: '{"type":"fixed","time":"06:00"}', enabled: 0 }], []);
    assert.equal(row.enabled, 0);
    assert.equal(scheduleDoRowsToSources([row])[0].enabled, 0);
    // And it reaches the dirty signature, or Save greys out on the only edit made.
    assert.notEqual(JSON.stringify(scheduleDoRowSig(row)),
                    JSON.stringify(scheduleDoRowSig({ ...row, enabled: 1 })));
});

test("★ a time-frame's run list round-trips its routines in order", () => {
    // `s.run.map(linkedFromAction)` used to feed map's INDEX into a second
    // `kind` argument, so every alert in a run list came back as a routine.
    // Phase 5 removed both alerts and that argument; what still has to hold is
    // that the list survives the trip out and back with its order intact.
    const [row] = scheduleDoRowsFromSources([{
        fire_mode: 'schedule_do', time_spec: '{"type":"fixed","time":"06:00"}', enabled: 1,
        run: [{ kind: 'routine', action_cid: 'Rout.1', name: 'Cool', execution_order: 1, enabled: 1 },
              { kind: 'routine', action_cid: 'Rout.2', name: 'Siren', execution_order: 2, enabled: 1 }],
    }], []);
    assert.deepEqual(row.run.map(r => r.kind), ['routine', 'routine']);
    assert.deepEqual(row.run.map(r => r.routine_cid), ['Rout.1', 'Rout.2']);
    assert.deepEqual(scheduleDoRowsToSources([row])[0].actions.map(a => a.id),
                     ['Rout.1', 'Rout.2']);
});

test("a time-frame's answer to a parameterized routine survives", () => {
    // The value belongs to the LINK: 08:00 runs "Cool To" at 72, 11:30 at 73.
    const [row] = scheduleDoRowsFromSources([{
        fire_mode: 'schedule_do', time_spec: '{"type":"fixed","time":"08:00"}', enabled: 1,
        run: [{ kind: 'routine', action_cid: 'Rout.1', name: 'Cool To ?',
                execution_order: 1, enabled: 1, params: '{"value":72}' }],
    }], []);
    assert.equal(row.run[0].params, '{"value":72}');
    assert.equal(scheduleDoRowsToSources([row])[0].actions[0].params, '{"value":72}');
    // Changing only the value must read as dirty.
    const other = { ...row, run: [{ ...row.run[0], params: '{"value":73}' }] };
    assert.notEqual(JSON.stringify(scheduleDoRowSig(row)),
                    JSON.stringify(scheduleDoRowSig(other)));
});

test('every row gets a UNIQUE key, loaded and added alike', () => {
    // Two rows sharing a key is what made patchRow edit two rows and deleteRow
    // delete two. Loading and adding used to mint from separate counters.
    const rows = scheduleDoRowsFromSources([at('06:00'), at('07:00'), at('08:00')], []);
    const all  = [...rows, newScheduleDoRow(), newScheduleDoRow()];
    const keys = all.map(r => r._key);
    assert.equal(new Set(keys).size, keys.length);
    // A second editor session must not reissue the first session's keys.
    const again = scheduleDoRowsFromSources([at('06:00')], []);
    assert.equal(keys.includes(again[0]._key), false);
});

test('rows are saved in the time order the user read them', () => {
    const rows = scheduleDoRowsFromSources([at('22:00'), at('06:00'), at('13:30')], []);
    assert.deepEqual(sortScheduleDoRows(rows).map(r => r.spec.time),
                     ['06:00', '13:30', '22:00']);
    // evaluation_order follows that order, not the order they arrived.
    const out = scheduleDoRowsToSources(rows);
    assert.deepEqual(out.map(s => s.evaluation_order), [1, 2, 3]);
    assert.deepEqual(out.map(s => JSON.parse(JSON.stringify(s.time_spec)).time),
                     ['06:00', '13:30', '22:00']);
});

test('a row with no time yet sorts LAST rather than first', () => {
    const rows = [...scheduleDoRowsFromSources([at('06:00')], []), newScheduleDoRow()];
    assert.equal(sortScheduleDoRows(rows).at(-1).spec.time, '');
});

test('a special date REPLACES the weekday gate rather than narrowing it', () => {
    const row = { ...newScheduleDoRow(), spec: { type: 'fixed', time: '09:00' },
                  days: daysToMask([1, 2]), holidays: 'skip',
                  special_date: { name: 'Christmas', offset_days: -1 } };
    const spec = scheduleDoRowsToSources([row])[0].time_spec;
    assert.deepEqual(spec.special_date, { name: 'Christmas', offset_days: -1 });
    // The weekday gate and its holiday rule are left OFF entirely, not stored dead.
    assert.equal('days' in spec, false);
    assert.equal('holidays' in spec, false);
});

test('an every-day row stores no day list at all', () => {
    const base = { ...newScheduleDoRow(), spec: { type: 'fixed', time: '09:00' } };
    assert.equal('days' in scheduleDoRowsToSources([{ ...base, days: 0 }])[0].time_spec, false);
    assert.equal('days' in scheduleDoRowsToSources([{ ...base, days: 0x7F }])[0].time_spec, false);
    assert.deepEqual(scheduleDoRowsToSources([{ ...base, days: daysToMask([0, 6]) }])[0].time_spec.days,
                     [0, 6]);
});

test('the day gate rides on the ROW and cannot leak back into the spec', () => {
    // Stripped on the way in, so a round trip cannot smuggle a stale copy.
    const [row] = scheduleDoRowsFromSources([{
        fire_mode: 'schedule_do', enabled: 1,
        time_spec: '{"type":"fixed","time":"06:00","days":[1,2],"holidays":"skip"}',
    }], []);
    assert.deepEqual(row.spec, { type: 'fixed', time: '06:00' });
    assert.equal(row.days, daysToMask([1, 2]));
    assert.equal(row.holidays, 'skip');
    const back = scheduleDoRowsToSources([row])[0].time_spec;
    assert.deepEqual(back.days, [1, 2]);
    assert.equal(back.holidays, 'skip');
});

test('the weekday bitmask round-trips and matches Date.getDay()', () => {
    assert.deepEqual(maskToDays(daysToMask([0, 3, 6])), [0, 3, 6]);
    assert.equal(daysToMask([0]), 1);      // Sunday = bit 0
    assert.equal(daysToMask([6]), 64);     // Saturday = bit 6
    assert.deepEqual(maskToDays(0), []);
    assert.deepEqual(daysToMask(null), 0);
});

test('non-schedule sources are ignored, and a bad spec does not throw', () => {
    const rows = scheduleDoRowsFromSources(
        [at('06:00'), { fire_mode: 'change', target_cid: 'Matter.1.2.3' }], []);
    assert.equal(rows.length, 1);
    assert.doesNotThrow(() => scheduleDoRowsFromSources(
        [{ fire_mode: 'schedule_do', time_spec: 'not json', enabled: 1 }], []));
    assert.deepEqual(scheduleDoRowsFromSources(null, []), []);
});

test('a save is refused until every row has a time AND something to run', () => {
    assert.equal(scheduleDoRowsError([]), 'scheddo.need_row');
    assert.equal(scheduleDoRowsError([newScheduleDoRow()]), 'scheddo.need_time');
    const timed = { ...newScheduleDoRow(), spec: { type: 'fixed', time: '06:00' } };
    assert.equal(scheduleDoRowsError([timed]), 'scheddo.need_run');
    assert.equal(scheduleDoRowsError([{ ...timed, run: [{ kind: 'routine', routine_cid: 'Rout.1' }] }]),
                 null);
});

test('a lone migrated source adopts the watch default run; several do not', () => {
    const fallback = [{ kind: 'routine', routine_cid: 'Rout.1', name: 'Cool' }];
    assert.deepEqual(scheduleDoRowsFromSources([at('06:00')], fallback)[0].run, fallback);
    // With two rows the default is ambiguous, so neither claims it.
    const two = scheduleDoRowsFromSources([at('06:00'), at('07:00')], fallback);
    assert.deepEqual(two.map(r => r.run), [[], []]);
});
