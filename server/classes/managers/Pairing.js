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
// ★ STOP NEVER PROMISES. A pairing in its last moments finishes whatever is
// asked of it. So the row says "stopping" and the outcome decides.
//
// Protocol-agnostic: an adapter is handed { signal, onSuperseded } (see
// ProtocolAdapter.commissionDiscovered) and nothing protocol-specific comes
// back but its answer.
// ============================================================================

import { EVENTS, ERRORS, LOG_EVENT, CHANGE, ORIGIN } from '../../../shared/Shared.js';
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

    /** Is any pairing in progress? A server update refuses to start meanwhile: its restart would cut one short. */
    get active() {
        return this._ACTIVE.size > 0;
    }

    /**
     * What a pairing request names, checked before anything starts. The one
     * reading of it: the two pairing commands and the helper app's join all
     * come here.
     *
     * @param {object} Target_  { setup_code } — a code, scanned or typed — or
     *        { discovery_id, setup_code | setup_pin_code } — a waiting device —
     *        or { device, setup_code | setup_pin_code } — one a phone's helper app
     *        heard, as the Discovered_Device its adapter made of it
     * @returns {{protocol: ?string, label: ?string, start: Function}} the rest is pair()'s
     */
    prepare({ setup_code, discovery_id, device, setup_pin_code } = {}) {
        const refuse = (message, code = ERRORS.INVALID_REQUEST) => {
            const error = new Error(message);
            error.code = code;
            throw error;
        };
        const has_code = typeof setup_code === 'string' && setup_code !== '';
        const Secret_  = has_code ? { setup_code } : { passcode: setup_pin_code };
        if ((device !== undefined || discovery_id !== undefined) && !has_code && !Number.isInteger(setup_pin_code)) {
            refuse('A setup code or PIN is required');
        }
        if (device !== undefined) {
            const Adapter = (this.App.Adapters ?? []).find(A => A.protocol === device.protocol);
            if (!Adapter) refuse('No protocol on this server can pair that device');
            return {
                protocol: device.protocol,
                label:    device.display_name,
                start: async (Hooks_) => {
                    const result = await Adapter.commissionDiscovered(device.protocol_ref, Secret_, Hooks_);
                    this.App.Discovery?.forget(device.discovery_id);
                    return result;
                },
            };
        }
        if (discovery_id !== undefined) {
            if (!this.App.Discovery) refuse('Discovery is not available');
            const Card = this.App.Discovery.getSeen().find(d => d.discovery_id === discovery_id);
            return {
                protocol: Card?.protocol ?? null,
                label:    Card?.display_name ?? null,
                start: Hooks_ => this.App.Discovery.commissionDiscovered(discovery_id, Secret_, Hooks_),
            };
        }
        // Handed to the protocol that recognises the code's form, so no caller
        // names one. A code names no product, so it has no label.
        const Adapter = (this.App.Adapters ?? []).find(A => A.acceptsSetupCode(setup_code));
        if (!Adapter) refuse('That is not a setup code any protocol on this server can pair with', ERRORS.SETUP_CODE_UNREADABLE);
        return {
            protocol: Adapter.protocol,
            label:    null,
            start:    Hooks_ => Adapter.commissionWithCode(setup_code, Hooks_),
        };
    }

    /**
     * Pair what prepare() read, and tell every client it arrived.
     *
     * @param {object}  Prepared_
     * @param {object}  Who_  { by, token, Watch_ } as run()'s
     * @param {?object} Relay a phone lending its Bluetooth; the caller closes it
     * @returns {Promise<{node_id: *, result: object}>}
     */
    async pair({ protocol, label, start }, { by, token, Watch_ }, Relay = null) {
        const result = await this.run({ protocol, label, by, token, Watch_ },
            Hooks_ => start(Relay ? { ...Hooks_, relay: Relay } : Hooks_));
        const node_id = result.node_id;
        // The sync is NOT run here — the adapter fires node_added right after
        // pairing, which syncs through the event handler. Calling it here too
        // races that handler into a duplicate key.
        this.App.broadcastEvent(EVENTS.DEVICE_ADDED, { node_id, result });
        return { node_id, result };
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
     * @param {object}   [Info_.Watch_] for a caller that shows the pairing itself:
     *        onStarted(pairing_id), onStage(PAIRING_STAGE), and tellsFailure() —
     *        is it telling the person about a failure? Then Home need not list it.
     * @param {Function} start        (Hooks_) => Promise — the adapter's pairing
     * @returns {Promise<object>} its result
     */
    async run({ protocol, label = null, by = null, token = null, Watch_ = {} }, start) {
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
        Watch_.onStarted?.(pairing_id);

        const Hooks_ = {
            signal: Row.Abort.signal,
            onStage: stage => Watch_.onStage?.(stage),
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
            const result = await start(Hooks_);
            if (!Row.superseded) this._recordAdded(Row, result);   // else the newer request does
            return result;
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
            if (!Watch_.tellsFailure?.()) this._FAILED.set(pairing_id, {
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
     * Ask a running pairing to stop. Its outcome still decides: one that
     * is nearly done finishes.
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

    // Its node is not in the index yet, so it is named by its card.
    _recordAdded({ protocol, label, by }, result) {
        const fabric_cid = this.App.adapterFor?.(protocol)?.Fabric?.fabric_cid;
        this.App.ChangeLog?.record({
            act:  CHANGE.CREATED,
            cid:  fabric_cid && result?.node_id != null ? `${fabric_cid}.${result.node_id}` : null,
            kind: 'device',
            name: label,
            by,
        });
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
