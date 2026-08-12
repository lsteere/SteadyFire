#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// synth.mjs — regenerate the synthesized sounds in this directory
// ============================================================================
// Run: node server/sounds/synth.mjs [name]     (no name regenerates all of them)
//
// Three sounds are built here out of one set of oscillators:
//
//   chime.wav       a STRUCK CHIME — one tap on a small high-pitched bar, and
//                   the two seconds it takes to ring away. It is the sound that
//                   means "look at this", so it is the one sound here built to
//                   be heard without being minded: a bright metallic tap and a
//                   clean tone under it, no drive, no rasp, and nothing that
//                   asks a second time.
//
//   alarm.wav       a KLAXON — a pitch that whoops up, a gap, and that is the
//                   whole file. The shape every alert siren in television and
//                   film has used since the war films, and the one a person
//                   recognizes as "something is wrong" before they have decided
//                   anything. IT IS ONE CALL, NOT A SIREN: it sounds again
//                   because something ASKED for it again (Repeat), never
//                   because the file ran on by itself.
//
//   siren_loop.wav  a SIREN — a shrill electronic wail that rises and falls
//                   without stopping, in the manner of the sounder built into a
//                   YoLink alarm. It has no beginning and no end; it runs until
//                   something stops it, which is exactly what its `_loop`
//                   marker promises to the rest of the system.
//
// Both are ORIGINAL syntheses, built from oscillators here in this file. No
// recording, sample or third-party asset is involved, which is what keeps
// server/sounds/README.md's provenance claim true and both files under the
// project's own licence.
//
// ⚠ THE TWO EDGE RULES ARE DIFFERENT, AND EACH IS LOAD-BEARING. (The chime and
// the klaxon are one-shots; only the siren loops.)
//
// A one-shot MUST BEGIN AND END IN SILENCE — not for looping, for REPEATS.
// AudioPlayer writes the same pcm into one open aplay stream once per play (its
// "one aplay process for the whole plan" note), so a Repeat of 3 joins the clip
// to itself three times. Any level left at either edge is a click at every
// join, and a tail still ringing at the end would pile onto the next call's
// attack. The rest at the end is what gives repeats their cadence.
//
// A loop must do the OPPOSITE: never reach silence, and never fade. It is
// joined to itself the same way, so what it needs is that the join be
// INAUDIBLE — the waveform has to continue across it. That is a phase
// condition, not a level one, and it is enforced in `alignLoop()` below.
// Fading a loop's edges would put a dip in the sound once per pass, which is
// the artifact everyone recognizes as a badly cut loop.
// ============================================================================

import fs   from 'node:fs';
import path from 'node:path';

const RATE     = 44100;
const CHANNELS = 2;
const BITS     = 16;

// ── The chime ───────────────────────────────────────────────────────────────
// One tap and its ring. Everything below describes a STRUCK BAR — a glockenspiel
// key, a wind chime tube, the small hard thing a finger flicks — and not a bell:
// a bell is a shell with a hum tone under the strike, and it is the hum that
// makes a doorbell sound like a doorbell. There is deliberately nothing here
// below the fundamental.
const CHIME_S  = 2.0;
const CHIME_F0 = 1568;   // G6

// ⚠ THESE RATIOS ARE NOT HARMONICS AND MUST NOT BE TIDIED INTO ANY. A struck
// free bar rings at 1 : 2.76 : 5.40 : 8.93 — the modes of a bar free at both
// ends, which are spaced by no musical interval at all. That inharmonicity IS
// the metal: round them to 2, 3, 4 and the same code produces an organ pipe.
// The ear does not hear them as pitches, it hears them as the tap.
const CHIME_PARTIALS = [
    // ratio  gain
    [ 1.00,   1.00 ],
    [ 2.76,   0.52 ],
    [ 5.40,   0.26 ],
    [ 8.93,   0.11 ],
];

// ⚠ NOTHING ABOVE THIS IS RENDERED. A ratio landing past Nyquist would alias
// back down as a tone that belongs to no bar; the guard is kept well below it
// because the partials up here are only air anyway. Raising CHIME_F0 drops
// partials off the top silently — that is the intended behaviour, but it does
// mean pitch and brightness are not independent.
const CHIME_CEILING = 18000;

