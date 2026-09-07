// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CLIENT CONNECTOR
// ============================================================================
// WebSocket transport layer for remote client connections.
// Responsibilities:
//   - Connection lifecycle (accept, track, close)
//   - Inbound message parsing and routing to Commands
//   - Outbound response and event broadcasting
//
// Does NOT know about:
//   - Domain logic (devices, routines, modes)
//   - Protocol adapters
//   - Command handling (that's Commands.js)
// ============================================================================

import { WebSocketServer, WebSocket } from 'ws';
import https from 'https';
import fs   from 'fs';
import { ERRORS, buildSuccess, buildError, buildProgress, buildEvent }
                                      from '../../../shared/Shared.js';
import { log, isReported }            from '../../../shared/Utils.js';
import { isBackedUp }                 from './Backpressure.js';

export class ClientConnector {
    constructor(app, config = {}) {
        this.app  = app;
        this.port = config.port || 8080;

        this._Wss               = null;
        this._clients           = new Set();
        this._clientIdCounter   = 0;
        this._heartbeatInterval = null;
    }

    // ========================================================================
    // SERVER LIFECYCLE
    // ========================================================================

    async start() {
        return new Promise((resolve, reject) => {
            try {
                // If cert/key paths are configured, create a secure WSS server.
                // Otherwise fall back to plain WS (console client, local dev).
                if (this.app.config.certPath && this.app.config.keyPath) {
                    const httpsServer = https.createServer({
                        cert: fs.readFileSync(this.app.config.certPath),
                        key:  fs.readFileSync(this.app.config.keyPath),
                    });
                    this._Wss = new WebSocketServer({ server: httpsServer });
                    httpsServer.listen(this.port, () => {
                        log(this.app, 'INFO', 'ClientConnector', `Clients can connect to wss://localhost:${this.port}`);
                        resolve();
                    });
                    httpsServer.on('error', (error) => {
                        log(this.app, 'ERROR', 'ClientConnector', 'WebSocket server error', error);
                        reject(error);
                    });
                } else {
                    this._Wss = new WebSocketServer({ port: this.port });
                    this._Wss.on('error', (error) => {
                        log(this.app, 'ERROR', 'ClientConnector', 'WebSocket server error', error);
                        reject(error);
                    });
                    log(this.app, 'INFO', 'ClientConnector', `Clients can connect to ws://localhost:${this.port}`);
                    resolve();
                }

                this._Wss.on('connection', (ws) => this._handleConnection(ws));

                // Ping all clients every 30 s. Any client that does not pong
                // before the next ping is terminated — this cleans up zombie
                // connections from mobile browsers that background without
                // sending a proper WebSocket CLOSE frame.
                this._heartbeatInterval = setInterval(() => this._heartbeat(), 30_000);

            } catch (error) {
                log(this.app, 'ERROR', 'ClientConnector', 'Failed to start server', error);
                reject(error);
            }
        });
    }

    async stop() {
        clearInterval(this._heartbeatInterval);
        this._heartbeatInterval = null;

        this._clients.forEach(client => {
            if (client.readyState === WebSocket.OPEN) {
                client.close(1000, 'Server shutting down');
            }
        });
        this._clients.clear();

        if (this._Wss) {
            await new Promise(resolve => this._Wss.close(resolve));
            this._Wss = null;
        }
    }

    // ========================================================================
    // CONNECTION HANDLING
    // ========================================================================

    _handleConnection(ws) {
        const clientId = `client-${++this._clientIdCounter}-${Date.now()}`;
        ws.clientId    = clientId;
        ws.isAlive     = true;

        log(this.app, 'INFO', 'ClientConnector', `Connected: ${clientId}`);
        this._clients.add(ws);

        ws.on('pong', () => { ws.isAlive = true; });

        ws.on('message', async (data) => {
            try {
                const message = JSON.parse(data.toString());
                await this._handleMessage(ws, message);
            } catch (error) {
                this._send(ws, buildError(null, ERRORS.INVALID_REQUEST, error.message));
            }
        });

        ws.on('close', () => {
            log(this.app, 'INFO', 'ClientConnector', `Disconnected: ${clientId}`);
            this._clients.delete(ws);
        });

        ws.on('error', (error) => {
            log(this.app, 'ERROR', 'ClientConnector', `Error (${clientId})`, error);
        });
    }

    // ========================================================================
    // MESSAGE ROUTING
    // ========================================================================
    // Every inbound client message is a REQUEST: { id, command, params }

    async _handleMessage(ws, message) {
        const { id, command, params } = message;

        if (!id || !command) {
            this._send(ws, buildError(null, ERRORS.INVALID_REQUEST,
                'Messages must include id and command'));
            return;
        }

        if (command !== 'system.ping') {
            log(this.app, 'DEBUG', 'ClientConnector', `${ws.clientId}: ${command}`);
        }

        try {
            const data = await this.app.Commands.handle(
                command, params || {},
                message.token,
                (msg) => this.sendProgress(ws, id, msg)
            );
            this.sendResponse(ws, id, data ?? {});
        } catch (error) {
            // A layer with real context (which device, which command) already
            // logged this one — repeating it here reports a single failure
            // twice, in vaguer terms. The client is still told either way.
            if (!isReported(error)) {
                const level = error.code === ERRORS.FORBIDDEN ? 'WARN' : 'ERROR';
                log(this.app, level, 'ClientConnector', `Command error (${command})`, error);
            }
            this.sendError(ws, id, error.code || ERRORS.INTERNAL_ERROR, error.message);
        }
    }

    // ========================================================================
    // SENDING RESPONSES (Server → requesting client)
    // ========================================================================

    _send(ws, message) {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(message));
        }
    }

    sendResponse(ws, id, data) {
        this._send(ws, buildSuccess(id, data));
    }

    sendError(ws, id, code, message) {
        this._send(ws, buildError(id, code, message));
    }

    sendProgress(ws, id, message) {
        this._send(ws, buildProgress(id, message));
    }

    // ========================================================================
    // BROADCASTING EVENTS (Server → all connected clients)
    // ========================================================================

    broadcastEvent(eventName, data = {}) {
        const message = JSON.stringify(buildEvent(eventName, data));
        for (const client of this._clients) {
            if (client.readyState !== WebSocket.OPEN) continue;
            // A socket whose peer stopped reading stays OPEN for minutes while
            // ws buffers everything we write to it. See Backpressure.js.
            if (isBackedUp(this.app, client, 'ClientConnector')) continue;
            client.send(message);
        }
    }

    // ========================================================================
    // HEARTBEAT
    // ========================================================================

    _heartbeat() {
        for (const ws of this._clients) {
            if (!ws.isAlive) {
                log(this.app, 'INFO', 'ClientConnector', `Terminating unresponsive client: ${ws.clientId}`);
                ws.terminate();
                continue;
            }
            ws.isAlive = false;
            ws.ping();
        }
    }

    // ========================================================================
    // STATE
    // ========================================================================

    getClientCount() {
        return this._clients.size;
    }
}