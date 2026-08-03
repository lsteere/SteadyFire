// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// NOTIFICATION
// ============================================================================
// Single entry point for all alert output: push notifications, audio playback,
// email, and future channels (SMS).
//
// Mounted on App.Notification. Called by the Routine engine and any other
// component that needs to fire an alert.
//
// Memory maps loaded at startup (nothing queries these tables again at runtime):
//   ALERTS         — alert_id           → alert row
//   ALERT_ACTIONS  — alert_id           → [ alert_action rows ]
//   CHANNELS       — user_id            → [ notification_channel rows ]
//   PREFS          — user_id            → [ notification_pref rows ]
//   SOUNDS         — sound_id           → sound_library row
//   USERS          — user_id            → user_account row
//
// Audio devices are NOT loaded here — they live in config.json under
// `audio_devices` and are read on demand by _dispatch().
//
// Does NOT know about:
//   - Protocol wire formats
//   - WebSocket transport
//   - Watch evaluation or routine sequencing
// ============================================================================

import { spawn }             from 'child_process';
import { Transform }         from 'stream';
import fs                    from 'fs';
import nodemailer            from 'nodemailer';
import { log, buildCid, scrubCids } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { EVENTS }            from '../../../shared/Shared.js';
import { SITUATIONS, LEVEL, RESPONSE, OFFLINE_ALERT_KEY } from '../../../shared/Severity.js';

// Alert/pref priority ladder for min_priority comparisons in _isSuppressed().
const _PRIORITY_RANK = { low: 0, normal: 1, high: 2, urgent: 3 };

// Placeholder names retired by the trigger→watch rename, mapped to their current
// context keys. Alert templates are authored by users and may still carry the old
// vocabulary (typed from memory, copied from older notes); resolving them here
// keeps every existing template working instead of rendering a literal
// "{triggering_device_name}" into someone's phone notification.
const _LEGACY_PLACEHOLDERS = {
    triggering_device_name:  'source_device_name',
    triggering_group_cid:    'source_group_cid',
    triggering_group_name:   'source_group_name',
    triggering_cluster_cid:  'source_cluster_cid',
    triggering_attribute_id: 'source_attribute_id',
    triggering_value:        'source_value',
};

export class Notification {
    constructor(App) {
        this.App = App;

        // In-memory maps — populated by initialize()
        this.ALERTS        = new Map();
        this.SYSTEM_ALERTS = new Map();   // key → alert_id
        this.ALERT_ACTIONS = new Map();
        this.CHANNELS      = new Map();
        this.PREFS         = new Map();
        this.SOUNDS        = new Map();
        this.USERS         = new Map();

        // Sender dispatch table — keyed by action_type
        this._senders = {
            audio:            (action, alert, context) => this._sendAudio(action, alert, context),
            email:            (action, alert, context) => this._sendEmail(action, alert, context),
            sms:              (action, alert, context) => this._sendSms(action, alert, context),
            app_notification: (action, alert, context) => this._sendAppNotification(action, alert, context),
        };

        this._emailTransporter = null;

        // Last positive evidence about email delivery: true = a verify or a send
        // succeeded, false = one was refused, null = never exercised. Read by the
        // health monitor via emailHealthy(). See _initEmailTransporter.
        this._emailHealthy = null;

        // Path to the optional Piper TTS binary (installed by the operator, not the installer).
        this._PIPER_BIN = this.App.config?.piper_bin || '/usr/local/bin/piper';

        // Repeat-suppression: dedup key → last-fired ms. See fire().
        this._recentAlerts = new Map();
    }

    // ========================================================================
    // INITIALIZE — load all active records into memory at startup
    // ========================================================================

    async initialize() {
        try {
            await Promise.all([
                this._loadAlerts(),
                this._loadSystemAlerts(),
                this._loadAlertActions(),
                this._loadChannels(),
                this._loadPrefs(),
                this._loadSounds(),
                this._loadUsers(),
            ]);

            this._initEmailTransporter();

            log(this.App, 'INFO', 'Notification', 'Initialized — all tables loaded into memory');
        } catch (error) {
            log(this.App, 'ERROR', 'Notification', 'Failed to initialize', error);
        }
    }

    /**
     * Shared loader: run a query and rebuild one memory map from the rows.
     * Never throws — a failed load logs and leaves the map cleared.
     *
     * @param {string}   label    plural label for the log line ("alert(s)")
     * @param {string}   sql
     * @param {Map}      map      target map (cleared then refilled)
     * @param {function} keyOf    row → map key
     * @param {object}   [opts]
     *   grouped  map values are arrays of rows sharing a key (default false)
     *   valOf    row → map value (default: the row itself)
     */
    async _loadTable(label, sql, map, keyOf, { grouped = false, valOf = (row) => row } = {}) {
        try {
            const rows = await this.App.Database.all(sql);
            map.clear();
            for (const row of rows) {
                const key = keyOf(row);
                if (grouped) {
                    if (!map.has(key)) map.set(key, []);
                    map.get(key).push(valOf(row));
                } else {
                    map.set(key, valOf(row));
                }
            }
            log(this.App, 'INFO', 'Notification', `Loaded ${rows.length} ${label}`);
        } catch (error) {
            log(this.App, 'ERROR', 'Notification', `Failed to load ${label}`, error);
        }
    }

    _loadAlerts() {
        return this._loadTable('alert(s)',
            `SELECT * FROM alert_ WHERE enabled = 1`,
            this.ALERTS, r => r.alert_id);
    }

    _loadSystemAlerts() {
        return this._loadTable('system alert key(s)',
            `SELECT system_key, alert_id FROM alert_ WHERE system_key IS NOT NULL`,
            this.SYSTEM_ALERTS, r => r.system_key, { valOf: r => r.alert_id });
    }

    _loadAlertActions() {
        return this._loadTable('alert action(s)',
            `SELECT * FROM alert_action WHERE enabled = 1`,
            this.ALERT_ACTIONS, r => r.alert_id, { grouped: true });
    }

