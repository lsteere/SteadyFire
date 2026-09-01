// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Audio.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// These rules decide whether a siren sounds for ten minutes or for six seconds,
// and whether a shriek can be cut off. Both failure modes are silent: nothing
// throws when a duration is quietly dropped or a repeat quietly becomes zero —
// the house is just less loud than the user asked for, at the worst moment to
// find out. Each assertion pins a ⚠ rule stated in shared/Audio.js.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

import { playPlan, playCount, playLevel, playParts, loopCount, preempts, outputEndpointId,
         isSoundFile, soundLoops, soundLabel, parseAplayOutputs, leadInSpec, leadInSample } from '../shared/Audio.js';
import { LEVEL } from '../shared/Severity.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('an unstated urgency is SERIOUS — never silent-by-default, never preempting', () => {
    // Every annunciator reads the same params object, so they have to agree on
    // what an absent urgency meant. Falling to NOMINAL would make an unlabelled
    // alert the quietest thing in the house; reaching EMERGENCY would let it cut
    // off a sound already playing (see preempts).
    assert.equal(playLevel(undefined), LEVEL.SERIOUS);
    assert.equal(playLevel(null),      LEVEL.SERIOUS);
    assert.equal(playLevel('loud'),    LEVEL.SERIOUS);
    assert.equal(playLevel(LEVEL.NOMINAL), LEVEL.NOMINAL);   // 0 is a choice, not an absence
    assert.equal(playLevel('3'),       LEVEL.EMERGENCY);     // a picklist sends strings
    assert.equal(playLevel(99),        LEVEL.EMERGENCY);     // clamped, not wrapped
    assert.equal(playLevel(-5),        LEVEL.NOMINAL);
});

test('duration belongs to loopable sounds, and is ignored by the rest', () => {
    assert.deepEqual(
        playPlan({ is_loopable: true, duration_ms: 600_000 }),
        { mode: 'until', count: 0, duration_ms: 600_000 },
    );
    // A chime asked to run for ten minutes plays ONCE rather than seaming its
    // strike 100 times — and must not fail, since a stale duration can arrive
    // from a routine authored when the sound was a different one.
    assert.deepEqual(
        playPlan({ is_loopable: false, duration_ms: 600_000 }),
        { mode: 'count', count: 1, duration_ms: null },
    );
});

test('a loopable sound with no duration still plays exactly once', () => {
    // This is what keeps an existing alert that plays alarm.wav sounding the
    // way it does today. A loopable sound is not a self-starting siren.
    assert.deepEqual(
        playPlan({ is_loopable: true }),
        { mode: 'count', count: 1, duration_ms: null },
    );
});

test('a duration that is not a positive number is not a duration', () => {
    for (const bad of [0, -1, null, undefined, NaN, Infinity, 'soon', {}]) {
        assert.equal(playPlan({ is_loopable: true, duration_ms: bad }).mode, 'count',
            `duration_ms=${String(bad)} should not produce an until-plan`);
    }
});

test('no repeats means once — clamping up is the only safe direction', () => {
    // ⚠ A 0 is a real answer ("sound it once, do not repeat"), and absent,
    // negative and unparseable all have to land on the same play. Reading any
    // of them as zero plays would swallow an alarm silently, which is the one
    // outcome this system must not have.
    assert.equal(playCount(0), 1);
    assert.equal(playCount(-5), 1);
    assert.equal(playCount(null), 1);
    assert.equal(playCount(undefined), 1);
    assert.equal(playCount('nonsense'), 1);
    assert.equal(playCount(NaN), 1);
});

test('REPEAT COUNTS REPEATS — one repeat is two soundings', () => {
    // ⚠ THE DIRECTION IS THE WHOLE POINT (migration 2018). It counted PLAYS
    // once, which made 0 and 1 the same request and left no way to spell "just
    // once" that read like once. Off by one here is an alarm that sounds an
    // extra round, or one round short, everywhere.
    assert.equal(playCount(1), 2);
    assert.equal(playCount(3), 4);
    assert.equal(playCount('4'), 5);
    assert.equal(playCount(2.9), 3);   // floor the repeats — never round one into existence
});

test('a duration becomes a clip COUNT, so the device cannot pace the loop', () => {
    // Found by playing a 200ms clip for 1s into ALSA's null sink, which
    // consumes instantly: with the loop bounded only by a wall-clock check and
    // stream backpressure, it wrote 140,410 clips — 449 MB — in that second.
    // A real sound card hid it behind a 64 KB pipe. Deriving the count from the
    // clip's own length is what makes the plan identical on every device.
    assert.equal(loopCount(1000, 200), 5);
    assert.equal(loopCount(600_000, 6000), 100);   // ten minutes of a 6s siren
});

