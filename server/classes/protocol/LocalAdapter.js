// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// LOCAL PROTOCOL ADAPTER
// ============================================================================
// The machine the server runs on, presented as a protocol like any other:
// one fabric, one node (this box), and one endpoint per configured audio
// device. Those endpoints are ANNUNCIATORS — services a routine can command to
// make a noise, exactly like the YoLink siren beside them.
//
// ★ WHY A PROTOCOL ADAPTER FOR A LOCAL SPEAKER. Because then it is not a
// special case anywhere else. Groups, watches, routines, modes, schedules, the
// override timer, the disabled inventory and the service cards all work on it
// unchanged — a group holding the siren and this speaker sounds both from one
// action, and migrating off a cloud siren later becomes deleting a device
// rather than rewriting routines. The alternative, a bespoke "play a sound"
// action, would have re-implemented every one of those.
//
// ★ AND WHY IT MATTERS THAT IT IS LOCAL. Every YoLink device is cloud-bound: a
// cut fiber silences the siren and blinds every sensor in the same instant.
// Matter/Thread and this server are local, so this speaker is the only output
// left that the server can still decide to sound. It is not a weaker copy of the
// hardware siren — it is the one that survives.
//
// UNLIKE EVERY OTHER ADAPTER, there is nothing to connect to, nothing to
// commission, and nothing that can be unreachable while this code is running:
// the "device" is the process. connect() therefore always succeeds and
// pingNode() is true by construction. What CAN be absent is an audio device, and
// that is handled by having no endpoints at all rather than by a node that
// claims outputs it does not have.
//
// This file owns no audio code. Playback, queueing and cancellation belong to
// App.Notification.Audio (AudioPlayer), which the alert path uses too — one
// player owns the hardware, and two callers cannot each own an aplay process.
// ============================================================================

import { ProtocolAdapter } from './ProtocolAdapter.js';
import { log }             from '../../../shared/Utils.js';
import { buildId, parseId } from '../../../shared/cid.js';
import { outputEndpointId, outputId, outputName, isLocalOutput, defaultOutput, nameOutputCards,
         playParts, playCount } from '../../../shared/Audio.js';
import { NAME as BRAND }  from '../../../shared/Brand.js';
import { Fabric }          from '../domain/Fabric.js';

export class LocalAdapter extends ProtocolAdapter {
    // There is exactly one host per install and its database is its own, so
    // these are constants rather than discovered identity. They are also the
    // most stable thing available: a hostname or a machine-id would change on a
    // rename or a reimage and orphan every cid built from it.
    static FABRIC_ID = 'host';
    static NODE_ID   = 'server';

    // "No sound at all" — what an unticked Sound toggle sends. The EMPTY STRING rather than
    // a word, so it needs no special case anywhere downstream: playParts already
    // reads an empty sound as "no sound", `_resolveSound` never sees it, and a
    // stored '' round-trips through JSON params like any other value. A sentinel
    // such as 'none' would be a filename the sounds directory could one day
    // actually contain.
    static SOUND_NONE = '';

    static ANNUNCIATOR_TYPE_ID = 61009;
    static ONOFF_CLUSTER_ID    = 6;
    static ONOFF_ATTRIBUTE_ID  = 0;

    constructor(app, config = {}) {
        super();
        this.app      = app;
        this.protocol = 'Local';

        this._onConnected = config.onConnected || null;
        this.Fabric       = null;

        // endpoint_id -> { output_id, alsa_device, name, piper_model,
        //                  start_silence_ms }. Rebuilt on every connect from
        //                  config.audio_devices — the config is the truth.
        this._OUTPUTS = new Map();

        // endpoint_id -> promise for the play that owns this output, settled
        // when it has finished sounding (or been stopped). What whenSilent
        // hands to a routine so its next step follows the sound. Only the
        // LATEST play is kept: they queue in the player, so the last one queued
        // is the one that finishes last.
        this._SOUNDING = new Map();

        // The alsa_device strings ALSA currently reports, or null for "never
        // probed". ★ null and empty-set are different answers and must stay
        // that way: null means every output is presumed present, an empty set
        // would mean every one of them is gone.
        this._PRESENT = null;
    }

    // ========================================================================
    // LIFECYCLE
    // ========================================================================

    async connect() {
        this._disconnecting = 0;

        this._loadOutputs();

        this.Fabric = new Fabric({
            fabric_cid: buildId(this.protocol, LocalAdapter.FABRIC_ID),
            protocol:   this.protocol,
            fabric_id:  LocalAdapter.FABRIC_ID,
        });
        log(this.app, 'INFO', 'LocalAdapter.connect',
            `Fabric CID: ${this.Fabric.fabric_cid} — ${this._OUTPUTS.size} audio output(s)`);

        // Before the first play: an address saved by number may name another card now.
        await this.refreshEndpointAvailability();

        if (this._onConnected) await this._onConnected();
        return this.Fabric.fabric_cid;
    }

