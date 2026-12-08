#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// host/ThreadRadioBridge.js — carries a network Thread radio to otbr-agent
// ============================================================================
// A Thread radio on the LAN (SONOFF Dongle-M, SMLIGHT SLZB, any OpenThread RCP)
// speaks the same Spinel it would over USB, on a TCP port. otbr-agent runs this
// program as its own child (spinel+hdlc+forkpty://) on a raw pty and talks
// Spinel to its stdin/stdout; this finds the radio, connects, and copies bytes
// both ways until either side ends. Spec: design/Network_Radio_Design.md.
//
//   bridge   (no mode flag) otbr-agent's child. Exits when either side ends,
//            and otbr-agent and systemd start the whole tree again.
//   --wait   the unit's ExecStartPre: returns only once the radio is found and
//            takes a connection, so a missing radio leaves the unit waiting in
//            `activating` instead of relaunched every few seconds (D4; a
//            one-minute power cut on pi3 cost 10 restarts, 2026-12-07).
//   --find   looks the radio up and prints what it found. Connects to nothing.
//
// Arguments: --slug=S (required), --serial=N and/or --mac=M (repeatable), and
// optionally --port=P, --service=_type._tcp, --key=K, --addr=A (an address
// hint), --name=N (percent-encoded, for people).
//
// ★★ THE RADIO IS FOUND BY WHAT IT IS, NEVER BY WHERE IT IS (D1, D3). First
// by its announced serial number over mDNS; else at an address where the
// kernel's neighbour table shows one of its MACs, checked AFTER connecting.
// Never "whatever answers on the port": with two radios, the wrong one would
// answer. On 2026-11-27 pi3's radio came back at a new address and a bridge
// that knew only the old one kept Thread down for 8 hours.
//
// ★★ STDERR IS THE PTY. otbr-agent gives its child the pty as stdin, stdout
// AND stderr, so one stray line (a warning, a stack trace) lands in the radio
// stream as garbage. The installed launcher sends stderr to /dev/null before
// node starts, nothing here writes to the console in bridge mode, and every
// message goes to the journal through logger(1). An uncaught fault is caught
// below so node never prints it.
//
// ★ OTBR-AGENT'S OWN TIMEOUT IS THE LIVENESS CHECK. When the radio stops
// answering, otbr-agent gives up within ~5 s and exits, which hangs up the pty
// and ends this; no keepalive tuning is needed and nothing here judges whether
// the link is alive (spec §2.3, proven on pi3 2026-12-07).
//
// Runs as root from a root-owned copy of this directory (with Mdns.js), so it
// imports node built-ins and ./Mdns.js only.
// ============================================================================

import fs              from 'node:fs';
import net             from 'node:net';
import { spawn }       from 'node:child_process';
import { browse, txtText } from './Mdns.js';

// Home Assistant's discovery type for network coordinators, and the TXT key
// its rule says is unique per device. Both DATA: another maker is a new pair
// of arguments, never new code (D10).
const _SERVICE_DEFAULT = '_zigbee-coordinator._tcp.local';
const _KEY_DEFAULT     = 'serial_number';

const _CONNECT_MS = 5000;
// ★★ A RADIO ALREADY IN USE ACCEPTS, THEN HANGS UP. pi3's Dongle-M takes the TCP
// connection, sends "BUSY" and closes it cleanly within ~30 ms; a client that
// has already written by then gets a reset instead. It does the same while it
// still holds a dead session (its old client vanished without a goodbye),
// which it let go of within ~12 s (Q7, 2026-12-07). So the radio ending the
// connection this soon, however it ends it and whatever it said first, is a
// refusal. What it says is a maker's, so it is never matched (D10).
const _SETTLED_MS    = 1500;
const _WAIT_RETRY_MS = 5000;
const _CLOSE_WAIT_MS = 2000;
// How long what --wait found is believed by the bridge that follows it. systemd
// starts otbr-agent within a moment of --wait returning.
const _WAITED_FRESH_MS = 30_000;

const _ARP_COMPLETE = 0x2;

// What happened, for the border router's health to name the cause (D7).
const _OUTCOME = {
    FOUND:     'found',
    NOT_FOUND: 'not_found',
    WRONG_MAC: 'wrong_mac',
    REFUSED:   'refused',
    LOST:      'lost',
};

const _Args = _readArgs(process.argv.slice(2));
let _report_fault = null;   // a report that cannot be written is said once, not every --wait retry

process.on('uncaughtException',  err => _fatal(err));
process.on('unhandledRejection', err => _fatal(err));

if (_Args.mode === 'find')      await _find();
else if (_Args.mode === 'wait') await _wait();
else                           await _bridge();

// ── modes ───────────────────────────────────────────────────────────────────