// How long the fundamental rings, as the time constant of an exponential decay,
// and how much faster each partial above it dies (τ ÷ ratio^CHIME_DAMP).
//
// ⚠ THE DAMPING SPREAD IS THE WHOLE ILLUSION. In real metal the high modes are
// gone in a tenth of a second while the fundamental is still going, which is why
// a struck bar is a bright TAP that turns into a pure tone rather than a buzz
// that fades — at this exponent the 8.93 partial is spent in about 30 ms. Damp
// every partial equally and the same additive stack sounds like a cheap
// synthesizer patch, because a sustained inharmonic chord is not a sound any
// object makes.
const CHIME_RING_S = 0.55;
const CHIME_DAMP   = 1.4;

// A real bar has two transverse modes a hair apart, and the slow beating between
// them is what stops a ringing tone sounding dead. A cent or so at this pitch is
// a beat every second or so — felt, not heard as a warble. The klaxon's ±8 cents
// would be a wobble at this length.
//
// ⚠ THE TWO MODES ARE NOT STRUCK EQUALLY, AND THAT IS NOT A DETAIL. Two equal
// sines a hertz apart cancel COMPLETELY once per beat: the measured envelope of
// the first cut of this file fell 33 dB at 0.7s and swelled back, which is not a
// shimmer, it is the chime stopping and starting again — the one thing a single
// tap must never seem to do. Where the mallet lands decides how much of each
// mode it excites and it never lands exactly between them, so the honest
// weighting is uneven and the beat becomes a breath over the ring instead of a
// hole in it.
// ⚠ CENTS HERE ARE A BEAT RATE, NOT AN INTERVAL, and the rate is what was
// chosen: a constant offset in cents is a beat proportional to the partial it
// splits, and 2.8 cents at G6 is about two and a half beats a second. Slower
// than roughly one a second and the swell holds the ring at a level for half a
// second at a time — the decay visibly stops, and a chime that stops decaying
// sounds like a chime that was sustained by something. Move this by hearing the
// shimmer, not by the number.
const CHIME_SPLIT_CENTS = 2.8;
const CHIME_SPLIT_GAIN  = [0.80, 0.20];

// The strike itself. Not zero: a mallet is in contact for a moment, and an
// instantaneous start is a click rather than a tap. Not much more than zero
// either — this is what "tapped" means, and it has to reach full level before
// the top partials have begun to die.
const CHIME_ATTACK_MS = 1.5;

// ⚠ THE TAIL IS TAPERED BECAUSE THE FILE IS TWO SECONDS AND AN EXPONENTIAL
// NEVER ARRIVES. Asked for a chime that lasts two seconds, the ring has to be
// long enough to still be there at the end — and a decay still audible at the
// end is a decay that is not silent at the end, which for a one-shot is a click
// at every Repeat (see the header). Shortening the ring until it fades out by
// itself would answer the wrong request: it would be a chime that lasts one
// second in a two-second file. So the natural decay runs its length and a
// raised-cosine taper over the last stretch takes it the rest of the way to
// true zero, slowly enough that nothing is heard to stop.
const CHIME_TAPER_S = 0.45;

// A tap in a room, not a tap in a chamber. ⚠ SHORT ENOUGH NOT TO BE A SECOND
// TAP: past roughly 40 ms the ear stops fusing an echo with a transient and
// starts counting it, and the klaxon's 71/83 ms slap — inaudible as a repeat
// under a continuous horn — would turn one strike into two.
const CHIME_SLAP_MS = [23, 31];
const CHIME_SLAP_MIX = 0.22;

// ── The klaxon ──────────────────────────────────────────────────────────────
// One whoop and then a rest, and that is the whole file. The rest is not
// padding: it is the space that makes a second call read as a second call.
const TOTAL_S  = 1.0;      // the whole clip — one alarm
const WHOOP_S  = 0.85;     // the sounding part; the remainder is the rest

