// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SOCKET HUB
// ============================================================================
// Everything a WebSocket transport does that has nothing to do with HOW it got
// its socket: track connections, reclaim dead ones, hand inbound requests to
// Commands.handle, and fan events out to everyone still keeping up.
//
// Two transports extend it. ClientConnector (config.port, plain ws or wss when
// certs are configured) is what the Vite dev server's browser connects to;
// PwaServer (config.pwaPort) serves the built client and takes the socket back
// on the same origin, which is every real client in production. Both are live
// at once, which is exactly why this file exists.
//
// ★★ THEY WERE THE SAME CLASS WRITTEN TWICE, AND THEY HAD DRIFTED — with
// production on the worse half of every difference:
//
//   • A message missing `id` or `command` got INVALID_REQUEST on 8080 and
//     SILENCE on 8443. A malformed request from a stale tab simply never
//     answered, and the client's pending promise sat there until its timeout.
//   • A failed command answered `ERRORS.INTERNAL_ERROR` on 8080 and the bare
//     string 'COMMAND_FAILED' on 8443 — bypassing the ERRORS registry, so the
//     same failure had two codes depending on which port heard it.
//   • ClientConnector honoured `isReported(error)` and PwaServer did not, so
//     production logged every already-diagnosed failure a second time, in
//     vaguer terms, under a different category.
//   • The heartbeat was `unref`d on one and not the other, and its 30s cadence
//     was a named constant in one file and a literal in the other, under a
//     comment reading "Matches ClientConnector" — which is a comment asking a
//     human to keep two numbers equal.
//   • ClientConnector never kept a reference to the https server it created, so
//     stop() closed the WebSocketServer and left the listener bound.
//
// None of those were decisions. Each one is now answered once, here, and the
// answer is the better of the two in every case.
//
// ★ WHAT SUBCLASSES STILL OWN: creating and binding their own server, and
// anything that is not a socket (PwaServer also serves files). A subclass calls
// _serve() once it has a WebSocketServer, and stop() does the rest.
//
// ★★ A SOCKET HEARS NOTHING UNTIL IT HAS SHOWN A VALID TOKEN. Every broadcast
// used to go to every open socket, so anything that could open one — including
// any web page a household member had open, since a browser will open a
// cross-origin WebSocket — heard every door, lock and occupancy change, every
// alert, and the full text of each person's AI chat, without signing in.
// Commands.handle reports what each token turned out to be (`authenticated` on
// the connection); a socket joins the audience on its first valid one, which
// the client sends on every connect (USER_AUTH). An event about one person
// names them (`broadcastEvent`'s `user_id`) and reaches only their sockets.
// A revoked token is forgotten here too (forgetSessions), so signing out or a
// forced reset stops the stream rather than waiting for the next command.
//
// ★ AND A BROWSER MAY ONLY CONNECT FROM THIS SERVER'S OWN HOST NAME — see
// _allowsOrigin. Defence in depth for the login and setup-code paths, which
// are public by necessity.
// ============================================================================

import { ERRORS, buildSuccess, buildError, buildProgress, buildEvent }
                                    from '../../../shared/Shared.js';
import { log, isReported }          from '../../../shared/Utils.js';
import { isBackedUp }               from './Backpressure.js';

// Ping cadence for the client heartbeat. One missed pong terminates, so a dead
// socket is reclaimed within two rounds. The client reasons about this number
// too (useWebSocket's LONG_HIDE_MS: "the server's heartbeat has almost
// certainly killed the socket"), which is the other reason it is stated once.
const HEARTBEAT_MS = 30_000;

// The largest message a client may send. ws defaults to 100 MiB, and a socket
// can send before it has signed in. Measured 2026-10-25: the whole device
// catalog serialises to ~2 MB (catalog.update sends only changed rows) and
// every note card with its items to ~17 KB, so this is four times the worst
// real case. Over it, ws closes the socket with 1009 and the 'error' handler
// logs it.
const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;

// The server doing its job, not failing at it — a caller turned away. Logged as
// WARN so a mistyped password or setup code never reads as a server fault.
const _REFUSALS = new Set([ERRORS.FORBIDDEN, ERRORS.LOGIN_THROTTLED, ERRORS.SETUP_CODE_INVALID]);

