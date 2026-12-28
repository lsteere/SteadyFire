// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// THREAD - OpenThread Border Router client
// ============================================================================
// Reads the Thread mesh from the local border router (otbr-agent) over its
// REST API: which devices are on it, who links to whom, and how well each
// link hears the other. Also which network it runs, switching it to another,
// and starting one on a border router that runs none (CREDENTIALS, below).
//
// ★ THREAD, NOT MATTER. Thread is the radio network under Matter-over-Thread,
// and nothing here knows a Matter node exists. Devices are named by their
// Thread extended address; MatterAdapter.js owns the step that turns one into a
// node_cid, because only Matter knows a node's address.
//
// ★ REST, NOT ot-ctl. ot-ctl needs root; the REST API listens on loopback and
// answers this unprivileged server. Its JSON:API endpoints (`/api/...`) are the
// newer surface — a border router built before them answers 404, which is
// reported as "this border router cannot map its network", never as an empty
// mesh.
//
// ⚠ The API's own openapi.yaml is WRONG in places. The routing table type is
// `route`, not `route64`, and a request is refused (bare 422) unless it sends
// BOTH the JSON:API Content-Type and Accept headers. The real names are in
// ot-br-posix src/rest/diagnostic_types.hpp; the reason for a 422 is only in
// `journalctl -u otbr-agent`.
//
// HOW THE MAP IS WALKED. Outward from the border router: ask each ROUTER for
// its router neighbours and its children, and ask every newly found router the
// same, until none are new. Children are never asked anything — their parent
// already reports how well it hears them, and asking a sleepy device would
// wake it. The price is that a child link carries one reading (the parent's)
// where a router link carries two.
//
// ★ THE DEVICE LIST COMES FIRST. A router is asked by its extended address,
// and the border router turns that into a mesh address through its own
// `/api/devices` collection. On a border router whose collection was never
// filled, every query goes to `<prefix>::0`, is dropped, and the task still
// reports `completed` after the full timeout — with no result, even for the
// border router itself ("Diag set is empty" in the journal). So each walk
// refreshes the collection before it asks anything.
//
// HOW A DEVICE'S PATH IS FOUND. The routing table each router reports names
// no next hop — only, per router on the mesh, the quality of its own direct
// link to it and its cost to reach it. The next hop is the neighbour whose
// link cost plus ITS cost to the border router equals this router's cost:
// the routers' own figures, so the path is the one they are using rather
// than one predicted from signal. A sleeping device's first hop is its
// parent.
//
// ★ EACH DEVICE CARRIES ITS MESH-LOCAL ADDRESS TOO. The extended address is
// the walk's key, but not every device reports it as its own: a U-tec lock
// names its factory EUI-64 instead, so a lookup by extended address alone
// leaves it unmatched. The ML-EID interface id (from the same device list)
// is a second name for the same radio that every Thread device does carry.
//
// ★ OURS IS NOT THE ONLY BORDER ROUTER. A device paired here can be joined to
// another mesh entirely — kept from a server it was moved off without a reset
// — and reach us over the LAN through THAT mesh's border router. Our walk
// never sees it. Every border router announces itself on the LAN
// (`_meshcop._udp`, mDNS) with the extended PAN id of the mesh it runs, which
// is the id a device names its own network by, so each walk also lists them
// (host/Mdns.js).
// ============================================================================

import dgram   from 'node:dgram';
import fs      from 'node:fs';
import os      from 'node:os';
import { execFile } from 'node:child_process';
import { log } from '../../../shared/Utils.js';
import { SLUG } from '../../../shared/Brand.js';
import { browse, txtText } from './Mdns.js';
import { OTBR_DEFAULTS, RADIO_BAUD_DEFAULT, RADIO_SERVICE_DEFAULT, RADIO_KEY_DEFAULT, findRadioUrl, parseRadioUrl, radioLabel, radioStatusFile,
         readRadioOptions, radioOptions, neighbourMacs } from './ThreadRadio.js';
import { setupCommand } from './_setupCommand.js';
import { MANIFEST_PATH, manifestServerName } from '../../../shared/Manifest.js';

// The OTBR build default. The REST server binds loopback only, so this is the
// address on every install that runs one; config.matter.otbr_url overrides it.
// A USB radio's own name and serial, as it reports them over USB: sysfs keeps
// them on the USB device, the first directory above the tty's that has an
// idVendor. The name is the product, with the maker in front unless the
// product already starts with it ("SONOFF Dongle Lite MG21"). Any Linux, any
// maker: nothing here knows a model.
//
// ★ The by-id link stays what is STORED and chosen (it survives a replug, D1);
// this is only what a person reads. Unreadable (unplugged, no sysfs, a device
// that reports no product) → the link's own name, as before.
function _usbIdentity(link) {
    const Fallback = { name: link.split('/').pop(), serial: null };
    try {
        const tty = fs.realpathSync(link).split('/').pop();
        let dir = fs.realpathSync(`/sys/class/tty/${tty}/device`);
        while (dir.length > 1 && !fs.existsSync(`${dir}/idVendor`)) dir = dir.slice(0, dir.lastIndexOf('/'));
        const read = file => {
            try { return fs.readFileSync(`${dir}/${file}`, 'utf8').trim() || null; }
            catch { return null; }
        };
        const product = read('product');
        if (!product) return Fallback;
        const maker = read('manufacturer');
        const name = maker && !product.toLowerCase().startsWith(maker.toLowerCase()) ? `${maker} ${product}` : product;
        return { name, serial: read('serial') };
    } catch {
        return Fallback;
    }
}

