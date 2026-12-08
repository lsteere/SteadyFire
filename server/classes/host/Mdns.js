// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// host/Mdns.js — one DNS-SD browse on the LAN, and the packet reading it needs
// ============================================================================
// Asks once who offers a service type, listens for a couple of seconds, and
// answers each instance heard: its TXT keys, its port, and the address the
// answer came from.
//
// ★ READ BY TWO PROGRAMS. The server (ThreadBorderRouter: the border routers on
// the LAN) and the Thread radio bridge (ThreadRadioBridge.js), which runs as
// root, as otbr-agent's child, from a root-owned copy of this directory. That
// copy cannot import anything else from a release, so this file imports node
// built-ins ONLY, and reports a fault through the caller's onError rather than
// a logger.
//
// ★ THE ADDRESS IS THE ONE THE ANSWER CAME FROM, never a resolved host name.
// Every SONOFF Dongle-M calls itself `dongle-m.local`, so a name says nothing
// about which one answered; the sender of the packet carrying its TXT does.
//
// ⚠ The query is sent from port 5353, shared with avahi: avahi does not
// answer a query from any other port (legacy unicast) sent by another host.
// ============================================================================

import dgram from 'node:dgram';

const _GROUP     = '224.0.0.251';
const _PORT      = 5353;
// A responder answers within a few hundred ms (pi3's dongle, on Wi-Fi: 0.3-0.7
// s). The query is sent three times, because multicast on Wi-Fi drops: with two,
// 1 browse in 20 heard nothing from that dongle (2026-12-07).
const _BROWSE_MS = 2000;
const _RESEND_MS = [700, 1400];

const _TYPE_PTR = 12;
const _TYPE_TXT = 16;
const _TYPE_SRV = 33;

/**
 * Every instance of a service type heard on the LAN within a couple of
 * seconds: { instance, address, port, Txt }. `instance` is the full name
 * (`SONOFF Dongle-M_1BF8._zigbee-coordinator._tcp.local`), `Txt` its keys with
 * values as raw bytes (some are binary), `port` from its SRV record or null.
 * Never throws: a LAN that cannot be asked answers empty, after onError.
 *
 * @param {string}   service - e.g. `_meshcop._udp.local`
 * @param {function} onError - told why a browse could not run
 * @param {function} [until] - answers true for the instance being looked
 *   for, to stop listening as soon as it is heard rather than for the whole
 *   browse
 * @returns {Promise<object[]>}
 */
export function browse(service, onError = () => {}, until = null) {
    return new Promise(resolve => {
        const FOUND = new Map();   // instance name -> instance
        let Socket, done = false;
        const TIMERS = [];
        const finish = () => {
            if (done) return;
            done = true;
            TIMERS.forEach(clearTimeout);
            try { Socket?.close(); } catch { /* never opened */ }
            resolve([...FOUND.values()].filter(Instance => Instance.address));
        };
        const fail = err => { onError(err); finish(); };
        const send = query => { if (!done) Socket.send(query, _PORT, _GROUP); };
        const suffix = `.${service}`;
        try {
            Socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
            Socket.on('error', fail);
            Socket.on('message', (Message, Sender) => {
                for (const Record of _parseDns(Message)) {
                    if (!Record.name.endsWith(suffix)) continue;
                    if (Record.type !== _TYPE_TXT && Record.type !== _TYPE_SRV) continue;
                    const Instance = FOUND.get(Record.name)
                        ?? { instance: Record.name, address: null, port: null, Txt: {} };
                    if (Record.type === _TYPE_TXT) {
                        Instance.Txt     = _readTxt(Record.data);
                        Instance.address = Sender.address;
                    } else {
                        Instance.port = _readSrvPort(Record.data);
                        Instance.address ??= Sender.address;
                    }
                    FOUND.set(Record.name, Instance);
                    if (until && Instance.address && until(Instance)) finish();
                }
            });
            // ★★ THE CATCH BELOW DOES NOT COVER THIS CALLBACK — it runs after
            // the try has returned, so a throw here is uncaught and takes the
            // program down. addMembership throws ENODEV when the host has no
            // IPv4 address (Wi-Fi down), and HealthMonitor browses every 30 s
            // on a server without its own border router: pi3 crash-looped 723
            // times in one outage (2026-11-16).
            Socket.bind(_PORT, () => {
                try {
                    Socket.addMembership(_GROUP);
                    const query = _dnsQuery(service, _TYPE_PTR);
                    send(query);
                    for (const ms of _RESEND_MS) TIMERS.push(setTimeout(() => send(query), ms));
                    TIMERS.push(setTimeout(finish, _BROWSE_MS));
                } catch (err) {
                    fail(err);
                }
            });
        } catch (err) {
            fail(err);
        }
    });
}

/** A TXT value as text, or null when the key is absent. */
export function txtText(Txt, key) {
    return Txt[key] ? Txt[key].toString('utf8') : null;
}

function _dnsQuery(name, type) {
    const Labels_ = name.split('.').map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
    const Tail = Buffer.alloc(4);
    Tail.writeUInt16BE(type, 0);
    Tail.writeUInt16BE(1, 2);   // class IN
    return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...Labels_, Buffer.from([0]), Tail]);
}

// A name at `at`, following compression pointers: { name, end } where end is
// just past the name as written at `at`. Null for a malformed name.
function _readName(Message, at) {
    const Labels_ = [];
    let end = null;
    for (let guard = 0; guard < 128; guard++) {
        const length = Message[at];
        if (length === undefined) return null;
        if (length === 0) return { name: Labels_.join('.'), end: end ?? at + 1 };
        if ((length & 0xc0) === 0xc0) {
            end ??= at + 2;
            at = ((length & 0x3f) << 8) | Message[at + 1];
            continue;
        }
        Labels_.push(Message.toString('utf8', at + 1, at + 1 + length));
        at += 1 + length;
    }
    return null;
}

// Every resource record in a message, of every section: { name, type, data }.
// A malformed message answers what was read before the fault.
function _parseDns(Message) {
    const Records_ = [];
    try {
        let at = 12;
        for (let i = Message.readUInt16BE(4); i > 0; i--) at = _readName(Message, at).end + 4;
        const count = Message.readUInt16BE(6) + Message.readUInt16BE(8) + Message.readUInt16BE(10);
        for (let i = 0; i < count; i++) {
            const Name = _readName(Message, at);
            if (!Name) break;
            const type   = Message.readUInt16BE(Name.end);
            const length = Message.readUInt16BE(Name.end + 8);
            const start  = Name.end + 10;
            Records_.push({ name: Name.name, type, data: Message.subarray(start, start + length) });
            at = start + length;
        }
    } catch { /* truncated */ }
    return Records_;
}

// A TXT record's key=value strings, values as raw bytes (some are binary).
function _readTxt(Data) {
    const Txt = {};
    for (let at = 0; at < Data.length; at += 1 + Data[at]) {
        const Entry = Data.subarray(at + 1, at + 1 + Data[at]);
        const eq = Entry.indexOf(0x3d);
        if (eq > 0) Txt[Entry.toString('latin1', 0, eq)] = Entry.subarray(eq + 1);
    }
    return Txt;
}

// An SRV record's port: priority (2), weight (2), port (2), target.
function _readSrvPort(Data) {
    return Data.length >= 6 ? Data.readUInt16BE(4) : null;
}