test('a partial last cycle is finished, never cut', () => {
    // A seamless loop truncated mid-cycle is heard as a fault; overshooting by
    // part of one clip is not. So this rounds up.
    assert.equal(loopCount(700, 200), 4);
    assert.equal(loopCount(100, 200), 1);
});

test('a clip of no length yields one play, not an infinite loop', () => {
    // A malformed WAV divides to Infinity. Failing as one quiet sound is
    // survivable; spinning the loop forever is not.
    for (const bad of [0, -1, null, undefined, NaN, Infinity, 'x']) {
        assert.equal(loopCount(10_000, bad), 1, `clip_ms=${String(bad)} must not spin`);
    }
    for (const bad of [0, -1, null, undefined, NaN, 'x']) {
        assert.equal(loopCount(bad, 200), 1, `duration_ms=${String(bad)} should play once`);
    }
});

test('an output id maps to a FROZEN endpoint_id — golden values', () => {
    // ⚠ These are stored inside every Host endpoint_cid, which is in turn stored
    // by watches, routine actions, groups and service settings. If this test
    // fails, the change under it silently re-points all of them at a different
    // speaker — every cid still parses and still resolves, it just means
    // something else now. Do not update these numbers to match new output.
    assert.equal(outputEndpointId('hw:2,0'), 7232);
    assert.equal(outputEndpointId('hw:0,0'), 2910);
    assert.equal(outputEndpointId('hw:1,0'), 1857);
    assert.equal(outputEndpointId('default'), 1894);
    assert.equal(outputEndpointId('usb-speaker'), 4813);
    assert.equal(outputEndpointId(''), 8261);
});

test('an endpoint_id is always a positive integer a cid can carry', () => {
    // parseId does parseInt on this position, so anything non-numeric would
    // resolve to NaN and detach the endpoint from its own cid.
    for (const out of ['hw:2,0', '', 'x'.repeat(500), 'δεν-ascii', null, undefined, 42]) {
        const id = outputEndpointId(out);
        assert.ok(Number.isInteger(id), `${String(out)} produced a non-integer`);
        assert.ok(id >= 1000 && id <= 9999, `${String(out)} produced ${id}, outside the range`);
        assert.equal(String(parseInt(String(id), 10)), String(id), 'must survive a cid round-trip');
    }
});

test('different outputs get different endpoints, same output the same one', () => {
    assert.notEqual(outputEndpointId('hw:2,0'), outputEndpointId('hw:0,0'));
    assert.equal(outputEndpointId('hw:2,0'), outputEndpointId('hw:2,0'));
});

// ── the filename IS the metadata ────────────────────────────────────────────
// ⚠ These three functions are what replaced the sound_library table, so the
// filename is now an API: it decides what appears in the picker, what a routine
// stores, and whether a sound may be asked to run for ten minutes. A change here
// silently re-reads every file on disk as something else.

test('a sound is a .wav, and never a stray file in the directory', () => {
    // The player parses RIFF/WAVE itself, so anything else is a sound this
    // system cannot play and must not offer. Dotfiles keep an editor's swapfile
    // and a synced `._chime.wav` out of the picker.
    assert.equal(isSoundFile('chime.wav'), true);
    assert.equal(isSoundFile('CHIME.WAV'), true);      // case is the filesystem's business
    assert.equal(isSoundFile('README.md'), false);
    assert.equal(isSoundFile('synth.mjs'), false);
    assert.equal(isSoundFile('doorbell.mp3'), false);  // playable by ear, not by aplay
    assert.equal(isSoundFile('.chime.wav'), false);
    assert.equal(isSoundFile('._chime.wav'), false);
    assert.equal(isSoundFile('wav'), false);
    assert.equal(isSoundFile(''), false);
    assert.equal(isSoundFile(null), false);
});