// The server name one address's manifest carries, or null (see serverNames).
async function _askServerName(address, port) {
    try {
        const res = await fetch(`http://${address}:${port}${MANIFEST_PATH}`,
            { redirect: 'error', signal: AbortSignal.timeout(_PEER_NAME_TIMEOUT_MS) });
        if (!res.ok) return null;
        const text = await res.text();
        return text.length > _PEER_NAME_MAX_BYTES ? null : manifestServerName(JSON.parse(text));
    } catch {
        return null;
    }
}

// Naming a border router by the server it runs on (serverNames): how long one
// address is asked, how long an answer is kept, and the most of a reply read.
const _PEER_NAME_TIMEOUT_MS = 1500;
const _PEER_NAME_KEEP_MS    = 5 * 60_000;
const _PEER_NAME_MAX_BYTES  = 8192;
// Only these are ever asked: an address that announced a border router on this
// LAN, so a private or link-local IPv4 one.
const _PRIVATE_IPV4 = /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)\d{1,3}\.\d{1,3}(\.\d{1,3})?$/;

const _DEFAULT_URL = 'http://127.0.0.1:8081';

const _JSON_API = 'application/vnd.api+json';

// Per-router budget. A router answers a diagnostic query in well under a
// second; this bounds a router that has dropped off the mesh since it was
// last heard of, which never answers at all.
const _QUERY_TIMEOUT_S = 10;
const _POLL_MS         = 250;

// What each router is asked. Nothing that needs the device to do work beyond
// reading its own tables.
const _TYPES = ['extAddress', 'rloc16', 'mode', 'children', 'routerNeighbors', 'route'];

// Thread's cost for a link of each quality — what the routers add up to cost a
// route, so matching their reported costs needs the same table.
const _LINK_COST = { 3: 1, 2: 2, 1: 4, 0: 16 };

// A route longer than this is a loop in figures caught mid-change, not a path.
const _MAX_HOPS = 32;

// The border-router announcement.
const _MESHCOP = '_meshcop._udp.local';

const _TEXT = 'text/plain';

// Operational Dataset TLV types (Thread spec 8.10.1) — only those read here.
const _TLV_CHANNEL          = 0;
const _TLV_EXT_PAN_ID       = 2;
const _TLV_NETWORK_NAME     = 3;

// A dataset's TLVs, type -> value, or null for hex that is not a whole set.
function _parseTlvs(hex) {
    if (typeof hex !== 'string' || !/^([0-9a-fA-F]{2})+$/.test(hex.trim())) return null;
    const Bytes = Buffer.from(hex.trim(), 'hex');
    const Tlvs  = new Map();
    for (let at = 0; at < Bytes.length; ) {
        if (at + 2 > Bytes.length) return null;
        const type = Bytes[at], length = Bytes[at + 1];
        if (at + 2 + length > Bytes.length) return null;
        if (!Tlvs.has(type)) Tlvs.set(type, Bytes.subarray(at + 2, at + 2 + length));
        at += 2 + length;
    }
    return Tlvs;
}

// A router's id is the top six bits of its RLOC16 ("0x8000" -> 32).
function _routerId(rloc16) {
    const n = parseInt(rloc16, 16);
    return Number.isFinite(n) ? n >> 10 : null;
}

// Thread's own link-quality bands, from link margin (dB above the noise floor):
// the same 0–3 scale the stack itself uses to cost routes. One rule for every
// link, router or child, so a line's band means the same thing everywhere.
function _linkQuality(link_margin) {
    if (link_margin == null) return null;
    if (link_margin > 20) return 3;
    if (link_margin > 10) return 2;
    if (link_margin > 2)  return 1;
    return 0;
}

// The route a border router offers to its mesh: an `omr` TXT value is one byte
// of prefix length in bits, then the prefix. { prefix (hex), length }, or null
// for a border router that does not announce one.
function _readOmr(Value) {
    if (!Value || Value.length < 2 || (Value.length - 1) * 8 < Value[0]) return null;
    return { prefix: Value.subarray(1).toString('hex'), length: Value[0] };
}

// The longest network name Thread allows, in bytes (OT_NETWORK_NAME_MAX_SIZE).
const _NETWORK_NAME_MAX_BYTES = 16;

// An instance name as people read it: the part before its service type.
function _instanceName(instance, service) {
    const suffix = `.${service}.local`;
    return instance.endsWith(suffix) ? instance.slice(0, -suffix.length) : instance;
}

// A radio's name as the chooser takes it: printable ASCII, at most 64.
function _plainName(name) {
    const plain = String(name ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 64);
    return plain || null;
}

export class ThreadBorderRouter {

    // How an operator gives this machine a border router of its own: the opt-in
    // script, which builds OTBR and leaves it running with no network.
    static SETUP_COMMAND = setupCommand('setup-otbr.sh');

    // The radio chooser (deploy/_lib.sh ensure_thread_radio), run through sudo
    // with any arguments: it checks its own. Declared by the adapter that uses
    // this class, in its sudoCommands().
    static RADIO_CHOOSER = `/usr/local/sbin/${SLUG}-thread-radio`;

    // How long the chooser may take: a network radio's mDNS lookup and its
    // version question, then a restart that is not waited for.
    static RADIO_CHOOSE_TIMEOUT_MS = 90_000;

    // How long what the radio bridge last said is believed as the cause. It
    // writes on every --wait try (every few seconds) and every connection, so
    // an older file is about a radio that is no longer being looked for.
    static RADIO_STATUS_FRESH_MS = 2 * 60_000;

