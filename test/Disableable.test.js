// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Disableable.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ THE FAILURE MODE OF A REGISTRY IS A QUIET UNDERCOUNT, and this one proved
// it: migration 2009 gave a single service its own `enabled`, the switch worked
// perfectly, and the System Monitor's Disabled list simply never mentioned it.
// Nothing was broken enough to notice — the number was just smaller than the
// truth, which is the one kind of wrong an inventory cannot be.
//
// Disableable.js already carries the answer (auditDisableCoverage, run at boot),
// but a WARN in the log is only a rule enforced by whoever reads the log. This
// runs the same audit against the schema the migration stream actually builds,
// so the next `enabled` column added without a registry entry fails the build
// instead of going uncounted.
//
// Building the schema for real, rather than listing expected tables here, is the
// point: a hand-written list of what the schema contains is a second copy of the
// schema, and it would drift the same way the registry did.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync }              from 'node:fs';
import { DatabaseSync }              from 'node:sqlite';
import { resolveMigrationFiles } from '../server/classes/storage/Migrator.js';
import { dirname, join }             from 'node:path';
import { fileURLToPath }             from 'node:url';

import { DISABLEABLE, auditDisableCoverage, nestDisabled, listDisabled, FUNCTION, LEVEL }
    from '../server/classes/storage/Disableable.js';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../server/data/migrations');

// The live schema, built the only way it is ever built — literally the runner's
// own file selection, not a second copy of it. ⚠ This used to exec every *.sql
// in the directory on the reasoning that per-dialect selection was Migrator's
// business; the first migration to ship a `.postgres.sql` variant then handed
// PostgreSQL's syntax to SQLite and took the suite down with it.
function schema() {
    const db = new DatabaseSync(':memory:');
    for (const { file } of resolveMigrationFiles(MIGRATIONS, 'sqlite')) {
        db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
    }
    return db;
}

// Enough of an App for the reader: the two Database methods it calls. No
// DeviceService, so cidName cannot resolve a device name — which is why the
// fixture names its services, and why nothing below asserts on a label.
function app(db) {
    return { Database: {
        all: async (sql, params = []) => db.prepare(sql).all(...params),
        get: async (sql, params = []) => db.prepare(sql).get(...params),
    } };
}

function schemaColumns() {
    const db = schema();

    const columns = [];
    for (const { name } of db.prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all()) {
        for (const column of db.prepare(`PRAGMA table_info(${name})`).all()) {
            columns.push({ table: name, column: column.name });
        }
    }
    db.close();
    return columns;
}

test('every switch the schema has is declared in the registry', () => {
    const db = { listColumns: async () => schemaColumns() };
    // The audit's own return value, not a re-derivation of it: the exclusions it
    // applies (dictionary tables, `is_active` columns that are not user switches)
    // are part of the rule and must not be written twice.
    return auditDisableCoverage({}, db).then(undeclared => {
        assert.deepEqual(undeclared, [],
            'add an entry in server/classes/storage/Disableable.js — the System ' +
            'Monitor will not count what a user switches off there');
    });
});

// ============================================================================
// NESTING
// ============================================================================
// The second half of the same bug, and the bigger one: a switch that silences
// things it never writes to. Disabling an aggregator stops three bridged
// children answering with nothing in any table set to 0, so no registry of
// columns can find them — they have to be DERIVED, then shown under the switch
// that silenced them or the user is left to guess.

const NODE   = 'Matter.123.16';
const LAMP_1 = `${NODE}.1`;
const LAMP_2 = `${NODE}.2`;

test('a switched-off AGGREGATOR reports the bridged children it silenced', async () => {
    // ★ The reported bug, end to end and through real SQL, because this is the
    // half no synthetic row reaches: NOTHING IN ANY TABLE IS SET TO 0 for these
    // children. They are silenced by an OR — the node arm of DeviceService.isMuted
    // — and the only way to list them is to derive them from the node. A registry
    // of columns is structurally incapable of finding them, which is exactly how
    // they went unreported.
    const db = schema();
    db.exec(`
        INSERT INTO node (node_cid, protocol, enabled) VALUES ('${NODE}', 'Matter', 0);
        INSERT INTO device (device_cid, node_cid, is_bridge) VALUES ('Device.b', '${NODE}', 1);
        INSERT INTO device (device_cid, node_cid, bridge_cid) VALUES ('Device.c1', '${NODE}', 'Device.b');
        INSERT INTO device (device_cid, node_cid, bridge_cid) VALUES ('Device.c2', '${NODE}', 'Device.b');
        INSERT INTO device_service (device_cid, endpoint_cid, sort, name)
            VALUES ('Device.b',  '${NODE}.0', 0, 'Tapo Bridge'),
                   ('Device.c1', '${LAMP_1}', 0, 'Lamp 1'),
                   ('Device.c2', '${LAMP_2}', 0, 'Lamp 2');
    `);

    const tree = await listDisabled(app(db));

    assert.equal(tree.length, 1, 'one switch thrown, one item');
    // ★ The bridge's OWN service is not among them. It is the row they hang
    // under, and listing it says "Tapo Bridge is off because Tapo Bridge is off".
    assert.deepEqual(tree[0].children.map(c => c.label), ['Lamp 1', 'Lamp 2']);
    // Not decisions of their own — they come back with the bridge.
    assert.deepEqual(tree[0].children.map(c => c.own_switch), [false, false]);
    db.close();
});

