// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// annunciatorSequencing.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ A ROUTINE STEP THAT MAKES A NOISE IS NOT DONE UNTIL THE NOISE IS. Sending a
// Play only STARTS a sound — deliberately, so an alert or a card tap is not held
// open for the length of a siren — and the routine engine's next step therefore
// ran while the speaker was still talking. The live "Intruder Detected" routine
// is what this looks like from the floor: step 2 speaks "INTRUDER — leave
// immediately", step 3 switches the hardware siren on, and the siren came in
// three words into the sentence. Nothing throws, nothing logs; the only symptom
// is what the room sounds like.
//
// The seam is ProtocolAdapter.whenSilent: an adapter that can sound answers when
// its sound has ended, and everything else answers at once. Two properties hold
// it up, and the second one is the dangerous one:
//
//   1. It waits for the sound (or a routine gains nothing).
//   2. IT CAN NEVER HANG. A routine awaits it in-line, so a promise left
//      unresolved parks that routine forever — and the running-routine guard
//      then refuses to start it again. Every way a sound can end (finishing,
//      being stopped, being preempted, being replaced by a later play, the
//      adapter shutting down) has to release the waiter.
//
// Local is driven here with a stub player, because the real one owns aplay. The
// stub keeps the one contract this depends on: play() resolves when the job
// finishes OR when it is stopped — stopping is not a failure.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Local }  from '../server/classes/protocol/Local.js';
import { YoLink } from '../server/classes/protocol/YoLink.js';
import { playCount } from '../shared/Audio.js';

// A player whose plays finish only when the test says so, so "did it wait?" is
// answerable without a clock.
function stubPlayer() {
    const Plays_ = [];
    return {
        Plays_,
        play(Job_) {
            const Play_ = { Job_ };
            Play_.done = new Promise(resolve => { Play_.finish = resolve; });
            Plays_.push(Play_);
            return Play_.done;
        },
        stop() {
            // Stop discards everything queued, and each discarded play RESOLVES:
            // silencing the house must release whatever was waiting on it.
            const was = Plays_.some(p => !p.settled);
            for (const Play_ of Plays_) { Play_.settled = true; Play_.finish(); }
            return was;
        },
        isSounding() { return Plays_.some(p => !p.settled); },
    };
}

function localAdapter(Audio, Events_ = []) {
    const app = {
        config: { audio_devices: [{ id: 'speaker', alsa_device: 'hw:0', user_name: 'Kitchen' }] },
        Notification: {
            Audio,
            SOUNDS: new Map([[1, { sound_id: 1, level: 3, is_loopable: 1, file_name: 'siren.wav', is_active: 1 }]]),
            _soundPath: () => '/sounds/siren.wav',
            // Notification owns the default sound; Local asks it rather than
            // keeping a second copy of the answer.
            defaultSound: () => 'chime.wav',
        },
    };
    const Adapter = new Local(app, {});
    Adapter.dispatchEvent = (Event_) => Events_.push(Event_.event_cid);
    return Adapter;
}

// The cluster cid of the one configured output, however the id hashes.
function outputClusterCid(Adapter) {
    const endpoint_id = [...Adapter._OUTPUTS.keys()][0];
    return `${Adapter.Fabric.fabric_cid}.${Local.NODE_ID}.${endpoint_id}.${Local.ONOFF_CLUSTER_ID}`;
}

// Has this promise settled? Races it against a turn of the event loop, which is
// enough: everything under test resolves synchronously once released.
async function settled(promise) {
    const pending = Symbol('pending');
    const winner = await Promise.race([
        promise.then(() => 'settled'),
        new Promise(resolve => setImmediate(() => resolve(pending))),
    ]);
    return winner === 'settled';
}

test('a routine step waits for the speaker to stop talking', async () => {
    const Audio   = stubPlayer();
    const Adapter = localAdapter(Audio);
    await Adapter.connect();
    const cluster_cid = outputClusterCid(Adapter);

    await Adapter.sendClusterCommand(cluster_cid, 'Play', { Urgency: 3, Message: 'Intruder' });

    const waiting = Adapter.whenSilent(cluster_cid);
    assert.equal(await settled(waiting), false,
        'whenSilent resolved while the speaker was still playing — the next step talks over it');

    for (const Play_ of Audio.Plays_) { Play_.settled = true; Play_.finish(); }
    assert.equal(await settled(waiting), true, 'whenSilent never resolved after playback finished');
});

test('silencing a sounding speaker releases the step waiting on it', async () => {
    const Audio   = stubPlayer();
    const Adapter = localAdapter(Audio);
    await Adapter.connect();
    const cluster_cid = outputClusterCid(Adapter);

    await Adapter.sendClusterCommand(cluster_cid, 'Play', { Urgency: 3 });
    const waiting = Adapter.whenSilent(cluster_cid);

    // Off is the one command that must always win. A routine parked on a siren
    // that someone just silenced has to wake up, or the silence buys nothing.
    await Adapter.sendClusterCommand(cluster_cid, 'Off');
    assert.equal(await settled(waiting), true, 'Off silenced the speaker but left the routine waiting');
});

