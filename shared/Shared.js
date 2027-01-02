// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PROTOCOL
// ============================================================================
// Single source of truth for server-client communication.
// Imported by server classes AND client applications.
//
// Three message categories:
//   REQUEST   (Client → Server)       { id, command, params }
//   RESPONSE  (Server → Client)       { id, success, data|error }
//   EVENT     (Server → all Clients)  { event, data }
// ============================================================================

// ========================================================================
// COMMANDS (Client → Server)
// ========================================================================

export const COMMANDS = {
    // System
    SYSTEM_PING:              'system.ping',
    SYSTEM_STATUS:            'system.status',
    // What this server is: version, schema, update notice, source repo.
    SYSTEM_INFO:              'system.info',
    SYSTEM_INVENTORY_LIST:    'system.inventoryList',
    // Run the firmware sweep NOW rather than waiting for the daily one. Whole
    // house, not one device: it is the same pass the timer runs, so what the
    // button leaves behind is a state the scheduled sweep could also have
    // produced — including the newly-found diff that decides whether anything
    // is announced.
    SYSTEM_FIRMWARE_SWEEP:    'system.firmwareSweep',
    // Walk every mappable mesh (Thread today) and return its links with their
    // signal strength. A live walk of the radio network, so on demand only.
    SYSTEM_MESH_TOPOLOGY:     'system.meshTopology',
    // Which radio network this server uses (Thread today): every network
    // seen with its border routers, the chosen one, and the devices not on
    // it; the credentials of our own, to share; and choosing one. Start: a
    // network of its own on our radio, when it runs none.
    NETWORK_GET_ALL:          'network.getAll',
    NETWORK_GET_CREDENTIALS:  'network.getCredentials',
    NETWORK_SELECT:           'network.select',
    NETWORK_SWITCH_BORDER_ROUTER: 'network.switchBorderRouter',
    NETWORK_START:            'network.start',
    NETWORK_SET_WIFI:         'network.setWifi',
    NETWORK_GET_RADIOS:       'network.getRadios',
    NETWORK_SET_RADIO:        'network.setRadio',
    // Install this server's own border router, where none is installed; its
    // progress rides on NETWORK_GET_ALL as `install`.
    NETWORK_INSTALL_BORDER_ROUTER: 'network.installBorderRouter',
    // A crash in a client, for the server's log: what a bug report reads.
    // Queued on the device and sent once it is signed in (crashReports.js).
    SYSTEM_CLIENT_ERROR:      'system.clientError',
    SYSTEM_BOOTSTRAP_STATUS:  'system.bootstrapStatus',

    // System config (admin only)
    SYSTEM_CONFIG_GET:        'system.config.get',
    SYSTEM_CONFIG_SET:        'system.config.set',
    SYSTEM_APLAY_ENUMERATE:   'system.aplay.enumerate',
    SYSTEM_EMAIL_TEST:        'system.email.test',
    SYSTEM_PIPER_MODEL_LIST:  'system.piper.modelList',
    SYSTEM_BT_INFO_GET:       'system.bt.infoGet',
    SYSTEM_SET_BT_ADAPTER:    'system.setBtAdapter',
    SYSTEM_BT_POWER_ON:       'system.bt.powerOn',
    SYSTEM_WIFI_LIST:         'system.wifi.list',
    SYSTEM_GEOCODE:           'system.geocode',
    SYSTEM_TIMEZONE_AT:       'system.timezoneAt',
    // Switching a protocol off forgets its devices (managers/ProtocolSwitch.js).
    // OFF_CHECK says what stands in the way; FORGET is for a protocol that is
    // already not running — a running one is switched off by its settings save.
    SYSTEM_PROTOCOL_OFF_CHECK: 'system.protocol.getSwitchOff',
    SYSTEM_PROTOCOL_FORGET:    'system.protocol.forget',

    // System power (admin only). Three separate commands rather than one with a
    // mode argument: they differ in blast radius — a restart drops a socket for
    // seconds, a shutdown ends the server until someone walks to the Pi — and
    // authz grants capability per command, so one command could not be granted
    // to a role that should reboot but never power off.
    SYSTEM_RESTART:           'system.restart',
    SYSTEM_REBOOT:            'system.reboot',
    SYSTEM_SHUTDOWN:          'system.shutdown',

    // Bootable backups (design/Backup_Design.md). Separate commands so a role
    // can see backup status without being able to erase a disk. SET_UP installs
    // the tool the others need, once, and answers at once; ADOPT erases
    // the disk it is given and adds it to the backup disks; RENAME and FORGET
    // take one of those by its id; NOW starts a run and answers at once — a copy takes
    // minutes, and progress is read back through STATUS.
    SYSTEM_BACKUP_STATUS:     'system.backupStatus',
    SYSTEM_BACKUP_SET_UP:     'system.backupSetUp',
    SYSTEM_BACKUP_DISKS:      'system.backupDisks',
    SYSTEM_BACKUP_ADOPT:      'system.backupAdopt',
    SYSTEM_BACKUP_RENAME:     'system.backupRename',
    SYSTEM_BACKUP_FORGET:     'system.backupForget',
    SYSTEM_BACKUP_NOW:        'system.backupNow',

    // The operating system's own updates (App.OsUpdates). The switch and the
    // time are config keys, saved by SYSTEM_CONFIG_SET with the rest of System
    // Settings; STATUS is a read, NOW starts a run and answers at once — it
    // takes minutes and may end in a reboot, and progress is read through STATUS.
    SYSTEM_OS_UPDATES_STATUS: 'system.osUpdates.status',
    SYSTEM_OS_UPDATES_NOW:    'system.osUpdates.now',

    // Installing the latest release of this server (App.ServerUpdate). STATUS
    // is a read the card polls; NOW starts a run and answers at once — it
    // restarts the server, and goes back by itself when the new version does
    // not work; FAILURE_LOG is the journal of a version it went back from.
    SYSTEM_SERVER_UPDATE_STATUS:      'system.serverUpdate.status',
    SYSTEM_SERVER_UPDATE_NOW:         'system.serverUpdate.now',
    SYSTEM_SERVER_UPDATE_FAILURE_LOG: 'system.serverUpdate.failureLog',

    // Remote access (design/Remote_Access_Design.md §4.5). STATUS is a read;
    // every other one is an ACTION (Save rules, rule 6) and acts at once.
    SYSTEM_REMOTE_STATUS:      'system.remote.status',
    SYSTEM_REMOTE_REDEEM:      'system.remote.redeem',
    SYSTEM_REMOTE_CONNECT:     'system.remote.connect',
    SYSTEM_REMOTE_DISCONNECT:  'system.remote.disconnect',
    SYSTEM_REMOTE_ROTATE:      'system.remote.rotate',
    SYSTEM_REMOTE_ACCEPT_NAME: 'system.remote.acceptName',
    SYSTEM_REMOTE_REMOVE:      'system.remote.remove',

    // Discovery (protocol-agnostic — devices "waiting to be added")
    DISCOVERY_LIST:         'discovery.list',
    DISCOVERY_DISMISS:      'discovery.dismiss',
    DISCOVERY_COMMISSION:   'discovery.commission',

    // Pairings in progress (protocol-agnostic — App.Pairing). Every pairing
    // command runs through it, so a pairing can be seen and stopped from Home
    // whether or not the window that started it is still open.
    PAIRING_WITH_CODE:      'pairing.withCode',
    PAIRING_GET_ALL:        'pairing.getAll',
    PAIRING_STOP:           'pairing.stop',
    PAIRING_DISMISS:        'pairing.dismiss',

    // Pairing through a phone's Bluetooth: the helper app (design/
    // Bluetooth_Helper_Design.md). It lends the phone's Bluetooth as a RELAY: the
    // server asks it to do GATT steps (buildRelay) and it answers each with
    // RELAY_ANSWER, and reports what a device sends with RELAY_EVENT.
    BLUETOOTH_RELAY_ANSWER: 'bluetooth.relayAnswer',
    BLUETOOTH_RELAY_EVENT:  'bluetooth.relayEvent',
    // It never signs in. HELPER_PASS is asked for by the signed-in app; the
    // helper presents it with HELPER_JOIN, which starts the visit.
    BLUETOOTH_HELPER_PASS:  'bluetooth.helperPass',
    BLUETOOTH_HELPER_JOIN:  'bluetooth.helperJoin',

    // Nodes (protocol-agnostic)
    //
    // ⚠ There is no node.getAll / node.get. Both existed, both went unused the
    // moment the UI became device- and service-shaped, and each carried its OWN
    // copy of primary_attrs and has_commands — stale copies, because the real
    // ones (DeviceProjection.buildPrimaryAttrs / .hasCommands) had moved on without
    // them. Retired in migration 2089. A node listing is DEVICE_GET_ALL.
    NODE_GET_DETAILS:       'node.getDetails',
    NODE_REMOVE:            'node.remove',
    // Re-pair (design/Recommissioning_Design.md). OFFER is the derived question
    // "is this node one half of a re-pair", asked from either end; REMAP
    // performs it, probing first with force:false like NODE_REMOVE. There is no
    // picker command: both cids come from the unit's own identity, never a list.
    NODE_REMAP_OFFER:       'node.remapOffer',
    NODE_REMAP:             'node.remap',
    // Device FIRMWARE — the manufacturer's, not ours. GET is a local read of what
    // is installed and how an install is progressing; UPDATE starts a transfer
    // that ends in the device rebooting itself.
    //
    // ⚠ There is no per-device CHECK. There was, and it went unused the moment
    // firmware became central: asking one device is not a thing the product does
    // any more, because the answer has to land in App.Firmware's map for the
    // card to show it and for the announce-once diff to mean anything. Checking
    // is SYSTEM_FIRMWARE_SWEEP, above, and it is house-wide.
    NODE_GET_FIRMWARE:      'node.getFirmware',
    NODE_GET_MESH_PATH:     'node.getMeshPath',
    NODE_UPDATE_FIRMWARE:   'node.updateFirmware',
    // Move a device onto the chosen network without a factory reset.
    NODE_MOVE_NETWORK:      'node.moveNetwork',
    // Share a device with another app (adapter can_share_node): which apps it
    // is in, a one-time code for one more, closing that code early, and taking
    // it out of another app.
    NODE_GET_SHARING:       'node.getSharing',
    NODE_SHARE:             'node.share',
    NODE_STOP_SHARING:      'node.stopSharing',
    NODE_REMOVE_FROM_APP:   'node.removeFromApp',

    // Endpoints
    //
    // ⚠ There is no endpoint.getAll. It was a second list of the services
    // DEVICE_GET_ALL already carries, built by hand beside buildServicePojo, and
    // it answered has_commands for the whole NODE on every endpoint. Retired in
    // migration 2094; a service's flags ride on its service POJO.
    ENDPOINT_RENAME:        'endpoint.rename',

    // Devices (user-facing — one card per device, services hung off each)
    DEVICE_GET_ALL:         'device.getAll',
    DEVICE_GET:             'device.get',
    DEVICE_UPDATE:          'device.update',
    DEVICE_IDENTIFY:        'device.identify',
    EVENTS_GET:             'events.get',
    DEVICE_GET_USED_BY:     'device.getUsedBy',
    DEVICE_SYNC_STATE:      'device.syncState',
    DEVICE_ACK_OFFLINE:     'device.ackOffline',
    DEVICE_TOGGLE:          'device.toggle',
    DEVICE_ACK_COMMISSION:  'device.ackCommission',
    // Leave Home's "on another network" notice for these devices while they stay
    // on the network they are on now (migration 5038).
    DEVICE_ACK_NETWORK:     'device.ackNetwork',

    // Node control surface (commands + writable attrs for device control page)
    NODE_GET_CONTROL:       'node.getControl',

    // Clusters
    CLUSTER_SET_STATE:          'cluster.setState',
    CLUSTER_TOGGLE:             'cluster.toggle',
    COMMAND_GET_ARG_SCHEMA:         'cluster.getArgSchema',

    // Access codes (a lock's user credentials)
    CREDENTIAL_LIST:            'credential.list',
    CREDENTIAL_ADD:             'credential.add',
    CREDENTIAL_REMOVE:          'credential.remove',
    CREDENTIAL_CHANGE_PIN:      'credential.changePin',

    // Modes
    MODE_GET_ALL:           'mode.getAll',
    MODE_SET:               'mode.set',
    MODE_CLEAR:             'mode.clear',
    MODE_CREATE:            'mode.create',
    MODE_UPDATE:            'mode.update',
    MODE_DELETE:            'mode.delete',
    MODE_SAVE_ORDER:        'mode.saveOrder',
    MODE_GET_ACTIONS:           'mode.getActions',
    MODE_GET_USED_BY:           'mode.getUsedBy',
    MODE_ADD_ACTION:            'mode.addAction',
    MODE_REMOVE_ACTION:         'mode.removeAction',
    MODE_REORDER_ACTIONS:       'mode.reorderActions',

    // What removed records were called (managers/RemovedNames.js)
    REMOVED_GET_ALL:        'removed.getAll',

    // Locations
    LOCATION_GET_ALL:       'location.getAll',
    LOCATION_CREATE:        'location.create',
    LOCATION_UPDATE:        'location.update',
    LOCATION_DELETE:        'location.delete',
    LOCATION_MOVE:          'location.move',

    // Allow schedules — the reusable time-predicate definitions that GATE a
    // watch. The other kind of schedule (Do) is a watch whose sources fire on a
    // clock moment, so it is created and read through the WATCH_* commands.
    SCHEDULE_ALLOW_GET_ALL: 'schedule_allow.getAll',
    SCHEDULE_ALLOW_GET:     'schedule_allow.get',
    SCHEDULE_ALLOW_CREATE:  'schedule_allow.create',
    SCHEDULE_ALLOW_DUPLICATE: 'schedule_allow.duplicate',
    SCHEDULE_ALLOW_UPDATE:  'schedule_allow.update',
    SCHEDULE_ALLOW_DELETE:  'schedule_allow.delete',

    // Curves (reusable time-lookup definitions — brightness by time of day, etc.)
    // Safety interlocks. `set` is one upsert rather than create+update: a rule
    // is identified by what it guards and what it reads, and the editor always
    // holds the whole row, so there is no partial-update shape to express.
    INTERLOCK_GET_ALL:      'interlock.getAll',
    INTERLOCK_SET:          'interlock.set',
    INTERLOCK_DELETE:       'interlock.delete',

    CURVE_GET_ALL:          'curve.getAll',
    CURVE_GET:              'curve.get',
    CURVE_CREATE:           'curve.create',
    CURVE_DUPLICATE:        'curve.duplicate',
    CURVE_UPDATE:           'curve.update',
    CURVE_DELETE:           'curve.delete',

    // Calculated readings (design/Ranges_Design.md §5). No get/getAll: a reading
    // rides in the device projection, on its host device and on the card of the
    // service its tag belongs to. Inputs are not editable — the history was
    // computed from them — so update renames only.
    CALC_UPDATE:            'calc.update',

    // Ranges (design/Ranges_Design.md). A Range is written whole — its bands
    // replaced wholesale, as image rules are. attach puts one Range (or none)
    // on a list of readings in one trip.
    RANGE_GET_ALL:          'range.getAll',
    RANGE_GET:              'range.get',
    RANGE_CREATE:           'range.create',
    RANGE_UPDATE:           'range.update',
    RANGE_DELETE:           'range.delete',
    RANGE_DUPLICATE:        'range.duplicate',
    RANGE_ATTACH:           'range.attach',

    // Where a reading shows on a service or kit — under the picture, as a chip,
    // or hidden (design/Ranges_Design.md §5.6). `placement: null` returns it to
    // the catalog's default.
    READING_SET_PLACEMENT:  'reading.setPlacement',
    READING_SET_ORDER:      'reading.setOrder',

    // Calendar (regional holidays + user special dates)
    CALENDAR_GET_ALL:       'calendar.getAll',
    CALENDAR_SET_CUSTOM:    'calendar.setCustom',
    CALENDAR_GET_USES:      'calendar.getUses',

    // Watches
    WATCH_GET_ALL:            'watch.getAll',
    WATCH_GET:                'watch.get',
    WATCH_CREATE:             'watch.create',
    WATCH_DUPLICATE:          'watch.duplicate',
    WATCH_UPDATE:             'watch.update',
    WATCH_DELETE:             'watch.delete',
    WATCH_TOGGLE:             'watch.toggle',
    WATCH_GET_ENDPOINT_ATTRS: 'watch.getEndpointAttrs',
    WATCH_GET_GROUP_ATTRS:   'watch.getGroupAttrs',
    WATCH_REMINDER_CANCEL:   'watch.reminder.cancel',

    // Routines
    ROUTINE_GET_ALL:         'routine.getAll',
    ROUTINE_GET:             'routine.get',
    ROUTINE_GET_INVOKERS:    'routine.getInvokers',
    // What the input for a routine's "?" should look like — asked by whoever is
    // linking it (a watch, a Do time-frame, a mode), not by the routine editor.
    ROUTINE_GET_PARAM:       'routine.getParam',
    ROUTINE_CREATE:          'routine.create',
    ROUTINE_DUPLICATE:       'routine.duplicate',
    ROUTINE_UPDATE:          'routine.update',
    ROUTINE_DELETE:          'routine.delete',
    ROUTINE_RUN:                  'routine.run',
    ROUTINE_STOP:                 'routine.stop',
    ROUTINE_TOGGLE:               'routine.toggle',
    ROUTINE_GET_ENDPOINT_ACTIONS: 'routine.getEndpointActions',

    // User accounts & settings
    USER_GET_ALL:           'user.getAll',
    USER_GET:               'user.get',
    USER_CREATE:            'user.create',
    USER_UPDATE:            'user.update',
    USER_UPDATE_ROLE:       'user.updateRole',
    USER_FORCE_RESET:       'user.forceReset',
    USER_DELETE:            'user.delete',
    USER_AUTH:              'user.auth',
    USER_LOGIN:          'user.login',
    USER_SET_PASSWORD:   'user.setPassword',
    USER_CHANGE_PASSWORD:'user.changePassword',
    USER_LOGOUT:         'user.logout',
    USER_ACCEPT_DISCLAIMER: 'user.acceptDisclaimer',

    // Handoff (design/Remote_Access_Design.md §4.4): signed in at home, one tap
    // opens the server's remote address already signed in.
    SESSION_HANDOFF:        'session.handoff',
    SESSION_REDEEM_HANDOFF: 'session.redeemHandoff',

    // Authorization policy (Security Policy editor — dev tools)
    AUTHZ_GET:              'authz.get',
    AUTHZ_UPDATE:           'authz.update',

    // Device catalog (endpoint_type_dict / attribute_dict editor — dev tools)
    CATALOG_GET:            'catalog.get',
    CATALOG_UPDATE:         'catalog.update',

    // Severity matrix. GET is a plain read every client makes at boot: the
    // client resolves severity locally (the server never stamps a level), so
    // without the matrix nothing can color. UPDATE is the dev-tools editor.

    // Groups
    GROUP_GET_ALL:              'group.getAll',
    GROUP_GET:                  'group.get',
    GROUP_CREATE:               'group.create',
    GROUP_UPDATE:               'group.update',
    GROUP_DELETE:               'group.delete',
    GROUP_ADD_MEMBER:           'group.addMember',
    GROUP_REMOVE_MEMBER:        'group.removeMember',
    GROUP_REORDER_MEMBERS:      'group.reorderMembers',
    GROUP_GET_CANDIDATES:       'group.getCandidates',
    ROUTINE_GET_GROUP_ACTIONS:  'routine.getGroupActions',

    // Kits — co-location viewports of dissimilar services (display only)
    KIT_CREATE:                 'kit.create',
    KIT_UPDATE:                 'kit.update',
    KIT_DELETE:                 'kit.delete',
    KIT_ADD_MEMBER:             'kit.addMember',
    KIT_REMOVE_MEMBER:          'kit.removeMember',
    KIT_REORDER_MEMBERS:        'kit.reorderMembers',
    KIT_GET_TYPES:              'kit.getTypes',
    KIT_OPERATE:                'kit.operate',

    // Favorites
    FAVORITE_GET_ALL:       'favorite.getAll',
    FAVORITE_ADD:           'favorite.add',
    FAVORITE_REMOVE:        'favorite.remove',
    FAVORITE_SAVE_ORDER:    'favorite.saveOrder',

    // Notification
    NOTIFICATION_TEST:         'notification.test',
    // No CHANNEL_LIST / CHANNEL_SET: a person's email address lives on their
    // account (user_account.email) and is written by USER_UPDATE. See the note
    // in server/classes/client/command/Notification.js.
    NOTIFICATION_PREF_LIST:    'notification.pref.list',
    NOTIFICATION_PREF_SET:     'notification.pref.set',
    NOTIFICATION_SOUND_LIST:   'notification.sound.list',
    NOTIFICATION_ANNUNCIATOR_LIST: 'notification.annunciator.list',
    NOTIFICATION_SOUND_SAMPLE: 'notification.sound.sample',

    // The server's own sounds (the Sounds page) — App.Sound
    SOUND_ADD:                 'sound.add',
    SOUND_UPDATE:              'sound.update',
    SOUND_DELETE:              'sound.delete',

    // Notification inbox (home-page ack card)
    NOTIFICATION_INBOX_LIST:   'notification.inbox.list',
    NOTIFICATION_ACK:          'notification.inbox.ack',
    NOTIFICATION_ACK_ALL:      'notification.inbox.ackAll',

    // Organizer (local-first; server is the sync + share backend)
    ORGANIZER_SYNC:         'organizer.sync',
    ORGANIZER_GET_ACTIVE:   'organizer.getActive',   // AI-callable: list active entries (find one by title)
    ORGANIZER_GET_ARCHIVED: 'organizer.getArchived',
    ORGANIZER_UNARCHIVE_ITEM: 'organizer.unarchiveItem',
    ORGANIZER_DELETE_ARCHIVED: 'organizer.deleteArchived',
    ORGANIZER_DELETE_ARCHIVED_ITEM: 'organizer.deleteArchivedItem',
    ORGANIZER_GET_ARCHIVED_ITEMS: 'organizer.getArchivedItems',
    ORGANIZER_CREATE:       'organizer.create',      // AI-callable: create a text note or to-do list
    ORGANIZER_ADD_ITEMS:    'organizer.addItems',    // AI-callable: append items to a to-do list
    ORGANIZER_GET_DATE_NOTICES: 'organizer.getDateNotices', // a person's notices + every house date's rule
    ORGANIZER_SET_DATE_NOTICE:  'organizer.setDateNotice',  // set, clear, or hide one notice
    ORGANIZER_SET_SNOOZE:       'organizer.setSnooze',      // put one date off Coming Up until later or for good, or back
    ORGANIZER_SAVE_CATEGORY:    'organizer.saveCategory',   // add one, or change its name (everyone's) or colour (your own)
    ORGANIZER_DELETE_CATEGORY:  'organizer.deleteCategory',

    // MCP / AI interface
    MCP_GET_TOOLS:          'mcp.getTools',

    // Timers
    TIMER_SET:              'timer.set',
    TIMER_CANCEL:           'timer.cancel',
    TIMER_LIST:             'timer.list',

    // User override (toggle/latch holds)
    OVERRIDE_HOLD_RELEASE:  'override.hold.release',

    // Telemetry (time-series sensor history)
    TELEMETRY_GET_SERIES:   'telemetry.getSeries',
    TELEMETRY_GET_READINGS: 'telemetry.getReadings',
    TELEMETRY_GET_RANGE:    'telemetry.getRange',
};

