#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// synth.mjs — regenerate alarm.wav
// ============================================================================
// Run: node server/sounds/synth.mjs [outfile]
//
// The alarm is a KLAXON: a pitch that whoops up and back down, a gap, and again
// — the shape every alert siren in television and film has used since the war
// films, and the one a person recognizes as "something is wrong" before they
// have decided anything. This is an ORIGINAL synthesis of that shape, built
// from oscillators here in this file. No recording, sample or third-party asset
// is involved, which is what keeps server/sounds/README.md's provenance claim
// true and the whole file under the project's own licence.
//
// ★ IT IS ONE CALL, NOT A SIREN. A single sweep and then it is over — the
// alarm sounds again because something ASKED for it again (Repeat), never
// because the file ran on by itself. That is why `is_loopable` is 0 for it in
// sound_library: looping is a property of the sound, and this sound does not.
//
// ⚠ IT STILL HAS TO BEGIN AND END IN SILENCE. Not for looping — for REPEATS.
// AudioPlayer writes this same pcm into one open aplay stream once per play
// (its "one aplay process for the whole plan" note), so a Repeat of 3 joins the
// clip to itself three times. Any level left at either edge is a click at every
// join, and a tail still ringing at the end would pile onto the next call's
// attack. The rest at the end is what gives repeats their cadence: back-to-back
// sweeps with no space between them stop sounding like separate calls.
// ============================================================================

import fs   from 'node:fs';
import path from 'node:path';

const RATE     = 44100;
const CHANNELS = 2;
const BITS     = 16;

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

// Three voices a few cents apart. The beating between them is the entire
// difference between a synthesizer tone and something with a metal throat.
const DETUNE_CENTS = [0, +8, -8];
const VOICE_GAIN   = [1.0, 0.5, 0.5];
const VOICE_PHASE  = [0, 0.31, 0.67];   // radians·π — never start them aligned

// A short slap per channel, at different delays, for the width and hard
// surfaces of a corridor. Long enough to hear, short enough that its tail is
// spent inside the rest — a tail still ringing at the end would land on top of
// the next call's attack every time the alarm repeats.
const SLAP_MS   = [71, 83];
const SLAP_FEED = 0.26;
const SLAP_MIX  = 0.34;

// The last few milliseconds are forced to zero. The slap's tail is small by the
// end but not exactly nothing, and "small" is still a step when the clip is
// joined to itself — a click at every repeat.
const FADE_MS = 15;

// ⚠ A KLAXON IS NOT A FLUTE, AND LOUDNESS IS THE POINT. Sum a harmonic stack
// cleanly and it peaks where a horn peaks but averages far below one, so the
// same Volume setting produces a politer alarm than the file this replaces —
// the wrong direction for the sound that means "get out". Driving the stack
// into a soft saturation raises what the room actually hears and adds the
// squared-off rasp of something being blown hard, which is the character
// anyway. Soft, not hard: a clipper would buzz and would alias on the way up.
const DRIVE = 2.8;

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

function render() {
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
        dry[i] = (Math.tanh(DRIVE * mixed) / Math.tanh(DRIVE)) * envelope(u);
    }

    // Per-channel slap. Feedback only reads samples already written, so the
    // tail is inside the file — nothing wraps past the end.
    const Chans_ = SLAP_MS.map(ms => {
        const d   = Math.round((ms / 1000) * RATE);
        const out = new Float64Array(total);
        for (let i = 0; i < total; i++) {
            const echo = i >= d ? out[i - d] * SLAP_FEED : 0;
            out[i] = dry[i] + echo;
        }
        for (let i = 0; i < total; i++) out[i] = dry[i] * (1 - SLAP_MIX) + out[i] * SLAP_MIX;

        const fadeN = Math.round((FADE_MS / 1000) * RATE);
        for (let i = 0; i < fadeN; i++) {
            out[total - fadeN + i] *= 0.5 + 0.5 * Math.cos(Math.PI * (i / fadeN));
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

const out = process.argv[2] ?? path.join(import.meta.dirname, 'alarm.wav');
const pcm = render();
fs.writeFileSync(out, wav(pcm));

const seconds = pcm.length / (RATE * CHANNELS * (BITS / 8));
console.log(`${out} — ${seconds.toFixed(3)}s, ${RATE} Hz, ${CHANNELS} ch, ${BITS}-bit, `
    + `one ${WHOOP_S}s sweep ${F_LO}→${F_HI} Hz`);