    _loadChannels() {
        return this._loadTable('notification channel(s)',
            `SELECT * FROM notification_channel WHERE is_active = 1`,
            this.CHANNELS, r => r.user_id, { grouped: true });
    }

    _loadPrefs() {
        // Load ALL rows (not just active) so the delivery gate can tell
        // "explicitly turned off" from "never configured" (opt-out model).
        return this._loadTable('notification pref(s)',
            `SELECT * FROM notification_pref`,
            this.PREFS, r => r.user_id, { grouped: true });
    }

    _loadSounds() {
        return this._loadTable('sound(s)',
            `SELECT * FROM sound_library WHERE is_active = 1`,
            this.SOUNDS, r => r.sound_id);
    }

    _loadUsers() {
        // Only what delivery decisions need (role checks, quiet-hours settings).
        // Deliberately excludes password_hash — no secrets in a long-lived map.
        return this._loadTable('user(s)',
            `SELECT user_id, role, settings FROM user_account`,
            this.USERS, r => r.user_id);
    }

    // ========================================================================
    // PUBLIC ENTRY POINT
    // ========================================================================

    /**
     * Watch an alert by ID. Fans out to all active actions for that alert.
     * Called by Routine and any other component that needs to fire an alert.
     *
     * @param {string} alert_id
     * @param {object} [context]  TTS template variables: { location, node_name, ... }
     */
    async fire(alert_id, context = {}) {
        const alert = this.ALERTS.get(alert_id);
        if (!alert) {
            log(this.App, 'WARN', 'Notification', `Alert not found or inactive: ${alert_id}`);
            return;
        }

        // ★ Every active action on the alert fires. Nothing filters this list.
        // A caller used to be able to pass allowed_channels and mask out
        // channels the alert declared — that is how config.severity_routing (and
        // briefly a hardcoded constant) overrode a package the user had set up,
        // from somewhere they could not see. An alert is the user's statement of
        // what should happen; the only question anything else gets to answer is
        // WHETHER to fire it (see _route).
        const actions = this.ALERT_ACTIONS.get(alert_id) || [];
        if (actions.length === 0) {
            log(this.App, 'WARN', 'Notification', `Alert "${alert.name}" has no active actions`);
            return;
        }

        if (this._isRepeatSuppressed(alert, context)) return;

        log(this.App, 'INFO', 'Notification',
            `Firing alert "${alert.name}" (${actions.length} action(s))`);

        // Fan channels out concurrently so a hung SMTP send can't delay the
        // audio annunciator of the same alert. Audio actions stay serial
        // relative to EACH OTHER (concurrent aplay on one device collides),
        // but run alongside the rest. _dispatch never throws.
        const audio_actions = actions.filter(a => a.action_type === 'audio');
        const other_actions = actions.filter(a => a.action_type !== 'audio');
        await Promise.allSettled([
            ...other_actions.map(a => this._dispatch(a, alert, context)),
            (async () => {
                for (const a of audio_actions) await this._dispatch(a, alert, context);
            })(),
        ]);
    }

    /**
     * Repeat-suppression gate for SYSTEM alerts (event_type 'system'): the same
     * alert with the same resolved message within the cooldown window fires
     * once, then goes log-only. Stops error/flap storms (a failing component
     * logging ERROR every few seconds) from sending an email per occurrence.
     * Routine-fired alerts are exempt — repeats there are intentional. So are
     * emergencies and explicit bypasses.
     *
     * Window: config notification_defaults.repeat_suppress_seconds (default 300).
     */
    _isRepeatSuppressed(alert, context) {
        if (context.event_type !== 'system') return false;
        if (alert.is_emergency || context.bypass_suppression) return false;

        const window_ms = (this.App.config?.notification_defaults?.repeat_suppress_seconds ?? 300) * 1000;
        if (window_ms <= 0) return false;

        const now = Date.now();
        const key = `${alert.alert_id}|${this._resolveTts(alert.message_template || alert.name, context)}`;
        const last = this._recentAlerts.get(key);
        if (last && now - last < window_ms) {
            log(this.App, 'INFO', 'Notification',
                `Suppressed repeat of "${alert.name}" (${Math.round((now - last) / 1000)}s since last)`);
            return true;
        }

        this._recentAlerts.set(key, now);
        if (this._recentAlerts.size > 200) {
            for (const [k, t] of this._recentAlerts) {
                if (now - t >= window_ms) this._recentAlerts.delete(k);
            }
        }
        return false;
    }

    /**
     * Watch a system alert by its stable key (e.g. 'node.offline').
     * Keys live in alert_.system_key — decoupled from display names.
     *
     * @param {string} key
     * @param {object} [context]
     */
    async fireSystem(key, context = {}) {
        const alert_id = this.SYSTEM_ALERTS.get(key);
        if (!alert_id) {
            log(this.App, 'WARN', 'Notification', `System alert key not found: "${key}"`);
            return;
        }
        await this.fire(alert_id, { event_type: 'system', ...context });
    }

    /**
     * Decide WHETHER to speak about a situation at all — or null to stay silent.
     *
     * ★ WHETHER, and nothing else. What the alert actually does — which
     * channels, which users, which sound, which speaker, what volume, whether it
     * bypasses quiet hours — belongs to the ALERT, and the alert belongs to the
     * user. There is one system alert per condition and it is editable; nothing
     * here second-guesses it.
     *
     * That is a deliberate retreat from two previous designs, both of which
     * overrode the user's own alert from somewhere they could not see:
     *   · `config.severity_routing` — a grid of checkboxes on Server Config that
     *     masked out channels the alert declared.
     *   · A hardcoded constant that did the same thing with no way to change it
     *     at all, which was worse.
     * Both answered "how loud" twice and let the second answer win.
     *
     * What legitimately survives is the RESPONSE the user picked on the device
     * or subsystem, because that is the one question the alert genuinely cannot
     * answer: an alert cannot know that THIS light going offline is not worth
     * mentioning while THAT freezer is. Ignore and Just show it stay silent;
     * everything from Notify me up fires the alert exactly as written.
     *
     * @param {string[]} situations SITUATIONS keys describing what is wrong
     * @param {string}   response   the RESPONSE the user chose (device or system)
     * @returns {{level: number}|null} null to stay silent
     */
    _route(situations, response) {
        const { level } = this.App.Severity.resolve(situations, response);
        // 0 "Ignore" and 1 "Just show it" are visible in the UI and tell nobody.
        if (level < LEVEL.SERIOUS) return null;
        return { level };
    }

