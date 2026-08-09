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
// left that the house can still decide to sound. It is not a weaker copy of the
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
import { outputEndpointId, playParts, playLevel } from '../../../shared/Audio.js';
import { LEVEL }           from '../../../shared/Severity.js';
import { Fabric }          from '../domain/Fabric.js';

export class Local extends ProtocolAdapter {
    // There is exactly one host per install and its database is its own, so
    // these are constants rather than discovered identity. They are also the
    // most stable thing available: a hostname or a machine-id would change on a
    // rename or a reimage and orphan every cid built from it.
    static FABRIC_ID = 'host';
    static NODE_ID   = 'server';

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
    }

    // ========================================================================
    // LIFECYCLE
    // ========================================================================

    async connect() {
        this._disconnecting = 0;

        this._loadOutputs();

        this.Fabric = new Fabric({
            fabric_cid: buildId(this.protocol, Local.FABRIC_ID),
            protocol:   this.protocol,
            fabric_id:  Local.FABRIC_ID,
        });
        log(this.app, 'INFO', 'Local.connect',
            `Fabric CID: ${this.Fabric.fabric_cid} — ${this._OUTPUTS.size} audio output(s)`);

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

    getFabric()   { return this.Fabric; }
    getFabricId() { return this.Fabric?.fabric_id ?? null; }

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
            // device_type defaults to 'local'; anything else (a Chromecast) is
            // not something this adapter can sound yet, so it gets no service
            // rather than a service that always fails.
            if ((Device_.device_type ?? 'local') !== 'local') continue;

            const output_id  = Device_.id ?? Device_.alsa_device;
            if (!output_id) {
                log(this.app, 'WARN', 'Local.outputs', 'Audio device with no id — skipped');
                continue;
            }
            const endpoint_id = outputEndpointId(output_id);
            if (this._OUTPUTS.has(endpoint_id)) {
                log(this.app, 'ERROR', 'Local.outputs',
                    `Audio device "${output_id}" collides with "${this._OUTPUTS.get(endpoint_id).output_id}" `
                    + `on endpoint ${endpoint_id} — skipped. Change one of their ids in config.json.`);
                continue;
            }
            this._OUTPUTS.set(endpoint_id, {
                output_id,
                alsa_device:      Device_.alsa_device ?? null,
                name:             Device_.user_name || Device_.name || output_id,
                piper_model:      Device_.piper_model ?? null,
                start_silence_ms: Device_.start_silence_ms ?? 0,
            });
        }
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
            log(this.app, 'INFO', 'Local.getNodeList',
                'No audio devices configured — this host exposes no services');
            return [];
        }
        return [this._buildNodeInfo()];
    }

    async getNodeInfo(node_id) {
        if (String(node_id) !== Local.NODE_ID) return null;
        this._loadOutputs();
        return this._OUTPUTS.size === 0 ? null : this._buildNodeInfo();
    }

    async getEndpointList(node_id) {
        if (String(node_id) !== Local.NODE_ID) return [];
        return [...this._OUTPUTS.keys()].map(endpoint_id => ({
            endpoint_id,
            endpoint_type_id:       Local.ANNUNCIATOR_TYPE_ID,
            endpoint_type_revision: 1,
        }));
    }

    async getClusterList(node_id, endpoint_id) {
        const Output_ = this._output(node_id, endpoint_id);
        if (!Output_) return [];
        return [{
            cluster_id: Local.ONOFF_CLUSTER_ID,
            revision:   1,
            is_server:  1,
            attributes: new Map([[Local.ONOFF_ATTRIBUTE_ID, this._isSounding(Output_)]]),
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
        return buildId(this.Fabric.fabric_cid, Local.NODE_ID, endpoint_id, Local.ONOFF_CLUSTER_ID);
    }

    async readEndpointState(node_id, endpoint_id, Attribute_Mappings) {
        const Output_ = this._output(node_id, endpoint_id);
        if (!Output_) return {};

        const state = {};
        for (const m of Attribute_Mappings) {
            if (m.cluster_id === Local.ONOFF_CLUSTER_ID && m.attribute_id === Local.ONOFF_ATTRIBUTE_ID) {
                state[m.name] = this._isSounding(Output_);
            }
        }
        return state;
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
     * Off stops. On and Play sound.
     *
     * ⚠ PLAY DOES NOT AWAIT THE SOUND. A ten-minute siren would otherwise hold
     * the routine engine's action open for ten minutes, and every later action
     * in that routine — including the one that turns something else on — would
     * wait behind it. The command's job is to START the sound; the OnOff
     * attribute reports when it stops.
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
        Promise.all(Jobs_.map(Job_ => this.app.Notification.Audio.play(Job_)))
            .catch(err => log(this.app, 'WARN', 'Local.play',
                `Playback failed on "${Output_.name}": ${err.message}`))
            .finally(() => this._emitSounding(endpoint_id, false));

        return {};
    }

    /**
     * Turn Play's arguments into the jobs the player should queue — the alert
     * sound, the spoken message, or both in that order. See playParts for why a
     * message alone does NOT bring a sound with it.
     *
     * The sound is chosen by URGENCY, never named directly: a group action
     * sends one params object to every member, and members do not share a sound
     * list. Each annunciator answers the same urgency from what it actually has
     * — here, the loudest active library sound at or below the asked-for level.
     *
     * ⚠ REPEAT COUNTS THE SOUND; THE MESSAGE IS SPOKEN ONCE. The SpeakerHub
     * repeats tone-and-message together because one `playAudio` carries both and
     * YoLink counts the pair — a difference imposed by their API, not a decision
     * taken twice. Matching it here would mean re-spawning aplay per round and
     * putting an audible seam into every looped siren, which is the artefact the
     * one-process-per-plan rule exists to avoid.
     */
    _buildJobs(Output_, Args_) {
        const message = Args_.Message ?? Args_.message;
        const Parts_  = playParts({ urgency: Args_.Urgency ?? Args_.urgency, message });
        const volume  = Args_.Volume ?? Args_.volume ?? this.app.config?.default_volume ?? 80;

        const Base_ = {
            volume,
            level:            Parts_.level,
            alsa_device:      Output_.alsa_device,
            piper_model:      Output_.piper_model,
            start_silence_ms: Output_.start_silence_ms,
        };

        const Jobs_ = [];

        if (Parts_.sound) {
            const Sound_ = this._soundForLevel(Parts_.level);
            Jobs_.push({
                ...Base_,
                kind:        'file',
                file_path:   this.app.Notification._soundPath(Sound_),
                is_loopable: !!Sound_.is_loopable,
                repeat:      Args_.Repeat ?? Args_.repeat ?? null,
                duration_ms: (Args_.Duration ?? Args_.duration) != null
                                 ? Number(Args_.Duration ?? Args_.duration) * 1000
                                 : null,
            });
        }

        if (Parts_.speech) {
            Jobs_.push({ ...Base_, kind: 'tts', text: String(message), repeat: 1 });
        }

        return Jobs_;
    }

    /**
     * Duration applies to LOOPABLE SOUNDS ONLY, so the editor offers it only for
     * the urgencies whose sound loops.
     *
     * ⚠ LOOPING IS A PROPERTY OF THE SOUND, NOT OF THE REQUEST — a siren is
     * authored to loop seamlessly and can honestly run for ten minutes; a
     * two-strike chime cannot, and asking it to would replay the strike with a
     * seam every time. `playPlan` already ignores a duration on a non-loopable
     * sound (a stale value from an older routine must not fail the play); this is
     * the other half that was specified alongside it and never built — the editor
     * not offering a field that cannot do anything.
     *
     * ★ Computed from the LIVE library, never a hardcoded rung. Today only
     * Emergency reaches a loopable sound, but that is a fact about two rows in
     * `sound_library`, not about the ladder: add a loopable sound at Notice and
     * Notice starts offering Duration, with nothing here to update.
     *
     * `null` in the list would mean "also applies when Urgency is blank"; blank
     * is SERIOUS (`playLevel`), so it is included only if THAT rung loops — the
     * default is a real answer, not an absence.
     */
    getArgApplies(cluster_id, arg_name) {
        if (Number(cluster_id) !== Local.ONOFF_CLUSTER_ID || arg_name !== 'Duration') return null;

        const loops = (level) => {
            try { return !!this._soundForLevel(level).is_loopable; }
            catch { return false; }   // empty library — nothing loops
        };

        const values = Object.values(LEVEL).filter(loops);
        // Blank Urgency is not "no sound", it is SERIOUS.
        if (loops(playLevel(null))) values.push(null);

        return { arg: 'Urgency', values };
    }

    /**
     * The sound this output uses for a level: the highest-level active sound
     * that does not exceed it, falling back to the quietest thing available.
     *
     * ⚠ NEVER RESOLVES TO NOTHING. An urgency with no matching sound must still
     * make a noise — a siren that stays silent because a library row was
     * deactivated is the one failure this whole design exists to avoid.
     */
    _soundForLevel(level) {
        const Sounds_ = [...this.app.Notification.SOUNDS.values()]
            .filter(s => s.is_active !== 0)
            .sort((a, b) => (a.level ?? 0) - (b.level ?? 0));
        if (!Sounds_.length) throw new Error('Local: the sound library is empty');

        const At_ = Sounds_.filter(s => (s.level ?? 0) <= level);
        return At_.length ? At_[At_.length - 1] : Sounds_[0];
    }

    /** Report a change in whether this output is making a noise. */
    _emitSounding(endpoint_id, sounding) {
        this.dispatchEvent({
            event:     'attribute_updated',
            event_cid: buildId(this.Fabric.fabric_cid, Local.NODE_ID, endpoint_id,
                               Local.ONOFF_CLUSTER_ID, Local.ONOFF_ATTRIBUTE_ID, sounding),
        });
    }

    _isSounding(Output_) {
        return this.app.Notification?.Audio?.isSounding(Output_.alsa_device) ?? false;
    }

    _output(node_id, endpoint_id) {
        if (String(node_id) !== Local.NODE_ID) return null;
        return this._OUTPUTS.get(Number(endpoint_id)) ?? null;
    }

    /**
     * The host is always reachable — it is the process asking. A missing sound
     * card is not an offline NODE; it is an output that fails when played, and
     * marking the whole machine offline for it would hide the machine's other
     * speakers along with it.
     */
    async pingNode(node_id) {
        return String(node_id) === Local.NODE_ID;
    }

    _buildNodeInfo() {
        return {
            node_id:           Local.NODE_ID,
            protocol:          this.protocol,
            fabric_id:         Local.FABRIC_ID,
            vendor_name:       'RapidFyer',
            vendor_id:         null,
            product_name:      'This Server',
            product_id:        'host',
            part_number:       null,
            serial_number:     null,
            is_bridge:         false,
            date_commissioned: null,
            last_seen:         new Date().toISOString(),
            available:         true,
        };
    }
}
