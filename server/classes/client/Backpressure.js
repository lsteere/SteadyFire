// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BACKPRESSURE
// ============================================================================
// The one rule for "is this socket still keeping up", used by SocketHub on
// behalf of both WebSocket transports (ClientConnector and PwaServer).
//
// ★★ AN OPEN SOCKET IS NOT A DRAINING ONE. Both broadcasters checked
// readyState === OPEN and sent, which is true of a socket whose peer has
// silently stopped reading — a phone that walked out of wifi mid-session. The
// ws library buffers every unsent frame in memory, and the kernel will not
// declare the connection dead for minutes, so a house broadcasting an event per
// attribute change piles that whole stream into the buffer of a client that is
// never going to read it. The heartbeat reclaims the socket eventually; this
// bounds what it can cost in the meantime.
//
// ★ SKIPPING A BROADCAST IS SAFE, which is why the answer is to drop rather
// than to queue. Every event on this channel is a hint that something changed —
// the client re-fetches the record it cares about — so a client that missed
// some while wedged is correct again the moment it reads anything. A client
// this far behind is, in practice, already gone.
// ============================================================================

import { log } from '../../../shared/Utils.js';

// How much unsent data marks a socket as not keeping up. Generous beside a
// typical event (a few hundred bytes) and small beside the memory that matters.
const MAX_BUFFERED_BYTES = 1024 * 1024;

/**
 * True when this socket has fallen too far behind to be worth sending to.
 * Terminates it on the way out — a socket a megabyte behind is not going to
 * recover, and leaving it open only lets the next broadcast ask again.
 *
 * @param {object} app
 * @param {WebSocket} ws
 * @param {string} who  - caller name, for the log line
 */
export function isBackedUp(app, ws, who) {
    if ((ws.bufferedAmount ?? 0) <= MAX_BUFFERED_BYTES) return false;

    log(app, 'WARN', who,
        `Client ${ws.clientId} is ${Math.round(ws.bufferedAmount / 1024)}KB behind — ` +
        `dropping it rather than buffering more`);
    ws.terminate();   // emits 'close' → the owner's handler removes it
    return true;
}
