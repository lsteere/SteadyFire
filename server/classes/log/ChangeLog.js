// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CHANGE LOG
// ============================================================================
// What people changed: one event_log row (LOG_EVENT.CHANGE) for each command
// that created, edited, disabled or deleted something, saying who, what and —
// where it is one simple value — from what to what.
//
// Asked from the one place every command passes through (Commands.handle),
// before the handler and after it. BEFORE, because a deleted record can only be
// named while it exists and an old value only read while it is still there.
// Reading both ends is also what keeps a save that changed nothing out of the
// log, whatever the client sent.
//
// ★ A COMMAND THAT CHANGES SOMETHING IS IN _CHANGES, OR IN _NOT_CHANGES WITH
// THE REASON. audit() names any that is in neither at startup, so a command
// added later cannot go unlogged without anybody noticing.
//
// ★★ NEVER HERE: a password, a lock code, a key, or anything of the Organizer's.
// A setting is recorded by its name; its value only when it is an on/off.
//
// Fails open: a change is never refused, or slowed by more than its own reads,
// because it could not be recorded.
// ============================================================================

import { COMMANDS, LOG_EVENT, ORIGIN, CHANGE } from '../../../shared/Shared.js';
import { log, cidName, stripAutoName, personName, enabledFlag, isEnabled } from '../../../shared/Utils.js';
import { isProtocolCid, parseId, ENTITY } from '../../../shared/cid.js';
import { RUNTIME_SECRETS } from '../Config.js';

// The records a person edits: where each is kept, and the columns whose old and
// new values are worth recording. A record holds more than its row (a watch's
// Whens, a routine's steps), so an edit of one is logged even when no column
// here moved — unless `whole` says these columns are all there is to edit.
const _KIND = {
    watch:          { table: 'watch',          key: 'watch_cid',          columns: ['name', 'description', 'enabled'] },
    routine:        { table: 'routine',        key: 'routine_cid',        columns: ['name', 'description', 'enabled'] },
    curve:          { table: 'curve',          key: 'curve_cid',          columns: ['name', 'description'] },
    range:          { table: 'range_',         key: 'range_cid',          columns: ['name'] },
    schedule_allow: { table: 'schedule_allow', key: 'schedule_allow_cid', columns: ['name', 'description'] },
    mode:           { table: 'mode',           key: 'mode_cid',           columns: ['name', 'description', 'icon'], whole: true },
    group:          { table: 'cluster_group',  key: 'cluster_group_cid',  columns: ['name'], whole: true },
    kit:            { table: 'kit',            key: 'kit_cid',            columns: ['name', 'location_id'], whole: true },
    location:       { table: 'location',       key: 'location_id',        columns: ['name', 'parent_id'], whole: true },
    calc:           { table: 'calc_reading',   key: 'calc_cid',           columns: ['name'], whole: true },
    sound:          { table: 'sound',          key: 'sound_cid',          columns: ['name', 'heading'], whole: true },
};

// Columns recorded as "changed", without their text.
const _UNQUOTED = new Set(['description', 'email']);

// ── What each command changes ────────────────────────────────────────────────
//   act       a CHANGE value
//   kind      what was changed: a _KIND, or a word for something with no record
//   subjects  (App, params) → [{ cid, kind?, name?, read? }], where the record is
//             not simply _KIND's row. read() answers { field: value }, asked
//             before and after; a subject with one is logged only if it moved.
//   member    (params) → cid of the thing added or removed
//   field     what an edit with nothing to compare was about
//   needs_force  a probe unless force is true (elsewhere: unless it is false)
const _made    = kind => ({ act: CHANGE.CREATED, kind });
const _copied  = kind => ({ act: CHANGE.COPIED,  kind });
const _edited  = kind => ({ act: CHANGE.CHANGED, kind });
const _deleted = kind => ({ act: CHANGE.DELETED, kind });

