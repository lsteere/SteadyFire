// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// host/ThreadRadio.js — which radio otbr-agent drives, as one record
// ============================================================================
// The radio is named in ONE place, /etc/default/otbr-agent (spec D8), as one
// word of OTBR_AGENT_OPTS: a URL. This reads that word into a record, writes a
// record back as that word, and checks the options a radio is chosen by.
//
//   USB      spinel+hdlc+uart:///dev/serial/by-id/…?uart-baudrate=460800
//   network  spinel+hdlc+forkpty:///usr/local/sbin/<slug>-thread-radio-bridge
//                ?forkpty-arg=--serial=…&forkpty-arg=--mac=…&forkpty-arg=--port=…
//
// Records: { kind: 'usb', path, baud }
//          { kind: 'network', serial, macs, port, service, key, addr, name }
//          { kind: 'none' }         no radio word at all (D14): this server
//                                   drives no radio, and otbr-agent is off
//          { kind: 'other', url }   a radio this did not write (a hand-built
//                                   server's), shown and kept, never rewritten
//
// ★ READ BY THREE PROGRAMS: the radio bridge and the radio chooser, which run
// as root from a root-owned copy of this directory, and the server. So it
// imports node built-ins ONLY (see Mdns.js).
//
// ★★ THE OPTIONS ARE CHECKED STRICTLY because they end up in a root-run
// program's arguments, by way of a file systemd splits on whitespace and a URL
// otbr-agent splits on `&` and ends at `#`, passing each argument raw. Nothing
// written may contain a space, a quote, `&`, `?` or `#`: every value is held to
// a pattern that excludes them, and the one free-text value, the name, is
// percent-encoded.
// ============================================================================

import fs  from 'node:fs';
import net from 'node:net';
import { spawn } from 'node:child_process';

export const OTBR_DEFAULTS = '/etc/default/otbr-agent';

// Home Assistant's discovery type for network coordinators, and the TXT key
// its rule says is unique per device. Both DATA: another maker is a new pair
// of options, never new code (D10).
export const RADIO_SERVICE_DEFAULT = '_zigbee-coordinator._tcp.local';
export const RADIO_KEY_DEFAULT     = 'serial_number';
export const RADIO_BAUD_DEFAULT    = 460800;   // setup-otbr.sh's

// otbr-agent passes a forkpty child at most 32 arguments and drops the rest
// without a word (hdlc_interface.cpp, kMaxArguments). The MACs a radio has been
// seen with are capped well inside that.
export const RADIO_MACS_MAX = 8;

const _URL_USB     = 'spinel+hdlc+uart';
const _URL_NETWORK = 'spinel+hdlc+forkpty';

/**
 * Where the bridge says what last happened (spec D7): root-written,
 * world-readable, replaced whole. A reason, never the verdict.
 */
export function radioStatusFile(slug) {
    return `/run/${slug}/thread-radio.json`;
}

/**
 * A network radio as people see it: the name it was chosen by (its own
 * announced name), else its serial. Never a maker's name from the code.
 */
export function radioLabel(Radio) {
    return Radio.name ?? `radio ${Radio.serial ?? Radio.macs?.[0] ?? ''}`.trim();
}

/** The program a network radio's URL runs: the bridge's root-owned launcher. */
export function bridgeLauncher(slug) {
    return `/usr/local/sbin/${slug}-thread-radio-bridge`;
}

/** A radio option that does not pass. The message names the option. */
export class RadioOptionError extends Error {}

/**
 * The radio a list of options names, checked: `--none`, `--usb=PATH
 * [--baud=N]`, or a network radio's `--serial=S --mac=M (repeatable) --port=P
 * --service=T --key=K --addr=A --name=N` (the name percent-encoded). Throws
 * RadioOptionError.
 */