// A command that only ASKS — it changes nothing in the house or in any record.
// Read by name, so a new reader needs no entry here: get…, status, list, …List,
// ping, enumerate. The client uses it to tell a person "that was not sent" only for what
// they asked the server to DO (useWebSocket's onUnreachable), and the editor
// scanner (test/editorSaves.test.js) uses it for what an editor may send.
const _READ_COMMAND = /\.(get[A-Za-z]*|status|list|[a-z]+List|ping|enumerate)$/;
export function isReadCommand(wire) {
    return _READ_COMMAND.test(wire ?? '');
}

// Bump when the disclaimer's substance changes materially — every account
// with a stale (or null) user_account.disclaimer_version is re-gated on
// next login. The helper app asks for its own (helper/android, Disclaimer.kt), so
// a change to the helper's section alone does not bump this.
export const DISCLAIMER_VERSION = '1';

// How long a swipe-delete that has no confirm dialog waits, under a Cancel bar,
// before it acts. config.swipe_cancel_seconds overrides it (System Settings >
// User Interface); this is the answer when the key is absent. Shared because the
// client needs the same fallback before its first USER_AUTH — notes work
// offline, and a missing value must not read as "delete instantly".
export const SWIPE_CANCEL_SECONDS_DEFAULT = 3;
// How long a toggle button — on/off, lock/unlock, a garage door — must be HELD
// before it fires (config.toggle_hold_ms, System Settings › User Interface).
// One delay for every toggle, so a stray touch never switches anything; 0 = a tap.
export const TOGGLE_HOLD_MS_DEFAULT = 600;
// How long a swipeable row must be held still before it will slide
// (config.swipe_hold_ms, System Settings › User Interface — useSwipeRow's
// hold to arm). 0 = the row slides on touch.
export const SWIPE_HOLD_MS_DEFAULT = 350;

