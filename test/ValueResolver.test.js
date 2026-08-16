// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ValueResolver.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ A DEVICE TYPE MAY RENAME A STATE; IT MAY NOT REDEFINE ONE. An endpoint-type
// override row changes the WORD an attribute resolves to — Open/Closed for a
// valve, Sounding/Silent for a noisemaker (migration 2015) — and that word is
// display. is_active is the logical on/off the entire client switches on, and it
// is derived from inbound_value, never from the word. Wiring it to the word
// would mean a speaker could sound the house and still draw itself silent, which
// is the exact failure migration 2014 was written to fix.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { ValueResolver } from '../server/classes/domain/ValueResolver.js';
import { Dictionaries }  from '../server/classes/storage/Dictionaries.js';

const ONOFF = { protocol: 'YoLink', cluster_id: 6, attribute_id: 0, type: 'boolean', value_category: 'mapped' };

// Cluster 6's boolean: the generic words, and the two types that rename them.
const GENERIC = { YoLink: { 6: { 0: {
    'false': { inbound_value: 'false', internal_value: 'Off', hot_value: 0 },
    'true':  { inbound_value: 'true',  internal_value: 'On',  hot_value: 1 },
} } } };

const OVERRIDE = { YoLink: {
    61008: { 6: { 0: {
        'false': { inbound_value: 'false', internal_value: 'Silent',   hot_value: 0 },
        'true':  { inbound_value: 'true',  internal_value: 'Sounding', hot_value: 1 },
    } } },
    // The valve is the case that separates is_active from hot_value: it is
    // logically active when Open, and hot when Closed.
    61007: { 6: { 0: {
        'false': { inbound_value: 'false', internal_value: 'Closed', hot_value: 1 },
        'true':  { inbound_value: 'true',  internal_value: 'Open',   hot_value: 0 },
    } } },
} };

function resolver() {
    const Dict_ = Object.assign(Object.create(Dictionaries.prototype), {
        CLUSTER_ADAPTER_DICT:          GENERIC,
        CLUSTER_ADAPTER_OVERRIDE_DICT: OVERRIDE,
        CLUSTER_TYPE_DEF_DICT:         {},      // not a bitmap
    });
    return new ValueResolver({ Dictionaries: Dict_ });
}

test('a type renames the state without changing what the state MEANS', () => {
    const silent   = resolver()._resolveMapped(ONOFF, false, 61008);
    const sounding = resolver()._resolveMapped(ONOFF, true,  61008);

    assert.equal(silent.new_value,   'Silent');
    assert.equal(sounding.new_value, 'Sounding');

    // ★ The word changed; the logical on/off did not. This is what keeps a
    // sounding speaker's own card lit.
    assert.equal(silent.is_active,   false);
    assert.equal(sounding.is_active, true);
});

test('hot is a display flag a type may invert; is_active is not', () => {
    const open = resolver()._resolveMapped(ONOFF, true, 61007);
    assert.equal(open.new_value, 'Open');
    assert.equal(open.is_active, true);   // logically active
    assert.equal(open.hot_value, 0);      // but not the state worth showing hot
});

test('a type with no rows of its own falls back to the generic word', () => {
    const on = resolver()._resolveMapped(ONOFF, true, 61003);
    assert.equal(on.new_value, 'On');
    assert.equal(on.is_active, true);
});

// ============================================================================
// OUTBOUND — the resolved value on its way back to the wire
// ============================================================================
// ★★ THE HALF THAT DID NOT EXIST. resolve() has always turned a Matter setpoint's
// hundredths into Celsius; nothing turned Celsius back. Every attribute in the
// system has a multiplier of 1 except the scaled ones, so writing worked
// everywhere it was tried and was wrong only for temperatures — a routine
// setting a thermostat to 71 wrote 0.71 °C, which the device refuses without
// ever failing the write. There is no error to notice, which is what makes the
// round trip worth asserting rather than trusting.

const SETPOINT = {
    protocol: 'Matter', cluster_id: 513, attribute_id: 17,
    name: 'OccupiedCoolingSetpoint', type: 'temperature', unit: '°C',
    multiplier: 0.01, precision: 0, value_category: 'numeric',
};
const PLAIN = {
    protocol: 'Matter', cluster_id: 8, attribute_id: 0,
    name: 'CurrentLevel', type: 'int8u', multiplier: 1, precision: 0,
    value_category: 'numeric',
};

function numericResolver() {
    const Dict_ = Object.assign(Object.create(Dictionaries.prototype), {
        ATTRIBUTE_DICT: { Matter: { 513: { 17: SETPOINT }, 8: { 0: PLAIN } } },
    });
    return new ValueResolver({ Dictionaries: Dict_ });
}

test('★★ a scaled value goes out the way it came in', () => {
    const R = numericResolver();

    // 2167 hundredths is 21.7 °C inbound — a temperature keeps one decimal
    // whatever its display precision says, so whole-degree °F stepping survives
    // (two °F map to one whole °C) — and 21.7 °C is 2170 back out.
    assert.equal(R._resolveLinear(SETPOINT, 2167).new_value, 21.7);
    assert.equal(R.toWire('Matter', 513, 17, 21.7), 2170);

    // ★ THE BUG, stated as itself: the number a Fahrenheit reader types is
    // 71, which is 21.6667 °C — and what must reach the device is 2167, not 71.
    assert.equal(R.toWire('Matter', 513, 17, 21.6667), 2167);
    assert.notEqual(R.toWire('Matter', 513, 17, 21.6667), 71);
});

test('an unscaled value is handed over untouched', () => {
    const R = numericResolver();
    assert.equal(R.toWire('Matter', 8, 0, 254), 254);

    // An attribute the dictionary has never heard of must reach the device as
    // itself rather than be zeroed by a conversion that cannot be looked up.
    assert.equal(R.toWire('Matter', 9999, 1, 42), 42);
    // So must anything that is not a number — a mapped state, a string.
    assert.equal(R.toWire('Matter', 513, 17, 'Heat'), 'Heat');
});

test('a stored value prints with its own precision and unit', () => {
    const R = numericResolver();
    // What an auto-derived routine name says a step sets. String() would have
    // put the whole float in the name.
    assert.equal(R.displayOf('Matter', 513, 17, 21.6667), '22°C');
    assert.equal(R.displayOf('Matter', 8, 0, 254), '254');
    // Nothing to say about an unknown attribute — the caller keeps its own text.
    assert.equal(R.displayOf('Matter', 9999, 1, 42), null);
});
