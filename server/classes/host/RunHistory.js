// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// RunHistory.js — the record of a job that runs outside this process
// ============================================================================
// Backup, the operating system updates, the server update and the border router
// install each keep their past runs in event_log and nowhere else: a 'started'
// row when a run is asked for (a backup writes none), then an 'ok' or 'failed'
// row when it ends. This writes those rows and reads them back; what a run's
// metadata holds, and which runs count, stay with the class that ran it.
//
// A run as it is read back:
//   { at, ok, by_hand, ...the metadata it was recorded with }
// ============================================================================

import { ORIGIN } from '../../../shared/Shared.js';

const _COLUMNS = 'timestamp, new_value, initiated_by, metadata';

function _meta(text) {
    try { return JSON.parse(text ?? '{}') ?? {}; } catch { return {}; }   // unreadable: the verdict alone
}

function _run(Row) {
    return { at: Row.timestamp, ok: Row.new_value === 'ok', by_hand: Row.initiated_by === ORIGIN.UI, ..._meta(Row.metadata) };
}

export class RunHistory {
    /**
     * @param {object} App
     * @param {string} event_type  the job's LOG_EVENT
     * @param {number} [limit]     how many finished runs recent() and add() keep
     */
    constructor(App, event_type, limit = 10) {
        this.App         = App;
        this._event_type = event_type;
        this._limit      = limit;
    }

    /** A run was asked for. unfinished() finds it until ended() records how it went. */
    started(Meta_, by_hand) {
        this._write('started', Meta_, by_hand);
    }

    /**
     * A run ended. Returns it as recent() will read it back, for the caller's
     * cache: EventLog.record defers the row, and nothing read meanwhile may see
     * the run as not having happened.
     */
    ended(ok, Meta_, by_hand) {
        this._write(ok ? 'ok' : 'failed', Meta_, by_hand);
        return { at: new Date().toISOString(), ok, by_hand, ...Meta_ };
    }

    /** `Run` put in front of `Runs_`, kept to the limit. */
    add(Run, Runs_) {
        return [Run, ...Runs_].slice(0, this._limit);
    }

    /** The finished runs, newest first. */
    async recent() {
        const Rows_ = await this.App.Database.all(
            `SELECT ${_COLUMNS} FROM event_log
              WHERE event_type = ? AND new_value IN ('ok', 'failed')
              ORDER BY timestamp DESC LIMIT ?`,
            [this._event_type, this._limit]);
        return Rows_.map(_run);
    }

    /** The newest run that worked, however long ago, or null. */
    async lastGood() {
        const Row = await this.App.Database.get(
            `SELECT ${_COLUMNS} FROM event_log
              WHERE event_type = ? AND new_value = 'ok' ORDER BY timestamp DESC LIMIT 1`,
            [this._event_type]);
        return Row ? _run(Row) : null;
    }

    /**
     * The metadata of a run asked for and never recorded as ended — the server
     * stopped in the middle of it — or null. It is one only while its 'started'
     * row is the newest.
     */
    async unfinished() {
        const Row = await this.App.Database.get(
            `SELECT ${_COLUMNS} FROM event_log
              WHERE event_type = ? ORDER BY timestamp DESC LIMIT 1`,
            [this._event_type]);
        if (Row?.new_value !== 'started') return null;
        const Meta_ = _meta(Row.metadata);
        return Meta_.requested_at ? Meta_ : null;
    }

    _write(new_value, Meta_, by_hand) {
        this.App.EventLog?.record({
            event_type:   this._event_type,
            source:       'system',
            target_cid:   null,
            new_value,
            initiated_by: by_hand ? ORIGIN.UI : ORIGIN.TIMER,
            metadata:     Meta_,
        });
    }
}

/** An Error carrying the code the client turns into words. */
export function codedError(code, message) {
    const err = new Error(message);
    err.code  = code;
    return err;
}

/** Resolves when `running` settles, however it settles; at once when nothing runs. */
export function whenSettled(running) {
    return running ? running.then(() => {}, () => {}) : Promise.resolve();
}