    /**
     * Fire an offline / recovered alert for a node according to the SEVERITY of
     * it being offline, and the house routing policy in config.json.
     *
     * @param {string} response the device's own RESPONSE (node.importance)
     * @param {string} phase    'offline' | 'recovered'
     * @param {object} context  template tokens (node_name, node_cid, ...)
     */
    async fireOffline(response, phase, context = {}) {
        const route = this._route([SITUATIONS.NODE_OFFLINE], response);
        if (!route) return;

        // Notify me and Wake me are two DIFFERENT editable alerts, which is how a
        // user says what each of those words means. The mapping is shared so the
        // device's own picker can NAME the alert it is about to tie you to —
        // an inline ternary here meant that promise was only in the server.
        const key = phase === 'offline'
            ? (OFFLINE_ALERT_KEY[response] ?? OFFLINE_ALERT_KEY[RESPONSE.NOTIFY])
            : 'node.online';

        await this.fireSystem(key, {
            // Expose the canonical {source_device_name} token (the only
            // "Device Name" token in the picker / TEMPLATE_TOKENS) alongside the
            // legacy {node_name} the seeded templates use, so a user who edits an
            // offline/online alert with the documented token gets the name, not
            // the literal placeholder.
            source_device_name: context.node_name,
            ...context,
        });
    }

    /**
     * Fire a SUBSYSTEM transition alert — matterjs-server, the YoLink cloud
     * link, the network, the Thread border router.
     *
     * HealthMonitor is the only caller, and that is the point. It debounces:
     * a subsystem must fail `fail_threshold` consecutive probes before this is
     * reached, and it is reached ONCE per confirmed transition. That is the
     * whole difference from what this replaces — the retired path alerted from
     * every ERROR line a retry loop produced, so one flaky cloud link could
     * email the admins a hundred times for a single outage.
     *
     * ★ There is no per-subsystem loudness setting, and that is deliberate.
     * Each subsystem has its OWN editable alert — "Matter Server Unreachable",
     * "Network Restored" — which already carries an on/off switch, a channel
     * list, targets, a sound and a priority. A second knob in a settings page
     * could only contradict it. A subsystem the user does not want to hear
     * about is one whose alert they turn off, in the place that names it.
     *
     * @param {string} name  subsystem key ('matter', 'yolink', ...)
     * @param {string} phase 'offline' | 'recovered'
     */
    async fireSubsystem(name, phase) {
        // SUBSYSTEM_DOWN resolves BOTH phases: recovering is exactly as
        // newsworthy as failing — the same reason fireOffline resolves
        // NODE_OFFLINE for 'recovered'. Its level is a constant, so this is
        // really just "is there anything to say" — and there always is.
        const route = this._route([SITUATIONS.SUBSYSTEM_DOWN]);
        if (!route) return;

        const key = `${name}.${phase === 'offline' ? 'unreachable' : 'reachable'}`;
        await this.fireSystem(key);
    }

    /**
     * Fire the alert for a SYSTEM FAULT — the server failed at something it
     * cannot retry its way out of, and a person has to look.
     *
     * This is the deliberate replacement for the retired "every ERROR log
     * raises an alert" behaviour, and the difference that matters is that it is
     * CALLED, never triggered. A log level cannot tell a self-healing reconnect
     * apart from a corrupted database — a call site can, because someone
     * decided. Keep the call sites few: anything a retry or a debounce already
     * covers is a log line, not a fault.
     *
     * Loudness is the "System Fault" alert's own business, like every other
     * system condition — see fireSubsystem.
     *
     * @param {object} context template tokens ({category}, {message})
     */
    async fireFault(context = {}) {
        const route = this._route([SITUATIONS.SYSTEM_FAULT]);
        if (!route) return;

        // system_key IS the situation key, as with conditions — no lookup table
        // between detecting something and announcing it.
        await this.fireSystem(SITUATIONS.SYSTEM_FAULT, {
            ...context,
        });
    }

    /**
     * Send a test through the given channel.
     *
     * Email:
     *   force: false — probe only, returns { recipient } without sending.
     *   force: true  — sends test email, returns { recipient }.
     *
     * Audio:
     *   options.sound_type  'tts' | 'chime' | 'alarm' | 'file'
     *   options.text        TTS message (sound_type 'tts')
     *   options.sound_id    sound_library ID (sound_type 'file')
     *   Returns {}.
     *
     * @param {string}  channel_type  'email' | 'audio'
     * @param {string}  user_id       Required for email; unused for audio
     * @param {boolean} force
     * @param {object}  options       Extra params for audio tests
     * @returns {Promise<object>}
     */
    async test(channel_type, user_id, force = true, options = {}) {
        if (channel_type === 'email') {
            if (!this._emailTransporter) {
                throw new Error('Email not configured — check EMAIL_PASSWORD and config.json email section');
            }

            const channels = (this.CHANNELS.get(user_id) || [])
                .filter(ch => ch.channel_type === 'email');

            if (channels.length === 0) {
                throw new Error('No email channel configured for this user');
            }

            const recipient = channels[0].address;

            if (!force) return { recipient };

            const cfg = this.App.config.email;
            await this._emailTransporter.sendMail({
                from:    cfg.from || cfg.user,
                to:      recipient,
                subject: 'Rapidfyer Test Notification',
                text:    'This is a test notification from your Rapidfyer home automation system.',
            });

            log(this.App, 'INFO', 'Notification', `Test email sent to ${recipient}`);
            return { recipient };
        }

        if (channel_type === 'audio') {
            const { sound_type = 'chime', text, sound_id, alsa_device = null, piper_model = null, volume: vol = null, start_silence_ms = 0 } = options;
            const volume = vol ?? this.App.config?.default_volume ?? 80;

            if (sound_type === 'tts') {
                const message = (text || '').trim() || 'Rapidfyer test notification';
                log(this.App, 'INFO', 'Notification', `Audio test: TTS "${message}"`);
                await this._playTts(message, volume, alsa_device, piper_model, start_silence_ms);
                return {};
            }

            if (sound_type === 'chime' || sound_type === 'alarm') {
                const sounds_dir = this.App.config?.sounds_dir || './sounds';
                const file_path  = `${sounds_dir}/${sound_type}.wav`;
                log(this.App, 'INFO', 'Notification', `Audio test: playing ${sound_type} (${file_path})`);
                await this._playFile(file_path, volume, alsa_device);
                return {};
            }

            if (sound_type === 'file') {
                if (!sound_id) throw new Error('audio test with sound_type "file" requires sound_id');
                const sound = this.SOUNDS.get(sound_id);
                if (!sound) throw new Error(`Sound not found in library: ${sound_id}`);
                log(this.App, 'INFO', 'Notification', `Audio test: playing sound library "${sound.name}" (${sound.file_path})`);
                await this._playFile(sound.file_path, volume, alsa_device);
                return {};
            }

            throw new Error(`Unknown sound_type for audio test: "${sound_type}"`);
        }

        throw new Error(`Test not implemented for channel type: ${channel_type}`);
    }

