// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SyncService.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ A Node in the index is assembled from TWO sources, and the split is easy to
// forget. fromProtocolData() supplies what the device says — identity, topology,
// reachability. The `node` row supplies what the USER said, which no protocol
// reports and no adapter can know. `enabled` (in service / out of service) is
// the second kind, and every sync mints a fresh Node that defaults it to 1.
//
// Nothing downstream reads the table: both device projections and both runtime
// gates (Event's inbound check, DeviceService's outbound one) read the INDEX. So
// a sync that forgets to carry the row's value forward doesn't half-work — it
// silently puts an out-of-service device straight back into service, while the
// database still says 0 and the UI still reads 1. Same family as the offline
// divergence that left a node online in the DB and offline on the card.
//
// This drives the shortest path through _syncNode that reaches indexNode.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { SyncService } from '../server/classes/domain/SyncService.js';

// Minimal App: a `node` row that says the user took this device OUT of service,
// and a DeviceService that records whatever gets indexed.
function stubApp(node_row) {
    const indexed = [];
    return {
        indexed,
        App: {
            Database: {
                get: async () => node_row,
                all: async () => [],
            },
            DeviceService: {
                indexNode:            (Node) => indexed.push(Node),
                indexEndpoint:        () => {},
                removeNode:           () => {},
                removeEndpointsByNode:() => {},
                removeClustersByNode: () => {},
                getNode:              () => null,
            },
            Dictionaries: {},
        },
    };
}

const NODE_INFO = {
    protocol:  'Matter',
    fabric_id: '12870094331232977000',
    node_id:   '42',
    available: false,          // offline path — the shortest route to indexNode
};

// An adapter with no cached topology, so the sync falls through to the DB
// endpoints (which the stub returns as none) and stops.
const ADAPTER = { getEndpointList: async () => [] };

test('a sync carries the user\'s out-of-service decision into the index', async () => {
    const { App, indexed } = stubApp({ status: 2, enabled: 0 });
    const Sync = new SyncService(App);

    await Sync._syncNode(ADAPTER, NODE_INFO);

    assert.equal(indexed.length, 1);
    assert.equal(indexed[0].enabled, 0,
        'protocol data reports no user intent — the row is the only source of it');
});

test('a node with no stored decision is in service', async () => {
    const { App, indexed } = stubApp({ status: 2, enabled: 1 });
    const Sync = new SyncService(App);

    await Sync._syncNode(ADAPTER, NODE_INFO);

    assert.equal(indexed[0].enabled, 1);
});

test('a node with no row at all defaults to in service', async () => {
    const { App, indexed } = stubApp(undefined);
    const Sync = new SyncService(App);

    await Sync._syncNode(ADAPTER, NODE_INFO);

    assert.equal(indexed[0].enabled, 1, 'every device is in service until said otherwise');
});
