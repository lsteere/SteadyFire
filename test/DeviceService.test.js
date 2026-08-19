// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DeviceService.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ getStateCommandsByAttribute offers the STATES a user can put a service in,
// derived from the command catalog so nothing in the client knows what a lock
// or a speaker is. Two rules hold it together, and both were learned from a
// SpeakerHub: a command the service cannot perform must never become a button
// (required_feature), and two commands that reach the SAME state are one
// button, not two — On and Play both sound an annunciator, and rendering both
// gave the hub a pair of identical buttons.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { DeviceService } from '../server/classes/domain/DeviceService.js';
import { Cluster }       from '../server/classes/domain/Cluster.js';
import { ORIGIN } from '../shared/Shared.js';
import { Dictionaries } from '../server/classes/storage/Dictionaries.js';

// The catalog rows the rule reads, keyed the way Dictionaries loads them.
// Mirrors YoLink cluster 6 after migration 2013: Off/Toggle are switch-only,
// Play belongs to annunciators, On is shared by both.
const CLUSTER_COMMAND_DICT = {
    YoLink: {
        6: {
            0:  { command_id: 0,  name: 'Off',    direction: 'client', result_type: 'static',   result_value: 'False', result_attribute_id: 0, required_feature: 'SW' },
            1:  { command_id: 1,  name: 'On',     direction: 'client', result_type: 'static',   result_value: 'True',  result_attribute_id: 0, required_feature: null },
            2:  { command_id: 2,  name: 'Toggle', direction: 'client', result_type: 'inverted', result_value: null,    result_attribute_id: 0, required_feature: 'SW' },
            64: { command_id: 64, name: 'Play',   direction: 'client', result_type: 'static',   result_value: 'True',  result_attribute_id: 0, required_feature: 'ANN', is_repeatable: 1 },
        },
    },
};

// endpoint_type_dict as migration 2032 leaves it, for the two type flags the
// override guard reads. 61009 is the Annunciator (makes noise, not overridable);
// 257 is a DimmableLight (overridable, silent). Keyed by protocol because the
// flags are, and because Matter 257 and YoLink 260 are separate rows that are
// free to disagree.
const ENDPOINT_TYPE_DICT = {
    YoLink: {
        61009: { endpoint_type_id: 61009, name: 'Annunciator',   is_annunciator: 1, is_overridable: 0 },
        257:   { endpoint_type_id: 257,   name: 'DimmableLight', is_annunciator: 0, is_overridable: 1 },
    },
};

// A Dictionaries carrying the given rows, using the REAL override-merge rule —
// the point of these tests is that the command layer and the value resolver read
// the adapter rows through one function, so a stub of it would test nothing.
function dictionaries(CLUSTER_COMMAND_DICT, generic = {}, override = {}) {
    return Object.assign(Object.create(Dictionaries.prototype), {
        CLUSTER_COMMAND_DICT,
        ENDPOINT_TYPE_DICT,
        CLUSTER_ADAPTER_DICT:          generic,
        CLUSTER_ADAPTER_OVERRIDE_DICT: override,
        _adapter_value_cache:          new Map(),
    });
}

// The eligible-command rule reads the LIVE cluster — its FeatureMap-derived
// features and, where the protocol publishes one, its AcceptedCommandList — so
// every case here has to index one rather than pass features in.
function indexCluster(Svc_, cluster_cid, active_features, accepted_command_ids = null) {
    const Cl_ = new Cluster({ cluster_cid, cluster_id: 6 });
    Cl_.active_features = active_features;
    if (accepted_command_ids) Cl_.setAttribute(65529, accepted_command_ids);
    Svc_.indexCluster(Cl_);
    return Svc_;
}

function service(active_features) {
    const Svc_ = indexCluster(
        new DeviceService({ Dictionaries: dictionaries(CLUSTER_COMMAND_DICT) }),
        'YoLink.fab.node.1.6', active_features);
    return Svc_.getStateCommandsByAttribute('YoLink.fab.node.1.6')[0] ?? [];
}