const _CHANGES = new Map(Object.entries({
    // ── Devices and services ──
    [COMMANDS.DEVICE_TOGGLE]: { act: CHANGE.CHANGED, subjects: (App, p) => p.endpoint_cid
        ? [_service(App, p.endpoint_cid, ['enabled'])]
        : [_node(App, p.node_cid, ['enabled'])] },
    [COMMANDS.DEVICE_UPDATE]:   { act: CHANGE.CHANGED, subjects: _deviceSettings },
    [COMMANDS.ENDPOINT_RENAME]: { act: CHANGE.CHANGED, subjects: (App, p) => [_service(App, p.endpoint_cid, ['name'])] },
    [COMMANDS.NODE_REMOVE]:     { act: CHANGE.DELETED, subjects: (App, p) => [{ cid: p.node_cid }] },
    [COMMANDS.NODE_REMAP]:      { act: CHANGE.REPAIRED, needs_force: true, subjects: (App, p) => [{ cid: p.new_node_cid }] },
    [COMMANDS.NODE_UPDATE_FIRMWARE]: { act: CHANGE.CHANGED, field: 'firmware', subjects: (App, p) => [{ cid: p.node_cid }] },
    [COMMANDS.NODE_MOVE_NETWORK]:    { act: CHANGE.CHANGED, field: 'network',  subjects: (App, p) => [{ cid: p.node_cid }] },
    [COMMANDS.READING_SET_PLACEMENT]: { act: CHANGE.CHANGED, field: 'placement', subjects: (App, p) => [{ cid: p.host_cid }] },
    [COMMANDS.RANGE_ATTACH]: { act: CHANGE.CHANGED, subjects: (App, p) => (p.value_cids ?? []).map(cid => ({
        cid, read: () => ({ range: (App.Range?.ATTACH.get(cid) ?? []).map(r => App.Range.RANGES[r]?.name).filter(Boolean).join(', ') || null }),
    })) },
    [COMMANDS.INTERLOCK_SET]:    { act: CHANGE.CHANGED, kind: 'interlock', subjects: _interlock },
    [COMMANDS.INTERLOCK_DELETE]: { act: CHANGE.DELETED, kind: 'interlock', subjects: _interlock },
    [COMMANDS.CALC_UPDATE]:      _edited('calc'),

    // ── Watches, routines and what they go by ──
    [COMMANDS.WATCH_CREATE]:    _made('watch'),
    [COMMANDS.WATCH_DUPLICATE]: _copied('watch'),
    [COMMANDS.WATCH_UPDATE]:    _edited('watch'),
    [COMMANDS.WATCH_TOGGLE]:    _edited('watch'),
    [COMMANDS.WATCH_DELETE]:    _deleted('watch'),
    [COMMANDS.WATCH_REMINDER_CANCEL]: { act: CHANGE.CHANGED, kind: 'watch', field: 'reminders', subjects: (App, p) => [{ cid: p.watch_cid }] },
    [COMMANDS.ROUTINE_CREATE]:    _made('routine'),
    [COMMANDS.ROUTINE_DUPLICATE]: _copied('routine'),
    [COMMANDS.ROUTINE_UPDATE]:    _edited('routine'),
    [COMMANDS.ROUTINE_TOGGLE]:    _edited('routine'),
    [COMMANDS.ROUTINE_DELETE]:    _deleted('routine'),
    [COMMANDS.CURVE_CREATE]:    _made('curve'),
    [COMMANDS.CURVE_DUPLICATE]: _copied('curve'),
    [COMMANDS.CURVE_UPDATE]:    _edited('curve'),
    [COMMANDS.CURVE_DELETE]:    _deleted('curve'),
    [COMMANDS.RANGE_CREATE]:    _made('range'),
    [COMMANDS.RANGE_DUPLICATE]: _copied('range'),
    [COMMANDS.RANGE_UPDATE]:    _edited('range'),
    [COMMANDS.RANGE_DELETE]:    _deleted('range'),
    [COMMANDS.SCHEDULE_ALLOW_CREATE]:    _made('schedule_allow'),
    [COMMANDS.SCHEDULE_ALLOW_DUPLICATE]: _copied('schedule_allow'),
    [COMMANDS.SCHEDULE_ALLOW_UPDATE]:    _edited('schedule_allow'),
    [COMMANDS.SCHEDULE_ALLOW_DELETE]:    _deleted('schedule_allow'),
    [COMMANDS.MODE_CREATE]: _made('mode'),
    [COMMANDS.MODE_UPDATE]: _edited('mode'),
    [COMMANDS.MODE_DELETE]: _deleted('mode'),
    [COMMANDS.MODE_ADD_ACTION]:      { act: CHANGE.MEMBER_ADDED,   kind: 'mode', member: p => p.action_cid },
    [COMMANDS.MODE_REMOVE_ACTION]:   { act: CHANGE.MEMBER_REMOVED, kind: 'mode', member: p => p.action_cid },
    [COMMANDS.MODE_REORDER_ACTIONS]: { act: CHANGE.CHANGED, kind: 'mode', field: 'order', subjects: () => [{ cid: null }] },
    [COMMANDS.CALENDAR_SET_CUSTOM]:  { act: CHANGE.CHANGED, kind: 'special_dates', subjects: () => [{ cid: null }] },

    // ── Groups, kits, places, sounds ──
    [COMMANDS.GROUP_CREATE]: _made('group'),
    [COMMANDS.GROUP_UPDATE]: _edited('group'),
    [COMMANDS.GROUP_DELETE]: _deleted('group'),
    [COMMANDS.GROUP_ADD_MEMBER]:    { act: CHANGE.MEMBER_ADDED,   kind: 'group', member: p => p.cluster_cid },
    [COMMANDS.GROUP_REMOVE_MEMBER]: { act: CHANGE.MEMBER_REMOVED, kind: 'group', member: p => p.cluster_cid },
    [COMMANDS.KIT_CREATE]: _made('kit'),
    [COMMANDS.KIT_UPDATE]: _edited('kit'),
    [COMMANDS.KIT_DELETE]: _deleted('kit'),
    [COMMANDS.KIT_ADD_MEMBER]:    { act: CHANGE.MEMBER_ADDED,   kind: 'kit', member: p => p.endpoint_cid },
    [COMMANDS.KIT_REMOVE_MEMBER]: { act: CHANGE.MEMBER_REMOVED, kind: 'kit', member: p => p.endpoint_cid },
    [COMMANDS.LOCATION_CREATE]: _made('location'),
    [COMMANDS.LOCATION_UPDATE]: _edited('location'),
    [COMMANDS.LOCATION_MOVE]:   _edited('location'),
    [COMMANDS.LOCATION_DELETE]: _deleted('location'),
    [COMMANDS.SOUND_ADD]:    _made('sound'),
    [COMMANDS.SOUND_UPDATE]: _edited('sound'),
    [COMMANDS.SOUND_DELETE]: _deleted('sound'),

    // ── People ──
    [COMMANDS.USER_CREATE]:      { act: CHANGE.CREATED, kind: 'user', key: 'user_id' },
    [COMMANDS.USER_UPDATE]:      { act: CHANGE.CHANGED, kind: 'user', subjects: (App, p) => [_person(App, p.user_id, ['display_name', 'email'])] },
    [COMMANDS.USER_UPDATE_ROLE]: { act: CHANGE.CHANGED, kind: 'user', subjects: (App, p) => [_person(App, p.target_user_id, ['role'])] },
    [COMMANDS.USER_DELETE]:      { act: CHANGE.DELETED, kind: 'user', subjects: (App, p) => [{ cid: p.user_id }] },
    [COMMANDS.USER_FORCE_RESET]: { act: CHANGE.CHANGED, kind: 'user', field: 'password', subjects: (App, p) => [{ cid: p.target_user_id }] },
    // Theirs: the person who set it is the account it is on.
    [COMMANDS.USER_SET_PASSWORD]:    { act: CHANGE.CHANGED, kind: 'user', field: 'password', subjects: _themselves },
    [COMMANDS.USER_CHANGE_PASSWORD]: { act: CHANGE.CHANGED, kind: 'user', field: 'password', subjects: _themselves },
    [COMMANDS.AUTHZ_UPDATE]:   { act: CHANGE.CHANGED, kind: 'permissions',    subjects: () => [{ cid: null }] },
    [COMMANDS.CATALOG_UPDATE]: { act: CHANGE.CHANGED, kind: 'device_catalog', subjects: () => [{ cid: null }] },

    // ── The server ──
    [COMMANDS.SYSTEM_CONFIG_SET]:      { act: CHANGE.CHANGED, kind: 'settings', subjects: _settings },
    [COMMANDS.SYSTEM_PROTOCOL_FORGET]: { act: CHANGE.DELETED, kind: 'protocol_devices', subjects: (App, p) => [{ cid: null, name: p.protocol }] },
    ..._each('bluetooth',     [COMMANDS.SYSTEM_SET_BT_ADAPTER, COMMANDS.SYSTEM_BT_POWER_ON]),
    ..._each('backup_disk',   [COMMANDS.SYSTEM_BACKUP_SET_UP, COMMANDS.SYSTEM_BACKUP_ADOPT,
                               COMMANDS.SYSTEM_BACKUP_RENAME, COMMANDS.SYSTEM_BACKUP_FORGET]),
    ..._each('remote_access', [COMMANDS.SYSTEM_REMOTE_REDEEM, COMMANDS.SYSTEM_REMOTE_CONNECT, COMMANDS.SYSTEM_REMOTE_DISCONNECT,
                               COMMANDS.SYSTEM_REMOTE_ROTATE, COMMANDS.SYSTEM_REMOTE_ACCEPT_NAME, COMMANDS.SYSTEM_REMOTE_REMOVE]),
    ..._each('network',       [COMMANDS.NETWORK_SELECT, COMMANDS.NETWORK_SWITCH_BORDER_ROUTER, COMMANDS.NETWORK_START,
                               COMMANDS.NETWORK_SET_WIFI, COMMANDS.NETWORK_SET_RADIO]),
}));

