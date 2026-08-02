// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Utils.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// Covers the three things in shared/Utils.js that other code trusts blindly:
// entity-cid minting, the auto-name marker, and the cid→name resolver that
// stands between raw composite IDs and every user-facing string.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    buildCid, AUTO_NAME_PREFIX, isAutoName, stripAutoName, markAutoName,
    qualifyLabel, cidName, scrubCids, markReported, isReported,
    setDebug, isDebug, uuidv7, extractTimestamp, isValidUuid, isValidUuidv7,
} from '../shared/Utils.js';
import { ENTITY, RETIRED_ENTITY_PREFIXES, isEntityPrefix, parseId } from '../shared/cid.js';

test('buildCid mints only DECLARED prefixes', () => {
    // An unknown prefix would be written to the database, where it outlives the
    // mistake — so it throws at the mint site instead.
    const cid = buildCid(ENTITY.WATCH_SOURCE);
    assert.equal(parseId(cid).type_id, ENTITY.WATCH_SOURCE);
    assert.equal(isValidUuidv7(cid.split('.')[1]), true);
    assert.throws(() => buildCid('NotARealEntity'), /not a declared entity prefix/);
    assert.throws(() => buildCid(undefined));
});

test('a RETIRED prefix can never be minted again', () => {
    // They exist in historical rows so the startup audit can tell "old data" from
    // "code and data have drifted". None may be reused for a new entity kind —
    // Auto→Rout, Trig/Tsrc→Wtch/Wsrc, Sch→SchAllow.
    for (const dead of RETIRED_ENTITY_PREFIXES) {
        assert.equal(isEntityPrefix(dead), false, `${dead} is mintable again`);
        assert.throws(() => buildCid(dead), `${dead} minted`);
        assert.equal(Object.values(ENTITY).includes(dead), false, `${dead} reused`);
    }
});

test('a leading "*" IS the flag — there is no companion boolean', () => {
    assert.equal(isAutoName('*Kitchen Lamp — On'), true);
    assert.equal(isAutoName(''), true);        // never named yet
    assert.equal(isAutoName('   '), true);
    assert.equal(isAutoName(null), true);
    assert.equal(isAutoName(undefined), true);
    assert.equal(isAutoName('Kitchen Lamp'), false);
});

test('the marker round-trips, and stripping is safe on every value', () => {
    assert.equal(stripAutoName(markAutoName('Cool To')), 'Cool To');
    assert.equal(markAutoName(null), null);        // null in, null out
    assert.equal(stripAutoName('Custom Name'), 'Custom Name');
    assert.equal(stripAutoName(null), '');
    assert.equal(stripAutoName(''), '');
    assert.equal(markAutoName('x').startsWith(AUTO_NAME_PREFIX), true);
});

test('"Name (Location)" is the system-wide form, in ONE place', () => {
    assert.equal(qualifyLabel('Motion Sensor', 'Kitchen'), 'Motion Sensor (Kitchen)');
    // No location = no empty parentheses.
    assert.equal(qualifyLabel('Motion Sensor', null), 'Motion Sensor');
    assert.equal(qualifyLabel('Motion Sensor', ''), 'Motion Sensor');
    assert.equal(qualifyLabel(null, null), '');
});

test('a cid naming nothing we own comes back UNCHANGED', async () => {
    // This resolve-or-return guarantee is what makes scrubbing free-form text
    // safe: a token that merely looks like a cid can never be mangled.
    for (const cid of [
        'Matter.12870094331232977000.5.1.6.0',   // device cid, no DeviceService
        'Matter.12870094331232977000.5',
        'Matter.12870094331232977000',
        `Curve.${uuidv7()}`,                     // entity cid, no manager
        `Zzz.${uuidv7()}`,                       // prefix with no resolver at all
        'not-a-cid',
    ]) {
        assert.equal(await cidName(null, cid), cid);
    }
});

test('cidName tolerates rubbish rather than throwing in a render path', async () => {
    assert.equal(await cidName(null, null), null);
    assert.equal(await cidName(null, ''), '');
    assert.equal(await cidName(null, 42), 42);
});

test('scrubbing stays RAW until the dictionaries load', async () => {
    // Early boot has no protocol set to anchor on, so logging must pass through
    // untouched rather than guess.
    const text = 'node Matter.12870094331232977000.5 went offline';
    assert.equal(await scrubCids(null, text), text);
    assert.equal(await scrubCids({ Dictionaries: { CLUSTER_DICT: {} } }, text), text);
    assert.equal(await scrubCids(null, ''), '');
    assert.equal(await scrubCids(null, null), null);
});

test('one failure gets one line — a reported error stays reported', () => {
    const e = new Error('device unreachable');
    assert.equal(isReported(e), false);
    assert.equal(markReported(e), e);          // returned, for `throw markReported(e)`
    assert.equal(isReported(e), true);
    // Never throws on a non-object rejection value.
    assert.equal(isReported(null), false);
    assert.equal(isReported('a string'), false);
    assert.equal(markReported(null), null);
});

test('debug logging is off unless switched on', () => {
    const before = isDebug();
    try {
        setDebug(false); assert.equal(isDebug(), false);
        setDebug(true);  assert.equal(isDebug(), true);
    } finally {
        setDebug(before);
    }
});

test('uuidv7 is unique and well-formed', () => {
    const ids = Array.from({ length: 500 }, uuidv7);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) {
        assert.equal(isValidUuid(id), true);
        assert.equal(isValidUuidv7(id), true);
    }
});

test('uuidv7 sorts by time ACROSS milliseconds, which is why it indexes well', async () => {
    // Deliberately not asserted within one millisecond: ids minted in the same
    // millisecond differ only in their random tail, so their relative order is
    // arbitrary by design. The guarantee is across the timestamp, and it has to
    // be tested across one or the assertion is comparing two sorted arrays.
    const ids = [];
    for (let i = 0; i < 4; i++) {
        ids.push(uuidv7());
        await new Promise(r => setTimeout(r, 3));
    }
    assert.deepEqual([...ids].sort(), ids);

    const stamps = ids.map(id => extractTimestamp(id).getTime());
    for (let i = 1; i < stamps.length; i++) assert.ok(stamps[i] > stamps[i - 1]);
    assert.ok(Math.abs(stamps[0] - Date.now()) < 60_000, 'embedded timestamp is wrong');
});

test('a v4 uuid is a valid uuid but NOT a valid uuidv7', () => {
    const v4 = '9b2f4c1e-6d3a-4f7b-8e21-1c4d5a6b7c8d';
    assert.equal(isValidUuid(v4), true);
    assert.equal(isValidUuidv7(v4), false);
    assert.equal(isValidUuid('nope'), false);
    assert.equal(isValidUuidv7('nope'), false);
});
