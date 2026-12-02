// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// REMOTE ACCESS — this server, reachable at <house>.home.steadyfire.net
// ============================================================================
// App.Remote. design/Remote_Access_Design.md §4. The server dials OUT to the
// relay (D6) and keeps:
//   · one CONTROL connection (hello → welcome, ping/pong, need, rotate, …)
//   · a warm POOL of idle data connections the relay hands visitors to (D22)
// A visitor arrives on a pooled connection as `assign`, a PROXY v2 header (the
// visitor's real address) and then the visitor's own bytes:
//   · kind 'tls'  → TLS is ended HERE, with the server's own certificate, and the
//                   decrypted socket goes to the same request handler and
//                   WebSocket hub as LAN port 8443 (PwaServer.tunnelServer).
//                   The relay never sees inside (D2).
//   · kind 'http' → a Let's Encrypt challenge on :80; answered only for tokens
//                   this server has outstanding, 404 for anything else.
//
// ★★ THE CERTIFICATE IS ORDERED ONLY ONCE THE SERVER'S CAA RECORD NAMES ITS OWN
// ACME ACCOUNT (D17). Until then `home.steadyfire.net`'s deny-all would refuse
// it anyway, and the card shows the exact record to add. The account key lives
// in remote_access/ beside config.json and is PERMANENT: the CAA record pins it,
// so it survives Remove and is in every bootable backup.
//
// ★★ A NAME FROM THE RELAY IS ACCEPTED ONLY UNDER THE RELAY'S OWN DOMAIN, and a
// rename waits for the admin (D19). `hostname()` is the ONE answer to "what is
// this server's remote name" — SocketHub's origin check and getPublicUrl read it.
//
// ★ Being displaced (D20) means a second server holds this server's credential.
// The server reconnects once, replaces the credential and raises the alarm; if
// the other party replaced it first, it stops and says to get a new code.
// ============================================================================

import fs     from 'node:fs';
import tls    from 'node:tls';
import http   from 'node:http';
import path   from 'node:path';
import crypto from 'node:crypto';
import dns    from 'node:dns/promises';
import { log } from '../../../../shared/Utils.js';
import { NAME as BRAND_NAME } from '../../../../shared/Brand.js';
import { installRoot } from '../../Config.js';
import {
    PROTOCOL_VERSION, MESSAGE, ASSIGN_KIND, ERROR_CODE,
    encodeMessage, parseMessage, splitLine, LineFramer, decodeProxyV2, houseHostname, boundedLimits,
} from './Protocol.js';
import {
    Acme, AcmeError, LETS_ENCRYPT, generateKey, certificateId, certificateExpiry,
} from './Acme.js';

export const REMOTE_STATE = Object.freeze({
    OFF:        'off',          // not registered
    STOPPED:    'stopped',      // registered, switched off by the admin
    CONNECTING: 'connecting',
    CONNECTED:  'connected',
    BACKOFF:    'backoff',      // lost; trying again
    REFUSED:    'refused',      // the relay said no; no retry until the admin acts
});

const _LABEL            = 'RemoteAccess';
const _DEFAULT_RELAY    = 'relay.steadyfire.net';
const _CHALLENGE_PREFIX = '/.well-known/acme-challenge/';
const _BACKOFF_MAX_MS   = 60_000;   // §4.2
const _STABLE_MS        = 60_000;   // a connection that held this long resets the backoff
const _POOL_REFUSED_MS  = 5_000;    // a pooled connection cut sooner than this was refused
const _REPLY_TIMEOUT_MS = 15_000;
const _DAY_MS           = 86400_000;
const _CERT_RETRY_MS    = 3600_000; // failed validations are rate-limited: never sooner
const _EXPIRY_WARN_DAYS = [14, 7, 2];   // §4.3 item 12
const _CAA_RECHECK_MS   = 10 * 60_000;  // while the CAA record is not in place yet
const _RELAY_TEXT_CHARS = 300;      // how much of the relay's own words reaches the log or a page
const _DISPLACED_AGAIN_MS = 60_000; // displaced twice inside this: the ordinary backoff, not at once

// ★★ HOW MANY VISITORS THAT HAVE NOT SIGNED IN MAY BE OPEN AT ONCE. The relay
// carries a fixed number of streams per house (64), and a visitor needs no
// password to hold one, so without this a few strangers could hold them all and
// keep the family out. Over it the OLDEST is closed, never the new one refused:
// the app signs in within a second or two of connecting and then no longer
// counts. Half the relay's number, so there is always room behind it.
const _MAX_UNSIGNED_VISITORS = 32;