test('a switch offers both directions', () => {
    const names = service(['SW']).map(c => c.command_name).sort();
    assert.deepEqual(names, ['Off', 'On']);
    // Toggle is 'inverted' — it names no fixed destination, so it is not a state.
    assert.equal(names.includes('Toggle'), false);
});

test('an annunciator offers Play alone — one button per state, the specific one', () => {
    // The hub has no stop, so True is the only state it can reach. On and Play
    // both land there; the button says what the service does, not what a light
    // would do. Two buttons doing the identical thing is the bug this pins.
    // is_repeatable comes straight off the catalog row: Play is the command
    // whose whole point is to sound again, so the button stays live while it
    // sounds (stateCommandPressable).
    assert.deepEqual(service(['ANN']),
        [{ command_name: 'Play', state_value: 'True', is_repeatable: true }]);
});

test('the type-specific command wins even when it sorts first', () => {
    // Guards the RULE rather than the iteration order: with real ids (On=1,
    // Play=64) a plain last-one-wins would give the same answer by accident, so
    // this puts the gated command FIRST and checks it still takes the button.
    const dict = { Fake: { 6: {
        1:  { command_id: 1,  name: 'Sound',   direction: 'client', result_type: 'static', result_value: 'True', result_attribute_id: 0, required_feature: 'ANN' },
        64: { command_id: 64, name: 'Generic', direction: 'client', result_type: 'static', result_value: 'True', result_attribute_id: 0, required_feature: null },
    } } };
    const Svc_ = indexCluster(
        new DeviceService({ Dictionaries: dictionaries(dict) }), 'Fake.fab.node.1.6', ['ANN']);
    assert.deepEqual(
        Svc_.getStateCommandsByAttribute('Fake.fab.node.1.6')[0],
        [{ command_name: 'Sound', state_value: 'True', is_repeatable: false }],
    );
});

test('a repeatable command says so to the control that draws its button', () => {
    // The hub's Play is the one button it has, and its state is the state the
    // button produces — so the control needs the catalog's is_repeatable to know
    // the button is not spent. Dropping this field greys out a sounding speaker.
    const dict = { Fake: { 6: {
        64: { command_id: 64, name: 'Play', direction: 'client', result_type: 'static', result_value: 'True', result_attribute_id: 0, required_feature: 'ANN', is_repeatable: 1 },
    } } };
    const Svc_ = indexCluster(
        new DeviceService({ Dictionaries: dictionaries(dict) }), 'Fake.fab.node.1.6', ['ANN']);
    assert.deepEqual(
        Svc_.getStateCommandsByAttribute('Fake.fab.node.1.6')[0],
        [{ command_name: 'Play', state_value: 'True', is_repeatable: true }],
    );
});

test('a command the service cannot perform is never a button', () => {
    // The whole reason the feature split exists: Off on a SpeakerHub throws
    // "unsupported command Off" at the adapter, so it must not be offered.
    assert.equal(service(['ANN']).some(c => c.command_name === 'Off'), false);
    assert.equal(service(['SW']).some(c  => c.command_name === 'Play'), false);
});

// ============================================================================
// resolveCommandExpectedValue — the state a command LANDS ON
// ============================================================================
// ★ The expected value and the reported value are two halves of one comparison:
// a write confirmation, the already-in-state short-circuit and the selected
// state button all hold them up against each other. ValueResolver read the
// endpoint type's override rows and this read only the generic ones, so for any
// type that renames its states they could never match — a garage door commanded
// On stored 'Open' and waited forever for 'On'.

// Cluster 6's boolean, generic and as a GarageDoor renames it.
const GENERIC_ONOFF = { YoLink: { 6: { 0: {
    'false': { inbound_value: 'false', internal_value: 'Off', hot_value: 0 },
    'true':  { inbound_value: 'true',  internal_value: 'On',  hot_value: 1 },
} } } };

const GARAGE_ONOFF = { YoLink: { 61006: { 6: { 0: {
    'false': { inbound_value: 'false', internal_value: 'Closed', hot_value: 0 },
    'true':  { inbound_value: 'true',  internal_value: 'Open',   hot_value: 1 },
} } } } };