    // ========================================================================
    // PRIVATE DISPATCH
    // ========================================================================

    /**
     * Write one delivery-outcome row to notification_log. Thin wrapper around
     * _log() that fills the fields every channel sender repeats (alert id/name,
     * priority, event_type) so call sites only state what differs.
     */
    _logOutcome(alert, channel_type, status, { user_id = null, title = null, message = '', error_msg = null } = {}) {
        return this._log({
            user_id,
            alert_id:     alert.alert_id,
            channel_type,
            event_type:   'alert',
            title:        title ?? alert.name,
            message,
            priority:     alert.priority,
            status,
            error_msg,
        });
    }

    /**
     * Why a channel cannot deliver right now, or null when it can. The reason is
     * a sentence, because it is written straight into the outcome log and read
     * by a person asking why they got no email.
     *
     * ⚠ "Not available" here means NOT CONFIGURED or NOT BUILT — a standing
     * fact about this install, not a delivery that went wrong. A configured
     * channel that fails mid-send is a real failure and must not come through
     * here; it belongs in the sender's own catch.
     *
     * The interactive paths (test(), sendDirectEmail()) deliberately keep their
     * own throws instead of calling this: someone who presses "send test email"
     * has asked a direct question and is owed an error, not a silent skip.
     */
    channelUnavailable(action_type) {
        if (action_type === 'email' && !this._emailTransporter) {
            return 'Email is not configured on this server';
        }
        if (action_type === 'sms') {
            return 'SMS delivery is not available yet';
        }
        return null;
    }

    /**
     * Route a single action to its sender. Applies suppression checks unless
     * the alert is marked is_emergency. Logs every outcome.
     */
    async _dispatch(action, alert, context) {
        // ★ A CHANNEL THAT WAS NEVER SET UP HAS NOT FAILED. Email is optional —
        // a fresh install has no SMTP credentials and that is a normal, complete
        // configuration. Dispatch used to hand the action to the sender anyway,
        // which threw, which logged an ERROR and wrote a `failed` outcome row for
        // every alert on every fire, forever. A new user's first impression of a
        // healthy system was a log full of email errors.
        //
        // `skipped` is the word the outcome log already uses for "we did not
        // even try, and that is correct" — the same one an unknown action_type
        // gets below. Checked HERE rather than in each sender so every channel
        // answers the question the same way; SMS, which is not implemented at
        // all, was producing the identical false failure.
        const unavailable = this.channelUnavailable(action.action_type);
        if (unavailable) {
            log(this.App, 'INFO', 'Notification',
                `Skipped "${action.action_type}" for alert "${alert.name}": ${unavailable}`);
            await this._logOutcome(alert, action.action_type, 'skipped', {
                user_id:   action.user_id ?? null,
                error_msg: unavailable,
            });
            return;
        }

        const sender = this._senders[action.action_type];
        if (!sender) {
            log(this.App, 'WARN', 'Notification',
                `Unknown action_type "${action.action_type}" for alert "${alert.name}" — skipping`);
            await this._logOutcome(alert, action.action_type, 'skipped', {
                user_id:   action.user_id ?? null,
                error_msg: `Unknown action_type: ${action.action_type}`,
            });
            return;
        }

        try {
            await sender(action, alert, context);
            log(this.App, 'INFO', 'Notification',
                `Dispatched "${action.action_type}" for alert "${alert.name}"`);
        } catch (error) {
            log(this.App, 'ERROR', 'Notification',
                `Failed to dispatch "${action.action_type}" for alert "${alert.name}"`, error);
            await this._logOutcome(alert, action.action_type, 'failed', {
                user_id:   action.user_id ?? null,
                error_msg: error.message,
            });
        }
    }


    // ========================================================================
    // ROLE HELPERS
    // ========================================================================

    /**
     * Returns true if the user sits at or above the given role on the tier
     * ladder — targeting 'admin' also reaches 'dev'. Off-ladder identities
     * (e.g. 'ai') match only themselves. Ladder logic lives in Authz.
     */
    _userHasRole(user_id, role) {
        const user = this.USERS.get(user_id);
        if (!user || !user.role) return false;
        return this.App.Authz.roleAtLeast(user.role, role);
    }

    /**
     * Returns all user_ids where the user has the given role.
     */
    _getUsersByRole(role) {
        const result = [];
        for (const [user_id] of this.USERS) {
            if (this._userHasRole(user_id, role)) {
                result.push(user_id);
            }
        }
        return result;
    }

