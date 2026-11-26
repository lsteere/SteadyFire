// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// NOTIFICATION
// ============================================================================
// Single entry point for telling a person something: push notifications, audio
// playback, email, and future channels (SMS).
//
// Mounted on App.Notification. Called by the Routine engine, and by whatever
// needs to tell a person something.
//
// Memory maps loaded at startup (nothing queries these tables again at runtime):
//   SYSTEM_ROUTINES — system_key        → routine_cid  (what fireSystem reads)
//   PREFS          — user_id            → [ notification_pref rows ]
//   SOUNDS         — file name          → sound scanned from sounds_dir
//   USERS          — user_id            → user_account row (and the ONLY place
//                    an email address is read from — see emailAddressOf)
//
// Audio devices are NOT loaded here — they live in config.json under
// `audio_devices`, and only the speaker TEST reads them now. A notice reaches a
// speaker as a routine's Play, dispatched by Routine._announceOnSpeaker through
// the protocol adapter — never from this class. The routing that used to do it
// (_sendToDevice → _sendToLocal / _sendToChromecast) lost its last caller when
// alerts became routines and was removed once the merged Tell Someone step made
// the replacement path the only one.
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
import { isSoundFile, soundLabel, soundLoops, soundCategory } from '../../../shared/Audio.js';
import { log, buildCid, scrubCids, nameList, cidName, qualifyLabel } from '../../../shared/Utils.js';
import { ENTITY, baseCid, isGroupCid, nodeCidOf } from '../../../shared/cid.js';
import { EVENTS, EVENT_TYPE, DEFAULT_EVENT_TYPE, TEMPLATE_TOKENS } from '../../../shared/Shared.js';
import { SITUATIONS, LEVEL, RESPONSE, OFFLINE_ALERT_KEY, ONLINE_ALERT_KEY, RUN_FAILED_ALERT_KEY,
         resolveResponse, inheritResponse } from '../../../shared/Severity.js';
import { channelUnavailable } from '../../../shared/ChannelAvailability.js';
import { readAudience }       from '../../../shared/Notify.js';
import { NAME as BRAND }      from '../../../shared/Brand.js';
import { newRunReport, addProblem } from '../routine/RunReport.js';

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
    triggering_group_cid:    'source_group_cid',
    triggering_group_name:   'source_group_name',
    triggering_cluster_cid:  'source_cluster_cid',
    triggering_attribute_id: 'source_attribute_id',
    triggering_value:        'source_value',
};

// ============================================================================
// TEMPLATE FILLING
// ============================================================================
// The names a message quotes come from `context.subjects`, one entry per
// device the message is about ({ device_name, service_name, location }, from
// Device.nameParts). One subject on a watch fire, several on a bundled
// offline notice, none on a Do schedule.
//
// ★★ ON SEVERAL SUBJECTS, A CLAUSE'S NAMES INTERLEAVE. The stretch of a clause
// from its first name token to its last (with a bracket hugging either end) is
// rendered once per subject and the results joined by nameList:
//   "Offline: {device_name} ({location})"
//   → "Offline: Front Lock (Porch), Leak Sensor (Basement) and Back Door (Mudroom)"
// Independent tokens alone would give "Front Lock, Leak Sensor (Porch,
// Basement)" — which device is where is lost. A clause ends at . ! ? or ; so
// "{device_name} went offline. Check the {location}." is two lists, not the
// whole sentence repeated per device. A lone token is the same rule over a
// one-token stretch: its values, duplicates removed.

// The tokens TEMPLATE_TOKENS marks `subject` — the table is the one list.
const _SUBJECT_KEYS = TEMPLATE_TOKENS.filter(t => t.subject).map(t => t.token.slice(1, -1));

// Names from before the three tokens existed, which held the parts JOINED:
// "<service, else device> (<location>)". Templates written before migration
// 3057 may still carry them, so they resolve per subject like the rest.
const _LEGACY_SUBJECT_KEYS = ['source_device_name', 'triggering_device_name', 'node_name'];

const _SUBJECT_TOKEN = new RegExp(`\\{(${[..._SUBJECT_KEYS, ..._LEGACY_SUBJECT_KEYS].join('|')})\\}`, 'g');
const _CLAUSE_END    = /([.!?;](?=\s|$))/;

function _subjectValue(Subject_, key) {
    if (_SUBJECT_KEYS.includes(key)) return Subject_?.[key] ?? '';
    const label = Subject_?.service_name || Subject_?.device_name;
    return label ? qualifyLabel(label, Subject_.location) : '';
}

function _fillSubjects(clause, Subjects) {
    const hits = [...clause.matchAll(_SUBJECT_TOKEN)];
    if (hits.length === 0) return clause;

    let start = hits[0].index;
    let end   = hits.at(-1).index + hits.at(-1)[0].length;
    if ('(['.includes(clause[start - 1] ?? '-')) start--;
    if (')]'.includes(clause[end] ?? '-'))       end++;
    const span = clause.slice(start, end);

    const Fragments = [];
    for (const Subject_ of Subjects) {
        let said = false;
        const text = span.replace(_SUBJECT_TOKEN, (_, key) => {
            const value = _subjectValue(Subject_, key);
            if (value) said = true;
            return value;
        });
        // A subject with none of these parts adds nothing — not a bare "()".
        if (said && !Fragments.includes(text)) Fragments.push(text);
    }
    return clause.slice(0, start) + nameList(Fragments) + clause.slice(end);
}

/**
 * Fill {token} placeholders in a template from a run's context. Subject names
 * as above; every other token is a flat lookup. A null value renders BLANK —
 * String(null) once put the word "null" into a spoken alert. A token the
 * context does not hold is left as-is, so a broken template is visible.
 */
export function fillTemplate(template, context = {}) {
    if (!template) return '';
    const Subjects = Array.isArray(context.subjects) ? context.subjects : [];
    const named = String(template).split(_CLAUSE_END)
        .map(clause => _fillSubjects(clause, Subjects))
        .join('');
    return named.replace(/\{(\w+)\}/g, (match, key) => {
        const resolved = context[key] !== undefined
            ? context[key]
            : context[_LEGACY_PLACEHOLDERS[key]];
        if (resolved === undefined) return match;
        return resolved === null ? '' : String(resolved);
    });
}

export class Notification {
    constructor(App) {
        this.App = App;

        // In-memory maps — populated by initialize()
        this.SYSTEM_ROUTINES = new Map();   // key → routine_cid (what fireSystem reads)
        this.PREFS         = new Map();
        this.SOUNDS        = new Map();
        this.USERS         = new Map();

        // Sender dispatch table — keyed by action_type
        this._senders = {
            email:            (action, Notice_, context) => this._sendEmail(action, Notice_, context),
            sms:              (action, Notice_, context) => this._sendSms(action, Notice_, context),
            app_notification: (action, Notice_, context) => this._sendAppNotification(action, Notice_, context),
        };

        this._emailTransporter = null;

        // Last positive evidence about email delivery: true = a verify or a send
        // succeeded, false = one was refused, null = never exercised. Read by the
        // health monitor via emailHealthy(). See _initEmailTransporter.
        this._emailHealthy = null;

        // Speakers playing a SAMPLE right now (cluster_cid → the sample's own
        // token), so the next sample can stop it — see sampleSound.
        this._SAMPLING = new Map();

        // Re-entrancy guard for fireFault — see the ⚠⚠ there. A fault announced
        // through a channel that is itself faulting must not raise another.
        this._announcingFault = false;

        // The host's sound devices. This class decides WHICH sound a notice
        // wants and who should hear it; the player knows how to make a given
        // sound come out of a given output, and owns the queue that keeps two
        // callers off one speaker. See AudioPlayer.js.
        this.Audio = new AudioPlayer(this.App);

        // Repeat-suppression: dedup key → last-fired ms. See isRepeatSuppressed.
        this._recentNotices = new Map();

        // Run problems already announced: key → last seen ms. See closeRunReport.
        this._runProblemsSeen = new Map();

        // Offline/online bundling: system routine key → { Members, timer }.
        // See fireOffline.
        this._offlineBundles = new Map();
    }

