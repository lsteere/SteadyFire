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
    { key: 'network',       alerting: true,  group: 'host'     },
    { key: 'bluetooth',     alerting: false, group: 'host'     },
    { key: 'database',      alerting: false, group: 'host'     },
    { key: 'matter',        alerting: true,  group: 'protocol' },
    // Thread is a protocol, and this is the border router that carries it.
    // It sits with Matter because that is what it serves, and because the
    // detail behind it is delegated to Matter.js.
    { key: 'border_router', alerting: true,  group: 'protocol' },
    { key: 'yolink',        alerting: true,  group: 'protocol' },
    { key: 'local_audio',   alerting: true,  group: 'host'     },
    // ★ STATUS-ONLY, and not because nobody cares. An alerting subsystem
    // needs a system routine pair to speak through, and the one channel that
    // cannot announce a speech outage is speech. Whether TTS is set up is a
    // standing fact a person reads when they go looking — which is what the
    // Monitor is — not news that has to interrupt them.
    { key: 'tts',           alerting: false, group: 'host'     },
    { key: 'email',         alerting: false, group: 'host'     },
]);

/** Every state HealthMonitor.getStatus() can report for a subsystem. */
export const SUBSYSTEM_STATES = Object.freeze(['up', 'degraded', 'down', 'not_configured']);

/** Is `key` one of this server's subsystems? */
export function isSubsystemKey(key) {
    return SUBSYSTEMS.some(s => s.key === key);
}