function garageService(endpoint_type_id) {
    const Svc_ = new DeviceService({
        Dictionaries: dictionaries(CLUSTER_COMMAND_DICT, GENERIC_ONOFF, GARAGE_ONOFF),
    });
    Svc_.indexEndpoint({ endpoint_cid: 'YoLink.fab.node.1', endpoint_type_id });
    return indexCluster(Svc_, 'YoLink.fab.node.1.6', ['SW']);
}

test('a command on a type that renames its states expects the renamed one', () => {
    assert.deepEqual(
        garageService(61006).resolveCommandExpectedValue('YoLink.fab.node.1.6', 'On'),
        { attribute_id: 0, expected_value: 'Open' },
    );
});

test('a type with no override of its own still expects the generic state', () => {
    // The merge is per VALUE, not per attribute — an outlet on the same cluster
    // must be untouched by the garage door's rows.
    assert.deepEqual(
        garageService(61003).resolveCommandExpectedValue('YoLink.fab.node.1.6', 'On'),
        { attribute_id: 0, expected_value: 'On' },
    );
});

test('the state button is labelled by the command and selected by the renamed state', () => {
    // What the client compares against the attribute's live value. 'On' here
    // would leave a garage door with neither button showing as current.
    // is_repeatable rides along for the control to read (see
    // stateCommandPressable). A garage door's commands are ordinary, so both are
    // false — pressing "Open" on an open door is nothing to do.
    assert.deepEqual(
        garageService(61006).getStateCommandsByAttribute('YoLink.fab.node.1.6')[0],
        [{ command_name: 'Off', state_value: 'Closed', is_repeatable: false },
         { command_name: 'On',  state_value: 'Open',   is_repeatable: false }],
    );
});

// ============================================================================
// processClusterCommand — "already in that state" is not always a reason to skip
// ============================================================================
// ★ Turning on a light that is on is nothing. Playing a sound on a speaker that
// is ALREADY SOUNDING is a second sound — and the per-output queue that should
// hold it is never reached, because the short-circuit returns before the
// adapter is called. An alert arriving during a siren was dropped outright.

function annunciator({ sounding, commandDict = CLUSTER_COMMAND_DICT, endpoint_type_id = 61009 }) {
    const sent = [];
    const cluster_cid = 'YoLink.fab.node.1.6';

    const app = {
        Dictionaries: dictionaries(commandDict, GENERIC_ONOFF),
        YoLink: {
            resolveCommand: (cid, name, value) => ({ cluster_cid: cid, command_name: name, value }),
            sendClusterCommand: async (cid, name, value) => { sent.push({ name, value }); },
        },
        Event:    { stampEffects() {}, clearStampEffects() {} },
        EventLog: { record() {} },
    };

    const Svc_ = new DeviceService(app);
    Svc_.indexNode({ node_cid: 'YoLink.fab.node', isAvailable: () => true });
    Svc_.indexEndpoint({ endpoint_cid: 'YoLink.fab.node.1', endpoint_type_id });
    Svc_.CLUSTERS[cluster_cid] = { cluster_cid, getAttribute: () => (sounding ? 'On' : 'Off') };

    return { Svc_, sent, cluster_cid };
}

test('a Play reaches a speaker that is ALREADY sounding, so the queue can hold it', async () => {
    const { Svc_, sent, cluster_cid } = annunciator({ sounding: true });
    const result = await Svc_.processClusterCommand(cluster_cid, 'Play', {}, 'routine', { origin: ORIGIN.ROUTINE });

    assert.notEqual(result.status, 'already_in_state');
    assert.deepEqual(sent.map(s => s.name), ['Play']);
});

test('a switch already in the state it was asked for is still skipped', () => {
    // ★ POLARITY. The short-circuit is right for everything that only SETS a
    // state, and turning it off wholesale would send a command to every light
    // that is already on. Only a command the catalog marks repeatable escapes.
    const { Svc_, sent, cluster_cid } = annunciator({ sounding: true });
    return Svc_.processClusterCommand(cluster_cid, 'On', {}, 'routine', { origin: ORIGIN.ROUTINE }).then(result => {
        assert.equal(result.status, 'already_in_state');
        assert.deepEqual(sent, []);
    });
});