// Commands that are not named like a read and are still not a row here.
const _NOT_CHANGES = new Set([
    // Recorded where it happens, with more to say than this could.
    COMMANDS.CLUSTER_TOGGLE, COMMANDS.CLUSTER_SET_STATE, COMMANDS.KIT_OPERATE,
    COMMANDS.MODE_SET, COMMANDS.MODE_CLEAR, COMMANDS.ROUTINE_RUN, COMMANDS.ROUTINE_STOP,
    COMMANDS.OVERRIDE_HOLD_RELEASE,
    COMMANDS.CREDENTIAL_ADD, COMMANDS.CREDENTIAL_CHANGE_PIN, COMMANDS.CREDENTIAL_REMOVE,
    COMMANDS.NODE_SHARE, COMMANDS.NODE_STOP_SHARING, COMMANDS.NODE_REMOVE_FROM_APP,
    COMMANDS.DISCOVERY_COMMISSION, COMMANDS.PAIRING_WITH_CODE, COMMANDS.PAIRING_STOP,
    COMMANDS.SYSTEM_BACKUP_NOW, COMMANDS.SYSTEM_OS_UPDATES_NOW, COMMANDS.SYSTEM_SERVER_UPDATE_NOW,
    COMMANDS.NETWORK_INSTALL_BORDER_ROUTER,
    COMMANDS.TIMER_SET, COMMANDS.TIMER_CANCEL,
    // …and by App.ServerEvents.
    COMMANDS.SYSTEM_RESTART, COMMANDS.SYSTEM_REBOOT, COMMANDS.SYSTEM_SHUTDOWN,
    COMMANDS.USER_LOGIN, COMMANDS.USER_LOGOUT, COMMANDS.SESSION_REDEEM_HANDOFF,

    // The server doing something, with nothing left different by it. A page
    // opened with a session it already holds is not a sign-in (USER_AUTH).
    COMMANDS.DEVICE_IDENTIFY, COMMANDS.SYSTEM_FIRMWARE_SWEEP,
    COMMANDS.NOTIFICATION_TEST, COMMANDS.SYSTEM_CLIENT_ERROR,
    COMMANDS.BLUETOOTH_RELAY_ANSWER, COMMANDS.BLUETOOTH_RELAY_EVENT,
    COMMANDS.BLUETOOTH_HELPER_PASS, COMMANDS.BLUETOOTH_HELPER_JOIN,
    COMMANDS.USER_AUTH, COMMANDS.SESSION_HANDOFF,

    // One person's own view: what is dismissed, starred, or in what order.
    COMMANDS.DEVICE_ACK_OFFLINE, COMMANDS.DEVICE_ACK_COMMISSION, COMMANDS.DEVICE_ACK_NETWORK,
    COMMANDS.DISCOVERY_DISMISS, COMMANDS.PAIRING_DISMISS,
    COMMANDS.NOTIFICATION_ACK, COMMANDS.NOTIFICATION_ACK_ALL, COMMANDS.NOTIFICATION_PREF_SET,
    COMMANDS.FAVORITE_ADD, COMMANDS.FAVORITE_REMOVE, COMMANDS.FAVORITE_SAVE_ORDER,
    COMMANDS.MODE_SAVE_ORDER, COMMANDS.GROUP_REORDER_MEMBERS, COMMANDS.KIT_REORDER_MEMBERS,
    COMMANDS.READING_SET_ORDER, COMMANDS.USER_ACCEPT_DISCLAIMER,

    // Private: the Organizer never reaches a log.
    COMMANDS.ORGANIZER_SYNC, COMMANDS.ORGANIZER_CREATE, COMMANDS.ORGANIZER_ADD_ITEMS,
    COMMANDS.ORGANIZER_UNARCHIVE_ITEM, COMMANDS.ORGANIZER_DELETE_ARCHIVED,
    COMMANDS.ORGANIZER_DELETE_ARCHIVED_ITEM, COMMANDS.ORGANIZER_SET_DATE_NOTICE,
    COMMANDS.ORGANIZER_SET_SNOOZE, COMMANDS.ORGANIZER_SAVE_CATEGORY, COMMANDS.ORGANIZER_DELETE_CATEGORY,
]);