export function readRadioOptions(Argv_) {
    if (Argv_.includes('--none')) {
        if (Argv_.length > 1) throw new RadioOptionError('--none takes no other options');
        return { kind: 'none' };
    }
    const N = { kind: 'network', serial: null, macs: [], port: null,
                service: RADIO_SERVICE_DEFAULT, key: RADIO_KEY_DEFAULT, addr: null, name: null };
    let usb = null, baud = null;
    const bad = what => { throw new RadioOptionError(what); };

    for (const arg of Argv_) {
        const Match = /^--([a-z]+)=(.*)$/.exec(arg);
        if (!Match) bad(`unknown argument ${JSON.stringify(arg)}`);
        const [, option, value] = Match;
        switch (option) {
            case 'usb':
                // By its /dev/serial/by-id name, which survives a replug (D1).
                if (!/^\/dev\/serial\/by-id\/[A-Za-z0-9._:+,=@-]{1,200}$/.test(value)) bad('--usb must be a /dev/serial/by-id path');
                usb = value; break;
            case 'baud': {
                const n = Number(value);
                if (!Number.isInteger(n) || n < 1200 || n > 4_000_000) bad('--baud');
                baud = n; break;
            }
            case 'serial':
                if (!/^[A-Za-z0-9._:-]{1,64}$/.test(value)) bad('--serial');
                N.serial = value; break;
            case 'mac': {
                const mac = value.toLowerCase();
                if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) bad('--mac');
                if (!N.macs.includes(mac)) N.macs.push(mac);
                break;
            }
            case 'port': {
                const port = Number(value);
                if (!Number.isInteger(port) || port < 1 || port > 65535) bad('--port');
                N.port = port; break;
            }
            case 'service': {
                const service = value.endsWith('.local') ? value : `${value}.local`;
                if (!/^_[A-Za-z0-9-]{1,63}\._(tcp|udp)\.local$/.test(service)) bad('--service');
                N.service = service; break;
            }
            case 'key':
                if (!/^[A-Za-z0-9_.-]{1,32}$/.test(value)) bad('--key');
                N.key = value; break;
            case 'addr':
                if (!net.isIPv4(value)) bad('--addr');
                N.addr = value; break;
            case 'name': {
                let name;
                try { name = decodeURIComponent(value); } catch { bad('--name'); }
                if (!/^[\x20-\x7e]{1,64}$/.test(name)) bad('--name');
                N.name = name; break;
            }
            default:
                bad(`unknown option --${option}`);
        }
    }

    const network = N.serial || N.macs.length || N.port || N.addr || N.name
                 || N.service !== RADIO_SERVICE_DEFAULT || N.key !== RADIO_KEY_DEFAULT;
    if (usb) {
        if (network) bad('--usb names a USB radio, so it takes no network radio options');
        return { kind: 'usb', path: usb, baud: baud ?? RADIO_BAUD_DEFAULT };
    }
    if (baud) bad('--baud is for a USB radio (--usb)');
    if (!N.serial && N.macs.length === 0) bad('--serial or --mac is required: the radio is found by what it is');
    if (!N.serial && !N.port) bad('--port is required when the radio is found by MAC alone');
    if (N.macs.length > RADIO_MACS_MAX) bad(`at most ${RADIO_MACS_MAX} --mac`);
    return N;
}

/**
 * A radio record as the options that name it, ready for a command line: the
 * chooser's for any kind, the bridge's for a network radio.
 */
export function radioOptions(Radio) {
    if (Radio.kind === 'none') return ['--none'];
    if (Radio.kind === 'usb')  return [`--usb=${Radio.path}`, ...(Radio.baud ? [`--baud=${Radio.baud}`] : [])];
    const Argv_ = [];
    if (Radio.serial) Argv_.push(`--serial=${Radio.serial}`);
    for (const mac of Radio.macs) Argv_.push(`--mac=${mac}`);
    if (Radio.port) Argv_.push(`--port=${Radio.port}`);
    if (Radio.service !== RADIO_SERVICE_DEFAULT) Argv_.push(`--service=${Radio.service}`);
    if (Radio.key !== RADIO_KEY_DEFAULT) Argv_.push(`--key=${Radio.key}`);
    if (Radio.addr) Argv_.push(`--addr=${Radio.addr}`);
    if (Radio.name) Argv_.push(`--name=${_encode(Radio.name)}`);
    return Argv_;
}

/** A radio record as the URL otbr-agent is given; null for none. */
export function radioUrl(Radio, slug) {
    if (Radio.kind === 'none') return null;
    if (Radio.kind === 'usb') return `${_URL_USB}://${Radio.path}?uart-baudrate=${Radio.baud}`;
    if (Radio.kind === 'network') {
        return `${_URL_NETWORK}://${bridgeLauncher(slug)}?`
             + radioOptions(Radio).map(arg => `forkpty-arg=${arg}`).join('&');
    }
    throw new Error(`a ${Radio.kind} radio is not written`);
}

/**
 * The record a radio URL names. Never throws: a URL this did not write, or
 * one whose options do not pass, is { kind: 'other', url }.
 */
