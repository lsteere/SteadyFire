// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SERVER EVENTS — what happens to the server itself, in event_log
// ============================================================================
// Starting and stopping, people signing in and out, a subsystem going down, and
// a record that comes or goes with nobody here adding or removing it. What a
// PERSON changes is App.ChangeLog's; an ad-hoc timer's rows are written by
// routine/Timer.js. The shape of each row is beside its LOG_EVENT entry
// (shared/Shared.js).
//
// ★★ NEVER WHAT WAS TYPED. A refused sign-in for an email with no account says
// only that: people type a password in the wrong box.
//
// ★ A stop is written only after a start was. A server that never came up wrote
// neither, and system_log says why.
// ============================================================================

import os from 'node:os';
import { LOG_EVENT, ORIGIN } from '../../../shared/Shared.js';
import { log } from '../../../shared/Utils.js';

const _MAX_MESSAGE_LENGTH = 300;

export class ServerEvents {

    constructor(app) {
        this.App = app;
        this._previous = null;    // how the run before this one ended
        this._stop     = null;    // { reason, by, message } of a stop under way
        this._started  = false;
    }

    // ========================================================================
    // STARTING AND STOPPING
    // ========================================================================

    /**
     * Read how the last run ended. Before anything else writes to event_log, or
     * the newest row would be this run's own.
     */
    async load() {
        try {
            const Last = await this.App.Database.get(
                `SELECT new_value, metadata FROM event_log WHERE event_type = ? ORDER BY timestamp DESC LIMIT 1`,
                [LOG_EVENT.SERVER]);
            if (!Last) return;   // the first run to write one: nothing to say
            const version = JSON.parse(Last.metadata ?? '{}').version ?? null;
            if (Last.new_value === 'stopped') {
                this._previous = { ended: 'stopped', version };
                return;
            }
            // It started and never said it stopped: the power went, or it was
            // killed. The newest row is the last sign of it.
            const Newest = await this.App.Database.get(
                `SELECT timestamp FROM event_log ORDER BY timestamp DESC LIMIT 1`);
            this._previous = { ended: 'unexpectedly', version, last_event_at: Newest?.timestamp ?? null };
        } catch (error) {
            log(this.App, 'WARN', 'ServerEvents', 'Could not read how the last run ended', error);
        }
    }

    started() {
        this._started = true;
        this._record(LOG_EVENT.SERVER, 'started', {
            version:           this.App.version,
            machine_booted_at: new Date(Date.now() - os.uptime() * 1000).toISOString(),
            previous:          this._previous,
        });
    }

    /**
     * Say why the server is about to stop, before the stop itself begins. The
     * first reason stands; null takes it back (the stop was refused).
     *
     * @param {{reason: string, by?: object, message?: string}|null} Why
     */
    stopping(Why) {
        this._stop = Why === null ? null : (this._stop ?? Why);
    }

    /** With no reason given, something outside asked: systemd, or a terminal. */
    stopped() {
        if (!this._started) return;
        this._started = false;
        const { reason = 'signal', by = null, message = null } = this._stop ?? {};
        this._record(LOG_EVENT.SERVER, 'stopped', {
            version: this.App.version,
            reason,
            ...(message ? { message: String(message).slice(0, _MAX_MESSAGE_LENGTH) } : {}),
            ...(by      ? { by } : {}),
        });
    }

    // ========================================================================
    // SIGNING IN
    // ========================================================================

    /**
     * @param {'signed_in'|'signed_out'|'refused'} outcome
     * @param {object}  About
     * @param {string}  [About.method]  'password' | 'link' | 'handoff' | 'setup_code' | 'own_password'
     * @param {string}  [About.why]     refused only: what was wrong
     * @param {object}  [About.person]  actingPerson() of the account, when one is known
     * @param {object}  [About.connection]
     * @param {number}  [About.locked_minutes] refused only: this one began a lockout
     */
    signIn(outcome, { method = null, why = null, person = null, connection = null, locked_minutes = 0 } = {}) {
        this.App.EventLog?.record({
            event_type:   LOG_EVENT.SIGN_IN,
            source:       'client',
            initiated_by: ORIGIN.UI,
            target_cid:   person?.user_id ?? null,
            new_value:    outcome,
            ip_address:   connection?.address ?? null,
            metadata: {
                ...(method ? { method } : {}),
                ...(why    ? { why }    : {}),
                ...(connection?.via_tunnel === true ? { remote: true } : {}),
                ...(locked_minutes > 0 ? { locked_minutes } : {}),
                // Refused, nobody has shown they are that person.
                ...(person ? (outcome === 'refused' ? { account: person.name } : { by: person }) : {}),
            },
        });
    }

    // ========================================================================
    // WHAT CHANGES BY ITSELF
    // ========================================================================

    /** A subsystem confirmed down or back (HealthMonitor). */
    subsystem(name, phase, message = null) {
        this._record(LOG_EVENT.SUBSYSTEM, phase, { subsystem: name, ...(message ? { message } : {}) });
    }

    /**
     * A record came or went with nobody here adding or removing it.
     *
     * @param {'appeared'|'missing'} what
     */
    presence(what, cid, name) {
        this._record(LOG_EVENT.PRESENCE, what, { name }, cid);
    }

    _record(event_type, new_value, metadata, target_cid = null) {
        this.App.EventLog?.record({
            event_type, new_value, metadata, target_cid,
            source:       'system',
            initiated_by: ORIGIN.TIMER,
        });
    }
}