    constructor(app, config = {}) {
        this.App  = app;
        this._url = config.url || _DEFAULT_URL;
        // address -> { name, at }: serverNames' answers, misses included.
        this._PEER_NAMES = new Map();
        // network id -> the name its border routers last announced (networkName).
        this._NETWORK_NAMES = new Map();
        // The last network this border router was seen running, or was put on,
        // as hex (it holds the key), and who stores it across a restart. See
        // lastActiveDataset.
        this._last_hex  = config.last_dataset || null;
        this._onNetwork = config.onNetwork ?? null;
    }

    /**
     * The radio this server's border router drives, as the defaults file names
     * it (D8): a ThreadRadio.js record ({ kind: 'usb' | 'network' | 'none' |
     * 'other' }) with `label` for a network radio, and what the bridge last
     * said of it: `address`, `firmware`, `outcome`, `at`. { kind: 'unreadable',
     * detail } when the file names more than one radio or cannot be read; null
     * when there is no defaults file.
     */
    radio() {
        let text;
        try { text = fs.readFileSync(OTBR_DEFAULTS, 'utf8'); }
        catch { return null; }
        let Radio;
        try {
            const url = findRadioUrl(text);
            Radio = url ? parseRadioUrl(url) : { kind: 'none' };
        } catch (err) {
            return { kind: 'unreadable', detail: err.message };
        }
        if (Radio.kind === 'usb') return { ...Radio, ..._usbIdentity(Radio.path) };
        if (Radio.kind !== 'network') return Radio;

        const Out = { ...Radio, label: radioLabel(Radio) };
        try {
            const Status = JSON.parse(fs.readFileSync(radioStatusFile(SLUG), 'utf8'));
            if ((Status.serial ?? null) === Radio.serial) {
                Object.assign(Out, { address: Status.address ?? null, firmware: Status.firmware ?? null,
                                     outcome: Status.outcome ?? null, at: Status.at ?? null });
            }
        } catch { /* the bridge has not run yet */ }
        return Out;
    }

    /**
     * The radios a person can choose (D5): { usb: [{ path, name, serial }], network:
     * [{ service, serial, name, address, port, mac }] }. USB is every serial
     * device in /dev/serial/by-id (a Zigbee stick too: nothing is asked until
     * one is picked). Network is every instance announced under the given
     * service types; `serial` is the value of the type's identity key, null when
     * the announcement has none (then it is found by MAC, which is weaker).
     * Nothing is connected to (Q9).
     *
     * @param {{service: string, identity_key: string}[]} Services_
     */
    async listRadios(Services_) {
        const dir = '/dev/serial/by-id';
        let usb = [];
        try { usb = fs.readdirSync(dir).sort().map(link => ({ path: `${dir}/${link}`, ..._usbIdentity(`${dir}/${link}`) })); }
        catch { /* no USB serial devices */ }

        const Heard__ = await Promise.all(Services_.map(S =>
            browse(`${S.service}.local`, err => log(this.App, 'WARN', 'ThreadBorderRouter', `Could not look for Thread radios: ${err.message}`))
                .then(Heard_ => Heard_.map(Heard => ({ S, Heard })))));
        const MACS = neighbourMacs();
        const network = Heard__.flat()
            .filter(({ Heard }) => Heard.port)
            .map(({ S, Heard }) => ({
                service: S.service,
                serial:  txtText(Heard.Txt, S.identity_key),
                name:    _instanceName(Heard.instance, S.service),
                address: Heard.address,
                port:    Heard.port,
                mac:     MACS.get(Heard.address) ?? null,
            }));
        return { usb, network };
    }

    /**
     * Choose the radio (D5), through the root chooser. `Choice` is what the
     * Radio row picked:
     *   { kind: 'usb', path }
     *   { kind: 'network', service, serial, name, address, port }  one listed
     *   { kind: 'address', address, port }                         one typed (Q3)
     *   { kind: 'none' }   switched off (D14); whether anything still needs
     *                      it is the adapter's to ask first
     * Answers the chooser's own { ok, changed, radio, firmware } or { ok:
     * false, reason, detail }; throws only on what is not the chooser's to say.
     *
     * ★ A RADIO FOUND WITHOUT A SERIAL IS KNOWN BY ITS MAC, learnt here: one
     * UDP packet to the discard port makes the kernel find it, and the
     * radio's own port is never touched. With no MAC (it is not on this
     * network segment) it is refused, since an address alone is not an
     * identity (D1).
     *
     * @param {object} Choice
     * @param {{service: string, identity_key: string}[]} Services_
     */
    async setRadio(Choice, Services_) {
        const Argv_ = await this._chooserOptions(Choice ?? {}, Services_);
        if (!Array.isArray(Argv_)) return Argv_;   // refused before the chooser
        return new Promise(resolve => {
            execFile('sudo', ['-n', ThreadBorderRouter.RADIO_CHOOSER, 'set', ...Argv_],
                { timeout: ThreadBorderRouter.RADIO_CHOOSE_TIMEOUT_MS }, (err, stdout, stderr) => {
                    const line = String(stdout ?? '').trim().split('\n').pop();
                    try { return resolve(JSON.parse(line)); } catch { /* not the chooser's answer */ }
                    const why = String(stderr ?? '').trim() || err?.message || 'no answer';
                    resolve({ ok: false, reason: /password|not allowed|sudoers/i.test(why) ? 'no_permission' : 'fault', detail: why });
                });
        });
    }

