// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// YOLINK CLOUD — the HTTPS client for YoLink's open API
// ============================================================================
// Everything that crosses the wire to api.yosmart.com by request: the UAC
// client-credentials token and its refresh, the BDDP/BUDP call (`api`), and
// the two ways a command is sent —
//
//   sendCommand   inline, with a bounded retry ladder on transient failures
//   queueLevel    brightness: coalesced to the latest level per device and sent
//                 in the background, throttled, with a delivery promise
//
// ★ WHICH FAILURES ARE ASKED AGAIN IS DECIDED HERE, ONCE (_isTransient), for
// both senders.
//
// The MQTT report subscription is NOT here: it is the adapter's, because what
// arrives on it is device state. The adapter hears from this client through
// three hooks — isStopped, onTokenRefreshed (the MQTT username IS the token)
// and onCommandReply (a reply's echoed state confirms the write).
// ============================================================================

import { ProtocolAdapter, DELIVERY } from '../ProtocolAdapter.js';
import { log }                       from '../../../../shared/Utils.js';

export class YoLinkCloud {
    static TOKEN_REFRESH_MARGIN_MS = 60_000;   // refresh this long before expiry
    static MIN_REFRESH_MS          = 60_000;   // never re-auth harder than this — see _scheduleRefresh
    static MAX_REFRESH_BACKOFF_MS  = 15 * 60_000;   // cap on the repeated-failure backoff
    static REQUEST_TIMEOUT_MS      = 15_000;
    // Transient command failures worth a brief backoff + a couple retries:
    //   020104 "Device is busy"          — a command landed mid-operation
    //   000201 "Cannot connect to the device" — cloud momentarily couldn't reach it
    //                                           (radio drop / hub congestion / waking)
    //   010301 "Access denied due to limits reached" — the ACCOUNT is over its
    //          request rate; refused before anything is done, so asking again is
    //          safe for every command. Waits longer (LIMIT_RETRY_MS): it says
    //          slow down. Five of the Counter dimmer's ten failed Offs on prd
    //          (2026-10-06 → 11-27) were this, each dropped on the first refusal.
    // All usually clear on a second attempt a moment later. A connection that
    // never opened is the fourth transient — see _neverConnected.
    static RETRYABLE_RE            = /\b(020104|000201|010301)\b|busy|cannot connect/i;
    static LIMIT_RE                = /\b010301\b/;
    static LIMIT_RETRY_MS          = 3_000;
    // fetch() failures that happen while OPENING the connection, before a byte
    // of the request is sent — so YoLink cannot have acted on it, and a retry
    // cannot do anything twice. ⚠ ONLY these: a connection that drops AFTER the
    // request went out (ECONNRESET, our own 15s abort) may already have pressed
    // the garage opener, which is a stateless button — sending it again would
    // press it twice. undici's own connect timeout is 10s, which is the 10.5s
    // gap prd logged on 2026-11-27 before "fetch failed".
    static CONNECT_FAILED_CODES    = new Set([
        'UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN',
        'ENETUNREACH', 'EHOSTUNREACH',
    ]);
    // ⚠ THE BACKOFF DOUBLES, AND THE REASON IS MEASURED. A flat 1.2s x 3 gave up
    // 2.4s after the first attempt, and five live "Device is busy" failures on
    // the SpeakerHub (2026-08-09/10, in system_log) all cleared on their own
    // within roughly 5-10s — so every one of them was abandoned while the device
    // was still about to recover, and surfaced YoLink's raw error code to whoever
    // pressed the button.
    //
    // The doubling matters as much as the count. The failure at 19:50:00.627 came
    // 7.3s after a send that had ALREADY spent three retries on the same device,
    // i.e. six requests in ten seconds — so a fixed short interval is not just too
    // brief to outlast the busy window, it is fast enough to be part of what
    // sustains it. Delays of 1.2 / 2.4 / 4.8s reach 8.4s in four attempts while
    // asking less often as it goes.
    //
    // What "busy" actually MEANS on a SpeakerHub is still unknown — a rate cap, a
    // tone still sounding, and the hub's LoRa bridge duty were each tested against
    // the logged sends and none of them fit (a 3.8s gap failed where a 4.4s gap
    // succeeded; sends went through at 9-11 calls/min right after a rejection).
    // This waits out a transient the device reports; it does not claim to model it.
    static BUSY_RETRY_MS           = 1_200;
    static BUSY_MAX_ATTEMPTS       = 4;
    // Brightness sends are coalesced to the latest value and throttled to this
    // interval (first send immediate), keeping under YoLink's ~6 req/device/min
    // cap and giving the dimmer time to finish each level. Each level's busy
    // retries are bounded so a stuck device doesn't loop forever.
    static LEVEL_MIN_INTERVAL_MS   = 3_000;
    static LEVEL_MAX_BUSY          = 5;

