// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// AUDIO PLAYER
// ============================================================================
// Owns the host's sound devices: WAV playback, Piper speech, gain, and the
// per-output queue. Mounted on App.Notification.Audio.
//
// Extracted from Notification.js, which had grown a hardware layer inside a
// routing layer. The seam: THIS file knows how to make a specific sound come
// out of a specific ALSA device; Notification decides WHICH sound an alert
// wants and WHO should hear it. Nothing here knows what an alert is.
//
// ★ WHY IT HAS TO BE ITS OWN OBJECT. The Pi's speaker is becoming a SERVICE
// (see docs/annunciators-and-sirens.md) — commandable by routines exactly like
// the YoLink siren beside it. Two callers then reach the same hardware, and two
// callers cannot each own an aplay process: concurrent aplay on one device
// collides, which is why Notification already serialized its own audio actions
// by hand. The queue below replaces that hand-serialization with one that works
// across callers instead of within a single alert.
//
// playTts / playFile are UNQUEUED and behave exactly as they did inside
// Notification — they are the extraction, verbatim, and Notification still
// calls them directly. play() is the queued entry point that the annunciator
// service will use; it is deliberately additive so this refactor changes no
// existing behaviour. Until Phase 3 lands, play()/stop() have no caller in the
// tree, and that is on purpose rather than an oversight.
//
// The arithmetic — how many plays, and what may interrupt what — lives in
// shared/Audio.js, because server/ is outside what the test suite can load.
// ============================================================================

import { spawn, exec } from 'child_process';
import { promisify }   from 'util';
import { Transform }   from 'stream';
import fs              from 'fs';
import { log }         from '../../../shared/Utils.js';
import { LEVEL }       from '../../../shared/Severity.js';
import { playPlan, loopCount, preempts, parseAplayOutputs, silenceSpec } from '../../../shared/Audio.js';

const execAsync = promisify(exec);

// aplay exits non-zero on a real failure. A process we killed ourselves exits
// with a null code and a signal instead — that is a successful stop, not an
// error, and must never surface as one.
function _isClean(code) {
    return code === 0 || code === null;
}

export class AudioPlayer {
    constructor(App) {
        this.App = App;
        this._PIPER_BIN = this.App.config?.piper_bin || '/usr/local/bin/piper';

        // output key -> { Playing_, queue: [Job_] }. The key is the resolved
        // ALSA device, or '' for "whatever the system default is" — two payloads
        // that name no device are contending for the same speaker and must share
        // one queue, or they would collide exactly as before.
        this._Outputs = new Map();
    }

    // ========================================================================
    // THE HOST'S OUTPUTS
    // ========================================================================

    /**
     * Every playback device ALSA currently reports.
     *
     * This object owns the host's sound hardware, so it is also the one that
     * answers what hardware there IS. Two callers ask: the Server Config picker
     * listing devices a user can add, and the Local adapter checking that the
     * ones already configured are still plugged in.
     *
     * ⚠ AN EMPTY LIST IS AMBIGUOUS AND MUST BE TREATED AS SUCH. `aplay` missing,
     * ALSA not yet up during boot, and a machine with genuinely no sound card
     * all look identical from here. This returns the empty list for all three
     * and says nothing about what it means; the Local adapter is the one that
     * decides, and it deliberately declines to mark anything unavailable on an
     * empty answer rather than silencing every speaker in the house over a
     * missing binary.
     *
     * @returns {Promise<{card_num: number, device_num: number, name: string,
     *                    alsa_device: string}[]>}
     */
    async listOutputs() {
        try {
            const { stdout } = await execAsync('aplay -l 2>/dev/null');
            return parseAplayOutputs(stdout);
        } catch {
            // aplay exits 1 with "no soundcards found" on a silent box. That is
            // an answer, not a failure, and it is the same empty list either way.
            return [];
        }
    }

    // ========================================================================
    // QUEUED PLAYBACK  (the annunciator service's entry point)
    // ========================================================================

