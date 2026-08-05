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
import { log, buildCid }  from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { buildSuccess, buildError, buildProgress, buildEvent, ERRORS, ORIGIN }
    from '../../../shared/Shared.js';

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

        log(this.app, 'INFO', 'PWA Server', `HTTP/WS listening on port ${this.port}`);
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
    // API ROUTES
    // ========================================================================

    async _handleRequest(req, res) {
        const pathname = req.url.split('?')[0];

        if (req.method === 'POST' && pathname === '/device/action') {
            return await this._routePostDeviceAction(req, res);
        }

        this._serveStatic(req, res);
    }

    _sendJson(res, status, data) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
    }

    _readBody(req) {
        return new Promise((resolve, reject) => {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
                try   { resolve(JSON.parse(body)); }
                catch { reject(new Error('Invalid JSON in request body')); }
            });
            req.on('error', reject);
        });
    }

    async _routePostDeviceAction(req, res) {
        let body;
        try {
            body = await this._readBody(req);
        } catch (err) {
            res.writeHead(400);
            res.end(err.message);
            return;
        }

        const { action_type, cluster_cid, attribute_id, value, command, params } = body;

        this.app.EventLog.record({
            event_id:   buildCid(ENTITY.EVENT),
            event_type:   'user_action',
            source:       'user',
            initiated_by: ORIGIN.UI,
            target_cid:   cluster_cid,
            metadata:   {
                action_type,
                command:      command      ?? null,
                attribute_id: attribute_id ?? null,
                value:        value        ?? null,
                ip_address:   req.socket.remoteAddress,
                interface:    'web',
            },
        });

        let result;
        try {
            if (action_type === 'write_attribute') {
                result = await this.app.DeviceService.writeClusterAttribute(
                    cluster_cid, attribute_id, value, 'client'
                );
            } else if (action_type === 'invoke_command') {
                result = await this.app.DeviceService.processClusterCommand(
                    cluster_cid, command, params ?? null, 'client'
                );
            } else {
                res.writeHead(400);
                res.end(`Unknown action_type: ${action_type}`);
                return;
            }
        } catch (err) {
            log(this.app, 'ERROR', 'PwaServer', `POST /device/action: ${err.message}`);
            res.writeHead(500);
            res.end(err.message);
            return;
        }

        // Commands resolve on the adapter ack and always return a status object
        // ('sent' | 'already_in_state' | 'suppressed_override'). The resulting state
        // change is delivered separately through the normal attribute-change
        // broadcast, so there is nothing further to await here.
        this._sendJson(res, 200, result);
    }

    // ========================================================================
    // WEBSOCKET
    // ========================================================================

    _onConnection(ws) {
        this._clients.add(ws);
        log(this.app, 'INFO', 'PwaServer', 'PWA client connected');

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
            if (ws.readyState === ws.OPEN) ws.send(message);
        }
    }
}