test('a service that cannot make a sound never delays a step', async () => {
    const Audio   = stubPlayer();
    const Adapter = localAdapter(Audio);
    await Adapter.connect();

    // Nothing has played, and an endpoint this adapter does not own is not an
    // annunciator at all. Both answer at once — which is why the routine engine
    // can ask about EVERY command target without knowing what it is.
    assert.equal(await settled(Adapter.whenSilent(outputClusterCid(Adapter))), true);
    assert.equal(await settled(Adapter.whenSilent(`${Adapter.Fabric.fabric_cid}.${Local.NODE_ID}.9999.6`)), true);
});

test('the play that finishes first neither frees the output nor silences it', async () => {
    const Audio   = stubPlayer();
    const Events_ = [];
    const Adapter = localAdapter(Audio, Events_);
    await Adapter.connect();
    const cluster_cid = outputClusterCid(Adapter);

    // Two plays queue on one output — an alert already sounding when a routine
    // reaches its own Play, which is the ordinary case and not a rare one. The
    // FIRST finishing says nothing about the speaker: the second is still to
    // come.
    await Adapter.sendClusterCommand(cluster_cid, 'Play', { Urgency: 3 });
    const First_ = Audio.Plays_[0];
    await Adapter.sendClusterCommand(cluster_cid, 'Play', { Urgency: 3, Message: 'and then this' });

    First_.settled = true; First_.finish();
    await new Promise(resolve => setImmediate(resolve));   // let its cleanup run

    // Asked AFTER the first play has finished — the case the ownership guard
    // exists for. Asking before it would prove nothing: the promise would
    // already be in hand.
    const waiting = Adapter.whenSilent(cluster_cid);
    assert.equal(await settled(waiting), false, 'the first play released a step waiting on the second');
    assert.ok(!Events_.some(cid => cid.endsWith('.false')),
        'the output reported itself Silent while it was still playing');

    for (const Play_ of Audio.Plays_) { Play_.settled = true; Play_.finish(); }
    assert.equal(await settled(waiting), true);
    assert.ok(Events_.some(cid => cid.endsWith('.false')),
        'the output never reported itself Silent once everything had finished');
});

// ── The cloud siren ─────────────────────────────────────────────────────────
// A SpeakerHub never reports that it stopped, so the wait is the same generous
// estimate the service card is already showing. What matters here is only that
// every path settles it.

function yolinkAdapter() {
    const Adapter = new YoLink({ config: {} }, {});
    Adapter.Fabric = { fabric_cid: 'YoLink.fab' };
    Adapter.dispatchEvent = () => {};
    return Adapter;
}

test('a replaced sound releases the step that was waiting on it', async () => {
    const Adapter = yolinkAdapter();

    Adapter._markSounding('dev1', 1, { Repeat: 9 });
    const waiting = Adapter.whenSilent('YoLink.fab.dev1.1.6');

    // A second play cancels the first one's timer. Without settling it, the
    // promise it handed out could never resolve and the routine would park on
    // it for good.
    Adapter._markSounding('dev1', 1, { Repeat: 1 });
    assert.equal(await settled(waiting), true, 'the superseded sound left a routine waiting forever');

    await Adapter.disconnect();
});

test('shutting the adapter down releases anything waiting on a sound', async () => {
    const Adapter = yolinkAdapter();

    Adapter._markSounding('dev1', 1, { Repeat: 9 });
    const waiting = Adapter.whenSilent('YoLink.fab.dev1.1.6');

    await Adapter.disconnect();
    assert.equal(await settled(waiting), true, 'disconnect cancelled the timer and stranded the waiter');
});

test('a hub that was never asked to sound answers at once', async () => {
    const Adapter = yolinkAdapter();
    assert.equal(await settled(Adapter.whenSilent('YoLink.fab.dev1.1.6')), true);
});

// ============================================================================
// What Repeat counts
// ============================================================================
// Repeat counts REPEATS, not plays (see playCount), and it counts the whole
// ANNOUNCEMENT rather than one half of it. Both halves of that were wrong at
// once and the failure was silent — nothing throws when a speaker says a thing
// twice, it just does, and a user has to sit through it to find out.
//
// These read the jobs the adapter hands the player, because that is where the
// arithmetic is: by the time anything is audible there is no number left to
// check. `plays` is the honest unit — one job may sound several times.

const jobsOf   = (Audio) => Audio.Plays_.map(p => p.Job_);
const playsOf  = (Job_)  => playCount(Job_.repeat);

test('a message is spoken ONCE — Repeat is a request, not a doubling', async () => {
    const Audio   = stubPlayer();
    const Adapter = localAdapter(Audio);
    await Adapter.connect();

    await Adapter.sendClusterCommand(outputClusterCid(Adapter), 'Play', { Message: 'Laundry done' });

    // `repeat: 1` was hardcoded here and meant TWICE, so every spoken alert in
    // the house said itself twice regardless of what the routine asked for.
    const Jobs_ = jobsOf(Audio);
    assert.deepEqual(Jobs_.map(j => j.kind), ['tts']);
    assert.equal(playsOf(Jobs_[0]), 1, 'the message was spoken more than once');
});