// How long past what it declares a routine step may run before it "looks
// stuck", when config.routines.stuck_minutes says nothing (Routine.reportStuckRuns).
// Shared so System Settings > Advanced Tuning shows the same fallback the engine uses.
export const STUCK_MINUTES_DEFAULT = 10;

// When a bootable backup runs, when config.backup.time_spec says nothing: 3 AM
// every day. A time spec, plus `days` ([0..6], absent = every day) as a Do
// source carries them. Shared so the Backup page shows the same fallback the
// server arms.
export const BACKUP_TIME_SPEC_DEFAULT = Object.freeze({ type: 'fixed', time: '03:00' });

// When the nightly upkeep runs while no backup is scheduled (App.Upkeep): the
// operating system's updates' own time when config.os_updates.time_spec says
// nothing, and the database's nightly check while those updates are off. With
// a backup scheduled, the upkeep follows each scheduled backup instead. Same
// shape as BACKUP_TIME_SPEC_DEFAULT.
export const UPKEEP_TIME_SPEC_DEFAULT = Object.freeze({ type: 'fixed', time: '03:00' });

// How many days each log table keeps, when config.retention_days says nothing
// (System Settings > Data Retention). Keyed by table — the Maintenance sweep owns
// which column dates each one. Shared so the card shows the fallback the sweep
// uses.
export const RETENTION_DAYS_DEFAULT = Object.freeze({
    system_log:       14,
    event_log:        90,
    notification_log: 90,
    telemetry:        14,
    telemetry_rollup: 730,
    timer:            30,
});

// The days in force for every log table. Anything that is not a whole number
// of at least 1 falls back to the default — 0 would empty a table on the next
// sweep.
export function retentionDays(retentionConfig) {
    return Object.fromEntries(Object.entries(RETENTION_DAYS_DEFAULT).map(([table, fallback]) => {
        const n = Number(retentionConfig?.[table]);
        return [table, Number.isInteger(n) && n >= 1 ? n : fallback];
    }));
}

// How long a service with state verification on must HOLD its commanded value
// before the command counts as confirmed; moving off it inside the window fails
// the command. A lock can report Locked before the bolt moves and reverse when
// it jams (an ULTRALOQ Bolt reversed ~3.4s after its first report).
// config.state_verification_hold_seconds overrides it (System Settings > Advanced Tuning).
export const STATE_VERIFY_HOLD_SECONDS_DEFAULT = 8;

// How often nodes already marked offline are re-pinged (SyncService). Every
// ping is a live protocol read — a billed cloud API call on some protocols —
// so the floor keeps a mis-typed value from hammering a vendor's API.
// config.offline_recheck.interval_seconds overrides it (System Settings > Advanced Tuning).
export const OFFLINE_RECHECK_SECONDS_DEFAULT = 300;
export const OFFLINE_RECHECK_MIN_SECONDS     = 60;

// When this machine counts as strained — the memory, disk and temperature
// subsystems (HealthMonitor). config.health overrides each (System Settings ›
// Advanced Tuning › Health). 80 °C is where a Pi 5 starts slowing itself down; a
// sensor that states its own limit (an NVMe's max) is judged by that instead.
export const HEALTH_TEMP_LIMIT_C_DEFAULT        = 80;
export const HEALTH_MEMORY_LOW_PERCENT_DEFAULT  = 10;
export const HEALTH_DISK_LOW_PERCENT_DEFAULT    = 10;

