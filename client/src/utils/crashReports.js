// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// crashReports.js
// ============================================================================
// A client crash reaches the SERVER's log, where a bug report can find it. On a
// phone the browser console is the only other record, and nobody opens it.
//
// ★ QUEUED, THEN SENT. The crash screen sits outside the app (main.jsx), so by
// the time it catches a crash the app — and its socket — is already gone. Every
// report is therefore written to web storage first and sent once the app is
// connected and signed in again, which is what Reload on the crash screen gives.
// A crash while offline arrives the same way, later.
//
// Three sources, one queue: the crash screen, a widget's FallbackBoundary, and
// errors React never sees (an event handler or a promise nobody caught), which
// are the larger share of client bugs. Only errors from THIS app's own scripts
// count — a browser extension's errors are not ours to report.
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';
import { loadList, saveList } from './localPrefs.js';
import { isChunkLoadError } from './chunkRecovery.js';

const _QUEUE_KEY   = 'auto_crash_reports';
const _QUEUE_MAX   = 10;            // a crash loop must not fill web storage
const _QUEUED      = 'crash-report-queued';

/**
 * Record a crash for the server. Never throws: it runs when something is
 * already broken.
 *
 * @param {string} kind              - 'crash' | 'widget' | 'error' | 'rejection'
 * @param {*}      error
 * @param {object} [Extra_]          - { component_stack, label }
 */
export function queueCrash(kind, error, Extra_ = {}) {
    try {
        // A tab that outlived a rebuild: chunkRecovery reloads it, and it is no bug.
        if (isChunkLoadError(error)) return;
        const Report_ = {
            kind,
            message:         String(error?.message ?? error ?? 'Unknown error'),
            stack:           error?.stack ?? null,
            component_stack: Extra_.component_stack ?? null,
            label:           Extra_.label ?? null,
            page:            `${window.location.pathname}${window.location.hash}`,
            user_agent:      navigator.userAgent,
            at:              new Date().toISOString(),
        };
        const Queue_ = loadList(_QUEUE_KEY);
        // The same crash on every render is one report.
        if (Queue_.some(Q_ => Q_.message === Report_.message && Q_.stack === Report_.stack)) return;
        saveList(_QUEUE_KEY, [...Queue_, Report_].slice(-_QUEUE_MAX));
        window.dispatchEvent(new Event(_QUEUED));
    } catch { /* nothing more can be done */ }
}

let _flushing = false;

/**
 * Send whatever is queued. A report leaves the queue only once the server has
 * it. One flush at a time (sign-in and a new report can ask together), and it
 * re-reads the queue as it goes, so a report queued mid-flush goes too.
 */
export async function flushCrashes(send) {
    if (_flushing) return;
    _flushing = true;
    const Sent_ = new Set();
    const idOf = Q_ => `${Q_.at}|${Q_.message}`;
    try {
        for (;;) {
            const Report_ = loadList(_QUEUE_KEY).find(Q_ => !Sent_.has(idOf(Q_)));
            if (!Report_) return;
            try {
                await send(COMMANDS.SYSTEM_CLIENT_ERROR, Report_);
            } catch {
                return;   // not connected, or refused: keep the rest for next time
            }
            // Remembered as well as removed: storage that cannot be written must
            // not resend the same report for ever.
            Sent_.add(idOf(Report_));
            saveList(_QUEUE_KEY, loadList(_QUEUE_KEY).filter(Q_ => idOf(Q_) !== idOf(Report_)));
        }
    } finally {
        _flushing = false;
    }
}

/** Call `onQueued` whenever a report is queued. Returns the unsubscribe. */
export function onCrashQueued(onQueued) {
    window.addEventListener(_QUEUED, onQueued);
    return () => window.removeEventListener(_QUEUED, onQueued);
}

// An error from this app's own scripts: a module served from this origin.
function _isOurs(stack, filename) {
    const origin = window.location.origin;
    return (filename ?? '').startsWith(origin) || (stack ?? '').includes(origin);
}

/** Catch what React's boundaries cannot. Once, at startup. */
export function installCrashListeners() {
    window.addEventListener('error', Event_ => {
        if (!_isOurs(Event_.error?.stack, Event_.filename)) return;
        queueCrash('error', Event_.error ?? Event_.message);
    });
    window.addEventListener('unhandledrejection', Event_ => {
        const reason = Event_.reason;
        if (!(reason instanceof Error) || !_isOurs(reason.stack, null)) return;
        queueCrash('rejection', reason);
    });
}
