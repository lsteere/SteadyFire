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
//   SOUNDS         — file name          → sound scanned from sounds_dir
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

import fs                    from 'fs';
import path                  from 'path';
import nodemailer            from 'nodemailer';
import { AudioPlayer }       from './AudioPlayer.js';
import { isSoundFile, soundLabel, soundLoops } from '../../../shared/Audio.js';
import { log, buildCid, scrubCids } from '../../../shared/Utils.js';
import { ENTITY, isGroupCid } from '../../../shared/cid.js';
import { EVENTS, ORIGIN }    from '../../../shared/Shared.js';
import { SITUATIONS, LEVEL, RESPONSE, OFFLINE_ALERT_KEY } from '../../../shared/Severity.js';
import { channelUnavailable } from '../../../shared/ChannelAvailability.js';

// The priority ladder that used to live here — { low, normal, high, urgent } —
// is gone with migration 2030. It existed only to turn two words back into
// numbers so they could be compared, and LEVEL is already numeric: that is the
// stated reason it is numeric. The floor it was compared against went too
// (migration 2035): `min_level` was a server-written constant, never a choice.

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
        this.ALERTS          = new Map();
        this.SYSTEM_ALERTS   = new Map();   // key → alert_id    (retires in Phase 5)
        this.SYSTEM_ROUTINES = new Map();   // key → routine_cid (what fireSystem reads)
        this.ALERT_ACTIONS   = new Map();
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

        // The host's sound devices. This class decides WHICH sound an alert
        // wants and who should hear it; the player knows how to make a given
        // sound come out of a given output, and owns the queue that keeps two
        // callers off one speaker. See AudioPlayer.js.
        this.Audio = new AudioPlayer(this.App);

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
                this._loadSystemRoutines(),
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

    /**
     * system_key → routine_cid. The twin of _loadSystemAlerts, and the one
     * fireSystem now reads (migration 2036).
     *
     * ⚠ NOT filtered on `enabled`. A disabled system routine must still be
     * FOUND, so fireSystem can say "it exists and is switched off" rather than
     * "no such key" — those are different faults and only one of them is a bug.
     * executeRoutine does the honouring; this map only answers "which routine".
     */
    _loadSystemRoutines() {
        return this._loadTable('system routine key(s)',
            `SELECT system_key, routine_cid FROM routine WHERE system_key IS NOT NULL`,
            this.SYSTEM_ROUTINES, r => r.system_key, { valOf: r => r.routine_cid });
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

    /**
     * The sounds directory IS the sound library.
     *
     * ★ THERE IS NO TABLE BEHIND THIS ANY MORE, and the argument that ended it
     * is the foreign key it used to have: `alert_action.sound_id` referenced
     * `sound_library(sound_id) ON DELETE SET NULL`, which protected against a
     * library ROW vanishing — something only a hand-edit of the database could
     * do — while the failure that actually happens, somebody deleting the FILE,
     * went straight through unnoticed. It guarded the impossible case and
     * permitted the real one. Everything else the table held is derivable from
     * the directory (the name from the filename, looping from the `_loop`
     * marker) or served an import screen that no longer needs to exist: drop a
     * .wav in and it is playable, which is what a user expected all along.
     *
     * ⚠ SCANNED ONCE, NOT PER PLAY. A readdir is cheap but the alert path is not
     * the place to spend it, and a directory read that fails mid-alarm must not
     * be what decides whether the house makes a noise. Re-scanned on the same
     * reload that re-reads the tables.
     *
     * ⚠ THE MAP IS CLEARED ONLY AFTER THE READ SUCCEEDS, which is what makes a
     * rescan safe to run from a picker. A transient failure then leaves the
     * PREVIOUS list standing rather than emptying the library out from under an
     * alarm that is about to need it; at boot there is nothing to keep, so the
     * same code leaves it empty. Either way the server still starts, every other
     * channel still delivers, and the failure is one line in the log.
     */
    async _loadSounds() {
        const dir = this._soundsDir();
        try {
            const names = (await fs.promises.readdir(dir)).filter(isSoundFile).sort();
            this.SOUNDS.clear();
            for (const file_name of names) {
                this.SOUNDS.set(file_name, {
                    sound_id:    file_name,
                    name:        soundLabel(file_name),
                    file_path:   file_name,
                    is_loopable: soundLoops(file_name) ? 1 : 0,
                });
            }
            log(this.App, 'INFO', 'Notification', `Loaded ${names.length} sound(s) from ${dir}`);
        } catch (error) {
            log(this.App, 'ERROR', 'Notification', `Failed to read sounds directory ${dir}`, error);
        }
    }

    /** Where the sounds live. One reader of the config key, so one default. */
    _soundsDir() {
        return this.App.config?.sounds_dir || './sounds';
    }

    /**
     * The sound to play when nobody named one — `default_sound` in config, and
     * the shipped chime only if there is no configuration at all.
     *
     * Lives here, with the library it names, because everything that needs a
     * sound without being told which one asks the same question: an untouched
     * `Play` (Local), the Sound picker's resting value, and the speaker test
     * button, whose whole point is "make a noise on THIS device" and which has
     * no business caring which noise.
     *
     * ★ chime.wav BECAUSE THAT IS WHAT `On` ALREADY PLAYED, not because it is
     * the nicer noise. The old ladder resolved an unstated urgency to SERIOUS
     * and then to the loudest sound at or below it, which with alarm.wav sitting
     * at EMERGENCY meant the chime. Picking the klaxon here would have been a
     * silent behaviour change on every existing On — a power button that started
     * shrieking — smuggled in under a refactor.
     *
     * ★ A FILENAME, NOT A SHORTHAND. Migration 2020 made the file name the only
     * way to name a sound; a caller that still says 'chime' names nothing.
     */
    defaultSound() {
        return this.App.config?.default_sound ?? 'chime.wav';
    }

    _loadUsers() {
        // Only what delivery decisions need (role checks, display settings).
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
     * Deliver ONE routine `notify` action — the routine-side entry point that
     * replaces firing an alert.
     *
     * ★ IT REUSES _dispatch, AND THAT IS THE WHOLE DESIGN. Everything an alert
     * had on the way to a person is in there and stays there: the channel
     * availability rule (an unconfigured SMTP is `skipped`, not `failed`),
     * per-user channel resolution, the per-user on/off switch, and the outcome
     * row the ack inbox reads. None of it is about alerts — it is about telling
     * a person something — so absorbing alerts means changing who PRODUCES the
     * notice, not how it is delivered.
     *
     * The notice is shaped like an alert row because the senders read exactly
     * four fields off one (alert_id, name, message_template, level). When the
     * alert tables go, this is the only producer left and the shape can be
     * renamed then; doing it now would be churn across a path that is about to
     * lose half its callers.
     *
     * ★★ A ROUTINE STATES NO LEVEL, AND MUST NOT BE GIVEN A QUIET ONE.
     * `routine.level` was removed in migration 2035 — read that file for why —
     * so the notice carries SERIOUS, which is the value every remaining reader
     * already defaults to when the field is absent (_isSuppressed's emergency
     * check, notification_log's badge). A literal 0 here is what produced the
     * bug 2035 deletes: NOMINAL is the QUIETEST rung, and it was silently
     * failing the delivery floor on every routine on the box.
     *
     * ⚠ THE MESSAGE IS ALREADY RESOLVED. `context.message` is computed once at
     * the top of the routine run, so a template of '{message}' is what every
     * channel of every action on that routine sees. Passing message_template
     * through unresolved here would resolve it per action, which is how the
     * email and the spoken line drift apart.
     *
     * @param {object} spec
     * @param {string} spec.source_cid  routine_cid — recorded as the log's subject
     * @param {string} spec.name        routine name — the notification title
     * @param {object} spec.action      { channel, target_users, target_role, user_id, subject_template }
     * @param {object} spec.context     execution context (carries message, event_type)
     */
    async notify({ source_cid, name, action, context = {} }) {
        const channel = action?.channel;
        if (!channel) throw new Error('notify action requires a channel');

        const Notice_ = {
            alert_id:         source_cid,
            name,
            // '{message}' rather than the routine's raw template: the resolution
            // already happened, and this is what hands it to every sender.
            message_template: '{message}',
            level:            LEVEL.SERIOUS,
            event_type:       context.event_type ?? 'routine',
        };

        // ⚠ Scoped to THIS action, not the routine — see _isRepeatSuppressed.
        // Suppressing the routine would skip the valve close on a repeat leak.
        if (this._isRepeatSuppressed(Notice_, context, channel)) return;

        // _dispatch keys the sender off action_type, which IS the channel here.
        await this._dispatch({ ...action, action_type: channel }, Notice_, context);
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
     *
     * ★★ FOR A ROUTINE THIS IS ASKED PER NOTIFY ACTION, NEVER PER ROUTINE, and
     * the distinction is the difference between a quiet log and a flooded house.
     * An alert was pure notification, so suppressing the whole thing was safe.
     * A routine is not: the leak routine SHUTS THE VALVE. Suppress it wholesale
     * and a second leak inside the five-minute window would go unanswered — the
     * notification correctly stays quiet and the valve never closes.
     *
     * So the gate lives in notify(), which is already per-action, and
     * `discriminator` keeps two channels of the same routine from suppressing
     * each other (the app row would otherwise silence the email).
     *
     * @param {object} alert         alert row, or the notice notify() builds
     * @param {object} context
     * @param {string} [discriminator] extra key material for per-action scoping
     */
    _isRepeatSuppressed(alert, context, discriminator = '') {
        if (context.event_type !== 'system') return false;
        if (alert.level >= LEVEL.EMERGENCY || context.bypass_suppression) return false;

        const window_ms = (this.App.config?.notification_defaults?.repeat_suppress_seconds ?? 300) * 1000;
        if (window_ms <= 0) return false;

        const now = Date.now();
        const key = `${alert.alert_id}|${discriminator}|${this._resolveTts(alert.message_template || alert.name, context)}`;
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
     * Run the system ROUTINE registered under a stable key ('node.offline').
     * Keys live in routine.system_key — decoupled from display names.
     *
     * ★★ THIS IS THE WHOLE RE-POINTING (migration 2036). Every system-fired
     * situation in the codebase — HealthMonitor's subsystem transitions,
     * SyncService's offline/online, Server's faults — arrives through
     * fireOffline / fireSubsystem / fireFault, and all three funnel through
     * HERE. So the alert subsystem stops being the thing the house tells its
     * news to at exactly one function, and the four callers change not at all.
     *
     * ⚠ event_type STAYS 'system', and it is load-bearing three times over:
     * notification_pref is keyed by it, getInbox hides system rows from
     * non-admins, and _isRepeatSuppressed only engages for it — so a flapping
     * subsystem still collapses into one email instead of a hundred.
     *
     * ⚠ THE CONTEXT SPREAD COMES LAST so a caller can override event_type; the
     * old fire() did the same. Tokens the caller passes ({source_device_name},
     * {category}) reach the routine's message_template unchanged, because the
     * routine resolves its message from this very object.
     *
     * @param {string} key
     * @param {object} [context]
     */
    async fireSystem(key, context = {}) {
        const routine_cid = this.SYSTEM_ROUTINES.get(key);
        if (!routine_cid) {
            log(this.App, 'WARN', 'Notification', `System routine key not found: "${key}"`);
            return;
        }
        await this.App.Routine.executeRoutine(routine_cid, {
            routine_cid,
            depth:      0,
            run_by:     'system',
            event_type: 'system',
            ...context,
        });
    }

    /**
     * Decide WHETHER to speak about a situation at all — or null to stay silent.
     *
     * ★ WHETHER, and nothing else. What the alert actually does — which
     * channels, which users, which sound, which speaker, what volume — belongs
     * to the ALERT, and the alert belongs to the user. There is one system alert
     * per condition and it is editable; nothing here second-guesses it.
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
     *   options.sound_type  'tts' | 'file'  (a KIND, never a sound's name)
     *   options.text        TTS message (sound_type 'tts')
     *   options.sound_id    file name in sounds_dir; omit for the default sound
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
                subject: 'RapidFyer Test Notification',
                text:    'This is a test notification from your RapidFyer home automation system.',
            });

            log(this.App, 'INFO', 'Notification', `Test email sent to ${recipient}`);
            return { recipient };
        }

        if (channel_type === 'audio') {
            const { sound_type = 'file', text, sound_id, alsa_device = null, piper_model = null, volume: vol = null } = options;
            const volume = vol ?? this.App.config?.default_volume ?? 80;
            // ⚠ RESOLVED HERE, NOT SENT BY THE CLIENT. A test names a DEVICE; how
            // long that device takes to wake is a fact about it that config.json
            // already holds. Taking it from the caller meant the speaker-test
            // button — the one place a person listens for exactly this — was the
            // only play in the system with no lead-in pad at all.
            const start_silence_ms = this._outputSilenceMs(alsa_device);

            if (sound_type === 'tts') {
                const message = (text || '').trim() || 'RapidFyer test notification';
                log(this.App, 'INFO', 'Notification', `Audio test: TTS "${message}"`);
                await this.Audio.playTts(message, volume, alsa_device, piper_model, start_silence_ms);
                return {};
            }

            // ★ A TEST NAMES A DEVICE, NOT A SOUND. The speaker buttons ask for
            // a noise on one output; leaving the sound unstated is the honest
            // request, and the configured default is the answer to it. Before
            // this, the button carried a hardcoded name of its own — a pre-2020
            // shorthand — and every test failed with "Sound not found".
            const Sound_    = this._lookupSound(sound_id);
            const file_path = this._soundPath(Sound_);
            log(this.App, 'INFO', 'Notification', `Audio test: playing "${Sound_.name}" (${file_path})`);
            await this.Audio.playFile(file_path, volume, alsa_device, start_silence_ms);
            return {};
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
            // Was hardcoded 'alert', which disagreed with _sendAppNotification
            // (already `context.event_type ?? 'alert'`) the moment anything but
            // an alert produced a row. It matters: notification_pref is keyed by
            // event_type, and getInbox hides 'system' rows from non-admins.
            event_type:   alert.event_type ?? 'alert',
            title:        title ?? alert.name,
            message,
            level:        alert.level,
            status,
            error_msg,
        });
    }

    /**
     * Why a channel cannot deliver right now, or null when it can.
     *
     * This class owns the FACTS (is a transporter built?); the RULE lives in
     * shared/ChannelAvailability.js, where it can be tested without dragging
     * nodemailer in behind it — see that file's header.
     *
     * The interactive paths (test(), sendDirectEmail()) deliberately keep their
     * own throws instead of calling this: someone who presses "send test email"
     * has asked a direct question and is owed an error, not a silent skip.
     */
    channelUnavailable(action_type) {
        return channelUnavailable(action_type, {
            email_configured: !!this._emailTransporter,
        });
    }

    /**
     * Route a single action to its sender. Applies suppression checks unless
     * the alert sits at EMERGENCY. Logs every outcome.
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

    /**
     * The annunciator SERVICE that should carry this alert's audio, or null to
     * fall back to playing the hardware directly.
     *
     * ★ ONE FIELD NAMES THE SPEAKER, AND THE DEFAULT IS THE ONLY DERIVATION.
     * `target_cid` (migration 2023) is what a human sets, and it reaches
     * anything — a Pi output, a SpeakerHub, a group. When a row names nothing,
     * the configured default output stands in. There used to be a third case
     * between those two, `audio_device_id`, which could only name a Pi output
     * and got there by computing this same cid; migration 2031 dropped it after
     * the boot reconcile wrote its answer onto each row.
     *
     * Returns null — and the direct path runs unchanged — whenever the answer is
     * not a single, indexed service: no Local adapter, no configured default, or
     * an output that exists in config.json but has not been synced into a
     * service yet. ⚠ EVERY ONE OF THOSE MUST STAY AUDIBLE. This phase is the one
     * that can make a house go quiet without saying so, and a fallback that
     * sounds is always better than a delegation that is tidier.
     */
    _annunciatorsFor(action) {
        // ★ A NAMED TARGET WINS, AND ONLY A HUMAN CAN NAME ONE. A row that names
        // nothing falls to the configured default output below — which is also
        // the only reason that config value still matters here.
        if (action.target_cid) {
            const Named_ = this._resolveTarget(action.target_cid);
            if (Named_.length) return Named_;
            // ⚠ FALL THROUGH, DO NOT GIVE UP. A target that no longer resolves
            // — deleted, offline before it was ever indexed, a group emptied of
            // members — must not silence the alert. The derived output is a
            // working speaker; the named one is a preference. This phase is the
            // one that can make a house go quiet without saying so.
            log(this.App, 'WARN', 'Notification',
                `Alert audio target ${action.target_cid} did not resolve — using the default output`);
        }

        const output_id = this.App.config?.default_audio_device ?? null;
        if (!output_id) return [];

        // The ADAPTER owns the mapping from a configured output to its service.
        // Building the cid here would put a protocol's cid shape into the
        // notification layer, and the next adapter that grew an annunciator
        // would need a second copy of it.
        const cluster_cid = this.App.Local?.annunciatorClusterCid(output_id) ?? null;
        return this._isSoundable(cluster_cid) ? [cluster_cid] : [];
    }

    /**
     * The service cids a chosen target names: one for a service, every member
     * for a group, none for anything that cannot be reached right now.
     *
     * A group is expanded HERE rather than sent to as a unit because an alert
     * has no group semantics of its own — the members are just the speakers it
     * meant. `isGroupCid` is what tells the two cid shapes apart, from the one
     * place the prefix is written (shared/cid.js).
     */
    _resolveTarget(target_cid) {
        if (isGroupCid(target_cid)) {
            const group = this.App.Group?.getGroup(target_cid);
            // Members that are not indexed are dropped rather than attempted:
            // a mixed group whose Pi speaker is present and whose hub is dark
            // should still sound the speaker.
            return (group?.members ?? []).filter(cid => this._isSoundable(cid));
        }
        return this._isSoundable(target_cid) ? [target_cid] : [];
    }

    /** True when this cid names a cluster the device index can actually command. */
    _isSoundable(cluster_cid) {
        return !!(cluster_cid && this.App.DeviceService?.CLUSTERS?.[cluster_cid]);
    }

    /**
     * Play an alert through an annunciator instead of opening the sound device
     * behind its back.
     *
     * What this buys, none of which the direct path had: the speaker's own OnOff
     * says it is sounding, a Stop reaches it, and the play takes its turn in the
     * output's queue. That last one was a real collision — the alert path called
     * `playFile` unqueued, so an alert arriving while a routine's siren looped
     * put a SECOND aplay process on one device, which is the exact thing the
     * queue exists to prevent.
     *
     * ⚠ A SOUND IS SENT ONLY WHEN THE ACTION NAMES ONE. Every audio action
     * shipped today is `sound_type: 'tts'` with no sound, and naming a sound is
     * what makes one play (see playParts) — so reaching for a default here would
     * put a siren in front of "Network restored".
     *
     * ★ THE ALERT'S OWN LEVEL IS THE URGENCY, and that is what closes §6. It
     * used to be that nothing an alert sent could arbitrate above the default
     * rung — urgency had stopped being something the request carries, so an
     * emergency would not preempt a lesser sound already playing. The fix was
     * never to invent an urgency here but to stop storing the one the alert
     * already had in a private vocabulary: migration 2030 made alert_.level a
     * LEVEL, so it can simply be sent.
     *
     * Sent for a SPOKEN alert too, unlike Sound. That asymmetry is the point —
     * a sound in front of "Network restored" would wake a house, but an
     * emergency that only speaks must still interrupt, and the rung is what
     * says so (see playParts: urgency and message are independent).
     */
    async _sendViaAnnunciator(Cluster_Cids, action, alert, context) {
        let message = null;
        try {
            const Params_ = {};

            if (action.sound_type === 'tts') {
                message = await this._renderText(alert.message_template || '', context);
                if (!message) throw new Error('TTS text is empty after template resolution');
                Params_.Message = message;
            } else {
                // ★ THE ALERT NAMES THE SOUND IT MEANS. This used to convert the
                // sound to a LEVEL and ship that, letting the annunciator pick a
                // file back out of the rung — a round trip that returned the
                // same file only while no other sound shared or exceeded that
                // level, so adding one sound could silently repoint every alert
                // that named another. The name goes over the wire now and the
                // lookup is gone.
                //
                // A SpeakerHub target cannot play a file and simply does not
                // read this key. It sounds the tone for the Urgency below
                // instead — the graceful case, and since migration 2030 the
                // RIGHT tone rather than a fallback one. See _SPEAKER_TONES.
                Params_.Sound = this._lookupSound(action.sound_id).sound_id;
            }
            if (action.volume != null) Params_.Volume = action.volume;
            Params_.Urgency = alert.level;

            // ★ EVERY TARGET IS SOUNDED, AND ONE THAT FAILS DOES NOT SILENCE THE
            // REST. A group of annunciators is sent to in parallel so the house
            // sounds together rather than in sequence around the rooms — the
            // same rule Routine._executeCommandOnGroup applies to a routine's
            // fan-out. The single-target case is this loop with one member.
            const Results_ = await Promise.allSettled(Cluster_Cids.map(cluster_cid =>
                this.App.DeviceService.processClusterCommand(
                    cluster_cid, 'Play', Params_, 'alert',
                    { origin: ORIGIN.ALERT, event_id: context?.event_id ?? null },
                )));

            for (const [i, Result_] of Results_.entries()) {
                if (Result_.status === 'rejected') {
                    log(this.App, 'ERROR', 'Notification',
                        `Audio for alert "${alert.name}" failed on ${Cluster_Cids[i]}: ${Result_.reason?.message}`);
                }
            }
            // ⚠ THE ALERT FAILED ONLY IF NOTHING SOUNDED. A partial delivery is
            // a delivery: somebody heard it. Recording a group as 'failed'
            // because one speaker of four was unreachable would put a real
            // failure and a working alarm in the same bucket, and the log is
            // what a person checks when they are asking whether they were told.
            if (!Results_.some(R_ => R_.status === 'fulfilled')) {
                throw new Error(Results_[0]?.reason?.message ?? 'no annunciator accepted the sound');
            }
            // Success is the command being accepted, exactly as it is for every
            // other command — Play deliberately does not await the sound, so a
            // ten-minute siren cannot hold an alert open for ten minutes. A
            // playback failure after the ack surfaces in the log, and properly
            // in the audio-health work (see docs/alert-delivery-*.md).
            //
            // ★ AN ALERT IS NOT A STEP IN A LIST, which is why it does not ask
            // DeviceService.whenSilent the way a routine action does. Delivery
            // is the alert's job and it is finished the moment the sound is
            // under way; there is no "next step" here to talk over.
            await this._logOutcome(alert, 'audio', 'sent', { message: message || '' });
        } catch (error) {
            log(this.App, 'ERROR', 'Notification',
                `Audio for alert "${alert.name}" failed on ${Cluster_Cids.join(', ')}: ${error.message}`);
            await this._logOutcome(alert, 'audio', 'failed', { error_msg: error.message });
        }
    }

    async _sendAudio(action, alert, context) {
        const Cluster_Cids = this._annunciatorsFor(action);
        if (Cluster_Cids.length) return this._sendViaAnnunciator(Cluster_Cids, action, alert, context);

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
            // The adapter's word for a config entry's id. Was `audio_device_id`,
            // which is now the name of nothing — the column went with 2031, and
            // a key that shadows a dropped column is the next reader's wrong turn.
            output_id:        d.id,
            name:             d.user_name ?? d.name ?? d.id,
            device_type:      'local',
            alsa_device:      d.alsa_device      ?? null,
            piper_model:      null,
            start_silence_ms: d.start_silence_ms ?? 0,
        }));

        // Where this plays: the configured default output, or — with none set —
        // every configured output, on the grounds that a house with no stated
        // preference would rather be told twice than not at all.
        //
        // ⚠ THIS PATH IS ONLY REACHED WHEN NO ANNUNCIATOR RESOLVED, which is a
        // narrower thing than it looks. If the output existed in config AND the
        // adapter had indexed it, _annunciatorsFor would already have delegated.
        // So what is left is the adapter being absent or the index not built
        // yet, and there the ONLY thing that can still be believed is config.
        // An action-level output used to be consulted first; it named a Pi
        // output the annunciator path had by then already tried, so it could
        // only ever repeat that answer or contradict it (migration 2031).
        const default_id     = this.App.config?.default_audio_device ?? null;
        const default_device = default_id
            ? config_devices.find(d => d.output_id === default_id)
            : null;
        const target_devices = default_device ? [default_device] : config_devices;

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
     * How long an output needs to wake, looked up by its ALSA name.
     *
     * The pad is a property of the speaker (see silenceSpec), so it is answered
     * from config.audio_devices wherever a caller has only a device string —
     * a raw override, a test button. An unconfigured name legitimately gets 0:
     * we know nothing about a device the user has not described.
     */
    _outputSilenceMs(alsa_device) {
        if (!alsa_device) return 0;
        const Device_ = (this.App.config?.audio_devices ?? [])
            .find(d => d.alsa_device === alsa_device);
        return Device_?.start_silence_ms ?? 0;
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
            await this.Audio.playTts(text, volume, alsa_device ?? null, piper_model ?? null, start_silence_ms ?? 0);
            return;
        }

        const Sound_ = this._lookupSound(sound_id);
        await this.Audio.playFile(this._soundPath(Sound_), volume, alsa_device ?? null,
            start_silence_ms ?? 0);
    }

    /**
     * Resolve a sound's name to a scanned sound.
     *
     * ★ THE NAME IS THE FILENAME. Migration 2020 rewrote the last shorthands
     * ('chime', 'alarm') into the filenames they always stood for, so there is
     * exactly one way to name a sound and no path is built from a sound_type
     * anywhere.
     *
     * ⚠ IT TAKES A NAME, AND NEVER A KIND. This used to fall back
     * `sound_id || sound_type`, from the days when sound_type WAS the name. After
     * 2020 that column only ever holds 'file' or 'tts', so the fallback could
     * produce exactly one thing — the literal string 'file' — and an audio action
     * whose sound was never picked failed with "Sound not found in ./sounds:
     * file". A kind is not a name. Do not reintroduce the parameter.
     *
     * ⚠ NOTHING NAMED MEANS THE DEFAULT, NOT AN ERROR — one place to change what
     * the house sounds, rather than the name copied onto every row that might
     * want it. That this is safe rests on the caller: naming no sound at all is
     * how an action says it wants SPEECH, and that decision is made before here
     * (see the ⚠ on _sendViaAnnunciator). By the time anything asks this
     * question, a sound is already wanted.
     *
     * Throws rather than falling back to silence when a name IS given and misses:
     * an alert that cannot find its sound has to say so, or a house goes quiet
     * with nothing in the log.
     */
    _lookupSound(sound_id) {
        const id = sound_id || this.defaultSound();
        const Sound_ = this.SOUNDS.get(id);
        if (!Sound_) throw new Error(`Sound not found in ${this._soundsDir()}: ${id}`);
        return Sound_;
    }

    /**
     * Path of a scanned sound, resolved against sounds_dir.
     *
     * ★ THE ONLY SAFE INPUT IS ONE THAT CAME OUT OF `SOUNDS`. A sound name is
     * now CLIENT INPUT — it arrives as a Play argument and as an alert action's
     * sound — so a name joined straight onto a directory is a file read waiting
     * to happen (`../../etc/shadow`). Every caller therefore goes through
     * `_lookupSound` first, which can only return an entry the scan itself put
     * in the map; this function joins a name the filesystem already gave us
     * back, never one a request supplied. Do not add a string overload.
     *
     * Absolute paths are no longer honoured. A sound is a file in the sounds
     * directory, and accepting a path from anywhere would reopen exactly the
     * hole the lookup closes.
     */
    _soundPath(Sound_) {
        return path.join(this._soundsDir(), Sound_.file_path);
    }

    /**
     * Chromecast audio — stub for future implementation.
     */
    async _sendToChromecast(address, audio_payload) {
        throw new Error(`Chromecast audio not yet implemented (address: ${address})`);
    }

    // ⚠ QUIET HOURS LIVED HERE AND IS GONE (migration 2035). It gated email and
    // only email — the check sat below `if (channel_type !== 'email') return
    // false` — so it silenced the two channels that make no sound and could
    // never reach the annunciator, which is a house output with no per-user
    // binding. Do not restore it for a future push channel; that channel writes
    // its own, against the output that actually wakes somebody.

    // ========================================================================
    // PRIORITY
    // ========================================================================

    /**
     * Delivery suppression gate. Returns true when a single notification should
     * be withheld from a recipient.
     *
     * Rules:
     *   - An EXPLICIT context.bypass_suppression (true OR false) wins outright.
     *     The offline-tier policy sets it both ways, so the admin's toggle
     *     controls delivery even when the alert row itself sits at EMERGENCY.
     *   - Otherwise emergency alerts are never suppressed.
     *   - Audio is a house annunciator with no per-user binding, so it is not
     *     suppressed here (emergency-bypass only, by design).
     *   - For per-user channels (email): opt-out model — deliver unless the user
     *     explicitly turned this event_type+channel off.
     *
     * ★ ONE QUESTION IS ASKED OF THE USER AND ONE IS HONOURED — the on/off
     * toggle in cardNotificationPrefs. Migration 2035 removed the other two
     * tests that used to live here, both for the same reason: neither was
     * something a user could state. `min_level` had no control anywhere in the
     * client and was written to SERIOUS by the server on every save, and quiet
     * hours gated email, which makes no noise. Before adding a third test,
     * check that a user can SEE the choice it reads.
     *
     * @param {string} channel_type  'email' | 'audio'
     * @param {object} alert         alert row (uses level)
     * @param {string} user_id       recipient (per-user channels only)
     * @param {object} [context]     may carry event_type and bypass_suppression
     */
    _isSuppressed(channel_type, alert, user_id, context = {}) {
        if (context.bypass_suppression !== undefined) {
            if (context.bypass_suppression) return false;
            // explicit false → fall through to the normal per-user checks,
            // even for an EMERGENCY alert row
        } else if (alert?.level >= LEVEL.EMERGENCY) {
            return false;
        }
        if (channel_type !== 'email') return false;

        const event_type = context.event_type ?? 'system';

        const prefs = this.PREFS.get(user_id) ?? [];
        const pref  = prefs.find(p => p.event_type === event_type && p.channel_type === channel_type);
        // Only enforced when the user configured a pref row — users with no row
        // stay on the opt-out default of "deliver everything".
        if (pref && !pref.is_active) return true;        // explicitly turned off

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
                     title, message, level, status, error_msg, sent_at, target_cid)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    log_id,
                    log_entry.user_id   ?? null,
                    log_entry.alert_id  ?? null,
                    log_entry.channel_type,
                    log_entry.event_type,
                    log_entry.title     ?? null,
                    log_entry.message   ?? null,
                    log_entry.level     ?? null,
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
     *
     * ★★ AN APP NOTIFICATION GOES TO THE WHOLE HOUSE. This is the design, not a
     * gap: the inbox is one shared board, `getInbox` filters by admin-vs-system
     * and never by user_id, and `ack` clears the row for everybody. The one
     * audience distinction that exists — system rows are admin-only — is carried
     * by `event_type`, which is why "System Fault" is admin-only today while its
     * `target_role='admin'` does nothing at all.
     *
     * ⚠ SO NO user_id IS WRITTEN, and that is deliberate. It used to pass
     * `action.user_id` through to the log row, which read like per-user
     * addressing to anyone grepping for it while no query has ever filtered on
     * it. A column written but never read is worse than an absent one — it
     * documents a rule the system does not have. If the inbox ever does become
     * per-user, this line and `getInbox` change together.
     */
    async _sendAppNotification(action, alert, context) {
        const message = await this._renderText(alert.message_template || alert.name || '', context);
        await this.postAppNotification({
            title:      await this._renderText(alert.name || '', context),
            message,
            level:      alert.level,
            event_type: context.event_type ?? 'alert',
            alert_id:   alert.alert_id ?? null,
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
     *
     * ⚠ NO user_id PARAMETER, ON PURPOSE — see _sendAppNotification. The inbox
     * is one shared board; the row belongs to the house, so `notification_log
     * .user_id` stays NULL here. It is the EMAIL path that fills that column,
     * because email is the channel that genuinely addresses one person.
     */
    async postAppNotification({ title, message, level = LEVEL.SERIOUS, event_type = 'alert', alert_id = null, target_cid = null }) {
        const log_id = await this._log({
            user_id: null,
            alert_id,
            channel_type: 'app_notification',
            event_type,
            title:        title || 'Notification',
            message,
            level,
            status:       'delivered',
            target_cid,
        });
        if (!log_id) return null;

        this.App.broadcastEvent(EVENTS.NOTIFICATION_POSTED, {
            log_id, title, message, level, event_type, target_cid,
        });
        return log_id;
    }

    /**
     * Unacked inbox rows for a user. Non-admins never see system alerts.
     */
    async getInbox(user) {
        const isAdmin = this._userHasRole(user?.user_id, 'admin');
        return this.App.Database.all(
            `SELECT log_id, alert_id, event_type, title, message, level, sent_at, target_cid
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
