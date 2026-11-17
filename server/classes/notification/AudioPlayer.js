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

import { spawn, exec, execFile } from 'child_process';
import { promisify }   from 'util';
import fs              from 'fs';
import path            from 'path';
import { log }         from '../../../shared/Utils.js';
import { LEVEL }       from '../../../shared/Severity.js';
import { playPlan, loopCount, preempts, parseAplayOutputs, leadInSpec, leadInSample,
         cardOfDevice, outputLevelControls, isOutputDevice } from '../../../shared/Audio.js';
import { unitProperty } from '../host/Systemd.js';

const execAsync     = promisify(exec);
const execFileAsync = promisify(execFile);

// How long to wait for the speech service to return one utterance.
const _SYNTH_TIMEOUT_MS = 20000;

// The unit setup-tts.sh installs, and how long the readiness probe may take.
// /info is a local loopback read that synthesizes nothing, so a second is
// generous; the health poll must not be held open by a wedged service.
const _SPEECH_SERVICE    = 'piper-tts.service';
const _SPEECH_PROBE_MS   = 1500;

// ⚠ HOW DEEP ONE OUTPUT'S QUEUE MAY GET. A speaker plays in real time and
// nothing upstream waits for it: LocalAdapter.sendClusterCommand fires play() and
// returns on the spot, so the adapter acks immediately and neither the
// per-cluster in-flight guard nor the routine re-entrancy guard applies. A
// flapping sensor driving a "Play chime" routine therefore enqueued faster than
// a chime drains, without bound — an array that only grows, and a speaker
// working through a backlog of announcements that stopped being true hours ago.
// A sound nobody will hear for an hour is not worth the memory OR the airtime,
// so the OLDEST waiting job is dropped rather than the newest: what a house
// wants from a saturated annunciator is the most recent news.
const _MAX_QUEUE = 32;

// More output-level controls than this and the card is a mixing interface
// (a Scarlett reports 150+ routing crosspoints), not a speaker. A USB speaker
// has one, a headset two, a DAC HAT three.
const _MAX_LEVEL_CONTROLS = 4;
const _MIXER_TIMEOUT_MS   = 2000;

// How far past a sound's own length aplay may run before it is killed as stuck,
// and how long a SIGTERM gets before SIGKILL. See _spawnAplay.
const _APLAY_GRACE_MS = 15000;
const _APLAY_KILL_MS  = 2000;

// aplay exits non-zero on a real failure. A process we killed ourselves exits
// with a null code and a signal instead — that is a successful stop, not an
// error, and must never surface as one.
function _isClean(code) {
    return code === 0 || code === null;
}

export class AudioPlayer {
    constructor(App) {
        this.App = App;

        // The local Piper speech service (piper-tts.service). ★ A URL, not a
        // binary path, and that is the whole point: loading a voice costs ~0.9s
        // and inference only ~0.5s, so a process spawned per utterance pays the
        // expensive half every time. Measured on a Pi 5, one sentence took
        // ~1.5s through the old spawn-per-utterance binary and ~0.48s through a
        // resident service — see OPTIONAL-FEATURES.md.
        this._PIPER_URL = (this.App.config?.piper_url || 'http://127.0.0.1:5000').replace(/\/+$/, '');

        // output key -> { Playing_, queue: [Job_] }. The key is the resolved
        // ALSA device, or '' for "whatever the system default is" — two payloads
        // that name no device are contending for the same speaker and must share
        // one queue, or they would collide exactly as before.
        this._Outputs = new Map();

        // Last known readiness of the speech service. FOUR states, and the
        // fourth is what makes the gate safe: `undefined` is NEVER PROBED, which
        // reads as available, while `null` is a host that has no speech service
        // installed. Collapsing those two would skip every spoken line in the
        // window before the first health poll lands. true = answering,
        // false = installed but silent.
        //
        // Written only by probeSpeech; read on the hot path by speechInstalled,
        // so an announcement never pays for a round-trip.
        this._speech = undefined;

        // alsa_device strings whose hardware level could not be set, already
        // logged. Every play retries, so this keeps a fault to one line.
        this._LEVEL_REPORTED = new Set();
    }