// The sweep RISES AND STOPS — it does not come back down. It sits half an
// octave above where an alarm horn would: this is meant to be SHRILL, sweeping
// up through the band the ear is most sensitive to, without climbing so far
// that it thins out into a smoke detector. The climb is a little over an octave
// — wide enough to be unmistakably a swept alarm rather than a tone that
// wobbles — and the ratio between these two is what that width IS, so move them
// together unless the width is what you meant to change.
const F_LO     = 283;
const F_HI     = 735;

// ── The siren ───────────────────────────────────────────────────────────────
// A wail that rises and falls and rises again, forever. It sits an octave and a
// half above the klaxon and stays there: a klaxon sweeps up from a growl, but a
// siren of this kind lives entirely in the band the ear is most sensitive to
// (roughly 1–4 kHz), which is the whole reason a small plastic sounder can be
// so hard to be in a room with. There is nothing down low to give it weight —
// that is not a deficiency, it is the sound.
const WAIL_LO  = 950;
const WAIL_HI  = 2150;

// One rise-and-fall, and how many of them are in the file. The sweep is FAST —
// a leisurely wail reads as a passing vehicle, an urgent one reads as an alarm
// in the room with you, and this one is nearly three passes a second. More than
// one cycle per file is not a musical choice: it just means fewer joins per
// minute of sounding, so any imperfection left in the seam is heard less often.
//
// ⚠ THE COUNT IS SET AGAINST THE PERIOD, not chosen for itself — together they
// keep the file about a second long. Shortening the wail without raising the
// count just yields a shorter file that loops more often, which is a different
// change from the one anyone means when they say the siren should be faster.
const WAIL_S       = 0.3667;
const WAIL_CYCLES  = 3;

// How much of the cycle is spent climbing. Rising faster than it falls is what
// makes each pass read as an urgent lunge upward rather than a symmetric
// warble; a symmetric wail is a siren, this is a siren that is agitated.
const WAIL_RISE = 0.42;

// ── Shared voicing ──────────────────────────────────────────────────────────
// Three voices a few cents apart. The beating between them is the entire
// difference between a synthesizer tone and something with a metal throat.
const DETUNE_CENTS = [0, +8, -8];
const VOICE_GAIN   = [1.0, 0.5, 0.5];
const VOICE_PHASE  = [0, 0.31, 0.67];   // radians·π — never start them aligned

// A short slap per channel, at different delays, for the width and hard
// surfaces of a corridor. Long enough to hear, short enough that its tail is
// spent inside the klaxon's rest — a tail still ringing at the end would land
// on top of the next call's attack every time the alarm repeats.
const SLAP_MS   = [71, 83];
const SLAP_FEED = 0.26;
const SLAP_MIX  = 0.34;

// The last few milliseconds of a ONE-SHOT are forced to zero. The slap's tail
// is small by the end but not exactly nothing, and "small" is still a step when
// the clip is joined to itself — a click at every repeat. A loop is never
// faded; see the header.
const FADE_MS = 15;

// ⚠ A KLAXON IS NOT A FLUTE, AND LOUDNESS IS THE POINT. Sum a harmonic stack
// cleanly and it peaks where a horn peaks but averages far below one, so the
// same Volume setting produces a politer alarm than the file this replaces —
// the wrong direction for the sound that means "get out". Driving the stack
// into a soft saturation raises what the room actually hears and adds the
// squared-off rasp of something being blown hard, which is the character
// anyway. Soft, not hard: a clipper would buzz and would alias on the way up.
const DRIVE = 2.8;

// The siren is driven harder still. A klaxon is something being blown; this is
// a small sounder being pushed past what it can comfortably reproduce, and that
// edge of breakup is most of what makes the real thing unpleasant.
const SIREN_DRIVE = 4.2;

const PEAK = 0.89;   // leave headroom; the player applies its own gain after

/**
 * The whoop's pitch at `u` (0→1 through the sounding part).
 *
 * Exponential, so the climb is even in SEMITONES rather than in hertz — a
 * linear ramp spends most of its time sounding as though it has already
 * arrived, because pitch is heard as ratios.
 */
function sweep(u) {
    return F_LO * Math.pow(F_HI / F_LO, u);
}