// The safety cap on a pairing. The protocol's own reply is the answer and is
// waited for — a sleepy Thread lock took ~6.5 min — so this bounds only the case
// where no reply ever comes (a node paired but never reachable), which then
// ends as ERRORS.COMMISSION_UNFINISHED rather than hanging. Shared so the client
// waits LONGER than the server: a client that gives up first reports a failure
// the server never made — which is what its old blanket 60s timeout did.
export const COMMISSION_TIMEOUT_MS = 15 * 60_000;

// How long a client waits on NODE_MOVE_NETWORK: the device's fail-safe (five
// minutes) plus the reads either side, so the client never gives up on a move
// the server is still finishing.
export const NETWORK_MOVE_TIMEOUT_MS = 7 * 60_000;

// How long a client waits on NODE_REMOVE_FROM_APP: up to six exchanges with a
// device that can be asleep, each given up to a minute by the server.
export const REMOVE_FROM_APP_TIMEOUT_MS = 7 * 60_000;

// The firmware states (ProtocolAdapter.getFirmware) in which an update is under
// way: the Firmware card's progress, the stall check, and Home's In progress.
export const FIRMWARE_RUNNING_STATES = new Set(['checking', 'downloading', 'applying']);

// The advanced editor features a house can switch off (config.features, System
// Settings › User Interface › Features), so a new user is not offered what they do not need yet.
// ★ A switch hides the OFFER only. A record already using the feature still
// shows it, still runs it, and can still edit or delete it — hiding it would
// silently change what the server does (an interlock is fail-closed safety).
// Client-only: the server accepts and runs everything regardless.
// Order is the Features card's order (user-set, 2026-09-28): service, then
// schedules, then routine, then watch.
//
// ★ A SWITCH REMOVES THE WAY TO ADD, NEVER THE WAY TO REACH (user decision,
// 2026-09-28). Off, groups / kits / curves cannot be CREATED; every one that
// already exists stays listed, editable and pickable everywhere. A surface
// that would then be empty (a tab with nothing in it and no New) is hidden.
// The order is the Features card's order.
export const FEATURES = [
    // The Organizer — notes and reminders, and Coming Up on Home
    // (design/Dates_Design.md §15). First on the card, and ON on a fresh
    // install, the one switch that is (user, 2026-11-23): notes were always
    // there before it had a switch.
    'organizer',
    // ★ The switches over an ACTIVITY rather than a kind of record: off stops
    // the activity itself. Discovery first (user, 2026-12-08).
    // Watching for nearby devices waiting to be added (App.Discovery, New
    // Devices). Off stops the scan. ★ It ships ON on a fresh install too (user,
    // 2026-11-25): with it off a new user never sees the devices they came to
    // add. Was `discovery.enabled` until it moved here;
    // Config.upgradeLegacyKeys carries an old false across once.
    'discovery',
    // Asking GitHub once a day whether a newer release is out (App.UpdateCheck),
    // for System Maintenance's badge and a notice to the admins. Off, the
    // server never asks. ★ It ships ON on a fresh install, as it did while it
    // was `update_check.enabled`: with it off a new server never hears of a
    // fix. Config.upgradeLegacyKeys carries an old false across once.
    'update_check',
    // The operating system's own updates (App.OsUpdates). Off stops them and
    // hides their card. ★ It reads ABSENT as OFF (_ABSENT_OFF below): it
    // changes the whole machine, so it never starts unasked — not on an
    // install that predates it, not on a fresh one.
    'os_updates',
    // ★ Modes exist before anyone builds one (a fresh install is seeded with
    // three), so off hides them until something USES one — Mode.inUse.
    // Below OS updates (user, 2026-12-09).
    'modes',
    'groups', 'kits', 'user_override', 'interlocks',
    // ★ Like modes, every install ships with some (migration 3083), so off
    // hides them until something USES one — Range.getAll `in_use`.
    'ranges',
    'curves',
    'nested_locations',
    'routine_parameters', 'run_routine', 'routine_conditions', 'routine_repeat',
    'watch_each',
];

// ⚠ ABSENT reads as ON: an install that predates the switch already uses these,
// and must not wake up with them hidden. A fresh install's config.example.json
// writes them all false but `organizer`.
// ★★ Except a switch over something that changes the WHOLE MACHINE: that is
// on only once a person has switched it on (user rule, 2026-11-25), so its
// absence reads OFF. A server that predates os_updates must not start
// updating its operating system because a release added the switch.
const _ABSENT_OFF = new Set(['os_updates']);
export function featureOn(features, key) {
    return _ABSENT_OFF.has(key) ? features?.[key] === true : features?.[key] !== false;
}

// The switches a fresh install starts with ON, as config.example.json writes
// them: change both together. Any other one on is one a person switched on.
const _ON_AT_INSTALL = new Set(['organizer', 'discovery', 'update_check']);
export function anyFeatureChosen(features) {
    return FEATURES.some(key => !_ON_AT_INSTALL.has(key) && featureOn(features, key));
}

// The port the app is served on (config.pwaPort). The server runs unprivileged,
// so nothing below PWA_PORT_MIN can be opened (Config.js portProblems).
export const PWA_PORT_DEFAULT = 8443;
export const PWA_PORT_MIN     = 1024;
export const PWA_PORT_MAX     = 65535;

// How a new account sees the app until it says otherwise (UserService). Shared
// so Getting Started can tell whether somebody has made these their own.
export const DISPLAY_SETTINGS_DEFAULT = {
    theme:       'light',
    time_format: '12h',
    date_format: 'MDY',
    temperature: 'C',
};

// ========================================================================
// EVENTS (Server → all Clients)
// ========================================================================

export const EVENTS = {
    // Device hierarchy (protocol-agnostic)
    DEVICE_LIST_CHANGED:    'device.listChanged',

    // A record was removed and its name written down (managers/RemovedNames.js).
    // Carries nothing — a client re-asks removed.getAll.
    REMOVED_CHANGED:        'removed.changed',

    // A newly commissioned node carries the identity of a node already on file
    // (design/Recommissioning_Design.md §0). Fired once, when the new node's
    // rows land — NOT when commissioning returns, which is earlier than the
    // sync that creates them. Carries nothing but the two cids: the offer
    // itself is derived on demand and can expire before the user answers.
    REMAP_OFFERED:          'device.remapOffered',

    // The severity matrix was edited. Clients refetch and re-render; because
    // severity is resolved client-side, a policy change never requires
    // rebroadcasting the entities it affects.

    // Cluster / Endpoint
    CLUSTER_STATE_CHANGE:   'cluster.stateChange',

    // Mode
    MODE_CHANGING:          'mode.changing',
    MODE_CHANGED:           'mode.changed',

    // Adapter lifecycle (protocol-agnostic — payload includes protocol field for display)
    //
    // ⚠ NEITHER EDGE OF THE LINK IS AN EVENT. There is no 'adapter.connected'
    // and no 'adapter.disconnected' — the second was broadcast by Matter and
    // YoLink for years with nothing subscribed, and adding a subscriber would
    // have been the wrong fix, not the missing one. A transport close fires on
    // every reconnect attempt while a protocol restarts, so the raw edge is
    // noise; HealthMonitor polls isConnected() and announces only a CONFIRMED
    // transition (fail threshold ×2), which is the state the subsystem strip
    // renders. Announcing it twice, once debounced and once not, could only
    // disagree.
    //
    // ⚠ Nor is 'adapter.infoUpdated' any more (retired 2026-11-25). Only
    // matterjs-server's push ever sent it, and that went with the move in
    // process (0e91d4bd); the Matter page waited on it after a Wi-Fi save and
    // showed "not set" until a refresh. A command that changes what an adapter
    // reports returns the new report instead (network.setWifi).

    // Discovery (protocol-agnostic — commissionable set changed; payload empty,
    // client re-fetches discovery.list)
    DISCOVERY_CHANGED:      'discovery.changed',

    // A pairing started, ended or is stopping (App.Pairing). Payload empty: the
    // client re-fetches pairing.getAll, which is gated, because a broadcast
    // reaches every signed-in socket.
    PAIRING_CHANGED:        'pairing.changed',

    // Device structural changes (protocol-agnostic)
    DEVICE_ADDED:           'device.added',
    DEVICE_REMOVED:         'device.removed',
    DEVICE_UPDATED:         'device.updated',
    SERVICE_UPDATED:        'service.updated',

    // ⚠ THERE IS NO ATTRIBUTE-LEVEL CLIENT EVENT, AND THAT IS THE DESIGN.
    // 'attribute.updated', 'attribute_write_confirmed', 'attribute_write_failed'
    // and three routine-lifecycle events were declared here and never sent —
    // a state change reaches a client as CLUSTER_STATE_CHANGE (the cluster is
    // what a card renders) and a routine's history reaches it through the event
    // log, not a live per-step feed.
    //
    // ⚠ 'attribute.updated' in particular was a TRAP worth naming: the adapters
    // dispatch an INTERNAL 'attribute_updated' (underscore, ProtocolAdapter's
    // own inbound switch) which is a different string in a different namespace.
    // A reader who wired the constant up expecting to catch those would have
    // subscribed to something nothing emits.

    // A calculated reading's value changed. Not an attribute-level event (see
    // above): a calculated reading has no cluster for CLUSTER_STATE_CHANGE to
    // name, so this is the one way its tag hears about a new value.
    // { calc_cid, value } — value in system units, null when it cannot be read.
    CALC_CHANGED:              'calc.changed',

    // A reading moved into another band (or out of every band). Patched onto the
    // reading's projection the way CALC_CHANGED is.
    // { value_cid, range_cid, band_id, level, name } — all null when it is in
    // no band (offline, or its Range was taken off).
    BAND_CHANGED:              'band.changed',
    // The Range library changed (created, edited, deleted). Clients refetch it.
    RANGES_CHANGED:            'range.listChanged',
    // A service's or kit's placements changed. { host_cid, placements } — the
    // whole override map, patched onto that service's projection.
    PLACEMENTS_CHANGED:        'reading.placementsChanged',

    // A curve's value moved on (the clock reached its next point), or the curve
    // was edited or deleted. Patched onto every service that follows it.
    // { curve_cid, ...Curve.serviceFields } — the fields are null once deleted.
    CURVE_CHANGED:             'curve.changed',

    // Notification inbox — a new app notification posted / an inbox row acked
    NOTIFICATION_POSTED:       'notification.posted',
    NOTIFICATION_ACKED:        'notification.acked',

    // A server setting every client reads (Config.siteSettings) was saved.
    // Payload: the whole siteSettings object, so a client replaces rather than
    // merges.
    SITE_SETTINGS_CHANGED:     'system.siteSettingsChanged',

    // User — a user's role was changed by an admin (live permission update)
    USER_ROLE_CHANGED:         'user.roleChanged',

    // Organizer — an entry or its items changed server-side (e.g. AI created one); prompts a
    // live re-sync on connected clients. Payload: { owner_user_id }.
    ORGANIZER_CHANGED:         'organizer.changed',

    // Timer (adhoc one-shot timers only)
    TIMER_FIRED:            'timer.fired',
    TIMER_CANCELLED:        'timer.cancelled',
    TIMER_UPDATED:          'timer.updated',

    // User-override toggle hold engaged/released on an on/off service.
    // { cluster_cid, endpoint_cid, active, held_state, held_since }
    OVERRIDE_HOLD_CHANGED:  'override.hold.changed',

    // A band source's reminders ("remind every N min while it stays") — carry
    // { watch_cid, source_cid, member_cid }. member_cid is the READING that
    // fired: the attribute cid, the calculated reading, or the group member's.
    WATCH_REMINDER_STARTED: 'watch.reminder.started',
    WATCH_REMINDER_CLEARED: 'watch.reminder.cleared',
    WATCH_REMINDER_FIRED:   'watch.reminder.fired',

    // Do sources (fire_mode='schedule_do') — armed/re-armed with the next fire
    // time { watch_cid, source_cid, fire_at }. Sent on startup, after saves,
    // and after each fire. An Allow schedule has no armed event: it gates, it
    // never fires.
    SCHEDULE_DO_ARMED:      'schedule_do.armed',

    // Who a lock's codes belong to has just been read from the lock, so a watch
    // that names a person can be shown with the name. No payload.
    CREDENTIAL_NAMES_READ:  'credential.namesRead',
};

