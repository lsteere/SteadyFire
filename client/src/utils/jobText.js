// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// jobText.js — the words for a long job's progress
// ============================================================================
// ONE text per job, read by the card that owns it AND by Home's In progress
// (cardInProgress.jsx), so the two cannot word the same moment differently.
// A job row is server/classes/monitor/Jobs.js's shape.
// ============================================================================

/**
 * Where a border router install or update has got to: its stage.
 *
 * @param {{stage}} Install
 */
export function installProgress(Install, t) {
    return t(`thread.install_stage_${Install.stage ?? 'queued'}`);
}

// A server update's runner (deploy/server-update.sh) records a phase for each
// thing it does; a person is shown these steps (design/Server_Update_Design.md
// §13.1), in the order a run takes them. going_back stands in for
// checking_new when the new version did not work.
export const SERVER_UPDATE_STEPS = Object.freeze([
    'downloading', 'preparing', 'checking_database', 'restarting', 'checking_new', 'done',
]);

const _SERVER_UPDATE_STEP_OF_PHASE = Object.freeze({
    checking:          'downloading',
    downloading:       'downloading',
    installing:        'preparing',
    checking_database: 'checking_database',
    stopping:          'restarting',
    saving:            'restarting',
    configuring:       'restarting',
    starting:          'restarting',
    verifying:         'checking_new',
    rolling_back:      'going_back',
});

/** The step a runner phase belongs to, or null for one it does not name (ended, or unknown). */
export function serverUpdateStep(phase) {
    return _SERVER_UPDATE_STEP_OF_PHASE[phase] ?? null;
}

/** Where a server update has got to, in words ("Checking the new version"), or ''. */
export function serverUpdateProgress(phase, t) {
    const step = serverUpdateStep(phase);
    return step ? t(`serverupdate.step_${step}`) : '';
}

/** A job row's heading on Home. */
export function jobTitle(Row, t) {
    switch (Row.kind) {
        case 'border_router_install': return t(Row.mode === 'update' ? 'jobs.border_router_update' : 'jobs.border_router_install');
        case 'backup':                return t('jobs.backup');
        case 'os_update':             return t('jobs.os_update');
        case 'server_update':         return t('jobs.server_update');
        case 'firmware':              return t('jobs.firmware', { name: Row.name ?? '' });
        default:                      return Row.kind;
    }
}

/** A job row's progress line on Home: the same words its own card uses. */
export function jobProgress(Row, t) {
    switch (Row.kind) {
        case 'border_router_install': return installProgress(Row, t);
        case 'backup':                return Row.stage ? t(`serverconfig.backup_stage_${Row.stage}`) : '';
        case 'os_update':             return t('serverconfig.os_updates_running');
        case 'server_update':         return serverUpdateProgress(Row.phase, t);
        case 'firmware':              return Row.progress != null && Row.state === 'downloading'
                                          ? `${t(`firmware.state_${Row.state}`)} ${Row.progress}%`
                                          : t(`firmware.state_${Row.state}`);
        default:                      return '';
    }
}
