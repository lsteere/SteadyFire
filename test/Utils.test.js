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
    buildCid, AUTO_NAME_PREFIX, isAutoName, stripAutoName, markAutoName, customName,
    qualifyLabel, productIdentity, cidName, scrubCids, markReported, isReported,
    setDebug, isDebug, uuidv7, extractTimestamp, isValidUuid, isValidUuidv7,
    hasNameResolver, NAMELESS_ENTITIES,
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

test('the leading marker IS the flag — there is no companion boolean', () => {
    assert.equal(isAutoName(`${AUTO_NAME_PREFIX}Kitchen Lamp — On`), true);
    assert.equal(isAutoName(''), true);        // never named yet
    assert.equal(isAutoName('   '), true);
    assert.equal(isAutoName(null), true);
    assert.equal(isAutoName(undefined), true);
    assert.equal(isAutoName('Kitchen Lamp'), false);
});

// The marker is a stored character, so SQL has to handle it as one. Two rules
// the character itself must satisfy, both of which a plausible candidate breaks:
//
// - AutoName.refreshAll binds `marker + '%'` into a LIKE with no ESCAPE clause,
//   so a marker that IS a wildcard ("_" was a real candidate — quiet, typable,
//   never leads a name) would silently match EVERY row and rewrite hand-written
//   names as auto ones.
// - Migration 2027 rewrites the old marker with `substr(name, 2)`, and the sort
//   sites trim it with `LTRIM(name, ?)`. Both assume exactly one character.
test('the marker is one character and not a LIKE wildcard', () => {
    assert.equal([...AUTO_NAME_PREFIX].length, 1);
    assert.equal(AUTO_NAME_PREFIX.length, 1);          // one UTF-16 unit too: slice() counts these
    assert.equal('%_'.includes(AUTO_NAME_PREFIX), false);
});

test('the marker round-trips, and stripping is safe on every value', () => {
    assert.equal(stripAutoName(markAutoName('Cool To')), 'Cool To');
    assert.equal(markAutoName(null), null);        // null in, null out
    assert.equal(stripAutoName('Custom Name'), 'Custom Name');
    assert.equal(stripAutoName(null), '');
    assert.equal(stripAutoName(''), '');
    assert.equal(markAutoName('x').startsWith(AUTO_NAME_PREFIX), true);
});

// customName is the PRECEDENCE question, not the display one: several chains
// rank a stored name above a derived identity ("this service's name, else the
// product's"), and they all used to test the column for null. Once services name
// themselves that test is wrong — a row nobody has named would outrank the
// vendor's name for the same hardware.
test('an auto name is NOT a name someone chose', () => {
    assert.equal(customName(`${AUTO_NAME_PREFIX}Contact Sensor`), null);
    assert.equal(customName(null), null);
    assert.equal(customName(''), null);
    assert.equal(customName('   '), null);
    assert.equal(customName('Tuna'), 'Tuna');
    // A legacy row reading like a derived name is still the user's — nothing but
    // the marker decides, which is the whole reason the marker exists.
    assert.equal(customName('Contact Sensor 1'), 'Contact Sensor 1');
});