test('a service switched off UNDER a switched-off device keeps its own switch', async () => {
    // The two flags are independent (migration 2009), so this child is the one
    // the bridge coming back will NOT restore. It nests like the others and is
    // listed once, not twice — the derivation must not re-add a service the
    // registry already reported.
    const db = schema();
    db.exec(`
        INSERT INTO node (node_cid, protocol, enabled) VALUES ('${NODE}', 'Matter', 0);
        INSERT INTO device (device_cid, node_cid) VALUES ('Device.d', '${NODE}');
        INSERT INTO device_service (device_cid, endpoint_cid, sort, name)
            VALUES ('Device.d', '${LAMP_1}', 0, 'Lamp 1'),
                   ('Device.d', '${LAMP_2}', 1, 'Lamp 2');
        INSERT INTO service_settings (endpoint_cid, enabled) VALUES ('${LAMP_2}', 0);
    `);

    const tree = await listDisabled(app(db));

    assert.equal(tree.length, 1);
    const children = tree[0].children;
    assert.equal(children.length, 2, 'listed once each, never twice');
    assert.deepEqual(children.map(c => c.own_switch).sort(), [false, true]);
    // ★ And it keeps the name the USER gave it. A service and its settings are
    // one thing in two tables, so the joined name IS this row's own name —
    // reaching past it for a cid lookup on nesting produced a nameless row.
    assert.deepEqual(children.map(c => c.label).sort(), ['Lamp 1', 'Lamp 2']);
    db.close();
});

test('a disabled row carries the response its colour is read from', async () => {
    // The Monitor tints these rows on the same ramp as Offline and Broken, which
    // it can only do from a response the server ships as a fact. Two things have
    // to hold: a device carries its OWN response, and a record carries the
    // loudest of the devices it touches — a watch on the water main is as loud as
    // the water main. Wrong here and a switched-off freezer reads like a
    // switched-off porch lamp.
    const db = schema();
    db.exec(`
        INSERT INTO node (node_cid, protocol, importance, enabled)
            VALUES ('${NODE}', 'Matter', 'ignore', 0),
                   ('Matter.123.17', 'Matter', 'wake', 1);
        INSERT INTO device (device_cid, node_cid) VALUES ('Device.d', '${NODE}');
        INSERT INTO device_service (device_cid, endpoint_cid, sort, name)
            VALUES ('Device.d', '${LAMP_1}', 0, 'Lamp 1');
        INSERT INTO watch (watch_cid, name, enabled) VALUES ('Wtch.1', 'Water main', 0);
        INSERT INTO watch_source (watch_cid, source_cid, target_cid)
            VALUES ('Wtch.1', 'WSrc.1', 'Matter.123.17.1.6.0');
        -- A service switched off on its own, on a device that is still in
        -- service: a top-level row, and the one that has to resolve its level
        -- through its node because an endpoint has no importance column.
        INSERT INTO device (device_cid, node_cid) VALUES ('Device.e', 'Matter.123.17');
        INSERT INTO device_service (device_cid, endpoint_cid, sort, name)
            VALUES ('Device.e', 'Matter.123.17.1', 0, 'Valve');
        INSERT INTO service_settings (endpoint_cid, enabled) VALUES ('Matter.123.17.1', 0);
    `);

    const tree  = await listDisabled(app(db));
    const byId  = new Map(tree.map(r => [r.id, r]));

    assert.equal(byId.get(NODE).importance, 'ignore', 'a device carries its own');
    assert.equal(byId.get('Wtch.1').importance, 'wake', 'a record inherits the loudest it touches');
    // A service has no response of its own and reads at its device's level —
    // the same level the whole device reads at, which is the only answer that
    // cannot disagree with the row above it. True of a derived child…
    assert.equal(byId.get(NODE).children[0].importance, 'ignore');
    // …and of a service switched off on its own, which reaches its node the
    // other way: through its own cid, since nothing handed it one.
    assert.equal(byId.get('Matter.123.17.1').importance, 'wake');
    db.close();
});

const device  = (id) => ({ function: FUNCTION.DEVICE, level: LEVEL.RECORD,  id, own_switch: true,  parents: [] });
const service = (id, own_switch) => ({
    function: FUNCTION.DEVICE, level: LEVEL.SERVICE, id, own_switch,
    self_label: `svc ${id}`, label: `svc ${id}`, parents: [NODE],
});