test('repeatability is read from the catalog, never from the command name', () => {
    const { Svc_, cluster_cid } = annunciator({ sounding: false });
    assert.equal(Svc_.isRepeatableCommand(cluster_cid, 'Play'), true);
    assert.equal(Svc_.isRepeatableCommand(cluster_cid, 'On'),   false);
    // A catalog that never heard of the flag leaves every command as it was.
    const bare = { YoLink: { 6: { 64: { command_id: 64, name: 'Play', direction: 'client',
        result_type: 'static', result_value: 'True', result_attribute_id: 0 } } } };
    const Plain_ = new DeviceService({ Dictionaries: dictionaries(bare, GENERIC_ONOFF) });
    assert.equal(Plain_.isRepeatableCommand(cluster_cid, 'Play'), false);
});

test('a user override silences a routine on a light', async () => {
    // ★ The override exists so routine control does not fight a user over a
    // service's ongoing STATE — a light they turned off staying off. This is
    // the case it was built for, and it must keep working.
    const { Svc_, sent, cluster_cid } = annunciator({ sounding: false, endpoint_type_id: 257 });
    Svc_.OVERRIDE_HELD[cluster_cid] = { held_state: 'off', held_since: Date.now() };

    const held = await Svc_.processClusterCommand(cluster_cid, 'Play', {}, 'routine', { origin: ORIGIN.ROUTINE });
    assert.equal(held.status, 'suppressed_override');
    assert.deepEqual(sent, []);
});

test('a held speaker still sounds, whichever autonomous origin asks', async () => {
    // ★★ THIS IS THE RULE THAT SURVIVES ALERTS BECOMING ROUTINES.
    //
    // It used to be spelled as an origin: 'alert' was absent from
    // _AUTONOMOUS_ORIGINS, so an alert escaped the override and a routine did
    // not. That spelling dies the moment an alert IS a routine and arrives
    // carrying ORIGIN.ROUTINE — the same command, suddenly suppressed, silently.
    //
    // Migration 2032 moved the fact onto the TYPE, where it was always true: an
    // override protects a durable state a person chose, and a speaker has none.
    // So the assertion is now the stronger one — a held annunciator sounds for
    // ANY origin, and nothing has to recognise the caller as an alert. Both
    // origins below are suppressed ones (_AUTONOMOUS_ORIGINS); the type is what
    // lets them through, which is why neither needs to be special-cased.
    const { Svc_, sent, cluster_cid } = annunciator({ sounding: false });
    Svc_.OVERRIDE_HELD[cluster_cid] = { held_state: 'off', held_since: Date.now() };

    const asRoutine = await Svc_.processClusterCommand(cluster_cid, 'Play', {}, 'routine', { origin: ORIGIN.ROUTINE });
    assert.notEqual(asRoutine.status, 'suppressed_override');
    assert.deepEqual(sent.map(s => s.name), ['Play']);

    const asWatch = await Svc_.processClusterCommand(cluster_cid, 'Play', {}, 'watch', { origin: ORIGIN.WATCH });
    assert.notEqual(asWatch.status, 'suppressed_override');
    assert.deepEqual(sent.map(s => s.name), ['Play', 'Play']);
});

test('the two type flags are read per protocol, and an unknown type answers no', () => {
    // ⚠ OPT-IN POLARITY. An unseeded or unindexed type must answer FALSE to
    // is_overridable — that is what keeps a future noisemaker from inheriting an
    // override nobody chose for it. The cost is that a new LIGHT type is
    // unoverridable until someone flips it on the Device Catalog page, which is
    // an annoyance rather than a safety failure. Do not "fix" this to default on.
    const { Svc_ } = annunciator({ sounding: false });

    assert.equal(Svc_.isAnnunciatorService('YoLink.fab.node.1.6'), true);
    assert.equal(Svc_.isOverridableService('YoLink.fab.node.1.6'), false);

    // An endpoint the index has never heard of, and a group cid, both answer no
    // rather than throwing — a group is expanded by its caller, never here.
    assert.equal(Svc_.isOverridableService('YoLink.fab.node.99.6'), false);
    assert.equal(Svc_.isAnnunciatorService('Group.019fee4c-1421-77e0-af35-390b466feb43'), false);
    assert.equal(Svc_.isOverridableService(null), false);
});

