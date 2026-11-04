// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// THREAD - OpenThread Border Router client
// ============================================================================
// Reads the Thread mesh from the local border router (otbr-agent) over its
// REST API: which devices are on it, who links to whom, and how well each
// link hears the other. Also which network it runs, and switching it to
// another (CREDENTIALS, below).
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
// is the id a device names its own network by, so each walk also lists them.
// ⚠ The query is sent from port 5353, shared with avahi: avahi does not
// answer a query from any other port (legacy unicast) sent by another host.
// ============================================================================

import dgram   from 'node:dgram';
import os      from 'node:os';
import { log } from '../../../shared/Utils.js';

// The OTBR build default. The REST server binds loopback only, so this is the
// address on every install that runs one; config.matter.otbr_url overrides it.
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

// The border-router announcement, and how long to listen for answers. A
// responder answers within a few hundred ms; the query is sent twice in case
// one is lost.
const _MESHCOP     = '_meshcop._udp.local';
const _MDNS_GROUP  = '224.0.0.251';
const _MDNS_PORT   = 5353;
const _BROWSE_MS   = 2000;
const _RESEND_MS   = 700;
const _DNS_PTR     = 12;
const _DNS_TXT     = 16;

const _TEXT = 'text/plain';

// Operational Dataset TLV types (Thread spec 8.10.1) — only those read here.
const _TLV_CHANNEL          = 0;
const _TLV_EXT_PAN_ID       = 2;
const _TLV_NETWORK_NAME     = 3;
const _TLV_ACTIVE_TIMESTAMP = 14;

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