// ========================================================================
// EVENT ORIGINS
// ========================================================================
// Every value event_log.initiated_by can carry — WHO caused a change. Like
// ENTITY in cid.js this is a PERSISTED DATA CONTRACT: the value is written into
// a row and read back months later by the event timeline, so it is declared
// exactly once — here — and never spelled as a string literal anywhere else.
//
// The client renders one icon per origin. When the server owned the spelling
// privately, renaming 'schedule' to 'schedule_do' left the timeline with a key
// nothing matched, and the icon column silently went BLANK for every
// schedule-fired row (a missing origin is easy to miss — a wrong one is not).
// So: one registry both sides import, and an origin outside it renders as a
// visible unknown rather than as nothing.
//
// Renaming one means exactly two things: change it here, and migrate the rows
// already carrying the old spelling.

// ========================================================================
// LOG EVENT TYPES
// ========================================================================
// Every value event_log.event_type can carry — WHAT KIND of thing happened,
// where ORIGIN says who caused it. Persisted the same way and read back the
// same way, so it earns the same treatment: declared once, never spelled as a
// literal in new code.
//
// ★ ADOPTION IS COMPLETE — every writer, every comparison, and every SQL
// filter now names the constant. It was partial for a long time, and the cost
// was not the inconsistency: it was that `event_type` is TWO COLUMNS with two
// vocabularies (see EVENT_TYPE below), both of them plain strings, so a literal
// gave a reader no way to tell which one a line was talking about. Anything
// still written as a bare string in this column is now a bug rather than an
// older style.
//
// ⚠ IN SQL IT IS A BOUND PARAMETER, not interpolation: `WHERE event_type = ?`
// with the constant in the params array, like every other value in this
// codebase's queries.
//
// Read by EVENT_SUBJECT, which pairs each kind of subject with the types worth
// showing on its timeline.

export const LOG_EVENT = Object.freeze({
    ATTRIBUTE_CHANGE: 'attribute_change',
    CLUSTER_EVENT:    'cluster_event',
    OVERRIDE_HOLD:    'override_hold',
    NODE_STATUS:      'node_status',
    MODE_CHANGE:      'mode_change',   // the server switched modes
    COMMAND:          'command',
    ROUTINE:          'routine',
    WATCH:            'watch',
    // A Repeat block: one row when it starts and one when it ends, standing in
    // for every routine, command and change row its passes would have written.
    // metadata.phase says which ('started' | 'finished').
    LOOP:             'loop',
    // One row per bootable-backup run, written when it ends. new_value is
    // 'ok' | 'failed'; metadata carries stage, code, message, duration_ms,
    // checks. No target_cid: it is the server's, not a device's. Read back by
    // App.Backup for the last good backup and the Backup page's history.
    BACKUP:           'backup',
    // Two rows per operating-system update run (App.OsUpdates): new_value
    // 'started' when the server asks for one — metadata { trigger, requested_at }
    // — and 'ok' | 'failed' when it ends, metadata { trigger, requested_at,
    // started_at, finished_at, code, message, packages, reboot_required }.
    // The started row is what a server restarted in the middle
    // of a run (needrestart restarts it) reads to pick the run back up. No
    // target_cid: it is the server's, not a device's.
    OS_UPDATE:        'os_update',
    // Two rows per server update (App.ServerUpdate): new_value 'started' when a
    // person asks — metadata { id, requested_at, from_version, latest_seen,
    // expect_protocols, by } — and 'ok' | 'failed' when it ends, metadata
    // { id, requested_at, by, from_version, to_version, started_at,
    // finished_at, code, message, cause, cause_message, rolled_back,
    // restarts_seen, protocols_missing, failure_log }. The update restarts the
    // server, so the ended row is written by whichever server comes up next,
    // which finds the started row unanswered. No target_cid.
    SERVER_UPDATE:    'server_update',
    // Two rows per border router install (App.BorderRouterInstall): new_value
    // 'started' when a person asks — metadata { requested_at, by } — and
    // 'ok' | 'failed' when it ends, metadata { requested_at, started_at,
    // finished_at, stage, message }. The started row is what a server
    // restarted in the middle of one reads to pick it back up. No target_cid.
    BORDER_ROUTER_INSTALL: 'border_router_install',
    // One row per nightly database check (Maintenance.nightly). new_value is
    // the consistency check's verdict, 'ok' | 'problem' | 'unchecked';
    // metadata = { checked_at, dialect, size_bytes, free_bytes, integrity,
    // integrity_detail, tables: [{ table, rows }], compacted_at,
    // reclaimed_bytes, compact_error, duration_ms }. compacted_at and
    // reclaimed_bytes carry forward from night to night, so the newest row
    // always says when the last compaction was. No target_cid.
    DB_CHECK:         'db_check',
    // A newer release of this server was announced to the admins
    // (App.UpdateCheck), once per release. new_value is its tag ("v0.15.2");
    // metadata = { running }. Read back so a restart does not announce it
    // again. No target_cid: it is the server's, not a device's.
    RELEASE:          'release',
    // The server got a stuck WiFi adapter back on its network (HealthMonitor
    // ._recoverWifi). Written once it is seen connected again, not when it
    // was asked. new_value 'connected'; metadata = { device, fault
    // ('disconnected' | 'deaf'), stuck_seconds, tries }. No target_cid: it is
    // the server's, not a device's. Nothing reads
    // it yet — written now so the planned event log viewer has the history.
    WIFI_RECONNECT:   'wifi_reconnect',
    // A pairing that did not add a device (App.Pairing), written when it ends.
    // new_value 'failed' | 'unfinished' | 'stopped'; metadata = { protocol,
    // label, code, message, duration_ms, by }. A pairing that succeeds
    // writes a CHANGE row instead, on the device it added. No target_cid —
    // there is no node yet. Nothing reads it yet.
    PAIRING:          'pairing',
    // A device shared with another app (NODE_SHARE). target_cid is the node;
    // new_value 'opened' | 'stopped' | 'removed'; metadata = { by, expires_at },
    // or { by, app, maker } for 'removed' (NODE_REMOVE_FROM_APP: which app it was
    // taken out of). ★ Never the code: whoever holds it can add the device to an
    // app of their own.
    NODE_SHARE:       'node_share',
    // A reading moved between bands of its Range. target_cid is the reading
    // (an attribute cid or a calculated reading's cid); old_value / new_value
    // are the band NAMES; metadata = { range_cid, band_id, level, value,
    // by_edit? }.
    BAND:             'band',
    // A person changed something in the app (App.ChangeLog). target_cid is what
    // was changed, or null for the server's own settings; new_value is a CHANGE;
    // metadata = { kind, name, fields: [{ field, from?, to? }], member, by,
    // command }. `name` is what it was called then, which outlives a deletion.
    // ★ Never a password, a lock code or anything of the Organizer's.
    CHANGE:           'change',
    // The server itself started or stopped (App.ServerEvents). new_value
    // 'started' — metadata { version, machine_booted_at, previous: { ended
    // ('stopped' | 'unexpectedly'), version, last_event_at } | null } — or
    // 'stopped', metadata { version, reason ('restart' | 'settings' |
    // 'bluetooth' | 'reboot' | 'shutdown' | 'crash' | 'signal'), message, by }.
    // No target_cid: it is the server's, not a device's.
    SERVER:           'server',
    // Somebody signed in or out, or was refused (App.ServerEvents.signIn).
    // target_cid is the account, null when what was typed names none;
    // new_value 'signed_in' | 'signed_out' | 'refused'; metadata = { method,
    // why, remote, locked_minutes, by, account }. ★ Never what was typed.
    SIGN_IN:          'sign_in',
    // An ad-hoc timer (routine/Timer.js) was set or cancelled. target_cid is
    // what it switches; new_value 'set' | 'cancelled'; metadata = { action,
    // fire_at, reason ('user' | 'auto': already in that state), by }. One that
    // ran its course needs no row: the change it made names the timer.
    TIMER:            'timer',
    // A subsystem confirmed down or back (HealthMonitor._fire). new_value
    // 'offline' | 'recovered'; metadata = { subsystem, message }.
    SUBSYSTEM:        'subsystem',
    // A record came or went with nobody here adding or removing it: a device
    // its vendor's account gained or lost, a service a device stopped having.
    // target_cid is the record; new_value 'appeared' | 'missing'; metadata =
    // { name }.
    PRESENCE:         'presence',
});