    async disconnect() {
        this._disconnecting = 1;
        // Leaving a siren running after shutdown would be the worst possible
        // way to fail: nothing left alive to stop it.
        for (const Output_ of this._OUTPUTS.values()) {
            this.app.Notification?.Audio?.stop(Output_.alsa_device);
        }
    }

    /** The host is this process. If this returns, it is connected. */
    isConnected() {
        return true;
    }

    /**
     * Read config.audio_devices into the endpoint map.
     *
     * ⚠ endpoint_id COMES FROM THE OUTPUT'S ID, NOT ITS POSITION. See
     * outputEndpointId — numbering by position means deleting one entry
     * renumbers the rest, and every stored cid then names a different speaker.
     *
     * A collision is refused rather than resolved: two outputs sharing one
     * endpoint would silently merge into one service, and a user would have a
     * speaker that simply never sounds with no error anywhere.
     */
    _loadOutputs() {
        this._OUTPUTS.clear();
        const Devices_ = this.app.config?.audio_devices ?? [];

        for (const Device_ of Devices_) {
            // One this adapter cannot sound gets no service rather than a
            // service that always fails.
            if (!isLocalOutput(Device_)) {
                if (outputId(Device_) === null)
                    log(this.app, 'WARN', 'LocalAdapter.outputs', 'Audio device with no id — skipped');
                continue;
            }
            const output_id  = outputId(Device_);
            const endpoint_id = outputEndpointId(output_id);
            if (this._OUTPUTS.has(endpoint_id)) {
                log(this.app, 'ERROR', 'LocalAdapter.outputs',
                    `Audio device "${output_id}" collides with "${this._OUTPUTS.get(endpoint_id).output_id}" `
                    + `on endpoint ${endpoint_id} — skipped. Change one of their ids in config.json.`);
                continue;
            }
            this._OUTPUTS.set(endpoint_id, {
                output_id,
                alsa_device:      Device_.alsa_device ?? null,
                name:             outputName(Device_),
                piper_model:      Device_.piper_model ?? null,
                start_silence_ms: Device_.start_silence_ms ?? 0,
            });
        }
    }

    // The list is built from config.audio_devices, so leaving the node out means
    // the last speaker was removed there — never that it could not be reached.
    get lists_every_node() {
        return true;
    }

    // The node is this machine.
    connectionOf() {
        return 'built_in';
    }

    // ========================================================================
    // SYNC INTERFACE
    // ========================================================================

    /**
     * One node — this machine — or none at all.
     *
     * ⚠ NO AUDIO DEVICE MEANS NO NODE. A headless box with nothing plugged in
     * would otherwise show a device whose services cannot make a sound, which is
     * worse than showing nothing: a user would put it in their intruder routine
     * and believe in it. Silence has to look like absence, not like readiness.
     */
    async getNodeList() {
        this._loadOutputs();
        if (this._OUTPUTS.size === 0) {
            log(this.app, 'INFO', 'LocalAdapter.getNodeList',
                'No audio devices configured — this host exposes no services');
            return [];
        }
        return [this._buildNodeInfo()];
    }

    async getNodeInfo(node_id) {
        if (String(node_id) !== LocalAdapter.NODE_ID) return null;
        this._loadOutputs();
        return this._OUTPUTS.size === 0 ? null : this._buildNodeInfo();
    }

    async getEndpointList(node_id) {
        if (String(node_id) !== LocalAdapter.NODE_ID) return [];
        return [...this._OUTPUTS.keys()].map(endpoint_id => ({
            endpoint_id,
            endpoint_type_id:       LocalAdapter.ANNUNCIATOR_TYPE_ID,
            endpoint_type_revision: 1,
        }));
    }

    async getClusterList(node_id, endpoint_id) {
        const Output_ = this._output(node_id, endpoint_id);
        if (!Output_) return [];
        return [{
            cluster_id: LocalAdapter.ONOFF_CLUSTER_ID,
            revision:   1,
            is_server:  1,
            attributes: new Map([[LocalAdapter.ONOFF_ATTRIBUTE_ID, this._isSounding(Output_)]]),
        }];
    }

    // ========================================================================
    // RUNTIME INTERFACE
    // ========================================================================

    /**
     * The name the user typed for this speaker on the audio device card.
     *
     * Two outputs on one machine are both an Annunciator in the same (absent)
     * location, so without this they differ only by an ordinal the label
     * resolver derives from their cids — "Annunciator 1" and "Annunciator 2",
     * where 1 and 2 come from a hash and mean nothing to the person who plugged
     * the speakers in. They already named both in config; this is that name,
     * read live, never copied into device_service.name (which is theirs to set).
     */
    getServiceName(endpoint_cid) {
        const { node_id, endpoint_id } = parseId(endpoint_cid);
        return this._output(node_id, endpoint_id)?.name ?? null;
    }