    // The chooser's options for a choice, checked here as they will be there,
    // or the refusal.
    async _chooserOptions(Choice, Services_) {
        let Radio;
        if (Choice.kind === 'none') {
            Radio = { kind: 'none' };
        } else if (Choice.kind === 'usb') {
            const Current = this.radio();
            const baud = Current?.kind === 'usb' && Current.baud ? Current.baud : RADIO_BAUD_DEFAULT;
            Radio = { kind: 'usb', path: String(Choice.path ?? ''), baud };
        } else if (Choice.kind === 'network' || Choice.kind === 'address') {
            const Service = Choice.kind === 'network'
                ? Services_.find(S => S.service === Choice.service)
                : null;
            if (Choice.kind === 'network' && !Service) {
                return { ok: false, reason: 'usage', detail: `${Choice.service} is not a Thread radio announcement` };
            }
            const mac = await this._learnMac(String(Choice.address ?? ''));
            if (!Choice.serial && !mac) {
                return { ok: false, reason: 'no_mac', detail: `Nothing on this network segment answers at ${Choice.address}` };
            }
            Radio = {
                kind:    'network',
                serial:  Choice.kind === 'network' ? Choice.serial ?? null : null,
                macs:    mac ? [mac] : [],
                port:    Number(Choice.port),
                service: Service ? `${Service.service}.local` : RADIO_SERVICE_DEFAULT,
                key:     Service?.identity_key ?? RADIO_KEY_DEFAULT,
                addr:    String(Choice.address ?? ''),
                name:    _plainName(Choice.name),
            };
        } else {
            return { ok: false, reason: 'usage', detail: 'Choose a USB radio, a network radio, an address, or none' };
        }
        try { return radioOptions(readRadioOptions(radioOptions(Radio))); }
        catch (err) { return { ok: false, reason: 'usage', detail: err.message }; }
    }

    // The MAC at an IPv4 address on this segment, or null.
    async _learnMac(address) {
        if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return null;
        const known = neighbourMacs().get(address);
        if (known) return known;
        await new Promise(resolve => {
            const Socket = dgram.createSocket('udp4');
            Socket.on('error', () => { Socket.close(); resolve(); });
            Socket.send(Buffer.alloc(0), 9, address, () => { Socket.close(); resolve(); });
        });
        for (const wait of [300, 1000]) {
            await new Promise(resolve => setTimeout(resolve, wait));
            const mac = neighbourMacs().get(address);
            if (mac) return mac;
        }
        return null;
    }

    /**
     * Why this server's own border router is down, as far as its radio can
     * say (spec §6): { gap, message, radio } or null for no known cause. Asked
     * only once the border router reads down, since the verdict is systemd's:
     * the bridge's status file is a REASON, and an old file must never invent
     * one. It counts only when it is about the radio the defaults file names
     * now and was written in the last RADIO_STATUS_FRESH_MS.
     *
     *   not_found   radio_not_found         <radio> is not on the network
     *   wrong_mac   radio_moved             something else answers at its last address
     *   refused     radio_in_use            another program or server is using it
     *   not_thread  radio_not_thread        it no longer answers as a Thread radio
     *   found       border_router_crashing  found, but otbr-agent keeps stopping
     *               (only while it is starting or running: one a person stopped is not crashing)
     *   USB radio missing  radio_unplugged
     *
     * @param {string} state  otbr-agent's ActiveState
     */
    radioTrouble(state) {
        let Radio;
        try {
            const url = findRadioUrl(fs.readFileSync(OTBR_DEFAULTS, 'utf8'));
            Radio = url ? parseRadioUrl(url) : null;
        } catch {
            return null;
        }
        if (Radio?.kind === 'usb') {
            return fs.existsSync(Radio.path) ? null
                : { gap: 'radio_unplugged', message: 'The USB Thread radio is unplugged.', radio: null };
        }
        if (Radio?.kind !== 'network') return null;

        let Status;
        try { Status = JSON.parse(fs.readFileSync(radioStatusFile(SLUG), 'utf8')); }
        catch { return null; }
        const fresh = Date.now() - Date.parse(Status.at) < ThreadBorderRouter.RADIO_STATUS_FRESH_MS;
        if (!fresh || (Status.serial ?? null) !== Radio.serial) return null;

        const radio = radioLabel(Radio);
        switch (Status.outcome) {
            case 'not_found':  return { gap: 'radio_not_found',  radio, message: `${radio} is not on the network.` };
            case 'wrong_mac':  return { gap: 'radio_moved',      radio, message: `Something else answers at ${radio}'s last address.` };
            case 'refused':    return { gap: 'radio_in_use',     radio, message: `${radio} is being used by another program or server.` };
            case 'not_thread': return { gap: 'radio_not_thread', radio, message: `${radio} no longer answers as a Thread radio.` };
            case 'found':
                return state === 'inactive' || state === 'failed' ? null
                    : { gap: 'border_router_crashing', radio, message: `${radio} is found, but the border router keeps stopping.` };
            default:
                return null;
        }
    }

    /**
     * Does the border router run on THIS machine? True for the build default
     * (loopback — the REST API binds nowhere else) and for a configured
     * address that is one of this machine's own; false for one elsewhere on
     * the LAN. What the map asks to draw it attached to the server rather
     * than reached over the network.
     *
     * @returns {boolean}
     */
    get is_local() {
        let host;
        try { host = new URL(this._url).hostname.replace(/^\[|\]$/g, ''); }
        catch { return false; }
        if (host === 'localhost' || host === '::1' || host.startsWith('127.')) return true;
        const name = os.hostname();
        if (host === name || host === `${name}.local`) return true;
        return Object.values(os.networkInterfaces()).flat().some(I => I?.address === host);
    }