async function _bridge() {
    const Reached = await _reach();
    if (!Reached.Socket) {
        _report(Reached);
        _note(`${_label()}: ${_say(Reached)}`);
        process.exit(1);
    }
    const { Socket } = Reached;
    _report({ outcome: _OUTCOME.FOUND, address: Reached.address, port: Reached.port, mac: Reached.mac });
    _remember(Reached.address);
    _note(`${_label()}: connected at ${Reached.address}:${Reached.port}`);

    const started = Date.now();
    let ended = false;
    // The radio ended it: a refusal if that came within _SETTLED_MS.
    const radioEnded = detail => end({
        outcome: Date.now() - started < _SETTLED_MS ? _OUTCOME.REFUSED : _OUTCOME.LOST, detail,
    });
    const end = Outcome => {
        if (ended) return;
        ended = true;
        if (Outcome) {
            const At = { ...Outcome, address: Reached.address, port: Reached.port, mac: Reached.mac };
            _report(At);
            _note(`${_label()}: ${_say(At)}`);
        }
        Socket.destroy();
        process.exit(Outcome ? 1 : 0);
    };

    Socket.pipe(process.stdout);
    process.stdin.pipe(Socket);

    Socket.on('error', err => radioEnded(err.code ?? err.message));
    Socket.on('end',   () => radioEnded('the radio closed the connection'));
    Socket.on('close', () => radioEnded('the connection closed'));
    // otbr-agent closed its end of the pty (it exited, or is being stopped):
    // not the radio's fault, so the report stands.
    process.stdin.on('end',   () => end(null));
    process.stdin.on('error', () => end(null));
    for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(signal, () => end(null));
}

async function _wait() {
    let last = null;
    for (;;) {
        const Reached = await _reach();
        const Outcome = Reached.Socket ? await _settle(Reached) : Reached;
        _report(Outcome);
        if (Outcome.outcome !== last) _note(`${_label()}: ${_say(Outcome)}`);
        last = Outcome.outcome;
        if (Outcome.outcome === _OUTCOME.FOUND) {
            _remember(Outcome.address);
            process.exit(0);
        }
        await new Promise(resolve => setTimeout(resolve, _WAIT_RETRY_MS));
    }
}

async function _find() {
    const Candidates_ = await _candidates();
    process.stdout.write(JSON.stringify({ name: _Args.name, serial: _Args.serial, candidates: Candidates_ }, null, 2) + '\n');
}

// ── finding and connecting ──────────────────────────────────────────────────

/**
 * Where the radio may be, best first: { address, port, by, verify }.
 *
 *   wait    bridge mode only: where --wait found it, seconds ago. otbr-agent
 *           gives its child ~5 s to answer, and a browse can miss a radio on
 *           Wi-Fi (1 in 12 on pi3's dongle), so the child starts from what was
 *           just checked rather than asking the LAN again.
 *   serial  over mDNS (the serial IS the identity, so no check).
 *   mac     in the neighbour table; then the last address that worked, and
 *   last    the hint. These count only once a MAC check after connecting says
 *   hint    it is the radio.
 */
async function _candidates() {
    const Found_ = [];
    const add = (address, port, by, verify) => {
        if (address && port && !Found_.some(F => F.address === address)) Found_.push({ address, port, by, verify });
    };

    const Waited = _Args.mode === 'bridge' ? _justWaited() : null;
    if (Waited) add(Waited.address, Waited.port, 'wait', _Args.macs.length > 0);

    if (_Args.serial) {
        const isRadio = Heard => txtText(Heard.Txt, _Args.key) === _Args.serial;
        const Heard_  = await browse(_Args.service, err => _note(`mDNS browse failed: ${err.message}`),
            Heard => isRadio(Heard) && Boolean(Heard.port ?? _Args.port));
        const Match   = Heard_.find(isRadio);
        if (Match) add(Match.address, Match.port ?? _Args.port, 'serial', false);
    }
    if (_Args.macs.length > 0) {
        for (const [address, mac] of _neighbours()) if (_Args.macs.includes(mac)) add(address, _Args.port, 'mac', true);
        add(_lastAddress(), _Args.port, 'last', true);
        add(_Args.addr, _Args.port, 'hint', true);
    }
    return Found_;
}

/**
 * The radio, connected: { Socket, address, port, mac }, or an outcome saying
 * why not. A candidate found by MAC only counts once the neighbour table shows
 * one of the radio's MACs at that address.
 */