    /**
     * The on/off cluster of the annunciator that sounds a configured output, or
     * null when this host has no such output.
     *
     * The alert path asks this rather than composing the cid itself: an output
     * id is what an alert action already stores, and how that becomes a service
     * is this adapter's arithmetic (see outputEndpointId), not something the
     * notification layer should hold a second copy of.
     */
    annunciatorClusterCid(output_id) {
        const endpoint_id = outputEndpointId(output_id);
        if (!this.Fabric || !this._OUTPUTS.has(endpoint_id)) return null;
        return buildId(this.Fabric.fabric_cid, LocalAdapter.NODE_ID, endpoint_id, LocalAdapter.ONOFF_CLUSTER_ID);
    }

    /** The same, for the server's default speaker — see defaultOutput. */
    defaultAnnunciatorCid() {
        const Default_ = defaultOutput(this.app.config?.audio_devices, this.app.config?.default_audio_device);
        return Default_ ? this.annunciatorClusterCid(outputId(Default_)) : null;
    }

    /**
     * Toggle resolves to a concrete On/Off up front, so the write confirmation
     * tracks the command that actually happens rather than an inversion nothing
     * can perform. Same reasoning as the YoLink adapter's.
     */
    resolveCommand(cluster_cid, command_name, value = null, initiated_by = null) {
        if (command_name === 'Toggle') {
            const { node_id, endpoint_id } = parseId(cluster_cid);
            const Output_ = this._output(node_id, endpoint_id);
            return {
                cluster_cid,
                command_name: Output_ && this._isSounding(Output_) ? 'Off' : 'On',
                value: null,
            };
        }
        return { cluster_cid, command_name, value };
    }

    /**
     * Off stops. Play sounds. On is an ALIAS for Play, kept but not offered.
     *
     * ★ A NOISEMAKER HAS ONE VERB. On and Play were always the same act here —
     * this method has handled them in one branch since the beginning — so the
     * routine editor was showing two spellings of one command, and the proof was
     * that making Start choose a sound would have made it identical to Play.
     * Migration 2021 suppressed On from every list a person picks from. The row
     * and this branch both stay, because `DeviceService._isServiceOn` resolves
     * the On command BY NAME to learn what "on" means for a cluster, and because
     * a routine authored before that migration may still say it.
     *
     * ⚠ PLAY DOES NOT AWAIT THE SOUND. The command's job is to START it: an
     * alert must be delivered, not held open for the length of a siren, and a
     * card tap must answer the finger that made it. The OnOff attribute reports
     * when it stops.
     *
     * ★ A ROUTINE STEP IS THE ONE CALLER THAT DOES WAIT, and it waits by asking
     * `whenSilent` rather than by this method blocking — see there. The two are
     * separate on purpose: "the sound started" and "the sound ended" are
     * different facts, and only one caller in the system wants the second one.
     */
    async sendClusterCommand(cluster_cid, command_name, value = null) {
        const { node_id, endpoint_id } = parseId(cluster_cid);
        const Output_ = this._output(node_id, endpoint_id);
        if (!Output_) throw new Error(`Local: no audio output at ${cluster_cid}`);

        if (command_name === 'Off') {
            const was = this.app.Notification.Audio.stop(Output_.alsa_device);
            if (was) this._emitSounding(endpoint_id, false);
            return {};
        }

        if (command_name !== 'On' && command_name !== 'Play') {
            throw new Error(`Local: unsupported command ${command_name} on ${cluster_cid}`);
        }

        // On is Play with everything defaulted — one behaviour, two spellings,
        // rather than two that have to be kept in agreement.
        const Args_ = (command_name === 'Play' && value && typeof value === 'object') ? value : {};
        const Jobs_ = this._buildJobs(Output_, Args_);

        // Queued in order on one output, so the words follow the sound rather
        // than talking over it. A Stop discards both; an emergency arriving
        // between them cancels the pending speech along with the sound, which is
        // right — the message belonged to the alert being preempted.
        this._emitSounding(endpoint_id, true);
        const Sounding_ = Promise.all(Jobs_.map(Job_ => this.app.Notification.Audio.play(Job_)))
            .catch(err => {
                log(this.app, 'WARN', 'LocalAdapter.play',
                    `Playback failed on "${Output_.name}": ${err.message}`);
                // ★★ NOTHING ELSE REPORTS THIS, WHICH IS WHY IT IS A FAULT. The
                // command was ACCEPTED — Play does not await the sound (see the
                // note above), so the adapter has already acked, the routine has
                // already logged Completed, and the only evidence that the server
                // stayed silent was this WARN line. A speaker that is merely
                // absent is a different thing and is already announced by the
                // local_audio subsystem; this is one that is present, was told
                // to sound, and could not.
                //
                // ⚠ A STOP IS NOT A FAILURE. AudioPlayer.play RESOLVES when a job
                // is stopped, preempted or shed from a full queue, so none of
                // those arrive here — only a genuine fault does (aplay exited
                // non-zero, an unreadable WAV, the speech service refusing).
                //
                // ⚠ NO TRANSITION TO KEY ON, unlike the email fault, so a
                // flapping sensor driving a chime relies on fireSystem's repeat
                // suppression to collapse it — which it does, because the
                // sentence is identical each time. If that ever stops holding,
                // the answer is an availability state on the output, not a
                // counter here.
                this.app.Notification?.fireFault({
                    category: 'Speaker',
                    message:  `"${Output_.name}" was told to sound and could not: ${err.message}`,
                }).catch(() => { /* best effort — the WARN above is the record */ });
            })
            .finally(() => {
                // ⚠ ONLY THE LATEST PLAY MAY DECLARE THE OUTPUT SILENT. A
                // second Play queues BEHIND this one in the player, so this
                // one finishing says nothing about the speaker: reporting
                // Silent here would show a speaker at rest while it is still
                // talking, and would release a routine waiting on the later
                // sound. The play that finishes last is the one that answers.
                if (this._SOUNDING.get(endpoint_id) !== Sounding_) return;
                this._SOUNDING.delete(endpoint_id);
                this._emitSounding(endpoint_id, false);
            });
        this._SOUNDING.set(endpoint_id, Sounding_);

        return {};
    }

