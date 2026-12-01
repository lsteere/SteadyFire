// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Subsystems.js
// ============================================================================
// The server's subsystems and the states each can report. Owned by
// HealthMonitor (it watches offeredSubsystems() of this list); shared because a
// routine's If can test a subsystem ("is Voice up?"), and both the editor that
// offers that test and the save that checks it need the same keys.
// ============================================================================

export const SUBSYSTEMS = Object.freeze([
    // ⚠ THIS ORDER IS THE ORDER ON SCREEN — the Monitor renders what arrives,
    // unsorted, so moving a row here moves an icon. Keep each group contiguous:
    // the Monitor draws a labelled row per group, in the order groups first
    // appear here.
    //
    // ★ `group` is WHO A SUBSYSTEM SERVES, never whether it uses the network —
    // nearly everything does (Email is SMTP, YoLink is a cloud), so that test
    // has no edge. 'link' is the way to the devices, 'notify' the way to a
    // PERSON, 'storage' the record, 'protocol' what is spoken over the links.
    //
    // The links. Network is this server's own LAN link (a gateway ping, over
    // either medium); Bluetooth the host radio that commissions; Thread the
    // border router that carries a mesh — a link, not a protocol, which is why
    // it left Matter's side although its detail is still delegated to MatterAdapter.js.
    { key: 'network',       label: 'Network',   i18n: 'serverconfig.sub_network',      alerting: true,  group: 'link'     },
    { key: 'bluetooth',     label: 'Bluetooth', i18n: null,                            alerting: false, group: 'link'     },
    { key: 'border_router', label: 'Thread',    i18n: 'serverconfig.sub_thread',       alerting: true,  group: 'link'     },
    // The server's link to its people when they are away (design/
    // Remote_Access_Design.md): the relay connection and the server's own
    // certificate. Alerting, because "the relay refused this server" or "the
    // certificate is not renewing" is found out the day someone needs it.
    { key: 'remote_access', label: 'Remote access', i18n: 'serverconfig.sub_remote_access', alerting: true, group: 'link' },
    { key: 'local_audio',   label: 'Speakers',  i18n: 'serverconfig.sub_local_audio',  alerting: true,  group: 'notify'   },
    // ★ STATUS-ONLY, and not because nobody cares. An alerting subsystem
    // needs a system routine pair to speak through, and the one channel that
    // cannot announce a speech outage is speech. Whether TTS is set up is a
    // standing fact a person reads when they go looking — which is what the
    // Monitor is — not news that has to interrupt them.
    { key: 'tts',           label: 'Voice',     i18n: 'serverconfig.sub_tts',          alerting: false, group: 'notify'   },
    { key: 'email',         label: 'Email',     i18n: 'serverconfig.sub_email',        alerting: false, group: 'notify'   },
    { key: 'database',      label: 'Database',  i18n: 'serverconfig.sub_database',     alerting: false, group: 'storage'  },
    // A bootable copy on a removable disk (design/Backup_Design.md §7).
    // ★ STATUS-ONLY, though a backup that quietly stopped is found out on the
    // day it is needed: Backup.js announces every failed SCHEDULED run itself,
    // through backup.unreachable / backup.reachable. A transition here would
    // say the first failure two nights late and the rest never.
    { key: 'backup',        label: 'Backup',    i18n: 'serverconfig.sub_backup',       alerting: false, group: 'storage'  },
    // The operating system's own updates (host/OsUpdates.js). ★ STATUS-ONLY
    // for Backup's reason: OsUpdates.js announces every failed scheduled run
    // itself, through os_updates.unreachable / os_updates.reachable. 'upkeep'
    // is the machine kept current — not the record (storage), not a link.
    { key: 'os_updates',    label: 'OS Updates', i18n: 'serverconfig.sub_os_updates',  alerting: false, group: 'upkeep'   },
    // The protocols LAST (user decision): the rows above are this server's own
    // plumbing, and what it speaks to the devices closes the card.
    { key: 'matter',        label: 'Matter',    i18n: null,                            alerting: true,  group: 'protocol' },
    { key: 'yolink',        label: 'YoLink',    i18n: null,                            alerting: true,  group: 'protocol' },
    // This machine's own figures (HostResources.js), judged against
    // config.health limits. ★ group 'resources' is drawn as LINES on the
    // Monitor's System card — the figure beside its word (Good / Low / Too
    // hot) — not as icons, and Home names one only while it is wrong.
    // Separate subsystems, not one: a disk filling while the box is already
    // too hot would otherwise never be announced, and the repairs differ.
    { key: 'memory',        label: 'Memory',      i18n: 'serverconfig.sub_memory',      alerting: true,  group: 'resources' },
    { key: 'disk',          label: 'Disk',        i18n: 'serverconfig.sub_disk',        alerting: true,  group: 'resources' },
    { key: 'temperature',   label: 'Temperature', i18n: 'serverconfig.sub_temperature', alerting: true,  group: 'resources' },
]);

// ⚠ `label` IS THE SERVER'S ENGLISH NAME, for sentences the server writes (a
// routine's {if_value}: "Voice is down"). `i18n` is the key the CLIENT names it
// by (labels.js subsystemName); null for a proper noun, which is never
// translated and so reads `label` on both sides. The English en.json value must
// equal `label` — test/sharedLabels.test.js holds the two copies together.

/** Every state HealthMonitor.getStatus() can report for a subsystem. */
/**
 * The subsystems THIS server has: every one but Remote access, which only the
 * house's own servers are offered (remoteAccessOffered in server/classes/Config.js).
 * One rule for the Monitor that watches them and the routine editor that offers
 * an If on one, so neither can name a subsystem the other has dropped.
 *
 * @param {boolean} remote_access_offered
 */
export function offeredSubsystems(remote_access_offered) {
    return SUBSYSTEMS.filter(({ key }) => key !== 'remote_access' || remote_access_offered);
}

export const SUBSYSTEM_STATES = Object.freeze(['up', 'degraded', 'down', 'not_configured']);

/** Is `key` one of this server's subsystems? */
export function isSubsystemKey(key) {
    return SUBSYSTEMS.some(s => s.key === key);
}

/** A subsystem's English name for a server-written sentence, or its key. */
export function subsystemLabel(key) {
    return SUBSYSTEMS.find(s => s.key === key)?.label ?? key;
}