async function _reach() {
    const Candidates_ = await _candidates();
    let Why = { outcome: _OUTCOME.NOT_FOUND, detail: 'no announcement and no known address answered' };
    for (const Candidate of Candidates_) {
        let Socket;
        try { Socket = await _connect(Candidate.address, Candidate.port); }
        catch (err) {
            Why = { outcome: _OUTCOME.NOT_FOUND, address: Candidate.address, port: Candidate.port, detail: err.code ?? err.message };
            continue;
        }
        const mac = _neighbours().get(Candidate.address) ?? null;
        if (Candidate.verify && !_Args.macs.includes(mac)) {
            Socket.destroy();
            Why = { outcome: _OUTCOME.WRONG_MAC, address: Candidate.address, port: Candidate.port, mac,
                    detail: mac ? `${mac} answers there` : 'not on this network segment, so it cannot be checked' };
            continue;
        }
        return { Socket, address: Candidate.address, port: Candidate.port, mac };
    }
    return Why;
}

function _connect(address, port) {
    return new Promise((resolve, reject) => {
        const Socket = net.connect({ host: address, port, noDelay: true });
        const timer = setTimeout(() => { Socket.destroy(); reject(new Error('timed out')); }, _CONNECT_MS);
        Socket.once('connect', () => { clearTimeout(timer); Socket.removeAllListeners('error'); resolve(Socket); });
        Socket.once('error',   err => { clearTimeout(timer); reject(err); });
    });
}

/**
 * --wait's check that the radio KEEPS the connection (see _SETTLED_MS): one
 * that ends it within the window has refused. Sends nothing, and is closed
 * cleanly afterwards and waited for, so the radio is free when otbr-agent's
 * own bridge connects.
 */
function _settle(Reached) {
    const { Socket } = Reached;
    const At = { address: Reached.address, port: Reached.port, mac: Reached.mac };
    return new Promise(resolve => {
        let settled = false;
        const refused = detail => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            Socket.destroy();
            resolve({ outcome: _OUTCOME.REFUSED, ...At, detail });
        };
        const timer = setTimeout(() => {
            settled = true;
            Socket.removeAllListeners();
            Socket.on('error', () => {});
            const closed = setTimeout(() => { Socket.destroy(); resolve({ outcome: _OUTCOME.FOUND, ...At }); }, _CLOSE_WAIT_MS);
            Socket.once('close', () => { clearTimeout(closed); resolve({ outcome: _OUTCOME.FOUND, ...At }); });
            Socket.end();
        }, _SETTLED_MS);
        Socket.on('error', err => refused(err.code ?? err.message));
        Socket.on('end',   () => refused('the radio closed the connection'));
        Socket.on('close', () => refused('the connection closed'));
        Socket.resume();   // anything the radio sends is not ours to read
    });
}

/** IPv4 address -> MAC for every complete entry in the kernel's neighbour table. */
function _neighbours() {
    const NEIGHBOURS = new Map();
    let text = '';
    try { text = fs.readFileSync('/proc/net/arp', 'utf8'); } catch { return NEIGHBOURS; }
    for (const line of text.split('\n').slice(1)) {
        const [address, , flags, mac] = line.trim().split(/\s+/);
        if (address && mac && (parseInt(flags, 16) & _ARP_COMPLETE)) NEIGHBOURS.set(address, mac.toLowerCase());
    }
    return NEIGHBOURS;
}

// ── what it says, and where ─────────────────────────────────────────────────

function _label() {
    return _Args.name ?? (_Args.serial ? `radio ${_Args.serial}` : `radio ${_Args.macs[0]}`);
}

function _say(Outcome) {
    const at = Outcome.address ? ` (${Outcome.address}${Outcome.port ? `:${Outcome.port}` : ''})` : '';
    switch (Outcome.outcome) {
        case _OUTCOME.FOUND:     return `found${at}`;
        case _OUTCOME.NOT_FOUND: return `not on the network${at}: ${Outcome.detail}`;
        case _OUTCOME.WRONG_MAC: return `something else answers at its last address${at}: ${Outcome.detail}`;
        case _OUTCOME.REFUSED:   return `refused the connection${at}: another program or server is using it, or it still holds an old connection`;
        case _OUTCOME.LOST:      return `connection lost${at}: ${Outcome.detail}`;
        default:                return Outcome.outcome;
    }
}

/**
 * The outcome, for the server to read (D7): /run/<slug>/thread-radio.json,
 * root-written, world-readable, replaced whole. A reason, never the verdict:
 * the server's verdict stays systemd's. Not written by --find.
 */
function _report(Outcome) {
    if (_Args.mode === 'find') return;
    const dir  = `/run/${_Args.slug}`;
    const file = `${dir}/thread-radio.json`;
    const Body = {
        outcome: Outcome.outcome,
        mode:    _Args.mode,
        name:    _Args.name,
        serial:  _Args.serial,
        address: Outcome.address ?? null,
        port:    Outcome.port ?? null,
        mac:     Outcome.mac ?? null,
        detail:  Outcome.detail ?? null,
        at:      new Date().toISOString(),
    };
    try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(Body) + '\n', { mode: 0o644 });
        fs.renameSync(`${file}.tmp`, file);
        _report_fault = null;
    } catch (err) {
        if (err.message !== _report_fault) _note(`Could not write ${file}: ${err.message}`);
        _report_fault = err.message;
    }
}