    /**
     * Resolves when this output has finished sounding — see
     * ProtocolAdapter.whenSilent for why only a routine step asks.
     *
     * ⚠ CANNOT HANG. `AudioPlayer.play` resolves when a job finishes OR when it
     * is stopped or preempted, and an output with no play in flight is already
     * silent — so every arm of this settles, including an Off arriving mid-siren
     * (which is the whole point: silencing a shrieking house must also release
     * whatever was waiting for it).
     */
    async whenSilent(cluster_cid) {
        const { node_id, endpoint_id } = parseId(cluster_cid);
        if (!this._output(node_id, endpoint_id)) return;
        await this._SOUNDING.get(Number(endpoint_id));
    }

    /**
     * Turn Play's arguments into the jobs the player should queue — the alert
     * sound, the spoken message, or both in that order. See playParts for why a
     * message alone does NOT bring a sound with it.
     *
     * ★ THE SOUND IS NAMED. This adapter owns a filesystem, so it offers the
     * files in it — the reason the argument stopped being an urgency rung that
     * something then had to turn back into a file. An output WITHOUT a
     * filesystem keeps the rung (see getArgOptions), which is what lets a group
     * hold both.
     *
     * ⚠ REPEAT COUNTS THE ANNOUNCEMENT, NOT ONE HALF OF IT. A sound and the words
     * that follow it are one thing said once, so "say it twice" repeats the pair:
     * chime, words, chime, words. Repeating only the sound would announce a
     * warning three times and explain it once, and a user who asked for two
     * announcements would count two chimes and hear one message.
     *
     * This is also what the SpeakerHub already does — one `playAudio` carries
     * tone and message and YoLink counts the pair — so a group action holding
     * both annunciators now sounds the SAME on each, rather than two devices
     * disagreeing about what a number meant.
     *
     * ⚠ THE SEAM RULE STILL HOLDS, which is what makes this affordable. One aplay
     * process per plan exists so a looped siren has no audible join; that binds
     * only while the sound repeats CONTIGUOUSLY. Once words come between two
     * soundings the device has already closed and reopened, so a pair costs
     * nothing new — and a Play with no message still repeats inside a single
     * process, exactly as before. Hence the split below: the repeat rides INSIDE
     * the job when there is one part, and becomes rounds when there are two.
     */
    _buildJobs(Output_, Args_) {
        const message = Args_.Message ?? Args_.message;
        const sound   = Args_.Sound   ?? Args_.sound;
        // ★ Urgency is NOT a user-facing argument on a Local annunciator and must
        // not become one — naming a file said everything a rung used to say, which
        // is why migration 2020 retired the ladder. It is here because the ALERT
        // path supplies it (Notification._sendViaAnnunciator sends the alert's own
        // LEVEL), and arbitration needs it: without a level reaching playParts,
        // every sound queues at SERIOUS and an emergency can never preempt.
        const Parts_  = playParts({ sound, message, level: Args_.Urgency ?? Args_.urgency });
        const volume  = Args_.Volume  ?? Args_.volume ?? this._defaultVolume();
        const repeat  = Args_.Repeat  ?? Args_.repeat ?? null;
        const seconds = Args_.Duration ?? Args_.duration;

        const Base_ = {
            volume,
            level:            Parts_.level,
            alsa_device:      Output_.alsa_device,
            piper_model:      Output_.piper_model,
            start_silence_ms: Output_.start_silence_ms,
        };

        // Resolved once: the same sound sounds every round, and a missing file
        // is one warning rather than one per repeat.
        const Sound_ = Parts_.sound ? this._resolveSound(sound) : null;

        const soundJob = (rpt) => ({
            ...Base_,
            kind:        'file',
            file_path:   this.app.Sound.pathOf(Sound_),
            is_loopable: !!Sound_.is_loopable,
            repeat:      rpt,
            duration_ms: seconds != null ? Number(seconds) * 1000 : null,
        });

        // ⚠ 0 IS ONCE. Repeat counts REPEATS, not plays (see playCount). A `1`
        // stood here and meant TWICE, so every message was spoken twice however
        // the routine was set — written when 1 meant one play, and migration
        // 2018 changed the meaning under it.
        const speechJob = (rpt) => ({ ...Base_, kind: 'tts', text: String(message), repeat: rpt });

        // One part: the repeat rides inside the single job, so a siren keeps
        // looping seamlessly and a duration still applies to it.
        if (!Parts_.speech) return [soundJob(repeat)];
        if (!Parts_.sound)  return [speechJob(repeat)];

        // Both: one round per play, each part sounding once within it.
        const Jobs_ = [];
        for (let i = 0; i < playCount(repeat); i++) Jobs_.push(soundJob(0), speechJob(0));
        return Jobs_;
    }

