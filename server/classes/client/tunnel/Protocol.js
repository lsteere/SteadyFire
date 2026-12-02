// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Larry Steere
// This file only (licenses/MIT.txt); the rest of this project is AGPL-3.0-or-later.

// ============================================================================
// TUNNEL PROTOCOL — what the Pi and the relay say to each other
// ============================================================================
// Shared by both ends: the Pi imports it from server/, the relay from its own
// repository, which pins this one (design/Remote_Access_Design.md §3, D11).
// Everything here is PURE — bytes and strings in, results out, no sockets, no timers, no config — so one
// copy of each rule serves both sides, and the socket code that owns timeouts
// and `socket.unshift` lives with the socket (RemoteAccess.js, and the relay's own).
//
// Three pieces:
//   1. MESSAGES — JSON, one per line, over TLS. `parseMessage` / `encodeMessage`.
//   2. PROXY v2 — the header the relay writes ahead of a visitor's bytes so the
//      Pi learns the visitor's real address. `encodeProxyV2` / `decodeProxyV2`.
//   3. CLIENTHELLO — the relay reads ONLY the SNI from a visitor's first bytes
//      (D2). `readClientHello`.
//
// ★★ EVERY READER IS STATELESS AND RE-READS FROM THE START. The caller keeps
// appending what arrives and asks again; the answer is `need_more`, `done` or
// `error`. Bytes arrive in whatever pieces TCP chooses, and a ClientHello
// carrying a post-quantum key share is bigger than one packet (§2.5) — a
// reader that keeps its own partial state is where "assumes one read is one
// message" bugs live. Re-parsing a buffer capped at 16 KB costs nothing.
//
// ★ A known message with an UNKNOWN extra field is accepted. A newer relay may
// add fields, and a Pi that refused them would break on the relay's upgrade.
// An unknown TYPE is refused: there is nothing to do with it.
// ============================================================================

import net from 'node:net';

export const PROTOCOL_VERSION = 1;

// ============================================================================
// 1. MESSAGES
// ============================================================================

export const MESSAGE = Object.freeze({
    REDEEM:     'redeem',       // Pi → relay (control): a one-time code
    REDEEMED:   'redeemed',     // relay → Pi: the server's credential and name
    HELLO:      'hello',        // Pi → relay (control): the credential
    WELCOME:    'welcome',      // relay → Pi: name, session, limits
    ATTACH:     'attach',       // Pi → relay (NEW data connection): join the pool
    NEED:       'need',         // relay → Pi: the pool is empty, dial one now
    ASSIGN:     'assign',       // relay → Pi (pooled data connection): a visitor
    ROTATE:     'rotate',       // Pi → relay: replace the credential (D20)
    ROTATED:    'rotated',      // relay → Pi: the new credential
    RELEASE:    'release',      // Pi → relay: give the server up (Remove)
    RELEASED:   'released',     // relay → Pi: done
    GOING_AWAY: 'going_away',   // relay → Pi: restarting, reconnect in 0–5 s
    PING:       'ping',
    PONG:       'pong',
    ERROR:      'error',        // relay → Pi: `code` from ERROR_CODE, `text`
});

export const ASSIGN_KIND = Object.freeze({
    TLS:  'tls',    // a visitor on :443 — the server's own TLS, end to end
    HTTP: 'http',   // a Let's Encrypt challenge on :80 (§2.2)
});

export const ERROR_CODE = Object.freeze({
    BAD_CREDENTIAL: 'bad_credential',   // do not retry (§4.2)
    BAD_CODE:       'bad_code',         // unknown, used or expired one-time code
    SUSPENDED:      'suspended',        // do not retry (§4.2)
    VERSION:        'version',          // this Pi is too old for the relay
    DISPLACED:      'displaced',        // another connection claimed the server (D20)
    BAD_MESSAGE:    'bad_message',
    RATE_LIMITED:   'rate_limited',
});

// The fields each message must carry, by JSON type. Extra fields pass (see top).
const _FIELDS = Object.freeze({
    [MESSAGE.REDEEM]:     { code: 'string', version: 'number' },
    [MESSAGE.REDEEMED]:   { credential: 'string', house_name: 'string', domain: 'string' },
    [MESSAGE.HELLO]:      { credential: 'string', version: 'number', acme_account: 'string' },
    [MESSAGE.WELCOME]:    { house_name: 'string', domain: 'string', session: 'string', limits: 'object' },
    [MESSAGE.ATTACH]:     { session: 'string' },
    [MESSAGE.NEED]:       {},
    [MESSAGE.ASSIGN]:     { stream: 'number', kind: 'string' },
    [MESSAGE.ROTATE]:     {},
    [MESSAGE.ROTATED]:    { credential: 'string' },
    [MESSAGE.RELEASE]:    {},
    [MESSAGE.RELEASED]:   {},
    [MESSAGE.GOING_AWAY]: {},
    [MESSAGE.PING]:       {},
    [MESSAGE.PONG]:       {},
    [MESSAGE.ERROR]:      { code: 'string', text: 'string' },
});