    /**
     * @param {object} app
     * @param {object} Options_
     * @param {string}   Options_.uac_id, uac_secret   the account's UAC credentials
     * @param {string}   [Options_.api_url], [Options_.token_url]
     * @param {Function} Options_.isStopped          () -> true once the adapter is disconnecting
     * @param {Function} [Options_.nodeCidOf]        (deviceId) -> its cid, which a log line shows by name
     * @param {Function} Options_.onTokenRefreshed   async () — a new token was issued
     * @param {Function} Options_.onCommandReply     (Device, command, result) — a command was accepted
     */
    constructor(app, Options_ = {}) {
        this.app = app;

        this._uacId     = Options_.uac_id     || '';
        this._uacSecret = Options_.uac_secret || '';
        this._apiUrl    = Options_.api_url    || 'https://api.yosmart.com/open/yolink/v2/api';
        this._tokenUrl  = Options_.token_url  || 'https://api.yosmart.com/open/yolink/token';

        this._isStopped        = Options_.isStopped        || (() => false);
        this._nodeCidOf        = Options_.nodeCidOf        || (deviceId => deviceId);
        this._onTokenRefreshed = Options_.onTokenRefreshed || null;
        this._onCommandReply   = Options_.onCommandReply   || null;

        this._token        = null;
        this._refreshTimer = null;
        // Failure backoff for the token refresh; 0 = no failures since the last
        // good token. See _scheduleRefresh.
        this._refreshBackoffMs = 0;
        // deviceId -> { target, inflight, running, lastSentAt, busy } — per-device
        // brightness send queue (coalesce to latest + throttle, see queueLevel).
        this._levelSenders = new Map();
    }

    /** The current access token, or null before the first one / after stop(). */
    get token() {
        return this._token;
    }

    /** Stop refreshing and forget the token. */
    stop() {
        if (this._refreshTimer) { clearTimeout(this._refreshTimer); this._refreshTimer = null; }
        this._token = null;
    }

    // ========================================================================
    // AUTH (UAC client-credentials) + token refresh
    // ========================================================================

    async authenticate() {
        const body = new URLSearchParams({
            grant_type:    'client_credentials',
            client_id:     this._uacId,
            client_secret: this._uacSecret,
        });

        const res = await this._fetchJson(this._tokenUrl, {
            method:  'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body:    body.toString(),
        });

        if (!res?.access_token) {
            throw new Error(`YoLink auth failed: ${res?.error ?? 'no access_token'}`);
        }

        this._token = res.access_token;
        log(this.app, 'INFO', 'YoLinkCloud.authenticate', 'Access token acquired');

        // Refresh ahead of expiry. expires_in is in seconds.
        //
        // ⚠ THE FLOOR BELONGS ON THE DELAY, NOT ON THE TTL. It used to sit on
        // ttlMs, and the margin was then subtracted from the floored value — so
        // any expires_in under 60 produced a NEGATIVE delay, which
        // _scheduleRefresh clamped to its own 1s minimum. That is a token POST
        // plus a full MQTT teardown, reconnect and resubscribe EVERY SECOND,
        // for as long as the server runs, against a vendor cloud that answers
        // it by rate-limiting or blocking the account. Flooring what is
        // actually scheduled is the only place the guarantee can be made.
        const ttlMs   = (Number(res.expires_in) || 7200) * 1000;
        const delayMs = ttlMs - YoLinkCloud.TOKEN_REFRESH_MARGIN_MS;
        this._scheduleRefresh(delayMs);
        this._refreshBackoffMs = 0;   // a good token resets the failure backoff
    }

    /**
     * Arm the next token refresh.
     *
     * ⚠ MIN_REFRESH_MS IS A CEILING ON HOW HARD WE MAY ASK, and it applies to
     * every caller — the expiry path above and the failure path below. A cloud
     * that answers "this token lasts 10 seconds", or that refuses every attempt,
     * must not be able to turn this into a hot loop.
     */
    _scheduleRefresh(delayMs) {
        if (this._refreshTimer) clearTimeout(this._refreshTimer);

        const asked = Number(delayMs);
        const wait  = Math.max(YoLinkCloud.MIN_REFRESH_MS,
                               Number.isFinite(asked) ? asked : YoLinkCloud.MIN_REFRESH_MS);
        if (wait !== asked) {
            log(this.app, 'WARN', 'YoLinkCloud.refresh',
                `Token refresh asked for in ${Math.round(asked / 1000)}s — holding to ${wait / 1000}s`);
        }

        this._refreshTimer = setTimeout(async () => {
            this._refreshTimer = null;
            if (this._isStopped()) return;
            try {
                await this.authenticate();
                // Whatever rides on the token is renewed with it (the
                // adapter's MQTT session: its username IS the token).
                await this._onTokenRefreshed?.();
            } catch (err) {
                // ⚠ BACK OFF ON REPEATED FAILURE. A flat retry meant permanently
                // bad credentials hammered the auth endpoint every 5s forever;
                // doubling to a cap keeps a real outage recoverable without
                // making a misconfiguration look like an attack.
                this._refreshBackoffMs = Math.min(
                    this._refreshBackoffMs ? this._refreshBackoffMs * 2 : ProtocolAdapter.RECONNECT_DELAY_MS,
                    YoLinkCloud.MAX_REFRESH_BACKOFF_MS);
                log(this.app, 'ERROR', 'YoLinkCloud.refresh',
                    `Token refresh failed: ${err.message} — retrying in ${this._refreshBackoffMs / 1000}s`);
                this._scheduleRefresh(this._refreshBackoffMs);
            }
        }, wait);
        this._refreshTimer.unref?.();
    }