    /**
     * The volume a play sounds at when the request names none — the server's
     * configured default, and 80 only if there is no configuration at all.
     *
     * ★ ONE EXPRESSION, TWO READERS, WHICH IS THE ENTIRE POINT. `_buildJobs`
     * uses it to decide the actual gain and `getArgDefault` uses it to decide
     * what the editor's Volume wheel is parked on, so the number on screen is
     * BY CONSTRUCTION the number the speaker will use. Written out twice, they
     * would agree until the day someone edited the config default.
     */
    _defaultVolume() {
        return this.app.config?.default_volume ?? 80;
    }

    /**
     * Volume opens on whatever an untouched Volume would actually produce.
     *
     * The alternative — a fixed row in cluster_command_arg_dict — cannot be
     * honest here: leaving Volume alone sends nothing, and nothing resolves to
     * the CONFIGURED default, which the user edits in System Settings. A wheel
     * parked on a constant would drift from the speaker the moment they did.
     *
     * Repeat is the opposite case and is left to the dictionary: its resting
     * value really is a fixed 0.
     */
    getArgDefault(cluster_id, arg_name) {
        if (Number(cluster_id) !== LocalAdapter.ONOFF_CLUSTER_ID) return null;
        if (arg_name === 'Volume') return this._defaultVolume();
        if (arg_name === 'Sound')  return this._defaultSound();
        return null;
    }

    /**
     * How long to sound is asked ONE WAY PER SOUND: a looping sound is bounded by
     * a Duration, everything else by a Repeat. So the editor offers exactly one
     * of the two, decided by the sound the user picked.
     *
     * ⚠ LOOPING IS A PROPERTY OF THE SOUND, NOT OF THE REQUEST — a siren is
     * authored to loop seamlessly and can honestly run for ten minutes; a
     * two-strike chime cannot, and asking it to would replay the strike with a
     * seam every time. `playPlan` already ignores a duration on a non-loopable
     * sound (a stale value from an older routine must not fail the play); this is
     * the other half that was specified alongside it and never built — the editor
     * not offering a field that cannot do anything.
     *
     * ⚠ THE TWO RULES ARE COMPLEMENTS AND MUST STAY THAT WAY, which is why they
     * come from one predicate rather than two lists. Offering both for a siren
     * asks the same question twice in units that disagree, and the user cannot
     * tell which one wins — `playPlan` answers Duration first and silently
     * discards the Repeat they set. A gap in the other direction would be worse:
     * a sound with NEITHER field offered could not be asked to sound twice.
     *
     * ★ Computed from the LIVE directory, and from the sound the user actually
     * picked rather than from whichever sound a rung happened to resolve to.
     * Drop a `siren_loop.wav` in and Duration starts being offered for it — and
     * Repeat stops — with nothing here to update; that is also the whole of how
     * Duration comes back (see migration 2019).
     */
    getArgApplies(cluster_id, arg_name) {
        if (Number(cluster_id) !== LocalAdapter.ONOFF_CLUSTER_ID) return null;
        if (arg_name === 'Duration') return this._soundsThatLoop(true);
        if (arg_name === 'Repeat')   return this._soundsThatLoop(false);
        return null;
    }

