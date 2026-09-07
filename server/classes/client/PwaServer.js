// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PWA SERVER
// ============================================================================
// Serves the Progressive Web App over HTTPS on port 8443 and exposes a WSS
// endpoint on the same port. Runs independently of ClientConnector (port 8080).
//
// Self-signed cert lives at /certs/key.pem and /certs/cert.pem relative
// to the project root. Generated during setup via openssl.
// ============================================================================

// import https             from 'https';
import http              from 'http';
import fs                from 'fs';
import path              from 'path';
import { WebSocketServer } from 'ws';
import { log }            from '../../../shared/Utils.js';
import { isBackedUp }     from './Backpressure.js';
import { buildSuccess, buildError, buildProgress, buildEvent, ERRORS }
    from '../../../shared/Shared.js';

// Ping cadence for the client heartbeat. One missed pong terminates, so a dead
// socket is reclaimed within two rounds. Matches ClientConnector.
const HEARTBEAT_MS = 30_000;

const MIME_TYPES = {
    '.html':        'text/html',
    '.js':          'text/javascript',
    '.css':         'text/css',
    '.json':        'application/json',
    '.png':         'image/png',
    '.ico':         'image/x-icon',
    '.svg':         'image/svg+xml',
    '.webmanifest': 'application/manifest+json',
};

export class PwaServer {
    constructor(app, config = {}) {
        this.app     = app;
        this.port    = config.port    || 8443;
        this.pwaDir  = config.pwaDir;
        this.certDir = config.certDir;
        this._Http    = null;
        this._Wss     = null;
        this._clients = new Set();
        this._heartbeatInterval = null;
    }

    async start() {
        // const key  = fs.readFileSync(path.join(this.certDir, 'key.pem'));
        // const cert = fs.readFileSync(path.join(this.certDir, 'cert.pem'));

        // this._Http = https.createServer({ key, cert }, (req, res) => {
        this._Http = http.createServer((req, res) => {
            this._handleRequest(req, res);
        });

        this._Wss = new WebSocketServer({ server: this._Http });
        this._Wss.on('connection', (ws) => this._onConnection(ws));

        // ⚠ listen()'s callback is the 'listening' event — it is NEVER given an
        // error. A failed bind (port in use, privileged port, unprivileged
        // process) emits 'error' instead, and with no handler that is an
        // UNCAUGHT exception rather than this promise rejecting: the process
        // died somewhere else entirely, reported as a crash rather than as the
        // bad port it was. Handle the event, and settle once either way.
        await new Promise((resolve, reject) => {
            const onError = (err) => {
                this._Http.removeListener('listening', onListening);
                reject(new Error(`PWA server cannot bind port ${this.port}: ${err?.code ?? err?.message}`));
            };
            const onListening = () => {
                this._Http.removeListener('error', onError);
                resolve();
            };
            this._Http.once('error', onError);
            this._Http.once('listening', onListening);
            this._Http.listen(this.port);
        });

        // ★★ THIS IS WHERE THE REAL CLIENTS ARE, so this is where the heartbeat
        // has to be. ClientConnector (port 8080, console/dev) had one and this
        // did not, but in production the PWA connects back to the origin it was
        // served from — here. A phone that backgrounds mid-session never sends a
        // CLOSE frame, so its socket stayed in _clients for the life of the
        // process and every broadcast was written into it; the client even
        // ASSUMES this exists (useWebSocket's LONG_HIDE_MS reasons about "the
        // server's heartbeat has almost certainly killed the socket"). Without
        // it, zombie sockets accumulated forever and the events queued behind
        // each one were held in memory until the kernel gave up, minutes later,
        // per write.
        this._heartbeatInterval = setInterval(() => this._heartbeat(), HEARTBEAT_MS);
        this._heartbeatInterval.unref?.();

        log(this.app, 'INFO', 'PWA Server', `HTTP/WS listening on port ${this.port}`);
    }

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
     * Ping every client; terminate any that did not pong since the last round.
     * The only thing that reclaims a socket whose peer vanished without closing.
     */
    _heartbeat() {
        for (const ws of this._clients) {
            if (!ws.isAlive) {
                log(this.app, 'INFO', 'PwaServer', 'Terminating unresponsive PWA client');
                ws.terminate();          // emits 'close' → removed from _clients
                continue;
            }
            ws.isAlive = false;
            ws.ping();
        }
    }