    // ========================================================================
    // COMMANDS
    // ========================================================================

    /** Send one command with bounded retry on transient failures (busy / cannot
     *  connect). Used for inline (On/Off) sends where a genuine, non-transient
     *  failure should propagate to the caller.
     *
     *  A definition can buy its command a longer ladder with `max_attempts`,
     *  because how long a transient is worth outlasting is a property of the
     *  COMMAND, not of the protocol. Giving up costs almost nothing on a light
     *  and costs a great deal on a siren that is still screaming — and a siren
     *  mid-alarm is exactly when the cloud struggles to reach it, so the one
     *  command that most needs to land is the one most likely to be refused.
     *  The backoff doubles either way, so extra attempts wait longer rather
     *  than asking harder (see BUSY_MAX_ATTEMPTS). */
    async sendCommand(Device, command) {
        const max_attempts = command.max_attempts ?? YoLinkCloud.BUSY_MAX_ATTEMPTS;
        for (let attempt = 1; ; attempt++) {
            try {
                return await this._sendOnce(Device, command);
            } catch (err) {
                if (YoLinkCloud._isTransient(err) && attempt < max_attempts) {
                    await new Promise(r => setTimeout(r, YoLinkCloud._retryDelayMs(err, attempt)));
                    continue;
                }
                throw err;
            }
        }
    }

    /** True for a failure worth asking again: one YoLink calls transient, or a
     *  connection that never opened. The one rule both senders share. */
    static _isTransient(err) {
        return YoLinkCloud.RETRYABLE_RE.test(err.message) || YoLinkCloud._neverConnected(err);
    }

    /** True when YoLink refused because the ACCOUNT is over its request limit:
     *  the call never reached the device, so it says nothing about it. */
    static isLimit(err) {
        return YoLinkCloud.LIMIT_RE.test(err.message);
    }

    /** True when fetch() failed while opening the connection — every cause it
     *  names is in CONNECT_FAILED_CODES (see there for why ONLY those). */
    static _neverConnected(err) {
        const codes = YoLinkCloud._networkCodes(err);
        return codes.length > 0 && codes.every(code => YoLinkCloud.CONNECT_FAILED_CODES.has(code));
    }

    /** The system error codes under a fetch() failure. undici throws a bare
     *  "fetch failed" and puts the reason in `cause`; when Node tried several
     *  addresses, `cause` is an AggregateError holding one error per address. */
    static _networkCodes(err) {
        const cause = err?.cause;
        if (!cause) return [];
        const inner = Array.isArray(cause.errors) && cause.errors.length ? cause.errors : [cause];
        return inner.map(e => e?.code ?? null);
    }

    /**
     * How long to wait before retry number `attempt + 1`, in ms. A rate-limit
     * refusal starts from LIMIT_RETRY_MS (3 / 6 / 12s), anything else from
     * BUSY_RETRY_MS. See BUSY_MAX_ATTEMPTS for why it doubles rather than
     * repeating.
     */
    static _retryDelayMs(err, attempt) {
        const base = YoLinkCloud.isLimit(err)
            ? YoLinkCloud.LIMIT_RETRY_MS
            : YoLinkCloud.BUSY_RETRY_MS;
        return base * 2 ** (attempt - 1);
    }

    /** One YoLink API call, handed to onCommandReply so the adapter can confirm
     *  the write from the command's own response instead of waiting on an MQTT
     *  report. */
    async _sendOnce(Device, command) {
        const result = await this.api(command.method, {
            targetDevice: Device.deviceId,
            token:        Device.token,
            params:       command.params,
        });
        this._onCommandReply?.(Device, command, result);
        return result;
    }