    /**
     * Queue a sound on an output and resolve when it has finished sounding.
     *
     * Job_ = { kind: 'file'|'tts', file_path|text, volume, alsa_device,
     *          piper_model, start_silence_ms, is_loopable, repeat, duration_ms,
     *          level }
     *
     * ⚠ Arbitration is in shared/Audio.js and is deliberately narrow: an
     * EMERGENCY cuts off anything below it, everything else waits, and Stop
     * beats both. A resolved promise means the sound finished OR was stopped —
     * stopping is not a failure, and a caller that treated it as one would log
     * an error every time a user silenced a siren.
     */
    async play(Job_) {
        const key      = this._outputKey(Job_.alsa_device);
        const Output_  = this._output(key);
        const Queued_  = { Job_, cancelled: false, Proc_: null, resolve: null, reject: null };
        Queued_.done   = new Promise((res, rej) => { Queued_.resolve = res; Queued_.reject = rej; });

        const level = Number(Job_.level ?? LEVEL.NOTICE);
        if (Output_.Playing_ && preempts(level, Output_.Playing_.Job_.level ?? LEVEL.NOTICE)) {
            log(this.App, 'INFO', 'AudioPlayer',
                `Emergency audio preempts what is sounding on ${key || 'default'}`);
            this._cancel(Output_.Playing_);
        }

        Output_.queue.push(Queued_);
        // ⚠ START A DRAIN ON `draining`, NOT ON `Playing_`. stop() clears
        // Playing_ the moment it is asked to, so that isSounding() is honest
        // immediately — but the loop that owns the aplay process is still
        // unwinding at that point. Starting a second loop off an empty Playing_
        // would put two of them on one queue and two aplay processes on one
        // sound device, which is the exact collision this queue exists to stop.
        if (!Output_.draining) this._drain(key).catch(err =>
            log(this.App, 'ERROR', 'AudioPlayer', `Queue drain failed: ${err.message}`));

        return Queued_.done;
    }

    /**
     * Stop whatever is sounding on an output and discard anything queued behind
     * it. Returns true if something was actually silenced.
     *
     * ⚠ STOP ALWAYS WINS — no level, no priority, no exceptions. It is the one
     * thing a person must be able to rely on while a siren is shrieking, and
     * every path to it (a card, a routine, an Off command) means the same thing.
     */
    stop(alsa_device = null) {
        const Output_ = this._Outputs.get(this._outputKey(alsa_device));
        if (!Output_) return false;

        const Playing_     = Output_.Playing_;
        const was_sounding = !!Playing_;
        for (const Queued_ of Output_.queue) Queued_.cancelled = true;
        Output_.queue.length = 0;
        if (Playing_) {
            this._cancel(Playing_);
            // Cleared HERE rather than left to the drain loop's finally, which
            // runs only after the killed process has finished dying. A caller
            // that just silenced a siren and then asks whether it is sounding
            // has to be told no — Toggle resolves through exactly that question,
            // and would otherwise answer a stale yes and stop nothing.
            Output_.Playing_ = null;
        }
        return was_sounding;
    }

    /** Is this output making a noise right now? The annunciator's OnOff state. */
    isSounding(alsa_device = null) {
        return !!this._Outputs.get(this._outputKey(alsa_device))?.Playing_;
    }

    _outputKey(alsa_device) {
        return this._resolveDevice(alsa_device) ?? '';
    }

    _output(key) {
        let Output_ = this._Outputs.get(key);
        if (!Output_) {
            Output_ = { Playing_: null, queue: [], draining: false };
            this._Outputs.set(key, Output_);
        }
        return Output_;
    }

    _cancel(Queued_) {
        Queued_.cancelled = true;
        // SIGTERM rather than SIGKILL: aplay closes the PCM device on the way
        // out, so the next sound can open it. A killed device stays busy.
        Queued_.Proc_?.kill('SIGTERM');
    }

    /** Run an output's queue to empty, one job at a time. */
    async _drain(key) {
        const Output_ = this._output(key);
        Output_.draining = true;
        try {
            while (Output_.queue.length) {
                const Queued_ = Output_.queue.shift();
                if (Queued_.cancelled) { Queued_.resolve(); continue; }

                Output_.Playing_ = Queued_;
                try {
                    await this._run(Queued_);
                    Queued_.resolve();
                } catch (err) {
                    // A stop looks like a failed process to everything downstream;
                    // only a genuine fault should reach the caller.
                    if (Queued_.cancelled) Queued_.resolve();
                    else                   Queued_.reject(err);
                } finally {
                    // Only if it is still OURS — stop() may already have cleared
                    // it, and a later job must not be erased by an earlier one
                    // finishing its death throes.
                    if (Output_.Playing_ === Queued_) Output_.Playing_ = null;
                }
            }
        } finally {
            Output_.draining = false;
        }
    }