export class SocketHub {
    /**
     * @param {object} app
     * @param {string} label  log category, and how this transport names itself
     */
    constructor(app, label) {
        this.app   = app;
        this.label = label;

        this._Wss               = null;
        this._Http              = null;   // null when the ws server binds its own port
        this._clients           = new Set();
        this._clientIdCounter   = 0;
        this._heartbeatInterval = null;
    }

    // ========================================================================
    // LIFECYCLE
    // ========================================================================

    /**
     * Take ownership of a bound WebSocketServer: accept its connections and
     * start reclaiming dead ones. Called by a subclass's start() once its
     * server is listening.
     *
     * @param {WebSocketServer} Wss
     * @param {http.Server|https.Server} [Http]  the HTTP server Wss rides on,
     *        when there is one — so stop() can close the LISTENER too and not
     *        just the socket layer above it.
     */
    _serve(Wss, Http = null) {
        this._Wss  = Wss;
        this._Http = Http;

        Wss.on('connection', (ws, req) => this._accept(ws, req));

        this._heartbeatInterval = setInterval(() => this._heartbeat(), HEARTBEAT_MS);
        // Never the reason a shutting-down server lingers.
        this._heartbeatInterval.unref?.();
    }

    /** Close every client, then the socket server, then the listener under it. */
    async stop() {
        if (this._heartbeatInterval) {
            clearInterval(this._heartbeatInterval);
            this._heartbeatInterval = null;
        }

        for (const ws of this._clients) {
            if (ws.readyState === ws.OPEN) ws.close(1000, 'Server shutting down');
        }
        this._clients.clear();

        if (this._Wss) {
            await new Promise(resolve => this._Wss.close(resolve));
            this._Wss = null;
        }
        if (this._Http) {
            await new Promise(resolve => this._Http.close(resolve));
            this._Http = null;
        }
    }

    /**
     * Options every transport passes to its WebSocketServer, so both refuse
     * the same connections.
     */
    _socketOptions() {
        return { verifyClient: (info) => this._allowsOrigin(info.req), maxPayload: MAX_PAYLOAD_BYTES };
    }

    /**
     * May this upgrade request connect?
     *
     * A browser always sends Origin, and it must name the host the request was
     * addressed to — the PWA served from here, or the Vite dev server on the
     * same machine at another port, which is why the PORT is not compared.
     * Comparing against Host rather than a configured name is what keeps a
     * reverse proxy or a Tailscale name working with no setting.
     *
     * No Origin at all is not a browser (mcp-bridge, the notes scripts), and
     * those authenticate with a token like anything else.
     */
    _allowsOrigin(req) {
        const origin = req?.headers?.origin;
        if (!origin) return true;
        let origin_host = null;
        let request_host = null;
        try {
            origin_host  = new URL(origin).hostname.toLowerCase();
            request_host = new URL(`http://${req.headers.host}`).hostname.toLowerCase();
        } catch { /* either one unparseable — refused below */ }
        if (origin_host && origin_host === request_host) return true;

        log(this.app, 'WARN', this.label,
            `Refused a connection from origin ${origin} (addressed to ${req?.headers?.host ?? 'no host'})`);
        return false;
    }

    // ========================================================================
    // CONNECTIONS
    // ========================================================================

    _accept(ws, req) {
        ws.clientId = `${this.label}-${++this._clientIdCounter}-${Date.now()}`;
        ws.isAlive  = true;
        // Where the socket came from — the login throttle's per-machine key.
        ws.address  = req?.socket?.remoteAddress ?? null;
        // Who it has proven to be: { user_id, token } once a command carries a
        // valid token, null until then. Broadcasts skip a socket without one.
        ws.session  = null;

        this._clients.add(ws);
        log(this.app, 'INFO', this.label, `Connected: ${ws.clientId}`);

        ws.on('pong',    ()     => { ws.isAlive = true; });
        ws.on('message', (data) => this._onMessage(ws, data));
        ws.on('close',   ()     => {
            this._clients.delete(ws);
            log(this.app, 'INFO', this.label, `Disconnected: ${ws.clientId}`);
        });
        ws.on('error', (error) => {
            log(this.app, 'ERROR', this.label, `Error (${ws.clientId})`, error);
        });
    }

