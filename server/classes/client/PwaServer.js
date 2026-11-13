// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PWA SERVER
// ============================================================================
// Serves the built client over HTTP — or HTTPS when config.tls names a
// certificate — on config.pwaPort (8443 by default) and takes the WebSocket
// back on the same port, so the app's socket always follows
// wherever the server is reachable — including through a reverse proxy or a
// Tailscale endpoint, with no baked-in port to drift.
//
// ★★ THIS IS THE ONLY TRANSPORT. Every phone, browser, the MCP bridge and the
// Vite dev client connect here; the socket half lives in SocketHub.
//
// What is left here is the part that genuinely is not a socket: binding a port
// and serving files.
//
// ★★ TLS IS OPT-IN, AND NEVER PICKED UP BY ITSELF. A certificate only helps if
// the browser TRUSTS it: a self-signed one shows every device a warning and,
// worse, an origin with a certificate error may not register a service worker,
// so offline notes stop working. The repo's old certs/ holds exactly such a
// certificate, which is why nothing here looks for files — `tls.cert_path` and
// `tls.key_path` must both be set, to a certificate the clients trust (your
// own domain's, or `tailscale cert`). Plain HTTP on the LAN is the accepted
// default; Tailscale (`tailscale serve`) is the documented way to encrypt.
//
// A certificate that cannot be read falls back to HTTP, loudly, rather than
// refusing to start: a server that will not boot cannot be reached to fix the
// setting, and anyone who can delete its files already has the machine.
// ============================================================================

import http                from 'http';
import https               from 'https';
import fs                  from 'fs';
import path                from 'path';
import { WebSocketServer } from 'ws';
import { log }             from '../../../shared/Utils.js';
import { SocketHub }       from './SocketHub.js';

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

export class PwaServer extends SocketHub {
    constructor(app, config = {}) {
        super(app, 'PwaServer');
        this.port    = config.port    || 8443;
        this.pwaDir  = config.pwaDir;
        this.tls     = config.tls ?? null;
        this.secure  = false;   // set by start(): whether HTTPS actually came up
    }

    // The key and certificate config.tls names, or null for plain HTTP.
    _tlsOptions() {
        const { cert_path, key_path } = this.tls ?? {};
        if (!cert_path && !key_path) return null;
        if (!cert_path || !key_path) {
            log(this.app, 'ERROR', 'PWA Server', 'tls needs both cert_path and key_path — serving plain HTTP');
            return null;
        }
        try {
            return { cert: fs.readFileSync(path.resolve(cert_path)), key: fs.readFileSync(path.resolve(key_path)) };
        } catch (err) {
            log(this.app, 'ERROR', 'PWA Server', `Cannot read the TLS certificate (${err.message}) — serving plain HTTP`);
            return null;
        }
    }

    async start() {
        const handler = (req, res) => this._serveStatic(req, res);
        const Tls_    = this._tlsOptions();
        let   Http    = null;
        if (Tls_) {
            try {
                Http = https.createServer(Tls_, handler);
            } catch (err) {
                // A key that does not match the certificate throws here.
                log(this.app, 'ERROR', 'PWA Server', `The TLS certificate was refused (${err.message}) — serving plain HTTP`);
            }
        }
        this.secure = !!Http;
        Http ??= http.createServer(handler);
        const Wss  = new WebSocketServer({ server: Http, ...this._socketOptions() });

        // ⚠ listen()'s callback is the 'listening' event — it is NEVER given an
        // error. A failed bind (port in use, privileged port, unprivileged
        // process) emits 'error' instead, and with no handler that is an
        // UNCAUGHT exception rather than this promise rejecting: the process
        // died somewhere else entirely, reported as a crash rather than as the
        // bad port it was. Handle the event, and settle once either way.
        await new Promise((resolve, reject) => {
            const onError = (err) => {
                Http.removeListener('listening', onListening);
                reject(new Error(`PWA server cannot bind port ${this.port}: ${err?.code ?? err?.message}`));
            };
            const onListening = () => {
                Http.removeListener('error', onError);
                resolve();
            };
            Http.once('error', onError);
            Http.once('listening', onListening);
            Http.listen(this.port);
        });

        this._serve(Wss, Http);

        log(this.app, 'INFO', 'PWA Server', this.secure
            ? `HTTPS/WSS listening on port ${this.port}`
            : `HTTP/WS listening on port ${this.port}`);
    }

    // ========================================================================
    // STATIC FILE SERVING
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
            // nosniff: a file is only ever what its extension says.
            // frame-ancestors: the app is never drawn inside another site's page,
            // where a HOLD-to-fire tile is exactly what clickjacking aims at.
            res.writeHead(200, {
                'Content-Type':            mimeType,
                'Cache-Control':           cacheControl,
                'X-Content-Type-Options':  'nosniff',
                'Content-Security-Policy': "frame-ancestors 'self'",
                'X-Frame-Options':         'SAMEORIGIN',
            });
            res.end(data);
        });
    }
}
