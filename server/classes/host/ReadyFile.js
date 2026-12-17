// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ReadyFile.js — "this server has started", and which protocols it reaches
// ============================================================================
// Written beside the PID file once initialization has completed, rewritten
// when a protocol adapter connects or loses its link, removed at shutdown.
// Mounted on App.ReadyFile.
//
// Its reader is the server update (design/Server_Update_Design.md §7), which
// judges a newly installed version by it: started, still the same process two
// minutes later, and every protocol that was connected before the update
// connected again. A version that never writes it is put back.
//
//   { "version": "0.16.1", "pid": 12345, "ready_at": "…",
//     "protocols": { "Matter": true, "YoLink": false, "Local": true } }
//
// ★★ A CONTRACT BETWEEN RELEASES. The update that reads this file is run by
// the release BEFORE this one, because a rollback is never left to the release
// being judged. Add fields; never rename or remove one, and never move the
// file. A release that broke it could not pass its check, and every update to
// it would be put back.
//
// ★ `pid` is what makes the file trustworthy. The reader compares it with the
// unit's MainPID, which comes from systemd, so a file left behind by a crash
// (shutdown never ran) can never pass for the process running now.
//
// ★ POLLED, NOT HOOKED: the adapters share no "link changed" event, and asking
// each one isConnected() every few seconds costs nothing. The file is written
// only when something in it changed, so the disk is touched once at start and
// then only on a real change.
// ============================================================================

import fs from 'fs';
import { log }      from '../../../shared/Utils.js';
import { Periodic } from '../Periodic.js';

// How often the adapters are asked. The verdict waits minutes, so a few
// seconds late is nothing.
const _POLL_SECONDS = 5;

export class ReadyFile {
    /**
     * @param {object} app
     * @param {string} file_path - <prefix>/<slug>-server.ready, beside the PID file
     */
    constructor(app, file_path) {
        this.App = app;
        this._file_path = file_path;
        this._ready_at  = null;
        // What was last written, as JSON, so an unchanged state writes nothing.
        this._written   = null;

        this._Poll = new Periodic(app, {
            name:            'Ready file',
            run:             () => this._write(),
            default_seconds: _POLL_SECONDS,
            min_seconds:     _POLL_SECONDS,
        });
    }

    /** Initialization has completed: say so now, then keep the protocols current. */
    start() {
        this._ready_at = new Date().toISOString();
        this._Poll.start({ immediate: true });
    }

    /**
     * The server is stopping: it is no longer ready. Removes only a file naming
     * this process, so a server that never got this far cannot delete the file
     * of one that did.
     */
    stop() {
        this._Poll.stop();
        try {
            const Current_ = JSON.parse(fs.readFileSync(this._file_path, 'utf8'));
            if (Current_?.pid === process.pid) fs.rmSync(this._file_path, { force: true });
        } catch (err) {
            if (err.code !== 'ENOENT') log(this.App, 'WARN', 'ReadyFile', `Could not remove ${this._file_path}: ${err.message}`);
        }
    }

    // Written whole under a temporary name, then renamed over the old one, so a
    // reader never sees half a file.
    _write() {
        const text = JSON.stringify({
            version:   this.App.version,
            pid:       process.pid,
            ready_at:  this._ready_at,
            protocols: this._protocols(),
        });
        if (text === this._written) return;

        const temp_path = `${this._file_path}.tmp-${process.pid}`;
        try {
            fs.writeFileSync(temp_path, text + '\n', 'utf8');
            fs.renameSync(temp_path, this._file_path);
            this._written = text;
        } catch (err) {
            fs.rmSync(temp_path, { force: true });
            log(this.App, 'WARN', 'ReadyFile', `Could not write ${this._file_path}: ${err.message}`);
        }
    }

    // Every adapter this server has, by its protocol name. An adapter that
    // cannot answer reads as not connected: it is not reaching its devices.
    _protocols() {
        const Protocols_ = {};
        for (const Adapter of this.App.Adapters) {
            let connected = false;
            try { connected = !!Adapter.isConnected(); } catch { /* not connected */ }
            Protocols_[Adapter.protocol] = connected;
        }
        return Protocols_;
    }
}
