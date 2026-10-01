// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// THREAD - OpenThread Border Router client
// ============================================================================
// Reads the Thread mesh from the local border router (otbr-agent) over its
// REST API: which devices are on it, who links to whom, and how well each
// link hears the other.
//
// ★ THREAD, NOT MATTER. Thread is the radio network under Matter-over-Thread,
// and nothing here knows a Matter node exists. Devices are named by their
// Thread extended address; Matter.js owns the step that turns one into a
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
// ============================================================================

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
const _TYPES = ['extAddress', 'rloc16', 'mode', 'children', 'routerNeighbors'];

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

export class Thread {

    constructor(app, config = {}) {
        this.App  = app;
        this._url = config.url || _DEFAULT_URL;
    }

    /**
     * Walk the mesh and return every device and link the border router can
     * reach, in Thread terms (devices keyed by extended address).
     *
     * @returns {Promise<{technology:string, network:string|null, captured_at:string,
     *   devices:Array<{id:string, role:string, sleepy:boolean, answered:boolean}>,
     *   links:Array<{from:string, to:string, kind:string, rssi:number|null,
     *                quality:number|null, readings:Array<object>}>}>}
     */
    async getTopology() {
        const Self_ = await this._get('/node');
        if (!Self_?.extAddress) {
            throw new Error('The border router did not say which device it is');
        }

        const Devices = new Map();   // ext address -> device
        const Links   = new Map();   // pair key    -> link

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

        return {
            technology:  'Thread',
            network:     Self_.networkName ?? null,
            captured_at: new Date().toISOString(),
            devices:     [...Devices.values()],
            links:       [...Links.values()],
        };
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

    async _get(path) {
        return this._request(path, { method: 'GET' });
    }

    async _post(path, body) {
        return this._request(path, { method: 'POST', body: JSON.stringify(body) });
    }

    async _request(path, Options) {
        let res;
        try {
            res = await fetch(`${this._url}${path}`, {
                ...Options,
                headers: { 'Content-Type': _JSON_API, 'Accept': _JSON_API },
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
        return res.json();
    }
}