/**
 * The wail's pitch at `u` (0→1 through ONE rise-and-fall).
 *
 * ⚠ IT HAS TO ARRIVE BACK WHERE IT STARTED. The value at u=1 is the value at
 * u=0, so the pitch is continuous where the loop is joined to itself; a wail
 * cut off part-way up would jump back down once per pass and be heard as a
 * tick, however well the phase behaved. The corner at the top is not the same
 * problem: a sudden turn in pitch is what a wail IS.
 *
 * Exponential for the same reason as `sweep()` — even in semitones, not hertz.
 */
function wail(u) {
    const climb = u < WAIL_RISE
        ? u / WAIL_RISE
        : (1 - u) / (1 - WAIL_RISE);
    return WAIL_LO * Math.pow(WAIL_HI / WAIL_LO, climb);
}

/**
 * The whoop's loudness at `u`. Raised-cosine in and out — a linear ramp on a
 * tone this rich clicks at the corners.
 *
 * The release is long because the sweep RISES to its end: a rising tone cut off
 * at full level reads as a recording that was chopped, where a tone that opens
 * up and falls away reads as a call that was made. It is also what returns the
 * clip to true silence before the rest.
 */
function envelope(u) {
    const ATTACK  = 0.03;
    const RELEASE = 0.22;
    if (u < ATTACK)       return 0.5 - 0.5 * Math.cos(Math.PI * (u / ATTACK));
    if (u > 1 - RELEASE)  return 0.5 - 0.5 * Math.cos(Math.PI * ((1 - u) / RELEASE));
    return 1;
}

/**
 * One instant of the horn: a harmonic stack over the swept fundamental.
 *
 * Odd harmonics carry, even ones sit behind them at a third — the hollow,
 * squared-off spectrum of something blown through a tube rather than the smooth
 * one of a test tone. Brightness climbs with pitch, because in anything that
 * actually resonates it does; a stack with a fixed spectrum sweeps sounding
 * like a siren that is being turned down as it goes up.
 *
 * @param phase — the fundamental's integrated phase, so every harmonic of every
 *                voice stays locked to it through the sweep
 */
function horn(phase, f) {
    // ⚠ SHRILLNESS IS THE HARMONICS, NOT THE PITCH. Raising the fundamental
    // alone moves the tone up and leaves it just as smooth; what makes a sound
    // painful to sit next to is upper partials surviving well past it. So the
    // stack falls off as 1/n^0.7 rather than 1/n, and the brightness that
    // tracks the sweep climbs steeply — by the top of the sweep there is real
    // energy past 8 kHz.
    //
    // Odd harmonics carry and even ones sit behind them: the hollow, squared-off
    // spectrum of something blown through a tube, which is what keeps this a
    // klaxon rather than a smoke detector's pure beep.
    const cutoff = 3000 + 4.5 * f;
    // ⚠ CEILING WELL BELOW NYQUIST, because DRIVE folds. Soft saturation
    // generates harmonics of everything here, and anything it lifts past 22 kHz
    // does not vanish — it reflects back down as inharmonic grit at frequencies
    // that have nothing to do with the note. 11 kHz leaves the saturator room
    // to work in; the rolloff has already made everything above it negligible.
    const ceiling = 11000;
    let sum = 0, norm = 0;
    for (let n = 1; n * f < ceiling; n++) {
        const shape  = (n % 2 ? 1 : 0.35) / Math.pow(n, 0.7);
        const rollff = 1 / (1 + Math.pow((n * f) / cutoff, 2));
        const a      = shape * rollff;
        sum  += a * Math.sin(n * phase);
        norm += a;
    }
    return norm > 0 ? sum / norm : 0;
}

/** Soft saturation, normalized so a full-scale input stays full-scale. */
function saturate(x, drive) {
    return Math.tanh(drive * x) / Math.tanh(drive);
}

