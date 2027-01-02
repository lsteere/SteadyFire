// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, requireSelfOrAdmin, annunciatorClusterCid, actingPerson } from './_shared.js';
import { COMMANDS, ERRORS, isEventType } from '../../../../shared/Shared.js';
import { cidName } from '../../../../shared/Utils.js';
import { parseId, TARGET, isGroupCid, isProtocolCid } from '../../../../shared/cid.js';
import { notWorkingChannels } from '../../../../shared/ChannelAvailability.js';
import { NOTIFY_CHANNELS } from '../../../../shared/Notify.js';

// ============================================================================
// NOTIFICATION HANDLERS
// ============================================================================

export function notificationHandlers(app) {
    return {

        // ---- Notification inbox (home-page ack card) -------------------
        [COMMANDS.NOTIFICATION_INBOX_LIST]: async (_params, user) => {
            const notifications = await app.Notification.getInbox(user);
            return { notifications };
        },

        [COMMANDS.NOTIFICATION_ACK]: async (params, user) => {
            requireParams(params, ['log_id']);
            const ok = await app.Notification.ack(params.log_id, user);
            return { ok };
        },

        [COMMANDS.NOTIFICATION_ACK_ALL]: async (_params, user) => {
            const acked = await app.Notification.ackAll(user);
            return { acked };
        },

        [COMMANDS.NOTIFICATION_TEST]: async (params, user) => {
            requireParams(params, ['channel_type']);
            // user_id is required for user-targeted channels (email) but not for audio
            if (params.channel_type !== 'audio') {
                requireParams(params, ['user_id']);
            }
            const force   = params.force ?? true;
            const options = {
                sound_type:  params.sound_type,
                text:        params.text,
                sound_id:    params.sound_id,
                alsa_device: params.alsa_device ?? null,
                piper_model: params.piper_model ?? null,
                volume:      params.volume      ?? null,
                start_silence_ms: params.start_silence_ms ?? null,
            };
            return await app.Notification.test(params.channel_type, params.user_id ?? null, force, options);
        },

        // ★ RESCAN BEFORE ANSWERING. Adding a sound is now copying a .wav into
        // sounds_dir — there is no import step to hang a reload off — so the
        // moment somebody opens a sound picker is exactly the moment a
        // newly-dropped file has to appear. One readdir on a user action, and
        // deliberately NOT in the play path, which keeps using the cached map.
        [COMMANDS.NOTIFICATION_SOUND_LIST]: async (_params, _user) => {
            await app.Sound.load();
            // Without `root`: where the server keeps its files is not a client's business.
            const sounds = app.Sound.list().map(Sound_ => app.Sound.shown(Sound_.sound_cid));
            // How long a sound the server adds may be — the recorder stops there.
            return { sounds, max_seconds: app.Sound.maxSeconds() };
        },

        // The routine editor's sample button: one sound, on the speakers the
        // step names — a speaker, a group of them, or the default speaker.
        // Resolved here, beside the list the editor chose it from; '@watch'
        // names no speaker until a watch fires, so there is nothing to sample.
        [COMMANDS.NOTIFICATION_SOUND_SAMPLE]: async (params, user) => {
            requireParams(params, ['target_cid', 'args']);
            const { target_cid, args } = params;
            const cluster_cids =
                  target_cid === TARGET.SPEAKER ? [annunciatorClusterCid(app, TARGET.SPEAKER)].filter(Boolean)
                : isGroupCid(target_cid)        ? (app.Group?.getGroup(target_cid)?.members ?? [])
                : isProtocolCid(target_cid)     ? [target_cid]
                : [];
            if (!cluster_cids.length) {
                throw new CommandError(ERRORS.NOT_FOUND, 'There is no speaker to play a sample on');
            }
            await app.Notification.sampleSound(cluster_cids, args ?? {}, { by: actingPerson(user) });
            return { ok: true };
        },

        // Everything an alert could name as the thing that sounds it: every
        // service that can be told to Play, plus every group that can.
        //
        // ★ "CAN IT SOUND" IS ANSWERED HERE AND ONLY HERE. The rule is the one
        // every other lister already applies — the cluster declares a Play whose
        // `required_feature` its FeatureMap satisfies — so a SpeakerHub qualifies
        // by declaring ANN and a valve does not, with no type id written down
        // anywhere. Deriving it on the client would mean a second copy of that
        // gate, and the copy that drifts is the one that offers somebody a
        // garage door to play a siren through.
        //
        // Each target carries the Play it sounds with ({ protocol, cluster_id,
        // command_id }), so the editor asks for that command's arguments by id
        // rather than finding a command by name a second time.
        [COMMANDS.NOTIFICATION_ANNUNCIATOR_LIST]: async (_params, _user) => {
            const playOf = (cluster_cid) => {
                const cluster = app.DeviceService.getAllClusters()[cluster_cid];
                if (!cluster) return null;
                const { protocol } = parseId(cluster_cid);
                const features = cluster.active_features ?? [];
                const Play_ = Object.values(
                    app.Dictionaries?.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster.cluster_id] ?? {}
                ).find(cmd => cmd.name === 'Play'
                           && (cmd.required_feature == null || features.includes(cmd.required_feature)));
                return Play_ ? { protocol, cluster_id: cluster.cluster_id, command_id: Play_.command_id } : null;
            };
            const canSound = (cluster_cid) => !!playOf(cluster_cid);

            const services = [];
            for (const cluster_cid of Object.keys(app.DeviceService.getAllClusters())) {
                const play = playOf(cluster_cid);
                if (!play) continue;
                services.push({ cid: cluster_cid, label: await cidName(app, cluster_cid), kind: 'service', play });
            }

            // A group qualifies when EVERY member can sound. A partial one would
            // half-work and read as broken from the room: the alert would fire,
            // some speakers would answer and the silent ones would look like a
            // fault rather than a choice.
            const groups = [];
            for (const group of Object.values(app.Group?.getAllGroups?.() ?? {})) {
                const members = group.members ?? [];
                if (!members.length || !members.every(canSound)) continue;
                groups.push({ cid: group.cluster_group_cid, label: group.name, kind: 'group', play: playOf(members[0]) });
            }

            // What '@speaker' means RIGHT NOW. The picker offers the sentinel as
            // an answer, but a sentinel names no endpoint, so an editor asking
            // the chosen annunciator what arguments its Play takes has nothing
            // to ask — which is how choosing the default speaker used to take
            // Sound, Volume and Repeat off the form. Resolved here, beside the
            // list it belongs to, rather than by a client that would have to
            // learn what a default_audio_device is.
            const default_cid = annunciatorClusterCid(app, TARGET.SPEAKER);

            // ★ WHICH CHANNELS THIS SERVER CANNOT DELIVER ON, so the editor can
            // say so beside the buttons instead of letting somebody build an
            // announcement that will be skipped in silence. It rides HERE
            // because this is already the editor's one "what can this server do
            // when told to tell someone" request — a second round trip for the
            // other half of the same question is a second thing to keep in sync.
            //
            // ⚠ A HINT, NEVER A REFUSAL. notifyProblem decides what is SAVEABLE
            // and does not read this: a user about to run setup-tts.sh must be
            // able to write the routine first, and availability is not validity.
            //
            // `speaker_configured` is the whole annunciator list, not the
            // default output: a house with one named speaker and no default set
            // can still sound, and telling that user they have no speaker would
            // be a lie with a 190MB download attached.
            // ⚠ THE DISPLAY QUESTION (notWorkingChannels), NOT THE DISPATCH ONE.
            // An editor must warn about a channel that is set up and BROKEN as
            // well as one that was never set up — to the person ticking the box
            // they are the same news, "this will not work". The executor
            // deliberately answers differently for the broken case, so it
            // attempts and fails loudly. See channelNotWorking.
            const not_working_channels = notWorkingChannels(NOTIFY_CHANNELS,
                app.Notification.channelFacts({
                    speaker_configured: groups.length + services.length > 0,
                }));

            return {
                targets: [...groups, ...services],
                default_cid,
                default_play: default_cid ? playOf(default_cid) : null,
                not_working_channels,
            };
        },

        // ⚠ NOTIFICATION_CHANNEL_LIST / _SET STOOD HERE AND ARE GONE (2043). They
        // read and wrote a per-user delivery address in `notification_channel` —
        // a second copy of `user_account.email`, which is where an address is
        // already recorded and what the account is created with. Nothing created
        // a channel row, so an account had a mailbox everywhere except the table
        // the email resolver read, and "Everyone" meant one person.
        //
        // The address is edited where the account is: USER_UPDATE. Do not
        // reintroduce a second setter — one address, one writer.

        [COMMANDS.NOTIFICATION_PREF_LIST]: async (params, user) => {
            requireParams(params, ['user_id']);
            requireSelfOrAdmin(params.user_id, user);
            const prefs = await app.Database.all(
                `SELECT * FROM notification_pref WHERE user_id = ? ORDER BY channel_type, event_type`,
                [params.user_id]
            );
            return { prefs };
        },

        [COMMANDS.NOTIFICATION_PREF_SET]: async (params, user) => {
            requireParams(params, ['user_id', 'event_type', 'channel_type']);
            requireSelfOrAdmin(params.user_id, user);
            // A key the matrix does not offer is a row no switch can reach.
            if (!isEventType(params.event_type)) {
                throw new CommandError(ERRORS.INVALID_REQUEST, `Unknown notification type: ${params.event_type}`);
            }
            // ⚠ ON/OFF IS THE WHOLE PREFERENCE (migration 2035). `min_level`
            // used to be written here too, always as SERIOUS, because no client
            // ever sent one — a constant the server stored four times and then
            // enforced against the user. If a floor is ever wanted back, it
            // arrives with a control in cardNotificationPrefs, not before.
            const is_active = params.is_active ?? 1;
            await app.Database.run(
                `INSERT INTO notification_pref (user_id, event_type, channel_type, is_active)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT (user_id, event_type, channel_type)
                 DO UPDATE SET is_active = EXCLUDED.is_active`,
                [params.user_id, params.event_type, params.channel_type, is_active]
            );
            await app.Notification._loadPrefs();
            return {};
        },
    };
}
