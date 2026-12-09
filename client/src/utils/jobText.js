// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// jobText.js — the words for a long job's progress
// ============================================================================
// ONE text per job, read by the card that owns it AND by Home's In progress
// (cardInProgress.jsx), so the two cannot word the same moment differently.
// A job row is server/classes/monitor/Jobs.js's shape.
// ============================================================================

// An install's time left is guessed from its own pace, once it has built
// enough steps for the pace to mean something.
const _ESTIMATE_AFTER_STEPS = 20;

/**
 * Where a border router install has got to: its stage, and while building,
 * ninja's count with the time left at the pace so far.
 *
 * @param {{stage, step, steps, stage_at}} Install
 */
export function installProgress(Install, t) {
    if (Install.stage !== 'building' || !Install.steps) {
        return t(`thread.install_stage_${Install.stage ?? 'queued'}`);
    }
    const Built = t('thread.install_stage_building', { step: Install.step, steps: Install.steps });
    const elapsed_ms = Install.stage_at ? Date.now() - Date.parse(Install.stage_at) : 0;
    if (Install.step < _ESTIMATE_AFTER_STEPS || !(elapsed_ms > 0)) return Built;
    const count = Math.max(1, Math.ceil(elapsed_ms / Install.step * (Install.steps - Install.step) / 60_000));
    return `${Built} · ${t('thread.install_minutes_left', { count })}`;
}

/**
 * Where a Move all has got to: the device moving now, or that it stops once
 * that one has moved.
 *
 * @param {{done, total, current_name, stopping}} Job
 */
export function moveAllProgress(Job, t) {
    return Job.stopping
        ? t('thread.move_all_stopping', { name: Job.current_name ?? '' })
        : t('thread.move_all_progress', { current: Job.done + 1, total: Job.total, name: Job.current_name ?? '' });
}

/** A job row's heading on Home. */
export function jobTitle(Row, t) {
    switch (Row.kind) {
        case 'border_router_install': return t('jobs.border_router_install');
        case 'move_all':              return t('jobs.move_all', { network: Row.network ?? '' });
        case 'backup':                return t('jobs.backup');
        case 'os_update':             return t('jobs.os_update');
        case 'firmware':              return t('jobs.firmware', { name: Row.name ?? '' });
        default:                      return Row.kind;
    }
}

/** A job row's progress line on Home: the same words its own card uses. */
export function jobProgress(Row, t) {
    switch (Row.kind) {
        case 'border_router_install': return installProgress(Row, t);
        case 'move_all':              return moveAllProgress(Row, t);
        case 'backup':                return Row.stage ? t(`serverconfig.backup_stage_${Row.stage}`) : '';
        case 'os_update':             return t('serverconfig.os_updates_running');
        case 'firmware':              return Row.progress != null && Row.state === 'downloading'
                                          ? `${t(`firmware.state_${Row.state}`)} ${Row.progress}%`
                                          : t(`firmware.state_${Row.state}`);
        default:                      return '';
    }
}