/**
 * Nudge a voice's frequency so that ONE PASS OF THE FILE IS A WHOLE NUMBER OF
 * WAVELENGTHS, and return the per-sample phase increments that do it.
 *
 * ⚠ THIS IS WHAT MAKES THE LOOP SEAMLESS, and nothing else does. Joining a clip
 * to itself joins the waveform at whatever phase it happened to stop at; unless
 * that is the phase it started at, there is a step in the waveform at every
 * pass, and a step is a click. Trimming to a zero crossing is the usual folk
 * remedy and it is not enough here — three detuned voices, each with a harmonic
 * stack, do not share a zero crossing.
 *
 * So instead of cutting the sound to fit the loop, the sound is stretched to
 * fit: scale every increment by the same factor `k` chosen so the accumulated
 * phase lands on an exact multiple of 2π. Because a pass holds several hundred
 * wavelengths, `k` is within a small fraction of a percent of 1 — far under a
 * cent, so the detuning between voices survives intact and no one can hear the
 * correction. Every harmonic follows for free: an integer multiple of a whole
 * number of turns is still a whole number of turns.
 */
function alignLoop(Inc_) {
    let total = 0;
    for (const inc of Inc_) total += inc;
    const turns = Math.max(1, Math.round(total / (2 * Math.PI)));
    const k     = (turns * 2 * Math.PI) / total;
    for (let i = 0; i < Inc_.length; i++) Inc_[i] *= k;
    return k;
}

/**
 * The chime: one strike, and each partial ringing away on its own clock.
 *
 * There is no envelope function here and no harmonic stack — the two things the
 * other sounds are made of. A struck bar is not driven by anything after the
 * moment it is hit: the strike puts energy into a handful of modes at once and
 * each one leaks it away at its own rate, so the SHAPE and the SPECTRUM are the
 * same fact seen twice, and writing them separately would be writing it twice.
 *
 * ⚠ NOT SATURATED, unlike both of the others. Drive is how the klaxon and the
 * siren get their edge, and edge is the one thing this sound must not have: it
 * sounds when something merely wants attention, possibly at three in the
 * morning, and a chime with a rasp on it is a chime nobody leaves switched on.
 */
function renderChime() {
    const total   = Math.round(CHIME_S * RATE);
    const attackN = Math.max(1, Math.round((CHIME_ATTACK_MS / 1000) * RATE));
    const taperN  = Math.round(CHIME_TAPER_S * RATE);
    const dry     = new Float64Array(total);

    // The two modes of each partial, a hair apart. Their phases are offset so no
    // two of the eight oscillators start together: aligned starts sum to a spike
    // that has to be normalized away, taking the level of everything after it.
    const Split_ = [+CHIME_SPLIT_CENTS / 2, -CHIME_SPLIT_CENTS / 2];

    let norm = 0;
    for (const [ratio, gain] of CHIME_PARTIALS) {
        const f = CHIME_F0 * ratio;
        if (f >= CHIME_CEILING) continue;

        const tau = CHIME_RING_S / Math.pow(ratio, CHIME_DAMP);
        norm += gain;

        for (let m = 0; m < Split_.length; m++) {
            const fm  = f * Math.pow(2, Split_[m] / 1200);
            const inc = (2 * Math.PI * fm) / RATE;
            let phase = (m ? 0.5 : 0) * Math.PI + ratio;

            for (let i = 0; i < total; i++) {
                phase += inc;
                dry[i] += gain * CHIME_SPLIT_GAIN[m]
                    * Math.exp(-(i / RATE) / tau) * Math.sin(phase);
            }
        }
    }
    for (let i = 0; i < total; i++) dry[i] /= norm;

    for (let i = 0; i < attackN; i++) {
        dry[i] *= 0.5 - 0.5 * Math.cos(Math.PI * (i / attackN));
    }
    for (let i = 0; i < taperN; i++) {
        dry[total - taperN + i] *= 0.5 + 0.5 * Math.cos(Math.PI * (i / taperN));
    }
    return dry;
}

