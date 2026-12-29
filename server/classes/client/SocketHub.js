// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SOCKET HUB
// ============================================================================
// Everything a WebSocket transport does that has nothing to do with HOW it got
// its socket: track connections, reclaim dead ones, hand inbound requests to
// Commands.handle, and fan events out to everyone still keeping up.
//
// PwaServer (config.pwaPort) extends it: it serves the built client and takes
// the socket back on the same origin. It is the only transport — the second
// one, ClientConnector on 8080, was a plain-text listener on every interface
// that only a Vite dev browser and the localhost scripts used, so it was
// removed (2026-10-25) rather than kept in step. While there were two, they
// drifted on every difference (error codes, double logging, heartbeat, a
// listener left bound on stop), always with production on the worse half —
// which is why the socket half stays here, apart from binding and files.
//
// ★ WHAT THE SUBCLASS OWNS: creating and binding its server, and anything
// that is not a socket (PwaServer also serves files). It calls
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
// forced reset stops the stream rather than waiting for the next command — and
// a person whose sessions were all revoked is disconnected, so their app
// reconnects, is refused, and drops what it kept for offline use.
//
// ★ A SOCKET HOLDING A HELPER PASS IS NEITHER (Bluetooth_Helper_Design C2). The
// helper app never signs in, so it hears no broadcasts and may send only its
// relay's answers and events (Commands.handle) — but a pairing sends hundreds of
// those, so it is not held to the limits on strangers (_isStranger). It lasts as
// long as its pairing, or the session that asked for the pass.
//
// ★ AND A BROWSER MAY ONLY CONNECT FROM THIS SERVER'S OWN HOST NAME — see
// _allowsOrigin. Defence in depth for the login and setup-code paths, which
// are public by necessity.
// ============================================================================

import { COMMANDS, ERRORS, buildSuccess, buildError, buildProgress, buildEvent }
                                    from '../../../shared/Shared.js';
import { log, isReported, isDebug, personName } from '../../../shared/Utils.js';
import { isRead }                   from '../log/ChangeLog.js';
import { isBackedUp }               from './Backpressure.js';
import { visitorKey }               from './tunnel/Protocol.js';
import net                          from 'net';
import os                           from 'os';

// Name suffixes no outsider can register — see _isHouseName.
const _HOUSE_SUFFIXES = ['.local', '.home.arpa', '.lan', '.home', '.internal', '.localdomain', '.ts.net'];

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

// Commands the app sends by itself, over and over: left out of the debug log
// like every read (see _logDone).
const _QUIET_COMMANDS = new Set([
    COMMANDS.BLUETOOTH_RELAY_ANSWER, COMMANDS.BLUETOOTH_RELAY_EVENT,
    COMMANDS.USER_AUTH, COMMANDS.ORGANIZER_SYNC,
]);

// Any other command that takes longer than this is logged with debug off too.
const SLOW_COMMAND_MS = 2000;

// These wait on a device, a radio, a disk or a person, and are slow by nature.
const _LONG_COMMANDS = new Set([
    COMMANDS.DISCOVERY_COMMISSION, COMMANDS.PAIRING_WITH_CODE, COMMANDS.NODE_MOVE_NETWORK,
    COMMANDS.SYSTEM_MESH_TOPOLOGY, COMMANDS.SYSTEM_FIRMWARE_SWEEP, COMMANDS.SYSTEM_WIFI_LIST,
    COMMANDS.SYSTEM_BACKUP_NOW, COMMANDS.SYSTEM_BACKUP_SET_UP, COMMANDS.SYSTEM_BACKUP_ADOPT, COMMANDS.SYSTEM_BACKUP_DISKS,
    COMMANDS.SYSTEM_SET_BT_ADAPTER, COMMANDS.SYSTEM_BT_POWER_ON, COMMANDS.NETWORK_SET_RADIO,
    COMMANDS.NETWORK_INSTALL_BORDER_ROUTER, COMMANDS.ROUTINE_RUN,
    COMMANDS.NOTIFICATION_TEST, COMMANDS.NOTIFICATION_SOUND_SAMPLE, COMMANDS.SYSTEM_EMAIL_TEST,
]);