    // ========================================================================
    // STATIC FILE SERVING
    // ========================================================================

    _serveStatic(req, res) {
        const pathname = req.url.split('?')[0];
        const safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
        let   filePath = path.join(this.pwaDir, safePath === '/' ? 'index.html' : safePath);

        if (!filePath.startsWith(this.pwaDir)) {
            res.writeHead(403);
            res.end();
            return;
        }

        const ext      = path.extname(filePath);
        const mimeType = MIME_TYPES[ext] || 'application/octet-stream';

        fs.readFile(filePath, (err, data) => {
            if (err) {
                res.writeHead(404);
                res.end('Not found');
                return;
            }
            // sw.js must never be cached — the browser must always fetch the
            // latest version so it can detect updates. Everything else uses
            // no-cache (revalidate on each request) since the service worker
            // handles offline caching itself.
            const cacheControl = path.basename(filePath) === 'sw.js'
                ? 'no-store'
                : 'no-cache';
            res.writeHead(200, { 'Content-Type': mimeType, 'Cache-Control': cacheControl });
            res.end(data);
        });
    }

    // ========================================================================
    // REQUEST ROUTING
    // ========================================================================
    //
    // ⛔ THERE IS NO JSON API HERE, AND THERE MUST NOT BE A SECOND ONE. A
    // `POST /device/action` used to live here and drove writeClusterAttribute /
    // processClusterCommand directly — with NO token, no session and no
    // capability check, while the WebSocket beside it routed every command
    // through Commands.handle for exactly those checks. Anyone who could reach
    // this port could operate any device on it, locks included. It also read
    // its body with an unbounded `body += chunk`, so one streamed request could
    // exhaust the server's memory.
    //
    // It was removed rather than authenticated: nothing called it (it was a
    // leftover of the old client/pwa/ shell), and device control is already
    // expressed once, on the socket, with the checks. Adding auth to a
    // duplicate path would have kept two ways to do one thing — and the second
    // one is where the next gap goes unnoticed. A future HTTP endpoint belongs
    // behind Commands.handle with a token, and must cap what it will read.
    _handleRequest(req, res) {
        this._serveStatic(req, res);
    }

    // ========================================================================
    // WEBSOCKET
    // ========================================================================

    _onConnection(ws) {
        ws.isAlive = true;
        this._clients.add(ws);
        log(this.app, 'INFO', 'PwaServer', 'PWA client connected');

        ws.on('pong', () => { ws.isAlive = true; });
        ws.on('message', (data) => this._onMessage(ws, data));
        ws.on('close',   ()     => {
            this._clients.delete(ws);
            log(this.app, 'INFO', 'PwaServer', 'PWA client disconnected');
        });
        ws.on('error', (err) => {
            log(this.app, 'ERROR', 'PwaServer', `WebSocket error: ${err.message}`);
        });
    }

    _onMessage(ws, data) {
        let message;
        try {
            message = JSON.parse(data.toString());
        } catch {
            return;
        }
        if (message.command && message.id) {
            this._handleCommand(ws, message);
        }
    }

    async _handleCommand(ws, message) {
        const { id, command, params = {} } = message;

        // system.ping is a 10s transport liveness probe — suppress it from the
        // debug log the way ClientConnector does, or it drowns everything else.
        if (command !== 'system.ping') {
            log(this.app, 'DEBUG', 'PwaServer', `${command}`);
        }

        try {
            const data = await this.app.Commands.handle(
                command, params,
                message.token,
                (msg) => this._send(ws, buildProgress(id, msg))
            );
            this._send(ws, buildSuccess(id, data ?? {}));
        } catch (error) {
            const level = error.code === ERRORS.FORBIDDEN ? 'WARN' : 'ERROR';
            log(this.app, level, 'PwaServer', `Command failed: ${command}: ${error.message}`);
            this._send(ws, buildError(id, error.code || 'COMMAND_FAILED', error.message));
        }
    }

    _send(ws, message) {
        if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify(message));
        }
    }

    broadcastEvent(event, data) {
        const message = JSON.stringify(buildEvent(event, data));
        for (const ws of this._clients) {
            if (ws.readyState !== ws.OPEN) continue;
            if (isBackedUp(this.app, ws, 'PwaServer')) continue;
            ws.send(message);
        }
    }
}
