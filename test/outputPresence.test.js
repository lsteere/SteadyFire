// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// outputPresence.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ THE BUG: an unplugged speaker read as a healthy service, forever. A Local
// endpoint exists because `config.audio_devices` names it, and a config entry
// does not stop existing when the hardware does — so the card said online, the
// picker kept offering it, and it stayed selectable for an intruder routine.
// Nothing threw. The only symptom was a house that would have been silent on
// the one night it mattered.
//
// The fix is a per-ENDPOINT availability answer, and its two failure modes point
// in opposite directions:
//
//   too eager   a probe that reads empty (aplay missing, ALSA not up yet) marks
//               EVERY speaker unavailable — silencing the whole house over a
//               transient, which is the exact opposite of what this adapter
//               exists to guarantee.
//   too lazy    the original bug, back again.
//
// Everything below is one of those two, which is why the empty-answer rule gets
// as much space as the detection itself.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Local } from '../server/classes/protocol/Local.js';
import { deviceLabel } from '../client/src/utils/helpers.js';

// A Local adapter over the given config outputs, with a stubbed ALSA answer.
// `outputs` is what listOutputs() reports; reassign Audio.outputs to simulate a
// speaker being unplugged between ticks.
function localAdapter(devices, outputs) {
    const Audio = {
        outputs,
        async listOutputs() { return this.outputs.map(alsa_device => ({ alsa_device })); },
    };
    const app = {
        config: { audio_devices: devices },
        Notification: { Audio },
    };
    const Adapter = new Local(app, {});
    Adapter._loadOutputs();
    return { Adapter, Audio };
}

// The endpoint id Local derives for a configured output id.
function epOf(Adapter, output_id) {
    for (const [endpoint_id, Output_] of Adapter._OUTPUTS) {
        if (Output_.output_id === output_id) return endpoint_id;
    }
    throw new Error(`no endpoint for ${output_id}`);
}

const TWO = [
    { id: 'usb',  alsa_device: 'hw:1,0', user_name: 'Kitchen' },
    { id: 'hdmi', alsa_device: 'hw:0,0', user_name: 'Lounge'  },
];

test('★ before the first probe, every output is present', () => {
    // "Not known yet" is not "broken" — the same rule an unindexed node follows.
    // Reading an unprobed adapter as unavailable would darken every speaker for
    // the whole window between boot and the first health tick.
    const { Adapter } = localAdapter(TWO, ['hw:1,0', 'hw:0,0']);
    assert.equal(Adapter.isEndpointAvailable('server', epOf(Adapter, 'usb')),  true);
    assert.equal(Adapter.isEndpointAvailable('server', epOf(Adapter, 'hdmi')), true);
});

test('an output ALSA stops reporting becomes unavailable — and only that one', async () => {
    const { Adapter, Audio } = localAdapter(TWO, ['hw:1,0', 'hw:0,0']);
    await Adapter.refreshEndpointAvailability();
    assert.equal(Adapter.isEndpointAvailable('server', epOf(Adapter, 'usb')), true);

    Audio.outputs = ['hw:0,0'];                       // the USB speaker is unplugged
    await Adapter.refreshEndpointAvailability();

    assert.equal(Adapter.isEndpointAvailable('server', epOf(Adapter, 'usb')),  false);
    // ⚠ The sibling must survive. One dead USB device taking the HDMI output
    // with it is exactly what marking the NODE offline would have done, and is
    // why that was refused.
    assert.equal(Adapter.isEndpointAvailable('server', epOf(Adapter, 'hdmi')), true);
});

test('a speaker plugged back in is available again, with no restart', async () => {
    const { Adapter, Audio } = localAdapter(TWO, ['hw:0,0']);
    await Adapter.refreshEndpointAvailability();
    assert.equal(Adapter.isEndpointAvailable('server', epOf(Adapter, 'usb')), false);

    Audio.outputs = ['hw:1,0', 'hw:0,0'];
    await Adapter.refreshEndpointAvailability();
    assert.equal(Adapter.isEndpointAvailable('server', epOf(Adapter, 'usb')), true);
});

test('★★ AN EMPTY ALSA ANSWER IS REFUSED, NOT BELIEVED', async () => {
    // aplay missing from the image, ALSA not up yet during boot, and a genuinely
    // silent box are indistinguishable from here, and two of those three are
    // transient. Acting on the empty list marks every speaker in the house
    // unavailable — and the whole reason this adapter exists is to be the output
    // that still works when everything else has failed.
    const { Adapter, Audio } = localAdapter(TWO, ['hw:1,0', 'hw:0,0']);
    await Adapter.refreshEndpointAvailability();

    Audio.outputs = [];
    await Adapter.refreshEndpointAvailability();

    assert.equal(Adapter.isEndpointAvailable('server', epOf(Adapter, 'usb')),  true);
    assert.equal(Adapter.isEndpointAvailable('server', epOf(Adapter, 'hdmi')), true);
});