// What a CHANGE row says was done.
export const CHANGE = Object.freeze({
    CREATED:        'created',
    COPIED:         'copied',
    CHANGED:        'changed',
    ENABLED:        'enabled',
    DISABLED:       'disabled',
    DELETED:        'deleted',
    REPAIRED:       'repaired',          // a device paired again under a new id
    MEMBER_ADDED:   'member_added',      // to a group, a kit or a mode
    MEMBER_REMOVED: 'member_removed',
});

// The link a Repeat's finished row adds to a cause or effect chain (EventLog
// ._actorOf), drawn beside the routine that ran it: "repeated 10 times (31 s)".
// ⚠ NOT AN ORIGIN, and must not be added to ORIGIN: nothing is ever
// initiated_by a loop — the routine acted, a number of times — and ORIGIN is
// the set of values that column may hold.
export const REPEAT_LINK = 'repeat';

export const ORIGIN = Object.freeze({
    DEVICE:       'device',        // autonomous device report — nobody asked
    PHYSICAL:     'physical',      // someone touched the device itself
    UI:           'ui',            // someone used the app
    TIMER:        'timer',         // a countdown expired
    ROUTINE:      'routine',       // a routine's action
    WATCH:        'watch',         // a watch fired (through its routines)
    SCHEDULE_DO:  'schedule_do',   // a clock edge fired a Do source
    MODE:         'mode',          // a mode select/deselect
    CURVE:        'curve',         // one-shot curve lookup on activation
    CURVE_FOLLOW: 'curve-follow',  // standing curve re-assertion (CurveFollower)
    INDICATOR:    'indicator',     // an override hold driving its indicator
});

// Spellings that were once written and have since been migrated out of the
// table (0025, 0027). Never write or reuse one — kept so a survivor can be
// named as retired rather than reported as a rename that got away from us.
//   schedule      → schedule_do, once "schedule" stopped saying which kind
//   level_default → curve, when the configured-level lookup became a curve
//   alert         → the alert subsystem itself; migration 2036 turned every
//                   alert into a routine and deleted the rows carrying this,
//                   so anything still spelling it is a survivor, not a rename
export const RETIRED_ORIGINS = Object.freeze(['schedule', 'level_default', 'alert']);

const _ORIGINS = new Set(Object.values(ORIGIN));

/** True when `value` is a currently writable origin. */
export function isOrigin(value) {
    return _ORIGINS.has(value);
}

// ========================================================================
// COMMAND OUTCOME
// ========================================================================
// What DeviceService answers when asked to drive a service. Every gate and
// every send in processClusterCommand / writeClusterAttribute resolves to one
// of these, and the routine engine, the PWA and the console all read them.
//
// Declared here because the vocabulary was a set of bare string literals
// produced in one file and consumed in another, with nothing naming the whole
// set — and the cost of that showed up as documentation that had quietly gone
// wrong: PwaServer described the answer as "'sent' | 'already_in_state' |
// 'suppressed_override'" while VERIFIED and COMMAND_PENDING also existed and
// were never mentioned. A vocabulary nobody can enumerate is one nobody can
// classify, which is exactly what isStepFailure below has to do.
//
// ⚠ These are a WIRE contract, not just an internal one: the PWA returns the
// object verbatim to the client. Renaming one means changing it here and in
// whatever the client matches on.
export const COMMAND_STATUS = Object.freeze({
    SENT:                 'sent',                 // handed to the adapter, acked
    VERIFIED:             'verified',             // acked AND read back (state_verification)
    ALREADY_IN_STATE:     'already_in_state',     // nothing to do; the device is there
    COMMAND_PENDING:      'command_pending',      // coalesced — one send per cluster in flight
    SUPPRESSED_DISABLED:  'suppressed_disabled',  // service or device taken out of service
    SUPPRESSED_OVERRIDE:  'suppressed_override',  // a hand-set hold outranks this caller
    SUPPRESSED_INTERLOCK: 'suppressed_interlock', // a safety interlock refused it
});

// The outcomes that are NOT a failed routine step.
//
// ★ THIS IS WHERE "If this fails" (routine_action.on_error) GETS ITS MEANING,
// and until now that meaning was implicit: Routine._executeCommand logged
// ALREADY_IN_STATE and let every other outcome fall through as a step that ran.
// Nothing anywhere stated which outcomes count.
//
// The line drawn here: the three above the interlock all mean THE USER SAID
// DON'T — a service deliberately taken out of service, a hold they set by hand,
// a device already where it was asked to be, a send already in flight. Those
// are skips, the same way an offline device at low importance is a skip. An
// interlock means THE SERVER SAYS CAN'T: the routine did not do what it claimed,
// and the user's answer (2026-08-18) is that this is a failure and must obey
// whatever they chose in "If this fails".
const _STEP_NON_FAILURES = new Set([
    COMMAND_STATUS.SENT,
    COMMAND_STATUS.VERIFIED,
    COMMAND_STATUS.ALREADY_IN_STATE,
    COMMAND_STATUS.COMMAND_PENDING,
    COMMAND_STATUS.SUPPRESSED_DISABLED,
    COMMAND_STATUS.SUPPRESSED_OVERRIDE,
]);

/**
 * Does this command outcome fail the routine step that produced it?
 *
 * ⚠ UNRECOGNISED MEANS FAILURE, deliberately. A gate added later is a failure
 * until somebody classifies it, which is the same fail-closed reading the
 * interlock itself uses: the dangerous mistake is a refused command recorded as
 * a step that ran. That only works because every status is enumerated above —
 * leaving VERIFIED out of the set would silently start failing every
 * state-verified command.
 *
 * A missing status is NOT a failure: the paths that produce none (a dry run, a
 * group fan-out that reports through its own settling) never sent anything to
 * classify.
 *
 * @param {string|null|undefined} status - a COMMAND_STATUS value
 * @returns {boolean}
 */
export function isStepFailure(status) {
    if (status === null || status === undefined) return false;
    return !_STEP_NON_FAILURES.has(status);
}

// How long the app waits for a command's reply before giving up on it. Shared
// because the server needs it too: a hand-started run that outlives this wait
// has nobody left to read its report, so the server reports it by notice
// instead (RunReport.replyLost).
export const REQUEST_TIMEOUT_MS = 60_000;

// Every value the vocabulary above defines. Its only job is to answer "is this
// object a command outcome at all" — see refusalMessage.
const _COMMAND_STATUSES = new Set(Object.values(COMMAND_STATUS));

/**
 * The sentence to show a user whose command the server declined, or null.
 *
 * ★★ THE MEMBERSHIP TEST IS NOT DECORATION, and leaving it out is a bug that
 * writes itself. isStepFailure reads an UNRECOGNISED status as a failure, which
 * is correct where it is asked — the routine engine already knows it is holding
 * a command outcome, and a gate added later must fail closed. A client response
 * funnel knows nothing of the kind: it sees every reply to every command, and
 * `status` is an ordinary word. One handler answering { status: 'ok' } would
 * have popped a toast reading "undefined" on a request that succeeded.
 *
 * So the question is asked in two halves — IS this a command outcome, and DID
 * it fail — and the fail-closed half is preserved exactly where it belongs:
 * a new COMMAND_STATUS nobody has classified is spoken rather than swallowed.
 *
 * @param {{status?: string, message?: string}|null|undefined} result
 * @returns {string|null} the message to show, or null when nothing was refused
 */
export function refusalMessage(result) {
    const status = result?.status;
    if (!_COMMAND_STATUSES.has(status)) return null;
    if (!isStepFailure(status))         return null;
    // The status itself is a poor sentence, but a visible one — a refusal that
    // forgot its message must still reach the person, and be obvious to fix.
    return result.message || status;
}

// ========================================================================
// NOTIFICATION EVENT TYPE
// ========================================================================
// What KIND of news a notification carries. The same shape as ORIGIN above and
// declared here for the same reason: it is a PERSISTED DATA CONTRACT written
// into notification_log.event_type and, more importantly, the key
// notification_pref is stored under — so the server and the preference matrix
// must be spelling it identically or a switch the user flips governs nothing.
//
// ★ THAT IS EXACTLY WHAT WENT WRONG. The live list of event types was a const
// inside cardNotificationPrefs.jsx, which the server cannot import, so the
// server spelled its own — and kept defaulting to 'alert', a fifth value the
// matrix never offered. A notice landing under it was unreachable by any
// preference: the row existed, the toggle for it did not. It survived the alert
// teardown because nothing checks a string against a list that lives on the
// other side of the wire.
//
// So: one registry both sides import, exactly as ORIGIN learned to be.
//
// Every key here is one the server emits. 'reminder' and 'mode_change' used to
// sit here with no producer, shown disabled as "coming soon"; both were dropped
// (migration 5007). A date's reminder is set on the date itself, per person,
// so a matrix row for it would be a second switch for the same question.
export const EVENT_TYPE = Object.freeze({
    SYSTEM:      'system',       // the server reporting on itself
    ROUTINE:     'routine',      // a routine told someone something
});