    /**
     * Like _getAllEmailUsers() but pre-filtered to users matching role.
     */
    _getRoleEmailUsers(role) {
        const role_user_ids = this._getUsersByRole(role);
        const eligible = [];
        for (const user_id of role_user_ids) {
            const channels = this.CHANNELS.get(user_id) || [];
            if (channels.some(ch => ch.channel_type === 'email')) {
                eligible.push(user_id);
            }
        }
        return eligible;
    }

    // ========================================================================
    // AUDIO
    // ========================================================================

    async _sendAudio(action, alert, context) {
        const audio_payload = {
            sound_type:    action.sound_type,
            sound_id:      action.sound_id,
            tts_template:  alert.message_template,   // shared message from the alert level
            volume:        action.volume ?? this.App.config?.default_volume ?? 80,
            context,
            // alsa_device and piper_model are filled in per-device below
            alsa_device:   null,
            piper_model:   null,
        };

        // Audio devices live in config.json (config.audio_devices), not the DB.
        // Each entry: { id, name, user_name, alsa_device }
        // Normalise them into the shape _sendToDevice expects.
        const config_devices = (this.App.config?.audio_devices ?? []).map(d => ({
            audio_device_id:  d.id,
            name:             d.user_name ?? d.name ?? d.id,
            device_type:      'local',
            alsa_device:      d.alsa_device      ?? null,
            piper_model:      null,
            start_silence_ms: d.start_silence_ms ?? 0,
        }));

        // Determine target devices:
        //   0. Raw ALSA override (set on the alert action)
        //   1. Specific device selected on the action (most common case)
        //   2. The configured default device
        //   3. All configured devices
        let target_devices;
        if (action.alsa_override) {
            target_devices = [{
                audio_device_id:  null,
                name:             action.alsa_override,
                device_type:      'local',
                alsa_device:      action.alsa_override,
                piper_model:      null,
                start_silence_ms: 0,
            }];
        } else if (action.audio_device_id) {
            const device = config_devices.find(d => d.audio_device_id === action.audio_device_id);
            target_devices = device ? [device] : [];
        } else {
            const default_id = this.App.config?.default_audio_device ?? null;
            const default_device = default_id
                ? config_devices.find(d => d.audio_device_id === default_id)
                : null;
            target_devices = default_device ? [default_device] : config_devices;
        }

        if (target_devices.length === 0) {
            log(this.App, 'WARN', 'Notification',
                `Audio for alert "${alert.name}": no active audio devices found`);
        }

        for (const audio_device of target_devices) {
            try {
                await this._sendToDevice(audio_device, audio_payload);
                await this._logOutcome(alert, 'audio', 'sent', {
                    message: audio_payload.tts_template || audio_payload.sound_type || '',
                });
            } catch (error) {
                log(this.App, 'ERROR', 'Notification',
                    `Audio failed on device "${audio_device.name}": ${error.message}`);
                await this._logOutcome(alert, 'audio', 'failed', { error_msg: error.message });
            }
        }
    }

    // ========================================================================
    // EMAIL
    // ========================================================================

    _initEmailTransporter() {
        const cfg = this.App.config?.email;
        if (!cfg?.host || !cfg?.user) {
            // INFO, not WARN. On a fresh install this is the normal state, and a
            // warning about a thing the user never asked for reads as a fault.
            log(this.App, 'INFO', 'Notification', 'Email not configured — email notifications disabled');
            return;
        }
        const password = process.env.EMAIL_PASSWORD;
        if (!password) {
            log(this.App, 'INFO', 'Notification', 'EMAIL_PASSWORD not set — email notifications disabled');
            return;
        }

        this._emailTransporter = nodemailer.createTransport({
            host:   cfg.host,
            port:   cfg.port   ?? 587,
            secure: cfg.secure ?? false,
            auth: {
                user: cfg.user,
                pass: password,
            },
        });

        log(this.App, 'INFO', 'Notification', `Email transporter ready (${cfg.host}:${cfg.port ?? 587})`);

        // Credentials are checked ONCE here — at startup and again whenever the
        // email config is saved (Config.js re-inits) — and never on a timer. A
        // verify is a real SMTP connection; doing it every health poll would
        // hammer the provider (and some rate-limit or flag it) to answer a
        // question whose answer almost never changes. What DOES change is
        // reported for free by actual sends, below.
        //
        // ⚠ Deliberately not awaited: a slow or hanging SMTP host must not delay
        // boot or a config save. Same lesson as the matterjs-server status hang.
        this._emailHealthy = null;
        this._emailTransporter.verify()
            .then(() => { this._emailHealthy = true; })
            .catch(err => {
                this._emailHealthy = false;
                log(this.App, 'WARN', 'Notification',
                    `Email credentials rejected by ${cfg.host}: ${err.message}`);
            });
    }

    // Is email believed deliverable? TRUE unless we hold positive evidence of a
    // problem — a rejected verify, or a send that actually failed. Configured
    // but never exercised reads healthy: absence of evidence is not evidence.
    //
    // Says nothing about whether email is CONFIGURED — that is
    // channelUnavailable('email'), and the two must not be collapsed. Not set up
    // is not_configured; set up and refusing us is down.
    emailHealthy() {
        return this._emailHealthy !== false;
    }

    /**
     * Send a single transactional email directly (not tied to an alert).
     * Reuses the shared SMTP transporter and config.email "from". Used for
     * account invites and password-reset links.
     *
     * @param {object} opts
     * @param {string} opts.to       recipient email address
     * @param {string} opts.subject
     * @param {string} opts.text     plain-text body
     */
    async sendDirectEmail({ to, subject, text }) {
        if (!this._emailTransporter) {
            throw new Error('Email not configured — cannot send invite/reset email');
        }
        const cfg  = this.App.config.email;
        const from = cfg.from || cfg.user;
        await this._emailTransporter.sendMail({ from, to, subject, text });
        log(this.App, 'INFO', 'Notification', `Direct email sent to ${to}`);
    }