    /**
     * The Sound values whose sound does (or does not) loop, as an `applies_when`.
     *
     * `null` in the list means "also applies when Sound is blank" — blank is the
     * configured default, a real answer rather than an absence, so it lands on
     * whichever side THAT sound is on. With no default resolvable at all it lands
     * on the Repeat side: a count is the reading that works for any sound, and an
     * empty sounds directory must not leave a Play with no way to say "twice".
     */
    _soundsThatLoop(loops) {
        const Sounds_ = this.app.Sound.list();
        const values  = Sounds_.filter(s => !!s.is_loopable === loops).map(s => s.sound_cid);

        const Default_ = this.app.Sound.get(this._defaultSound());
        if (!!Default_?.is_loopable === loops) values.push(null);

        // ★ "None" KEEPS Repeat AND LOSES Duration, and it is the only value for
        // which that split is not about looping. Repeat counts the ANNOUNCEMENT
        // — sound and words as one thing said once (see _buildJobs) — so a Play
        // that only speaks can still be asked to say it twice. Duration is
        // meaningless with no sound to sustain, and offering it would be a field
        // whose value could change nothing.
        //
        // Without this line, choosing None matched neither side and BOTH fields
        // vanished: the message could only ever be said once, with nothing on
        // screen to say why.
        if (!loops) values.push(LocalAdapter.SOUND_NONE);

        return { arg: 'Sound', values };
    }

    /**
     * The sound a Play should make: the one it named, or this server's default.
     *
     * ⚠ NEVER RESOLVES TO NOTHING, and that rule outlived the level ladder it
     * was written for. A Play that names no sound is `On` — the power button,
     * and an alert path that only speaks never gets here — so it must still make
     * a noise. A Play that names a sound the directory no longer has is the
     * dangerous case: a sound whose file was deleted from the disk months
     * after a routine stored it. Falling back is what keeps the alarm audible;
     * the log line, and the routine's own report (Sound.routinesWithMissingSound),
     * are what make it findable.
     *
     * ★ A CID THAT IS NOT IN THE MAP NEVER BECOMES A PATH. The map holds only
     * rows the scan matched to a file, so the fallback below is also the
     * boundary that stops a crafted Sound argument naming a file elsewhere.
     */
    _resolveSound(sound_cid) {
        const Sound = this.app.Sound;

        if (sound_cid) {
            const Named_ = Sound.get(String(sound_cid));
            if (Named_ && !Named_.is_missing) return Named_;
            log(this.app, 'WARN', 'LocalAdapter.play', Named_
                ? `Sound "${Named_.name}" has no file — playing the default instead`
                : `Sound ${sound_cid} is not in the library — playing the default instead`);
        }

        // The default is never a missing sound (Sound.defaultCid), and is null
        // only when every sound is.
        const Default_ = Sound.get(Sound.defaultCid());
        if (Default_) return Default_;
        throw new Error('Local: there is no sound to play — every sound in the library is missing');
    }

    /**
     * The sound an untouched Play uses.
     *
     * Same shape as `_defaultVolume` and for the same reason: `_resolveSound`
     * plays it and `getArgDefault` parks the picker on it, so what the editor
     * shows is BY CONSTRUCTION what the speaker will sound.
     *
     * The answer itself belongs to `Notification`, which owns the library the
     * name has to exist in — see `Sound.defaultCid()` for why it is
     * chime.wav. Local is one of three callers, not the definition.
     */
    _defaultSound() {
        return this.app.Sound.defaultCid();
    }

    /**
     * Play's Sound argument is a picklist of what is actually in the directory.
     *
     * ⚠ THIS IS A Local-ONLY ANSWER. A SpeakerHub has four tones burned into it
     * and no filesystem, so it keeps its Urgency enum and is untouched by any of
     * this; the YoLink siren takes no argument at all. Offering a filename to
     * either would be offering something they cannot play.
     *
     * A group that mixes them still works, and works without a rule written
     * anywhere: the hub reads no Urgency out of a params object carrying a
     * Sound, so `playLevel` gives it SERIOUS and it sounds its default tone
     * while the Pi plays the named file.
     */
    /**
     * Message says up front what it depends on.
     *
     * ⚠ A SPOKEN MESSAGE NEEDS A TTS VOICE INSTALLED, and this host may not have
     * one — Piper is an optional install, so the field can be filled in
     * perfectly and produce silence. That is the worst shape a dependency can
     * take: the failure arrives later, on the occasion the message existed for.
     *
     * It used to be the last clause of a sentence UNDER the box, which is read
     * after typing if at all. In the label it is read before.
     *
     * ★ Local's fact, not the product's — the SpeakerHub does its own speech in
     * the cloud and needs nothing installed here, which is why this lives in the
     * adapter rather than beside the argument in the dictionary.
     */
    getArgLabel(cluster_id, arg_name) {
        if (Number(cluster_id) !== LocalAdapter.ONOFF_CLUSTER_ID) return null;
        return arg_name === 'Message' ? 'Message (Needs TTS to work)' : null;
    }