    /**
     * Queue a brightness command: keep only the LATEST target per device and let
     * the background sender deliver it, throttled (first send immediate). A fresh
     * slider move resets the busy budget. Coalescing collapses a slider sweep to
     * one send; throttling keeps repeated moves under YoLink's command rate.
     *
     * Returns this command's delivery: DELIVERED once sent, SUPERSEDED when a
     * newer level replaced it before it went out, rejected when the sender gave
     * up on it. A target already on the wire when a newer one arrives is not
     * superseded — its own send decides it.
     */
    queueLevel(Device, command) {
        let sender = this._levelSenders.get(Device.deviceId);
        if (!sender) {
            sender = { target: null, inflight: null, running: false, lastSentAt: 0, busy: 0 };
            this._levelSenders.set(Device.deviceId, sender);
        }
        const Prev_ = sender.target;
        if (Prev_ && Prev_ !== sender.inflight) Prev_.resolve(DELIVERY.SUPERSEDED);

        let resolve, reject;
        const delivery = new Promise((res, rej) => { resolve = res; reject = rej; });
        delivery.catch(() => {});   // the caller reads it; never an unhandled rejection
        sender.target = { command, resolve, reject };   // latest wins
        sender.busy   = 0;         // fresh user intent — reset the busy budget
        if (!sender.running) this._runLevelSender(Device, sender);
        return delivery;
    }

    async _runLevelSender(Device, sender) {
        sender.running = true;
        try {
            while (sender.target) {
                const wait = YoLinkCloud.LEVEL_MIN_INTERVAL_MS - (Date.now() - sender.lastSentAt);
                if (wait > 0) await new Promise(r => setTimeout(r, wait));

                const Entry_ = sender.target;
                sender.inflight   = Entry_;
                sender.lastSentAt = Date.now();
                try {
                    await this._sendOnce(Device, Entry_.command);
                    Entry_.resolve(DELIVERY.DELIVERED);
                    if (sender.target === Entry_) sender.target = null;
                } catch (err) {
                    if (sender.target !== Entry_) {
                        // A newer level arrived while this one was on the wire;
                        // it goes next, and this one's outcome no longer matters.
                        Entry_.resolve(DELIVERY.SUPERSEDED);
                    } else if (YoLinkCloud._isTransient(err) && ++sender.busy < YoLinkCloud.LEVEL_MAX_BUSY) {
                        // Keep the target — the throttle interval doubles as the
                        // backoff; the latest level is retried next cycle.
                        log(this.app, 'DEBUG', 'YoLinkCloud.level', `${this._nodeCidOf(Device.deviceId)} transient (${err.message}) — retry latest (${sender.busy})`);
                    } else {
                        // Given up. The caller is told and logs it with the
                        // device's name (DeviceService.processClusterCommand).
                        sender.target = null;
                        Entry_.reject(err);
                    }
                } finally {
                    sender.inflight = null;
                }
            }
        } finally {
            sender.running = false;
        }
    }

    // ========================================================================
    // THE WIRE
    // ========================================================================

    /** POST a BDDP request to the YoLink API and return the BUDP data block. */
    async api(method, body = {}, timeoutMs = YoLinkCloud.REQUEST_TIMEOUT_MS) {
        const payload = { time: Date.now(), method, ...body };
        // Neither the token nor the command's values.
        const said = (outcome) => log(this.app, 'DEBUG', 'YoLinkCloud.api',
            `${method}${body.targetDevice ? ` ${this._nodeCidOf(body.targetDevice)}` : ''}: ${outcome} in ${Date.now() - payload.time} ms`);
        const res = await this._fetchJson(this._apiUrl, {
            method:  'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization:  `Bearer ${this._token}`,
            },
            body: JSON.stringify(payload),
        }, timeoutMs).catch(err => { said(err.message); throw err; });
        said(res?.code === '000000' ? 'ok' : `${res?.code ?? '?'} ${res?.desc ?? ''}`.trim());

        if (res?.code !== '000000') {
            const err = new Error(`YoLink ${method} failed: ${res?.code ?? '?'} ${res?.desc ?? ''}`.trim());
            err.refused = true;   // YoLink answered, and the answer was no
            throw err;
        }
        return res.data;
    }

    /** fetch() with a timeout, returning parsed JSON. */
    async _fetchJson(url, options, timeoutMs = YoLinkCloud.REQUEST_TIMEOUT_MS) {
        const ctrl = new AbortController();
        const t    = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await fetch(url, { ...options, signal: ctrl.signal });
            return await res.json();
        } catch (err) {
            // undici's message is a bare "fetch failed" whatever went wrong; the
            // reason lives only in `cause`, which no log line prints. Name it in
            // the message, so the log and the failure notice say WHY.
            const codes = [...new Set(YoLinkCloud._networkCodes(err).filter(Boolean))];
            if (codes.length) err.message = `${err.message} (${codes.join(', ')})`;
            throw err;
        } finally {
            clearTimeout(t);
        }
    }
}
