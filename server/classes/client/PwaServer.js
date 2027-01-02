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
import { webManifest, MANIFEST_PATH } from '../../../shared/Manifest.js';

// What a visitor through the tunnel gets before its socket is the app's own (a
// WebSocket): this long for its first whole request, and this long in all. The
// second is what a slow phone needs to download the app, several times over.
const _TUNNEL_REQUEST_MS = 30_000;
const _TUNNEL_HTTP_MS    = 5 * 60_000;

// Requests one connection may have waiting for an answer. A browser sends the
// next only when it has the last; the rest of the number is room for timing.
const _MAX_UNANSWERED    = 4;

// The built client is a few MB. Past this the kept files are dropped and read again.
const _FILES_MAX_BYTES   = 64 * 1024 * 1024;

const MIME_TYPES = {
    '.html':        'text/html',
    '.js':          'text/javascript',
    '.css':         'text/css',
    '.json':        'application/json',
    '.png':         'image/png',
    '.ico':         'image/x-icon',
    '.svg':         'image/svg+xml',
    '.webmanifest': 'application/manifest+json',
    '.woff2':       'font/woff2',
    // The helper app (public/helper): some browsers will not offer to install an
    // app served as plain bytes.
    '.apk':         'application/vnd.android.package-archive',
};

export class PwaServer extends SocketHub {
    constructor(app, config = {}) {
        super(app, 'PwaServer');
        this.port    = config.port    || 8443;
        this.pwaDir  = config.pwaDir;
        this.tls     = config.tls ?? null;
        this.secure  = false;   // set by start(): whether HTTPS actually came up
        this._FILES      = new Map();   // file path -> { stamp, data } (a promise of the bytes)
        this._file_bytes = 0;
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

    /**
     * The server remote visitors reach (design/Remote_Access_Design.md §4.3
     * item 1): the SAME files, headers and WebSocket hub as the port above, so
     * a phone away from home gets exactly the app it gets at home.
     *
     * It binds no port. RemoteAccess ends each visitor's TLS with the server's
     * certificate and emits the decrypted socket here, which is why this is a
     * plain http.Server — and why the socket a request arrives on carries the
     * tunnel's marks (`via_tunnel`, `proxied_address`) for SocketHub to read.
     * Every response is HTTPS to the visitor, so it gets HSTS.
     *
     * ★★ IT NEVER LISTENS, SO NODE'S OWN TIMEOUTS NEVER RUN: http.Server starts
     * the timer behind headersTimeout and requestTimeout on 'listening'. A
     * visitor that finished its TLS handshake and sent nothing was held for
     * ever, and the relay carries a fixed number per house. Hence _holdToTime.
     */
    tunnelServer() {
        if (this._Tunnel) return this._Tunnel;
        const Server_ = http.createServer((req, res) => this._serveStatic(req, res, true));
        this._holdToTime(Server_);
        this._serveAlso(new WebSocketServer({ server: Server_, ...this._socketOptions() }));
        this._Tunnel = Server_;
        return Server_;
    }

    /**
     * Ends a visitor that does not get to a request in time, or is still plain
     * HTTP long after. A socket that becomes a WebSocket is let go of here;
     * SocketHub has its own rules for one that never signs in.
     */
    _holdToTime(Server_) {
        Server_.on('connection', (socket) => {
            const first = setTimeout(() => socket.destroy(), _TUNNEL_REQUEST_MS);
            const whole = setTimeout(() => socket.destroy(), _TUNNEL_HTTP_MS);
            socket.once('close', () => { clearTimeout(first); clearTimeout(whole); });
            socket._endHold = (upgraded) => { clearTimeout(first); if (upgraded) clearTimeout(whole); };
        });
        Server_.on('request', (req) => req.socket._endHold?.(false));
        Server_.on('upgrade', (req) => req.socket._endHold?.(true));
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

    /**
     * A file's bytes, kept in memory and shared by every response that sends it.
     *
     * ★★ SHARED, NOT READ PER REQUEST. Each request used to read its own copy and
     * hold it until the visitor took it, so 62 KB of requests for the largest
     * file, from someone who never read an answer and never signed in, held over
     * 1 GB (2026-12-02). Read again when the file changes, so a rebuild needs no
     * restart.
     */
    async _file(file_path) {
        const Stat_ = await fs.promises.stat(file_path);
        if (!Stat_.isFile()) throw new Error('not a file');
        const stamp = `${Stat_.mtimeMs}:${Stat_.size}`;

        const Kept_ = this._FILES.get(file_path);
        if (Kept_?.stamp === stamp) return Kept_.data;

        if (this._file_bytes + Stat_.size > _FILES_MAX_BYTES) {
            this._FILES.clear();
            this._file_bytes = 0;
        }
        const Entry_ = { stamp, data: fs.promises.readFile(file_path) };
        this._FILES.set(file_path, Entry_);
        this._file_bytes += Stat_.size;
        Entry_.data.catch(() => { if (this._FILES.get(file_path) === Entry_) this._FILES.delete(file_path); });
        return Entry_.data;
    }

    /**
     * False when this connection already has too many requests unanswered; it is
     * closed. One packet can carry over a thousand, and each would be taken up
     * before the first was answered. Every request in it arrives here even after
     * the close, hence the `destroyed` test.
     */
    _takesRequest(req, res) {
        const { socket } = req;
        if (socket.destroyed) return false;
        if ((socket._unanswered ?? 0) >= _MAX_UNANSWERED) {
            socket.destroy();
            return false;
        }
        socket._unanswered = (socket._unanswered ?? 0) + 1;
        res.once('close', () => { socket._unanswered--; });
        return true;
    }

    _serveStatic(req, res, secure = this.secure) {
        if (!this._takesRequest(req, res)) return;
        const pathname = req.url.split('?')[0];

        // The manifest names THIS server (shared/Manifest.js), so it is built
        // from config on every request rather than read from the build.
        if (pathname === MANIFEST_PATH) {
            res.writeHead(200, {
                'Content-Type':  MIME_TYPES['.webmanifest'],
                'Cache-Control': 'no-cache',
                ..._securityHeaders(req, secure),
            });
            res.end(JSON.stringify(webManifest(this.app.config?.server_name)));
            return;
        }

        const safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
        let   filePath = path.join(this.pwaDir, safePath === '/' ? 'index.html' : safePath);

        if (!filePath.startsWith(this.pwaDir)) {
            res.writeHead(403);
            res.end();
            return;
        }

        const ext      = path.extname(filePath);
        const mimeType = MIME_TYPES[ext] || 'application/octet-stream';

        this._file(filePath).then((data) => {
            // sw.js must never be cached — the browser must always fetch the
            // latest version so it can detect updates.
            //
            // /assets/ is the build's content-hashed output: a changed file gets
            // a new name, so a name is never served with two contents and the
            // browser may keep it for good. Only these, never index.html, which
            // is what points at the new names. ★ Without this a plain-HTTP page
            // (no service worker) downloaded every bundle and every image over
            // 4 KB again on each refresh — no-cache with no validator to check
            // against is a full download — so those images drew a beat after
            // the rest of the page, while the ones Vite had inlined did not.
            //
            // Everything else revalidates on each request.
            const cacheControl = path.basename(filePath) === 'sw.js'
                ? 'no-store'
                : safePath.startsWith(`${path.sep}assets${path.sep}`)
                    ? 'public, max-age=31536000, immutable'
                    : 'no-cache';
            res.writeHead(200, {
                'Content-Type':  mimeType,
                'Cache-Control': cacheControl,
                ..._securityHeaders(req, secure),
            });
            res.end(data);
        }).catch(() => {
            if (res.headersSent) return res.destroy();
            res.writeHead(404);
            res.end('Not found');
        });
    }
}

// A Host header this server can name in a policy: a DNS name or IPv4 address
// with an optional port. An IPv6 literal cannot be written in a CSP source, so
// it gets none, and 'self' alone answers for it.
const _POLICY_HOST = /^[a-z0-9.-]+(:\d{1,5})?$/i;

/**
 * The headers every file is served with. The sign-in page is meant to face
 * the internet once remote access is on (design/Remote_Access_Design.md, D21),
 * so the policy is written for a stranger, not for the Wi-Fi.
 *
 *   script-src 'self'  — the real protection: no inline or foreign script runs,
 *                        so injected markup cannot become code. The built page
 *                        has one external module script and nothing inline.
 *   style-src          — 'unsafe-inline' stays: index.html's body carries a style
 *                        attribute, and icons are injected as SVG markup — none
 *                        carries one today, but one that did would lose it
 *                        silently. No foreign source: the font is bundled
 *                        (client/src/fonts/), so a phone contacts nothing
 *                        but the server.
 *   media-src blob:    — the New Sound sheet plays a recording before it is
 *                        saved, from an object URL in the page's own memory.
 *                        Without it, default-src refuses it, and the sheet's ▶
 *                        plays nothing.
 *   connect-src        — the socket is named explicitly: not every browser reads
 *                        'self' as covering ws:/wss:, and a refused socket is the
 *                        whole app gone. The same host on any port, where the
 *                        page was opened by port: after the port is changed the
 *                        page asks the new one until it answers
 *                        (client useServerMove.jsx).
 *   frame-ancestors    — never drawn inside another site's page, where a
 *                        HOLD-to-fire tile is exactly what clickjacking aims at.
 *                        X-Frame-Options says the same to older browsers.
 *   nosniff            — a file is only ever what its extension says.
 *   no-referrer        — the server's address never leaves in a Referer header.
 *   HSTS               — HTTPS only (a header sent over plain HTTP is ignored);
 *                        no includeSubDomains/preload, which would bind every
 *                        name under the domain (spec §13).
 */
function _securityHeaders(req, secure) {
    const host   = req.headers.host ?? '';
    const named  = _POLICY_HOST.test(host);
    const socket = named ? ` ws://${host} wss://${host}` : '';
    const [hostname, port] = host.split(':');
    const moved  = named && port ? ` ${secure ? 'https' : 'http'}://${hostname}:*` : '';
    const policy = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        `connect-src 'self'${socket}${moved}`,
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'self'",
    ].join('; ');
    return {
        'Content-Security-Policy': policy,
        'X-Content-Type-Options':  'nosniff',
        'X-Frame-Options':         'SAMEORIGIN',
        'Referrer-Policy':         'no-referrer',
        ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    };
}