    async _sendEmail(action, alert, context) {
        if (!this._emailTransporter) {
            throw new Error('Email transporter not configured');
        }

        const cfg     = this.App.config.email;
        const from    = cfg.from || cfg.user;
        const subject = await this._renderText(action.subject_template || alert.name, context);
        let   body    = await this._renderText(alert.message_template  || alert.name, context);

        // Every alert carries the time it fired, alongside the message.
        body += `\n\nTime: ${new Date().toLocaleString()}`;

        // Deep-link to the device page so the recipient can act (e.g. reclassify
        // a noisy device's offline tier) straight from the notification.
        const base = this.App.getPublicUrl();
        if (base && context.node_cid) {
            body += `\n\nView device: ${base}/?device=${encodeURIComponent(context.node_cid)}`;
        }

        const target_users = action.target_users || 'specific';
        let user_ids;
        if (target_users === 'all') {
            user_ids = this._getAllEmailUsers();
        } else if (target_users === 'role') {
            user_ids = this._getRoleEmailUsers(action.target_role);
        } else if (target_users === 'ids') {
            // Explicit list of user_ids set on the alert action
            user_ids = action.user_ids || [];
        } else {
            user_ids = action.user_id ? [action.user_id] : [];
        }

        if (user_ids.length === 0) {
            log(this.App, 'WARN', 'Notification',
                `Email for alert "${alert.name}": no eligible users found`);
            return;
        }

        // Recipients are independent — send concurrently so one slow SMTP
        // round-trip doesn't serialize the rest.
        await Promise.allSettled(user_ids.map(async user_id => {
            if (this._isSuppressed('email', alert, user_id, context)) {
                await this._logOutcome(alert, 'email', 'suppressed', {
                    user_id, title: subject, message: body,
                });
                log(this.App, 'INFO', 'Notification',
                    `Email suppressed for user ${user_id} (alert "${alert.name}")`);
                return;
            }

            const user_channels = (this.CHANNELS.get(user_id) || [])
                .filter(ch => ch.channel_type === 'email');

            for (const channel of user_channels) {
                const to = channel.address;

                try {
                    await this._emailTransporter.sendMail({ from, to, subject, text: body });
                    // Real deliveries are the health signal the monitor runs on —
                    // cheaper and more truthful than any probe, because this is
                    // the actual thing we need email to do.
                    this._emailHealthy = true;
                    await this._logOutcome(alert, 'email', 'sent', {
                        user_id, title: subject, message: body,
                    });
                    log(this.App, 'INFO', 'Notification',
                        `Email sent to ${to} for alert "${alert.name}"`);
                } catch (error) {
                    this._emailHealthy = false;
                    log(this.App, 'ERROR', 'Notification',
                        `Email failed for ${to}: ${error.message}`);
                    await this._logOutcome(alert, 'email', 'failed', {
                        user_id, title: subject, message: body, error_msg: error.message,
                    });
                }
            }
        }));
    }

    /**
     * Collect all user_ids that have at least one active email channel.
     */
    _getAllEmailUsers() {
        const eligible = [];
        for (const [user_id, channels] of this.CHANNELS) {
            if (channels.some(ch => ch.channel_type === 'email')) {
                eligible.push(user_id);
            }
        }
        return eligible;
    }

    // ========================================================================
    // STUBS
    // ========================================================================

    async _sendSms() {
        throw new Error('SMS notifications not yet implemented');
    }

    // ========================================================================
    // AUDIO INTERNALS
    // ========================================================================

    /**
     * Fill {variable} placeholders in a template string from context.
     * Unresolved placeholders are left as-is so broken templates are visible.
     */
    _resolveTts(template, context) {
        if (!template) return '';
        return template.replace(/\{(\w+)\}/g, (match, key) => {
            const resolved = context[key] !== undefined
                ? context[key]
                : context[_LEGACY_PLACEHOLDERS[key]];
            return resolved !== undefined ? String(resolved) : match;
        });
    }

    /**
     * Resolve a template, then scrub any cids to their "service - location - …"
     * names via the same central resolver logs use — the single chokepoint for
     * user-facing alert text across every channel (email, in-app, audio).
     */
    async _renderText(template, context) {
        return scrubCids(this.App, this._resolveTts(template, context));
    }

