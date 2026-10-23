// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Subsystems.js
// ============================================================================
// The server's subsystems and the states each can report. Owned by
// HealthMonitor (HealthMonitor.SUBSYSTEMS is this list); shared because a
// routine's If can test a subsystem ("is Voice up?"), and both the editor that
// offers that test and the save that checks it need the same keys.
// ============================================================================

export const SUBSYSTEMS = Object.freeze([
    // ⚠ THIS ORDER IS THE ORDER ON SCREEN — the Monitor renders what arrives,
    // unsorted, so moving a row here moves an icon. The two radios lead.
    { key: 'network',       label: 'Network',   i18n: 'serverconfig.sub_network',      alerting: true,  group: 'host'     },
    { key: 'bluetooth',     label: 'Bluetooth', i18n: null,                            alerting: false, group: 'host'     },
    { key: 'database',      label: 'Database',  i18n: 'serverconfig.sub_database',     alerting: false, group: 'host'     },
    { key: 'matter',        label: 'Matter',    i18n: null,                            alerting: true,  group: 'protocol' },
    // Thread is a protocol, and this is the border router that carries it.
    // It sits with Matter because that is what it serves, and because the
    // detail behind it is delegated to Matter.js.
    { key: 'border_router', label: 'Thread',    i18n: 'serverconfig.sub_thread',       alerting: true,  group: 'protocol' },
    { key: 'yolink',        label: 'YoLink',    i18n: null,                            alerting: true,  group: 'protocol' },
    { key: 'local_audio',   label: 'Speakers',  i18n: 'serverconfig.sub_local_audio',  alerting: true,  group: 'host'     },
    // ★ STATUS-ONLY, and not because nobody cares. An alerting subsystem
    // needs a system routine pair to speak through, and the one channel that
    // cannot announce a speech outage is speech. Whether TTS is set up is a
    // standing fact a person reads when they go looking — which is what the
    // Monitor is — not news that has to interrupt them.
    { key: 'tts',           label: 'Voice',     i18n: 'serverconfig.sub_tts',          alerting: false, group: 'host'     },
    { key: 'email',         label: 'Email',     i18n: 'serverconfig.sub_email',        alerting: false, group: 'host'     },
    // A bootable copy on a removable disk (design/Backup_Design.md §7).
    // ALERTING because a backup that quietly stopped is found out on the day
    // it is needed. Its down/recovered notices are the system routines
    // backup.unreachable / backup.reachable.
    { key: 'backup',        label: 'Backup',    i18n: 'serverconfig.sub_backup',       alerting: true,  group: 'host'     },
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
export const SUBSYSTEM_STATES = Object.freeze(['up', 'degraded', 'down', 'not_configured']);

/** Is `key` one of this server's subsystems? */
export function isSubsystemKey(key) {
    return SUBSYSTEMS.some(s => s.key === key);
}

/** A subsystem's English name for a server-written sentence, or its key. */
export function subsystemLabel(key) {
    return SUBSYSTEMS.find(s => s.key === key)?.label ?? key;
}
