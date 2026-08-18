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
import { NAME as BRAND } from '../shared/Brand.js';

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
    // "This Server" beside the vendor came to make the card read "<brand> This
    // Server". Asserted through the REAL label resolver, because a golden string
    // in isolation would not have caught it either.
    //
    // Against BRAND, never a literal: the invariant is that the two fields JOIN
    // into a phrase, not what the vendor happens to be called this month.
    const info = new Local({ config: {} }, {})._buildNodeInfo();
    const device = {
        vendor_name:  info.vendor_name,
        product_name: info.product_name,
        services: [{ endpoint_type_name: 'Annunciator' },
                   { endpoint_type_name: 'Annunciator' }],
    };
    assert.equal(deviceLabel(device), `${BRAND} Server`);
});

// ── The Sound picklist's "None" ─────────────────────────────────────────────

test('★ None is offered, and it is the EMPTY value', () => {
    // The empty string, not a word: playParts already reads an empty sound as
    // "no sound", and a sentinel like 'none' would be a name the sounds
    // directory could one day actually contain.
    const { Adapter } = localAdapter(TWO, []);
    Adapter.app.Notification.SOUNDS = new Map([
        ['chime.wav', { sound_id: 'chime.wav', name: 'Chime', is_loopable: 0 }],
        ['siren_loop.wav', { sound_id: 'siren_loop.wav', name: 'Siren', is_loopable: 1 }],
    ]);
    const options = Adapter.getArgOptions(6, 'Sound');
    assert.equal(options[0].value, '', 'None must be the empty value');
    assert.match(options[0].label, /none/i);
    // ...and it does not displace the real sounds.
    assert.deepEqual(options.slice(1).map(o => o.value), ['chime.wav', 'siren_loop.wav']);
});

test('Sound options are only offered for the Sound argument of cluster 6', () => {
    const { Adapter } = localAdapter(TWO, []);
    assert.equal(Adapter.getArgOptions(6, 'Volume'), null);
    assert.equal(Adapter.getArgOptions(8, 'Sound'),  null);
});

test('★ choosing None keeps Repeat and drops Duration', () => {
    // Repeat counts the ANNOUNCEMENT — sound and words as one thing said once —
    // so a Play that only speaks can still be asked to say it twice. Duration
    // has nothing to sustain. Before this, None matched neither rule and BOTH
    // fields vanished, leaving no way to repeat a spoken message and nothing on
    // screen to say why.
    const { Adapter } = localAdapter(TWO, []);
    Adapter.app.Notification.SOUNDS = new Map([
        ['chime.wav', { sound_id: 'chime.wav', name: 'Chime', is_loopable: 0 }],
        ['siren_loop.wav', { sound_id: 'siren_loop.wav', name: 'Siren', is_loopable: 1 }],
    ]);
    Adapter.app.Notification.defaultSound = () => 'chime.wav';

    const repeat   = Adapter.getArgApplies(6, 'Repeat');
    const duration = Adapter.getArgApplies(6, 'Duration');
    assert.ok(repeat.values.includes(''),    'Repeat must apply when Sound is None');
    assert.ok(!duration.values.includes(''), 'Duration must NOT apply when Sound is None');
    // The looping split itself is unchanged.
    assert.ok(duration.values.includes('siren_loop.wav'));
    assert.ok(repeat.values.includes('chime.wav'));
});

test('★ Message says up front that it needs TTS', () => {
    // A spoken message needs a voice installed, and Piper is optional — so the
    // field can be filled in perfectly and produce silence, with the failure
    // arriving on the occasion the message existed for. It used to be the last
    // clause of a sentence UNDER the box, read after typing if at all.
    const { Adapter } = localAdapter(TWO, []);
    assert.equal(Adapter.getArgLabel(6, 'Message'), 'Message (Needs TTS to work)');
});

test('a label override is the exception, not the rule', () => {
    // ⚠ It changes the words above the box and never the argument's `name`,
    // which is the wire identifier and the params key. Everything else keeps
    // its own spaced name.
    const { Adapter } = localAdapter(TWO, []);
    assert.equal(Adapter.getArgLabel(6, 'Volume'), null);
    assert.equal(Adapter.getArgLabel(6, 'Sound'),  null);
    assert.equal(Adapter.getArgLabel(8, 'Message'), null);   // not our cluster
});
