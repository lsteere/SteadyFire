// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useWebSocket.js
// ============================================================================
// Manages the WebSocket connection lifecycle:
//   • Connects on mount, auto-reconnects after 250 ms (first try) on close.
//   • send(command, params) returns a Promise that resolves/rejects when the
//     server sends a matching response (matched by numeric id). If the socket
//     isn't open yet, the request is queued and flushed on the next open —
//     callers don't have to wait for `connected` to be true.
//   • Progress updates (success === null) are silently ignored.
//   • A SUCCESSFUL response that reports the server DECLINED — a safety
//     interlock refusing to lock an open door — is handed to onRefusal on its
//     way past. It is not an error: the request was understood, answered and
//     resolved, and the caller still gets its data. See the note at the call.
//   • Server-push events (no id field) are routed to the onEvent callback.
//   • A `relay` message — the server asking this phone to do a Bluetooth step
//     for a pairing — goes to utils/bluetoothRelay.js.
//   • ★★ ONCE THE SERVER IS KNOWN UNREACHABLE, A SEND IS REFUSED AT ONCE —
//     never held for later. A send made before that verdict (the sub-second
//     "Connecting" of a cold start or a blip) still waits for the socket, but
//     anything waiting when the verdict comes is refused too. Holding them
//     was the old behaviour, for up to REQUEST_TIMEOUT_MS: an Unlock tapped in
//     a dead spot went out when the phone reconnected, nearly a minute later
//     and possibly with nobody at the door — and if it never reconnected, the
//     controls that swallow their errors said nothing at all. Each refusal is
//     handed to onUnreachable, so App can say "not sent" in ONE place rather
//     than in each control (the same reasoning as onRefusal below).
//   • On visibilitychange→visible, actively probes the socket with a ping;
//     if it doesn't respond within PROBE_TIMEOUT_MS, force-closes so a zombie
//     socket reconnects immediately (browsers often keep readyState=OPEN after
//     the OS has silently killed the underlying TCP connection while backgrounded).
//
// Callbacks (onConnected, onDisconnected, onEvent, onRefusal, onUnreachable) are stored in a
// ref so the effect never needs to re-run when they change — avoids reconnect
// churn.

import { useEffect, useRef, useCallback } from 'react';
import CONFIG from '../config.js';
import { refusalMessage, REQUEST_TIMEOUT_MS } from '../../../shared/Shared.js';
import { loadString, saveString, removeKey, onKeyChanged } from '../utils/localPrefs.js';
import { handleRelayMessage } from '../utils/bluetoothRelay.js';

// The session token. This hook is its only reader and writer — App asks
// hasToken() rather than reading storage itself.
const TOKEN_KEY = 'auto_token';

// Connect to the same origin the PWA was served from, so the socket always
// follows wherever the server is reachable — no baked-in port to drift when
// pwaPort is changed in System Settings, and it rides a single HTTPS origin
// (e.g. a Tailscale/reverse-proxy 443 endpoint) without mixed-content issues.
// In Vite dev the app is served from a different origin than the server, so
// fall back to the explicit dev port from CONFIG.
const WS_URL = import.meta.env.DEV
    ? `ws://${location.hostname}:${CONFIG.wsPort}`
    : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

// ★ The two give-up times are sized for a phone on mobile data through the
// relay, not for the LAN: there a ping answers in ~60 ms but a radio waking up
// stalls one for a second or two, and a connect may wait on the server dialling
// the relay. At 2 s / 4 s a healthy socket was hung up on and reloaded every
// few seconds (2026-11-21). On the LAN a refused connect closes at once anyway.
const PROBE_TIMEOUT_MS    = 5000;  // ping must respond within this
const FAST_RECONNECT_MS   = 250;   // first reconnect attempts
const SLOW_RECONNECT_MS   = 1000;  // backoff after repeated failures, doubling…
const MAX_RECONNECT_MS    = 10_000;// …to this, so a server restart is picked up within 10 s
const NO_NETWORK_RETRY_MS = 30_000;// with no network at all ('online' and foregrounding reconnect at once)
const HEARTBEAT_MS        = 10_000;// active liveness probe while OPEN + tab visible
const CONNECT_TIMEOUT_MS  = 8000;  // give up on a stalled connect attempt
// The default wait for a command's reply, REQUEST_TIMEOUT_MS, is shared with the
// server — see shared/Shared.js.