export function parseRadioUrl(url) {
    const at = url.indexOf('://');
    if (at < 0) return { kind: 'other', url };
    const scheme = url.slice(0, at);
    const rest   = url.slice(at + 3).split('#')[0];
    const q      = rest.indexOf('?');
    const path   = q < 0 ? rest : rest.slice(0, q);
    const Query_ = q < 0 ? [] : rest.slice(q + 1).split('&').filter(Boolean);
    const values = name => Query_.filter(part => part.startsWith(`${name}=`)).map(part => part.slice(name.length + 1));

    if (scheme === _URL_USB) {
        const baud = Number(values('uart-baudrate')[0]);
        return { kind: 'usb', path, baud: Number.isInteger(baud) && baud > 0 ? baud : null };
    }
    if (scheme === _URL_NETWORK && /\/[a-z0-9-]+-thread-radio-bridge$/.test(path)) {
        try {
            const Radio = readRadioOptions(values('forkpty-arg'));
            if (Radio.kind === 'network') return Radio;
        } catch { /* not ours to read */ }
    }
    return { kind: 'other', url };
}

/**
 * The radio URL a defaults file names: setup-otbr.sh's rule (read_kept_radio),
 * the last OTBR_AGENT_OPTS line, the one word starting `spinel+…://`. Null
 * when none is named; throws when more than one is, or the word cannot be
 * read, because then which radio this server drives is not known.
 */
export function findRadioUrl(text) {
    const Found = _findRadio(text);
    return Found ? Found.url : null;
}

/**
 * The defaults file with its radio set to `url`, and nothing else changed
 * (D13): every other option and line is kept. A file naming no radio gets it
 * before `trel://`, where setup-otbr.sh puts it; a null url takes the radio
 * out, which is how "none" is written (D14). Throws when the file has no
 * OTBR_AGENT_OPTS line, or names more than one radio.
 */
export function setRadioUrl(text, url) {
    const Opts = _optionsLine(text);
    if (!Opts) throw new Error(`${OTBR_DEFAULTS} has no OTBR_AGENT_OPTS line`);
    const Found = _findRadio(text);
    const Words_ = Opts.Words_.filter(word => word !== Found?.url);
    if (url) {
        const at = Found ? Opts.Words_.indexOf(Found.url) : Words_.findIndex(word => word.startsWith('trel://'));
        Words_.splice(at < 0 ? Words_.length : at, 0, url);
    }
    const Lines_ = text.split('\n');
    Lines_[Opts.index] = `${Opts.head}${Opts.quote}${Words_.join(' ')}${Opts.quote}`;
    return Lines_.join('\n');
}

// The last OTBR_AGENT_OPTS line (the one that counts) as its words.
function _optionsLine(text) {
    const Lines_ = text.split('\n');
    let index = -1;
    Lines_.forEach((line, i) => { if (/^\s*OTBR_AGENT_OPTS=/.test(line)) index = i; });
    if (index < 0) return null;
    const line  = Lines_[index];
    const head  = line.slice(0, line.indexOf('=') + 1);
    const value = line.slice(head.length).trim();
    const quote = /^(["']).*\1$/.test(value) ? value[0] : '';
    const inner = quote ? value.slice(1, -1) : value;
    return { index, head, quote, Words_: inner.split(/\s+/).filter(Boolean) };
}

function _findRadio(text) {
    const Opts = _optionsLine(text);
    if (!Opts) return null;
    const Urls_ = Opts.Words_.filter(word => /^spinel\+[^\s]*:\/\//.test(word));
    if (Urls_.length === 0) return null;
    if (Urls_.length > 1) throw new Error(`${OTBR_DEFAULTS} names more than one radio`);
    if (/["\\]/.test(Urls_[0])) throw new Error(`the radio named in ${OTBR_DEFAULTS} cannot be read`);
    return { url: Urls_[0], line: Opts.index };
}

// Percent-encoding with nothing left bare but letters, digits and -._~ —
// encodeURIComponent leaves !'()* too.
function _encode(text) {
    return encodeURIComponent(text).replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

const _ARP_COMPLETE = 0x2;

/** IPv4 address -> MAC for every complete entry in the kernel's neighbour table. */
export function neighbourMacs() {
    const NEIGHBOURS = new Map();
    let text = '';
    try { text = fs.readFileSync('/proc/net/arp', 'utf8'); } catch { return NEIGHBOURS; }
    for (const line of text.split('\n').slice(1)) {
        const [address, , flags, mac] = line.trim().split(/\s+/);
        if (address && mac && (parseInt(flags, 16) & _ARP_COMPLETE)) NEIGHBOURS.set(address, mac.toLowerCase());
    }
    return NEIGHBOURS;
}

/**
 * One line to the journal, under a tag. Never the console: in the bridge's
 * case that is the radio.
 */
export function journal(tag, message) {
    try {
        spawn('logger', ['-t', tag, '--', message], { stdio: 'ignore' }).on('error', () => {}).unref();
    } catch { /* nowhere left to say it */ }
}