test('the _loop marker is what makes a sound loopable', () => {
    // The whole of the is_loopable column now lives in the filename. Getting
    // this backwards means a ten-minute siren request that seams once a second,
    // or a Duration field offered for a sound that cannot honour it.
    assert.equal(soundLoops('siren_loop.wav'), true);
    assert.equal(soundLoops('siren_LOOP.wav'), true);
    assert.equal(soundLoops('alarm.wav'), false);
    assert.equal(soundLoops('chime.wav'), false);
    // ⚠ ONLY A SUFFIX COUNTS, and these are the cases that prove it rather than
    // merely agreeing with it: each one CONTAINS `_loop` without ending in it,
    // so a substring test passes them and this test goes red. The versioned copy
    // is the realistic one — somebody keeps siren_loop.wav and saves an edit
    // beside it — and it deliberately does NOT loop, because the marker has to
    // be somewhere a person can see they removed it.
    assert.equal(soundLoops('siren_loop_v2.wav'), false);
    assert.equal(soundLoops('alarm_loop_old.wav'), false);
    assert.equal(soundLoops('loop_test.wav'), false);
    assert.equal(soundLoops('looping.wav'), false);
});

test('the picker shows a name, not machinery', () => {
    // A user who named a file front_door_loop.wav meant "front door"; showing
    // them the marker invites them to rename it away, which would ALSO stop the
    // looping and break every routine that stored the old name.
    assert.equal(soundLabel('chime.wav'), 'Chime');
    assert.equal(soundLabel('siren_loop.wav'), 'Siren');
    assert.equal(soundLabel('front_door_loop.wav'), 'Front door');
    assert.equal(soundLabel('smoke-alarm.wav'), 'Smoke alarm');
    // A file called nothing but the marker still has to show SOMETHING.
    assert.equal(soundLabel('_loop.wav'), '_loop.wav');
});

test('only an emergency preempts, and never another emergency', () => {
    assert.equal(preempts(LEVEL.EMERGENCY, LEVEL.NOTICE),  true);
    assert.equal(preempts(LEVEL.EMERGENCY, LEVEL.SERIOUS), true);
    assert.equal(preempts(LEVEL.EMERGENCY, LEVEL.NOMINAL), true);
    // Two emergencies are both worth hearing — the second queues.
    assert.equal(preempts(LEVEL.EMERGENCY, LEVEL.EMERGENCY), false);
    // Nothing below emergency ever cuts anything off.
    assert.equal(preempts(LEVEL.SERIOUS, LEVEL.NOMINAL), false);
    assert.equal(preempts(LEVEL.NOTICE,  LEVEL.NOMINAL), false);
    assert.equal(preempts(LEVEL.NOMINAL, LEVEL.NOMINAL), false);
});

// ── playParts ───────────────────────────────────────────────────────────────
// ★ Every alert this system ships is SPOKEN TEXT with no sound: "Network
// restored", "Border router unreachable", "Intruder Warning!". Delegating them
// to an annunciator whose Play always sounded first would put a siren in front
// of each one — routine status speech turned into something that wakes a house.
// That is the whole reason the sound and the message are independent.

test('a message with no sound SPEAKS, and does not sound', () => {
    const Parts_ = playParts({ message: 'Network restored' });
    assert.equal(Parts_.speech, true);
    assert.equal(Parts_.sound,  false);
});

test('a request with neither still makes a noise', () => {
    // On is Play with everything defaulted; defaulting to silence would make
    // the power button do nothing at all.
    assert.deepEqual(playParts(), { sound: true, speech: false, level: LEVEL.SERIOUS });
    assert.equal(playParts({ message: '   ' }).sound, true);   // blank is not a message
    assert.equal(playParts({ message: '   ' }).speech, false);
});

test('a sound alongside a message sounds first and then speaks', () => {
    const Parts_ = playParts({ sound: 'klaxon.wav', message: 'Intruder in the garage' });
    assert.equal(Parts_.sound,  true);
    assert.equal(Parts_.speech, true);
});

test('spoken words carry the request\'s level, so speech can preempt too', () => {
    // The words ARE the alert when there is no sound, so arbitration has to see
    // the same urgency it would have seen on a siren. Nothing sets a level from
    // the editor any more, but the parameter is the seam the alert path will
    // supply one through — pinned so it cannot be quietly dropped as unused.
    const spoken = playParts({ level: LEVEL.EMERGENCY, message: 'Smoke detected' });
    assert.equal(preempts(spoken.level, LEVEL.NOTICE), true);
});

test('naming a sound is what makes one play, not how urgent it is', () => {
    // The rule that replaced "an urgency implies a sound". A file is just a
    // noise: the same klaxon is a smoke alarm at 3am and a doorbell test at
    // noon, so the name decides whether to sound and the level never does.
    assert.equal(playParts({ sound: 'chime.wav', message: 'Laundry done' }).sound, true);
    assert.equal(playParts({ level: LEVEL.EMERGENCY, message: 'Laundry done' }).sound, false);
    assert.equal(playParts({ sound: '   ',        message: 'Laundry done' }).sound, false);
});