// A failure THIS SIDE decided — the reply never came, or the socket dropped —
// as opposed to one the server answered with. The code is what lets a caller
// tell "I don't know" from "it failed": the command may well have succeeded.
function clientError(message, code) {
    const error = new Error(message);
    error.code  = code;
    return error;
}

/** Whether a send failed because the connection did: the reconnect is the cure. */
export const connectionLost = (error) =>
    error?.code === 'CONNECTION_CLOSED' || error?.code === 'CLIENT_UNREACHABLE';

// If the page was hidden for longer than this, the server's heartbeat has
// almost certainly killed the socket — skip the probe and just reconnect.
// (Server heartbeat fires every 30 s; one missed pong = termination.)
const LONG_HIDE_MS        = 25_000;

// Number of consecutive failed connect attempts before we stop saying
// "connecting" and declare the server unreachable. Combined with the fast
// reconnect delay this is a ~0.75 s grace period, so a normal quick reconnect
// (server restart, brief blip) never flashes an error.
const UNREACHABLE_AFTER = 2;

export function useWebSocket({ onConnected, onDisconnected, onEvent, onStatus, onRefusal, onUnreachable } = {}) {
    const wsRef      = useRef(null);
    const msgIdRef   = useRef(0);
    const pendingRef = useRef(new Map()); // id -> { resolve, reject, timer }
    const queueRef   = useRef([]);        // sends made before the socket is open
    const lostRef    = useRef(false);     // the server is known unreachable (a failure verdict, until the next open)
    const tokenRef   = useRef(loadString(TOKEN_KEY, null));

    // Keep callbacks current without re-running the connection effect.
    const cbRef = useRef({ onConnected, onDisconnected, onEvent, onStatus, onRefusal, onUnreachable });
    useEffect(() => { cbRef.current = { onConnected, onDisconnected, onEvent, onStatus, onRefusal, onUnreachable }; });

    // Refuse one send because the server is known unreachable.
    function refuseUnreachable(command, reject) {
        reject(clientError("Can't reach the server", 'CLIENT_UNREACHABLE'));
        cbRef.current.onUnreachable?.(command);
    }

    // Dispatch a single request on an open socket. Caller must guarantee OPEN.
    function dispatch(command, params, resolve, reject, timeout_ms) {
        const id    = String(++msgIdRef.current);
        const timer = setTimeout(() => {
            pendingRef.current.delete(id);
            reject(clientError('Request timed out', 'CLIENT_TIMEOUT'));
        }, timeout_ms);
        pendingRef.current.set(id, { resolve, reject, timer });
        wsRef.current.send(JSON.stringify({ id, command, params, token: tokenRef.current }));
    }

    // send — public API returned to the caller. If the socket isn't open yet
    // (or is mid-reconnect), the request is queued and flushed on the next open.
    // `timeout_ms` is for the rare command the server itself takes minutes over
    // (commissioning); everything else keeps the default.
    const send = useCallback((command, params = {}, { timeout_ms = REQUEST_TIMEOUT_MS } = {}) => {
        return new Promise((resolve, reject) => {
            if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                dispatch(command, params, resolve, reject, timeout_ms);
            } else if (lostRef.current) {
                refuseUnreachable(command, reject);
            } else {
                const entry = { command, params, resolve, reject, timer: null, timeout_ms };
                entry.timer = setTimeout(() => {
                    const i = queueRef.current.indexOf(entry);
                    if (i >= 0) queueRef.current.splice(i, 1);
                    reject(clientError('Request timed out', 'CLIENT_TIMEOUT'));
                }, timeout_ms);
                queueRef.current.push(entry);
            }
        });
    }, []);

    // Connection lifecycle — runs once on mount
    useEffect(() => {
        let reconnectTimer     = null;
        let probeTimer         = null;
        let closed             = false; // set true on cleanup to suppress reconnects
        let immediateReconnect = false; // skip the reconnect delay on next onclose
        let consecutiveFails   = 0;     // for backoff
        let hiddenSince        = null;  // timestamp the page last became hidden
        let lastStatus         = null;  // de-dupe repeated status emissions
        let heartbeatTimer     = null;  // periodic liveness probe while OPEN
        let connectTimer       = null;  // bounds a single connect attempt

        function startHeartbeat() {
            stopHeartbeat();
            heartbeatTimer = setInterval(() => {
                if (wsRef.current?.readyState === WebSocket.OPEN) probeAlive();
            }, HEARTBEAT_MS);
        }
        function stopHeartbeat() {
            if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
        }

        // Surface a coarse connection status to the UI:
        //   'connecting'         — attempting / reconnecting, no verdict yet
        //   'online'             — socket open
        //   'no-network'         — the device has no network connection
        //   'server-unreachable' — network is up but the server won't answer
        function emitStatus(s) {
            if (s === lastStatus) return;
            lastStatus = s;
            if (s === 'online') lostRef.current = false;
            if (s === 'no-network' || s === 'server-unreachable') {
                lostRef.current = true;
                // Nothing waiting goes out late: refuse it now.
                const queued = queueRef.current;
                queueRef.current = [];
                for (const q of queued) {
                    clearTimeout(q.timer);
                    refuseUnreachable(q.command, q.reject);
                }
            }
            cbRef.current.onStatus?.(s);
        }

        function connect() {
            if (closed) return;
            // Only announce "connecting" on a fresh attempt — once we've started
            // failing we keep the failure reason on screen while retrying.
            if (consecutiveFails === 0) emitStatus('connecting');
            const ws    = new WebSocket(WS_URL);
            wsRef.current = ws;

            // Bound the attempt — a connect to an unreachable host can otherwise
            // hang on the browser's (long) default timeout, leaving us stuck on
            // "connecting" with no escalation. Force-close so onclose fires and
            // counts it as a failure.
            clearTimeout(connectTimer);
            connectTimer = setTimeout(() => {
                if (ws.readyState === WebSocket.CONNECTING) {
                    try { ws.close(); } catch { /* noop */ }
                }
            }, CONNECT_TIMEOUT_MS);

            ws.onopen = () => {
                clearTimeout(connectTimer); connectTimer = null;
                consecutiveFails = 0;
                emitStatus('online');
                // A backgrounded tab doesn't need the active probe — the
                // visibilitychange handler restarts it on return to foreground.
                if (!document.hidden) startHeartbeat();
                // Flush any sends that were queued before the socket opened.
                const queued = queueRef.current;
                queueRef.current = [];
                for (const q of queued) {
                    clearTimeout(q.timer);
                    dispatch(q.command, q.params, q.resolve, q.reject, q.timeout_ms);
                }
                cbRef.current.onConnected?.();
            };

            ws.onclose = () => {
                clearTimeout(connectTimer); connectTimer = null;
                stopHeartbeat();
                cbRef.current.onDisconnected?.();
                // Reject all in-flight requests
                for (const [, p] of pendingRef.current) {
                    clearTimeout(p.timer);
                    p.reject(clientError('Connection closed', 'CONNECTION_CLOSED'));
                }
                pendingRef.current.clear();
                clearTimeout(probeTimer); probeTimer = null;
                if (!closed) {
                    // Decide what to tell the user about this drop.
                    if (!navigator.onLine)                          emitStatus('no-network');
                    else if (consecutiveFails >= UNREACHABLE_AFTER) emitStatus('server-unreachable');
                    else                                            emitStatus('connecting');

                    let delay;
                    if (immediateReconnect) {
                        delay = 0;
                    } else {
                        // Fast reconnect on the first failures, then back off
                        // while they keep failing (the server is actually down).
                        // With no network an attempt cannot succeed: the
                        // 'online' event and coming back to the foreground both
                        // reconnect at once, so this is only a slow safety net
                        // for a browser whose onLine is wrong.
                        if (!navigator.onLine)         delay = NO_NETWORK_RETRY_MS;
                        else if (consecutiveFails < 3) delay = FAST_RECONNECT_MS;
                        else delay = Math.min(SLOW_RECONNECT_MS * 2 ** (consecutiveFails - 3), MAX_RECONNECT_MS);
                        consecutiveFails++;
                    }
                    immediateReconnect = false;
                    reconnectTimer = setTimeout(connect, delay);
                }
            };

            ws.onerror = () => {};

            ws.onmessage = (e) => {
                let msg;
                try { msg = JSON.parse(e.data); } catch { return; }

                if (msg.id !== undefined) {
                    // Response to a send() call
                    if (msg.success === null) return; // progress update — ignore
                    const p = pendingRef.current.get(msg.id);
                    if (!p) return;
                    pendingRef.current.delete(msg.id);
                    clearTimeout(p.timer);
                    if (msg.success) {
                        // ★★ ONE PLACE, because the alternative is eight. Every
                        // control that can be refused — the hero toggle, the
                        // level slider, the mode picker, the control page, the
                        // tiles — sends through here, and asking each of them to
                        // remember to check a status is how seven of them end up
                        // silent. The response funnel is the only spot where
                        // "the server said no" can be noticed once and for all of
                        // them.
                        //
                        // refusalMessage wraps the SAME predicate the routine
                        // engine uses to decide whether a step failed, so a
                        // refusal that stops a routine and a refusal that speaks
                        // to the user can never come to disagree about what
                        // counts. Suppressed-disabled and suppressed-override
                        // are not failures there and stay as quiet here as they
                        // are today.
                        const refused = refusalMessage(msg.data);
                        if (refused) cbRef.current.onRefusal?.(refused);
                        p.resolve(msg.data);
                    }
                    else {
                        // Preserve the server's error CODE so the UI can render
                        // a localized message (see I18nContext.tError).
                        const e = new Error(msg.error?.message || 'Unknown error');
                        e.code = msg.error?.code;
                        p.reject(e);
                    }
                } else if (msg.event) {
                    // Server-push event
                    cbRef.current.onEvent?.(msg.event, msg.data);
                } else if (msg.relay) {
                    // The server asking this phone to do a Bluetooth step for
                    // a pairing it is lending to (utils/bluetoothRelay.js).
                    handleRelayMessage(msg.relay);
                }
            };
        }

        // Probe the socket by sending a ping. If the response doesn't arrive
        // within PROBE_TIMEOUT_MS, the socket is a zombie — force-close to
        // force an immediate reconnect.
        function probeAlive() {
            if (probeTimer) return;
            const ws = wsRef.current;
            if (!ws || ws.readyState !== WebSocket.OPEN) return;

            const id    = String(++msgIdRef.current);
            const entry = {
                // An answered ping proves the socket live, which also takes back
                // a 'no-network' that onOffline said while it stayed open — only
                // onopen said 'online' before, and an open socket never reopens.
                resolve: () => { clearTimeout(probeTimer); probeTimer = null; emitStatus('online'); },
                reject:  () => { clearTimeout(probeTimer); probeTimer = null; },
                timer:   setTimeout(() => pendingRef.current.delete(id), REQUEST_TIMEOUT_MS),
            };
            pendingRef.current.set(id, entry);

            try {
                ws.send(JSON.stringify({ id, command: 'system.ping', params: {} }));
            } catch {
                pendingRef.current.delete(id);
                clearTimeout(entry.timer);
                immediateReconnect = true;
                try { ws.close(); } catch { /* noop */ }
                return;
            }

            probeTimer = setTimeout(() => {
                // Ping didn't return in time — the socket is a zombie.
                if (pendingRef.current.has(id)) {
                    pendingRef.current.delete(id);
                    clearTimeout(entry.timer);
                }
                probeTimer = null;
                immediateReconnect = true;
                try { wsRef.current?.close(); } catch { /* noop */ }
            }, PROBE_TIMEOUT_MS);
        }

        function onVisibilityChange() {
            if (document.hidden) {
                hiddenSince = Date.now();
                stopHeartbeat();   // pause the active probe while backgrounded
                return;
            }

            const hiddenFor = hiddenSince ? Date.now() - hiddenSince : 0;
            hiddenSince     = null;

            const state = wsRef.current?.readyState;

            // Long hide → server heartbeat has already terminated the socket.
            // Don't waste a probe on a known-dead connection; force-reconnect
            // immediately. consecutiveFails reset so we start at FAST delay.
            if (hiddenFor > LONG_HIDE_MS) {
                clearTimeout(reconnectTimer);
                reconnectTimer   = null;
                consecutiveFails = 0;
                if (state === WebSocket.OPEN || state === WebSocket.CONNECTING) {
                    immediateReconnect = true;
                    try { wsRef.current?.close(); } catch { /* noop */ }
                } else {
                    connect();
                }
                return;
            }

            if (state === WebSocket.CLOSED) {
                // Socket is already dead — skip the pending reconnect timer and connect now.
                clearTimeout(reconnectTimer);
                reconnectTimer = null;
                connect();
                return;
            }

            if (state === WebSocket.CLOSING) {
                immediateReconnect = true;
                return;
            }

            if (state === WebSocket.OPEN) {
                // Short hide and socket still claims OPEN — could be a zombie.
                // Probe to confirm liveness; if the server doesn't reply in
                // PROBE_TIMEOUT_MS, force-reconnect. Resume the periodic probe
                // that was paused while the tab was hidden.
                probeAlive();
                startHeartbeat();
            }
        }

        function onOnline() {
            // Network came back online — kick a probe / reconnect immediately.
            const state = wsRef.current?.readyState;
            if (state === WebSocket.CLOSED) {
                clearTimeout(reconnectTimer);
                reconnectTimer = null;
                consecutiveFails = 0;       // fresh attempt → show "connecting" again
                connect();
            } else if (state === WebSocket.OPEN) {
                probeAlive();
            }
        }

        function onOffline() {
            // The device lost its network connection — say so immediately rather
            // than waiting for the socket to notice and time out.
            emitStatus('no-network');
        }

        document.addEventListener('visibilitychange', onVisibilityChange);
        window.addEventListener('online', onOnline);
        window.addEventListener('offline', onOffline);
        // Another tab signed in or out: this one starts again as whoever is
        // signed in now, rather than go on as someone who is not.
        const offToken = onKeyChanged(TOKEN_KEY, stored => {
            if (stored !== tokenRef.current) window.location.reload();
        });
        connect();

        return () => {
            closed = true;
            clearTimeout(reconnectTimer);
            clearTimeout(probeTimer);
            clearTimeout(connectTimer);
            stopHeartbeat();
            for (const q of queueRef.current) clearTimeout(q.timer);
            queueRef.current = [];
            document.removeEventListener('visibilitychange', onVisibilityChange);
            window.removeEventListener('online', onOnline);
            window.removeEventListener('offline', onOffline);
            offToken();
            wsRef.current?.close();
        };
    }, []); // empty deps — connect only once on mount

    function setToken(token) {
        const ended = tokenRef.current;
        tokenRef.current = token;
        if (token) {
            saveString(TOKEN_KEY, token);
        } else if (loadString(TOKEN_KEY, null) === ended) {
            removeKey(TOKEN_KEY);   // only its own: another tab may have signed in since
        }
    }

    // Has another tab stored a different session? What this device keeps is then
    // that person's, and not this tab's to clear.
    function tokenReplaced() {
        const stored = loadString(TOKEN_KEY, null);
        return stored !== null && stored !== tokenRef.current;
    }

    function hasToken() {
        return !!tokenRef.current;
    }

    return { send, setToken, hasToken, tokenReplaced };
}