// A message is a few hundred bytes; the cap bounds what one peer can make the
// other buffer before a newline arrives.
export const MAX_LINE_BYTES = 16 * 1024;

const _NEWLINE = 0x0a;

// The reason for refusing a message is sent back inside another message, and
// `type` is the peer's own text: unclipped, a long enough one made the refusal
// too long to encode, which threw.
const _MAX_REASON_CHARS = 200;

/** Why `fields` is not a valid `type` message, or null when it is. */
function _invalidReason(type, fields) {
    // ★★ A STRING, and one of OURS. Looking up whatever arrived turns it into a
    // string first, which throws for an object such as {"toString":1} — one
    // line from a stranger ended the process on either side — and finds
    // inherited names such as "constructor".
    if (typeof type !== 'string') return 'the message type must be a string';
    if (!Object.hasOwn(_FIELDS, type)) return `unknown message type "${type.slice(0, _MAX_REASON_CHARS)}"`;
    const required = _FIELDS[type];

    for (const [name, kind] of Object.entries(required)) {
        const value = fields[name];
        const ok = kind === 'object'
            ? value !== null && typeof value === 'object' && !Array.isArray(value)
            : typeof value === kind;
        if (!ok) return `${type}.${name} must be a ${kind}`;
        if (kind === 'string' && value === '') return `${type}.${name} is empty`;
        if (kind === 'number' && !Number.isFinite(value)) return `${type}.${name} is not a number`;
    }

    if (type === MESSAGE.ASSIGN && !Object.values(ASSIGN_KIND).includes(fields.kind))
        return `assign.kind "${fields.kind.slice(0, _MAX_REASON_CHARS)}" is not one of ${Object.values(ASSIGN_KIND).join(', ')}`;

    return null;
}

/**
 * One message as the line to write, newline included. Throws on a message the
 * other side would refuse, so a bug shows at the sender rather than as a
 * mysterious drop at the receiver.
 */
export function encodeMessage(type, fields = {}) {
    const reason = _invalidReason(type, fields);
    if (reason) throw new Error(`[Protocol] ${reason}`);
    const line = JSON.stringify({ ...fields, type }) + '\n';
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw new Error(`[Protocol] ${type} is longer than ${MAX_LINE_BYTES} bytes`);
    return line;
}

/**
 * One line (without its newline) → `{ ok: true, message }` or
 * `{ ok: false, reason }`. `message.type` is always one of MESSAGE.
 */
export function parseMessage(line) {
    let message;
    try {
        message = JSON.parse(typeof line === 'string' ? line : line.toString('utf8'));
    } catch {
        return { ok: false, reason: 'not JSON' };
    }
    if (message === null || typeof message !== 'object' || Array.isArray(message))
        return { ok: false, reason: 'not a JSON object' };

    const reason = _invalidReason(message.type, message);
    return reason ? { ok: false, reason } : { ok: true, message };
}

// What a house takes from a relay's `welcome.limits`: anything missing or out of
// range falls back or is brought into range. The relay is trusted to carry
// bytes, not to run the house — a pool of a billion, or a heartbeat of zero
// seconds, would have stopped the house's server, at home included.
const _LIMITS = Object.freeze({
    pool_size:         { fallback: 3,  min: 1,  max: 16 },
    heartbeat_seconds: { fallback: 25, min: 5,  max: 120 },
    missed_heartbeats: { fallback: 2,  min: 1,  max: 10 },
});

/** @returns {{pool_size: number, heartbeat_seconds: number, missed_heartbeats: number}} */
export function boundedLimits(limits) {
    return Object.fromEntries(Object.entries(_LIMITS).map(([name, { fallback, min, max }]) => {
        const value = limits?.[name];
        return [name, Number.isFinite(value) ? Math.min(Math.max(Math.round(value), min), max) : fallback];
    }));
}

