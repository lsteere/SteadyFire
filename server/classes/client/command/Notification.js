// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams, requireSelfOrAdmin } from './_shared.js';
import { COMMANDS, ERRORS } from '../../../../shared/Shared.js';
import { buildCid, cidName } from '../../../../shared/Utils.js';
import { ENTITY, parseId } from '../../../../shared/cid.js';
import { LEVEL } from '../../../../shared/Severity.js';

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
            };
            return await app.Notification.test(params.channel_type, params.user_id ?? null, force, options);
        },

        // ★ RESCAN BEFORE ANSWERING. Adding a sound is now copying a .wav into
        // sounds_dir — there is no import step to hang a reload off — so the
        // moment somebody opens a sound picker is exactly the moment a
        // newly-dropped file has to appear. One readdir on a user action, and
        // deliberately NOT in the play path, which keeps using the cached map.
        [COMMANDS.NOTIFICATION_SOUND_LIST]: async (_params, _user) => {
            await app.Notification._loadSounds();
            const sounds = [...app.Notification.SOUNDS.values()];
            return { sounds };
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
        [COMMANDS.NOTIFICATION_ANNUNCIATOR_LIST]: async (_params, _user) => {
            const canSound = (cluster_cid) => {
                const cluster = app.DeviceService.getAllClusters()[cluster_cid];
                if (!cluster) return false;
                const { protocol } = parseId(cluster_cid);
                const features = cluster.active_features ?? [];
                return Object.values(
                    app.Dictionaries?.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster.cluster_id] ?? {}
                ).some(cmd => cmd.name === 'Play'
                           && (cmd.required_feature == null || features.includes(cmd.required_feature)));
            };

            const services = [];
            for (const cluster_cid of Object.keys(app.DeviceService.getAllClusters())) {
                if (!canSound(cluster_cid)) continue;
                services.push({ cid: cluster_cid, label: await cidName(app, cluster_cid), kind: 'service' });
            }

            // A group qualifies when EVERY member can sound. A partial one would
            // half-work and read as broken from the room: the alert would fire,
            // some speakers would answer and the silent ones would look like a
            // fault rather than a choice.
            const groups = [];
            for (const group of Object.values(app.Group?.getAllGroups?.() ?? {})) {
                const members = group.members ?? [];
                if (!members.length || !members.every(canSound)) continue;
                groups.push({ cid: group.cluster_group_cid, label: group.name, kind: 'group' });
            }

            return { targets: [...groups, ...services] };
        },

        [COMMANDS.NOTIFICATION_FIRE]: async (params, user) => {
            requireParams(params, ['alert_id']);
            await app.Notification.fire(params.alert_id, params.context ?? {});
            return {};
        },

        [COMMANDS.NOTIFICATION_CHANNEL_LIST]: async (params, user) => {
            requireParams(params, ['user_id']);
            requireSelfOrAdmin(params.user_id, user);
            const channels = await app.Database.all(
                `SELECT * FROM notification_channel WHERE user_id = ? ORDER BY channel_type`,
                [params.user_id]
            );
            return { channels };
        },

        [COMMANDS.NOTIFICATION_CHANNEL_SET]: async (params, user) => {
            requireParams(params, ['user_id', 'channel_type', 'address']);
            requireSelfOrAdmin(params.user_id, user);
            const is_active = params.is_active ?? 1;
            await app.Database.run(
                `INSERT INTO notification_channel (user_id, channel_type, address, is_active)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT (user_id, channel_type)
                 DO UPDATE SET address = EXCLUDED.address, is_active = EXCLUDED.is_active`,
                [params.user_id, params.channel_type, params.address, is_active]
            );
            await app.Notification._loadChannels();
            return {};
        },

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
            // SERIOUS is the floor that passes every alert, since an alert is
            // only ever SERIOUS or EMERGENCY — the opt-out default this table has
            // always had, said in LEVEL rather than in 'normal' (migration 2030).
            const min_level = params.min_level ?? LEVEL.SERIOUS;
            const is_active = params.is_active ?? 1;
            await app.Database.run(
                `INSERT INTO notification_pref (user_id, event_type, channel_type, min_level, is_active)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (user_id, event_type, channel_type)
                 DO UPDATE SET min_level = EXCLUDED.min_level, is_active = EXCLUDED.is_active`,
                [params.user_id, params.event_type, params.channel_type, min_level, is_active]
            );
            await app.Notification._loadPrefs();
            return {};
        },

        [COMMANDS.ALERT_LIST]: async (_params, _user) => {
            const alerts = await app.Database.all(
                `SELECT a.*,
                        CASE WHEN a.system_key IS NOT NULL THEN 1 ELSE 0 END AS is_system
                   FROM alert_ a
                  ORDER BY a.name`
            );
            return { alerts };
        },

        [COMMANDS.ALERT_GET]: async (params, user) => {
            requireParams(params, ['alert_id']);
            const alert = await app.Database.get(
                `SELECT a.*,
                        CASE WHEN a.system_key IS NOT NULL THEN 1 ELSE 0 END AS is_system
                   FROM alert_ a
                  WHERE a.alert_id = ?`,
                [params.alert_id]
            );
            if (!alert) throw new Error(`Alert not found: ${params.alert_id}`);
            const actions = await app.Database.all(
                `SELECT * FROM alert_action WHERE alert_id = ? ORDER BY action_id`,
                [params.alert_id]
            );
            return { alert, actions };
        },

        [COMMANDS.ALERT_CREATE]: async (params, user) => {
            requireParams(params, ['name']);
            const alert_id        = buildCid(ENTITY.ALERT);
            const name            = params.name;
            const description     = params.description    ?? null;
            const level           = params.level          ?? LEVEL.SERIOUS;
            const message_template = params.message_template ?? null;
            const actions         = params.actions        ?? [];

            await app.Database.transaction(async (db) => {
                await db.run(
                    `INSERT INTO alert_ (alert_id, name, description, level, message_template, enabled)
                     VALUES (?, ?, ?, ?, ?, 1)`,
                    [alert_id, name, description, level, message_template]
                );
                for (const action of actions) {
                    const action_id = buildCid(ENTITY.ACTION);
                    await db.run(
                        `INSERT INTO alert_action
                            (action_id, alert_id, action_type, user_id, target_users, target_role,
                             subject_template, sound_type, sound_id, volume, audio_device_id,
                             target_cid, enabled)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
                        [
                            action_id,
                            alert_id,
                            action.action_type,
                            action.user_id         ?? null,
                            action.target_users    ?? 'specific',
                            action.target_role     ?? null,
                            action.subject_template ?? null,
                            action.sound_type      ?? null,
                            action.sound_id        ?? null,
                            action.volume          ?? null,
                            action.audio_device_id ?? null,
                            action.target_cid      ?? null,
                        ]
                    );
                }
            });

            await app.Notification._loadAlerts();
            await app.Notification._loadSystemAlerts();
            await app.Notification._loadAlertActions();
            return { alert_id };
        },

        [COMMANDS.ALERT_UPDATE]: async (params, user) => {
            requireParams(params, ['alert_id']);
            const fields = [];
            const values = [];

            // A SYSTEM alert can never be switched off — only its actions can.
            // Enforced HERE rather than by hiding the control, because the cards
            // are no longer the only client: the MCP interface reaches these
            // handlers directly and would never see a disabled button. Refusing
            // the write is the only place the rule is true for every caller.
            //
            // The user still has the lever that matters. Every system alert's
            // delivery lives in its actions, and those stay fully switchable —
            // so "stop paging me about the border router" remains one tap, while
            // "stop noticing the border router is down" stays impossible.
            if (params.enabled !== undefined) {
                const alert = await app.Database.get(
                    `SELECT system_key FROM alert_ WHERE alert_id = ?`, [params.alert_id]
                );
                if (!alert) throw new CommandError(ERRORS.NOT_FOUND, `Alert not found: ${params.alert_id}`);
                if (alert.system_key !== null) {
                    throw new CommandError(ERRORS.INVALID_OPERATION,
                        'A system alert cannot be disabled — disable its actions instead');
                }
            }

            if (params.name             !== undefined) { fields.push(`name = ?`);             values.push(params.name); }
            if (params.description      !== undefined) { fields.push(`description = ?`);      values.push(params.description); }
            if (params.level            !== undefined) { fields.push(`level = ?`);            values.push(params.level); }
            if (params.enabled          !== undefined) { fields.push(`enabled = ?`);          values.push(params.enabled); }
            if (params.message_template !== undefined) { fields.push(`message_template = ?`); values.push(params.message_template); }

            if (fields.length === 0) return {};

            values.push(params.alert_id);
            await app.Database.run(
                `UPDATE alert_ SET ${fields.join(', ')} WHERE alert_id = ?`,
                values
            );
            await app.Notification._loadAlerts();
            return {};
        },

        [COMMANDS.ALERT_DELETE]: async (params, user) => {
            requireParams(params, ['alert_id']);
            // System alert packages are wired to stable keys (node.offline,
            // system.fault, …) — deleting one would cascade away its actions
            // and permanently silence that event.
            const sys = await app.Database.get(
                `SELECT 1 FROM alert_ WHERE alert_id = ? AND system_key IS NOT NULL`,
                [params.alert_id]
            );
            if (sys) {
                throw new CommandError(ERRORS.INVALID_OPERATION,
                    'System alerts cannot be deleted — deactivate them instead');
            }
            await app.Database.run(
                `DELETE FROM alert_ WHERE alert_id = ?`,
                [params.alert_id]
            );
            // Remove this alert's links from any owner (watches + modes).
            await app.Database.run(
                `DELETE FROM action WHERE action_cid = ?`,
                [params.alert_id]
            );
            await app.Notification._loadAlerts();
            await app.Notification._loadSystemAlerts();
            await app.Notification._loadAlertActions();
            return {};
        },

        [COMMANDS.ALERT_ACTION_UPSERT]: async (params, user) => {
            requireParams(params, ['alert_id', 'action_type']);

            const is_update = !!params.action_id;
            const action_id = is_update ? params.action_id : buildCid(ENTITY.ACTION);

            if (is_update) {
                // `enabled` rides the upsert like every other field, because the
                // editor is buffered: a slide-to-disable has to survive the same
                // Save that carries the rest of the row, and be discarded by the
                // same Cancel.
                //
                // ⚠ COALESCE, not `?? 1`. A caller that doesn't send the flag
                // (the MCP interface, an older client) keeps whatever is stored;
                // defaulting it to 1 would silently switch a parked action back
                // on every time anything else about it was edited — the failure
                // this same column's siblings have hit twice.
                await app.Database.run(
                    `UPDATE alert_action SET
                        action_type      = ?,
                        target_users     = ?,
                        target_role      = ?,
                        user_id          = ?,
                        audio_device_id  = ?,
                        sound_type       = ?,
                        sound_id         = ?,
                        subject_template = ?,
                        volume           = ?,
                        target_cid       = ?,
                        enabled          = COALESCE(?, enabled)
                     WHERE action_id = ?`,
                    [
                        params.action_type,
                        params.target_users     ?? 'specific',
                        params.target_role      ?? null,
                        params.user_id          ?? null,
                        params.audio_device_id  ?? null,
                        params.sound_type       ?? null,
                        params.sound_id         ?? null,
                        params.subject_template ?? null,
                        params.volume           ?? null,
                        params.target_cid       ?? null,
                        params.enabled === undefined ? null : (params.enabled === 0 ? 0 : 1),
                        action_id,
                    ]
                );
            } else {
                await app.Database.run(
                    `INSERT INTO alert_action
                        (action_id, alert_id, action_type, target_users, target_role,
                         user_id, audio_device_id, sound_type, sound_id, subject_template, volume,
                         target_cid, enabled)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        action_id,
                        params.alert_id,
                        params.action_type,
                        params.target_users     ?? 'specific',
                        params.target_role      ?? null,
                        params.user_id          ?? null,
                        params.audio_device_id  ?? null,
                        params.sound_type       ?? null,
                        params.sound_id         ?? null,
                        params.subject_template ?? null,
                        params.volume           ?? null,
                        params.target_cid       ?? null,
                        params.enabled === 0 ? 0 : 1,
                    ]
                );
            }

            await app.Notification._loadAlertActions();
            const row = await app.Database.get(
                `SELECT * FROM alert_action WHERE action_id = ?`, [action_id]
            );
            return { action: row };
        },

        [COMMANDS.ALERT_ACTION_DELETE]: async (params, user) => {
            requireParams(params, ['action_id']);

            const action = await app.Database.get(
                `SELECT alert_id FROM alert_action WHERE action_id = ?`, [params.action_id]
            );
            if (!action) throw new CommandError(ERRORS.NOT_FOUND, 'Action not found');

            await app.Database.run(
                `DELETE FROM alert_action WHERE action_id = ?`, [params.action_id]
            );
            await app.Notification._loadAlertActions();
            return { action_id: params.action_id };
        },

        // Switchable on EVERY alert, including system ones — a system alert's
        // actions are the only part of it a user may turn off, and the whole
        // reason ALERT_UPDATE can refuse `enabled` without taking away control.
        [COMMANDS.ALERT_ACTION_TOGGLE]: async (params, user) => {
            requireParams(params, ['action_id', 'enabled']);

            await app.Database.run(
                `UPDATE alert_action SET enabled = ? WHERE action_id = ?`,
                [params.enabled, params.action_id]
            );
            await app.Notification._loadAlertActions();
            return { action_id: params.action_id, enabled: params.enabled };
        },

        [COMMANDS.ALERT_TEST]: async (params, user) => {
            requireParams(params, ['alert_id']);

            // Use a Proxy as context so any {token} in the message template
            // renders as the token name itself rather than an unresolved placeholder.
            const context = new Proxy({}, { get: (_, key) => String(key) });
            await app.Notification.fire(params.alert_id, context);
            return {};
        },

    };
}