// ============================================================================
// sound_type is a KIND, never a name
// ============================================================================
// Migration 2020 made the file name the only way to name a sound and rewrote
// every row that still said 'chime' or 'alarm'. One caller was not a row: the
// Audio Devices test button passed `sound_type: 'chime'` from the client, and
// every speaker test answered "Sound not found in ./sounds: chime" — the file
// was right there. Nothing could catch it, because a shorthand is a perfectly
// ordinary string until the moment it is looked up in a map keyed by filename.
//
// So the rule is asserted against the source: `sound_type` carries 'file' or
// 'tts', and a sound is named by `sound_id` with its extension. A third value
// means someone has spelled a sound in a second place again.

test('no source names a sound where a sound KIND belongs', () => {
    const files = [];
    for (const root of [path.join(ROOT, 'client', 'src'), path.join(ROOT, 'server')]) {
        if (!fs.existsSync(root)) continue;
        (function walk(dir) {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                if (e.name === 'node_modules') continue;
                const p = path.join(dir, e.name);
                if (e.isDirectory()) walk(p);
                else if (/\.jsx?$/.test(e.name)) files.push(p);
            }
        })(root);
    }

    const offenders = [];
    for (const f of files) {
        // Prose says 'chime' constantly, and correctly — strip comments first.
        const src = fs.readFileSync(f, 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, ' ')
            .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
        for (const m of src.matchAll(/sound_type:\s*'([^']*)'/g)) {
            if (m[1] !== 'file' && m[1] !== 'tts') {
                offenders.push(`${path.relative(ROOT, f)}: sound_type: '${m[1]}'`);
            }
        }
    }

    assert.deepEqual(offenders, [], 'sound_type is a kind; name the sound in sound_id, with its .wav');
});

// ── parseAplayOutputs — what ALSA says is plugged in ────────────────────────
// This parse is the ONLY thing standing between a user and a service card that
// reads ready while nothing is connected to it. Both callers (the Server Config
// picker, and the Local adapter's presence check) match on `alsa_device`, so a
// change of shape here does not throw — it just makes every configured speaker
// read as unplugged, or every missing one read as present.

test('an output is identified by hw:card,device — the exact string config stores', () => {
    // Presence is a SET MEMBERSHIP TEST against config.audio_devices[].alsa_device.
    // Any other spelling ("hw:1", "plughw:1,0", "1,0") matches nothing and marks
    // a perfectly good speaker missing.
    const out = parseAplayOutputs(
        'card 1: Device [USB Audio Device], device 0: USB Audio [USB Audio]');
    assert.equal(out.length, 1);
    assert.equal(out[0].alsa_device, 'hw:1,0');
    assert.equal(out[0].name, 'USB Audio Device');
    assert.equal(out[0].card_num, 1);
    assert.equal(out[0].device_num, 0);
});

test('every card/device pair is its own output, including two on one card', () => {
    // The Pi's HDMI card exposes device 0 and device 1. Collapsing them to one
    // entry per CARD would leave one of the two speakers permanently unavailable.
    const out = parseAplayOutputs([
        '**** List of PLAYBACK Hardware Devices ****',
        'card 0: vc4hdmi0 [vc4-hdmi-0], device 0: MAI PCM i2s-hifi-0 [MAI PCM i2s-hifi-0]',
        '  Subdevices: 1/1',
        '  Subdevice #0: subdevice #0',
        'card 0: vc4hdmi0 [vc4-hdmi-0], device 1: MAI PCM i2s-hifi-1 [MAI PCM i2s-hifi-1]',
        'card 2: Headset [Logitech USB Headset], device 0: USB Audio [USB Audio]',
    ].join('\n'));
    assert.deepEqual(out.map(o => o.alsa_device), ['hw:0,0', 'hw:0,1', 'hw:2,0']);
});