    /**
     * Ping every client; terminate any that did not pong since the last round.
     * The only thing that reclaims a socket whose peer vanished without closing
     * — a phone that backgrounds mid-session never sends a CLOSE frame, and
     * until it is reclaimed every broadcast is written into its buffer.
     */
    _heartbeat() {
        for (const ws of this._clients) {
            if (!ws.isAlive) {
                log(this.app, 'INFO', this.label, `Terminating unresponsive client: ${ws.clientId}`);
                ws.terminate();          // emits 'close' → removed from _clients
                continue;
            }
            ws.isAlive = false;
            ws.ping();
        }
    }

    getClientCount() {
        return this._clients.size;
    }

    // ========================================================================
    // MESSAGE ROUTING
    // ========================================================================
    // Every inbound client message is a REQUEST: { id, command, params, token }

    _onMessage(ws, data) {
        let message;
        try {
            message = JSON.parse(data.toString());
        } catch (error) {
            this._send(ws, buildError(null, ERRORS.INVALID_REQUEST, error.message));
            return;
        }
        this._dispatch(ws, message);
    }

    async _dispatch(ws, message) {
        const { id, command, params } = message;

        if (!id || !command) {
            this._send(ws, buildError(null, ERRORS.INVALID_REQUEST,
                'Messages must include id and command'));
            return;
        }

        // system.ping is a 10s transport liveness probe — suppress it from the
        // debug log or it drowns everything else.
        if (command !== 'system.ping') {
            log(this.app, 'DEBUG', this.label, `${ws.clientId}: ${command}`);
        }

        try {
            const data = await this.app.Commands.handle(
                command, params || {},
                message.token,
                (text) => this._send(ws, buildProgress(id, text)),
                {
                    isOpen:        () => ws.readyState === ws.OPEN,
                    address:       ws.address,
                    authenticated: (user, token) => {
                        ws.session = user ? { user_id: user.user_id, token } : null;
                    },
                }
            );
            this._send(ws, buildSuccess(id, data ?? {}));
        } catch (error) {
            // A layer with real context (which device, which command) already
            // logged this one — repeating it here reports a single failure
            // twice, in vaguer terms. The client is still told either way.
            if (!isReported(error)) {
                const level = _REFUSALS.has(error.code) ? 'WARN' : 'ERROR';
                log(this.app, level, this.label, `Command error (${command})`, error);
            }
            this._send(ws, buildError(id, error.code || ERRORS.INTERNAL_ERROR, error.message));
        }
    }

    // ========================================================================
    // SENDING
    // ========================================================================

    _send(ws, message) {
        if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify(message));
        }
    }

    /**
     * Fan a domain event out to every signed-in client still keeping up.
     *
     * @param {string} event
     * @param {object} [data]
     * @param {{user_id?: string}} [audience]  an event about one person goes
     *        only to that person's sockets
     */
    broadcastEvent(event, data = {}, { user_id = null } = {}) {
        const message = JSON.stringify(buildEvent(event, data));
        for (const ws of this._clients) {
            if (ws.readyState !== ws.OPEN) continue;
            if (!ws.session) continue;
            if (user_id && ws.session.user_id !== user_id) continue;
            // A socket whose peer stopped reading stays OPEN for minutes while
            // ws buffers everything we write to it. See Backpressure.js.
            if (isBackedUp(this.app, ws, this.label)) continue;
            ws.send(message);
        }
    }

    /**
     * Stop sending to sockets whose session was just revoked — one token
     * (sign-out) or every token a person holds (forced reset, deleted account),
     * less the one that asked (a password change keeps its own session).
     * The socket stays open; its next command is refused and it signs in again.
     *
     * @param {{token?: string, user_id?: string, except_token?: string}} match
     */
    forgetSessions({ token = null, user_id = null, except_token = null } = {}) {
        for (const ws of this._clients) {
            if (!ws.session) continue;
            if (except_token && ws.session.token === except_token) continue;
            if ((token && ws.session.token === token) || (user_id && ws.session.user_id === user_id)) {
                ws.session = null;
            }
        }
    }
}