// ⚠ THE ONE DEFAULT, and it must name something the matrix offers. Every place
// that fills in a missing event_type reads this: the notice builder, the
// outcome logger, the inbox poster, and the suppression gate. They used to
// disagree — three said 'alert' and the gate said 'system' — which meant a
// notice could be LOGGED under one key while the preference consulted was
// another's. Whatever this is, it is the same on both sides of that question.
export const DEFAULT_EVENT_TYPE = EVENT_TYPE.ROUTINE;

// Spellings migrated out of the tables. Never write or reuse one.
//   alert → the alert subsystem itself; migrations 2036/2037 turned every alert
//           into a routine and dropped the tables, and 2038 renamed the last
//           column that said the word. Anything still spelling it is a
//           survivor, not a rename — the same rule as RETIRED_ORIGINS.
//   reminder, mode_change → matrix rows with no producer, dropped by 5007.
export const RETIRED_EVENT_TYPES = Object.freeze(['alert', 'reminder', 'mode_change']);

const _EVENT_TYPES = new Set(Object.values(EVENT_TYPE));

/** True when `value` is a currently writable notification event type. */
export function isEventType(value) {
    return _EVENT_TYPES.has(value);
}

// ========================================================================
// DAY-OF-WEEK BITMASK
// ========================================================================
// Shared by the day_of_week watch modifier (server evaluation) and the
// day-chip pickers (client). Bit order matches Date.getDay().

export const DAYS = {
    SUNDAY:    0b0000001,  // 1
    MONDAY:    0b0000010,  // 2
    TUESDAY:   0b0000100,  // 4
    WEDNESDAY: 0b0001000,  // 8
    THURSDAY:  0b0010000,  // 16
    FRIDAY:    0b0100000,  // 32
    SATURDAY:  0b1000000,  // 64
    WEEKDAYS:  0b0111110,  // 62
    WEEKENDS:  0b1000001,  // 65
    ALL:       0b1111111   // 127
};

// ========================================================================
// ERROR CODES
// ========================================================================

export const ERRORS = {
    // General
    UNKNOWN_COMMAND:        'UNKNOWN_COMMAND',
    INVALID_REQUEST:        'INVALID_REQUEST',
    MISSING_PARAMS:         'MISSING_PARAMS',
    INTERNAL_ERROR:         'INTERNAL_ERROR',

    // Node/Endpoint
    NODE_NOT_FOUND:         'NODE_NOT_FOUND',
    COMMAND_FAILED:         'COMMAND_FAILED',

    // Matter
    // Ran past COMMISSION_TIMEOUT_MS without an answer — not refused, and the
    // device may still turn up (see COMMISSION_TIMEOUT_MS).
    COMMISSION_UNFINISHED:  'COMMISSION_UNFINISHED',
    // A person pressed Stop and the pairing ended before the device was added.
    PAIRING_STOPPED:        'PAIRING_STOPPED',
    // Not a setup code, or a digit of it is wrong: refused before any device is asked.
    SETUP_CODE_UNREADABLE:  'SETUP_CODE_UNREADABLE',
    // The device itself refused the setup code.
    SETUP_CODE_REFUSED:     'SETUP_CODE_REFUSED',
    // The phone lending its Bluetooth lost the device, or went away itself.
    RELAY_LOST:             'RELAY_LOST',
    // The helper app's own answers to these are built in (it is in no session).
    HELPER_PASS_INVALID:    'HELPER_PASS_INVALID',
    HELPER_TOO_OLD:         'HELPER_TOO_OLD',
    // Nothing that is on pairs through a phone (the app does not offer it then).
    HELPER_UNAVAILABLE:     'HELPER_UNAVAILABLE',

    // Watch
    WATCH_NOT_FOUND:      'WATCH_NOT_FOUND',

    // General operation
    NOT_FOUND:              'NOT_FOUND',
    CONFLICT:               'CONFLICT',
    INVALID_OPERATION:      'INVALID_OPERATION',
    // Remove refused: the device is still in the vendor account it was paired
    // in, which would only sync it back (NODE_REMOVE).
    PAIRED_ELSEWHERE:       'PAIRED_ELSEWHERE',
    // Remove refused because the vendor could not be asked whether it still has
    // the device (NODE_REMOVE): never read as gone.
    PAIRING_UNCHECKED:      'PAIRING_UNCHECKED',
    FORBIDDEN: 'forbidden',
    // Sign-in refused for a while after repeated failures (LoginThrottle).
    LOGIN_FAILED:           'LOGIN_FAILED',
    LOGIN_THROTTLED:        'LOGIN_THROTTLED',
    // First sign-in on a new install without the right setup code (SetupCode).
    SETUP_CODE_INVALID:     'SETUP_CODE_INVALID',
    PASSWORD_INCORRECT:     'PASSWORD_INCORRECT',     // the CURRENT password, asked for by a signed-in person
};

// ========================================================================
// TEMPLATE TOKENS
// ========================================================================
// Tokens available for use in message templates (notifications, TTS).
// The {key} format is resolved by fillTemplate (Notification.js) against the
// runtime context object.

export const TEMPLATE_TOKENS = [
    // ⚠⚠ {message} IS NOT IN THIS LIST, AND ITS ABSENCE IS DELIBERATE. It used
    // to lead it — "the routine's own message", the single sentence a routine
    // stated once and every channel referenced. Migration 2039 moved the
    // sentence onto the Tell Someone step that says it, so there is no longer a
    // routine-level message for the token to name.
    //
    // ★ THE DANGER WAS NOT THAT IT WOULD STOP RESOLVING. It was that it would
    // KEEP resolving, to the wrong thing: context.message fell back to the
    // routine's NAME, so a {message} left in a Play argument would have had a
    // speaker announce "Water Leak Detected!" — the routine's title — to a user
    // who expected a sentence. A token that does not resolve is visible in the
    // output; one that resolves to a plausible wrong answer is not. The fallback
    // went with the token.
    //
    // ⚠ STORED TEMPLATES CONTAINING {message} STILL RESOLVE, and must. The
    // system routines fireSystem drives pass their own `message` in the context
    // (Server.js hands System Fault its fault text), and Notification.renderText resolves
    // any key the context holds. This list is the AUTHORING vocabulary, not the
    // resolver's — which is also why {category} was never in it either.
    //
    // ★★ THE THREE NAMES ARE INDEPENDENT — each gives only its own value, never
    // qualified by another, and blank where what fired has no such part (a
    // device going offline has no service; a Do schedule has no device).
    // `subject` marks them for the renderer: on a notice about several devices
    // the clause holding them repeats once per device, interleaved — see
    // fillTemplate in Notification.js. They replaced {source_device_name}, which
    // was labelled "Device Name" and held "<service or device> (<location>)";
    // it still resolves for templates written before migration 3057.
    { token: '{device_name}',  label: 'Device Name',  subject: true, description: 'Name of the device. On a notice about several devices, these names repeat for each one' },
    { token: '{service_name}', label: 'Service Name', subject: true, description: 'Name of the service. On a notice about several devices, these names repeat for each one' },
    { token: '{location}',     label: 'Location',     subject: true, description: 'Location of the device or service. On a notice about several devices, these names repeat for each one' },
    // ★ COUNT, NOT NAMES, and that is the whole reason it is its own token.
    // The names answer "which devices" — on a bundled offline notice they hold a
    // phrase naming up to four of them and standing in for the rest.
    // "How many went dark" is a different question with a different answer, and
    // no other token carries it. Resolves to 1 on any single-device notice, so a
    // template using it reads correctly everywhere.
    { token: '{device_count}',       label: 'Device Count', description: 'How many devices this notice is about (offline/online notices)' },
    { token: '{source_group_name}',  label: 'Group Name',   description: 'Name of the group (if group watch)' },
    { token: '{source_value}',       label: 'Watch Value', description: 'The value that fired the watch (e.g. On, Off)' },
    { token: '{started_at}',             label: 'Time',          description: 'Timestamp when the watch fired' },
    // ★ A BAND WATCH'S OWN TOKENS (design/Ranges_Design.md §1.9). The Range
    // says what the condition IS, so the message can quote it: "Crawl space is
    // {band} ({value}) — was {band_previous}". {duration} is how long the state
    // has lasted on a time Range ("open for 23m"), and how long the reading has
    // been in its band on any other; it grows with each reminder.
    { token: '{band}',                   label: 'Band',          description: 'The band a band watch fired on (e.g. Left open long)' },
    { token: '{band_previous}',          label: 'Previous Band', description: 'The band it came from' },
    { token: '{value}',                  label: 'Attribute',     description: 'The attribute\'s value when it fired (e.g. 71%)' },
    { token: '{duration}',               label: 'Duration',      description: 'How long it has been in the band — on a duration ("Open for"), how long the state has lasted, in words (e.g. 23 minutes)' },
    // ★ THE If's OWN TOKENS, and `in_if_block` is why they are marked: they
    // resolve only between an If and its End, so the picker offers them only on
    // a step there (TokenScopeContext). Named after the step, with the same
    // endings as the source_ tokens above — NOT when_: When is the watch's word,
    // and {source_…} also fills the offline and system notices. What they hold
    // is what DECIDED the If (Routine._ifTokens), in both the Then and the Else.
    { token: '{if_name}',  label: 'If: Names',  description: 'What decided the If (e.g. Back Door, Garage Door)', in_if_block: true },
    { token: '{if_value}', label: 'If: Values', description: 'What each one read (e.g. Back Door is Open)',       in_if_block: true },
    { token: '{if_count}', label: 'If: Count',  description: 'How many decided the If',                           in_if_block: true },
];

