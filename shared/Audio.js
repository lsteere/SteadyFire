// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// AUDIO RULES
// ============================================================================
// The two decisions a player has to make before it opens a sound device:
// HOW MANY times to play, and whether an arriving sound may interrupt the one
// already sounding.
//
// Both live here rather than in the player because they are pure, they are
// stated as rules elsewhere (docs/annunciators-and-sirens.md), and shared/ is
// what the test suite can load. The player owns processes and buffers; this
// file owns the arithmetic.
//
// Used by the server's AudioPlayer today. A protocol adapter that delegates to
// a device with its own repeat semantics (YoLink's SpeakerHub counts a repeat
// of 0 as "play once") converts at its own edge — this is the canonical form
// those adapters convert FROM, and it must not learn any device's dialect.
// ============================================================================

import { LEVEL } from './Severity.js';

/**
 * How long a play request should sound.
 *
 * ⚠ DURATION BELONGS TO LOOPABLE SOUNDS ONLY. Looping is a property of the
 * SOUND, not of the request: a siren is authored to loop seamlessly (continuous
 * phase, faded edges) and can honestly run for ten minutes; a two-strike chime
 * cannot, and asking it to would just replay the strike with a seam every time.
 * So a duration on a non-loopable sound is IGNORED rather than rejected — the
 * editor does not offer the field for such a sound, and a stale value arriving
 * from an older routine must not fail the play.
 *
 * A loopable sound with no duration plays a COUNT like anything else, which is
 * what keeps an existing alert that plays alarm.wav sounding exactly once.
 *
 * @param   {object}  Request_
 * @param   {boolean} Request_.is_loopable  the sound loops seamlessly
 * @param   {number}  [Request_.repeat]     plays; absent/invalid means 1
 * @param   {number}  [Request_.duration_ms] loopable sounds only
 * @returns {{ mode: 'count'|'until', count: number, duration_ms: number|null }}
 */
export function playPlan({ is_loopable = false, repeat = null, duration_ms = null } = {}) {
    const ms = Number(duration_ms);
    if (is_loopable && Number.isFinite(ms) && ms > 0) {
        return { mode: 'until', count: 0, duration_ms: Math.round(ms) };
    }
    return { mode: 'count', count: playCount(repeat), duration_ms: null };
}

/**
 * Normalize a repeat count to a number of plays.
 *
 * ⚠ ZERO MEANS ONCE, and so does absent, negative and unparseable. Nothing in
 * this system asks to play a sound zero times — a request to make a noise is
 * already the decision to make it — so a 0 is always either an untouched form
 * field or a device dialect that leaked inward (YoLink documents `repeat: 0` as
 * "not repeat", meaning play once). Clamping up is the reading that cannot
 * silently swallow an alarm.
 */
export function playCount(repeat) {
    const n = Number(repeat);
    if (!Number.isFinite(n) || n < 1) return 1;
    return Math.floor(n);
}

/**
 * Normalize a Play command's Urgency argument to a LEVEL.
 *
 * ⚠ EVERY ANNUNCIATOR MUST READ AN URGENCY THE SAME WAY. A group action sends
 * one params object to every member, so the Pi speaker choosing a file and the
 * SpeakerHub choosing a tone have to agree on what the number meant — two
 * private clamps that drift by one rung would sound two different alarms for
 * one request.
 *
 * ★ ABSENT MEANS SERIOUS, not nothing and not emergency. A play request with no
 * urgency is still a decision to make a noise, so it cannot fall to the bottom
 * of the ladder and become the quietest thing in the house; and it must not
 * reach EMERGENCY either, because that rung is what preempts a sound already
 * playing (see preempts). The rung below is the one that is honest about an
 * unstated intent.
 */
export function playLevel(urgency) {
    // ⚠ ABSENT IS NOT ZERO, though JavaScript will happily say it is:
    // Number(null) and Number('') are both 0, which is NOMINAL — the quietest
    // rung. A routine param stored as JSON null, or an untouched picklist
    // sending '', would land there and make the softest sound in the house out
    // of a request whose urgency was never stated. Only a real 0 means Nominal.
    if (urgency == null || urgency === '') return LEVEL.SERIOUS;
    const n = Number(urgency);
    if (!Number.isFinite(n)) return LEVEL.SERIOUS;
    return Math.max(LEVEL.NOMINAL, Math.min(LEVEL.EMERGENCY, Math.round(n)));
}