test('Repeat counts announcements, so the words come with every sounding', async () => {
    const Audio   = stubPlayer();
    const Adapter = localAdapter(Audio);
    await Adapter.connect();

    // Repeat 1 is ONE repeat: the whole announcement twice. Repeating only the
    // sound would warn three times and explain once.
    await Adapter.sendClusterCommand(outputClusterCid(Adapter), 'Play',
        { Message: 'Intruder in the garage', Sound: 'siren.wav', Repeat: 1 });

    const Jobs_ = jobsOf(Audio);
    assert.deepEqual(Jobs_.map(j => j.kind), ['file', 'tts', 'file', 'tts']);
    // Each part sounds once WITHIN its round — a repeat left on a part as well
    // would multiply the rounds instead of counting them.
    for (const Job_ of Jobs_) assert.equal(playsOf(Job_), 1);
});

test('a sound with no message repeats inside ONE process, seam and all', async () => {
    const Audio   = stubPlayer();
    const Adapter = localAdapter(Audio);
    await Adapter.connect();

    // The rule that makes a looped siren affordable: nothing comes between two
    // soundings, so the device stays open and there is no audible join. Rounds
    // are for announcements; a bare sound keeps its repeat inside the job.
    await Adapter.sendClusterCommand(outputClusterCid(Adapter), 'Play', { Repeat: 2 });

    const Jobs_ = jobsOf(Audio);
    assert.equal(Jobs_.length, 1, 'a repeated sound was split into one process per round');
    assert.equal(Jobs_[0].kind, 'file');
    assert.equal(playsOf(Jobs_[0]), 3, 'two repeats is three soundings');
});

// ── How long to sound: one question per sound ───────────────────────────────
// A siren is bounded by a Duration and a chime by a Repeat, and the editor is
// supposed to offer exactly the one that fits the sound the user picked. Only
// half of that was built: Duration declared its rule and Repeat declared none,
// so a looping sound offered BOTH — two fields asking the same thing in units
// that disagree, with no way to tell which wins. (`playPlan` answers Duration
// first and silently discards the Repeat.)
//
// ★ THE PROPERTY IS THE COMPLEMENT, NOT EITHER RULE ALONE. Written as two
// independent lists, they can drift into overlapping (both fields shown) or
// into leaving a gap (NEITHER shown — a sound that cannot be asked to sound
// twice), and neither mistake throws. So this asks the only question that
// catches both: for every sound in the library, does exactly one apply?
function appliesFor(Adapter, arg_name, sound) {
    const Rule_ = Adapter.getArgApplies(Local.ONOFF_CLUSTER_ID, arg_name);
    // Evaluated the way client helpers' argApplies does — blank is a VALUE.
    if (!Rule_) return true;
    return Rule_.values.includes(sound === undefined ? null : sound);
}

test('a sound is bounded by a Duration or a Repeat — never both, never neither', () => {
    const Adapter = localAdapter(stubPlayer());
    Adapter.app.Notification.SOUNDS = new Map([
        ['chime.wav',      { sound_id: 'chime.wav',      is_loopable: 0 }],
        ['alarm.wav',      { sound_id: 'alarm.wav',      is_loopable: 0 }],
        ['siren_loop.wav', { sound_id: 'siren_loop.wav', is_loopable: 1 }],
    ]);

    for (const sound of ['chime.wav', 'alarm.wav', 'siren_loop.wav', undefined]) {
        const duration = appliesFor(Adapter, 'Duration', sound);
        const repeat   = appliesFor(Adapter, 'Repeat',   sound);
        assert.notEqual(duration, repeat,
            `${sound ?? 'a blank Sound'} offers ${duration && repeat ? 'BOTH' : 'NEITHER'}`);
    }

    // And the right one of the two: a duration only means something to a sound
    // that can honestly run for one.
    assert.equal(appliesFor(Adapter, 'Duration', 'siren_loop.wav'), true);
    assert.equal(appliesFor(Adapter, 'Duration', 'chime.wav'), false);
});

test('a blank Sound is bounded by whatever the CONFIGURED default needs', () => {
    const Adapter = localAdapter(stubPlayer());
    Adapter.app.Notification.SOUNDS = new Map([
        ['chime.wav',      { sound_id: 'chime.wav',      is_loopable: 0 }],
        ['siren_loop.wav', { sound_id: 'siren_loop.wav', is_loopable: 1 }],
    ]);

    // Blank is not "unanswered" — it is the configured default, a real sound.
    // So which field applies to it moves when that setting moves.
    Adapter.app.Notification.defaultSound = () => 'chime.wav';
    assert.equal(appliesFor(Adapter, 'Repeat',   undefined), true);
    assert.equal(appliesFor(Adapter, 'Duration', undefined), false);

    Adapter.app.Notification.defaultSound = () => 'siren_loop.wav';
    assert.equal(appliesFor(Adapter, 'Duration', undefined), true);
    assert.equal(appliesFor(Adapter, 'Repeat',   undefined), false);
});