    // ========================================================================
    // INITIALIZE — load all active records into memory at startup
    // ========================================================================

    async initialize() {
        try {
            await Promise.all([
                this._loadSystemRoutines(),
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
     * @param {string}   label    plural label for the log line ("channel(s)")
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

    /**
     * system_key → routine_cid — the map fireSystem reads.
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
    //
    // ★ TWO ROOTS: the library that ships (sounds_dir, inside the release) and
    // the HOUSE's own (house_sounds_dir, outside it — an update unpacks a new
    // release folder, so a sound copied into the shipped one was gone at the
    // next update). Each holds sounds at its top and one level of folders,
    // and a folder is only a HEADING — see soundCategory.
    //
    // ★ A NAME MEANS ONE FILE. The stored name is the bare filename, so the
    // same name in two places is refused at the scan: the first found (the
    // shipped library first) plays and the other is named in the log, rather
    // than which one sounds depending on directory order.
    async _loadSounds() {
        const Found_ = [];
        try {
            Found_.push(...await this._scanSounds(this._soundsDir()));
        } catch (error) {
            log(this.App, 'ERROR', 'Notification', `Failed to read sounds directory ${this._soundsDir()}`, error);
            return;
        }
        // The house folder may simply not exist yet — nothing has been added.
        try {
            Found_.push(...await this._scanSounds(this._houseSoundsDir()));
        } catch (error) {
            if (error.code !== 'ENOENT') {
                log(this.App, 'ERROR', 'Notification', `Failed to read house sounds directory ${this._houseSoundsDir()}`, error);
            }
        }

        // Heading order, then the heading, then the name — the order every
        // picker lists them in, so the map's own order is the list's.
        Found_.sort((a, b) => a.category_rank - b.category_rank
            || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));

        this.SOUNDS.clear();
        for (const Sound_ of Found_) {
            const Have_ = this.SOUNDS.get(Sound_.sound_id);
            if (Have_) {
                log(this.App, 'WARN', 'Notification',
                    `Sound "${Sound_.sound_id}" is in ${path.join(Have_.root, Have_.file_path)} and `
                    + `${path.join(Sound_.root, Sound_.file_path)} — a name can mean only one sound, so the second is not offered`);
                continue;
            }
            this.SOUNDS.set(Sound_.sound_id, Sound_);
        }
        log(this.App, 'INFO', 'Notification', `Loaded ${this.SOUNDS.size} sound(s)`);
    }

    /** One root's sounds: those at its top, and one level of heading folders. */
    async _scanSounds(root) {
        const entry = (file_name, dir_name) => {
            const Cat_ = soundCategory(dir_name);
            return {
                sound_id:       file_name,
                name:           soundLabel(file_name),
                root,
                file_path:      dir_name ? path.join(dir_name, file_name) : file_name,
                is_loopable:    soundLoops(file_name) ? 1 : 0,
                category:       Cat_.key,
                category_label: Cat_.label,
                category_rank:  Cat_.rank,
            };
        };
        const Out_ = [];
        for (const Ent_ of await fs.promises.readdir(root, { withFileTypes: true })) {
            if (Ent_.isFile() && isSoundFile(Ent_.name)) Out_.push(entry(Ent_.name, null));
            if (Ent_.isDirectory() && !Ent_.name.startsWith('.')) {
                for (const file_name of await fs.promises.readdir(path.join(root, Ent_.name))) {
                    if (isSoundFile(file_name)) Out_.push(entry(file_name, Ent_.name));
                }
            }
        }
        return Out_;
    }

    /** Where the shipped sounds live. One reader of the config key, so one default. */
    _soundsDir() {
        return this.App.config?.sounds_dir || './sounds';
    }

    /**
     * Where the house's own sounds live — outside the release, so an update
     * keeps them. The installer links ./house_sounds to <prefix>/sounds; a
     * working checkout has it as a plain (ignored) folder.
     */
    _houseSoundsDir() {
        return this.App.config?.house_sounds_dir || './house_sounds';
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

    /**
     * Only what delivery decisions need (role checks, display settings, and
     * WHERE TO SEND). Deliberately excludes password_hash — no secrets in a
     * long-lived map.
     *
     * ⚠⚠ `email` IS A DELIVERY DECISION, and leaving it out is how migration
     * 2043 shipped with nobody receiving anything. This projection was written
     * when the address lived in `notification_channel`, so it correctly carried
     * only role and settings; moving the address onto the account made the
     * missing column silent — `emailAddressOf` read `undefined` off every row and
     * answered "not a recipient" for the whole house. A narrow SELECT and a new
     * reader of the same map are a pair, and only one of them is visible from
     * the other. Add the column with the reader.
     */
    _loadUsers() {
        return this._loadTable('user(s)',
            `SELECT user_id, role, email, settings FROM user_account`,
            this.USERS, r => r.user_id);
    }

    // ========================================================================
    // PUBLIC ENTRY POINT
    // ========================================================================

    /**
     * Deliver ONE routine `notify` action — the routine-side entry point that
     * replaces firing an alert.
     *
     * ★ IT REUSES _dispatch, AND THAT IS THE WHOLE DESIGN. Everything an alert
     * had on the way to a person is in there and stays there: the channel
     * availability rule (an unconfigured SMTP is `skipped`, not `failed`),
     * per-user channel resolution, the per-user on/off switch, and the outcome
     * row the ack inbox reads. None of it was ever about alerts — it is about
     * telling a person something — so absorbing alerts meant changing who
     * PRODUCES the notice, not how it is delivered.
     *
     * ★★ THIS IS THE ONLY PLACE A NOTICE IS BUILT, which is what makes the shape
     * below the contract for every sender and for _logOutcome: they read four
     * fields off it — source_cid, name, message_template, level — plus an
     * optional event_type. Nothing constructs one from a database row any more,
     * so adding a field here is the whole of adding a field.
     *
     * The shape used to be an `alert` row, and carried that name (and an
     * `alert_id`) through every sender for a release after the tables went. The
     * rename to `Notice_`/`source_cid` — and `notification_log.alert_id` with it,
     * migration 2038 — was kept OUT of the teardown commit on purpose: mixing a
     * rename into a deletion is how a deletion stops being reviewable.
     *
     * ★★ A ROUTINE STATES NO LEVEL, AND MUST NOT BE GIVEN A QUIET ONE.
     * `routine.level` was removed in migration 2035 — read that file for why —
     * so the notice carries SERIOUS, which is the value the one remaining reader
     * already defaults to when the field is absent — notification_log's badge.
     * (The suppression gates read it too, until it turned out none of them could
     * ever see anything but SERIOUS.) A literal 0 here is what produced the bug
     * 2035 deletes: NOMINAL is the QUIETEST rung, and it was silently failing
     * the delivery floor on every routine on the box.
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
     * @param {object} spec.action      { channel, audience } — audience is EMAIL's alone
     * @param {object} spec.context     execution context (carries message, event_type)
     */
    async notify({ source_cid, name, action, context = {} }) {
        const channel = action?.channel;
        if (!channel) throw new Error('notify action requires a channel');

        const Notice_ = {
            source_cid,
            name,
            // '{message}' rather than the routine's raw template: the resolution
            // already happened, and this is what hands it to every sender.
            message_template: '{message}',
            level:            LEVEL.SERIOUS,
            event_type:       context.event_type ?? DEFAULT_EVENT_TYPE,
        };

        // ⚠ Scoped to THIS action, not the routine — see isRepeatSuppressed.
        // Suppressing the routine would skip the valve close on a repeat leak.
        if (this.isRepeatSuppressed({
            source_cid:       Notice_.source_cid,
            name:             Notice_.name,
            message_template: Notice_.message_template,
            context,
            discriminator:    channel,
        })) return;

        // _dispatch keys the sender off action_type, which IS the channel here.
        await this._dispatch({ ...action, action_type: channel }, Notice_, context);
    }

    /**
     * Repeat-suppression gate for SYSTEM notices (event_type 'system'): the same
     * notice with the same resolved message within the cooldown window fires
     * once, then goes log-only. Stops error/flap storms (a failing component
     * logging ERROR every few seconds) from sending an email per occurrence.
     * Routine-fired notices are exempt — repeats there are intentional.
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
     * ★★ IT IS PUBLIC BECAUSE THE SPEAKER IS NOT A SENDER, and that is the whole
     * reason it escaped. An alert dispatched `audio` through _senders alongside
     * email, so ONE check at the top of the fire covered every channel. A Tell
     * Someone step sounds its speaker as a Play COMMAND instead
     * (Routine._announceOnSpeaker), which reaches a device rather than a person
     * and so never passes through notify() — leaving the loudest channel in the
     * house as the only one with no repeat gate. A flapping subsystem collapsed
     * to one email and spoke every single cycle, which inverts what the gate is
     * for. Routine asks this directly rather than growing its own copy of it.
     *
     * ⚠ THE KEY MATERIAL MUST STAY IDENTICAL ACROSS CALLERS except for the
     * discriminator — same source_cid, same '{message}' resolved against the
     * same context. That is what makes 'speaker' one more channel of the same
     * announcement rather than a second, differently-keyed gate.
     *
     * @param {object} spec
     * @param {string} spec.source_cid        routine_cid the notice came from
     * @param {string} spec.name              routine name, the fallback text
     * @param {string} [spec.message_template] resolved against context for the key
     * @param {object} [spec.context]         execution context (carries event_type)
     * @param {string} [spec.discriminator]   extra key material for per-channel scoping
     */
    isRepeatSuppressed({ source_cid, name, message_template, context = {}, discriminator = '' }) {
        if (context.event_type !== EVENT_TYPE.SYSTEM) return false;

        const window_ms = (this.App.config?.notification_defaults?.repeat_suppress_seconds ?? 300) * 1000;
        if (window_ms <= 0) return false;

        const now = Date.now();
        const key = `${source_cid}|${discriminator}|${this._resolveTts(message_template || name, context)}`;
        const last = this._recentNotices.get(key);
        if (last && now - last < window_ms) {
            log(this.App, 'INFO', 'Notification',
                `Suppressed repeat of "${name}" (${Math.round((now - last) / 1000)}s since last)`);
            return true;
        }

        this._recentNotices.set(key, now);
        if (this._recentNotices.size > 200) {
            for (const [k, t] of this._recentNotices) {
                if (now - t >= window_ms) this._recentNotices.delete(k);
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
     * non-admins, and isRepeatSuppressed only engages for it — so a flapping
     * subsystem still collapses into one email instead of a hundred.
     *
     * ⚠ THE LINE BELOW IS NOW A STATEMENT, NOT A DECISION. executeRoutine
     * DERIVES event_type from the routine's own system_key, so this value is
     * confirmed rather than chosen and a caller can no longer override it — that
     * is deliberate, because the caller overriding it is how the same routine
     * came to answer to two different preference switches. It stays written here
     * because reading fireSystem and having to leave to learn what kind of news
     * it produces is worse than one redundant line.
     *
     * ⚠ THE CONTEXT SPREAD STILL COMES LAST, for the tokens: what the caller
     * passes (its subjects, {category}) reaches the announcement's
     * message unchanged, because the Tell Someone step resolves its sentence
     * from this very object.
     *
     * ⚠⚠ {message} IS ONE OF THOSE TOKENS, and it is the reason executeRoutine
     * no longer overwrites context.message unconditionally. System Fault's
     * sentence is "System fault in {category}: {message}", where {message} is
     * the fault text Server.js passes in here. Migration 2039 moved every
     * routine's sentence onto its step and blanked message_template, so the old
     * unconditional write would have replaced this caller's text with the
     * routine's NAME — the loudest thing the house says, reporting its own title.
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
            event_type: EVENT_TYPE.SYSTEM,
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
     *   · `config.severity_routing` — a grid of checkboxes on System Settings that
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
     * ★ ONE OUTAGE IS ONE PIECE OF NEWS. A hub, a switch or a WiFi radio going
     * down takes every device behind it with it, and the callers detect that one
     * node at a time — _syncNodes marks each leftover offline in a loop,
     * recheckOfflineNodes restores them the same way. Firing per node mailed the
     * house twelve times about one event. So this no longer fires: it COLLECTS,
     * and a short window later one notice names them all.
     *
     * ⚠ IT COLLECTS RATHER THAN TAKING A LIST, because the list is not reachable
     * from every caller. The restore fires three frames below the loop that holds
     * it (recheckOfflineNodes → syncNodeById → _syncNode → _handleNodeRestored),
     * and single restores arrive from protocol events with no loop at all. A
     * collector is indifferent to call depth; a list parameter would have covered
     * two of the four paths.
     *
     * ⚠ THE BUCKET IS THE SYSTEM ROUTINE KEY, so "Notify me" and "Wake me"
     * devices never merge. They are two different user-editable routines and
     * folding a critical freezer into a digest of four lamps would demote the one
     * alert the user asked to be woken for. Offline and recovered are likewise
     * separate keys, so they cannot mix either.
     *
     * ⚠ EVERY OFFLINE NOTICE IS NOW UP TO ONE WINDOW LATE, including the critical
     * one, and that is deliberate rather than overlooked: a node is not declared
     * offline until it has missed VERIFY_MAX_ATTEMPTS pings VERIFY_INTERVAL_MS
     * apart (60-90s), and recovery is found by a 300s recheck. A 20s window is
     * noise against the detection latency it rides on, and a per-bucket exception
     * would buy back nothing measurable in exchange for two code paths.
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
        //
        // ⚠ THE PHASE PICKS A MAP, IT DOES NOT PICK A KEY. Recovery used to be
        // the literal 'node.online' for every response, which is how "Wake me"
        // came to raise an alarm it could not stand down — and, once the buckets
        // below became the bundling buckets, how a critical device's return came
        // to be merged into a digest of ordinary ones despite the rule two
        // paragraphs down saying it never would. Both halves are lookups now, so
        // the symmetry is structural rather than remembered (migration 2057).
        const Alert_Key = phase === 'offline' ? OFFLINE_ALERT_KEY : ONLINE_ALERT_KEY;
        const key = Alert_Key[response] ?? Alert_Key[RESPONSE.NOTIFY];

        const window_ms = (this.App.config?.notification_defaults?.offline_bundle_seconds ?? 20) * 1000;

        // Zero disables bundling — the notice fires on the spot, exactly as it
        // did before. Same escape hatch repeat_suppress_seconds offers.
        if (window_ms <= 0) {
            await this._fireOfflineBundle(key, [context]);
            return;
        }

        let Bundle = this._offlineBundles.get(key);
        if (!Bundle) {
            Bundle = { Members: [], timer: null };
            this._offlineBundles.set(key, Bundle);

            // A FIXED window from the first arrival, not a debounce that resets
            // on each one: a slow trickle of failures must still be reported
            // within a bounded time, and a resetting timer can be held open
            // indefinitely by exactly the flapping fabric this exists to survive.
            Bundle.timer = setTimeout(() => { this._flushOfflineBundle(key); }, window_ms);
        }
        Bundle.Members.push(context);
    }

    /**
     * Send one bucket's collected transitions as a single notice, and forget it.
     * Never throws — it runs off a timer, where a rejection has nowhere to go.
     *
     * @param {string} key system routine key ('node.offline', ...)
     */
    async _flushOfflineBundle(key) {
        const Bundle = this._offlineBundles.get(key);
        if (!Bundle) return;

        this._offlineBundles.delete(key);
        clearTimeout(Bundle.timer);

        try {
            await this._fireOfflineBundle(key, Bundle.Members);
        } catch (error) {
            log(this.App, 'ERROR', 'Notification', `Failed to fire bundled "${key}" notice`, error);
        }
    }

    /**
     * Flush every pending bucket now. Called on shutdown so an outage detected
     * seconds before a restart is still reported — nothing re-detects it, because
     * the node's status is already written and the restarted server sees no
     * transition to announce.
     */
    async flushOfflineBundles() {
        for (const key of [...this._offlineBundles.keys()]) {
            await this._flushOfflineBundle(key);
        }
    }

    /**
     * Turn N collected transitions into the tokens the notice's template reads.
     *
     * @param {string}   key     system routine key
     * @param {object[]} Members the collected fireOffline contexts
     */
    async _fireOfflineBundle(key, Members) {
        if (Members.length === 0) return;

        // One subject per device; fillTemplate turns them into one phrase,
        // whether it names one device or stands in for twelve (nameList, and
        // migration 2056 for the templates that receive it).
        const subjects = [];
        for (const Member_ of Members) subjects.push(await this.App.Device.nameParts(Member_.node_cid));

        await this.fireSystem(key, {
            subjects,
            device_count:       Members.length,

            // ⚠ THE DEEP LINK ONLY SURVIVES A BUNDLE OF ONE. node_cid is what
            // gives the email its "View device" line and the inbox row its
            // tap-target (_targetCidFromContext); carrying one member's cid on a
            // notice about twelve would open an arbitrary one of them. Dropped
            // instead, so the row falls through to the routine — which is the
            // honest subject of a bundled notice.
            ...(Members.length === 1 ? { node_cid: Members[0].node_cid } : {}),
        });
    }

    /**
     * Fire a SUBSYSTEM transition alert — Matter, the YoLink cloud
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
     * Each subsystem has its OWN editable alert — "Matter Could Not Start",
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
     * ─── THE CALL SITES, AND WHY THEY ARE THE ONLY ONES ─────────────────────
     *
     * Measured against a live system_log holding 149 ERROR rows over two weeks
     * (2026-09-19). The question asked of each was the contract above: does
     * anything ELSE report this, and does a retry or debounce already cover it?
     *
     *   Server.js uncaughtException  the house is about to lose its server
     *   _deliverEmail                mail is configured and being refused
     *   LocalAdapter.sendClusterCommand     a present speaker was told to sound and could not
     *
     * ⚠ EVERYTHING ELSE IN THAT LOG WAS REJECTED, and the counts are why —
     * re-adding any of these is re-adding the "every ERROR raises an alert"
     * behaviour this function replaced:
     *
     *   YoLinkAdapter.mqtt connack timeouts (61 rows)  the yolink subsystem announced
     *       the same fortnight as THREE outages. 20 log lines per event is
     *       exactly what a debounce is for, and it already ran.
     *   PwaServer / ClientConnector command errors (50)  already returned to the
     *       client that asked. A person saw it; nobody needs telling twice.
     *   MatterAdapter.readAttribute, processClusterCommand, _handleNodeOffline (24)
     *       a device being dark, restated by whichever layer noticed. fireOffline
     *       owns that, severity-gated, once.
     *   MatterAdapter.connect (2)  the matter subsystem, alerting, behind a retry loop.
     *   HealthMonitor "probe could not run" (1)  the probe's own designed answer
     *       — it reports unknown rather than down, which is the point.
     *   _log write failures  a database that cannot be written cannot be
     *       announced by a stack that reads its own rows out of it. Stated on
     *       the `database` subsystem, which is status-only for the same reason.
     *
     * @param {object} context template tokens ({category}, {message})
     */
    async fireFault(context = {}) {
        const route = this._route([SITUATIONS.SYSTEM_FAULT]);
        if (!route) return;

        // ⚠⚠ A FAULT RAISED WHILE ANNOUNCING A FAULT IS A LOOP, and the shape is
        // not hypothetical: the System Fault routine ships with an `email`
        // channel, so a fault about EMAIL is announced down the very pipe that
        // just failed — which fails, which raises a fault. The delivery call
        // sites below each key on a state TRANSITION, which already closes their
        // own version of this; the guard is here because the next call site
        // might not, and a loop in the notification stack takes the house's
        // ability to report anything with it.
        //
        // An unrelated fault arriving inside this window is dropped rather than
        // queued. Deliberate: it is still in system_log with everything a person
        // needs, and a queue here is a queue that can itself fail while full.
        if (this._announcingFault) {
            log(this.App, 'WARN', 'Notification',
                `Fault during a fault announcement — logged, not announced: ` +
                `${context.category ?? '?'}: ${context.message ?? ''}`);
            return;
        }

        this._announcingFault = true;
        try {
            // system_key IS the situation key, as with conditions — no lookup
            // table between detecting something and announcing it.
            await this.fireSystem(SITUATIONS.SYSTEM_FAULT, {
                ...context,
            });
        } finally {
            this._announcingFault = false;
        }
    }

    /**
     * Close a run report: the moment a run that did not do everything it was
     * asked is either handed back to the person who started it, or announced as
     * one `run.failed` notice.
     *
     * ★★ ONE RUN, ONE NOTICE. A failed step, a verification that failed or could
     * not confirm, a safety interlock refusing, a device offline or deleted, an
     * If that could not check, a stop with error, a routine missing or disabled —
     * everything a run could not do arrives here as a report entry
     * (RunReport.addProblem) and leaves as a single notice. Two jammed doors in
     * "lock all" are one event, not two alerts in two formats.
     *
     * ★ HOW LOUD IS THE LOUDEST DEVICE INVOLVED — its own response, the same two
     * editable tiers as a device going offline. An entry with no device (a stop
     * with error, a deleted target, a missing routine) is at the default. A
     * safety interlock refusal is NEVER QUIETER THAN NOTIFY: the rule is the
     * user's own statement that this matters.
     *
     * Silent when:
     *   · someone watched the run and the answer reached them (the toast says it)
     *   · it was a dry run, which sent nothing
     *   · the run WAS a notice (fireSystem's run_by 'system') — the notice routines
     *     failing to deliver report through fireFault, and a failure notice about
     *     a failure notice is a loop
     *
     * ★ A LATE CONFIRMATION WITHDRAWS "COULD NOT CONFIRM". If the state a
     * verification gave up on has arrived by the time the run closes, the entry
     * is dropped — for the toast too. Passive: nothing is read from the device.
     *
     * ★ REPEATS. A cause that PERSISTS (offline, deleted, interlock refusing,
     * unreadable) is quiet for as long as it keeps recurring and speaks again
     * once it has been absent for the repeat window — so a watch retrying every
     * thirty seconds against an open door says it once, while a routine that
     * fails the same way every night says it every night. A one-off failure (a
     * jam, a rejected command) keeps the plain window from its last notice.
     *
     * @param {object}      report
     * @param {object}      [meta]
     * @param {string|null} [meta.source_cid]  what started the run — named in the notice
     * @param {object}      [meta.context]     the run's context
     * @param {boolean}     [meta.undelivered] a watched run whose answer reached nobody
     */
    async closeRunReport(report, { source_cid = null, context = {}, undelivered = false } = {}) {
        if (!report?.problems) return;
        report.problems = report.problems.filter(P_ => !this._confirmedSince(P_));

        if (context?.run_by === 'system') return;
        if (report.watched && !undelivered) return;

        const Due_ = report.problems.filter(P_ => P_.notify && !this._runProblemSuppressed(P_));
        if (Due_.length === 0) return;

        const response = inheritResponse(Due_.map(P_ => this._problemResponse(P_)));
        if (!this._route([SITUATIONS.RUN_FAILED], response)) return;
        const key = RUN_FAILED_ALERT_KEY[response] ?? RUN_FAILED_ALERT_KEY[RESPONSE.NOTIFY];

        const subjects = [];
        for (const cid of new Set(Due_.flatMap(P_ => P_.cids.map(baseCid)))) {
            subjects.push(await this.App.Device.nameParts(cid));
        }

        // Not awaited: the run's caller should not wait on a mail server.
        this.fireSystem(key, {
            message:            Due_.map(P_ => P_.text).join('; '),
            subjects,
            routine_name:       source_cid ? await cidName(this.App, source_cid) : null,
        }).catch(error => log(this.App, 'ERROR', 'Notification',
            `Could not announce a run that failed: ${error.message}`));
    }

    /**
     * Announce, on its own, a safety interlock refusing a command that no run
     * and no person asked for — a curve, a hold indicator, anything added later.
     * Everything else a refusal reaches is a run, and says it in that run's
     * report. See DeviceService.interlockRefusal.
     *
     * @param {string} cid      - the refused service
     * @param {string} message  - the refusal, naming devices, never cids
     */
    async reportInterlock(cid, message) {
        const report = newRunReport();
        addProblem(report, { text: message, key: cid, cids: [cid],
                             interlock: true, cause: `INTERLOCK:${cid}` });
        await this.closeRunReport(report);
    }

    /** Has the state a verification could not confirm arrived since? */
    _confirmedSince(Problem_) {
        if (!Problem_.confirm?.length) return false;
        return Problem_.confirm.every(C_ =>
            String(this.App.DeviceService?.readConditionValue(C_.cid).value) === C_.expected);
    }

    /** How loud one problem is: its loudest device, interlocks never below Notify. */
    _problemResponse(Problem_) {
        const responses = [];
        for (const cid of Problem_.cids) {
            const Cids_ = isGroupCid(baseCid(cid))
                ? (this.App.Group?.getGroup(baseCid(cid))?.members ?? [])
                : [cid];
            for (const member of Cids_) {
                const node = this.App.DeviceService?.getNode(nodeCidOf(member) ?? '');
                if (node) responses.push(resolveResponse(node));
            }
        }
        if (Problem_.interlock) responses.push(RESPONSE.NOTIFY);
        return inheritResponse(responses);
    }

    /** The repeat rule for run problems — see closeRunReport. Records the sighting. */
    _runProblemSuppressed(Problem_) {
        const window_ms = (this.App.config?.notification_defaults?.repeat_suppress_seconds ?? 300) * 1000;
        if (window_ms <= 0) return false;

        const now = Date.now();
        let suppressed;
        if (Problem_.cause) {
            const key  = `standing|${Problem_.key}|${Problem_.cause}`;
            const last = this._runProblemsSeen.get(key);
            this._runProblemsSeen.set(key, now);    // every sighting extends the quiet
            suppressed = last !== undefined && now - last < window_ms;
        } else {
            const key  = `once|${Problem_.key}|${Problem_.text}`;
            const last = this._runProblemsSeen.get(key);
            suppressed = last !== undefined && now - last < window_ms;
            if (!suppressed) this._runProblemsSeen.set(key, now);
        }

        if (this._runProblemsSeen.size > 500) {
            for (const [k, t] of this._runProblemsSeen) {
                if (now - t >= window_ms) this._runProblemsSeen.delete(k);
            }
        }
        if (suppressed) {
            log(this.App, 'INFO', 'Notification', `Suppressed repeat of run problem: ${Problem_.text}`);
        }
        return suppressed;
    }

    // How long a looping sound plays as a sample when config.sound_sample_seconds
    // does not say.
    static SAMPLE_SECONDS_DEFAULT = 5;

    /**
     * Play one sound on the speakers a routine step would use, so a person
     * choosing it can hear it first — the routine editor's sample button.
     *
     * ★ SENT AS THE STEP'S OWN Play, through processClusterCommand, so it sounds
     * on that speaker at that volume and every protocol answers it the way it
     * answers a routine: a Pi output plays the named file, a SpeakerHub its
     * tone. Nothing here knows which.
     *
     * Once, and a looping sound for at most config.sound_sample_seconds (a
     * Duration is ignored by a sound that does not loop — playPlan). Never the
     * step's words: a sample is the sound alone.
     *
     * ★ A NEW SAMPLE STOPS THE LAST ONE, or five taps down the list play five
     * sounds in a row. Only a SAMPLE is stopped — an alert sounding on the
     * same speaker is not ours to cut short — and only where the speaker has
     * an Off (a SpeakerHub has none, so there the new tone simply follows).
     *
     * @param {string[]} cluster_cids  the speakers, already resolved
     * @param {object}   Args_         Play arguments: the sound, and Volume
     * @param {object}   context       who asked ({ by })
     */
    async sampleSound(cluster_cids, Args_, context) {
        const seconds = Number(this.App.config?.sound_sample_seconds);
        const Play_ = {
            ...Args_,
            Repeat:   0,
            Duration: Number.isFinite(seconds) && seconds > 0 ? seconds : Notification.SAMPLE_SECONDS_DEFAULT,
        };
        delete Play_.Message;

        const DS = this.App.DeviceService;
        await Promise.all(cluster_cids.map(async cluster_cid => {
            if (this._SAMPLING.has(cluster_cid)
                && DS.eligibleCommands(cluster_cid).some(cmd => cmd.name === 'Off')) {
                await DS.processClusterCommand(cluster_cid, 'Off', null, 'client', context);
            }
            const result = await DS.processClusterCommand(cluster_cid, 'Play', Play_, 'client', context);

            // Marked until THIS sample is silent; a later sample re-marks it, so
            // an earlier one finishing must not clear the later one's mark.
            const token = Symbol();
            this._SAMPLING.set(cluster_cid, token);
            DS.whenSilent(cluster_cid).finally(() => {
                if (this._SAMPLING.get(cluster_cid) === token) this._SAMPLING.delete(cluster_cid);
            });
            return result;
        }));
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

            const recipient = this.emailAddressOf(user_id);
            if (!recipient) {
                throw new Error('No email address on this account');
            }

            if (!force) return { recipient };

            const cfg = this.App.config.email;
            await this._deliverEmail({
                from:    cfg.from || cfg.user,
                to:      recipient,
                subject: `${BRAND} Test Notification`,
                text:    `This is a test notification from your ${BRAND} home automation system.`,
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
                const message = (text || '').trim() || `${BRAND} test notification`;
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

    /**
     * Resolve a template, then scrub any cids to their "service - location - …"
     * names via the same central resolver logs use — the single chokepoint for
     * user-facing text across every channel (email, in-app, audio).
     *
     * Public because the routine engine renders through it too: a Tell Someone
     * step's sentence, a Stop with error's message and every string argument
     * of a command step. One renderer, so a token cannot read one way in an
     * announcement and another in the Play that speaks it.
     */
    async renderText(template, context) {
        return scrubCids(this.App, this._resolveTts(template, context));
    }

    // ========================================================================
    // PRIVATE DISPATCH
    // ========================================================================

    /**
     * Write one delivery-outcome row to notification_log. Thin wrapper around
     * _log() that fills the fields every channel sender repeats (source/name,
     * level, event_type) so call sites only state what differs.
     */
    _logOutcome(Notice_, channel_type, status, { user_id = null, title = null, message = '', error_msg = null } = {}) {
        return this._log({
            user_id,
            source_cid:   Notice_.source_cid,
            channel_type,
            // ⚠ THE FALLBACK MUST NAME A KEY THE PREFERENCE MATRIX OFFERS. This
            // read 'alert' — first hardcoded, then as a default — for long
            // enough to outlive the subsystem it named: notification_pref is
            // keyed by event_type, so a row logged under a key with no switch
            // was governed by nothing, and getInbox's admin filter reads the
            // same column. DEFAULT_EVENT_TYPE is that key, said once.
            event_type:   Notice_.event_type ?? DEFAULT_EVENT_TYPE,
            title:        title ?? Notice_.name,
            message,
            level:        Notice_.level,
            status,
            error_msg,
        });
    }

    /**
     * Record that a channel was not even TRIED, and why.
     *
     * ★★ THE ONE WRITER OF A SKIP, and it exists because the speaker channels
     * had no way to reach it. `sound` and `tts` never pass through _dispatch —
     * they become a Play on an annunciator — so a house with no speaker, or no
     * speech service, left NO row at all while email in the identical state left
     * a `skipped` row with a sentence. Four channels, one question, one answer,
     * one place it is written down.
     *
     * The caller supplies only what it knows about the announcement; the notice
     * shape is built here so a skip row and a delivered row are the same kind of
     * record and can be read together.
     */
    async recordChannelSkip({ source_cid, name, context = {}, channel, reason, user_id = null }) {
        await this._recordSkip({
            source_cid,
            name,
            message_template: '{message}',
            level:            LEVEL.SERIOUS,
            event_type:       context.event_type ?? DEFAULT_EVENT_TYPE,
        }, channel, reason, { user_id });
    }

    // The shared half: one log line and one `skipped` row, however the caller got
    // here. `level` is the LOG level only — an unimplemented channel is a WARN
    // for the developer, an optional one that was never set up is ordinary INFO —
    // and the row is identical either way, because to a reader asking "why did
    // nothing happen" the two are the same answer.
    async _recordSkip(Notice_, channel_type, reason, { user_id = null, level = 'INFO' } = {}) {
        log(this.App, level, 'Notification',
            `Skipped "${channel_type}" for "${Notice_.name}": ${reason}`);
        await this._logOutcome(Notice_, channel_type, 'skipped', {
            user_id,
            error_msg: reason,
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
    channelUnavailable(action_type, Overrides_ = {}) {
        return channelUnavailable(action_type, this.channelFacts(Overrides_));
    }

    /**
     * Everything the availability rule needs to know about THIS server.
     *
     * ★ ONE ASSEMBLY OF THE FACTS, so the executor's skip, the Broken
     * inventory's "reaches nobody" and the routine editor's greyed-out button
     * are all answering from the same reading. Three call sites each building
     * their own object is three chances for one of them to forget a channel.
     *
     * ⚠ `speaker_configured` IS NOT A SERVER FACT and is not assembled here.
     * Whether an announcement has a speaker depends on WHICH annunciator that
     * step names — a step pointing at a real speaker is configured even on a box
     * whose default output is unset — so the caller that knows the step passes it
     * in. It defaults to true in the rule for exactly that reason: a reader with
     * no step in hand must not be told the house has no speakers.
     */
    channelFacts(Overrides_ = {}) {
        return {
            email_configured: !!this._emailTransporter,
            // ⚠ INSTALLED, not working. A crashed speech service is reported by
            // the tts pip and fails loudly through the Play; it must NOT be
            // skipped here as though it were absent. See speechInstalled.
            // Last known, never a probe: this is on the path of every
            // announcement, and the health poll already refreshes it.
            speech_installed: this.Audio ? this.Audio.speechInstalled() : true,
            // The two HEALTH facts, read only by the DISPLAY question
            // (channelNotWorking), never by dispatch. Kept beside their
            // configured/installed counterparts rather than folded into them —
            // see speechWorking for why collapsing the pair is a bug.
            email_healthy:    this.emailHealthy(),
            speech_working:   this.Audio ? this.Audio.speechWorking() : true,
            ...Overrides_,
        };
    }

    /**
     * Route a single action to its sender, applying the recipient's own
     * suppression check on the way. Logs every outcome.
     */
    async _dispatch(action, Notice_, context) {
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
            await this._recordSkip(Notice_, action.action_type, unavailable,
                { user_id: action.user_id ?? null });
            return;
        }

        const sender = this._senders[action.action_type];
        if (!sender) {
            await this._recordSkip(Notice_, action.action_type,
                `Unknown action_type: ${action.action_type}`,
                { user_id: action.user_id ?? null, level: 'WARN' });
            return;
        }

        try {
            await sender(action, Notice_, context);
            log(this.App, 'INFO', 'Notification',
                `Dispatched "${action.action_type}" for "${Notice_.name}"`);
        } catch (error) {
            log(this.App, 'ERROR', 'Notification',
                `Failed to dispatch "${action.action_type}" for "${Notice_.name}"`, error);
            await this._logOutcome(Notice_, action.action_type, 'failed', {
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
        return this._getUsersByRole(role).filter(id => this.emailAddressOf(id));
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

        // ⚠ ONE TIMEOUT FOR EVERY STAGE, AND NOT NODEMAILER'S. Its defaults are 2
        // minutes to connect and 10 of silence, and a Tell Someone step waits on
        // the send — so a stalled mail server held a routine for up to twelve
        // minutes a recipient, answering "already running" to its alarm the
        // whole time. The app notification never waits on email; the step does.
        const timeout_ms = (Number(cfg.timeout_seconds) > 0 ? Number(cfg.timeout_seconds) : 30) * 1000;
        this._emailTransporter = nodemailer.createTransport({
            host:   cfg.host,
            port:   cfg.port   ?? 587,
            secure: cfg.secure ?? false,
            auth: {
                user: cfg.user,
                pass: password,
            },
            connectionTimeout: timeout_ms,
            greetingTimeout:   timeout_ms,
            socketTimeout:     timeout_ms,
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
        // boot or a config save. A status read must never wait on the thing it reports.
        this._emailHealthy = null;
        this._emailTransporter.verify()
            .then(() => { this._emailHealthy = true; })
            .catch(err => {
                this._emailHealthy = false;
                log(this.App, 'WARN', 'Notification',
                    `Email credentials rejected by ${cfg.host}: ${err.message}`);
            });
    }

    /**
     * Send one email, and record what the attempt PROVES about deliverability.
     *
     * ★ THE ONLY PLACE sendMail IS CALLED. Health used to be recorded by the
     * notice path alone, so the other two senders — the test button and the
     * invite/reset mail — could deliver perfectly while the system went on
     * reporting email as down. That is exactly what happened: an outage refused
     * a notice at 22:39, a test email succeeded at 22:55, and the strip still
     * read failed, because a test was never able to say so.
     *
     * A send is better evidence than any probe: it is the actual thing email is
     * for. So every send reports, and every send reports the same way.
     *
     * @param {object} message - nodemailer message
     */
    async _deliverEmail(message) {
        try {
            const result = await this._emailTransporter.sendMail(message);
            this._emailHealthy = true;
            return result;
        } catch (error) {
            // ★★ THE FAULT IS RAISED ON THE TRANSITION, NOT ON THE FAILURE, and
            // that is the whole difference between a report and a flood. Three
            // recipients refused by one bad password is ONE outage; firing per
            // send would announce it three times, and a nightly routine would
            // announce it again every night. Same rule HealthMonitor applies to
            // a subsystem going down, for the same reason.
            //
            // ★ IT IS ALSO WHAT MAKES THE ANNOUNCEMENT SAFE. The System Fault
            // routine carries an `email` channel, so this fault is sent down the
            // pipe that just failed — and that send lands here again with
            // _emailHealthy ALREADY false, so there is no second transition and
            // no second fault. fireFault's own re-entrancy guard is the belt to
            // this brace.
            //
            // ⚠ NOT AWAITED. This is the per-recipient send path; holding it
            // open for a whole fault announcement — which itself waits on an
            // SMTP round-trip that is going to time out — would make one bounce
            // cost every later recipient that delay. Same reasoning as the
            // unawaited verify() above.
            const was_healthy = this._emailHealthy !== false;
            this._emailHealthy = false;
            if (was_healthy) {
                this.fireFault({
                    category: 'Email',
                    message:  `Delivery failed and no mail is being sent: ${error.message}`,
                }).catch(err => log(this.App, 'ERROR', 'Notification',
                    `Could not announce the email fault: ${err.message}`));
            }
            throw error;
        }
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
     * Send a single transactional email directly (not tied to a notice).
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
        await this._deliverEmail({ from, to, subject, text });
        log(this.App, 'INFO', 'Notification', `Direct email sent to ${to}`);
    }

    async _sendEmail(action, Notice_, context) {
        if (!this._emailTransporter) {
            throw new Error('Email transporter not configured');
        }

        const cfg     = this.App.config.email;
        const from    = cfg.from || cfg.user;
        const subject = await this.renderText(action.subject_template || Notice_.name, context);
        let   body    = await this.renderText(Notice_.message_template  || Notice_.name, context);

        // Every notice carries the time it fired, alongside the message.
        body += `\n\nTime: ${new Date().toLocaleString()}`;

        // Deep-link to the device page so the recipient can act (e.g. reclassify
        // a noisy device's offline tier) straight from the notification.
        const base = this.App.getPublicUrl();
        if (base && context.node_cid) {
            body += `\n\nView device: ${base}/?device=${encodeURIComponent(context.node_cid)}`;
        }

        // ⚠ ONE WAY TO NAME RECIPIENTS. This used to fork four ways on a
        // `target_users` enum — 'all' | 'role' | 'ids' | 'specific' — each with
        // its own companion field, which is what made "the admins, AND Cynthia"
        // inexpressible: the enum could only be one of them at a time. The
        // audience is one list, so the fork went with it (migration 2041).
        const user_ids = this._resolveAudience(action.audience);

        if (user_ids.length === 0) {
            log(this.App, 'WARN', 'Notification',
                `Email for "${Notice_.name}": no eligible users found`);
            return;
        }

        // Recipients are independent — send concurrently so one slow SMTP
        // round-trip doesn't serialize the rest.
        await Promise.allSettled(user_ids.map(async user_id => {
            if (this._isSuppressed('email', user_id, context)) {
                await this._logOutcome(Notice_, 'email', 'suppressed', {
                    user_id, title: subject, message: body,
                });
                log(this.App, 'INFO', 'Notification',
                    `Email suppressed for user ${user_id} ("${Notice_.name}")`);
                return;
            }

            // One address per person, so this is one send rather than a loop over
            // rows — _resolveAudience already refused anyone without one.
            const to = this.emailAddressOf(user_id);

            try {
                await this._deliverEmail({ from, to, subject, text: body });
                await this._logOutcome(Notice_, 'email', 'sent', {
                    user_id, title: subject, message: body,
                });
                log(this.App, 'INFO', 'Notification',
                    `Email sent to ${to} for "${Notice_.name}"`);
            } catch (error) {
                log(this.App, 'ERROR', 'Notification',
                    `Email failed for ${to}: ${error.message}`);
                await this._logOutcome(Notice_, 'email', 'failed', {
                    user_id, title: subject, message: body, error_msg: error.message,
                });
            }
        }));
    }

    /**
     * Where this user gets mail, or null when they are not a recipient at all.
     *
     * ★★ ONE ADDRESS, ON THE ACCOUNT — and this predicate is the ONLY place that
     * answers it, for every arm of every audience. It used to be answered from a
     * second table, `notification_channel`, whose rows were written by a settings
     * field and by nothing else: creating an account did not create one. So the
     * editor's picker (built from user_account, via USER_GET_ALL) offered people
     * the resolver could not reach, and "Everyone" meant "everyone who once
     * visited that settings row" — one person on the live database. Two answers
     * to one question, disagreeing in silence. Migration 2043 dropped the table.
     *
     * ⚠ AN AGENT IS NOT A RECIPIENT. `ai-agent@local` is a routable-looking
     * string on an account that is a service identity, and mailing the thing that
     * edits the house is not an audience. The editor already excludes the `ai`
     * role when it builds its list; before 2043 the server excluded it only by
     * accident — the agent happened to have no channel row — so the rule is
     * stated here now rather than left to a coincidence that has been removed.
     */
    emailAddressOf(user_id) {
        const User_ = this.USERS.get(user_id);
        if (!User_ || User_.role === 'ai') return null;
        const address = String(User_.email ?? '').trim();
        return address || null;
    }

    /**
     * Collect all user_ids the house can mail.
     */
    _getAllEmailUsers() {
        return [...this.USERS.keys()].filter(id => this.emailAddressOf(id));
    }

    /**
     * Turn a Tell Someone audience — one flat list of Everyone / roles / people —
     * into the user_ids to mail.
     *
     * ★ IT UNIONS, AND THE THREE KINDS ARE NOT RANKED. "the admins, and also
     * Cynthia" is one audience, so naming somebody who is already covered by a
     * role adds nothing rather than narrowing anything. Everyone collapses the
     * list on the way in (see normalizeAudience) so it cannot arrive here beside
     * a name it contradicts.
     *
     * ⚠ EVERY ARM ASKS emailAddressOf, AND ONLY IT. A user the house cannot mail
     * is not a recipient however they were named — by role, by name, or by
     * Everyone — and one predicate for all three is what stops the picker and the
     * resolver disagreeing about who exists.
     *
     * ⚠ A NAMED PERSON WHO CANNOT BE REACHED IS LOGGED. Dropping them silently is
     * half of how the two-table bug hid: the routine ran, the log said sent, and
     * nothing recorded that somebody the user had explicitly picked was not
     * among the recipients. Everyone and a role are counts nobody can check by
     * eye; a NAME is a promise, so its absence is worth a line.
     */
    _resolveAudience(audience) {
        const { everyone, roles, user_ids } = readAudience(audience);
        if (everyone) return this._getAllEmailUsers();

        const chosen = new Set();
        for (const role of roles) for (const id of this._getRoleEmailUsers(role)) chosen.add(id);
        for (const id of user_ids) {
            if (this.emailAddressOf(id)) { chosen.add(id); continue; }
            log(this.App, 'WARN', 'Notification',
                `Audience names user ${id}, who has no email address — not mailed`);
        }
        return [...chosen];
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

    /** Fill a template from context — see fillTemplate. */
    _resolveTts(template, context) {
        return fillTemplate(template, context);
    }

    /**
     * How long an output needs to wake, looked up by its ALSA name.
     *
     * The pad is a property of the speaker (see leadInSpec), so it is answered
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
     * want it. By the time anything asks this question, a sound is already
     * wanted.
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
        return path.join(Sound_.root, Sound_.file_path);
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
     * Rules — there is one:
     *   - Audio is a house annunciator with no per-user binding, so a per-user
     *     switch has nothing to say about it and it is never withheld here.
     *   - For per-user channels (email): opt-out model — deliver unless the user
     *     explicitly turned this event_type+channel off.
     *
     * ★ ONE QUESTION IS ASKED OF THE USER AND ONE IS HONOURED — the on/off
     * toggle in cardNotificationPrefs. Migration 2035 removed two of the tests
     * that used to live here, both for the same reason: neither was something a
     * user could state. `min_level` had no control anywhere in the client and was
     * written to SERIOUS by the server on every save, and quiet hours gated
     * email, which makes no noise. Before adding a second test, check that a
     * user can SEE the choice it reads.
     *
     * ★★ THE EMERGENCY BYPASS AND `context.bypass_suppression` WERE THE LAST TWO
     * TO GO, and they were not a policy anybody retired — they were code that
     * could no longer run. Every notice is built in one place, notify(), which
     * stamps SERIOUS, so no `level >= EMERGENCY` test could ever be true; that is
     * a CONSEQUENCE of 2035 removing `routine.level`, not an oversight, because a
     * routine states no level. And `bypass_suppression` had no writer anywhere in
     * the repo: its setter was `config.offline_policy`, which Config.js now
     * DELETES on sight as a retired key.
     *
     * ⚠ SO "CRITICAL" IS NOT A DELIVERY OVERRIDE, and must not be re-made into
     * one here. How loud a device is speaks by choosing WHICH ROUTINE runs
     * (OFFLINE_ALERT_KEY / ONLINE_ALERT_KEY) — the tier is already the answer,
     * and a second answer at delivery time is the shape 2035 deleted.
     *
     * @param {string} channel_type  'email' | 'audio'
     * @param {string} user_id       recipient (per-user channels only)
     * @param {object} [context]     may carry event_type
     */
    _isSuppressed(channel_type, user_id, context = {}) {
        if (channel_type !== 'email') return false;

        // ⚠ THE SAME DEFAULT THE ROW IS LOGGED UNDER, and it used to be a
        // different one ('system'). A notice arriving without an event_type was
        // therefore WRITTEN as one kind and SUPPRESSION-CHECKED as another, so
        // the switch the user flipped was never the switch consulted. Nothing
        // live hits this — notify() and fireSystem both set it — but the two
        // halves of one question must not be able to answer it differently.
        const event_type = context.event_type ?? DEFAULT_EVENT_TYPE;

        const prefs = this.PREFS.get(user_id) ?? [];
        const pref  = prefs.find(p => p.event_type === event_type && p.channel_type === channel_type);
        // Only enforced when the user configured a pref row — users with no row
        // stay on the opt-out default of "deliver everything".
        return !!pref && !pref.is_active;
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
                    (log_id, user_id, source_cid, channel_type, event_type,
                     title, message, level, status, error_msg, sent_at, target_cid)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    log_id,
                    log_entry.user_id    ?? null,
                    log_entry.source_cid ?? null,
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
     * Channel sender: post a notice to the in-app inbox.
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
    async _sendAppNotification(action, Notice_, context) {
        const message = await this.renderText(Notice_.message_template || Notice_.name || '', context);
        await this.postAppNotification({
            title:      await this.renderText(Notice_.name || '', context),
            message,
            level:      Notice_.level,
            event_type: context.event_type ?? DEFAULT_EVENT_TYPE,
            source_cid: Notice_.source_cid ?? null,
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
    async postAppNotification({ title, message, level = LEVEL.SERIOUS, event_type = DEFAULT_EVENT_TYPE, source_cid = null, target_cid = null }) {
        const log_id = await this._log({
            user_id: null,
            source_cid,
            channel_type: 'app_notification',
            event_type,
            title:        title || 'Notification',
            message,
            level,
            status:       'delivered',
            target_cid,
        });
        if (!log_id) return null;

        // A refresh signal, nothing more: the client re-reads its inbox, which
        // is where getInbox keeps system alerts from non-admins. The text used
        // to ride along and so reached every socket, system alerts included.
        this.App.broadcastEvent(EVENTS.NOTIFICATION_POSTED, { log_id });
        return log_id;
    }

    /**
     * Unacked inbox rows for a user. Non-admins never see system alerts.
     */
    async getInbox(user) {
        const isAdmin = this._userHasRole(user?.user_id, 'admin');
        return this.App.Database.all(
            `SELECT log_id, source_cid, event_type, title, message, level, sent_at, target_cid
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
        if (row.event_type === EVENT_TYPE.SYSTEM && !this._userHasRole(user?.user_id, 'admin')) {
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