/**
 * What a Play request actually produces on an output: an alert sound, spoken
 * words, or both — the sound first, then the words.
 *
 * ★ AN URGENCY AND A MESSAGE ARE INDEPENDENT, and the case that forces this is
 * a message with NO urgency: every alert the system ships today is spoken text
 * with no sound at all ("Network restored", "Border router unreachable"). If a
 * message implied a sound, delegating those alerts to an annunciator would put a
 * siren in front of each one — turning routine status speech into something that
 * wakes a house. So a message alone SPEAKS, and nothing else.
 *
 * The other direction is the older rule and unchanged: a request with neither
 * still makes a noise. `On` is Play with everything defaulted, and defaulting to
 * silence would make the power button do nothing.
 *
 * ⚠ THE LEVEL IS THE REQUEST'S, whether it sounds or speaks. Arbitration reads
 * it (see preempts), so a spoken emergency must be able to cut off a lesser
 * sound exactly as a siren would — the words are the alert in that case, not a
 * decoration on it.
 *
 * @param   {object} Request_
 * @param   {*}      [Request_.urgency]  Play's Urgency argument, absent or ''
 * @param   {*}      [Request_.message]  Play's Message argument, absent or ''
 * @returns {{ sound: boolean, speech: boolean, level: number }}
 */
export function playParts({ urgency = null, message = null } = {}) {
    const has_message = message != null && String(message).trim() !== '';
    const has_urgency = urgency != null && urgency !== '';
    return {
        sound:  has_urgency || !has_message,
        speech: has_message,
        level:  playLevel(urgency),
    };
}

/**
 * How many whole clips fill a duration.
 *
 * ⚠ A LOOP MUST BE BOUNDED BY A COUNT, NOT BY A CLOCK ALONE. Writing clips
 * "until the deadline passes" paces itself only on the sound device pushing
 * back, so an output that swallows data faster than real time — a null sink, a
 * heavily buffered mixer — spins the loop and writes hundreds of megabytes of
 * PCM for a one-second request. Deriving the count from the clip's own length
 * makes the plan the same on every device; a wall-clock check then survives only
 * as an early exit for a device that runs SLOW.
 *
 * Rounds UP, so a duration that is not a whole number of clips finishes its last
 * cycle rather than cutting it. A seamless loop cut mid-cycle is heard as a
 * fault, and overshooting by part of one clip is not.
 *
 * A clip of no length would divide to Infinity and hang the loop forever, so it
 * yields a single play — a malformed WAV must fail as one quiet sound, never as
 * a spin.
 */
export function loopCount(duration_ms, clip_ms) {
    const ms   = Number(duration_ms);
    const clip = Number(clip_ms);
    if (!Number.isFinite(ms) || ms <= 0)     return 1;
    if (!Number.isFinite(clip) || clip <= 0) return 1;
    return Math.max(1, Math.ceil(ms / clip));
}

/**
 * The endpoint_id an audio output gets on the Host node.
 *
 * ⚠ THIS FUNCTION IS FROZEN. Its output is baked into every endpoint_cid the
 * Host adapter produces, and those cids are stored — a watch source, a routine
 * action, a group member, a service setting. Changing the arithmetic silently
 * re-points all of them at a speaker that may not be the one the user chose,
 * with nothing to detect it: every cid still parses, still resolves, and now
 * means something else. The golden values in Audio.test.js exist to make an
 * edit here fail loudly.
 *
 * ★ WHY A HASH RATHER THAN THE POSITION IN THE CONFIG. endpoint_id has to be a
 * number (parseId parses it), and config.audio_devices is an ordered list a
 * human edits. Numbering by position means deleting the first entry renumbers
 * the second, so every routine aimed at "the USB speaker" would start sounding
 * the HDMI monitor — an operator edit, in a file with no mention of cids,
 * re-aiming a siren. Deriving from the output's own id makes reordering,
 * inserting and deleting other entries all harmless.
 *
 * FNV-1a over the id, into 1000-9999. A collision would put two outputs on one
 * endpoint; at a handful of devices in 9000 slots that is vanishingly unlikely,
 * and the adapter checks for it at load rather than trusting the odds.
 */
export function outputEndpointId(output_id) {
    const s = String(output_id ?? '');
    let h = 0x811c9dc5;                       // FNV offset basis
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h  = Math.imul(h, 0x01000193) >>> 0;  // FNV prime, kept unsigned 32-bit
    }
    return 1000 + (h % 9000);
}

/**
 * May an arriving sound cut off the one already playing on this output?
 *
 * ⚠ ONLY AN EMERGENCY PREEMPTS, AND NEVER ANOTHER EMERGENCY. Two emergencies
 * are both worth hearing, so the second queues behind the first instead of
 * truncating it — a siren cut off mid-cycle by a second siren is heard as a
 * fault, not as two warnings. Everything below emergency waits its turn.
 *
 * A user-initiated Stop is not routed through here. Stop always wins; that is
 * the one thing a person must be able to count on while something is shrieking.
 */
export function preempts(incoming_level, current_level) {
    return Number(incoming_level) >= LEVEL.EMERGENCY
        && Number(current_level)  <  LEVEL.EMERGENCY;
}