const _sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export class RemoteAccess {
    constructor(app) {
        this.App = app;

        this._dir    = path.join(installRoot(), 'remote_access');
        this._state  = REMOTE_STATE.OFF;
        this._reason = null;            // why it is not connected, in a sentence

        this._control   = null;
        this._session   = null;
        this._limits    = boundedLimits(null);
        this._idle      = new Set();    // pooled data connections not yet assigned
        this._visitors  = new Set();    // open visitor sockets, oldest first
        this._dialing   = 0;            // data connections being dialled now
        this._pool_fails   = 0;         // refused data connections in a row (_refillLater)
        this._refill_timer = null;
        this._connected_at = 0;
        this._last_heard   = 0;
        this._backoff_ms   = 0;
        this._not_before   = 0;         // the relay asked us to wait (rate_limited) until then
        this._timers       = new Set();
        this._displaced    = false;     // reconnecting after `displaced`: rotate once in
        this._displaced_at = 0;         // when it was last displaced
        this._at_once      = false;     // reconnect without the backoff (first displacement)
        this._waiting      = null;      // { type, resolve, reject } for rotate/release replies
        this._announced    = null;      // a full name the relay gave that the admin has not accepted

        this._acme           = null;
        this._secure_context = null;
        this._cert_pem       = null;
        this._cert_directory = null;    // the ACME directory that issued it (house.directory)
        this._cert_error     = null;
        this._caa            = { state: 'unknown', checked_at: null };
        this._challenges     = new Map();   // token → key authorization
        this._renewal        = null;
        this._renew_at       = null;
        this._checking       = false;
        this._check_again    = false;
        this._caa_recheck    = null;
        this._warned_days    = new Set();

        this._tunnel    = null;   // http.Server from PwaServer: the app, for decrypted visitors
        this._responder = http.createServer((req, res) => this._answerChallenge(req, res));
    }

    // ======================================================================
    // What the rest of the server reads
    // ======================================================================

    get _settings() { return this.App.config.remote_access ?? {}; }

    _relayHost() { return String(this._settings.relay_url || _DEFAULT_RELAY).trim().toLowerCase(); }

    /** True once a code has been redeemed (a credential is held). */
    isRegistered() { return Boolean(this._settings.credential && this._settings.accepted_name); }

    /**
     * The server's remote hostname, or null when remote access is off.
     * ★ The ONE source (§4.3 item 7): SocketHub's origin check and getPublicUrl.
     */
    hostname() {
        return this.isRegistered() ? this._settings.accepted_name : null;
    }

    /** `https://<hostname>` while registered, else null (getPublicUrl, §4.3 item 8). */
    publicUrl() {
        const name = this.hostname();
        return name ? `https://${name}` : null;
    }

    /**
     * The address a phone can open: registered, switched on, holding a
     * certificate; else null. Every signed-in client is told it
     * (siteSettings → `remote_url`), which is what shows the handoff banner.
     */
    servingUrl() {
        return this._settings.enabled !== false && this._cert_pem ? this.publicUrl() : null;
    }

    /** servingUrl() while the relay is connected: a handoff would land now. */
    isServing() {
        return this._state === REMOTE_STATE.CONNECTED && this.servingUrl() !== null;
    }

    /** The CAA record the server needs (D17), or null before the account exists. */
    caaRecord() {
        const account = this._settings.acme_account;
        return account ? `0 issue "letsencrypt.org; accounturi=${account}; validationmethods=http-01"` : null;
    }

    status() {
        const cert = this._cert_pem ? {
            expires_at: certificateExpiry(this._cert_pem).toISOString(),
            staging:    this._cert_directory !== LETS_ENCRYPT.PRODUCTION,
        } : null;
        return {
            state:          this._state,
            reason:         this._reason,
            registered:     this.isRegistered(),
            enabled:        this._settings.enabled !== false,
            hostname:       this.hostname(),
            pending_name:   this._announced,
            relay:          this._relayHost(),
            connected_since: this._state === REMOTE_STATE.CONNECTED ? new Date(this._connected_at).toISOString() : null,
            pool:           this._idle.size,
            certificate:    cert,
            certificate_error: this._cert_error,
            renews_at:      this._renew_at ? this._renew_at.toISOString() : null,
            caa:            { ...this._caa, record: this.caaRecord(), name: this.hostname() },
        };
    }

    /**
     * The `remote_access` subsystem's probe (HealthMonitor). Runs nothing.
     *   null  = not configured (off, or switched off by the admin)
     *   true  = connected; gaps make it read degraded
     *   false = not connected
     */
    health() {
        if (!this.isRegistered() || this._settings.enabled === false) return { reachable: null, gaps: [] };
        const gaps = [];
        if (this._caa.state === 'missing' || this._caa.state === 'wrong') gaps.push('remote_caa');
        if (this._cert_error) gaps.push('remote_certificate');
        if (this._announced) gaps.push('remote_rename');
        return { reachable: this._state === REMOTE_STATE.CONNECTED, gaps };
    }

    // ======================================================================
    // Lifecycle
    // ======================================================================

    /** At boot, after the PwaServer is up (§4.2 Restart). */
    async start() {
        this._tunnel = this.App.Pwa.tunnelServer();
        this._loadCertificate();
        if (!this.isRegistered()) return;

        this._acme = this._newAcme();
        await this._ensureAccount();
        if (this._settings.enabled === false) {
            this._setState(REMOTE_STATE.STOPPED, null);
        } else {
            this._connect();
        }
        this._every(_DAY_MS, () => this._certificateCheck());
        this._certificateCheck();
    }

    async stop() {
        this._closeAll();
        for (const timer of this._timers) clearTimeout(timer);
        this._timers.clear();
        clearTimeout(this._renewal);
    }

    // ======================================================================
    // Admin actions (command/Remote.js)
    // ======================================================================

    /**
     * Swaps a one-time code for this server's registration, then connects.
     * Creates the ACME account if this server has none yet; an existing one is
     * kept, so a re-issued code keeps the server's CAA record valid.
     */
    async redeem(code) {
        if (this.isRegistered()) throw new Error('This server already has remote access. Remove it first to use a new code.');
        const trimmed = String(code ?? '').trim();
        if (!trimmed) throw new Error('Paste the code from the relay.');

        const relay = this._relayHost();
        const socket = await this._dial();
        let reply;
        try {
            const lines = this._readLines(socket);
            socket.write(encodeMessage(MESSAGE.REDEEM, { code: trimmed, version: PROTOCOL_VERSION }));
            reply = await lines.next();
        } finally {
            socket.destroy();
        }

        if (reply?.type === MESSAGE.ERROR) throw new Error(reply.text.slice(0, _RELAY_TEXT_CHARS));
        if (reply?.type !== MESSAGE.REDEEMED) throw new Error('The relay did not answer. Try again in a minute.');
        const full = houseHostname(reply, relay);
        if (!full) throw new Error(`The relay offered "${reply.house_name}.${reply.domain}", which is not under ${relay}'s own domain. Refused.`);

        this._acme = this._newAcme();
        const acme_account = await this._acme.ensureAccount();

        await this.App.Config.write({
            remote_access: {
                credential:    reply.credential,
                house_name:    reply.house_name,
                domain:        reply.domain,
                accepted_name: full,
                acme_account,
                enabled:       true,
            },
        }, { keep_running: true });
        log(this.App, 'INFO', _LABEL, `Registered as ${full}`);

        this._reason = null;
        this._connect();
        this._every(_DAY_MS, () => this._certificateCheck());
        this._certificateCheck();
        return this.status();
    }

    async connect() {
        if (!this.isRegistered()) throw new Error('Remote access is not set up.');
        await this.App.Config.write({ remote_access: { enabled: true } }, { keep_running: true });
        this._backoff_ms = 0;
        this._reason = null;
        this._connect();
        return this.status();
    }

    async disconnect() {
        if (!this.isRegistered()) throw new Error('Remote access is not set up.');
        await this.App.Config.write({ remote_access: { enabled: false } }, { keep_running: true });
        this._closeAll();
        this._setState(REMOTE_STATE.STOPPED, null);
        return this.status();
    }

    /** A new credential; the old one dies at once on the relay (D20). */
    async rotate() {
        if (this._state !== REMOTE_STATE.CONNECTED) throw new Error('Connect first: the relay replaces the credential over the live connection.');
        const reply = await this._request(MESSAGE.ROTATE, MESSAGE.ROTATED);
        await this.App.Config.write({ remote_access: { credential: reply.credential } }, { keep_running: true });
        log(this.App, 'INFO', _LABEL, 'Credential replaced');
        return this.status();
    }

    /** Takes the name the relay announced (D19). The new name needs its own CAA record and certificate. */
    async acceptName() {
        if (!this._announced) throw new Error('There is no new address to accept.');
        const accepted = this._announced;
        await this.App.Config.write({ remote_access: { accepted_name: accepted } }, { keep_running: true });
        this._announced = null;
        log(this.App, 'INFO', _LABEL, `Accepted the new address ${accepted}`);
        this._certificateCheck();
        return this.status();
    }

    /**
     * Gives the server up: released on the relay when it can be reached, then the
     * credential and the server certificate are deleted here. The ACME account
     * key stays (it is permanent, and a new code can reuse it).
     */
    async remove() {
        if (!this.isRegistered()) return this.status();
        if (this._state === REMOTE_STATE.CONNECTED) {
            try {
                await this._request(MESSAGE.RELEASE, MESSAGE.RELEASED);
            } catch (err) {
                log(this.App, 'WARN', _LABEL, `The relay did not confirm the release (${err.message}); removing here anyway`);
            }
        }
        this._closeAll();
        clearTimeout(this._renewal);

        await this.App.Config.writeEnv('REMOTE_ACCESS_CREDENTIAL', '');
        delete this.App.config.remote_access.credential;
        await this.App.Config.write({
            remote_access: { house_name: null, domain: null, accepted_name: null, enabled: false },
        }, { keep_running: true });

        for (const file of ['house.key', 'house.crt', 'house.directory']) fs.rmSync(this._file(file), { force: true });
        this._cert_pem = null;
        this._cert_directory = null;
        this._secure_context = null;
        this._cert_error = null;
        this._announced = null;
        this._caa = { state: 'unknown', checked_at: null };
        this._setState(REMOTE_STATE.OFF, null);
        log(this.App, 'INFO', _LABEL, 'Remote access removed');
        return this.status();
    }

    // ======================================================================
    // The control connection (§4.2)
    // ======================================================================

    _setState(state, reason) {
        this._state  = state;
        this._reason = reason;
    }

    /** One TLS connection to the relay, its own certificate checked against the system's CAs. */
    _dial() {
        const host = this._relayHost();
        const [name, port] = host.split(':');
        return new Promise((resolve, reject) => {
            const socket = tls.connect({ host: name, port: Number(port) || 443, servername: name, minVersion: 'TLSv1.2' });
            const fail = (err) => { socket.destroy(); reject(new Error(`Cannot reach ${name}: ${err.code ?? err.message}`)); };
            socket.setTimeout(_REPLY_TIMEOUT_MS, () => fail(new Error('timed out')));
            socket.once('error', fail);
            socket.once('secureConnect', () => {
                socket.off('error', fail);
                socket.setTimeout(0);
                socket.setKeepAlive(true, 30_000);
                socket.on('error', () => socket.destroy());
                resolve(socket);
            });
        });
    }

    /** Line reader for a short exchange (redeem). */
    _readLines(socket) {
        const framer = new LineFramer();
        const queue = [];
        const waiters = [];
        socket.on('data', (chunk) => {
            const { lines, error } = framer.push(chunk);
            if (error) return socket.destroy();
            for (const line of lines) {
                const parsed = parseMessage(line);
                const message = parsed.ok ? parsed.message : null;
                const waiter = waiters.shift();
                if (waiter) waiter(message); else queue.push(message);
            }
        });
        socket.on('close', () => { for (const w of waiters.splice(0)) w(null); });
        return {
            next: () => queue.length ? Promise.resolve(queue.shift()) : new Promise(resolve => {
                waiters.push(resolve);
                this._after(_REPLY_TIMEOUT_MS, () => resolve(null));
            }),
        };
    }

    async _connect() {
        if (!this.isRegistered() || this._settings.enabled === false) return;
        if (this._control || this._state === REMOTE_STATE.CONNECTING) return;
        this._setState(REMOTE_STATE.CONNECTING, null);

        let socket;
        try {
            socket = await this._dial();
        } catch (err) {
            return this._retry(err.message);
        }
        if (this._settings.enabled === false || !this.isRegistered()) return socket.destroy();

        this._control = socket;
        this._last_heard = Date.now();
        const framer = new LineFramer();
        socket.on('data', (chunk) => {
            const { lines, error } = framer.push(chunk);
            if (error) return socket.destroy();
            for (const line of lines) {
                // Closed by the line before it: one packet can carry hundreds.
                if (this._control !== socket || socket.destroyed) return;
                this._onControlLine(line);
            }
        });
        socket.on('close', () => this._onControlClosed(socket));

        socket.write(encodeMessage(MESSAGE.HELLO, {
            credential:   this._settings.credential,
            version:      PROTOCOL_VERSION,
            acme_account: this._settings.acme_account ?? '',
        }));
    }

    _onControlLine(line) {
        this._last_heard = Date.now();
        const parsed = parseMessage(line);
        if (!parsed.ok) return;
        const message = parsed.message;

        switch (message.type) {
            case MESSAGE.WELCOME:
                // One per connection: each writes config.json and starts a heartbeat watch.
                if (this._session) return;
                return this._onWelcome(message).catch(err => log(this.App, 'ERROR', _LABEL, `After connecting: ${err.message}`));
            case MESSAGE.PING:       return this._send(MESSAGE.PONG);
            case MESSAGE.NEED:       return this._dialData();
            case MESSAGE.GOING_AWAY: return this._onGoingAway();
            case MESSAGE.ERROR:      return this._onError(message);
            case MESSAGE.ROTATED:
            case MESSAGE.RELEASED:
                if (this._waiting?.type === message.type) {
                    const { resolve } = this._waiting;
                    this._waiting = null;
                    resolve(message);
                }
                return;
            default:
                return;
        }
    }

    async _onWelcome(welcome) {
        const relay = this._relayHost();
        const full = houseHostname(welcome, relay);
        if (!full) {
            // D19: a relay naming this server outside its own domain is not trusted with it.
            log(this.App, 'ERROR', _LABEL, `The relay named this server "${welcome.house_name}.${welcome.domain}", outside ${relay}'s domain; disconnecting`);
            this._setState(REMOTE_STATE.REFUSED, `The relay gave an address outside its own domain. Nothing was changed.`);
            return this._closeAll();
        }

        this._session = welcome.session;
        this._limits  = boundedLimits(welcome.limits);
        this._connected_at = Date.now();
        this._setState(REMOTE_STATE.CONNECTED, null);

        if (full !== this._settings.accepted_name) {
            if (full !== this._announced) log(this.App, 'WARN', _LABEL, `The relay announced a new address, ${full}; waiting for an admin to accept it`);
            this._announced = full;
        } else {
            this._announced = null;
        }
        if (welcome.house_name !== this._settings.house_name || welcome.domain !== this._settings.domain) {
            await this.App.Config.write({ remote_access: { house_name: welcome.house_name, domain: welcome.domain } }, { keep_running: true });
        }

        this._pool_fails = 0;
        for (let i = this._idle.size; i < this._limits.pool_size; i++) this._dialData();
        this._watchHeartbeat();
        log(this.App, 'INFO', _LABEL, `Connected to ${relay} as ${full}`);
        // A certificate can only be ordered while connected: the challenge comes through the tunnel.
        this._certificateCheck();

        if (this._displaced) {
            this._displaced = false;
            try {
                await this.rotate();
                this._alarm('remote_access.displaced', 'Another server connected to the relay as this one. Its credential has been replaced, so it can no longer connect.');
            } catch (err) {
                log(this.App, 'ERROR', _LABEL, `Could not replace the credential after being displaced: ${err.message}`);
            }
        }
    }

    _onError({ code, text }) {
        log(this.App, 'WARN', _LABEL, `Relay: ${code.slice(0, 40)} — ${text.slice(0, _RELAY_TEXT_CHARS)}`);
        // The relay always closes after an error, so this side does too: one
        // that kept sending them would write a log line for each.
        this._control?.destroy();
        switch (code) {
            case ERROR_CODE.DISPLACED:
                // D20: reconnect once, at once, and take the server back.
                // Displaced again soon after is not that: it takes the backoff.
                this._displaced = true;
                this._at_once = Date.now() - this._displaced_at > _DISPLACED_AGAIN_MS;
                this._displaced_at = Date.now();
                return;
            case ERROR_CODE.BAD_CREDENTIAL: {
                // After `displaced`, a refused credential means the other party replaced it first (D20).
                const lost = this._displaced;
                this._displaced = false;
                this._closeAll();
                if (lost) this._alarm('remote_access.displaced', 'Another server took over this server\'s place at the relay and replaced its credential. Remove remote access here and enter a new code from the relay operator.');
                return this._setState(REMOTE_STATE.REFUSED, lost
                    ? 'Another server took over this server\'s place and replaced its credential. Remove remote access, then enter a new code from the relay operator.'
                    : 'The relay no longer accepts this server. Remove remote access, then enter a new code from the relay operator.');
            }
            case ERROR_CODE.SUSPENDED:
                this._closeAll();
                return this._setState(REMOTE_STATE.REFUSED, 'Remote access for this server is suspended at the relay.');
            case ERROR_CODE.VERSION:
                this._closeAll();
                return this._setState(REMOTE_STATE.REFUSED, 'The relay needs a newer version of this server. Update it, then connect again.');
            case ERROR_CODE.RATE_LIMITED:
                this._not_before = Date.now() + 15 * 60_000;   // the relay's window
                return;
            default:
                return;
        }
    }

    _onGoingAway() {
        // A relay restart: reconnect soon, without the backoff (D22).
        this._closeAll();
        this._setState(REMOTE_STATE.BACKOFF, 'The relay is restarting.');
        this._after(Math.random() * 5000, () => this._connect());
    }

    _onControlClosed(socket) {
        if (this._control !== socket) return;
        this._control = null;
        this._session = null;
        for (const data of this._idle) data.destroy();
        this._idle.clear();
        this._waiting?.reject(new Error('the relay connection closed'));
        this._waiting = null;
        if (this._state === REMOTE_STATE.REFUSED || this._state === REMOTE_STATE.STOPPED || this._state === REMOTE_STATE.OFF) return;
        if (this._state === REMOTE_STATE.BACKOFF) return;   // going_away already scheduled the reconnect
        this._retry(this._displaced ? 'Displaced by another connection; taking the server back.' : 'Lost the connection to the relay.');
    }

    /**
     * Reconnect after a backoff: 1 s doubling to 60 s, with jitter (§4.2). It
     * resets once a connection has held for a minute (_watchHeartbeat). After
     * `displaced` it is at once; after `rate_limited`, not before the relay's
     * window ends.
     */
    _retry(reason) {
        this._control?.destroy();
        this._control = null;
        this._setState(REMOTE_STATE.BACKOFF, reason);

        let wait = 0;
        const at_once = this._at_once;
        this._at_once = false;
        if (!at_once) {
            this._backoff_ms = Math.min(Math.max(this._backoff_ms * 2, 1000), _BACKOFF_MAX_MS);
            wait = this._backoff_ms / 2 + Math.random() * this._backoff_ms / 2;
        }
        wait = Math.max(wait, this._not_before - Date.now());
        // Every attempt that fails says why and how long until the next: a
        // silent backoff is how a reconnect that took a minute hid its cause.
        log(this.App, 'INFO', _LABEL, `${reason} Trying again in ${Math.round(wait / 1000)} s.`);
        this._after(wait, () => this._connect());
    }

    _watchHeartbeat() {
        const dead_ms = this._limits.heartbeat_seconds * this._limits.missed_heartbeats * 1000;
        const check = () => {
            if (this._state !== REMOTE_STATE.CONNECTED || !this._control) return;
            if (Date.now() - this._last_heard > dead_ms) {
                log(this.App, 'WARN', _LABEL, 'No heartbeat from the relay; reconnecting');
                this._control.destroy();   // → _onControlClosed → _retry
                return;
            }
            if (Date.now() - this._connected_at > _STABLE_MS) this._backoff_ms = 0;
            this._after(this._limits.heartbeat_seconds * 1000, check);
        };
        this._after(this._limits.heartbeat_seconds * 1000, check);
    }

    _send(type, fields = {}) {
        if (this._control?.writable) this._control.write(encodeMessage(type, fields));
    }

    /** Sends `type` and waits for the relay's `reply_type`. */
    _request(type, reply_type) {
        if (this._waiting) return Promise.reject(new Error('Another request to the relay is in progress.'));
        return new Promise((resolve, reject) => {
            this._waiting = { type: reply_type, resolve, reject };
            this._send(type);
            this._after(_REPLY_TIMEOUT_MS, () => {
                if (this._waiting?.type !== reply_type) return;
                this._waiting = null;
                reject(new Error('The relay did not answer.'));
            });
        });
    }

    _closeAll() {
        const control = this._control;
        this._control = null;
        this._session = null;
        control?.destroy();
        for (const data of this._idle) data.destroy();
        this._idle.clear();
    }

    // ======================================================================
    // Data connections: the pool, and visitors (§2.1 step 5)
    // ======================================================================

    async _dialData() {
        const session = this._session;
        if (!session || this._idle.size + this._dialing >= this._limits.pool_size * 2) return;

        let socket;
        this._dialing++;
        try {
            socket = await this._dial();
        } catch {
            this._pool_fails++;
            this._refillLater();
            return;
        } finally {
            this._dialing--;
        }
        if (this._session !== session) return socket.destroy();

        const attached_at = Date.now();
        this._idle.add(socket);
        socket.write(encodeMessage(MESSAGE.ATTACH, { session }));

        let buffer = Buffer.alloc(0);
        let assigned = null;
        const onData = (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);
            if (!assigned) {
                const split = splitLine(buffer);
                if (split.status === 'need_more') return;
                const parsed = split.status === 'done' ? parseMessage(split.line) : null;
                if (!parsed?.ok || parsed.message.type !== MESSAGE.ASSIGN) return socket.destroy();
                assigned = parsed.message;
                buffer = split.rest;
                this._idle.delete(socket);
                this._pool_fails = 0;   // the relay took it: the pool is healthy
                this._dialData();       // a replacement, at once (D22)
            }
            const proxy = decodeProxyV2(buffer);
            if (proxy.status === 'need_more') return;
            socket.off('data', onData);
            socket.pause();
            if (proxy.status !== 'done') return socket.destroy();
            socket.unshift(buffer.subarray(proxy.length));
            this._visitor(socket, assigned.kind, proxy.source?.address ?? null);
        };
        socket.on('data', onData);
        socket.on('close', () => {
            if (!this._idle.delete(socket) || this._session !== session) return;
            // The relay recycles idle connections (§2.5); keep the pool full.
            // One cut almost at once was refused, not recycled.
            this._pool_fails = Date.now() - attached_at < _POOL_REFUSED_MS ? this._pool_fails + 1 : 0;
            this._refillLater();
        });
    }

    /**
     * Top the pool back up after a dial failed or a pooled connection closed —
     * ONE pending refill however many closed, waiting longer each time in a row
     * the relay refused.
     *
     * ★★ Both old paths were wrong, in opposite directions. A dial that threw
     * was simply dropped, so the pool leaked down to nothing and every visitor
     * waited out the relay's `need` timeout. A pooled connection the relay cut
     * was redialled after a flat second, once per lost connection: against a
     * relay limiting connects per address, and counting the refused ones, that
     * held the server over the limit for good (2026-11-21, "not reliable on cell").
     * A `need` still dials at once — a visitor is waiting.
     */
    _refillLater() {
        if (!this._session || this._timers.has(this._refill_timer)) return;
        const wait = Math.min(1000 * 2 ** this._pool_fails, _BACKOFF_MAX_MS);
        this._refill_timer = this._after(wait, () => {
            for (let i = this._idle.size + this._dialing; i < this._limits.pool_size; i++) this._dialData();
        });
    }

    /** Hands one visitor to the app (tls) or to the challenge responder (http). */
    _visitor(socket, kind, address) {
        if (kind === ASSIGN_KIND.HTTP) {
            // Let's Encrypt's fetch is one short request, and this server never
            // listens, so Node enforces no timeout on it (see PwaServer.tunnelServer).
            const deadline = setTimeout(() => socket.destroy(), _REPLY_TIMEOUT_MS);
            socket.once('close', () => clearTimeout(deadline));
            this._responder.emit('connection', socket);
            socket.resume();   // http.Server does not resume a paused socket (tls.Server does)
            return;
        }
        if (!this._secure_context || !this._tunnel) return socket.destroy();   // no certificate yet

        this._makeRoom();
        const secure = new tls.TLSSocket(socket, {
            isServer:      true,
            secureContext: this._secure_context,
            ALPNProtocols: ['http/1.1'],
        });
        // What SocketHub._accept reads (§4.3 item 2): this socket came through
        // the tunnel, from this address.
        secure.via_tunnel      = true;
        secure.proxied_address = address;
        secure.on('error', () => secure.destroy());
        // A visitor that never finishes its handshake does not hold the socket.
        const handshake = setTimeout(() => secure.destroy(), 30_000);
        secure.once('secure', () => clearTimeout(handshake));
        secure.once('close', () => { clearTimeout(handshake); this._visitors.delete(secure); });
        this._visitors.add(secure);
        this._tunnel.emit('connection', secure);
    }

    /** Closes the oldest visitor that has not signed in, when there are too many (SocketHub sets `signed_in`). */
    _makeRoom() {
        const unsigned = [...this._visitors].filter(visitor => !visitor.signed_in);
        if (unsigned.length >= _MAX_UNSIGNED_VISITORS) unsigned[0].destroy();
    }

    /** :80 through the tunnel: only this server's outstanding challenge tokens. */
    _answerChallenge(req, res) {
        const answer = req.url.startsWith(_CHALLENGE_PREFIX)
            ? this._challenges.get(req.url.slice(_CHALLENGE_PREFIX.length))
            : null;
        res.writeHead(answer ? 200 : 404, { 'Content-Type': 'text/plain', Connection: 'close' });
        res.end(answer ?? '');
    }

    // ======================================================================
    // The server certificate (§6, D17)
    // ======================================================================

    _file(name) { return path.join(this._dir, name); }

    _acmeDirectory() { return this._settings.acme_directory || LETS_ENCRYPT.PRODUCTION; }

    _newAcme() {
        fs.mkdirSync(this._dir, { recursive: true, mode: 0o700 });
        const file = this._file('account.key');
        let key;
        if (fs.existsSync(file)) {
            key = crypto.createPrivateKey(fs.readFileSync(file));
        } else {
            key = generateKey();
            fs.writeFileSync(file, key.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
        }
        return new Acme({
            directory_url: this._acmeDirectory(),
            account_key:   key,
            account_url:   this._accountMatchesDirectory() ? this._settings.acme_account : null,
            user_agent:    `${BRAND_NAME}-ACME/${this.App.version ?? 'dev'}`,
        });
    }

    /**
     * Whether the saved account URL is an account AT the directory in use. An
     * account exists in one directory only: after switching staging →
     * production the saved URL names an account the new CA has never seen.
     */
    _accountMatchesDirectory() {
        try {
            return new URL(this._settings.acme_account).host === new URL(this._acmeDirectory()).host;
        } catch {
            return false;
        }
    }

    /**
     * The account for the directory in use, found or created, and saved. The
     * same key always finds the same account, so this is safe at every start.
     * ⚠ A new account means a new `accounturi`: the server's CAA record must be
     * changed to it (the card shows the new record) before a certificate issues.
     */
    async _ensureAccount() {
        if (this._accountMatchesDirectory()) return;
        try {
            const acme_account = await this._acme.ensureAccount();
            await this.App.Config.write({ remote_access: { acme_account } }, { keep_running: true });
            log(this.App, 'INFO', _LABEL, `ACME account for ${new URL(this._acmeDirectory()).host}: ${acme_account}`);
        } catch (err) {
            log(this.App, 'ERROR', _LABEL, `Could not reach the ACME directory to find this server's account: ${err.message}`);
        }
    }

    _loadCertificate() {
        try {
            const cert = fs.readFileSync(this._file('house.crt'), 'utf8');
            const key  = fs.readFileSync(this._file('house.key'));
            this._useCertificate(cert, key);
            this._cert_directory = fs.existsSync(this._file('house.directory'))
                ? fs.readFileSync(this._file('house.directory'), 'utf8').trim()
                : null;   // issued before the directory was recorded: treated as another directory's
        } catch { /* none yet */ }
    }

    _useCertificate(cert_pem, key_pem) {
        this._secure_context = tls.createSecureContext({ cert: cert_pem, key: key_pem, minVersion: 'TLSv1.2' });
        this._cert_pem = cert_pem;
    }

    /**
     * The CAA records at `name`, asked of the zone's OWN name servers.
     *
     * ★ Not the local resolver: it caches a record for its whole TTL (an hour at
     * GoDaddy), so an edit the admin just made would hold the certificate up for
     * that long, though Let's Encrypt — which asks the zone itself — would already
     * accept it. The zone is found by walking up from `name` to the first label
     * with NS records. Falls back to the local resolver if none answer.
     */
    async _resolveCaa(name) {
        const labels = name.split('.');
        for (let i = 1; i < labels.length - 1; i++) {
            let servers;
            try {
                servers = await dns.resolveNs(labels.slice(i).join('.'));
            } catch {
                continue;   // not a zone cut: try the parent
            }
            const addresses = (await Promise.all(servers.map(ns => dns.resolve4(ns).catch(() => [])))).flat();
            if (!addresses.length) break;
            const resolver = new dns.Resolver({ timeout: 3000, tries: 2 });
            resolver.setServers(addresses);
            return resolver.resolveCaa(name);
        }
        return dns.resolveCaa(name);
    }

    /** Whether the server's own CAA record names this server's ACME account. */
    async _checkCaa(name) {
        const account = this._settings.acme_account;
        let records = [];
        try {
            records = await this._resolveCaa(name);
        } catch (err) {
            if (err.code !== 'ENODATA' && err.code !== 'ENOTFOUND') {
                this._caa = { state: 'unknown', checked_at: new Date().toISOString(), error: err.code };
                return false;
            }
        }
        const issue = records.filter(r => r.issue !== undefined).map(r => r.issue);
        const pinned = issue.some(value => value.includes(`accounturi=${account}`));
        this._caa = {
            state: pinned ? 'ok' : issue.length ? 'wrong' : 'missing',
            checked_at: new Date().toISOString(),
        };
        return pinned;
    }

    /**
     * Daily, at start, after a name is accepted, and when renewal is due: is
     * the CAA record in place, is there a certificate for the accepted name, is
     * it time to renew. Orders only once the CAA record names our account.
     */
    async _certificateCheck() {
        const name = this.hostname();
        if (!name) return;
        // One check at a time; a request that arrives during one runs after it,
        // so the check at connect is never lost to the one still running from start.
        if (this._checking) { this._check_again = true; return; }
        this._checking = true;
        try {
            if (!await this._checkCaa(name)) {
                // Waiting for the admin to add the record: look again soon, not tomorrow.
                if (!this._caa_recheck) {
                    this._caa_recheck = this._after(_CAA_RECHECK_MS, () => { this._caa_recheck = null; this._certificateCheck(); });
                }
                return;
            }

            // A certificate counts only for the accepted name AND from the directory
            // in use — after staging → production the staging one is replaced at once.
            const has_cert = this._cert_pem
                && this._certificateNames(this._cert_pem).includes(name)
                && this._cert_directory === this._acmeDirectory();
            let due = !has_cert;
            if (!this._accountMatchesDirectory()) await this._ensureAccount();
            if (has_cert) {
                const { at } = await this._acme.renewalTime(this._cert_pem);
                this._renew_at = at;
                due = at <= new Date();
                if (!due) this._scheduleRenewal(at);
            }
            this._warnIfExpiring();
            if (due) await this._order(name, has_cert ? certificateId(this._cert_pem) : null);
        } finally {
            this._checking = false;
            if (this._check_again) {
                this._check_again = false;
                this._certificateCheck();
            }
        }
    }

    _certificateNames(cert_pem) {
        const san = new crypto.X509Certificate(cert_pem).subjectAltName ?? '';
        return san.split(',').map(s => s.trim().replace(/^DNS:/, '').toLowerCase());
    }

    async _order(name, replaces) {
        if (this._state !== REMOTE_STATE.CONNECTED) return;   // the challenge comes through the tunnel
        const cert_key = generateKey();
        try {
            const chain = await this._acme.orderCertificate({
                hostname: name,
                cert_key,
                replaces,
                publish:  (token, key_authorization) => { this._challenges.set(token, key_authorization); },
                withdraw: (token) => { this._challenges.delete(token); },
            });
            const key_pem = cert_key.export({ type: 'pkcs8', format: 'pem' });
            fs.mkdirSync(this._dir, { recursive: true, mode: 0o700 });
            fs.writeFileSync(this._file('house.key'), key_pem, { mode: 0o600 });
            fs.writeFileSync(this._file('house.crt'), chain, { mode: 0o600 });
            fs.writeFileSync(this._file('house.directory'), this._acmeDirectory(), { mode: 0o600 });
            this._useCertificate(chain, key_pem);   // new visitors get it at once; no restart
            this._cert_directory = this._acmeDirectory();
            this._cert_error = null;
            this._warned_days.clear();
            log(this.App, 'INFO', _LABEL, `Certificate for ${name} issued; expires ${certificateExpiry(chain).toISOString()}`);
            const { at } = await this._acme.renewalTime(chain);
            this._renew_at = at;
            this._scheduleRenewal(at);
        } catch (err) {
            this._cert_error = err instanceof AcmeError && err.kind ? `${err.kind}: ${err.message}` : err.message;
            log(this.App, 'ERROR', _LABEL, `Certificate for ${name}: ${err.message}`);
            this._after(_CERT_RETRY_MS, () => this._certificateCheck());
        }
    }

    _scheduleRenewal(at) {
        clearTimeout(this._renewal);
        const wait = Math.max(0, at.getTime() - Date.now());
        // At most a day ahead: ask ARI again then (RFC 9773 §4.3).
        this._renewal = setTimeout(() => this._certificateCheck(), Math.min(wait, _DAY_MS));
        this._renewal.unref?.();
    }

    /** §4.3 item 12: a notice 14, 7 and 2 days before expiry while renewal is failing. */
    _warnIfExpiring() {
        if (!this._cert_pem || !this._cert_error) return;
        const days = Math.floor((certificateExpiry(this._cert_pem) - Date.now()) / _DAY_MS);
        const threshold = _EXPIRY_WARN_DAYS.find(d => days <= d && !this._warned_days.has(d));
        if (threshold === undefined) return;
        for (const d of _EXPIRY_WARN_DAYS) if (d >= threshold) this._warned_days.add(d);
        this._alarm('remote_access.certificate', `The certificate for ${this.hostname()} expires in ${days} days and is not renewing: ${this._cert_error}`);
    }

    _alarm(system_key, message) {
        log(this.App, 'WARN', _LABEL, message);
        this.App.Notification?.fireSystem(system_key, { message });
    }

    // ======================================================================
    // Timers that never hold the process open
    // ======================================================================

    _after(ms, fn) {
        const timer = setTimeout(() => { this._timers.delete(timer); fn(); }, ms);
        timer.unref?.();
        this._timers.add(timer);
        return timer;
    }

    _every(ms, fn) {
        const tick = () => { fn(); this._after(ms, tick); };
        this._after(ms, tick);
    }
}