    // ========================================================================
    // THE HOST'S OUTPUTS
    // ========================================================================

    /**
     * Every playback device ALSA currently reports.
     *
     * This object owns the host's sound hardware, so it is also the one that
     * answers what hardware there IS. Two callers ask: the System Settings picker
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
    // THE SPEECH SERVICE
    // ========================================================================

    /**
     * Is the local speech service set up, and is it answering?
     *
     * @returns {Promise<boolean|null>} true = answering, false = installed but
     *          not answering, null = not set up on this host.
     *
     * ★★ /info FIRST, THE UNIT ONLY TO EXPLAIN A SILENCE. A service that answers
     * is up, however it was installed — which keeps a hand-rolled deployment
     * working. The unit is consulted ONLY when nothing answered, and only to
     * tell the two silences apart:
     *
     *   never installed  → null → the Monitor's grey `not_configured`. TTS is an
     *                      optional operator install, and a fresh box that never
     *                      ran setup-tts.sh is complete, not broken.
     *   installed, dead  → false → red. This box HAD speech and lost it.
     *
     * ⚠ THAT SPLIT IS THE WHOLE POINT, AND `piper_model` CANNOT MAKE IT.
     * config.example.json ships a piper_model path on EVERY install, so reading
     * the config would paint a fresh box red for a service nobody asked for —
     * the same shape as the border-router bug, where `systemctl is-active`
     * answered "inactive" for a unit that was never installed. LoadState is the
     * fix that one landed on, and it is the fix here.
     *
     * ⚠ AN UNREADABLE UNIT READS AS NOT-INSTALLED. unitProperty answers null for
     * no systemctl, no such unit and a timeout alike. Grey is the safe reading of
     * all three: it alerts nobody and states no fault we cannot substantiate.
     */
    async probeSpeech() {
        let answering = false;
        try {
            const Res_ = await fetch(`${this._PIPER_URL}/info`, {
                signal: AbortSignal.timeout(_SPEECH_PROBE_MS),
            });
            answering = Res_.ok;
        } catch { /* nothing listening, or it did not answer in time */ }

        if (answering) { this._speech = true; return true; }

        const load = (await unitProperty(_SPEECH_SERVICE, 'LoadState'))?.trim();
        const installed = load === 'loaded';
        this._speech = installed ? false : null;
        return this._speech;
    }

    /**
     * Does this host HAVE a speech service at all?
     *
     * ★★ "INSTALLED", NOT "WORKING", AND THE DIFFERENCE DECIDES WHICH PATH A
     * SPOKEN LINE TAKES. It answered "working" at first, which collapsed two
     * states that need opposite handling and produced a wrong sentence for one
     * of them:
     *
     *   never installed (null)    → the step SKIPS. Optional software nobody
     *                               asked for is not a failure, and "Text-to-
     *                               speech is not set up on this server" is true.
     *   installed, silent (false) → the step must ATTEMPT and FAIL. It IS set
     *                               up, so saying otherwise sends the user to
     *                               install what they already have — and the
     *                               failure is a real one that deserves the
     *                               System Fault a dead speaker gets.
     *
     * ⚠ Gating the skip on "working" also made the crash case unreachable from
     * Local's playback fault: skipped upstream, it never got as far as the Play
     * that raises it. So a crashed speech service went quiet while a crashed
     * SPEAKER raised a fault — asymmetric, and backwards.
     *
     * This mirrors email exactly: channelUnavailable('email') asks whether a
     * transporter was ever BUILT, and emailHealthy() answers separately for
     * whether sends are landing. Two questions, two answers.
     *
     * ⚠ FAILS OPEN — `undefined` (never probed) reads as installed, so the
     * window before the first health poll behaves as it always did rather than
     * silently skipping every spoken line.
     */
    speechInstalled() {
        return this._speech !== null;
    }

