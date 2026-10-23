// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PWA SERVER
// ============================================================================
// Serves the built client over HTTP on config.pwaPort (8443 by default) and
// takes the WebSocket back on the same port, so the app's socket always follows
// wherever the server is reachable — including through a reverse proxy or a
// Tailscale endpoint, with no baked-in port to drift.
//
// ★★ THIS IS WHERE THE REAL CLIENTS ARE. ClientConnector (config.port) is the
// dev origin; in production every phone and browser connects back here. That is
// why the socket half of this file is now SocketHub's, shared with
// ClientConnector: when the two were written separately, every difference
// between them landed on this one — the busier one — and none of them were
// decisions. See SocketHub's header for the list.
//
// What is left here is the part that genuinely is not a socket: binding a port
// and serving files.
// ============================================================================

import http                from 'http';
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
        this.certDir = config.certDir;
    }

    async start() {
        const Http = http.createServer((req, res) => this._serveStatic(req, res));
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

        log(this.app, 'INFO', 'PWA Server', `HTTP/WS listening on port ${this.port}`);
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
            res.writeHead(200, { 'Content-Type': mimeType, 'Cache-Control': cacheControl });
            res.end(data);
        });
    }
}