// ── isTargetAvailable — the ONE liveness rule ──────────────────────────────
// It had two identical implementations (unavailableCids and
// Routine._targetUnavailable) and now has one, because it decides whether a
// routine fires. Every rule below is one the two copies already held; they are
// pinned here so the collapse cannot quietly lose one.

// A DeviceService with just the pieces the reachability rule reads.
function liveness(nodes = {}, adapters = {}) {
    const Svc_ = new DeviceService({ ...adapters });
    Svc_.NODES = nodes;
    return Svc_;
}

test('a target is unavailable exactly when its node is not status 1', () => {
    const Svc_ = liveness({
        'Matter.f.1': { status: 1 },
        'Matter.f.2': { status: 2 },
    });
    assert.equal(Svc_.isTargetAvailable('Matter.f.1.1.6.0'), true);
    assert.equal(Svc_.isTargetAvailable('Matter.f.2.1.6.0'), false);
    // Any depth resolves to the same node — callers hold whichever they have.
    assert.equal(Svc_.isTargetAvailable('Matter.f.2'), false);
    assert.equal(Svc_.isTargetAvailable('Matter.f.2.1'), false);
});

test('★ a node the index does not know is AVAILABLE, not offline', () => {
    // The boot sync empties the index before rebuilding it. Guessing "offline"
    // in that window reports the whole house as broken and silently skips every
    // routine action on a healthy install.
    const Svc_ = liveness({});
    assert.equal(Svc_.isTargetAvailable('Matter.f.99.1.6.0'), true);
});

test('a cid with no node — group, routine, nothing — is available', () => {
    // A group is partly reachable by nature; callers that care expand it to
    // members FIRST and ask about each, so that the MEMBER that is down is what
    // gets reported rather than the group that named it.
    const Svc_ = liveness({ 'Matter.f.2': { status: 2 } });
    assert.equal(Svc_.isTargetAvailable('Group.abc'), true);
    assert.equal(Svc_.isTargetAvailable('Routine.abc'), true);
    assert.equal(Svc_.isTargetAvailable(null), true);
    assert.equal(Svc_.isTargetAvailable(''), true);
});

test('★ the endpoint answer may only ever SUBTRACT', () => {
    // An adapter claiming a service is fine cannot bring a dark device back —
    // resurrecting one service at a time is not a state that means anything.
    const Svc_ = liveness(
        { 'Local.host.server': { status: 2 } },
        { Local: { isEndpointAvailable: () => true } },
    );
    assert.equal(Svc_.isTargetAvailable('Local.host.server.7232.6.0'), false);
});

test('a live node with a missing service is unavailable AT THAT SERVICE ONLY', () => {
    // The Pi speaker case: the host is the process asking and can never be
    // offline, while the USB speaker it presents as a service is unplugged.
    const Svc_ = liveness(
        { 'Local.host.server': { status: 1 } },
        { Local: { isEndpointAvailable: (_n, ep) => Number(ep) !== 7232 } },
    );
    assert.equal(Svc_.isTargetAvailable('Local.host.server.7232.6.0'), false);
    assert.equal(Svc_.isTargetAvailable('Local.host.server.2910.6.0'), true);
    // The DEVICE is still fine — one dead output must not darken the machine.
    assert.equal(Svc_.isTargetAvailable('Local.host.server'), true);
});

test('an adapter with no opinion leaves every service available', () => {
    // Matter and YoLink never implement the hook. Inheriting anything but
    // "available" here would take out every device in the house.
    const Svc_ = liveness({ 'Matter.f.1': { status: 1 } }, { Matter: {} });
    assert.equal(Svc_.isTargetAvailable('Matter.f.1.1.6.0'), true);

    const NoAdapter_ = liveness({ 'Matter.f.1': { status: 1 } });
    assert.equal(NoAdapter_.isTargetAvailable('Matter.f.1.1.6.0'), true);
});