// What an unnamed DEVICE is CALLED — the rule the client falls back to and the
// server derives from. See the helpers test for why the two must agree.
test('a device is named after its hardware, and vendor alone is not an identity', () => {
    assert.equal(productIdentity('YoLink', 'Hallway Door'), 'YoLink Hallway Door');
    // Every YoLink node carries vendor_name "YoLink", so joining unguarded
    // labelled a device with no product name just "YoLink" — worse than nothing,
    // because it displaced a real answer with a brand.
    assert.equal(productIdentity('YoLink', null), null);
    assert.equal(productIdentity(null, 'Hallway Door'), 'Hallway Door');
    assert.equal(productIdentity(null, null), null);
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

// ── cidName names WHICH one ─────────────────────────────────────────────────

// The two Pi speakers, as DeviceService indexes them: same type, same (absent)
// location, told apart only by the name the user gave each in the audio devices
// card. `getServiceName` is the adapter hook that reads it.
function twoSpeakers(provided = true) {
    const ep = (cid) => ({ endpoint_cid: cid, protocol: 'Local', endpoint_type_name: 'Annunciator' });
    const NAMES = {
        'Local.host.server.7232': 'USB Audio Device',
        'Local.host.server.2910': 'Monitor HDMI Audio',
    };
    return {
        DeviceService: {
            getEndpoint: (cid) => NAMES[cid] ? ep(cid) : undefined,
            getNode:     () => ({ node_cid: 'Local.host.server' }),
        },
        Local: provided ? { getServiceName: (cid) => NAMES[cid] ?? null } : {},
    };
}

test('★ two services of one type resolve to DIFFERENT names', async () => {
    // The bug: the System Monitor listed "Annunciator" as offline and left the
    // user to guess which speaker. Every cid naming either resolved to the same
    // three words, because the type was the whole identity.
    const app = twoSpeakers();
    const a = await cidName(app, 'Local.host.server.7232');
    const b = await cidName(app, 'Local.host.server.2910');
    assert.equal(a, 'Annunciator (USB Audio Device)');
    assert.equal(b, 'Annunciator (Monitor HDMI Audio)');
    assert.notEqual(a, b);
});

test('an adapter that provides no name still resolves to the type', async () => {
    // Every protocol but Local implements no getServiceName, and a service with
    // no borrowed name must read exactly as it always did.
    assert.equal(await cidName(twoSpeakers(false), 'Local.host.server.7232'), 'Annunciator');
});

test('the provided name is read LIVE, never stored', async () => {
    // ⚠ It is the name the user typed on the audio devices card, not
    // device_service.name — that column is theirs and stays NULL until they fill
    // it in. Renaming the speaker there must change this the next time it is
    // asked, with nothing to migrate.
    const app = twoSpeakers();
    assert.equal(await cidName(app, 'Local.host.server.7232'), 'Annunciator (USB Audio Device)');
    app.Local.getServiceName = () => 'Kitchen';
    assert.equal(await cidName(app, 'Local.host.server.7232'), 'Annunciator (Kitchen)');
});

// ── cidName says WHERE, every time ──────────────────────────────────────────

// One YoLink door sensor, indexed and stored. `Device.identityForEndpoint` is
// the one read behind the location: a name a PERSON wrote (null when the server
// derived it) and the location of the DEVICE that owns the endpoint.
function doorSensor({ service_name = null, location = 'Back Door' } = {}) {
    return {
        DeviceService: {
            getEndpoint: () => ({
                endpoint_cid: 'YoLink.fab.node.1', protocol: 'YoLink',
                endpoint_type_name: 'DoorSensor',
            }),
            getNode: () => ({ node_cid: 'YoLink.fab.node' }),
        },
        Device: { identityForEndpoint: async () => ({ service_name, device_name: null, location }) },
    };
}

test('★ a service that has a name of its own STILL says where it is', async () => {
    // The regression, exactly. {source_device_name} resolved through
    // Device.getName — the bare column — and was right only by accident while
    // that column stayed NULL and the cid fallback got scrubbed instead. Once
    // services named themselves the fallback stopped firing and the location
    // left every alert in the house: "The Door Sensor has been left Open", on a
    // house with five services called "Door Sensor".
    assert.equal(await cidName(doorSensor(), 'YoLink.fab.node.1'), 'Door Sensor (Back Door)');
    assert.equal(
        await cidName(doorSensor({ service_name: 'Dog Flap' }), 'YoLink.fab.node.1'),
        'Dog Flap (Back Door)');
});

test('a name a PERSON wrote outranks the type we derived', async () => {
    // The card shows the custom name, and the person reading the alert is
    // looking at the card. Deriving one anyway describes a service two ways.
    assert.equal(
        await cidName(doorSensor({ service_name: 'Dog Flap' }), 'YoLink.fab.node.1'),
        'Dog Flap (Back Door)');
});

test('a device with no location gets no empty parens', async () => {
    assert.equal(await cidName(doorSensor({ location: null }), 'YoLink.fab.node.1'), 'Door Sensor');
});

test('★ two devices on ONE node can be in DIFFERENT rooms', async () => {
    // Location belongs to the DEVICE, not the node. The retired
    // Location.labelForNode took the node's representative device (the BRIDGE)
    // and gave its room to everything on that node, so a hub hosting devices in
    // three rooms announced all of them in the hub's room — not a missing
    // location, a confidently wrong one. One live node here has 4 devices in 3.
    const ROOMS = { 'Matter.fab.16.3': 'Kitchen', 'Matter.fab.16.4': 'Garage' };
    const app = {
        DeviceService: {
            getEndpoint: (cid) => ({ endpoint_cid: cid, protocol: 'Matter',
                                     endpoint_type_name: 'ContactSensor' }),
            getNode: () => ({ node_cid: 'Matter.fab.16' }),
        },
        Device: {
            identityForEndpoint: async (cid) => ({ service_name: null, location: ROOMS[cid] }),
        },
    };
    assert.equal(await cidName(app, 'Matter.fab.16.3'), 'Contact Sensor (Kitchen)');
    assert.equal(await cidName(app, 'Matter.fab.16.4'), 'Contact Sensor (Garage)');
});

test('the auto marker never survives into a name a person reads', async () => {
    // "·" says the SERVER wrote this text — bookkeeping, not part of the name.
    // A live log line read "Hold countdown cleared for ·All Door Sensors".
    const cid = buildCid(ENTITY.GROUP);
    const app = { Group: { GROUPS: { [cid]: { name: markAutoName('All Door Sensors') } } } };
    assert.equal(await cidName(app, cid), 'All Door Sensors');
});

test('★ every entity kind is either resolvable or DECLARED nameless', () => {
    // A prefix missing from the resolver map is indistinguishable from one with
    // nothing to say, so the map fell behind ENTITY silently — and the only
    // symptom was a raw cid on someone's screen. Measured on a live system_log:
    // 835 of 20,000 lines carried one, every one a kind the map did not list.
    // Minting a new entity kind now has to answer this question at that time.
    for (const prefix of Object.values(ENTITY)) {
        const resolvable = hasNameResolver(prefix);
        const declared   = Object.hasOwn(NAMELESS_ENTITIES, prefix);
        assert.ok(resolvable !== declared,
            `${prefix}: ${resolvable && declared ? 'both resolvable and declared nameless'
                : 'neither resolvable nor declared nameless — it will print as a raw cid'}`);
    }
});