/** The klaxon: one rising whoop, enveloped to silence, then a rest. */
function renderKlaxon() {
    const total  = Math.round(TOTAL_S * RATE);
    const whoopN = Math.round(WHOOP_S * RATE);
    const dry    = new Float64Array(total);

    // Phase is integrated per voice rather than computed from a formula per
    // sample: a swept oscillator evaluated as sin(2πft) is wrong the moment f
    // changes, and the error shows up as a warble that wanders.
    const Phase_ = DETUNE_CENTS.map((_, v) => VOICE_PHASE[v] * Math.PI);

    for (let i = 0; i < whoopN; i++) {
        const u = i / whoopN;
        const f = sweep(u);
        let s = 0;
        for (let v = 0; v < DETUNE_CENTS.length; v++) {
            const fv = f * Math.pow(2, DETUNE_CENTS[v] / 1200);
            Phase_[v] += (2 * Math.PI * fv) / RATE;
            s += VOICE_GAIN[v] * horn(Phase_[v], fv);
        }
        // Driven BEFORE the envelope, never after: saturating the enveloped
        // signal would flatten the attack and the release along with it, and it
        // is the release that has to reach true silence.
        const mixed = s / VOICE_GAIN.reduce((a, b) => a + b, 0);
        dry[i] = saturate(mixed, DRIVE) * envelope(u);
    }
    return dry;
}

/**
 * The siren: a wail that never lands, at a level that never dips.
 *
 * There is no envelope here at all — no attack, no release, no tremolo. A loop
 * has no first pass and no last one, so anything shaped across the file would
 * be heard as a pulse once per pass, at a rate that has nothing to do with the
 * wail. The sound is at full level from the first sample and stays there, which
 * is also why it is the louder of the two files by a wide margin: a one-shot
 * spends much of its length arriving and leaving, and this spends none.
 */
function renderSiren() {
    // ⚠ A WAIL IS A WHOLE NUMBER OF SAMPLES, AND THE FILE IS A WHOLE NUMBER OF
    // WAILS. Taking the total straight from WAIL_S × WAIL_CYCLES × RATE instead
    // leaves the last sample part-way through a wail whenever the period is not
    // an exact count of samples — the pitch then steps at the join, which no
    // amount of phase alignment can hide because it is the sweep itself that is
    // discontinuous. The period divided evenly at 0.55s by luck and does not at
    // most values, so deriving the length in this direction is what keeps the
    // seam a property of the code rather than of the number someone last typed.
    const cycleN = Math.round(WAIL_S * RATE);
    const total  = cycleN * WAIL_CYCLES;
    const dry    = new Float64Array(total);

    const gain_sum = VOICE_GAIN.reduce((a, b) => a + b, 0);

    for (let v = 0; v < DETUNE_CENTS.length; v++) {
        const detune = Math.pow(2, DETUNE_CENTS[v] / 1200);

        // The whole voice's increments are laid out first because the loop
        // correction is a property of the pass as a whole — it cannot be known
        // one sample at a time.
        const Inc_ = new Float64Array(total);
        for (let i = 0; i < total; i++) {
            const u = (i % cycleN) / cycleN;
            Inc_[i] = (2 * Math.PI * wail(u) * detune) / RATE;
        }
        alignLoop(Inc_);

        let phase = VOICE_PHASE[v] * Math.PI;
        for (let i = 0; i < total; i++) {
            phase += Inc_[i];
            // The frequency handed to `horn` is the corrected one, so its
            // brightness tracking and its harmonic ceiling stay honest.
            const f = (Inc_[i] * RATE) / (2 * Math.PI);
            dry[i] += (VOICE_GAIN[v] / gain_sum) * horn(phase, f);
        }
    }

    for (let i = 0; i < total; i++) dry[i] = saturate(dry[i], SIREN_DRIVE);
    return dry;
}

/**
 * Turn the mono voice into the two channels that get written, by way of a slap
 * per side, and normalize.
 *
 * @param wrap    — whether the file is joined to ITSELF end-to-start.
 * @param Slap_ms_, slap_mix — the room. Defaulted rather than fixed because a
 *                  delay short enough to be a room under a continuous tone is
 *                  long enough to be a second event under a transient; see
 *                  CHIME_SLAP_MS.
 *
 * ⚠ THE SLAP IS WHY `wrap` EXISTS. An echo run once from silence starts with no
 * echo, so a loop would arrive at its own start dry and then bloom, once per
 * pass — the same tick the phase alignment was there to prevent, arriving by a
 * different route. Running the delay repeatedly over a signal that is already
 * periodic lets its state converge to what it would be if the sound had been
 * going forever, which is the state a loop is claiming to be in. A one-shot
 * wants the opposite and gets it: one pass from silence, then a fade that puts
 * the tail to rest inside the file.
 */