/** Is this command named like one that only reads? */
export function isRead(command) {
    return /\.(get\w*|list|\w+List|status|\w+Status|ping|info|infoGet|test|sample|enumerate|geocode|timezoneAt|syncState|remapOffer|meshTopology|failureLog|backupDisks)$/.test(command);
}

// ── Subjects ─────────────────────────────────────────────────────────────────

function _each(kind, commands) {
    return Object.fromEntries(commands.map(command =>
        [command, { act: CHANGE.CHANGED, kind, subjects: () => [{ cid: null }] }]));
}

const _pick = (row, columns) => Object.fromEntries(columns.map(c => [c, row?.[c] ?? null]));

function _node(App, node_cid, columns) {
    return { cid: node_cid, read: async () => _pick(await App.Database.get(
        `SELECT enabled FROM node WHERE node_cid = ?`, [node_cid]), columns) };
}

function _service(App, endpoint_cid, columns) {
    return { cid: endpoint_cid, read: async () => _pick(await App.Database.get(
        `SELECT ds.name, ds.service_image, s.enabled, s.user_override_seconds, s.override_indicator_cid,
                s.level_curve_cid, s.state_verification
         FROM device_service ds LEFT JOIN service_settings s ON s.endpoint_cid = ds.endpoint_cid
         WHERE ds.endpoint_cid = ?`, [endpoint_cid]), columns) };
}