test('non-device lines are skipped, never mistaken for an output', () => {
    // ⚠ The banner and the indented Subdevice lines are the ones that must not
    // match. A stray entry here is a phantom speaker that is always "present",
    // which would mask a real one going missing.
    const out = parseAplayOutputs([
        '**** List of PLAYBACK Hardware Devices ****',
        '  Subdevices: 1/1',
        '  Subdevice #0: subdevice #0',
        'aplay: device_list:274: no soundcards found...',
        // A DECLARATION STARTS THE LINE. Without the ^ anchor this diagnostic
        // would be read as a working speaker on hw:9,0 — a phantom that is
        // always present, and therefore one that masks a real speaker going
        // missing. Break-tested: dropping the anchor turns this red.
        'aplay: device_list:280: cannot open card 9: Ghost [Ghost], device 0: x',
    ].join('\n'));
    assert.deepEqual(out, []);
});

test('no output at all is an empty list, not a throw', () => {
    // A silent box, a missing aplay and an ALSA that has not come up yet all
    // arrive here as nothing. The caller decides what that means — this only
    // has to survive it, including on the null the exec path can hand back.
    assert.deepEqual(parseAplayOutputs(''), []);
    assert.deepEqual(parseAplayOutputs(null), []);
    assert.deepEqual(parseAplayOutputs(undefined), []);
});

test('the wake-up pad is whole frames, in the clip\'s own format', () => {
    // 500ms of 44.1kHz stereo 16-bit: 22050 frames x 2 channels x 2 bytes.
    const Stereo_ = leadInSpec({ sample_rate: 44100, channels: 2, bit_depth: 16, ms: 500 });
    assert.equal(Stereo_.frames, 22050);
    assert.equal(Stereo_.bytes, 88200);
    // Piper's mono 22.05kHz, the shape playTts pads.
    assert.equal(leadInSpec({ sample_rate: 22050, channels: 1, bit_depth: 16, ms: 500 }).bytes, 22050);
    // 24-bit is three bytes per sample.
    assert.equal(leadInSpec({ sample_rate: 48000, channels: 2, bit_depth: 24, ms: 1000 }).bytes, 288000);

    // A partial frame would shift every sample after it across the channels —
    // the same one-byte skew that turns gained speech into static. Rounded up.
    assert.equal(leadInSpec({ sample_rate: 44100, channels: 2, bit_depth: 16, ms: 1 }).bytes % 4, 0);
});

test('the pad carries real signal, faded, or it wakes nothing', () => {
    // ★★ THE POINT OF THE WHOLE THING. An amplifier with auto-standby sleeps
    // through digital zeros, so a silent pad clips the opening exactly as an
    // absent one does. Measured: silence and noise below -42 dBFS both failed.
    const Spec_ = leadInSpec({ sample_rate: 22050, channels: 1, bit_depth: 16, ms: 750 });
    const peak  = Math.max(...Array.from({ length: Spec_.frames },
                                         (_, i) => Math.abs(leadInSample(i, Spec_))));
    assert.ok(peak > 0.05, `lead-in peaked at ${peak}, too quiet to wake an amplifier`);

    // Faded at both ends: a tone this loud arriving square is a click.
    assert.ok(Math.abs(leadInSample(0, Spec_)) < 0.001);
    assert.ok(Math.abs(leadInSample(Spec_.frames - 1, Spec_)) < peak);

    // Out of range is silence, so a caller that miscounts writes nothing rather
    // than noise.
    assert.equal(leadInSample(-1, Spec_), 0);
    assert.equal(leadInSample(Spec_.frames, Spec_), 0);
});

test('an output that needs no pad, or describes itself badly, gets no bytes', () => {
    // The default for every device the user has not given a start_silence_ms.
    assert.equal(leadInSpec({ sample_rate: 44100, channels: 2, bit_depth: 16, ms: 0 }).bytes, 0);
    assert.equal(leadInSpec({ sample_rate: 44100, channels: 2, bit_depth: 16, ms: null }).bytes, 0);
    assert.equal(leadInSpec({ sample_rate: 44100, channels: 2, bit_depth: 16 }).bytes, 0);
    assert.equal(leadInSpec({ sample_rate: 44100, channels: 2, bit_depth: 16, ms: -100 }).bytes, 0);
    // A malformed WAV must not produce a NaN-length allocation, which throws
    // inside Buffer.alloc and takes the whole play down instead of the pad.
    assert.equal(leadInSpec({ sample_rate: 0, channels: 2, bit_depth: 16, ms: 500 }).bytes, 0);
    assert.equal(leadInSpec({ ms: 500 }).bytes, 0);
    assert.equal(leadInSpec().bytes, 0);
    // And a spec with no frames yields no signal.
    assert.equal(leadInSample(0, leadInSpec()), 0);
});