test('a switched-off device carries what it silenced, and still counts as one', () => {
    // ★ THE BUG. Both halves in one assertion: the children are present (they
    // were invisible), and the count is unchanged (they are one decision, not
    // three). Either half alone is a different bug.
    const tree = nestDisabled([device(NODE), service(LAMP_1, false), service(LAMP_2, false)]);

    assert.equal(tree.length, 1, 'three rows in, ONE decision out');
    assert.deepEqual(tree[0].children.map(c => c.id), [LAMP_1, LAMP_2]);
});

test('a child that also carries its own switch says so', () => {
    // The one fact the indent gets wrong on its own. Everything under a parent
    // returns when the parent does — except this, because the two flags are
    // independent (migration 2009). A user reading the indent as "these all come
    // back together" would be wrong about exactly this row.
    const tree = nestDisabled([device(NODE), service(LAMP_1, false), service(LAMP_2, true)]);

    const [consequence, own] = tree[0].children;
    assert.equal(consequence.own_switch, false);
    assert.equal(own.own_switch, true);
});

test('a child whose parent is NOT switched off stands on its own', () => {
    // The ordinary case, and the regression guard for the fix that started this:
    // one service of a live device, which must still be a top-level row.
    const tree = nestDisabled([service(LAMP_1, true)]);

    assert.equal(tree.length, 1);
    assert.deepEqual(tree[0].children, []);
});

test('nesting attaches to the NEAREST switched-off ancestor', () => {
    // A run row inside a time-frame inside a schedule. Whichever of the two
    // silenced it is the one that explains it — and with both off, the nearer
    // one is the better explanation.
    const run = { id: 'Rout.1', level: LEVEL.RUN, own_switch: true,
                  parents: ['WSrc.1', 'Wtch.1'] };

    const both = nestDisabled([
        { id: 'Wtch.1', level: LEVEL.RECORD, own_switch: true, parents: [] },
        { id: 'WSrc.1', level: LEVEL.WHEN,   own_switch: true, parents: ['Wtch.1'] },
        run,
    ]);
    // WSrc.1 is itself nested, so it is not an anchor — the run row lands on the
    // watch. Nothing goes two deep: one indent, whatever the chain's length.
    assert.equal(both.length, 1);
    assert.deepEqual(both[0].children.map(c => c.id), ['WSrc.1', 'Rout.1']);

    // Watch live, time-frame off: the time-frame is the top-level row and the
    // run row hangs under it.
    const sourceOnly = nestDisabled([
        { id: 'WSrc.1', level: LEVEL.WHEN, own_switch: true, parents: ['Wtch.1'] },
        run,
    ]);
    assert.equal(sourceOnly.length, 1);
    assert.deepEqual(sourceOnly[0].children.map(c => c.id), ['Rout.1']);
});

test('a nested row is named after ITSELF, not after its parent', () => {
    // Standing on its own, a sub-row is named after the record it belongs to —
    // that is what makes "Watch · When → Porch Light at Dusk" readable. Printed
    // UNDER that record, the same name reads as a duplicate row.
    const tree = nestDisabled([
        { id: 'Wtch.1', level: LEVEL.RECORD, label: 'Porch Light at Dusk', own_switch: true, parents: [] },
        { id: 'WSrc.1', level: LEVEL.WHEN, label: 'Porch Light at Dusk',
          self_label: 'Motion — Front (Porch)', own_switch: true, parents: ['Wtch.1'] },
    ]);

    assert.equal(tree[0].label, 'Porch Light at Dusk');
    assert.equal(tree[0].children[0].label, 'Motion — Front (Porch)');
    // And the alternative name does not ride along on the wire for the client to
    // pick between — one name reaches the screen.
    assert.equal('self_label' in tree[0].children[0], false);
});

test('a nested row with nothing to name itself after carries no name at all', () => {
    // A Time-Frame watches the clock, not a device, so it has no target to be
    // named after. Null, never a cid: the client prints the level word, and the
    // standing rule is that a name never contains a cid.
    const tree = nestDisabled([
        { id: 'Wtch.1', level: LEVEL.RECORD, label: 'Thermostat', own_switch: true, parents: [] },
        { id: 'WSrc.1', level: LEVEL.TIME_FRAME, label: 'Thermostat', own_switch: true, parents: ['Wtch.1'] },
    ]);

    assert.equal(tree[0].children[0].label, null);
});

test('a service taken out of service on its own is counted', () => {
    // The specific undercount above, pinned so it cannot come back if the entry
    // is ever dropped as redundant with node.enabled. It is not: the two flags
    // are independent (migration 2009), so switching the device back on leaves a
    // separately-muted service muted.
    const entry = DISABLEABLE.find(e => e.table === 'service_settings');
    assert.ok(entry, 'service_settings.enabled is missing from DISABLEABLE');
    assert.equal(entry.column, 'enabled');

    // ★ No parent_join, deliberately. The highest-level rule exists because
    // re-enabling a parent restores its children in one move; a device does not
    // restore its services, so a service is never a child for counting purposes.
    assert.equal(entry.parent_join?.where ?? '1=1', '1=1');
});
