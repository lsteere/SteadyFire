// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// soundPrep.js — make a recording or an uploaded file into a sound the
// speakers can play
// ============================================================================
// The server plays 16-bit .wav only, parsed by its own reader, and takes no
// audio package to convert anything — so the BROWSER does the work, with what
// every browser already has (Web Audio): decode whatever it can read (mp3, m4a,
// ogg, wav…), fold to mono, resample to 44.1 kHz, trim the silence at both
// ends, even out the level, fade the edges, and write the .wav.
//
// ★ THE EDGES ARE FADED FOR THE SAME REASON THE SHIPPED SOUNDS ARE. A Repeat
// joins a sound to itself; any level left at either end is a click at every
// join (server/sounds/synth.mjs says it at length).
//
// ★ THE LEVEL IS EVENED OUT TO THE SHIPPED SOUNDS' PEAK, so a quiet phone
// recording does not vanish beside the sirens at the same Volume.
// ============================================================================

const RATE      = 44100;
const PEAK      = 0.89;      // the shipped sounds' (synth.mjs)
const FADE_S    = 0.015;
const PAD_S     = 0.04;      // kept either side of the first and last sound
// A sample counts as sound above this share of the loudest one, and above a
// floor, so a near-silent room is still trimmed when nobody spoke at all.
const TRIM_SHARE = 0.03;
const TRIM_FLOOR = 0.003;

/** A reason the file cannot be a sound — its `code` is a sounds.<code> string. */
export class SoundPrepError extends Error {
    constructor(code, vars = {}) {
        super(code);
        this.code = code;
        this.vars = vars;
    }
}

/**
 * @param {Blob}   blob        a recording, or a file the person chose
 * @param {number} max_seconds the longest the server may add (server's word)
 * @returns {Promise<{ wav: Uint8Array, base64: string, seconds: number, url: string }>}
 *          `url` plays it in the browser — revoke it when done
 */
export async function prepareSound(blob, max_seconds) {
    const Ctx_ = window.AudioContext || window.webkitAudioContext;
    const ctx  = new Ctx_();
    let decoded;
    try {
        decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    } catch {
        throw new SoundPrepError('unreadable');
    } finally {
        ctx.close?.();
    }

    let samples = await _resampled(_mono(decoded), decoded.sampleRate);
    samples = _trimmed(samples);
    if (samples.length === 0) throw new SoundPrepError('empty');

    const seconds = samples.length / RATE;
    if (seconds > max_seconds + 0.05) {
        throw new SoundPrepError('too_long', { seconds: Math.round(seconds), max: max_seconds });
    }

    _normalize(samples);
    _fade(samples);
    const wav = _wav(samples);
    return { wav, base64: await _base64(wav), seconds, url: URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })) };
}

function _mono(buffer) {
    const out = new Float32Array(buffer.length);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        const ch = buffer.getChannelData(c);
        for (let i = 0; i < out.length; i++) out[i] += ch[i] / buffer.numberOfChannels;
    }
    return out;
}

async function _resampled(mono, rate) {
    if (rate === RATE) return mono;
    const length  = Math.max(1, Math.ceil(mono.length * RATE / rate));
    const offline = new OfflineAudioContext(1, length, RATE);
    const source  = offline.createBufferSource();
    const buffer  = offline.createBuffer(1, mono.length, rate);
    buffer.copyToChannel(mono, 0);
    source.buffer = buffer;
    source.connect(offline.destination);
    source.start();
    return (await offline.startRendering()).getChannelData(0).slice();
}

function _trimmed(samples) {
    let peak = 0;
    for (const s of samples) peak = Math.max(peak, Math.abs(s));
    const floor = Math.max(TRIM_FLOOR, peak * TRIM_SHARE);
    let first = 0, last = samples.length - 1;
    while (first <= last && Math.abs(samples[first]) < floor) first++;
    while (last >= first && Math.abs(samples[last]) < floor) last--;
    if (first > last) return new Float32Array(0);
    const pad = Math.round(PAD_S * RATE);
    return samples.slice(Math.max(0, first - pad), Math.min(samples.length, last + 1 + pad));
}

function _normalize(samples) {
    let peak = 0;
    for (const s of samples) peak = Math.max(peak, Math.abs(s));
    const gain = peak > 0 ? PEAK / peak : 1;
    for (let i = 0; i < samples.length; i++) samples[i] *= gain;
}

function _fade(samples) {
    const n = Math.min(Math.round(FADE_S * RATE), Math.floor(samples.length / 2));
    for (let i = 0; i < n; i++) {
        const g = 0.5 - 0.5 * Math.cos(Math.PI * (i / n));
        samples[i] *= g;
        samples[samples.length - 1 - i] *= g;
    }
}

function _wav(samples) {
    const bytes = new Uint8Array(44 + samples.length * 2);
    const view  = new DataView(bytes.buffer);
    const text  = (at, s) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
    text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE');
    text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);   // PCM
    view.setUint16(22, 1, true); view.setUint32(24, RATE, true);                   // mono, 44.1 kHz
    view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
        const v = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(44 + i * 2, Math.round(v * 32767), true);
    }
    return bytes;
}

/** Base64 through the browser's own encoder — a 2.6 MB string is too big for btoa in one go. */
function _base64(bytes) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload  = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob([bytes], { type: 'audio/wav' }));
    });
}