// The server doing its job, not failing at it — a caller turned away. Logged as
// WARN so a mistyped password or setup code never reads as a server fault.
const _REFUSALS = new Set([ERRORS.FORBIDDEN, ERRORS.LOGIN_FAILED, ERRORS.LOGIN_THROTTLED, ERRORS.SETUP_CODE_INVALID,
    ERRORS.PASSWORD_INCORRECT, ERRORS.HELPER_PASS_INVALID, ERRORS.HELPER_TOO_OLD,
    ERRORS.HELPER_UNAVAILABLE, ERRORS.SETUP_CODE_UNREADABLE]);

// The same, from a socket that has not signed in: a stranger's malformed
// request is the stranger's fault. From a signed-in client these stay ERROR —
// that is this app's own client asking for something that is not there.
const _STRANGER_REFUSALS = new Set([ERRORS.UNKNOWN_COMMAND, ERRORS.INVALID_REQUEST, ERRORS.MISSING_PARAMS]);

// ★ WHAT A SOCKET MAY COST BEFORE IT HAS SIGNED IN. Connecting needs no
// password, so without these anyone on the network could hold sockets open
// without limit and write a system_log row with every connect and every
// refused command — a table pruned only by age.
//
// Sockets: over either number, the OLDEST one that has not signed in is closed
// rather than the new one refused. The app signs in the moment it connects, so
// a real client gets in and stays; only a sign-in page left open can be bumped,
// and it reconnects.
const MAX_UNSIGNED_PER_ADDRESS = 16;
const MAX_UNSIGNED_TOTAL       = 256;

// And how long one may stay. The sign-in page reconnects by itself, so the most
// this costs anyone is a fresh socket under a form they left open.
const MAX_UNSIGNED_MS = 10 * 60_000;

// Log lines: one budget for the whole house, not one per address — an address
// costs nothing to change. A socket that signs in gives back what it spent, so
// only sockets that never do are counted.
const UNSIGNED_LOG_LINES     = 120;
const UNSIGNED_LOG_WINDOW_MS = 60 * 60_000;

// And how long one of those lines may be. A line budget alone is no budget: a
// command name is the stranger's own text, and five of 7 MiB wrote 110 MB to
// system_log.
const UNSIGNED_LOG_CHARS = 300;

// Bytes a socket may have waiting in an unfinished message before it signs in.
// MAX_PAYLOAD_BYTES is for a signed-in client; times MAX_UNSIGNED_TOTAL it is
// 2 GB. The largest honest message a stranger sends is a sign-in, under 1 KB,
// but a client may send its first real request in the same breath as its token.
const MAX_UNSIGNED_BYTES = 256 * 1024;

// Messages one may send before it signs in. A sign-in page left open the whole
// MAX_UNSIGNED_MS pings 60 times; the rest is room for a client that sends its
// first requests in the same breath as its token. Size alone was no limit:
// 2 MB of 48-byte messages from four sockets stopped the server for 6 s
// (2026-12-02).
const MAX_UNSIGNED_MESSAGES = 200;

// No command's name is near this long (the longest is under 40). Longer is
// refused before the name is logged or echoed.
const MAX_COMMAND_LENGTH = 100;

// A request's id, echoed in every reply to it: the app sends a counter, the MCP
// bridge a UUID.
const MAX_ID_LENGTH = 100;