    /**
     * Synthesize text via Piper, apply JS gain, and pipe raw PCM to aplay.
     */
    async _playTts(text, volume, alsa_device = null, piper_model = null, start_silence_ms = 0) {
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

            // Some audio hardware (notably HDMI) needs a moment to initialize
            // its signal path before it can play audio. Without this pad the
            // first syllable of TTS gets clipped. Write silent PCM frames first
            // so the hardware is ready by the time speech arrives.
            // Configure per-device via start_silence_ms in config.json.
            if (start_silence_ms > 0) {
                const silence_samples = Math.ceil(sample_rate * start_silence_ms / 1000);
                const silence = Buffer.alloc(silence_samples * 2, 0); // S16_LE = 2 bytes/sample
                aplay.stdin.write(silence);
            }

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
                if (code !== 0) {
                    reject(new Error(`aplay exited ${code}: ${aplay_error.trim()}`));
                } else {
                    resolve();
                }
            });

            piper.on('close', code => {
                if (code !== 0) {
                    log(this.App, 'WARN', 'Notification',
                        `piper exited ${code}: ${piper_error.trim()}`);
                }
            });
        });
    }

    /**
     * Play a WAV file via aplay, reading format from the header and applying JS gain.
     * Walks the RIFF chunk list rather than assuming a canonical 44-byte header —
     * editor-exported WAVs often carry LIST/fact chunks before the data chunk.
     */
    async _playFile(file_path, volume, alsa_device = null) {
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

        // Gain is 16-bit math — other depths play at native volume.
        if (bitDepth === 16) pcm = this._applyGain(pcm, volume);

        // WAV 8-bit is unsigned; 16/24/32 are signed little-endian.
        const fmt  = bitDepth === 8 ? 'U8' : `S${bitDepth}_LE`;
        const args = [
            '-q', '-f', fmt, '-r', String(sampleRate), '-c', String(channels),
            ...(alsa_device ? ['-D', this._resolveDevice(alsa_device)] : []),
        ];

        return new Promise((resolve, reject) => {
            const aplay = spawn('aplay', args);

            let aplay_error = '';
            aplay.stderr.on('data', chunk => { aplay_error += chunk.toString(); });
            aplay.on('error', reject);
            aplay.stdin.on('error', () => {}); // suppress EPIPE

            aplay.on('close', code => {
                if (code !== 0) {
                    reject(new Error(`aplay exited ${code}: ${aplay_error.trim()}`));
                } else {
                    resolve();
                }
            });

            aplay.stdin.write(pcm);
            aplay.stdin.end();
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

    /**
     * Route audio to the correct device based on device_type.
     * Merges the device's ALSA/piper settings into the payload before dispatching.
     */
    async _sendToDevice(audio_device, audio_payload) {
        const payload = {
            ...audio_payload,
            alsa_device:      audio_device.alsa_device      ?? audio_payload.alsa_device      ?? null,
            piper_model:      audio_device.piper_model       ?? audio_payload.piper_model       ?? null,
            start_silence_ms: audio_device.start_silence_ms ?? audio_payload.start_silence_ms ?? 0,
        };

        switch (audio_device.device_type) {
            case 'local':
                await this._sendToLocal(payload);
                break;
            case 'chromecast':
                await this._sendToChromecast(audio_device.address, payload);
                break;
            default:
                throw new Error(`Unknown audio device_type: "${audio_device.device_type}"`);
        }
    }

    /**
     * Send audio to the local sound device via aplay / piper.
     */
    async _sendToLocal(audio_payload) {
        const { sound_type, sound_id, tts_template, volume, context, alsa_device, piper_model, start_silence_ms } = audio_payload;

        if (sound_type === 'tts') {
            const text = await this._renderText(tts_template || '', context);
            if (!text) throw new Error('TTS text is empty after template resolution');
            await this._playTts(text, volume, alsa_device ?? null, piper_model ?? null, start_silence_ms ?? 0);
            return;
        }

        if (sound_type === 'file') {
            const sound = this.SOUNDS.get(sound_id);
            if (!sound) throw new Error(`Sound not found in library: ${sound_id}`);
            await this._playFile(sound.file_path, volume, alsa_device ?? null);
            return;
        }

        // alarm and chime — resolve to hardcoded filenames in sounds dir
        if (sound_type === 'alarm' || sound_type === 'chime') {
            const sounds_dir = this.App.config?.sounds_dir || './sounds';
            const file_path  = `${sounds_dir}/${sound_type}.wav`;
            await this._playFile(file_path, volume, alsa_device ?? null);
            return;
        }

        throw new Error(`Unknown sound_type: "${sound_type}"`);
    }

    /**
     * Chromecast audio — stub for future implementation.
     */
    async _sendToChromecast(address, audio_payload) {
        throw new Error(`Chromecast audio not yet implemented (address: ${address})`);
    }

    // ========================================================================
    // QUIET HOURS
    // ========================================================================

    /**
     * Returns true if the user has quiet hours enabled AND the current time
     * falls within their configured quiet hours window. Reads quiet_hours_active,
     * quiet_start, and quiet_end from user_account.settings JSON. Returns false
     * if quiet_hours_active is 0/false, the times are missing, or the user is
     * not found.
     */
    _isQuietHours(user_id) {
        const user = this.USERS.get(user_id);
        if (!user) return false;

        let settings = user.settings;
        if (typeof settings === 'string') {
            try { settings = JSON.parse(settings); } catch { return false; }
        }

        if (!settings?.quiet_hours_active) return false;

        const quiet_start = settings?.quiet_start;
        const quiet_end   = settings?.quiet_end;
        if (!quiet_start || !quiet_end) return false;

        const now    = new Date();
        const hh     = now.getHours();
        const mm     = now.getMinutes();
        const now_m  = hh * 60 + mm;

        const [start_h, start_m] = quiet_start.split(':').map(Number);
        const [end_h,   end_m]   = quiet_end.split(':').map(Number);
        const start_total = start_h * 60 + start_m;
        const end_total   = end_h   * 60 + end_m;

        // Handle overnight windows (e.g. 22:00 – 07:00)
        if (start_total <= end_total) {
            return now_m >= start_total && now_m < end_total;
        } else {
            return now_m >= start_total || now_m < end_total;
        }
    }

    // ========================================================================
    // PRIORITY
    // ========================================================================

    /**
     * Delivery suppression gate. Returns true when a single notification should
     * be withheld from a recipient.
     *
     * Rules:
     *   - An EXPLICIT context.bypass_suppression (true OR false) wins outright.
     *     The offline-tier policy sets it both ways, so the admin's
     *     bypass_quiet_hours toggle controls delivery even when the alert row
     *     itself is flagged is_emergency.
     *   - Otherwise emergency alerts are never suppressed.
     *   - Audio is a house annunciator with no per-user binding, so it is not
     *     suppressed here (emergency-bypass only, by design).
     *   - For per-user channels (email): opt-out model — deliver unless the user
     *     explicitly turned this event_type+channel off, set a min_priority
     *     above this alert's priority, or is in quiet hours.
     *
     * @param {string} channel_type  'email' | 'audio'
     * @param {object} alert         alert row (uses is_emergency, priority)
     * @param {string} user_id       recipient (per-user channels only)
     * @param {object} [context]     may carry event_type and bypass_suppression
     */
    _isSuppressed(channel_type, alert, user_id, context = {}) {
        if (context.bypass_suppression !== undefined) {
            if (context.bypass_suppression) return false;
            // explicit false → fall through to the normal per-user checks,
            // even for an is_emergency alert row
        } else if (alert?.is_emergency) {
            return false;
        }
        if (channel_type !== 'email') return false;

        const event_type = context.event_type ?? 'system';

        const prefs = this.PREFS.get(user_id) ?? [];
        const pref  = prefs.find(p => p.event_type === event_type && p.channel_type === channel_type);
        if (pref) {
            if (!pref.is_active) return true;            // explicitly turned off
            // Only enforced when the user configured a pref row — users with no
            // row stay on the opt-out default of "deliver everything".
            const min = _PRIORITY_RANK[pref.min_priority] ?? _PRIORITY_RANK.normal;
            const pri = _PRIORITY_RANK[alert?.priority]   ?? _PRIORITY_RANK.normal;
            if (pri < min) return true;                  // below user's floor
        }

        if (this._isQuietHours(user_id)) return true;    // quiet hours

        return false;
    }

    // ========================================================================
    // LOGGING
    // ========================================================================

    /**
     * Write a row to notification_log. Returns the new log_id (or null on error).
     */
    async _log(log_entry) {
        const log_id = buildCid(ENTITY.NOTIF_LOG);
        const sent_at = new Date().toISOString();

        try {
            await this.App.Database.run(
                `INSERT INTO notification_log
                    (log_id, user_id, alert_id, channel_type, event_type,
                     title, message, priority, status, error_msg, sent_at, target_cid)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    log_id,
                    log_entry.user_id   ?? null,
                    log_entry.alert_id  ?? null,
                    log_entry.channel_type,
                    log_entry.event_type,
                    log_entry.title     ?? null,
                    log_entry.message   ?? null,
                    log_entry.priority  ?? null,
                    log_entry.status,
                    log_entry.error_msg ?? null,
                    sent_at,
                    log_entry.target_cid ?? null,
                ]
            );
            return log_id;
        } catch (error) {
            log(this.App, 'ERROR', 'Notification', 'Failed to write notification_log', error);
            return null;
        }
    }

    // ========================================================================
    // APP NOTIFICATION CHANNEL + INBOX
    // ========================================================================
    // The app_notification channel persists a notification_log row and pushes it
    // to connected clients, where it lands on the home-page inbox card until
    // acknowledged. Ack is global (clears for everyone). System alerts
    // (event_type='system') are admin-only — filtered here, not in the card.

    /**
     * Channel sender: post a stored alert to the in-app inbox.
     */
    async _sendAppNotification(action, alert, context) {
        const message = await this._renderText(alert.message_template || alert.name || '', context);
        await this.postAppNotification({
            title:      await this._renderText(alert.name || '', context),
            message,
            priority:   alert.priority,
            event_type: context.event_type ?? 'alert',
            alert_id:   alert.alert_id ?? null,
            user_id:    action?.user_id ?? null,
            target_cid: this._targetCidFromContext(context),
        });
    }

    /**
     * The composite ID the notification is "about", for the in-app inbox's
     * tap-to-open deep link. Picks the most specific navigable subject the
     * execution context carries, in priority order:
     *
     *   1. context.target_cid    — an explicit override from the caller
     *   2. source_group_cid  — the group whose member fired the watch
     *   3. source_cluster_cid— the service (endpoint) whose attribute fired
     *   4. node_cid              — the device (offline/online system alerts)
     *   5. routine_cid           — the routine that posted the notification
     *
     * Returns null when nothing navigable is present (row stays non-clickable).
     * The client's navigateToCid() resolves the cid's kind and opens its page.
     */
    _targetCidFromContext(context = {}) {
        return context.target_cid
            ?? context.source_group_cid
            ?? context.source_cluster_cid
            ?? context.node_cid
            ?? context.routine_cid
            ?? null;
    }

    /**
     * Persist an in-app notification and broadcast it to connected clients.
     * Reusable by both the channel sender and routine "app notification" actions.
     */
    async postAppNotification({ title, message, priority = 'normal', event_type = 'alert', alert_id = null, user_id = null, target_cid = null }) {
        const log_id = await this._log({
            user_id,
            alert_id,
            channel_type: 'app_notification',
            event_type,
            title:        title || 'Notification',
            message,
            priority,
            status:       'delivered',
            target_cid,
        });
        if (!log_id) return null;

        this.App.broadcastEvent(EVENTS.NOTIFICATION_POSTED, {
            log_id, title, message, priority, event_type, target_cid,
        });
        return log_id;
    }

    /**
     * Unacked inbox rows for a user. Non-admins never see system alerts.
     */
    async getInbox(user) {
        const isAdmin = this._userHasRole(user?.user_id, 'admin');
        return this.App.Database.all(
            `SELECT log_id, alert_id, event_type, title, message, priority, sent_at, target_cid
             FROM notification_log
             WHERE channel_type = 'app_notification' AND acked_at IS NULL
               ${isAdmin ? '' : "AND event_type <> 'system'"}
             ORDER BY sent_at DESC`
        );
    }

    /**
     * Acknowledge one inbox row (global). System rows require an admin.
     */
    async ack(log_id, user) {
        const row = await this.App.Database.get(
            `SELECT event_type FROM notification_log
             WHERE log_id = ? AND channel_type = 'app_notification'`, [log_id]);
        if (!row) return false;
        if (row.event_type === 'system' && !this._userHasRole(user?.user_id, 'admin')) {
            throw new Error('Only admins can acknowledge system alerts');
        }
        await this.App.Database.run(
            `UPDATE notification_log SET acked_at = ?, acked_by = ?
             WHERE log_id = ? AND acked_at IS NULL`,
            [new Date().toISOString(), user?.user_id ?? null, log_id]);
        this.App.broadcastEvent(EVENTS.NOTIFICATION_ACKED, { log_id });
        return true;
    }

    /**
     * Acknowledge all visible inbox rows. Non-admins leave system rows untouched.
     */
    async ackAll(user) {
        const isAdmin = this._userHasRole(user?.user_id, 'admin');
        const result = await this.App.Database.run(
            `UPDATE notification_log SET acked_at = ?, acked_by = ?
             WHERE channel_type = 'app_notification' AND acked_at IS NULL
               ${isAdmin ? '' : "AND event_type <> 'system'"}`,
            [new Date().toISOString(), user?.user_id ?? null]);
        this.App.broadcastEvent(EVENTS.NOTIFICATION_ACKED, { all: true });
        return result?.changes ?? 0;
    }
}