    getArgOptions(cluster_id, arg_name) {
        if (Number(cluster_id) !== LocalAdapter.ONOFF_CLUSTER_ID || arg_name !== 'Sound') return null;
        // ⚠ NO "None" ENTRY. Whether a step makes a sound is the Sound TOGGLE's
        // question; a None here contradicted a ticked toggle, and was what an
        // untouched picker silently turned into. Unticking is the only "no sound".
        // `group` is the heading the list draws each sound under (its folder —
        // soundCategory); the map is already in heading order. `loops` marks a
        // sound that plays for a Duration rather than a count.
        //
        // A MISSING sound is still listed, so a step that names one shows it
        // rather than an empty field — marked, so nobody picks it new.
        return this.app.Sound.list()
            .map(Sound_ => ({ value: Sound_.sound_cid, label: Sound_.name,
                              group: Sound_.heading, group_label: Sound_.heading_label,
                              loops: !!Sound_.is_loopable, missing: !!Sound_.is_missing }));
    }

    /**
     * Re-read the sounds directory so a file copied in a moment ago is in the
     * picker without a restart. There is no import step to reload on — copying
     * the file IS adding the sound — so the editor opening is the event.
     */
    async refreshArgOptions() {
        await this.app.Sound?.load();
    }

    /** Every output this host presents plays the library — getArgOptions above. */
    playsSoundLibrary(endpoint_cid) {
        const { node_id, endpoint_id } = parseId(endpoint_cid);
        return !!this._output(node_id, endpoint_id);
    }

    /** Report a change in whether this output is making a noise. */
    _emitSounding(endpoint_id, sounding) {
        this.dispatchEvent({
            event:     'attribute_updated',
            event_cid: buildId(this.Fabric.fabric_cid, LocalAdapter.NODE_ID, endpoint_id,
                               LocalAdapter.ONOFF_CLUSTER_ID, LocalAdapter.ONOFF_ATTRIBUTE_ID, sounding),
        });
    }

    _isSounding(Output_) {
        return this.app.Notification?.Audio?.isSounding(Output_.alsa_device) ?? false;
    }

    _output(node_id, endpoint_id) {
        if (String(node_id) !== LocalAdapter.NODE_ID) return null;
        return this._OUTPUTS.get(Number(endpoint_id)) ?? null;
    }

    /**
     * The host is always reachable — it is the process asking. A missing sound
     * card is not an offline NODE; it is an output that fails when played, and
     * marking the whole machine offline for it would hide the machine's other
     * speakers along with it.
     *
     * ⚠ DO NOT MAKE THIS FALSE WHEN A SPEAKER GOES MISSING. That is what
     * isEndpointAvailable below is for. One dead USB device would otherwise take
     * the HDMI output and every other speaker on the box down with it.
     */
    async pingNode(node_id) {
        return String(node_id) === LocalAdapter.NODE_ID;
    }

    /**
     * Is this speaker still plugged in?
     *
     * Config says which outputs SHOULD exist; ALSA says which ones DO. An
     * endpoint exists because config names it — that is deliberate, because a
     * speaker unplugged for an hour must not have its cid deleted out from under
     * every routine that aims at it — so this is the only thing standing between
     * a user and a service card that reads ready while nothing is connected to
     * it.
     *
     * ★ ONLY EVER A DOWNGRADE. An output absent from _PRESENT is unavailable;
     * one that is present is exactly as available as it always was. Anything not
     * yet probed is available, for the same reason an unindexed node is (see
     * DeviceService.isTargetAvailable): "not known yet" is not "broken".
     *
     * A configured output with no `alsa_device` at all cannot be checked — the
     * membership test has nothing to match — so it is left available rather than
     * condemned on a technicality.
     */
    isEndpointAvailable(node_id, endpoint_id) {
        if (String(node_id) !== LocalAdapter.NODE_ID) return false;
        if (this._PRESENT === null) return true;

        const Output_ = this._OUTPUTS.get(Number(endpoint_id));
        if (!Output_) return false;
        if (!Output_.alsa_device) return true;

        return this._PRESENT.has(Output_.alsa_device);
    }