    /** Play one queued job to completion, honouring its plan. */
    async _run(Queued_) {
        const { Job_ } = Queued_;

        if (Job_.kind === 'tts') {
            // Speech is never looped — a sentence has an end. It repeats whole
            // or not at all, and a duration on it is meaningless.
            const { count } = playPlan({ is_loopable: false, repeat: Job_.repeat });
            for (let i = 0; i < count && !Queued_.cancelled; i++) {
                await this.playTts(Job_.text, Job_.volume, Job_.alsa_device,
                    Job_.piper_model, Job_.start_silence_ms, Queued_);
            }
            return;
        }

        const Wav_ = await this._readWav(Job_.file_path);
        const Plan_ = playPlan({
            is_loopable: Job_.is_loopable,
            repeat:      Job_.repeat,
            duration_ms: Job_.duration_ms,
        });

        // ★ ONE aplay PROCESS FOR THE WHOLE PLAN, not one per iteration. A siren
        // is a file authored to loop seamlessly; re-spawning aplay each cycle
        // would open the device again and put an audible seam at every join,
        // which is precisely the artefact the file was built to avoid. So the
        // PCM is written repeatedly into a single open stream.
        // The plan is a COUNT in both modes — a duration is converted through the
        // clip's own length rather than trusting the device to pace the loop.
        // See loopCount: without this, an output that consumes faster than real
        // time makes "sound for a second" write hundreds of megabytes.
        const plays = Plan_.mode === 'until'
            ? loopCount(Plan_.duration_ms, this._clipMs(Wav_))
            : Plan_.count;
        const deadline = Plan_.mode === 'until' ? Date.now() + Plan_.duration_ms : null;
        const pcm      = Wav_.bitDepth === 16 ? this._applyGain(Wav_.pcm, Job_.volume) : Wav_.pcm;
        const Stream_  = this._spawnAplay(Wav_, Job_.alsa_device, Job_.start_silence_ms);
        Queued_.Proc_  = Stream_.Proc_;

        try {
            for (let i = 0; i < plays; i++) {
                if (Queued_.cancelled) break;
                // Only meaningful for a device running SLOW — the count above is
                // what bounds a device running fast.
                if (deadline !== null && Date.now() >= deadline) break;
                if (!await Stream_.write(pcm)) break;   // device went away
            }
            Stream_.end();
            await Stream_.done;
        } finally {
            Queued_.Proc_ = null;
        }
    }

    // ========================================================================
    // DEVICE I/O
    // ========================================================================

    /**
     * Spawn aplay for a parsed WAV and return a writer with backpressure.
     *
     * ⚠ THE WRITER MUST RESPECT DRAIN. A ten-minute siren is tens of megabytes
     * of PCM; writing it as fast as the loop can iterate would buffer all of it
     * in this process instead of pacing it to the sound card. Waiting on drain
     * is what makes "play until a deadline" cost one clip of memory rather than
     * the whole duration.
     */
    _spawnAplay(Wav_, alsa_device, start_silence_ms = 0) {
        // Gain is the CALLER's job — it applies it once to the clip and then
        // writes that clip as many times as the plan says. Doing it here would
        // re-gain the same PCM on every loop of a siren, so a ten-minute alarm
        // would fade itself to silence.
        //
        // WAV 8-bit is unsigned; 16/24/32 are signed little-endian.
        const fmt  = Wav_.bitDepth === 8 ? 'U8' : `S${Wav_.bitDepth}_LE`;
        const Proc_ = spawn('aplay', [
            '-q', '-f', fmt, '-r', String(Wav_.sampleRate), '-c', String(Wav_.channels),
            ...(alsa_device ? ['-D', this._resolveDevice(alsa_device)] : []),
        ]);

        let stderr = '';
        Proc_.stderr.on('data', chunk => { stderr += chunk.toString(); });
        Proc_.stdin.on('error', () => {});   // suppress EPIPE

        this._padSilence(Proc_, {
            sample_rate: Wav_.sampleRate,
            channels:    Wav_.channels,
            bit_depth:   Wav_.bitDepth,
        }, start_silence_ms);

        let closed = false;
        const done = new Promise((resolve, reject) => {
            Proc_.on('error', err => { closed = true; reject(err); });
            Proc_.on('close', code => {
                closed = true;
                if (_isClean(code)) resolve();
                else reject(new Error(`aplay exited ${code}: ${stderr.trim()}`));
            });
        });
        // Nothing may await `done` before the writer does; an unhandled
        // rejection would take the process down while a caller is still writing.
        done.catch(() => {});

        return {
            Proc_,
            done,
            end: () => { if (!closed) Proc_.stdin.end(); },
            // Resolves false when the device has gone — the caller stops looping
            // rather than waiting on a drain that will never arrive.
            write: async (buf) => {
                if (closed) return false;
                if (Proc_.stdin.write(buf)) return true;
                return await new Promise(resolve => {
                    const onDrain = () => { cleanup(); resolve(true); };
                    const onClose = () => { cleanup(); resolve(false); };
                    const cleanup = () => {
                        Proc_.stdin.off('drain', onDrain);
                        Proc_.off('close', onClose);
                    };
                    Proc_.stdin.once('drain', onDrain);
                    Proc_.once('close', onClose);
                });
            },
        };
    }

