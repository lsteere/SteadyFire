// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PAIRING — the pairings in progress, and the ones that failed
// ============================================================================
// Mounted on App.Pairing. Every pairing command runs through run(), so a
// pairing can be seen and stopped from Home whether or not the window that
// started it is still open. Before this, closing the window left a pairing
// running with nothing anywhere to say so, and a failure answered a window
// that no longer existed (2026-11-26: a Bluetooth pairing at the edge of range
// ran 15 minutes and failed, and only the server log saw it).
//
// ★ MEMORY ONLY. A restart ends every pairing, so there is nothing to carry
// over; a failure stays listed until someone dismisses it, or the restart.
//
// ★ A SUCCESS LEAVES NO ROW. The device arriving in Newly Commissioned is its
// result, as it always was.
//
// ★ STOP NEVER PROMISES. A pairing still searching stops; one that has already
// reached the device finishes (the protocol library ignores a stop then). So
// the row says "stopping" and the outcome decides.
//
// Protocol-agnostic: an adapter is handed { signal, onSuperseded } (see
// ProtocolAdapter.commissionDiscovered) and nothing protocol-specific comes
// back but its answer.
// ============================================================================

import { EVENTS, ERRORS, LOG_EVENT, ORIGIN } from '../../../shared/Shared.js';
import { log, markReported } from '../../../shared/Utils.js';

export class Pairing {
    constructor(App) {
        this.App = App;
        this._seq = 0;
        // pairing_id -> { pairing_id, protocol, label, by, token, started_at, stopping, Abort }
        this._ACTIVE = new Map();
        // pairing_id -> { pairing_id, protocol, label, by, token, started_at, finished_at, code, message }
        this._FAILED = new Map();
    }

    /**
     * Run one pairing request, listed while it runs.
     *
     * @param {object}   Info_
     * @param {string}   Info_.protocol
     * @param {?string}  Info_.label  the device's name if known (a discovered
     *                                device's card); null for a setup code
     * @param {?object}  Info_.by     actingPerson(user)
     * @param {?string}  Info_.token  the requesting session, to answer `mine`
     * @param {Function} start        (Hooks_) => Promise — the adapter's pairing
     * @returns {Promise<object>} its result
     */
    async run({ protocol, label = null, by = null, token = null }, start) {
        const pairing_id = String(++this._seq);
        const Row = {
            pairing_id, protocol, label, by, token,
            started_at: Date.now(),
            stopping:   false,
            superseded: false,
            Abort:      new AbortController(),
        };
        this._ACTIVE.set(pairing_id, Row);
        this._changed();

        const Hooks_ = {
            signal: Row.Abort.signal,
            // A newer request for the same device took this one's place: it is
            // listed once, as that one. This request's caller still gets the
            // answer — the adapter hands it the newer one's.
            onSuperseded: () => {
                Row.superseded = true;
                this._ACTIVE.delete(pairing_id);
                this._changed();
            },
        };

        try {
            return await start(Hooks_);
        } catch (error) {
            if (Row.superseded) throw error;   // the newer request reports its own end
            const outcome = Row.stopping ? 'stopped'
                : error?.code === ERRORS.COMMISSION_UNFINISHED ? 'unfinished' : 'failed';
            this._record(Row, outcome, error);
            if (outcome === 'stopped') {
                log(this.App, 'INFO', 'Pairing', `Pairing ${this._name(Row)} stopped`);
                const stopped = new Error('Pairing stopped');
                stopped.code = ERRORS.PAIRING_STOPPED;
                throw markReported(stopped);
            }
            log(this.App, 'WARN', 'Pairing', `Pairing ${this._name(Row)} ${outcome}: ${error?.message}`);
            this._FAILED.set(pairing_id, {
                pairing_id, protocol, label, by, token,
                started_at:  Row.started_at,
                finished_at: Date.now(),
                code:        error?.code ?? null,
                message:     error?.message ?? null,
            });
            throw markReported(error);
        } finally {
            if (this._ACTIVE.delete(pairing_id)) this._changed();
        }
    }

    /**
     * Ask a running pairing to stop. Its outcome still decides: one that had
     * already reached the device finishes.
     *
     * @returns {{stopping: boolean}} false when no such pairing is running
     */
    stop(pairing_id) {
        const Row = this._ACTIVE.get(String(pairing_id));
        if (!Row) return { stopping: false };
        if (!Row.stopping) {
            Row.stopping = true;
            const reason = new Error('Pairing stopped');
            reason.code = ERRORS.PAIRING_STOPPED;
            Row.Abort.abort(reason);
            this._changed();
        }
        return { stopping: true };
    }

    /** Clear a failure row. @returns {{dismissed: boolean}} */
    dismiss(pairing_id) {
        const dismissed = this._FAILED.delete(String(pairing_id));
        if (dismissed) this._changed();
        return { dismissed };
    }

    /**
     * What Home lists. `mine` says the row came from the asking session, which
     * is how the pairing window finds the pairing its Stop button stops. The
     * token itself never leaves here.
     *
     * @param {?string} token
     */
    getAll(token = null) {
        const shape = (Row) => ({
            pairing_id:  Row.pairing_id,
            protocol:    Row.protocol,
            label:       Row.label,
            by:          Row.by?.name ?? null,
            started_at:  new Date(Row.started_at).toISOString(),
            mine:        !!token && Row.token === token,
        });
        return {
            active: [...this._ACTIVE.values()].map(Row => ({ ...shape(Row), stopping: Row.stopping })),
            failed: [...this._FAILED.values()].map(Row => ({
                ...shape(Row),
                finished_at: new Date(Row.finished_at).toISOString(),
                code:        Row.code,
                message:     Row.message,
            })),
        };
    }

    _name(Row) {
        return Row.label ? `"${Row.label}"` : 'by setup code';
    }

    _record(Row, outcome, error) {
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.PAIRING,
            source:       'client',
            initiated_by: ORIGIN.UI,
            target_cid:   null,
            new_value:    outcome,
            metadata: {
                protocol:    Row.protocol,
                label:       Row.label,
                code:        error?.code ?? null,
                message:     error?.message ?? null,
                duration_ms: Date.now() - Row.started_at,
                ...(Row.by ? { by: Row.by } : {}),
            },
        });
    }

    // Payload empty: pairing.getAll is gated, and a broadcast reaches every
    // signed-in socket.
    _changed() {
        this.App.broadcastEvent?.(EVENTS.PAIRING_CHANGED, {});
    }
}