/**
 * The first line in `buffer`:
 *   { status: 'need_more' }                     no newline yet
 *   { status: 'done', line, rest }              `line` without the newline;
 *                                               `rest` is every byte after it
 *   { status: 'error', reason }                 past `max_bytes` with no newline
 *
 * `rest` matters on a data connection: after `assign` come the PROXY header and
 * the visitor's bytes, which belong to someone else.
 */
export function splitLine(buffer, max_bytes = MAX_LINE_BYTES) {
    const end = buffer.indexOf(_NEWLINE);
    if (end === -1) {
        return buffer.length > max_bytes
            ? { status: 'error', reason: `no newline within ${max_bytes} bytes` }
            : { status: 'need_more' };
    }
    if (end > max_bytes) return { status: 'error', reason: `line longer than ${max_bytes} bytes` };
    return { status: 'done', line: buffer.subarray(0, end), rest: buffer.subarray(end + 1) };
}

/**
 * Turns a control channel's chunks into lines. `push` returns every complete
 * line so far; a line past the cap is an error and the connection should close.
 */
export class LineFramer {
    constructor(max_bytes = MAX_LINE_BYTES) {
        this._max_bytes = max_bytes;
        this._buffer    = Buffer.alloc(0);
    }

    /** @returns {{ lines: Buffer[], error: string|null }} */
    push(chunk) {
        this._buffer = this._buffer.length ? Buffer.concat([this._buffer, chunk]) : chunk;
        const lines = [];
        for (;;) {
            const result = splitLine(this._buffer, this._max_bytes);
            if (result.status === 'need_more') return { lines, error: null };
            if (result.status === 'error')     return { lines, error: result.reason };
            lines.push(result.line);
            this._buffer = result.rest;
        }
    }
}

// ============================================================================
// HOUSE NAMES (§5.3, D19)
// ============================================================================

// One DNS label: lowercase letters, digits and inner hyphens, 3–32 long, and
// never an IDN (`xn--`), whose look-alike Unicode form is a phishing tool.
const _HOUSE_LABEL = /^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$/;

/** True for a name the relay may give a house and the Pi may accept. */
export function isHouseName(name) {
    return typeof name === 'string' && _HOUSE_LABEL.test(name) && !name.startsWith('xn--');
}

/**
 * The domain a relay may put house names under: the relay's host minus its
 * first label (`relay.steadyfire.net` → `steadyfire.net`). A relay at
 * another host, such as `relay.example.org`, therefore needs no other setting
 * and still cannot hand out a name outside `example.org`. Null for a host with fewer than three labels,
 * whose "parent" would be a public suffix.
 */
export function relayDomain(relay_host) {
    const labels = String(relay_host).toLowerCase().replace(/\.$/, '').split('.');
    if (labels.length < 3 || labels.some(label => label === '')) return null;
    return labels.slice(1).join('.');
}

/**
 * The full house hostname a `welcome` / `redeemed` describes, or null when the
 * Pi must refuse it (D19): a bad label, or a domain outside the relay's own.
 * This is the ONE check between what a relay says and what reaches every
 * invite and password-reset link through getPublicUrl.
 */
export function houseHostname({ house_name, domain }, relay_host) {
    const allowed = relayDomain(relay_host);
    if (!allowed || !isHouseName(house_name) || typeof domain !== 'string') return null;
    const d = domain.toLowerCase().replace(/\.$/, '');
    if (d !== allowed && !d.endsWith('.' + allowed)) return null;
    if (d.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) return null;
    return `${house_name}.${d}`;
}

// ============================================================================
// 2. PROXY PROTOCOL v2
// ============================================================================
// The binary header from HAProxy's spec (proxy-protocol.txt §2.2). The relay
// writes it on a data connection right after `assign`, ahead of the visitor's
// bytes; the Pi strips it and records the address (§4.3 item 2). Only TCP over
// IPv4/IPv6 and the LOCAL command are produced or understood; TLVs that a
// different sender might append are skipped by length.

const _PROXY_SIGNATURE = Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]);
const _PROXY_HEADER_BYTES = 16;
const _PROXY_VERSION      = 0x2;
const _PROXY_CMD_LOCAL    = 0x0;
const _PROXY_CMD_PROXY    = 0x1;
const _PROXY_TCP4         = 0x11;
const _PROXY_TCP6         = 0x21;
const _PROXY_UNSPEC       = 0x00;
const _PROXY_ADDR_BYTES   = { [_PROXY_TCP4]: 12, [_PROXY_TCP6]: 36 };

// The spec allows 64 KB of TLVs; we write none and a peer has no reason to send
// much. Capping bounds what a broken sender can make the Pi hold.
export const MAX_PROXY_BYTES = 512;