// What --wait found, if it found the radio in the last _WAITED_FRESH_MS.
function _justWaited() {
    try {
        const Status = JSON.parse(fs.readFileSync(`/run/${_Args.slug}/thread-radio.json`, 'utf8'));
        const fresh  = Date.now() - Date.parse(Status.at) < _WAITED_FRESH_MS;
        const ours   = Status.serial === _Args.serial;
        return Status.mode === 'wait' && Status.outcome === _OUTCOME.FOUND && fresh && ours && net.isIPv4(Status.address)
            ? { address: Status.address, port: Status.port ?? _Args.port }
            : null;
    } catch {
        return null;
    }
}

// The last address the radio was reached at, kept across a reboot (when the
// neighbour table starts empty). A hint only: it is MAC-checked before use.
function _addressFile() {
    return `/var/lib/${_Args.slug}/thread-radio-address`;
}

function _lastAddress() {
    try {
        const address = fs.readFileSync(_addressFile(), 'utf8').trim();
        return net.isIPv4(address) ? address : null;
    } catch {
        return null;
    }
}

function _remember(address) {
    if (!address || address === _lastAddress()) return;
    try { fs.writeFileSync(_addressFile(), `${address}\n`, { mode: 0o644 }); }
    catch (err) { _note(`Could not keep the radio's address: ${err.message}`); }
}

/** One line to the journal. Never the console: in bridge mode that is the radio. */
function _note(message) {
    try {
        spawn('logger', ['-t', `${_Args?.slug ?? 'thread-radio'}-thread-radio-bridge`, '--', message], { stdio: 'ignore' })
            .on('error', () => {})
            .unref();
    } catch { /* nowhere left to say it */ }
}

function _fatal(err) {
    _note(`Stopped by a fault: ${err?.stack ?? err}`);
    process.exit(1);
}

// ── arguments ───────────────────────────────────────────────────────────────

/**
 * Validated strictly: they come from /etc/default/otbr-agent through
 * otbr-agent's forkpty-arg list, which passes them raw (split on `&`, never
 * decoded), and the program runs as root.
 */
function _readArgs(Argv_) {
    const A = { mode: 'bridge', slug: null, serial: null, macs: [], port: null,
                service: _SERVICE_DEFAULT, key: _KEY_DEFAULT, addr: null, name: null };
    const bad = what => { _noteEarly(`Refused: ${what}`); process.exit(2); };

    for (const arg of Argv_) {
        if (arg === '--wait') { A.mode = 'wait'; continue; }
        if (arg === '--find') { A.mode = 'find'; continue; }
        const Match = /^--([a-z]+)=(.*)$/.exec(arg);
        if (!Match) bad(`unknown argument ${JSON.stringify(arg)}`);
        const [, option, value] = Match;
        switch (option) {
            case 'slug':
                if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(value)) bad('--slug');
                A.slug = value; break;
            case 'serial':
                if (!/^[A-Za-z0-9._:-]{1,64}$/.test(value)) bad('--serial');
                A.serial = value; break;
            case 'mac': {
                const mac = value.toLowerCase();
                if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) bad('--mac');
                if (!A.macs.includes(mac)) A.macs.push(mac);
                break;
            }
            case 'port': {
                const port = Number(value);
                if (!Number.isInteger(port) || port < 1 || port > 65535) bad('--port');
                A.port = port; break;
            }
            case 'service': {
                const service = value.endsWith('.local') ? value : `${value}.local`;
                if (!/^_[A-Za-z0-9-]{1,63}\._(tcp|udp)\.local$/.test(service)) bad('--service');
                A.service = service; break;
            }
            case 'key':
                if (!/^[A-Za-z0-9_.-]{1,32}$/.test(value)) bad('--key');
                A.key = value; break;
            case 'addr':
                if (!net.isIPv4(value)) bad('--addr');
                A.addr = value; break;
            case 'name': {
                let name;
                try { name = decodeURIComponent(value); } catch { bad('--name'); }
                if (!/^[\x20-\x7e]{1,64}$/.test(name)) bad('--name');
                A.name = name; break;
            }
            default:
                bad(`unknown option --${option}`);
        }
    }
    if (!A.slug) bad('--slug is required');
    if (!A.serial && A.macs.length === 0) bad('--serial or --mac is required: the radio is found by what it is');
    if (!A.serial && !A.port) bad('--port is required when the radio is found by MAC alone');
    return A;
}

// Before _Args exists, _note cannot name the tag; this one can.
function _noteEarly(message) {
    try {
        spawn('logger', ['-t', 'thread-radio-bridge', '--', message], { stdio: 'ignore' }).on('error', () => {}).unref();
    } catch { /* nowhere left to say it */ }
}