// One command carries what belongs to the device and what belongs to one of its
// services; each is its own subject, so each lands on its own timeline.
async function _deviceSettings(App, params) {
    const device = () => App.Database.get(
        `SELECT d.node_cid, d.name, d.location_id, n.importance
         FROM device d LEFT JOIN node n ON n.node_cid = d.node_cid WHERE d.device_cid = ?`, [params.device_cid]);
    const node_cid = (await device())?.node_cid;
    return [
        ...(node_cid ? [{ cid: node_cid, read: async () => _pick(await device(), ['name', 'location_id', 'importance']) }] : []),
        ...(params.endpoint_cid ? [_service(App, params.endpoint_cid, ['service_image', 'user_override_seconds',
            'override_indicator_cid', 'level_curve_cid', 'state_verification'])] : []),
    ];
}

// On the service the rule guards, which is where somebody looks for it.
async function _interlock(App, params) {
    const row = params.interlock_cid
        ? await App.Database.get(`SELECT cluster_cid FROM service_interlock WHERE interlock_cid = ?`, [params.interlock_cid])
        : null;
    return [{ cid: row?.cluster_cid ?? params.cluster_cid ?? null, ...(params.interlock_cid ? {} : { act: CHANGE.CREATED }) }];
}

function _person(App, user_id, columns) {
    return { cid: user_id, read: async () => _pick(await App.User.getById(user_id), columns) };
}