/** '::ffff:192.0.2.1' → '192.0.2.1'; anything else unchanged. */
function _unmapIPv4(address) {
    const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
    return m ? m[1] : address;
}

function _ipv4Bytes(address) {
    return Buffer.from(address.split('.').map(Number));
}

/** IPv6 text (with `::` and an optional dotted IPv4 tail) → 16 bytes. */
function _ipv6Bytes(address) {
    let text = address;
    const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
    if (tail) {
        const b = _ipv4Bytes(tail[1]);
        text = text.slice(0, -tail[1].length)
            + ((b[0] << 8) | b[1]).toString(16) + ':' + ((b[2] << 8) | b[3]).toString(16);
    }
    const [head, rest] = text.split('::');
    const left  = head ? head.split(':') : [];
    const right = rest !== undefined && rest !== '' ? rest.split(':') : [];
    const fill  = rest === undefined ? [] : Array(8 - left.length - right.length).fill('0');
    const out = Buffer.alloc(16);
    [...left, ...fill, ...right].forEach((group, i) => out.writeUInt16BE(parseInt(group, 16), i * 2));
    return out;
}

/** 16 bytes → RFC 5952 text: lowercase, the longest run of 2+ zero groups as `::`. */
function _ipv6Text(bytes) {
    const groups = [];
    for (let i = 0; i < 16; i += 2) groups.push(bytes.readUInt16BE(i));

    let best = { start: -1, length: 0 };
    for (let i = 0; i < 8;) {
        if (groups[i] !== 0) { i++; continue; }
        let j = i;
        while (j < 8 && groups[j] === 0) j++;
        if (j - i > best.length) best = { start: i, length: j - i };
        i = j;
    }

    const hex = groups.map(g => g.toString(16));
    if (best.length < 2) return hex.join(':');
    const left  = hex.slice(0, best.start).join(':');
    const right = hex.slice(best.start + best.length).join(':');
    return `${left}::${right}`;
}

const _MAPPED_PREFIX = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff]);

/** 16 header bytes → the address as text; a v4-mapped one as plain IPv4, matching what encode took in. */
function _ipv6Address(bytes) {
    return bytes.subarray(0, 12).equals(_MAPPED_PREFIX)
        ? [...bytes.subarray(12)].join('.')
        : _ipv6Text(bytes);
}

/**
 * The key a per-visitor limit counts by (D18): IPv4 as itself, IPv6 as its
 * /64. One IPv6 host owns 2⁶⁴ addresses, so counting per address would limit
 * nothing. ⚠ Only for addresses from the INTERNET (the relay's visitors, the
 * tunnel's on the Pi): every device on a home LAN shares the house's one /64,
 * and grouping there would count one person's typos against every phone.
 */
export function visitorKey(address) {
    const plain = _unmapIPv4(String(address).replace(/%.*$/, ''));   // drop a zone id
    if (!net.isIPv6(plain)) return plain;
    const bytes = _ipv6Bytes(plain);
    bytes.fill(0, 8);
    return `${_ipv6Text(bytes)}/64`;
}

/**
 * The PROXY v2 header for one visitor. `source` is the visitor, `destination`
 * the relay's listening address; both `{ address, port }` as Node reports them.
 * IPv4 visitors on a dual-stack listener arrive as `::ffff:a.b.c.d` and are
 * written as plain IPv4; a v4/v6 mix is written as IPv6 (v4 mapped), since the
 * header carries one family for both.
 */
export function encodeProxyV2({ source, destination }) {
    const src = _unmapIPv4(source.address);
    const dst = _unmapIPv4(destination.address);
    const both_v4 = net.isIPv4(src) && net.isIPv4(dst);
    if (!net.isIP(src) || !net.isIP(dst)) throw new Error(`[Protocol] not an IP address: ${source.address} / ${destination.address}`);

    const family = both_v4 ? _PROXY_TCP4 : _PROXY_TCP6;
    const asBytes = (a) => both_v4 ? _ipv4Bytes(a) : _ipv6Bytes(net.isIPv4(a) ? `::ffff:${a}` : a);

    const ports = Buffer.alloc(4);
    ports.writeUInt16BE(source.port, 0);
    ports.writeUInt16BE(destination.port, 2);
    const body = Buffer.concat([asBytes(src), asBytes(dst), ports]);

    const head = Buffer.alloc(4);
    head[0] = (_PROXY_VERSION << 4) | _PROXY_CMD_PROXY;
    head[1] = family;
    head.writeUInt16BE(body.length, 2);
    return Buffer.concat([_PROXY_SIGNATURE, head, body]);
}