// The same dataset with its active timestamp set to `seconds` (ticks 0, not
// authoritative), as hex. Every other TLV is kept as it was, in order.
function _withActiveTimestamp(hex, seconds) {
    const Stamp = Buffer.alloc(10);
    Stamp[0] = _TLV_ACTIVE_TIMESTAMP;
    Stamp[1] = 8;
    Stamp.writeUIntBE(seconds, 2, 6);
    const Bytes = Buffer.from(hex.trim(), 'hex');
    const Kept_ = [];
    for (let at = 0; at < Bytes.length; at += 2 + Bytes[at + 1]) {
        if (Bytes[at] !== _TLV_ACTIVE_TIMESTAMP) Kept_.push(Bytes.subarray(at, at + 2 + Bytes[at + 1]));
    }
    return Buffer.concat([Stamp, ...Kept_]).toString('hex').toUpperCase();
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

// ── mDNS, as much of DNS as the border-router browse needs ──────────────────

// A one-question query for `name` of `type`.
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

// The route a border router offers to its mesh: an `omr` TXT value is one byte
// of prefix length in bits, then the prefix. { prefix (hex), length }, or null
// for a border router that does not announce one.
function _readOmr(Value) {
    if (!Value || Value.length < 2 || (Value.length - 1) * 8 < Value[0]) return null;
    return { prefix: Value.subarray(1).toString('hex'), length: Value[0] };
}

export class ThreadBorderRouter {

    constructor(app, config = {}) {
        this.App  = app;
        this._url = config.url || _DEFAULT_URL;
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
     *                quality:number|null, readings:Array<object>}>}>}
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
                        // timeout_s: the longest this child may go without
                        // checking in with its parent — what bounds how long a
                        // network switch must wait for it (schedulePending).
                        Devices.set(C.extAddress, {
                            id: C.extAddress, role: 'end_device',
                            sleepy: C.rxOnWhenIdle === false, answered: false,
                            timeout_s: C.timeout ?? null,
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
    browseBorderRouters() {
        return new Promise(resolve => {
            const Found = new Map();   // instance name -> border router
            let Socket, done = false;
            const finish = () => {
                if (done) return;
                done = true;
                try { Socket?.close(); } catch { /* never opened */ }
                resolve([...Found.values()]);
            };
            const send = query => { if (!done) Socket.send(query, _MDNS_PORT, _MDNS_GROUP); };
            try {
                Socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
                Socket.on('error', err => {
                    log(this.App, 'DEBUG', 'THREAD', `Border router browse failed: ${err.message}`);
                    finish();
                });
                Socket.on('message', (Message, Sender) => {
                    for (const Record of _parseDns(Message)) {
                        if (Record.type !== _DNS_TXT || !Record.name.endsWith(_MESHCOP)) continue;
                        const Txt = _readTxt(Record.data);
                        if (!Txt.xp) continue;
                        Found.set(Record.name, {
                            network_id: Txt.xp.toString('hex'),
                            network:    Txt.nn?.toString('utf8') ?? null,
                            id:         Txt.xa?.toString('hex') ?? null,
                            name:       [Txt.vn, Txt.mn].filter(Boolean).map(v => v.toString('utf8')).join(' ') || null,
                            address:    Sender.address,
                            Omr:        _readOmr(Txt.omr),
                        });
                    }
                });
                Socket.bind(_MDNS_PORT, () => {
                    Socket.addMembership(_MDNS_GROUP);
                    const query = _dnsQuery(_MESHCOP, _DNS_PTR);
                    send(query);
                    setTimeout(() => send(query), _RESEND_MS);
                    setTimeout(finish, _BROWSE_MS);
                });
            } catch (err) {
                log(this.App, 'DEBUG', 'THREAD', `Border router browse failed: ${err.message}`);
                finish();
            }
        });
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
        const hex = await this._request('/node/dataset/active', { method: 'GET' }, { accept: _TEXT });
        return hex ? hex.toUpperCase() : null;
    }

    /**
     * The switch this border router has been told to make and has not made
     * yet: { network_id, network, at }, or null when none is pending.
     *
     * @returns {Promise<{network_id: string|null, network: string|null, at: string}|null>}
     */
    async pendingSwitch() {
        const Pending = await this._request('/node/dataset/pending', { method: 'GET' }, { accept: 'application/json' });
        if (!Pending?.activeDataset || typeof Pending.delay !== 'number') return null;
        return {
            network_id: Pending.activeDataset.extPanId?.toLowerCase() ?? null,
            network:    Pending.activeDataset.networkName ?? null,
            at:         new Date(Date.now() + Pending.delay).toISOString(),
        };
    }

    /**
     * Move this border router — and every device on its network — onto the
     * network `target_hex` describes, `delay_ms` from now.
     *
     * A Pending Dataset: the border router hands it to every device on its
     * network (a sleepy one on its next check-in), and when the delay runs out
     * they all switch at once. A device that has not heard by then keeps the
     * old network key and is stranded, so the caller sizes the delay from the
     * children's own timeouts.
     *
     * ★ EVERY FIELD IS SENT. With no pending dataset already held, OTBR starts
     * from a freshly generated random network and overlays only what the
     * request names — a partial dataset would switch the house to a network
     * nobody has the key to.
     *
     * The carried active timestamp must be newer than ours, or our network
     * refuses it, and newer than the target's, so that when the two networks
     * meet the copy with our devices on it is not taken for the stale one.
     * The content is otherwise the target's own, byte for byte.
     *
     * @param {string} target_hex  the target network's active dataset
     * @param {number} delay_ms
     */
    async schedulePending(target_hex, delay_ms) {
        const own_hex = await this.readActiveDataset();
        const Own     = own_hex ? ThreadBorderRouter.summarizeDataset(own_hex) : null;
        const Target  = ThreadBorderRouter.summarizeDataset(target_hex);
        if (!Target) throw new Error('Those are not Thread network credentials');

        const seconds = Math.max(Own?.active_seconds ?? 0, Target.active_seconds ?? 0) + 1;
        await this._request('/node/dataset/pending', {
            method: 'PUT',
            body:   JSON.stringify({
                activeDataset:    _withActiveTimestamp(target_hex, seconds),
                pendingTimestamp: { seconds: Math.floor(Date.now() / 1000), ticks: 0, authoritative: false },
                delay:            Math.round(delay_ms),
            }),
        }, { content: 'application/json', accept: _TEXT });
    }

    /**
     * What a dataset names, without its secrets: { network_id, network,
     * channel, active_seconds }, network_id as bare lower-case hex (the
     * spelling a device and an mDNS announcement use). Null for anything that
     * is not a dataset with a network id.
     *
     * @param {string} hex
     * @returns {{network_id: string, network: string|null, channel: number|null, active_seconds: number|null}|null}
     */
    static summarizeDataset(hex) {
        const Tlvs = _parseTlvs(hex);
        const Ext  = Tlvs?.get(_TLV_EXT_PAN_ID);
        if (!Ext || Ext.length !== 8) return null;
        const Name    = Tlvs.get(_TLV_NETWORK_NAME);
        const Channel = Tlvs.get(_TLV_CHANNEL);
        const Stamp   = Tlvs.get(_TLV_ACTIVE_TIMESTAMP);
        return {
            network_id:     Ext.toString('hex'),
            network:        Name ? Name.toString('utf8') : null,
            channel:        Channel?.length === 3 ? Channel.readUInt16BE(1) : null,
            active_seconds: Stamp?.length === 8 ? Stamp.readUIntBE(0, 6) : null,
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