function _themselves(App, params, user) {
    return [{ cid: user?.user_id ?? null }];
}

// Which settings a save moves, compared with what is in force. Values stay out
// unless they are an on/off: a config holds addresses, coordinates and secrets.
function _settings(App, params) {
    const fields = [];
    const walk = (now, next, path) => {
        for (const [key, value] of Object.entries(next ?? {})) {
            const at = [...path, key];
            if (value !== null && typeof value === 'object' && !Array.isArray(value)) { walk(now?.[key], value, at); continue; }
            const before = now?.[key];
            if (JSON.stringify(before ?? '') === JSON.stringify(value ?? '')) continue;
            const secret = RUNTIME_SECRETS.some(S_ => S_.section === at[0] && S_.key === at[1]);
            fields.push({ field: at.join('.'),
                ...(!secret && typeof value === 'boolean' ? { from: before ?? null, to: value } : {}) });
        }
    };
    walk(App.config, params.patch, []);
    return fields.length ? [{ cid: null, fields }] : [];
}

/** The new record's cid: on the answer itself, or on the record inside it. */
function _newCid(result, key) {
    return result?.[key] ?? Object.values(result ?? {}).find(v => v?.[key])?.[key] ?? null;
}

export class ChangeLog {
    constructor(App) {
        this.App = App;
    }

    /**
     * The commands nobody has said anything about: not a change, not declared
     * as something else, and not named like a read.
     *
     * @param {Iterable<string>} commands  every registered command
     * @returns {string[]}
     */
    audit(commands) {
        return [...commands].filter(c => !_CHANGES.has(c) && !_NOT_CHANGES.has(c) && !isRead(c));
    }

    /**
     * Before the handler runs: what it is about to change, named and read.
     *
     * @returns {Promise<?object>} hand it to after(); null when there is nothing to record
     */
    async before(command, params, user) {
        const Change = _CHANGES.get(command);
        if (!Change) return null;
        if (Change.needs_force ? params.force !== true : params.force === false) return null;   // a probe
        try {
            const makes    = [CHANGE.CREATED, CHANGE.COPIED].includes(Change.act);
            const Subjects = makes ? [] : await (Change.subjects?.(this.App, params, user) ?? this._ofKind(Change.kind, params));
            for (const S_ of Subjects) {
                S_.name  ??= await this._nameOf(S_.cid);
                S_.was     = S_.read ? await S_.read() : null;
            }
            return { command, Change, makes, Subjects, member: Change.member ? await this._nameOf(Change.member(params)) : null };
        } catch (error) {
            log(this.App, 'WARN', 'ChangeLog', `Could not read what ${command} is about to change`, error);
            return null;
        }
    }