function finish(dry, { wrap, Slap_ms_ = SLAP_MS, slap_mix = SLAP_MIX }) {
    const total  = dry.length;
    const Chans_ = Slap_ms_.map(ms => {
        const d    = Math.round((ms / 1000) * RATE);
        const out  = new Float64Array(total);
        const Line_ = new Float64Array(d);   // carried across passes when wrapping
        let w = 0;

        const passes = wrap ? 3 : 1;
        for (let p = 0; p < passes; p++) {
            for (let i = 0; i < total; i++) {
                const wet = dry[i] + Line_[w] * SLAP_FEED;
                Line_[w]  = wet;
                w         = (w + 1) % d;
                out[i]    = wet;
            }
        }
        for (let i = 0; i < total; i++) out[i] = dry[i] * (1 - slap_mix) + out[i] * slap_mix;

        if (!wrap) {
            const fadeN = Math.round((FADE_MS / 1000) * RATE);
            for (let i = 0; i < fadeN; i++) {
                out[total - fadeN + i] *= 0.5 + 0.5 * Math.cos(Math.PI * (i / fadeN));
            }
        }
        return out;
    });

    let peak = 0;
    for (const Ch_ of Chans_) for (const s of Ch_) peak = Math.max(peak, Math.abs(s));
    const gain = peak > 0 ? PEAK / peak : 1;

    const pcm = Buffer.alloc(total * CHANNELS * (BITS / 8));
    for (let i = 0; i < total; i++) {
        for (let ch = 0; ch < CHANNELS; ch++) {
            const v = Math.max(-1, Math.min(1, Chans_[ch][i] * gain));
            pcm.writeInt16LE(Math.round(v * 32767), (i * CHANNELS + ch) * 2);
        }
    }
    return pcm;
}

function wav(pcm) {
    const header    = Buffer.alloc(44);
    const byte_rate = RATE * CHANNELS * (BITS / 8);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);              // PCM
    header.writeUInt16LE(CHANNELS, 22);
    header.writeUInt32LE(RATE, 24);
    header.writeUInt32LE(byte_rate, 28);
    header.writeUInt16LE(CHANNELS * (BITS / 8), 32);
    header.writeUInt16LE(BITS, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([header, pcm]);
}

// ⚠ THE `_loop` MARKER IN THE FILENAME IS THE WHOLE DECLARATION. shared/Audio.js
// reads it and nothing else — there is no table and no id — so a sound built to
// loop must be named to loop, and a name changed here changes the sound's
// identity everywhere it is stored. See server/sounds/README.md.
const Sounds_ = {
    'chime.wav': {
        render:   () => finish(renderChime(), {
            wrap: false, Slap_ms_: CHIME_SLAP_MS, slap_mix: CHIME_SLAP_MIX,
        }),
        describe: () => `one strike on a ${CHIME_F0} Hz bar, ringing ${CHIME_S}s`,
    },
    'alarm.wav': {
        render:   () => finish(renderKlaxon(), { wrap: false }),
        describe: () => `one ${WHOOP_S}s sweep ${F_LO}→${F_HI} Hz, then a rest`,
    },
    'siren_loop.wav': {
        render:   () => finish(renderSiren(), { wrap: true }),
        describe: () => `${WAIL_CYCLES} seamless wails, ${WAIL_S}s each, `
            + `${WAIL_LO}⇅${WAIL_HI} Hz`,
    },
};

const want = process.argv[2];
if (want && !Sounds_[want]) {
    console.error(`unknown sound "${want}" — one of: ${Object.keys(Sounds_).join(', ')}`);
    process.exit(1);
}

for (const [name, Sound_] of Object.entries(Sounds_)) {
    if (want && name !== want) continue;
    const out = path.join(import.meta.dirname, name);
    const pcm = Sound_.render();
    fs.writeFileSync(out, wav(pcm));

    const seconds = pcm.length / (RATE * CHANNELS * (BITS / 8));
    console.log(`${out} — ${seconds.toFixed(3)}s, ${RATE} Hz, ${CHANNELS} ch, ${BITS}-bit, `
        + Sound_.describe());
}