test('an output with no alsa_device is left alone, not condemned', async () => {
    // There is nothing to match it against, so the membership test cannot speak
    // for it. Failing it on a technicality would silence a working speaker.
    const { Adapter } = localAdapter(
        [{ id: 'named', alsa_device: null, user_name: 'Mystery' }], ['hw:0,0']);
    await Adapter.refreshEndpointAvailability();
    assert.equal(Adapter.isEndpointAvailable('server', epOf(Adapter, 'named')), true);
});

test('an endpoint that is not this host, or not an output at all, is unavailable', async () => {
    const { Adapter } = localAdapter(TWO, ['hw:1,0', 'hw:0,0']);
    await Adapter.refreshEndpointAvailability();
    assert.equal(Adapter.isEndpointAvailable('somebody-else', epOf(Adapter, 'usb')), false);
    assert.equal(Adapter.isEndpointAvailable('server', 4242), false);
});

// ── outputsPresent — the health subsystem's aggregate ───────────────────────

test('the subsystem is down when ANY configured speaker is missing', async () => {
    // ★ Not "all of them". A house with one working speaker out of three has
    // lost something it was relying on, and a pip that stayed green until the
    // last one died would be green on exactly the nights it mattered.
    const { Adapter, Audio } = localAdapter(TWO, ['hw:1,0', 'hw:0,0']);
    assert.equal(await Adapter.outputsPresent(), true);

    Audio.outputs = ['hw:0,0'];
    assert.equal(await Adapter.outputsPresent(), false);
});

test('★ no configured outputs is NOT_CONFIGURED, never a fault', async () => {
    // A box with no speakers set up is a normal install, not a broken one — the
    // same reason getNodeList shows no node at all rather than a silent one.
    // Reporting `false` here would put a permanent fault on every headless
    // server in the fleet.
    const { Adapter } = localAdapter([], ['hw:0,0']);
    assert.equal(await Adapter.outputsPresent(), null);
});

test('a speaker added to config since the last tick is checked on this one', async () => {
    // refreshEndpointAvailability re-reads config first, deliberately: the set
    // it compares against has to be the CURRENT set of outputs or a newly-added
    // speaker is never probed at all.
    const { Adapter, Audio } = localAdapter([TWO[0]], ['hw:1,0']);
    assert.equal(await Adapter.outputsPresent(), true);

    Adapter.app.config.audio_devices = TWO;   // 'hdmi' added, and it is NOT present
    assert.equal(await Adapter.outputsPresent(), false);
});

test('a host with no speakers never shells out to ALSA', async () => {
    // outputsPresent runs on every health tick. With nothing configured there
    // is nothing to ask about, and probing anyway is a shell-out per cycle,
    // forever, on every headless box that never wanted audio.
    let probes = 0;
    const app = {
        config: { audio_devices: [] },
        Notification: { Audio: { async listOutputs() { probes++; return []; } } },
    };
    const Adapter = new Local(app, {});
    assert.equal(await Adapter.outputsPresent(), null);
    assert.equal(probes, 0);
});

// ── isOutputPresent — the audio devices card's question ─────────────────────

test('presence is answerable by CONFIG id, not just endpoint id', async () => {
    // The Server Config card holds config ids; how one becomes an endpoint is
    // this adapter's arithmetic (outputEndpointId) and the card must not hold a
    // second copy of it.
    const { Adapter, Audio } = localAdapter(TWO, ['hw:0,0']);
    await Adapter.refreshEndpointAvailability();
    assert.equal(Adapter.isOutputPresent('usb'),  false);
    assert.equal(Adapter.isOutputPresent('hdmi'), true);
});

test('an unknown or absent id is present, never missing', async () => {
    // The card asks about whatever is in config. An id this adapter does not
    // recognise must not be flagged — silence is the safe direction, and the
    // loud one would put a warning on a speaker that works.
    const { Adapter } = localAdapter(TWO, ['hw:1,0', 'hw:0,0']);
    await Adapter.refreshEndpointAvailability();
    assert.equal(Adapter.isOutputPresent(null), true);
    assert.equal(Adapter.isOutputPresent(''),   true);
});

// ── The card's own name ─────────────────────────────────────────────────────

test('★ vendor_name and product_name are JOINED, so they must read as a phrase', () => {
    // Nothing in Local.js says these two are concatenated — deviceLabel does it,
    // a repo away, and only when the user has not named the device. That is how
    // "This Server" beside the vendor came to make the card read "RapidFyer This
    // Server". Asserted through the REAL label resolver, because a golden string
    // in isolation would not have caught it either.
    const info = new Local({ config: {} }, {})._buildNodeInfo();
    const device = {
        vendor_name:  info.vendor_name,
        product_name: info.product_name,
        services: [{ endpoint_type_name: 'Annunciator' },
                   { endpoint_type_name: 'Annunciator' }],
    };
    assert.equal(deviceLabel(device), 'RapidFyer Server');
});