/**
 * Reads a PROXY v2 header from the start of `buffer`:
 *   { status: 'need_more' }
 *   { status: 'done', length, source, destination }
 *       `length` is the header's size in bytes — everything after it is the
 *       visitor's. `source`/`destination` are `{ address, port }`, with IPv4
 *       unmapped; both are null for LOCAL or an unknown family (a health check).
 *   { status: 'error', reason }
 */
export function decodeProxyV2(buffer) {
    const have = Math.min(buffer.length, _PROXY_SIGNATURE.length);
    if (!buffer.subarray(0, have).equals(_PROXY_SIGNATURE.subarray(0, have)))
        return { status: 'error', reason: 'not a PROXY v2 header' };
    if (buffer.length < _PROXY_HEADER_BYTES) return { status: 'need_more' };

    const version = buffer[12] >> 4;
    const command = buffer[12] & 0x0f;
    const family  = buffer[13];
    const length  = _PROXY_HEADER_BYTES + buffer.readUInt16BE(14);

    if (version !== _PROXY_VERSION) return { status: 'error', reason: `PROXY version ${version}` };
    if (command !== _PROXY_CMD_LOCAL && command !== _PROXY_CMD_PROXY) return { status: 'error', reason: `PROXY command ${command}` };
    if (length > MAX_PROXY_BYTES) return { status: 'error', reason: `PROXY header of ${length} bytes` };
    if (buffer.length < length) return { status: 'need_more' };

    const none = { status: 'done', length, source: null, destination: null };
    if (command === _PROXY_CMD_LOCAL || family === _PROXY_UNSPEC) return none;

    const needed = _PROXY_ADDR_BYTES[family];
    if (!needed) return none;   // UDP or unix: not ours to read, but well-formed
    if (length - _PROXY_HEADER_BYTES < needed) return { status: 'error', reason: 'PROXY addresses truncated' };

    const at = _PROXY_HEADER_BYTES;
    if (family === _PROXY_TCP4) {
        return {
            status: 'done', length,
            source:      { address: [...buffer.subarray(at, at + 4)].join('.'),     port: buffer.readUInt16BE(at + 8) },
            destination: { address: [...buffer.subarray(at + 4, at + 8)].join('.'), port: buffer.readUInt16BE(at + 10) },
        };
    }
    return {
        status: 'done', length,
        source:      { address: _ipv6Address(buffer.subarray(at, at + 16)),      port: buffer.readUInt16BE(at + 32) },
        destination: { address: _ipv6Address(buffer.subarray(at + 16, at + 32)), port: buffer.readUInt16BE(at + 34) },
    };
}

// ============================================================================
// 3. CLIENTHELLO → SNI
// ============================================================================
// The relay's whole view of a visitor (D2): the server_name in the first
// handshake message, read without decrypting anything, because there is
// nothing encrypted yet. RFC 8446 §4.1.2 (ClientHello), RFC 6066 §3 (SNI).
//
// ★★ The ClientHello may span several TCP segments AND several TLS records
// (§2.5): a handshake message is allowed to be fragmented across records, and
// a post-quantum key share pushes it past one packet. So the records'
// fragments are joined first and the handshake message read from the join.
//
// ⚠ Encrypted Client Hello would hide the real name in an encrypted extension;
// the outer SNI is then a public name. We never publish ECH for a server (§2.5),
// so what is read here is the server.

const _TLS_HANDSHAKE   = 0x16;
const _HS_CLIENT_HELLO = 0x01;
const _EXT_SERVER_NAME = 0x0000;
const _SNI_HOST_NAME   = 0x00;
const _RECORD_HEADER   = 5;
const _MAX_RECORD      = 16384 + 2048;   // RFC 8446 §5.1 plaintext cap, with TLS 1.2 slack

export const MAX_CLIENT_HELLO_BYTES = 16 * 1024;

/** A small bounds-checked reader over one handshake body; any overrun throws. */
class _Cursor {
    constructor(bytes) { this._bytes = bytes; this._at = 0; }
    get remaining() { return this._bytes.length - this._at; }
    _take(n) {
        if (n > this.remaining) throw new Error('truncated');
        const out = this._bytes.subarray(this._at, this._at + n);
        this._at += n;
        return out;
    }
    skip(n)   { this._take(n); }
    u8()      { return this._take(1)[0]; }
    u16()     { return this._take(2).readUInt16BE(0); }
    bytes(n)  { return this._take(n); }
    vector8() { return this._take(this.u8()); }
    vector16(){ return this._take(this.u16()); }
}