    /**
     * Re-read which outputs ALSA reports, on the HealthMonitor tick.
     *
     * ★ AN EMPTY ANSWER IS REFUSED, NOT BELIEVED. `aplay` missing from the
     * image, ALSA not up yet during boot, and a genuinely silent box are
     * indistinguishable here, and two of those three are transient. Acting on
     * the empty list would mark every speaker in the house unavailable — and the
     * whole reason this adapter exists is to be the output that still works when
     * everything else has failed. It stays at its last known answer instead,
     * which for a box that really has no sound card is a set of endpoints that
     * simply never existed (see getNodeList).
     */
    async refreshEndpointAvailability() {
        // Config first: a speaker added or removed since the last tick changes
        // WHICH outputs there are to check, and the comparison below is against
        // the current set or it is against nothing.
        this._loadOutputs();

        const outputs = await this.app.Notification?.Audio?.listOutputs() ?? [];
        if (outputs.length === 0) return;
        await this._nameCards(outputs);

        const present = new Set(outputs.map(o => o.alsa_device).filter(Boolean));

        // Log the transition, once, in each direction. The tick is every few
        // seconds and a silent speaker is worth exactly one line, not one per
        // poll forever.
        for (const [endpoint_id, Output_] of this._OUTPUTS) {
            if (!Output_.alsa_device) continue;
            const was = this._PRESENT === null ? true : this._PRESENT.has(Output_.alsa_device);
            const now = present.has(Output_.alsa_device);
            if (was === now) continue;
            log(this.app, now ? 'INFO' : 'WARN', 'LocalAdapter.outputs',
                `Audio output ${now ? 'reappeared' : 'is no longer present'}: `
                + `"${Output_.name}" (${Output_.alsa_device}, endpoint ${endpoint_id})`);
        }

        this._PRESENT = present;
    }

    /**
     * Replace card numbers in config.audio_devices with card names — see
     * nameOutputCards. Asked on every refresh, not only at startup: a speaker
     * that was unplugged then is converted when it is plugged back in.
     *
     * Waits while anything is sounding, because the player knows what to stop
     * by its address.
     */
    async _nameCards(outputs) {
        const Named_ = nameOutputCards(this.app.config?.audio_devices, outputs);
        if (!Named_ || [...this._OUTPUTS.values()].some(Output_ => this._isSounding(Output_))) return;

        Named_.forEach((Device_, i) => {
            const was = this.app.config.audio_devices[i].alsa_device;
            if (was !== Device_.alsa_device)
                log(this.app, 'INFO', 'LocalAdapter.outputs',
                    `"${outputName(Device_)}" is now addressed by its card's name: ${was} is ${Device_.alsa_device}`);
        });
        this.app.config.audio_devices = Named_;
        this._loadOutputs();
        try {
            await this.app.Config.write({});   // writes the live config as it stands
        } catch (error) {
            log(this.app, 'ERROR', 'LocalAdapter.outputs', 'Could not save the speakers\' new addresses', error);
        }
    }

    /**
     * Is the output with this CONFIG id present? The audio devices card's
     * question, which is asked by config id because that is what the card holds.
     *
     * A thin turn of the same crank as annunciatorClusterCid: how a config id
     * becomes an endpoint is this adapter's arithmetic (see outputEndpointId),
     * and the caller should not hold a second copy of it.
     */
    isOutputPresent(output_id) {
        if (!output_id) return true;
        return this.isEndpointAvailable(LocalAdapter.NODE_ID, outputEndpointId(output_id));
    }

    /**
     * Are ALL configured outputs present? The health subsystem's question.
     *
     * Refreshes first, so the pip and the service cards are reading one probe
     * rather than two that can disagree.
     *
     * ★ ANY ONE MISSING TAKES IT DOWN. A house with one working speaker out of
     * three has lost something it was relying on, and a pip that stayed green
     * until the last one died would be green on exactly the nights it mattered.
     *
     * @returns {Promise<boolean|null>} null = no outputs configured at all,
     *          which is a normal state and not a fault (see getNodeList)
     */
    async outputsPresent() {
        // Config before probe: with nothing configured there is nothing to ask
        // ALSA about, and this runs on every health tick — a shell-out per
        // cycle, forever, on every headless box that never wanted audio.
        this._loadOutputs();
        if (this._OUTPUTS.size === 0) return null;

        await this.refreshEndpointAvailability();

        for (const endpoint_id of this._OUTPUTS.keys()) {
            if (!this.isEndpointAvailable(LocalAdapter.NODE_ID, endpoint_id)) return false;
        }
        return true;
    }

    // The host this server runs on. It declares no identity fields at all —
    // serial_number, unique_id and hardware_id all default to null — because it
    // is never re-paired or replaced in the sense those exist to serve, and
    // minting something that merely LOOKS comparable is worse than saying
    // nothing.
    //
    // ★ vendor + product IS the card's label when the user has not named the
    // device — deviceLabel falls through to hardwareName, which joins these
    // two. So they read together or not at all: "This Server" made the card say
    // "<brand> This Server". Neither is stored, so changing them costs nothing
    // but the next sync.
    //
    // A rebrand therefore needs no migration even though the DERIVED device
    // name IS stored: that row carries the "·" marker, so the AutoName sweep
    // this node's rebuild schedules re-derives it from the vendor identity here
    // on the next boot.
    _buildNodeInfo() {
        return this.nodeInfo({
            node_id:      LocalAdapter.NODE_ID,
            fabric_id:    LocalAdapter.FABRIC_ID,
            vendor_name:  BRAND,
            product_name: 'Server',
            product_id:   'host',
        });
    }
}