    /**
     * Write an output's lead-in silence into a freshly spawned aplay.
     *
     * ★ EVERY PATH THAT OPENS A SOUND DEVICE COMES THROUGH HERE. The pad used to
     * live inside playTts alone, so speech was protected and a chime was not:
     * the first half-second of the first WAV after an idle output was clipped on
     * HDMI *and* on USB, while the identical `start_silence_ms` the config had
     * already been carrying all the way down onto every Job_ was dropped on the
     * floor by the file path. One rule, one place, both spawn sites.
     *
     * Unbuffered on purpose — this is a few tens of KB going into a device that
     * has not started consuming yet, and it must be in the pipe BEFORE the first
     * real sample, which is what the backpressure-aware writer cannot promise.
     */
    _padSilence(Proc_, Fmt_, start_silence_ms) {
        const { bytes, fill } = silenceSpec({ ...Fmt_, ms: start_silence_ms });
        if (bytes > 0) Proc_.stdin.write(Buffer.alloc(bytes, fill));
    }

    /** How long a parsed clip runs, in ms — bytes over the byte rate. */
    _clipMs(Wav_) {
        const byte_rate = Wav_.sampleRate * Wav_.channels * (Wav_.bitDepth / 8);
        return byte_rate > 0 ? (Wav_.pcm.length / byte_rate) * 1000 : 0;
    }

    /**
     * Read a WAV into { channels, sampleRate, bitDepth, pcm }.
     * Walks the RIFF chunk list rather than assuming a canonical 44-byte header —
     * editor-exported WAVs often carry LIST/fact chunks before the data chunk.
     */
    async _readWav(file_path) {
        const wav = await fs.promises.readFile(file_path);
        if (wav.length < 12
            || wav.toString('ascii', 0, 4) !== 'RIFF'
            || wav.toString('ascii', 8, 12) !== 'WAVE') {
            throw new Error(`Not a WAV file: ${file_path}`);
        }

        let channels = null, sampleRate = null, bitDepth = null;
        let pcm = null;
        let offset = 12;
        while (offset + 8 <= wav.length) {
            const id   = wav.toString('ascii', offset, offset + 4);
            const size = wav.readUInt32LE(offset + 4);
            if (id === 'fmt ' && offset + 24 <= wav.length) {
                channels   = wav.readUInt16LE(offset + 10);
                sampleRate = wav.readUInt32LE(offset + 12);
                bitDepth   = wav.readUInt16LE(offset + 22);
            } else if (id === 'data') {
                pcm = wav.subarray(offset + 8, Math.min(offset + 8 + size, wav.length));
            }
            offset += 8 + size + (size % 2);   // RIFF chunks are word-aligned
        }
        if (!channels || !sampleRate || !bitDepth || !pcm) {
            throw new Error(`WAV missing fmt/data chunk: ${file_path}`);
        }
        return { channels, sampleRate, bitDepth, pcm };
    }

    /**
     * Play a WAV file via aplay, reading format from the header and applying JS gain.
     * Unqueued single shot — the behaviour Notification has always had.
     */
    async playFile(file_path, volume, alsa_device = null, start_silence_ms = 0, Queued_ = null) {
        const Wav_    = await this._readWav(file_path);
        const Stream_ = this._spawnAplay(Wav_, alsa_device, start_silence_ms);
        if (Queued_) Queued_.Proc_ = Stream_.Proc_;
        await Stream_.write(Wav_.bitDepth === 16 ? this._applyGain(Wav_.pcm, volume) : Wav_.pcm);
        Stream_.end();
        return await Stream_.done;
    }

