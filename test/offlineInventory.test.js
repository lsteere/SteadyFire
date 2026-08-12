// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// offlineInventory.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The Offline section read the NODE index and nothing else, which was the
// whole of "offline" for as long as a service could only go dark by way of its
// device. A Pi speaker broke that: the host node IS the server process and can
// never be offline, so an unplugged USB speaker was invisible to every count on
// the System Monitor while its card sat there reading ready.
//
// The rules pinned here are the ones the section header already states and that
// a second pass over a second index could quietly break:
//
//   ONE DECISION, ONE ROW   a dark device's services are not listed beside it
//   Ignore is absent        the user said this device going dark is not an event
//   Disabled is not offline at BOTH levels — node and service
//
// The last one is the trap: `enabled` and `available` are different questions,
// and a service switched off on purpose appearing under Offline would report the
// user's own decision back to them as a fault.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { inventoryList } from '../server/classes/storage/Inventory.js';
import { DeviceService } from '../server/classes/domain/DeviceService.js';
import { Endpoint }      from '../server/classes/domain/Endpoint.js';

const NODE = 'Local.host.server';
const SPK1 = `${NODE}.7232`;
const SPK2 = `${NODE}.2910`;

// ⚠ `importance` is a RESPONSE WORD, not a number — and an unrecognised value
// deliberately falls back to Notify, because losing a setting must make the
// system noisier and never silently dark. A numeric fixture here therefore
// passes the Ignore filter no matter what it is, and would have made the Ignore
// assertion below green while testing nothing at all.
const LOUD   = 'notify';
const IGNORE = 'ignore';

/**
 * An App with one Local node, two speaker services, and an adapter that says
 * which are present. `missing` is the set of endpoint ids ALSA lost.
 */
function app({
    missing = [], nodeStatus = 1, nodeEnabled = 1, disabledServices = [],
    importance = LOUD,
} = {}) {
    const App = {
        Database: {
            all: async (sql, params) => {
                if (sql.includes('FROM node')) return [{ node_cid: NODE, importance }];
                return [];
            },
            get: async () => null,
        },
        // The Broken and Disabled passes are not under test; give them nothing
        // to chew on so the Offline section is what comes back.
        Watch:   { getAll: async () => [] },
        Routine: { getAll: async () => [] },
        Curve:   { getAll: async () => [] },
    };

    const Svc = new DeviceService(App);
    Svc.NODES = { [NODE]: { node_cid: NODE, status: nodeStatus, enabled: nodeEnabled } };
    Svc.ENDPOINTS = {
        [SPK1]: new Endpoint({ endpoint_cid: SPK1, endpoint_type_id: 61009 }),
        [SPK2]: new Endpoint({ endpoint_cid: SPK2, endpoint_type_id: 61009 }),
    };
    for (const cid of disabledServices) Svc.DISABLED_SERVICES[cid] = true;

    App.DeviceService = Svc;
    App.Local = {
        isEndpointAvailable: (_node_id, endpoint_id) => !missing.includes(Number(endpoint_id)),
    };
    return App;
}

// The offline rows, by the cid each one points at.
async function offlineCids(App) {
    const list = await inventoryList(App);
    return (list.offline ?? []).map(r => r.owner).sort();
}

test('a service that is dark while its device is not gets its own row', async () => {
    // The bug, stated. Before this the list was empty and the count read zero.
    assert.deepEqual(await offlineCids(app({ missing: [7232] })), [SPK1]);
});

test('every present service stays out of the list', async () => {
    assert.deepEqual(await offlineCids(app({})), []);
});

test('★ ONE DECISION, ONE ROW — a dark device does not also list its services', async () => {
    // The device being offline is the one fact; its services are downstream of
    // it. Listing all three would treble the count for a single unplugged hub
    // and bury the row that actually explains it.
    const rows = await offlineCids(app({ nodeStatus: 2, missing: [7232, 2910] }));
    assert.deepEqual(rows, [NODE]);
});

test('★ a service switched off on purpose is NOT offline', async () => {
    // `enabled` is intent and `available` is reachability. Reporting the user's
    // own decision back to them as a fault is the mistake this separation
    // exists to prevent — it is counted under Disabled instead.
    assert.deepEqual(
        await offlineCids(app({ missing: [7232], disabledServices: [SPK1] })), []);
});

test('a device taken out of service takes its services out of this list too', async () => {
    assert.deepEqual(await offlineCids(app({ missing: [7232], nodeEnabled: 0 })), []);
});

test('★ an Ignore device contributes no service rows either', async () => {
    // The user said this device going dark is not an event, and a service of it
    // going dark is the same event one level down. Importance is read from the
    // NODE because a service has none of its own.
    assert.deepEqual(await offlineCids(app({ missing: [7232], importance: IGNORE })), []);
});

test('the row points at the SERVICE, so it opens where the fix is', async () => {
    // navigateToCid resolves an endpoint-deep cid straight to that service.
    // Pointing at the node would land the user on a card whose other speakers
    // are all fine.
    const list = await inventoryList(app({ missing: [7232] }));
    const row  = list.offline[0];
    assert.equal(row.owner, SPK1);
    assert.equal(row.id,    SPK1);
    assert.equal(row.importance, LOUD);
});

test('several missing services are several rows', async () => {
    assert.deepEqual(await offlineCids(app({ missing: [7232, 2910] })), [SPK2, SPK1].sort());
});