    /**
     * Walk the mesh and return every device and link the border router can
     * reach, in Thread terms (devices keyed by extended address).
     *
     * @returns {Promise<{technology:string, network:string|null, captured_at:string,
     *   devices:Array<{id:string, ml_eid_iid:string|null, role:string, sleepy:boolean,
     *                  answered:boolean, path:Array<object>|null}>,
     *   links:Array<{from:string, to:string, kind:string, rssi:number|null,
     *                quality:number|null, on_path:boolean, readings:Array<object>}>}>}
     */
    async getTopology() {
        const Self_ = await this._get('/node');
        if (!Self_?.extAddress) {
            throw new Error('The border router did not say which device it is');
        }

        // Listening for the LAN's border routers takes a fixed couple of
        // seconds, so it runs alongside the walk rather than after it.
        const Browse = this.browseBorderRouters();

        await this._refreshDevices();

        const Devices = new Map();   // ext address -> device
        const Links   = new Map();   // pair key    -> link
        const Routes  = new Map();   // ext address -> { router_id, COSTS: Map(router id -> {cost, quality}) }

        Devices.set(Self_.extAddress, {
            id: Self_.extAddress, role: 'border_router', sleepy: false, answered: false,
        });

        let frontier = [Self_.extAddress];
        while (frontier.length > 0) {
            const Results = await this._diagnose(frontier);
            const found = [];

            for (const id of frontier) {
                const Diag = Results.get(id);
                if (!Diag) continue;
                Devices.get(id).answered = true;
                Routes.set(id, this._readRoutes(Diag));

                for (const N of Diag.routerNeighbors ?? []) {
                    if (!N.extAddress) continue;
                    if (!Devices.has(N.extAddress)) {
                        Devices.set(N.extAddress, {
                            id: N.extAddress, role: 'router', sleepy: false, answered: false,
                        });
                        found.push(N.extAddress);
                    }
                    this._addReading(Links, id, N.extAddress, 'router', N);
                }

                for (const C of Diag.children ?? []) {
                    if (!C.extAddress) continue;
                    if (!Devices.has(C.extAddress)) {
                        Devices.set(C.extAddress, {
                            id: C.extAddress, role: 'end_device',
                            sleepy: C.rxOnWhenIdle === false, answered: false,
                        });
                    }
                    this._addReading(Links, id, C.extAddress, 'child', C);
                }
            }
            frontier = found;
        }

        // A child is never asked, so "answered" would read false for every one
        // of them. It is heard of through its parent, which is the answer.
        for (const D of Devices.values()) {
            if (D.role === 'end_device') D.answered = true;
        }

        const br_id = _routerId(Self_.rloc16);
        for (const D of Devices.values()) {
            D.path = this._pathOf(D, Self_.extAddress, br_id, Devices, Links, Routes);
        }
        this._markPaths(Devices, Links);

        const ML_EID_IID = await this._readMlEids();
        for (const D of Devices.values()) {
            D.ml_eid_iid = ML_EID_IID.get(D.id) ?? null;
        }

        return {
            technology:     'Thread',
            network:        Self_.networkName ?? null,
            network_id:     Self_.extPanId?.toLowerCase() ?? null,
            captured_at:    new Date().toISOString(),
            devices:        [...Devices.values()],
            links:          [...Links.values()],
            border_routers: await Browse,
        };
    }

    /**
     * Every border router announcing itself on the LAN, ours included:
     * { network_id, network, id, name, address, Omr }, network_id being the
     * extended PAN id of the mesh it runs and id its own extended address,
     * both as bare lower-case hex. The address is the host that answered; Omr
     * is the route it offers to the mesh, null if it does not say.
     * Never throws — a LAN that cannot be asked answers empty, logged.
     *
     * @returns {Promise<object[]>}
     */
    async browseBorderRouters() {
        const Heard_ = await browse(_MESHCOP, err =>
            log(this.App, 'DEBUG', 'THREAD', `Border router browse failed: ${err.message}`));
        const Routers_ = Heard_.filter(Heard => Heard.Txt.xp).map(({ Txt, address }) => ({
            network_id: Txt.xp.toString('hex'),
            network:    Txt.nn?.toString('utf8') ?? null,
            id:         Txt.xa?.toString('hex') ?? null,
            name:       [Txt.vn, Txt.mn].filter(Boolean).map(v => v.toString('utf8')).join(' ') || null,
            address,
            Omr:        _readOmr(Txt.omr),
        }));
        for (const Router of Routers_) {
            if (Router.network) this._NETWORK_NAMES.set(Router.network_id, Router.network);
        }
        return Routers_;
    }

    /**
     * A network's name as its border routers last announced it, from the
     * browses already made (HealthMonitor's, every 30 seconds) — never a browse
     * of its own. Null for a network no border router has been heard for.
     *
     * ★ Better than what a device reports: its ThreadNetworkDiagnostics name
     * can stay on the network it left (2026-12-10, a device moved to "Tst"
     * still said "OpenThread-e7c0").
     *
     * @param {string} network_id - bare lower-case hex
     * @returns {string|null}
     */
    networkName(network_id) {
        return this._NETWORK_NAMES.get(network_id) ?? null;
    }

    /**
     * The server name of each address that is another of our servers with a
     * name set: Map address -> name. A border router announces only a generic
     * name ("OpenThread BorderRouter #D798", and a host name made from its
     * radio's address), so the Thread card and the network map name one by
     * the server it runs on, read from the web app manifest that server serves to anyone, on
     * this server's own web port. Anything else (an Apple or Google border
     * router, a server with no name, one on another port or on HTTPS, no
     * answer) is simply absent, and its address is shown.
     *
     * ★ For the Thread card and a mesh walk — never inside browseBorderRouters, which
     * HealthMonitor runs every 30 seconds. Answers kept _PEER_NAME_KEEP_MS,
     * misses too, so a card opened twice does not ask twice. Display only: the
     * name is what that server says of itself.
     *
     * @param {string[]} addresses
     * @returns {Promise<Map<string, string>>}
     */
    async serverNames(addresses) {
        const port = this.App?.config?.pwaPort;
        const NAMES = new Map();
        if (!port) return NAMES;
        const now = Date.now();
        await Promise.all([...new Set(addresses)].filter(a => _PRIVATE_IPV4.test(a)).map(async address => {
            let Kept = this._PEER_NAMES.get(address);
            if (!Kept || now - Kept.at > _PEER_NAME_KEEP_MS) {
                Kept = { name: await _askServerName(address, port), at: now };
                this._PEER_NAMES.set(address, Kept);
            }
            if (Kept.name) NAMES.set(address, Kept.name);
        }));
        return NAMES;
    }