// Bytes of replies a socket may leave unread. Echoed ids piled up without limit
// for a socket that never read and never signed in: 300 MB sent, 424 MB held
// (2026-12-02). Signed in, it is room for several of the largest replies (the
// device catalog, ~2 MB) on a slow phone.
const MAX_UNSIGNED_BACKLOG = 256 * 1024;
const MAX_BACKLOG          = 32 * 1024 * 1024;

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
        this._Others            = [];     // further socket servers on the same hub (remote access)
        this._clients           = new Set();
        this._clientIdCounter   = 0;
        this._heartbeatInterval = null;
        // Log lines spent this window by sockets that have not signed in.
        this._Unsigned_         = { since: 0, count: 0 };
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

    /**
     * One more socket server feeding the SAME hub: one client list, one
     * heartbeat, one audience for broadcasts. Remote access's tunnel server is
     * the one (PwaServer.tunnelServer) — a second hub would be a second copy of
     * every rule here, and the copy is where they drift.
     */
    _serveAlso(Wss) {
        Wss.on('connection', (ws, req) => this._accept(ws, req));
        this._Others.push(Wss);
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
        for (const Wss of this._Others.splice(0)) {
            await new Promise(resolve => Wss.close(resolve));
        }
        if (this._Http) {
            // ⚠ close() alone waits, with no limit, for a connection that has not
            // finished a request — and browsers open spare ones that never send
            // any. One held a stop until systemd killed the server at 90 s.
            const closed = new Promise(resolve => this._Http.close(resolve));
            this._Http.closeAllConnections();
            await closed;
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
     * Tailscale name or a LAN address working with no setting — and the Host
     * itself must be a house name (_isHouseName), or a rebound DNS name would
     * pass. A custom public domain is the one case that needs invite.public_url.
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
        if (origin_host && origin_host === request_host) {
            if (this._isHouseName(request_host)) return true;
            this._log(null, 'WARN',
                `Refused a connection addressed to ${request_host}: not an address or a name this server answers to ` +
                `(set invite.public_url to it if it is this server's name)`);
            return false;
        }

        this._log(null, 'WARN',
            `Refused a connection from origin ${origin} (addressed to ${req?.headers?.host ?? 'no host'})`);
        return false;
    }

    /**
     * Is this a name a browser can only have reached THIS server by?
     *
     * ★★ DNS REBINDING. Comparing Origin with Host proves nothing when the
     * attacker owns both: a page on evil.example re-points its own name at this
     * box's address, and the browser sends Origin and Host of evil.example.
     * What the attacker cannot do is own an address literal, a single-label
     * name, a name in a suffix the public DNS does not delegate (RFC 6762
     * .local, RFC 8375 .home.arpa, and the .lan/.home/.internal/.localdomain
     * routers hand out), a Tailscale MagicDNS name, this machine's own
     * hostname, or the public URL the owner configured — so those are allowed
     * and nothing else. A custom domain for the box is what invite.public_url
     * already names.
     */
    _isHouseName(host) {
        const bare = host.replace(/^\[|\]$/g, '');
        if (net.isIP(bare) !== 0)  return true;
        if (!bare.includes('.'))   return true;
        if (_HOUSE_SUFFIXES.some(suffix => bare.endsWith(suffix))) return true;
        const own = os.hostname().toLowerCase();
        if (bare === own)          return true;
        try {
            const configured = this.app.config?.invite?.public_url?.trim();
            if (configured && new URL(configured).hostname.toLowerCase() === bare) return true;
        } catch { /* not a URL — matches nothing */ }
        // The server's remote name while it is registered (RemoteAccess.hostname:
        // the one source, null when off). Not a rebinding exposure: a page
        // elsewhere cannot present this server's certificate.
        if (bare === this.app.Remote?.hostname?.()) return true;
        return false;
    }

    // ========================================================================
    // CONNECTIONS
    // ========================================================================

    _accept(ws, req) {
        ws.clientId = `${this.label}-${++this._clientIdCounter}-${Date.now()}`;
        ws.isAlive  = true;
        // Where the socket came from — the key the login throttle and
        // _shedUnsigned both count by (D18). Through the tunnel it is the
        // visitor's real address from the PROXY header, with IPv6 grouped by
        // /64: one internet host owns 2^64 addresses. NEVER on the LAN, where
        // every device shares the house's one /64.
        ws.via_tunnel = req?.socket?.via_tunnel === true;
        ws.address    = ws.via_tunnel
            ? (req.socket.proxied_address ? visitorKey(req.socket.proxied_address) : null)
            : (req?.socket?.remoteAddress ?? null);
        // Who it has proven to be: { user_id, token } once a command carries a
        // valid token, null until then. Broadcasts skip a socket without one.
        ws.session  = null;
        // The helper app's pass, once redeemed: { user_id, token }. Never both.
        ws.pass     = null;
        ws.unsigned_since = Date.now();
        // The connection under it, told when it signs in (RemoteAccess counts
        // the visitors that have not).
        ws.transport = req?.socket ?? null;
        // Log lines it has cost while not signed in — given back when it does.
        ws.unsigned_lines = 0;
        // Bytes received since its last whole message, while not signed in.
        ws.unsigned_bytes = 0;
        // Messages and pings received while not signed in.
        ws.unsigned_messages = 0;

        this._clients.add(ws);
        this._log(ws, 'INFO', `Connected: ${ws.clientId}${ws.via_tunnel ? ' via tunnel' : ''}`);

        ws.on('pong',    ()     => { ws.isAlive = true; });
        ws.on('ping',    ()     => { this._tooManyUnsigned(ws); });
        ws.on('message', (data) => {
            ws.unsigned_bytes = 0;
            if (!this._tooManyUnsigned(ws)) this._onMessage(ws, data);
        });
        this._capUnread(ws, req?.socket);
        ws.on('close',   ()     => {
            this._clients.delete(ws);
            this._log(ws, 'INFO', `Disconnected: ${ws.clientId}`);
        });
        ws.on('error', (error) => {
            this._log(ws, 'ERROR', `Error (${ws.clientId})`, error);
        });

        this._shedUnsigned(ws.address);
    }

    /**
     * Close a socket that piles up what it sends or what it is owed: an
     * unfinished message before signing in (MAX_UNSIGNED_BYTES), or replies it
     * does not read (_fellBehind). Counted on the raw socket, because ws reports
     * a message only once all of it has been buffered — and answers a ping
     * without reporting it at all.
     */
    _capUnread(ws, socket) {
        if (!socket) return;
        const count = (chunk) => {
            if (this._fellBehind(ws)) { socket.off('data', count); return; }
            if (!this._isStranger(ws)) { ws.unsigned_bytes = 0; return; }
            ws.unsigned_bytes += chunk.length;
            if (ws.unsigned_bytes <= MAX_UNSIGNED_BYTES) return;
            socket.off('data', count);
            this._log(ws, 'WARN', `Closing ${ws.clientId}: a message over ${MAX_UNSIGNED_BYTES} bytes before signing in`);
            ws.terminate();
        };
        socket.on('data', count);
    }

    /**
     * Counts one message from a socket that has not signed in; true past
     * MAX_UNSIGNED_MESSAGES, and it is closed. Still asked after that: one packet
     * carries over a thousand, and ws delivers every one of them.
     */
    _tooManyUnsigned(ws) {
        if (!this._isStranger(ws) || ++ws.unsigned_messages <= MAX_UNSIGNED_MESSAGES) return false;
        if (ws.unsigned_messages === MAX_UNSIGNED_MESSAGES + 1) {
            this._log(ws, 'WARN', `Closing ${ws.clientId}: too many messages before signing in`);
            ws.terminate();
        }
        return true;
    }

    /** True when a socket is too far behind on what it is owed; it is closed. See MAX_UNSIGNED_BACKLOG. */
    _fellBehind(ws) {
        if (ws.bufferedAmount <= (this._isStranger(ws) ? MAX_UNSIGNED_BACKLOG : MAX_BACKLOG)) return false;
        if (ws.readyState === ws.OPEN) {
            this._log(ws, 'WARN', `Closing ${ws.clientId}: it is not reading its replies`);
        }
        ws.terminate();
        return true;
    }

    /**
     * Close the oldest socket that has not signed in when there are too many
     * of them — from this address, or in all. See MAX_UNSIGNED_PER_ADDRESS.
     * At most one per new connection, which is all it takes to hold the line.
     */
    _shedUnsigned(address) {
        // A Set keeps the order things were added in, so the first is the oldest.
        const unsigned = [...this._clients].filter(ws => this._isStranger(ws));
        const same     = unsigned.filter(ws => ws.address === address);
        const oldest   = same.length     > MAX_UNSIGNED_PER_ADDRESS ? same[0]
                       : unsigned.length > MAX_UNSIGNED_TOTAL       ? unsigned[0]
                       : null;
        if (!oldest) return;

        this._log(oldest, 'WARN',
            `Closing ${oldest.clientId}: too many connections that have not signed in`);
        oldest.terminate();          // emits 'close' → removed from _clients
    }

    /**
     * Log a line about a socket — or about a connection refused before it
     * became one (`ws` null). A signed-in socket logs as anything else does; one
     * that has not signed in spends the server's budget for strangers, and past
     * it the line is dropped. See UNSIGNED_LOG_LINES.
     */
    _log(ws, level, message, error) {
        // A DEBUG line with debug off is written nowhere, so it costs nothing.
        if ((ws && !this._isStranger(ws)) || (level === 'DEBUG' && !isDebug())) {
            log(this.app, level, this.label, message, error);
            return;
        }

        const now = Date.now();
        if (now - this._Unsigned_.since > UNSIGNED_LOG_WINDOW_MS) {
            this._Unsigned_ = { since: now, count: 0 };
        }
        this._Unsigned_.count += 1;
        if (ws) ws.unsigned_lines += 1;

        if (this._Unsigned_.count <= UNSIGNED_LOG_LINES) {
            // The message and the error's own text can both be the stranger's.
            const clip = (text) => String(text).slice(0, UNSIGNED_LOG_CHARS);
            log(this.app, level, this.label, clip(message), error ? clip(error.message ?? error) : undefined);
        } else if (this._Unsigned_.count === UNSIGNED_LOG_LINES + 1) {
            log(this.app, 'WARN', this.label,
                `More than ${UNSIGNED_LOG_LINES} log lines this hour from connections that have not signed in — ` +
                `the rest of the hour's are not logged`);
        }
    }

    /** Has it shown neither a valid token nor a helper's pass? */
    _isStranger(ws) {
        return !ws.session && !ws.pass;
    }

    /** It is a stranger no longer: what it cost the strangers' log budget comes back. */
    _giveBackLines(ws) {
        this._Unsigned_.count = Math.max(0, this._Unsigned_.count - ws.unsigned_lines);
        ws.unsigned_lines = 0;
    }

    /** The helper app has redeemed a pass. Held until the socket closes. */
    _holdPass(ws, { user_id, token }) {
        if (!this._isStranger(ws)) {
            const error = new Error('A pairing pass needs a connection of its own');
            error.code = ERRORS.FORBIDDEN;
            throw error;
        }
        this._giveBackLines(ws);
        ws.pass = { user_id, token };
        if (ws.transport) ws.transport.signed_in = true;
    }

    /** A socket has shown a valid token (or lost its session: `user` null). */
    _setSession(ws, user, token) {
        // A pass holder takes no session, whatever was still on its way when it
        // redeemed the pass: it must never hear a broadcast.
        if (ws.pass) return;
        if (user && !ws.session) this._giveBackLines(ws);
        this._holdSession(ws, user
            ? { user_id: user.user_id, name: personName(user), token, expires_at: Date.parse(user.session_expires_at) }
            : null);
    }

    /** The one place a socket's session is set or cleared. */
    _holdSession(ws, session) {
        if (!session && ws.session) {
            ws.unsigned_since    = Date.now();
            ws.unsigned_messages = 0;
        }
        ws.session = session;
        if (ws.transport) ws.transport.signed_in = !!session;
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
                this._log(ws, 'INFO', `Terminating unresponsive client: ${ws.clientId}`);
                ws.terminate();          // emits 'close' → removed from _clients
                continue;
            }
            // Commands check the expiry themselves; one that only listens is
            // caught here, or it would hear broadcasts for as long as it stayed.
            if (ws.session?.expires_at <= Date.now()) {
                this._log(ws, 'INFO', `${ws.clientId}: its session has expired`);
                this._holdSession(ws, null);
            }
            if (this._isStranger(ws) && Date.now() - ws.unsigned_since > MAX_UNSIGNED_MS) {
                this._log(ws, 'INFO', `Closing ${ws.clientId}: it never signed in`);
                ws.close(1008, 'Sign in');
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
        // ★ JSON THAT PARSES IS NOT YET A REQUEST. `null`, a number or a list
        // all parse, and so does a command named by a list — which a lookup
        // would quietly turn into the string inside it (see Commands). Each is
        // refused here, before anything reads a field off it.
        const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
        const { id, command, params, token } = isObject(message) ? message : {};

        const id_ok = (typeof id === 'string' && id.length <= MAX_ID_LENGTH) || typeof id === 'number';
        if (!id || !id_ok || typeof command !== 'string' || !command) {
            this._send(ws, buildError(null, ERRORS.INVALID_REQUEST,
                'Messages must include id and command'));
            return;
        }
        if (command.length > MAX_COMMAND_LENGTH) {
            this._send(ws, buildError(id, ERRORS.UNKNOWN_COMMAND, 'Unknown command'));
            return;
        }

        const asked_at = Date.now();
        try {
            const data = await this.app.Commands.handle(
                command, isObject(params) ? params : {},
                token,
                (text) => this._send(ws, buildProgress(id, text)),
                {
                    socket_id:     ws.clientId,
                    isOpen:        () => ws.readyState === ws.OPEN,
                    // To this socket alone, unasked: only App.BluetoothRelay does.
                    send:          (outgoing) => this._send(ws, outgoing),
                    onClose:       (listener) => {
                        ws.on('close', listener);
                        return () => ws.off('close', listener);
                    },
                    address:       ws.address,
                    via_tunnel:    ws.via_tunnel,
                    has_pass:      !!ws.pass,
                    holdPass:      (Pass_) => this._holdPass(ws, Pass_),
                    end:           () => ws.close(1000, 'Done'),
                    authenticated: (user, valid_token) => this._setSession(ws, user, valid_token),
                }
            );
            this._logDone(ws, command, params, Date.now() - asked_at);
            this._send(ws, buildSuccess(id, data ?? {}));
        } catch (error) {
            // A layer with real context (which device, which command) already
            // logged this one — repeating it here reports a single failure
            // twice, in vaguer terms. The client is still told either way.
            if (!isReported(error)) {
                const refused = _REFUSALS.has(error.code)
                    || (!ws.session && _STRANGER_REFUSALS.has(error.code));
                this._log(ws, refused ? 'WARN' : 'ERROR', `Command error (${command}), ${this._whoAndWhat(ws, command, params)}, ` +
                    `after ${Date.now() - asked_at} ms`, error);
            }
            this._send(ws, buildError(id, error.code || ERRORS.INTERNAL_ERROR, error.message));
        }
    }

    // Who did what to what, and how long it took. A read says nothing unless it
    // was slow: the app sends hundreds an hour.
    _logDone(ws, command, params, ms) {
        const slow = ms > SLOW_COMMAND_MS && !_LONG_COMMANDS.has(command) && !_QUIET_COMMANDS.has(command);
        if (!slow && (isRead(command) || _QUIET_COMMANDS.has(command))) return;
        this._log(ws, slow ? 'INFO' : 'DEBUG',
            `${slow ? 'Slow command: ' : ''}${command}, ${this._whoAndWhat(ws, command, params)}, ${ms} ms`);
    }

    /**
     * The person (or the socket, before anyone has signed in) and the records a
     * command names. ★ Ids only, never another param: those hold passwords, lock
     * codes and what people write. The Organizer's ids would read as its titles.
     */
    _whoAndWhat(ws, command, params) {
        if (!ws.session) return ws.clientId;
        const ids = command.startsWith('organizer.') ? [] : Object.entries(params ?? {})
            .filter(([key]) => /(_cids?|^location_id|user_id)$/.test(key))
            .flatMap(([, value]) => value)
            .filter(value => typeof value === 'string' && /^[\w.:-]{1,120}$/.test(value));
        return [ws.session.name, ...ids.slice(0, 3), ...(ids.length > 3 ? [`${ids.length - 3} more`] : [])].join(', ');
    }

    // ========================================================================
    // SENDING
    // ========================================================================

    _send(ws, message) {
        if (ws.readyState === ws.OPEN && !this._fellBehind(ws)) {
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
     * A person's sockets are closed as well: their app reconnects and is refused
     * at once, rather than at its next command. Signing out leaves the socket
     * open, since it is the one answering.
     *
     * @param {{token?: string, user_id?: string, except_token?: string}} match
     */
    forgetSessions({ token = null, user_id = null, except_token = null } = {}) {
        for (const ws of this._clients) {
            // A pass is worth no more than the session that asked for it.
            if (ws.pass && !(except_token && ws.pass.token === except_token)
                && ((user_id && ws.pass.user_id === user_id) || (token && ws.pass.token === token))) {
                ws.close(1008, 'Signed out');
            }
            if (!ws.session) continue;
            if (except_token && ws.session.token === except_token) continue;
            if (user_id && ws.session.user_id === user_id) {
                this._holdSession(ws, null);
                ws.close(1008, 'Signed out');
            } else if (token && ws.session.token === token) {
                this._holdSession(ws, null);
            }
        }
    }
}