    /**
     * After it succeeded: record what is different. Never throws.
     *
     * @param {?object} Pending  what before() answered
     * @param {object}  result   the handler's answer
     * @param {?{user_id: string, name: string}} by  who asked (actingPerson)
     */
    async after(Pending, result, by) {
        if (!Pending || result?.confirm_required) return;
        const { command, Change, makes, member } = Pending;
        try {
            const Subjects = makes
                ? [{ cid: _newCid(result, Change.key ?? _KIND[Change.kind].key) }]
                : Pending.Subjects;
            for (const S_ of Subjects) {
                const deleted = Change.act === CHANGE.DELETED;
                const fields  = S_.fields ?? (S_.read && !deleted ? await this._moved(S_.was, await S_.read()) : []);
                // Compared, and nothing moved: a save that changed nothing.
                if (S_.read && Change.act === CHANGE.CHANGED && fields.length === 0 && !S_.open) continue;
                if (Change.field) fields.push({ field: Change.field });
                const cid = S_.cid ?? (Change.kind === 'user' ? by?.user_id ?? null : null);
                // Switched on or off, and nothing else: that is what happened.
                const toggled = fields.length === 1 && fields[0].field === 'enabled';
                this.record({
                    act:    toggled ? (fields[0].to ? CHANGE.ENABLED : CHANGE.DISABLED) : (S_.act ?? Change.act),
                    cid,
                    kind:   Change.kind,
                    name:   S_.name ?? await this._nameOf(cid),
                    fields: toggled ? [] : fields,
                    member, by, command,
                });
            }
        } catch (error) {
            log(this.App, 'WARN', 'ChangeLog', `Could not record ${command}`, error);
        }
    }

    /**
     * Write one change. For a caller whose change is not over when its command
     * is (a pairing).
     */
    record({ act, cid = null, kind = null, name = null, fields = [], member = null, by = null, command = null }) {
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.CHANGE,
            source:       'client',
            initiated_by: ORIGIN.UI,
            target_cid:   cid,
            new_value:    act,
            metadata: {
                ...(kind          ? { kind }   : {}),
                ...(name          ? { name }   : {}),
                ...(fields.length ? { fields } : {}),
                ...(member        ? { member } : {}),
                ...(by            ? { by }     : {}),
                ...(command       ? { command } : {}),
            },
        });
    }

    // The one record a command names by its own key.
    _ofKind(kind, params) {
        const { table, key, columns, whole } = _KIND[kind];
        const cid = params[key];
        return [{ cid, open: !whole, read: async () => _pick(await this.App.Database.get(
            `SELECT ${columns.join(', ')} FROM ${table} WHERE ${key} = ?`, [cid]), columns) }];
    }

    /** The fields that differ, each with its old and new value as a person reads it. */
    async _moved(was, now) {
        const fields = [];
        for (const [field, value] of Object.entries(now ?? {})) {
            let from = was?.[field] ?? null;
            let to   = value ?? null;
            // Absent is on, the way every reader of `enabled` has it.
            if (field === 'enabled') { from = enabledFlag(isEnabled(from)); to = enabledFlag(isEnabled(to)); }
            if (from === to) continue;
            fields.push(_UNQUOTED.has(field) ? { field } : { field, from: await this._said(from), to: await this._said(to) });
        }
        return fields;
    }

    /** A value naming a record is quoted by that record's name. */
    async _said(value) {
        if (typeof value !== 'string') return value;
        const is_cid = isProtocolCid(value) ? parseId(value).depth >= 3
            : Object.values(ENTITY).includes(value.split('.')[0]) && value.includes('.');
        return is_cid ? await this._nameOf(value) : stripAutoName(value);
    }

    /** What a cid is called, or null: a cid never reaches a person. */
    async _nameOf(cid) {
        if (!cid) return null;
        if (cid.startsWith(`${ENTITY.USER}.`)) return personName(await this.App.User.getById(cid));
        const name = await cidName(this.App, cid);
        return name && name !== cid ? name : null;
    }
}