    /**
     * One router's routing table as reported: for each router id, the cost to
     * reach it and the two-way quality of a DIRECT link to it (0 = none).
     */
    _readRoutes(Diag) {
        const COSTS = new Map();
        for (const R of Diag.route?.routeData ?? []) {
            COSTS.set(R.routeId, {
                cost:    R.routeCost,
                quality: Math.min(R.linkQualityIn ?? 0, R.linkQualityOut ?? 0),
            });
        }
        return { router_id: _routerId(Diag.rloc16), COSTS };
    }

    /**
     * The hops a device's traffic takes to the border router, nearest first:
     * { from, to, rssi, quality, weakest }, with the lowest-signal hop marked
     * weakest. [] for the border router itself; null when the path cannot be
     * read — a router on it did not answer, or its figures do not add up.
     */
    _pathOf(Device, br, br_id, Devices, Links, Routes) {
        if (Device.id === br) return [];

        const hops = [];
        let at = Device.id;

        // A device's first hop is its parent — the one router that reported it
        // as a child.
        if (Device.role === 'end_device') {
            const Link = [...Links.values()].find(L => L.kind === 'child' && L.to === Device.id);
            if (!Link) return null;
            hops.push(this._hop(at, Link.from, Link));
            at = Link.from;
        }

        const seen = new Set([at]);
        while (at !== br) {
            const next = this._nextHop(at, br, br_id, Links, Routes);
            if (!next || seen.has(next) || hops.length >= _MAX_HOPS) return null;
            seen.add(next);
            hops.push(this._hop(at, next, Links.get([at, next].sort().join('|'))));
            at = next;
        }

        const weakest = hops.reduce((W, H) => (H.rssi != null && (W == null || H.rssi < W.rssi) ? H : W), null);
        if (weakest) weakest.weakest = true;
        return hops;
    }

    /**
     * Mark the links that carry a device to the border router (`on_path`), so
     * that every device has exactly one way home. Repeaters all hear each
     * other, and most of those links carry nothing.
     *
     * A device whose path could not be read still gets one: its strongest link
     * to something that already has a way home.
     */
    _markPaths(Devices, Links) {
        const on_path = new Set();
        const home    = new Set();
        for (const D of Devices.values()) {
            if (!D.path) continue;
            home.add(D.id);
            for (const H of D.path) on_path.add([H.from, H.to].sort().join('|'));
        }
        for (const [key, L] of Links) L.on_path = on_path.has(key);

        for (;;) {
            let best = null;
            for (const L of Links.values()) {
                if (home.has(L.from) === home.has(L.to)) continue;
                if (!best || (L.rssi ?? -Infinity) > (best.rssi ?? -Infinity)) best = L;
            }
            if (!best) return;
            best.on_path = true;
            home.add(best.from).add(best.to);
        }
    }

    _hop(from, to, Link) {
        return { from, to, rssi: Link?.rssi ?? null, quality: Link?.quality ?? null, weakest: false };
    }

    /**
     * Which neighbour a router sends border-router traffic to: the one whose
     * link cost plus its own cost to the border router equals this router's
     * reported cost. A direct link wins a tie, as it does in the stack. When
     * nothing matches exactly (figures read moments apart, mid-change), the
     * cheapest total stands in.
     */
    _nextHop(at, br, br_id, Links, Routes) {
        const Mine = Routes.get(at);
        const target = Mine?.COSTS.get(br_id)?.cost;
        if (target == null) return null;

        let best = null;
        for (const L of Links.values()) {
            if (L.kind !== 'router' || (L.from !== at && L.to !== at)) continue;
            const other = L.from === at ? L.to : L.from;
            const Theirs = Routes.get(other);
            if (!Theirs) continue;

            const quality = Mine.COSTS.get(Theirs.router_id)?.quality ?? 0;
            if (quality === 0) continue;
            const onward = other === br ? 0 : Theirs.COSTS.get(br_id)?.cost;
            if (onward == null) continue;

            const total  = _LINK_COST[quality] + onward;
            const exact  = total === target;
            const better = !best
                || (exact && !best.exact)
                || (exact === best.exact && (total < best.total || (total === best.total && other === br)));
            if (better) best = { other, total, exact };
        }
        return best?.other ?? null;
    }