    /**
     * Synthesize text via Piper, apply JS gain, and pipe raw PCM to aplay.
     */
    async playTts(text, volume, alsa_device = null, piper_model = null, start_silence_ms = 0, Queued_ = null) {
        const model_path = piper_model || this.App.config?.piper_model;

        // Preflight the optional Piper toolchain so a missing install surfaces as a
        // clear, actionable message instead of a raw "spawn ... ENOENT" further down.
        // TTS is not installed by default — the binary and a voice model are set up
        // by the operator (see config.example.json "piper_model").
        if (!fs.existsSync(this._PIPER_BIN)) {
            throw new Error(`Text-to-speech is not available: Piper is not installed at ${this._PIPER_BIN}. See the README for how to set up TTS voices.`);
        }
        if (!model_path) {
            throw new Error('Text-to-speech is not available: no Piper voice model is configured. Set "piper_model" in the server config.');
        }
        if (!fs.existsSync(model_path)) {
            throw new Error(`Text-to-speech is not available: Piper voice model not found at ${model_path}.`);
        }

        // Read sample rate from the model's sidecar JSON — different models vary (16000 or 22050 Hz).
        // Mismatched rate causes wrong playback pitch.
        let sample_rate = 22050;
        try {
            const meta = JSON.parse(fs.readFileSync(`${model_path}.json`, 'utf8'));
            sample_rate = meta?.audio?.sample_rate ?? 22050;
        } catch { /* fall back to 22050 */ }

        const self = this;
        return new Promise((resolve, reject) => {
            const piper = spawn(this._PIPER_BIN, [
                '--model', model_path,
                '--output_raw',
            ]);

            // Stream chunks from piper are not sample-aligned: an odd-length
            // chunk would shift every later sample by one byte (loud static).
            // Carry the odd byte into the next chunk so gain always sees whole
            // 16-bit samples.
            let carry = null;
            const gainTransform = new Transform({
                transform(chunk, _enc, cb) {
                    if (carry) {
                        chunk = Buffer.concat([carry, chunk]);
                        carry = null;
                    }
                    if (chunk.length % 2 !== 0) {
                        carry = Buffer.from(chunk.subarray(chunk.length - 1));
                        chunk = chunk.subarray(0, chunk.length - 1);
                    }
                    cb(null, self._applyGain(chunk, volume));
                },
                flush(cb) {
                    cb(null, carry ?? undefined);   // trailing odd byte (malformed stream) — pass through
                },
            });

            const aplay = spawn('aplay', [
                '-q', '-f', 'S16_LE', '-r', String(sample_rate), '-c', '1',
                ...(alsa_device ? ['-D', this._resolveDevice(alsa_device)] : []),
            ]);
            if (Queued_) Queued_.Proc_ = aplay;

            // The pad goes in before piper is piped through, so the device has
            // spent its wake-up latency on silence by the time the first
            // syllable arrives. Piper's output is always S16_LE mono.
            this._padSilence(aplay, { sample_rate, channels: 1, bit_depth: 16 },
                start_silence_ms);

            piper.stdout.pipe(gainTransform).pipe(aplay.stdin);

            piper.stdin.write(text);
            piper.stdin.end();

            let piper_error = '';
            let aplay_error = '';

            piper.stderr.on('data', chunk => { piper_error += chunk.toString(); });
            aplay.stderr.on('data', chunk => { aplay_error += chunk.toString(); });

            piper.on('error', reject);
            aplay.on('error', reject);
            aplay.stdin.on('error', () => {}); // suppress EPIPE if piper exits early

            aplay.on('close', code => {
                if (Queued_) Queued_.Proc_ = null;
                if (!_isClean(code)) {
                    reject(new Error(`aplay exited ${code}: ${aplay_error.trim()}`));
                } else {
                    resolve();
                }
            });

            piper.on('close', code => {
                if (code !== 0) {
                    log(this.App, 'WARN', 'AudioPlayer',
                        `piper exited ${code}: ${piper_error.trim()}`);
                }
            });
        });
    }

    /**
     * Scale 16-bit PCM by volume (0–100). Returns the gained buffer — callers
     * must use the return value: pooled stream buffers can sit at an odd
     * byteOffset, where an in-place Int16Array view would throw, so those are
     * copied to an aligned buffer first.
     */
    _applyGain(buffer, volume) {
        const gain = Math.max(0, Math.min(100, volume ?? 80)) / 100;
        if (gain === 1.0) return buffer;
        const buf     = buffer.byteOffset % 2 === 0 ? buffer : Buffer.from(buffer);
        const samples = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
        for (let i = 0; i < samples.length; i++) {
            samples[i] = Math.round(Math.max(-32768, Math.min(32767, samples[i] * gain)));
        }
        return buf;
    }

    // Upgrade hw:N,M → plughw:N,M so ALSA's plug layer handles format/rate
    // conversion. Required for HDMI and other strict hardware interfaces.
    _resolveDevice(alsa_device) {
        if (!alsa_device) return null;
        return alsa_device.startsWith('hw:') ? `plughw:${alsa_device.slice(3)}` : alsa_device;
    }
}