// ========================================================================
// MESSAGE BUILDERS
// ========================================================================
// Use these everywhere to guarantee consistent structure.

/** Build a success RESPONSE (Server → requesting Client) */
export function buildSuccess(id, data = {}) {
    return { id, success: true, data };
}

/** Build an error RESPONSE (Server → requesting Client) */
export function buildError(id, code, message) {
    return { id, success: false, error: { code, message } };
}

/** Build a progress RESPONSE (Server → requesting Client, long-running ops) */
export function buildProgress(id, message) {
    return { id, success: null, data: { message } };
}

/** Build an EVENT message (Server → all connected Clients) */
export function buildEvent(event, data = {}) {
    return { event, data };
}

/**
 * Build a RELAY request (Server → the ONE helper app lending its Bluetooth). The
 * only message the server sends to ask a client something; answered with
 * COMMANDS.BLUETOOTH_RELAY_ANSWER { id, seq }. `op: 'close'` is not answered.
 */
export function buildRelay(id, seq, op, args = {}) {
    return { relay: { id, seq, op, args } };
}

/**
 * The steps a relay carries out. Generic: a relay knows nothing about the
 * protocol it carries (design/Bluetooth_Helper_Design.md section 2).
 *
 * ★ EVERY STEP ON A DEVICE NAMES IT (`device`), and so does every event from one
 * (design/Bluetooth_Helper_Design.md C1): a typed code can match several devices,
 * and the library tries them at once.
 *
 * The helper app says which of these it can do when it joins; a relay is never
 * asked for anything outside its own list.
 */
export const RELAY_OPS = Object.freeze({
    SCAN:        'scan',          // { services[] } — service DATA to listen for; devices arrive as events
    STOP_SCAN:   'stop_scan',
    CONNECT:     'connect',       // { device, service, characteristics[], mtu } → { found[], mtu? }
    READ:        'read',          // { device, characteristic } → { data } (base64)
    WRITE:       'write',         // { device, characteristic, data (base64), with_response? } — with response unless false
    SUBSCRIBE:   'subscribe',     // { device, characteristic } → its values arrive as events
    UNSUBSCRIBE: 'unsubscribe',   // { device, characteristic }
    DISCONNECT:  'disconnect',    // { device } — ends a connect still under way too
    SCREEN:      'screen',        // draw this whole screen (see HelperVisit); presses and typing arrive as events
    CLOSE:       'close',         // the relay is over: let go of everything
});

/**
 * The oldest helper protocol this server works with. Raised only when a helper
 * below it cannot be served at all; one that merely lacks a step is asked for less.
 */
export const HELPER_PROTOCOL_NEEDED = 2;

/** What the helper app's screen says, in the person's language: the app that asks for the pass sends it. */
export const HELPER_WORDS = Object.freeze({
    TITLE:          'title',
    LOOKING:        'looking',
    LOOKING_MORE:   'looking_more',
    NONE_HEARD:     'none_heard',     // a while, and nothing nearby is waiting to be added
    OTHER_HEARD:    'other_heard',    // something is, but nothing the entered code fits
    NOT_HEARD:      'not_heard',      // the device being added has gone quiet
    ADD:            'add',
    PAIR:           'pair',
    CANCEL:         'cancel',
    CLOSE:          'close',
    DONE:           'done',
    ADDED:          'added',
    STRONGEST:      'strongest',
    ON_NETWORK:     'on_network',
    CODE_FIELD:     'code_field',     // the empty field
    CODE_HINT:      'code_hint',
    CODE_INVALID:   'code_invalid',
    CODE_OTHER:     'code_other',     // fits another device, not this one
    CODE_REFUSED:   'code_refused',   // the device did not accept it
    CONNECTING:     'connecting',     // the five stages, under the status bar
    CHECKING:       'checking',
    SECURING:       'securing',
    JOINING:        'joining',
    FINISHING:      'finishing',
    STOPPING:       'stopping',
    CLOSE_STOPS:    'close_stops',    // closing while a device is being added
    CLOSE_YES:      'close_yes',
    CLOSE_NO:       'close_no',
    CANNOT_LOOK:    'cannot_look',    // the phone could not listen
    SIGNED_OUT:     'signed_out',
    IDLE:           'idle',           // closed after a while of nothing
    TOO_OLD:        'too_old',
});

/**
 * How far a pairing has got, in order. An adapter that knows reports them
 * (Hooks_.onStage); from FINISHING on it can no longer be stopped.
 */
export const PAIRING_STAGE = Object.freeze({
    CONNECTING: 'connecting',
    CHECKING:   'checking',
    SECURING:   'securing',
    JOINING:    'joining',
    FINISHING:  'finishing',
});

/** What a person is told about the helper that last connected for them (pairing.getAll). */
export const HELPER_UPDATE = Object.freeze({
    AVAILABLE: 'available',   // this server carries a newer one
    REQUIRED:  'required',    // it was refused: too old to be served
});

/** What a relay reports, in order (each carries its own counter, `n`). */
export const RELAY_EVENTS = Object.freeze({
    VALUE:        'value',        // { device, characteristic, data (base64) }
    DISCONNECTED: 'disconnected', // { device }
    ADVERT:       'advert',       // { device, name, rssi, service_data: { uuid: base64 } }
    PRESSED:      'pressed',      // { row, button } — row null for the screen's own buttons
    TYPED:        'typed',        // { row, text } — the whole field, as it is now
});

// ========================================================================
// AUTHORIZATION
// ========================================================================

// Capability vocabulary — the granular permissions that gates check. These
// mirror the capability names in the authz_* policy tables. UI gates
// reference these constants instead of bare strings or role names, so adding a
// role never requires touching a gate.
export const CAP = {
    READ:           'read',
    DEVICE_CONTROL: 'device.control',
    ROUTINE_RUN:    'routine.run',
    FAVORITE:       'favorite',
    ORGANIZER:      'organizer',
    SELF:           'self',
    ROUTINE_AUTHOR: 'routine.author',
    WATCH_AUTHOR:   'watch.author',
    DEVICE_MANAGE:  'device.manage',
    SYSTEM_ADMIN:   'system.admin',
    USER_ADMIN:     'user.admin',
    DEV_TOOLS:      'dev.tools',
    AI_TOOLS:       'ai.tools',
};

// Client-side capability gate. `user.caps` is the resolved capability list the
// server sends with the user object (computed from the policy by Authz.js).
// This is UI-only — the server re-checks the capability on every request.
//
//   userCan(user, CAP.SYSTEM_ADMIN) → true/false
//   userCan(user, undefined/null)   → true
export function userCan(user, cap) {
    if (!cap) return true;
    return Array.isArray(user?.caps) && user.caps.includes(cap);
}

// Client-side command gate — the preferred gate for UI tied to a specific
// command (menu items, pages, buttons). `user.allowed_commands` is the
// resolved command list the server sends with the user object
// (Authz.allowedCommands), so hiding/showing follows the exact policy the
// server enforces. UI-only — the server re-checks on every request.
//
//   canRun(user, COMMANDS.WATCH_GET_ALL) → true/false
//   canRun(user, undefined/null)           → true
export function canRun(user, command) {
    if (!command) return true;
    return Array.isArray(user?.allowed_commands) && user.allowed_commands.includes(command);
}

// ========================================================================
// UTILITIES
// ========================================================================

// Converts a PascalCase string to a space-separated display string.
// Handles acronyms correctly.
// Examples:
//   OnOff                                  → "On Off"
//   LevelControl                           → "Level Control"
//   CarbonMonoxideConcentrationMeasurement → "Carbon Monoxide Concentration Measurement"
export function formatPascalCase(str) {
    if (!str) return str;
    return str
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/([a-z\d])([A-Z])/g, '$1 $2')
        .trim();
}

// The same, for a name that may be camelCase or missing: "moveToLevel" →
// "Move To Level", nothing → "".
export function toWords(str) {
    const words = formatPascalCase(str || '');
    return words.charAt(0).toUpperCase() + words.slice(1);
}

// Format a duration in seconds as compact h/m/s, skipping zero parts.
//   75   → "1m 15s"
//   3600 → "1h"
//   0    → "0s"
export function formatDurationHMS(total_seconds) {
    const s    = Math.max(0, Math.round(Number(total_seconds) || 0));
    const hrs  = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    const parts = [];
    if (hrs)  parts.push(`${hrs}h`);
    if (mins) parts.push(`${mins}m`);
    if (secs || parts.length === 0) parts.push(`${secs}s`);
    return parts.join(' ');
}

// Format a duration in seconds as WORDS, for text a person reads in a message
// or hears spoken: "1 hour 15 minutes", "3 minutes", "45 seconds". ★ Never the
// compact form in a message — "3m" is fine on a chip and wrong read aloud
// (user decision 2026-10-20). Same parts as formatDurationHMS.
//   75   → "1 minute 15 seconds"
//   3600 → "1 hour"
//   0    → "0 seconds"
export function formatDurationWords(total_seconds) {
    const s    = Math.max(0, Math.round(Number(total_seconds) || 0));
    const hrs  = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    const word = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const parts = [];
    if (hrs)  parts.push(word(hrs,  'hour',   'hours'));
    if (mins) parts.push(word(mins, 'minute', 'minutes'));
    if (secs || parts.length === 0) parts.push(word(secs, 'second', 'seconds'));
    return parts.join(' ');
}