    /**
     * Fill the border router's device list, which turns an extended address
     * into a mesh address — see the note at the top. One device found is
     * enough to stop retrying: the walk needs routers, and the border router
     * learns all of them from one round. A failure is logged and the walk goes
     * on; a list already filled still works.
     */
    async _refreshDevices() {
        try {
            const Posted = await this._post('/api/actions', {
                data: [{
                    type: 'updateDeviceCollectionTask',
                    attributes: { maxAge: 30, maxRetries: 1, deviceCount: 1, timeout: _QUERY_TIMEOUT_S },
                }],
            });
            const id = Posted?.data?.[0]?.id;
            const deadline = Date.now() + (_QUERY_TIMEOUT_S + 5) * 1000;
            while (id && Date.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, _POLL_MS));
                const status = (await this._get(`/api/actions/${id}`))?.data?.attributes?.status;
                if (status !== 'pending' && status !== 'active') return;
            }
        } catch (err) {
            log(this.App, 'DEBUG', 'THREAD', `Device list refresh failed: ${err.message}`);
        }
    }

    /**
     * Has this border router's network heard a device since `since` (ms)? The
     * device is named the way getMeshTopology matches one — its extended
     * address, else the interface id of one of its IPv6 addresses — and the
     * device list is refreshed first. An entry not updated since `since` does
     * not count: the list is a cache, and the device may have been here before.
     * Any failure answers false, so a caller only ever says "it is here" when
     * it is.
     *
     * @param {{address: string|null, iids: string[]}} Radio
     * @param {number} since  epoch ms
     * @returns {Promise<boolean>}
     */
    async hasHeard(Radio, since) {
        await this._refreshDevices();
        try {
            const List = await this._get('/api/devices');
            return (List?.data ?? []).some(Entry => {
                const A = Entry?.attributes;
                if (!(Date.parse(A?.updated ?? '') >= since)) return false;
                return (!!Radio.address && A.extAddress === Radio.address)
                    || (!!A.mlEidIid && Radio.iids.includes(A.mlEidIid.toLowerCase()));
            });
        } catch (err) {
            log(this.App, 'DEBUG', 'THREAD', `Device list read failed: ${err.message}`);
            return false;
        }
    }

    /**
     * Each device's mesh-local address interface id, by extended address, from
     * the device list the walk has just refreshed. A failure only costs the
     * second way of naming a device, so it is logged and answers empty.
     */
    async _readMlEids() {
        const ML_EID_IID = new Map();
        try {
            const List = await this._get('/api/devices');
            for (const Entry of List?.data ?? []) {
                const A = Entry?.attributes;
                if (A?.extAddress && A.mlEidIid) ML_EID_IID.set(A.extAddress, A.mlEidIid.toLowerCase());
            }
        } catch (err) {
            log(this.App, 'DEBUG', 'THREAD', `Device list read failed: ${err.message}`);
        }
        return ML_EID_IID;
    }

    /**
     * Record one end's reading of a link. A router link is reported by both
     * routers, so the second report joins the first rather than drawing a
     * second line; the link's figures are the WEAKER end, because a link is
     * only as good as the direction that hears worse.
     */
    _addReading(Links, heard_by, other, kind, Entry) {
        const key = [heard_by, other].sort().join('|');
        let Link = Links.get(key);
        if (!Link) {
            Link = { from: heard_by, to: other, kind, rssi: null, quality: null, readings: [] };
            Links.set(key, Link);
        }

        Link.readings.push({
            heard_by,
            average_rssi:     Entry.averageRssi ?? null,
            last_rssi:        Entry.lastRssi    ?? null,
            link_margin:      Entry.linkMargin  ?? null,
            frame_error_rate: Entry.frameErrorRate ?? null,
        });

        const Rssi_    = Link.readings.map(R => R.average_rssi).filter(v => v != null);
        const Margins_ = Link.readings.map(R => R.link_margin).filter(v => v != null);
        Link.rssi    = Rssi_.length    ? Math.min(...Rssi_)    : null;
        Link.quality = Margins_.length ? _linkQuality(Math.min(...Margins_)) : null;
    }

    /**
     * Ask several routers for their tables at once and wait for the answers.
     * A router that does not answer within the budget is simply absent from
     * the result — the caller marks it unanswered rather than failing the map.
     *
     * @param {string[]} ids - extended addresses
     * @returns {Promise<Map<string, object>>} ext address -> diagnostic attributes
     */
    async _diagnose(ids) {
        const Posted = await this._post('/api/actions', {
            data: ids.map(destination => ({
                type: 'getNetworkDiagnosticTask',
                attributes: { destination, types: _TYPES, timeout: _QUERY_TIMEOUT_S },
            })),
        });
        const Tasks = (Posted?.data ?? []).map(T => ({ id: T.id, destination: T.attributes?.destination }));

        const Results  = new Map();
        const deadline = Date.now() + (_QUERY_TIMEOUT_S + 5) * 1000;
        let Pending    = Tasks;

        while (Pending.length > 0 && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, _POLL_MS));
            const still = [];
            for (const T of Pending) {
                const Action = (await this._get(`/api/actions/${T.id}`))?.data;
                const status = Action?.attributes?.status;
                if (status === 'pending' || status === 'active') { still.push(T); continue; }
                if (status !== 'completed') {
                    log(this.App, 'DEBUG', 'THREAD', `Router ${T.destination} did not answer (${status})`);
                    continue;
                }
                const result_id = Action.relationships?.result?.data?.id;
                const Diag = result_id ? (await this._get(`/api/diagnostics/${result_id}`))?.data : null;
                if (Diag?.attributes) Results.set(T.destination, Diag.attributes);
            }
            Pending = still;
        }

        return Results;
    }

    // ========================================================================
    // CREDENTIALS — which network the border router runs, and switching it
    // ========================================================================
    // A network's credentials are its Active Operational Dataset: name, ids,
    // channel and network key as Thread TLVs, carried as hex. The REST API
    // reads and writes them unprivileged, like everything else here.

    /**
     * This border router's active dataset as hex, or null when it runs no
     * network. Holds the network key — a secret, so it goes only to an admin.
     *
     * @returns {Promise<string|null>}
     */
    async readActiveDataset() {
        const hex = (await this._request('/node/dataset/active', { method: 'GET' }, { accept: _TEXT })).toUpperCase() || null;
        if (hex) await this._rememberNetwork(hex);
        return hex;
    }

    // Waited for, so two saves of one request cannot overlap. A save that
    // fails must not fail the read that found the network.
    async _rememberNetwork(hex) {
        if (hex === this._last_hex) return;
        this._last_hex = hex;
        try {
            await this._onNetwork?.(hex);
        } catch (err) {
            log(this.App, 'WARN', 'ThreadBorderRouter', `Could not store the border router's Thread network: ${err.message}`);
        }
    }

    /**
     * The network this border router last ran, as far as this server has
     * seen (read, switched to or started), kept after it stops answering:
     * what a radio change carries onto the new radio when the old one is
     * dead and cannot be asked. Null when none has been seen.
     *
     * ★ KEPT ACROSS A RESTART (config.onNetwork stores it): a radio is mostly
     * swapped with the power off, so the server that sees the new one has
     * never seen the old one answer (tst, 2026-12-27).
     *
     * @returns {string|null} hex
     */
    lastActiveDataset() {
        return this._last_hex;
    }

    /**
     * Put this border router alone onto the network `target_hex` describes: stop,
     * take the dataset, start. Stopped, it has nothing to spread the dataset over,
     * so no other device hears of it, and OTBR refuses the write unless it is
     * stopped. It starts again whatever happens, on its old network if refused.
     *
     * @param {string} target_hex
     */
    async switchTo(target_hex) {
        await this._setState('disable');
        try {
            await this._request('/node/dataset/active', { method: 'PUT', body: target_hex },
                { content: _TEXT, accept: _TEXT });
            await this._rememberNetwork(target_hex.toUpperCase());
        } finally {
            await this._setState('enable');
        }
    }

    /**
     * Start a network of this border router's own: a new key, ids and channel,
     * chosen at random by OpenThread, under `name` (or OpenThread's own
     * "OpenThread-xxxx" when none is given). Returns what it now runs.
     *
     * ★★ ONLY ON A BORDER ROUTER THAT RUNS NO NETWORK. OTBR's dataset write
     * MERGES into an existing dataset and keeps its network key; it makes a new
     * random one only when there is none (ot-br-posix
     * RestWebServer::SetDataset). On a border router already on a network this
     * would rename that network for every device on it, so it is refused instead.
     *
     * @param {string|null} name
     * @returns {Promise<{network_id: string, network: string|null, channel: number|null}>}
     */
    async startNetwork(name = null) {
        const wanted = typeof name === 'string' ? name.trim() : '';
        if (Buffer.byteLength(wanted, 'utf8') > _NETWORK_NAME_MAX_BYTES) {
            throw new Error(`A Thread network name can be at most ${_NETWORK_NAME_MAX_BYTES} characters`);
        }
        if (await this.readActiveDataset()) {
            throw new Error('This border router already runs a Thread network');
        }
        await this._request('/node/dataset/active',
            { method: 'PUT', body: JSON.stringify(wanted ? { networkName: wanted } : {}) },
            { content: 'application/json', accept: 'application/json' });
        await this._setState('enable');
        const Started = ThreadBorderRouter.summarizeDataset(await this.readActiveDataset());
        if (!Started) throw new Error('The border router did not keep the new network');
        return Started;
    }

    // Thread on or off. OTBR takes a dataset only while it is off.
    async _setState(want) {
        await this._request('/node/state', { method: 'PUT', body: JSON.stringify(want) },
            { content: 'application/json', accept: 'application/json' });
    }

    /**
     * What a dataset names, without its secrets: { network_id, network,
     * channel }, network_id as bare lower-case hex (the
     * spelling a device and an mDNS announcement use). Null for anything that
     * is not a dataset with a network id.
     *
     * @param {string} hex
     * @returns {{network_id: string, network: string|null, channel: number|null}|null}
     */
    static summarizeDataset(hex) {
        const Tlvs = _parseTlvs(hex);
        const Ext  = Tlvs?.get(_TLV_EXT_PAN_ID);
        if (!Ext || Ext.length !== 8) return null;
        const Name    = Tlvs.get(_TLV_NETWORK_NAME);
        const Channel = Tlvs.get(_TLV_CHANNEL);
        return {
            network_id: Ext.toString('hex'),
            network:    Name ? Name.toString('utf8') : null,
            channel:    Channel?.length === 3 ? Channel.readUInt16BE(1) : null,
        };
    }

    async _get(path) {
        return this._request(path, { method: 'GET' });
    }

    async _post(path, body) {
        return this._request(path, { method: 'POST', body: JSON.stringify(body) });
    }

    // JSON:API both ways unless a caller says otherwise — the credential
    // endpoints speak plain JSON and hex text instead, and answer a write
    // with no body at all.
    async _request(path, Options, { content = _JSON_API, accept = _JSON_API } = {}) {
        let res;
        try {
            res = await fetch(`${this._url}${path}`, {
                ...Options,
                headers: { 'Content-Type': content, 'Accept': accept },
                signal:  AbortSignal.timeout(_QUERY_TIMEOUT_S * 1000),
            });
        } catch (err) {
            throw new Error(`Could not reach the Thread border router at ${this._url} — is otbr-agent running?`);
        }
        if (res.status === 404 && path.startsWith('/api/')) {
            throw new Error('This border router\'s version cannot map its network — it needs an OTBR build with the /api REST endpoints');
        }
        if (!res.ok) {
            throw new Error(`The Thread border router refused the request (HTTP ${res.status})`);
        }
        const text = await res.text();
        if (accept === _TEXT) return text.trim();
        return text ? JSON.parse(text) : null;
    }
}
