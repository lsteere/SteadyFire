// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CLIENT CONNECTOR
// ============================================================================
// The WebSocket transport on config.port (8080 by default) — plain ws, or wss
// when cert/key paths are configured. This is the origin the Vite dev server's
// browser connects to; in a production build the client takes its socket back
// from the origin it was served from, which is PwaServer.
//
// Everything a transport does once it HAS a socket — connection tracking, the
// heartbeat, routing to Commands.handle, broadcasting — lives in SocketHub, so
// the two transports cannot answer the same question differently. All that is
// left here is binding a port.
//
// Does NOT know about:
//   - Domain logic (devices, routines, modes)
//   - Protocol adapters
//   - Command handling (that's Commands.js)
// ============================================================================

import { WebSocketServer } from 'ws';
import https               from 'https';
import fs                  from 'fs';
import { log }             from '../../../shared/Utils.js';
import { SocketHub }       from './SocketHub.js';

export class ClientConnector extends SocketHub {
    constructor(app, config = {}) {
        super(app, 'ClientConnector');
        this.port = config.port || 8080;
    }

    async start() {
        return new Promise((resolve, reject) => {
            try {
                // If cert/key paths are configured, create a secure WSS server.
                // Otherwise fall back to plain WS (local dev).
                if (this.app.config.certPath && this.app.config.keyPath) {
                    const httpsServer = https.createServer({
                        cert: fs.readFileSync(this.app.config.certPath),
                        key:  fs.readFileSync(this.app.config.keyPath),
                    });
                    const Wss = new WebSocketServer({ server: httpsServer, ...this._socketOptions() });
                    httpsServer.listen(this.port, () => {
                        log(this.app, 'INFO', 'ClientConnector', `Clients can connect to wss://localhost:${this.port}`);
                        resolve();
                    });
                    httpsServer.on('error', (error) => {
                        log(this.app, 'ERROR', 'ClientConnector', 'WebSocket server error', error);
                        reject(error);
                    });
                    // Passed as the second argument so stop() closes the
                    // LISTENER as well: closing the WebSocketServer alone left
                    // this port bound for the life of the process.
                    this._serve(Wss, httpsServer);
                } else {
                    const Wss = new WebSocketServer({ port: this.port, ...this._socketOptions() });
                    Wss.on('error', (error) => {
                        log(this.app, 'ERROR', 'ClientConnector', 'WebSocket server error', error);
                        reject(error);
                    });
                    log(this.app, 'INFO', 'ClientConnector', `Clients can connect to ws://localhost:${this.port}`);
                    this._serve(Wss);
                    resolve();
                }
            } catch (error) {
                log(this.app, 'ERROR', 'ClientConnector', 'Failed to start server', error);
                reject(error);
            }
        });
    }
}