    /**
     * Is the speech service ANSWERING? The display question, and deliberately
     * not the one above.
     *
     * ⚠⚠ THESE TWO MUST NOT BE COLLAPSED — they were, once, and the bug is
     * written on speechInstalled. They differ for exactly one state (`false`:
     * installed and silent) and that state is the whole point: the EXECUTOR
     * must attempt it, so it fails loudly and raises a fault, while a person
     * BUILDING a routine wants to be told plainly that it will not work right
     * now. Dispatch and display are different questions about the same fact.
     *
     * ⚠ `undefined` (never probed) reads as working, for the same fail-open
     * reason — an editor must not accuse a service the health poll has not
     * reached yet.
     */
    speechWorking() {
        return this._speech !== false && this._speech !== null;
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

        // Over the cap: shed from the FRONT (oldest still-waiting job). Each
        // dropped job is resolved, not rejected — a caller parked on `done` is
        // waiting for "this finished sounding", and a stop is already reported
        // that way, so a drop must not surface to a routine as an error.
        let dropped = 0;
        while (Output_.queue.length > _MAX_QUEUE) {
            const Dropped_ = Output_.queue.shift();
            Dropped_.cancelled = true;
            Dropped_.resolve();
            dropped++;
        }
        if (dropped > 0) {
            log(this.App, 'WARN', 'AudioPlayer',
                `Queue on ${key || 'default'} is at its ${_MAX_QUEUE}-job cap — ` +
                `dropped ${dropped} of the oldest waiting sound(s)`);
        }
        // ⚠ START A DRAIN ON `draining`, NOT ON `Playing_`. stop() clears
        // Playing_ the moment it is asked to, so that isSounding() is honest
        // immediately — but the loop that owns the aplay process is still
        // unwinding at that point. Starting a second loop off an empty Playing_
        // would put two of them on one queue and two aplay processes on one
        // sound device, which is the exact collision this queue exists to stop.
        if (!Output_.draining) this._drain(key).catch(err =>
            log(this.App, 'ERROR', 'AudioPlayer', `Queue drain failed`, err));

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
        // ⚠ RESOLVED HERE, because nothing else ever will: the drain loop only
        // resolves a job it shifts off the queue, and this empties the queue
        // under it. A caller parked on `done` — a routine's Play step queued
        // behind a siren that Silence stopped — waited forever, and its routine
        // answered "already running" to every run after it until a restart.
        for (const Queued_ of Output_.queue) { Queued_.cancelled = true; Queued_.resolve(); }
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
        const Stream_  = await this._spawnAplay(Wav_, Job_.alsa_device, Job_.start_silence_ms, plays);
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
    async _spawnAplay(Wav_, alsa_device, start_silence_ms = 0, plays = 1) {
        // ★ THE ONE PLACE A DEVICE NAME REACHES A PROCESS, so the one place it
        // is checked: a name that is not an output's address can make aplay
        // write a file or run a command. See isOutputDevice.
        if (alsa_device && !isOutputDevice(alsa_device)) {
            throw new Error(`"${alsa_device}" is not a sound output`);
        }
        await this._fullHardwareLevel(alsa_device);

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

        this._padLeadIn(Proc_, {
            sample_rate: Wav_.sampleRate,
            channels:    Wav_.channels,
            bit_depth:   Wav_.bitDepth,
        }, start_silence_ms);

        // ★★ A TIME LIMIT, BECAUSE NOTHING ELSE BOUNDS THIS PROCESS. A wedged
        // sound device leaves aplay running forever: `close` never fires, the
        // writer's drain never arrives, and the output's whole queue — every
        // later sound, and every routine step waiting on one — waits with it.
        // The sound's length is known, so anything well past it is stuck, not
        // slow. Killed, it is REPORTED as a failure (never as a clean stop), so
        // the speaker raises its fault instead of the house going quiet.
        const limit_ms = plays * this._clipMs(Wav_) + start_silence_ms + _APLAY_GRACE_MS;
        let timed_out = false;
        const Watchdog_ = setTimeout(() => {
            timed_out = true;
            log(this.App, 'WARN', 'AudioPlayer',
                `aplay on ${alsa_device || 'default'} ran ${Math.round(limit_ms / 1000)}s ` +
                `past a sound that long — killing it`);
            Proc_.kill('SIGTERM');
            setTimeout(() => { if (!closed) Proc_.kill('SIGKILL'); }, _APLAY_KILL_MS).unref?.();
        }, limit_ms);
        Watchdog_.unref?.();

        let closed = false;
        const done = new Promise((resolve, reject) => {
            Proc_.on('error', err => { closed = true; clearTimeout(Watchdog_); reject(err); });
            Proc_.on('close', code => {
                closed = true;
                clearTimeout(Watchdog_);
                if (timed_out) reject(new Error(
                    `the sound device did not finish playing within ${Math.round(limit_ms / 1000)}s`));
                else if (_isClean(code)) resolve();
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
     * Write an output's lead-in into a freshly spawned aplay.
     *
     * ★ EVERY PATH THAT OPENS A SOUND DEVICE COMES THROUGH HERE. The pad used to
     * live inside playTts alone, so speech was protected and a chime was not:
     * the first half-second of the first WAV after an idle output was clipped on
     * HDMI *and* on USB, while the identical `start_silence_ms` the config had
     * already been carrying all the way down onto every Job_ was dropped on the
     * floor by the file path. One rule, one place, both spawn sites.
     *
     * ★★ WHAT IT WRITES IS A TONE, NOT SILENCE — see leadInSpec for the measured
     * reason. Silence here does not wake an amplifier that has auto-standby, and
     * that is the whole bug this pad exists to fix.
     *
     * Unbuffered on purpose — this is a few tens of KB going into a device that
     * has not started consuming yet, and it must be in the pipe BEFORE the first
     * real sample, which is what the backpressure-aware writer cannot promise.
     */
    _padLeadIn(Proc_, Fmt_, start_silence_ms) {
        const Spec_ = leadInSpec({ ...Fmt_, ms: start_silence_ms });
        if (Spec_.bytes > 0) Proc_.stdin.write(this._renderLeadIn(Spec_));
    }

    /**
     * Render a lead-in spec into PCM in the clip's own format.
     *
     * ⚠ THE BUFFER STARTS AS SILENCE AND STAYS THAT WAY FOR A WIDTH WE CANNOT
     * WRITE. A bit depth this does not know would otherwise be filled with
     * samples laid out for a different width — full-scale noise in front of
     * every announcement, which is far worse than the clipped syllable the pad
     * exists to prevent. Falling back to silence only loses the fix.
     */
    _renderLeadIn(Spec_) {
        const width = Math.ceil(Spec_.bit_depth / 8);
        // WAV 8-bit PCM is UNSIGNED, so its silence is the midpoint 0x80; a zero
        // fill there is full-scale negative and the pad becomes a click.
        const buf = Buffer.alloc(Spec_.bytes, Spec_.bit_depth === 8 ? 0x80 : 0x00);

        let offset = 0;
        for (let i = 0; i < Spec_.frames; i++) {
            const level = leadInSample(i, Spec_);
            // The same value into every channel — this is a mono wake-up, and a
            // phase difference between channels is what a stereo amp can cancel.
            for (let c = 0; c < Spec_.channels; c++) {
                this._writeSample(buf, offset, level, Spec_.bit_depth);
                offset += width;
            }
        }
        return buf;
    }

    /** One sample at one offset, in whichever width the clip uses. */
    _writeSample(buf, offset, level, bit_depth) {
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        switch (bit_depth) {
            case 8:
                buf.writeUInt8(clamp(Math.round(128 + level * 127), 0, 255), offset);
                break;
            case 16:
                buf.writeInt16LE(clamp(Math.round(level * 32767), -32768, 32767), offset);
                break;
            case 24: {
                const n = clamp(Math.round(level * 8388607), -8388608, 8388607);
                buf.writeUIntLE(n < 0 ? n + 0x1000000 : n, offset, 3);
                break;
            }
            case 32:
                buf.writeInt32LE(clamp(Math.round(level * 2147483647), -2147483648, 2147483647), offset);
                break;
            // default: leave the silent fill in place.
        }
    }

    /** How long a parsed clip runs, in ms — bytes over the byte rate. */
    _clipMs(Wav_) {
        const byte_rate = Wav_.sampleRate * Wav_.channels * (Wav_.bitDepth / 8);
        return byte_rate > 0 ? (Wav_.pcm.length / byte_rate) * 1000 : 0;
    }

    /** Read a WAV file into { channels, sampleRate, bitDepth, pcm }. */
    async _readWav(file_path) {
        return this._parseWav(await fs.promises.readFile(file_path), file_path);
    }

    /**
     * Parse WAV bytes into { channels, sampleRate, bitDepth, pcm }.
     * Walks the RIFF chunk list rather than assuming a canonical 44-byte header —
     * editor-exported WAVs often carry LIST/fact chunks before the data chunk.
     *
     * ★ Takes BYTES, not a path, because speech arrives over a socket and a
     * sound effect arrives from disk, and everything after this point is
     * identical for both. The header is also where the sample rate comes from,
     * which is why neither caller has to know what rate a voice was trained at.
     */
    _parseWav(wav, source) {
        if (wav.length < 12
            || wav.toString('ascii', 0, 4) !== 'RIFF'
            || wav.toString('ascii', 8, 12) !== 'WAVE') {
            throw new Error(`Not a WAV file: ${source}`);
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
            throw new Error(`WAV missing fmt/data chunk: ${source}`);
        }
        return { channels, sampleRate, bitDepth, pcm };
    }

    /**
     * Play a WAV file via aplay, reading format from the header and applying JS gain.
     * Unqueued single shot — the behaviour Notification has always had.
     */
    async playFile(file_path, volume, alsa_device = null, start_silence_ms = 0, Queued_ = null) {
        return await this._playWav(await this._readWav(file_path),
            volume, alsa_device, start_silence_ms, Queued_);
    }

    /**
     * Send one parsed clip to an ALSA device at the requested volume.
     *
     * The single place a clip becomes sound, whether it came off the disk or out
     * of the speech service. Gain is applied to 16-bit PCM only; anything else
     * goes through untouched rather than being corrupted by an Int16 view.
     */
    async _playWav(Wav_, volume, alsa_device, start_silence_ms, Queued_) {
        const Stream_ = await this._spawnAplay(Wav_, alsa_device, start_silence_ms);
        if (Queued_) Queued_.Proc_ = Stream_.Proc_;
        await Stream_.write(Wav_.bitDepth === 16 ? this._applyGain(Wav_.pcm, volume) : Wav_.pcm);
        Stream_.end();
        return await Stream_.done;
    }

    /**
     * Speak text through the local Piper service and play the result.
     *
     * ⚠ TTS IS AN OPTIONAL OPERATOR INSTALL, so every way it can be absent has
     * to arrive as a sentence a person can act on: no voice chosen, service not
     * installed, service not running. This was a spawned binary once, where
     * absence surfaced as a raw "spawn /usr/local/bin/piper ENOENT" — the
     * failure modes moved with the transport, that requirement did not.
     */
    async playTts(text, volume, alsa_device = null, piper_model = null, start_silence_ms = 0, Queued_ = null) {
        const Wav_ = this._parseWav(
            await this._synthesize(text, piper_model || this.App.config?.piper_model),
            'the speech service');
        return await this._playWav(Wav_, volume, alsa_device, start_silence_ms, Queued_);
    }

    /**
     * Ask the speech service for one utterance, as WAV bytes.
     *
     * ★ THE VOICE GOES ON THE WIRE AS A NAME, NOT A PATH. `piper_model` is an
     * absolute .onnx path because that is what the config and the voice picker
     * have always held, but the service resolves voices by name against its own
     * --data-dir. That indirection is what lets the voice be changed in System
     * Settings and take effect on the next sentence: the service lazily loads and
     * caches whatever name it is asked for, so nothing has to be restarted.
     */
    async _synthesize(text, model_path) {
        if (!model_path) {
            throw new Error('Text-to-speech is not available: no Piper voice model is configured. Set "piper_model" in the server config.');
        }

        const voice = path.basename(model_path).replace(/\.onnx$/, '');

        // ⚠ A voice outside the service's --data-dir cannot be resolved by name,
        // and the service answers an unknown name with its DEFAULT voice rather
        // than an error — so the only symptom would be speech in the wrong voice.
        // The picker only offers voices from this directory; a hand-edited config
        // can still point elsewhere.
        const voices_dir = this.App.config?.piper_voices_dir;
        if (voices_dir && path.resolve(path.dirname(model_path)) !== path.resolve(voices_dir)) {
            log(this.App, 'WARN', 'AudioPlayer',
                `Voice "${voice}" is not in piper_voices_dir (${voices_dir}); the speech service resolves voices by name from that directory and will fall back to its default voice.`);
        }

        let Res_;
        try {
            Res_ = await fetch(`${this._PIPER_URL}/synthesize`, {
                method:  'POST',
                headers: { 'Content-Type': 'application/json' },
                body:    JSON.stringify({ text, voice }),
                // A wedged service must never hold an announcement open forever.
                // Generous beside the ~0.5s a sentence costs, and beside the few
                // seconds a voice it has not been asked for before takes to load.
                signal:  AbortSignal.timeout(_SYNTH_TIMEOUT_MS),
            });
        }
        catch (err) {
            // Nothing listening is the ordinary "not set up" case rather than a
            // fault — TTS is optional and its unit is installed by hand.
            const why = err?.name === 'TimeoutError'
                ? `the speech service did not answer within ${_SYNTH_TIMEOUT_MS / 1000}s`
                : `nothing is listening at ${this._PIPER_URL} (is piper-tts.service running?)`;
            throw new Error(`Text-to-speech is not available: ${why}. See OPTIONAL-FEATURES.md for how to set up TTS.`);
        }

        if (!Res_.ok) {
            throw new Error(`Text-to-speech failed: the speech service returned ${Res_.status} for voice "${voice}".`);
        }
        return Buffer.from(await Res_.arrayBuffer());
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

    /**
     * Put an output's hardware level at 0 dB, so `volume` is its only knob.
     *
     * ★★ TWO KNOBS, AND USERS ONLY EVER SAW ONE. _applyGain can only turn a
     * clip DOWN from wherever the card's own mixer sits, and that mixer is
     * whatever the Pi last stored for the card — or the driver's default for a
     * card it has never seen. A USB speaker moved between Pis came up at
     * -23 dB on the new one, so "volume 100" played 15 dB quieter there, and
     * nothing in the app could say why.
     *
     * Run before EVERY play rather than at boot or when a speaker is added:
     * a speaker re-plugged while running comes back at the Pi's stored level,
     * and one amixer call per play is cheap next to the sound itself.
     *
     * 0 dB, not 100%: amixer clamps 0dB to the control's top when that top is
     * below it, and a card whose top is a BOOST (+6 dB) is not driven into
     * clipping. Mute switches are left alone — this owns loudness, not whether
     * someone silenced the card on purpose.
     *
     * ⚠ NEVER FAILS THE PLAY. An unset level is a quieter sound, not no sound.
     */
    async _fullHardwareLevel(alsa_device) {
        const card = cardOfDevice(alsa_device);
        if (card === null) return;   // system default / asound.conf PCM — no card we can see
        const report = (why) => {
            if (this._LEVEL_REPORTED.has(alsa_device)) return;
            this._LEVEL_REPORTED.add(alsa_device);
            log(this.App, 'WARN', 'AudioPlayer',
                `Hardware volume of ${alsa_device} left as it is: ${why}`);
        };
        try {
            const { stdout } = await execFileAsync('amixer', ['-c', card, 'scontents'],
                { timeout: _MIXER_TIMEOUT_MS });
            const controls = outputLevelControls(stdout);
            if (controls.length > _MAX_LEVEL_CONTROLS) {
                report(`it has ${controls.length} output level controls, which is a mixing interface, not a speaker`);
                return;
            }
            for (const name of controls) {
                await execFileAsync('amixer', ['-q', '-c', card, 'sset', name, '0dB'],
                    { timeout: _MIXER_TIMEOUT_MS });
            }
        } catch (err) {
            report(err.message.split('\n')[0]);
        }
    }

    // Upgrade hw:N,M → plughw:N,M so ALSA's plug layer handles format/rate
    // conversion. Required for HDMI and other strict hardware interfaces.
    _resolveDevice(alsa_device) {
        if (!alsa_device) return null;
        return alsa_device.startsWith('hw:') ? `plughw:${alsa_device.slice(3)}` : alsa_device;
    }
}
