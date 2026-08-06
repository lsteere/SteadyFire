// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DeviceMute.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// Out of service exists at TWO INDEPENDENT LEVELS (migration 2009): the node,
// and the individual service. `DeviceService.isMuted` is the single answer both
// chokepoints ask — the outbound gate in processClusterCommand and the inbound
// gate in Event.js — so the invariants worth pinning are its truth table and,
// above all, the independence of the two flags.
//
// ★ INDEPENDENCE IS THE WHOLE DESIGN. A device disable does not write 0 to its
// services and a service disable does not touch its node. That is what makes
// re-enabling lossless (the device coming back must not resurrect a service the
// user muted separately) and what lets a card show both facts at once — the
// whole card slid open, an individually-muted service slid open within it.
// Collapsing them would be the "one column meant both things" failure that
// Broken.js already carries a note about.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { DeviceService } from '../server/classes/domain/DeviceService.js';

const NODE = 'Matter.1234567890.42';
const EP_A = `${NODE}.1`;
const EP_B = `${NODE}.2`;
const CLUSTER_A   = `${EP_A}.6`;
const ATTRIBUTE_A = `${EP_A}.6.0`;

// A DeviceService with nothing but the two flags wired — no adapters, no DB.
// getNode is the only index read isMuted makes.
function svc({ nodeEnabled = 1, disabledServices = [] } = {}) {
    const ds = new DeviceService({});
    ds.getNode = (node_cid) => (node_cid === NODE ? { enabled: nodeEnabled } : null);
    for (const cid of disabledServices) ds.setServiceEnabled(cid, false);
    return ds;
}

test('nothing disabled — nothing is muted', () => {
    const ds = svc();
    assert.equal(ds.isMuted(EP_A), false);
    assert.equal(ds.isMuted(CLUSTER_A), false);
    assert.equal(ds.isMuted(ATTRIBUTE_A), false);
});

test('a disabled NODE mutes every service under it', () => {
    const ds = svc({ nodeEnabled: 0 });
    assert.equal(ds.isMuted(EP_A), true);
    assert.equal(ds.isMuted(EP_B), true);
});

test('a disabled SERVICE mutes only itself, not its siblings', () => {
    const ds = svc({ disabledServices: [EP_A] });
    assert.equal(ds.isMuted(EP_A), true);
    assert.equal(ds.isMuted(EP_B), false,
        'muting one service must not reach the next one on the same node');
});

test('the gate takes a cid at ANY depth — neither caller should have to climb', () => {
    const ds = svc({ disabledServices: [EP_A] });
    // The outbound gate holds a cluster_cid, the inbound gate an attribute_cid.
    assert.equal(ds.isMuted(CLUSTER_A), true);
    assert.equal(ds.isMuted(ATTRIBUTE_A), true);
});

test('the two flags are independent — neither read implies the other', () => {
    // Device out of service does NOT make its services individually disabled.
    const deviceOff = svc({ nodeEnabled: 0 });
    assert.equal(deviceOff.isMuted(EP_A), true,  'muted, via the node');
    assert.equal(deviceOff.isServiceDisabled(EP_A), false,
        'but the SERVICE flag is untouched — otherwise re-enabling the device ' +
        'could not tell a service the user muted from one it did not');

    // Service out of service does NOT take its node out of service.
    const serviceOff = svc({ disabledServices: [EP_A] });
    assert.equal(serviceOff.isMuted(EP_A), true);
    assert.equal(serviceOff.getNode(NODE).enabled, 1,
        'a muted service must never silence its node — offline alerts are ' +
        'node-level and must survive muting one of four services');
});

test('re-enabling the device leaves a separately-muted service muted', () => {
    const ds = svc({ nodeEnabled: 0, disabledServices: [EP_A] });
    assert.equal(ds.isMuted(EP_B), true, 'via the node');

    // The device comes back. Only the node flag moves.
    ds.getNode = () => ({ enabled: 1 });

    assert.equal(ds.isMuted(EP_B), false, 'the sibling returns with the device');
    assert.equal(ds.isMuted(EP_A), true,  'the one the user muted stays muted');
});

test('the memory map mirrors both directions', () => {
    const ds = svc();
    ds.setServiceEnabled(EP_A, false);
    assert.equal(ds.isServiceDisabled(EP_A), true);
    ds.setServiceEnabled(EP_A, true);
    assert.equal(ds.isServiceDisabled(EP_A), false);
    // Absence is in-service: a service with no service_settings row at all must
    // read the same as one whose row says 1.
    assert.equal(ds.isServiceDisabled(`${NODE}.99`), false);
});

test('a cid with no node in the index is not muted', () => {
    // Mid-sync the index can be empty; a missing node must not read as disabled,
    // or a boot window would silently swallow every command and event.
    const ds = svc();
    assert.equal(ds.isMuted('Matter.1234567890.999.1'), false);
    assert.equal(ds.isMuted(null), false);
    assert.equal(ds.isMuted(undefined), false);
});