/** The server_name from one ClientHello body, '' when it carries none. Throws when malformed. */
function _sniFromClientHello(body) {
    const c = new _Cursor(body);
    c.skip(2);          // legacy_version
    c.skip(32);         // random
    c.vector8();        // legacy_session_id
    c.vector16();       // cipher_suites
    c.vector8();        // legacy_compression_methods
    if (c.remaining === 0) return '';   // no extensions at all (pre-TLS 1.2 shape)

    const extensions = new _Cursor(c.vector16());
    while (extensions.remaining > 0) {
        const type = extensions.u16();
        const data = extensions.vector16();
        if (type !== _EXT_SERVER_NAME) continue;

        const list = new _Cursor(new _Cursor(data).vector16());
        while (list.remaining > 0) {
            const name_type = list.u8();
            const name      = list.vector16();
            if (name_type === _SNI_HOST_NAME) return name.toString('latin1');
        }
        return '';
    }
    return '';
}

/** A hostname as DNS spells it: ASCII labels, lowercase, no trailing dot. Null when it is not one. */
function _normalHostname(raw) {
    const name = raw.toLowerCase().replace(/\.$/, '');
    if (name.length === 0 || name.length > 253) return null;
    const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
    return name.split('.').every(part => label.test(part)) ? name : null;
}

/**
 * Reads the first ClientHello from the start of `buffer`:
 *   { status: 'need_more' }
 *   { status: 'done', sni }    `sni` is the lowercase hostname, or null when
 *                              the visitor sent none (an IP-address visit)
 *   { status: 'error', reason }
 *
 * The relay replays the WHOLE buffer to the Pi afterwards, untouched, so
 * nothing here consumes bytes.
 */
export function readClientHello(buffer, max_bytes = MAX_CLIENT_HELLO_BYTES) {
    const too_long = { status: 'error', reason: `ClientHello longer than ${max_bytes} bytes` };

    // One walk over the complete records, keeping where each fragment lies.
    // ★ Join ONCE per call, never per record: a ClientHello sent in 1-byte
    // records would otherwise cost the relay a quadratic copy on every packet.
    const fragments = [];
    let joined = 0;
    let at = 0;
    let needed = null;   // the handshake message's full size, once its 4-byte header is in

    // Stop at the end of the ClientHello: what follows is the visitor's next
    // flight, which is not ours to judge.
    while (buffer.length - at >= 1 && (needed === null || joined < needed)) {
        if (buffer[at] !== _TLS_HANDSHAKE)
            return { status: 'error', reason: at === 0 ? 'not TLS' : `record type ${buffer[at]} before the ClientHello ended` };
        if (buffer.length - at < _RECORD_HEADER) break;

        const major  = buffer[at + 1];
        const length = buffer.readUInt16BE(at + 3);
        if (major !== 0x03) return { status: 'error', reason: `record version ${major}.${buffer[at + 2]}` };
        if (length === 0 || length > _MAX_RECORD) return { status: 'error', reason: `record of ${length} bytes` };
        if (at + _RECORD_HEADER + length > max_bytes) return too_long;
        if (buffer.length - at < _RECORD_HEADER + length) break;

        fragments.push(buffer.subarray(at + _RECORD_HEADER, at + _RECORD_HEADER + length));
        joined += length;
        at += _RECORD_HEADER + length;

        if (needed === null && joined >= 4) {
            // At most four fragments hold the first four bytes.
            const head = Buffer.concat(fragments.slice(0, 4)).subarray(0, 4);
            if (head[0] !== _HS_CLIENT_HELLO) return { status: 'error', reason: `handshake type ${head[0]}` };
            needed = 4 + head.readUIntBE(1, 3);
            if (needed > max_bytes) return too_long;
        }
    }
    if (needed === null || joined < needed) {
        return buffer.length > max_bytes ? too_long : { status: 'need_more' };
    }

    const handshake = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments, joined);
    const body_length = needed - 4;

    let raw;
    try {
        raw = _sniFromClientHello(handshake.subarray(4, 4 + body_length));
    } catch {
        return { status: 'error', reason: 'malformed ClientHello' };
    }
    if (raw === '') return { status: 'done', sni: null };
    const sni = _normalHostname(raw);
    return sni ? { status: 'done', sni } : { status: 'error', reason: 'server_name is not a hostname' };
}
