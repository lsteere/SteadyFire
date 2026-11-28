// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// YOLINK PROTOCOL ADAPTER
// ============================================================================
// All YoLink-specific logic lives here (the analogue of MatterAdapter.js).
// Extends ProtocolAdapter -- implements the standard adapter interface so
// SyncService/DeviceService drive it without knowing anything about YoLink's
// cloud API or MQTT wire format.
//
// YoLink is the architecture's second protocol and is deliberately UNLIKE
// Matter, to test the protocol-neutral seams:
//   - Transport is CLOUD: REST (BDDP/BUDP over HTTPS) for control + an MQTT
//     subscription for asynchronous device reports. No local mesh, no
//     commissioning, no Thread.
//   - Identity is an account (UAC credentials) + a "home"; there is no fabric
//     in the Matter sense, so the YoLink home id stands in as the fabric_id.
//   - Devices are FLAT and typed (Outlet, MotionSensor, ...) with a single
//     state blob -- there is no endpoint/cluster/attribute tree on the wire.
//     This adapter SYNTHESIZES that tree from the device type using DECLARATIVE
//     definitions (server/data/yolink/types/<Type>.json, loaded into _MODEL at
//     connect() by _loadCatalog; the successor to the old hardcoded _DEVICE_MAP),
//     emitting the SAME canonical cluster ids + raw value shapes as Matter
//     (On/Off -> boolean, Occupancy -> 0/1, battery -> Matter 0-200 scale) so
//     the domain + client layers treat YoLink and Matter devices identically.
//     The one bit of per-value code that remains is the closed _TRANSFORMS
//     registry the definitions reference; new device types are just new entries.
//   - A report can also carry a thing that HAPPENED rather than a value that
//     holds — a remote's button press. Those are declared as `events` on an
//     endpoint and emitted as canonical CLUSTER EVENTS (_emitClusterEvents),
//     which never touch the attribute path's change-detection: two presses of
//     one key are identical and both must fire.
//
// node_id is the YoLink device id (a hex string) used verbatim -- the cid
// contract treats node_id as an opaque string (see shared/cid.js), so no
// numeric coercion is needed anywhere in this adapter.
//
// Sync cache (_SYNC_CACHE): getNodeList() fetches the device list + each
// device's live state and stores them by node_id (deviceId). getEndpointList()
// and getClusterList() read from this cache -- no extra round-trips during a
// sync cycle. Raw YoLink objects never leave this file.
//
// This is the ONLY file that knows about YoLink's data structures.
// ============================================================================

import mqtt from 'mqtt';
import { readFile, readdir } from 'node:fs/promises';
import path                from 'node:path';
import { fileURLToPath }   from 'node:url';
import { ProtocolAdapter, DELIVERY } from './ProtocolAdapter.js';
import { playCount, playLevel } from '../../../shared/Audio.js';
import { LEVEL }           from '../../../shared/Severity.js';
import { log }             from '../../../shared/Utils.js';
import { buildId, parseId } from '../../../shared/cid.js';
import { Fabric }          from '../domain/Fabric.js';
import { Node }            from '../domain/Node.js';

// Shipped device definitions — one file per YoLink device type, the FILENAME
// being the type key (Dimmer.json defines "Dimmer", the exact string YoLink
// returns in device.type). See _loadCatalog. Resolved from this module so it
// works identically from the repo and from an installed release.
const _DEFINITIONS_DIR = path.join(
    path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'yolink', 'types',
);

// YoLink puts a device's readings under `data.state` when getState returns a full
// object, but MQTT reports frequently send `data.state` as a bare STATUS STRING
// (e.g. "normal"/"alert") with the readings hoisted to the `data` root. Return
// whichever object actually holds the readings so extractors don't silently miss
// them (reading `"normal".temperature` yields undefined → the value is dropped).
function _stateObj(data) {
    return (data?.state && typeof data.state === 'object') ? data.state : (data ?? {});
}

// Coerce to a finite Number, or null when absent/non-numeric. Lets an extractor
// declare an attribute's STRUCTURE unconditionally while leaving its VALUE
// unknown (null) — structure must never depend on a value being present, or the
// cluster would go un-indexed and a later live report would have nowhere to land.
function _num(v) {
    if (v == null) return null;
    const n = Number(v);
    return Number.isNaN(n) ? null : n;
}

// The SpeakerHub's four built-in tones, by the urgency rung each answers. The
// hub has no other sounds and no filesystem, so this IS its sound library and an
// urgency really is the only thing it can be told — which is why its Play keeps
// the Urgency enum while a Pi annunciator, which owns a directory, names the
// file it wants instead.
//
// ★ A GROUP HOLDING BOTH STILL WORKS, with no rule written anywhere to make it.
// One params object carries a Sound AND an Urgency; each side reads its own key
// and never sees the other's, so the Pi plays the named file while the hub
// sounds the tone for that alert's level. A Sound and a Volume it cannot use are
// DROPPED rather than refused — a hub that errored on them would take the whole
// group down, and a partial delivery is still somebody hearing.
//
// This used to say the hub landed on SERIOUS because a Sound arrived with no
// Urgency beside it. True until migration 2030 made an alert's level something
// the request could carry; it now rides on every alert Play, so an emergency
// sounds like one here too.
//
// LEVEL is the product's own ladder; the tone names are YoLink's, and they line
// up almost exactly.
const _SPEAKER_TONES = {
    [LEVEL.NOMINAL]:   'Tip',
    [LEVEL.NOTICE]:    'Warn',
    [LEVEL.SERIOUS]:   'Alert',
    [LEVEL.EMERGENCY]: 'Emergency',
};

export class YoLinkAdapter extends ProtocolAdapter {
    // The switch on the YoLink settings page. OFF unless switched on. The
    // account secret is a separate question: switched on without one, the
    // adapter is simply not started (Server.js).
    static PROTOCOL       = 'YoLink';
    static CONFIG_SECTION = 'yolink';
    static isSwitchedOn(config) {
        return !!config?.yolink?.enabled;
    }

    static TOKEN_REFRESH_MARGIN_MS = 60_000;   // refresh this long before expiry
    static MIN_REFRESH_MS          = 60_000;   // never re-auth harder than this — see _scheduleRefresh
    static MAX_REFRESH_BACKOFF_MS  = 15 * 60_000;   // cap on the repeated-failure backoff
    static REQUEST_TIMEOUT_MS      = 15_000;
    static PING_TIMEOUT_MS         = 8_000;
    // RECONNECT_DELAY_MS is inherited from ProtocolAdapter, which also owns the
    // retry loop. Reused below as mqtt.js's own reconnectPeriod so the broker
    // leg and the auth leg back off at the same cadence.
    // Transient command failures worth a brief backoff + a couple retries:
    //   020104 "Device is busy"          — a command landed mid-operation
    //   000201 "Cannot connect to the device" — cloud momentarily couldn't reach it
    //                                           (radio drop / hub congestion / waking)
    //   010301 "Access denied due to limits reached" — the ACCOUNT is over its
    //          request rate; refused before anything is done, so asking again is
    //          safe for every command. Waits longer (LIMIT_RETRY_MS): it says
    //          slow down. Five of the Counter dimmer's ten failed Offs on prd
    //          (2026-10-06 → 11-27) were this, each dropped on the first refusal.
    // All usually clear on a second attempt a moment later. A connection that
    // never opened is the fourth transient — see _neverConnected.
    static RETRYABLE_RE            = /\b(020104|000201|010301)\b|busy|cannot connect/i;
    static LIMIT_RE                = /\b010301\b/;
    static LIMIT_RETRY_MS          = 3_000;
    // fetch() failures that happen while OPENING the connection, before a byte
    // of the request is sent — so YoLink cannot have acted on it, and a retry
    // cannot do anything twice. ⚠ ONLY these: a connection that drops AFTER the
    // request went out (ECONNRESET, our own 15s abort) may already have pressed
    // the garage opener, which is a stateless button — sending it again would
    // press it twice. undici's own connect timeout is 10s, which is the 10.5s
    // gap prd logged on 2026-11-27 before "fetch failed".
    static CONNECT_FAILED_CODES    = new Set([
        'UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN',
        'ENETUNREACH', 'EHOSTUNREACH',
    ]);
    // ⚠ THE BACKOFF DOUBLES, AND THE REASON IS MEASURED. A flat 1.2s x 3 gave up
    // 2.4s after the first attempt, and five live "Device is busy" failures on
    // the SpeakerHub (2026-08-09/10, in system_log) all cleared on their own
    // within roughly 5-10s — so every one of them was abandoned while the device
    // was still about to recover, and surfaced YoLink's raw error code to whoever
    // pressed the button.
    //
    // The doubling matters as much as the count. The failure at 19:50:00.627 came
    // 7.3s after a send that had ALREADY spent three retries on the same device,
    // i.e. six requests in ten seconds — so a fixed short interval is not just too
    // brief to outlast the busy window, it is fast enough to be part of what
    // sustains it. Delays of 1.2 / 2.4 / 4.8s reach 8.4s in four attempts while
    // asking less often as it goes.
    //
    // What "busy" actually MEANS on a SpeakerHub is still unknown — a rate cap, a
    // tone still sounding, and the hub's LoRa bridge duty were each tested against
    // the logged sends and none of them fit (a 3.8s gap failed where a 4.4s gap
    // succeeded; sends went through at 9-11 calls/min right after a rejection).
    // This waits out a transient the device reports; it does not claim to model it.
    static BUSY_RETRY_MS           = 1_200;
    static BUSY_MAX_ATTEMPTS       = 4;
    // Brightness sends are coalesced to the latest value and throttled to this
    // interval (first send immediate), keeping under YoLink's ~6 req/device/min
    // cap and giving the dimmer time to finish each level. Each level's busy
    // retries are bounded so a stuck device doesn't loop forever.
    static LEVEL_MIN_INTERVAL_MS   = 3_000;
    static LEVEL_MAX_BUSY          = 5;
    // How long a proof-of-life re-sync suppresses further ones for the same
    // device. A device that wakes up can push a burst of reports before the
    // re-sync finishes and clears its offline status — without this, each one
    // would queue another sync (see _restoreIfOffline).
    static RESTORE_DEBOUNCE_MS     = 30_000;

    // ── Annunciators (SpeakerHub) ───────────────────────────────────────────
    // The cluster that carries "is this making a noise", and the features that
    // split it into its two honest kinds (migration 2013). SW is the DEFAULT for
    // every cluster-6 endpoint so the five switch definitions need no line and
    // none of them can lose its Off button to a forgotten one; an annunciator
    // overrides it by naming its own features.
    static ONOFF_CLUSTER_ID        = 6;
    static ONOFF_ATTRIBUTE_ID      = 0;
    static FEATURE_MAP_ATTRIBUTE_ID = 65532;
    static ONOFF_FEATURES_DEFAULT  = ['SW'];
    static ANNUNCIATOR_FEATURE     = 'ANN';
    // playAudio's documented ceiling ("Integer(0~10)").
    static SPEAKER_MAX_REPEAT      = 10;
    // ⚠ AN ESTIMATE, NOT A MEASUREMENT. A SpeakerHub cannot report whether it is
    // sounding and has no documented stop, so how long it sounds is inferred
    // from what we told it to do: plays x this. YoLink documents no tone length,
    // so this is a deliberate over-estimate — the state reading "sounding" a
    // moment too long is a small lie, while one that clears early says the house
    // is quiet while it is still shrieking. Replace it the moment the hub's own
    // MQTT reports show what it actually does when it plays.
    static SPEAKER_TONE_MS         = 5_000;

    // ── Value transforms ────────────────────────────────────────────────────
    // Device-type synthesis is DECLARATIVE (server/data/yolink/types/<Type>.json,
    // loaded into _MODEL at connect()). Each mapped attribute names a transform
    // here to convert a native YoLink field value into a canonical value that
    // MATCHES Matter's raw wire form, so the shared (protocol='YoLink')
    // dictionary rows resolve YoLink and Matter identically. This closed registry
    // is the ONLY per-value code left; a new device type is just new definition
    // entries unless it needs a genuinely new primitive.
    // Signature: (raw, arg, blob) -> canonical value | null. Structure never
    // depends on a value being present — null just means "unknown right now".
    static _TRANSFORMS = {
        // status token -> boolean (On/Off cluster 6, BooleanState cluster 69).
        // arg.true = the token that means true; arg.default (optional) is the
        // value when the field is absent — used by the state-less garage
        // controller so its OnOff attribute is always present (defaults closed).
        bool_token:    (v, a) => v == null ? (a && 'default' in a ? a.default : null) : (v === a.true),
        // status token -> 1/0 (Occupancy cluster 1030 expects a numeric bit).
        bool_num:      (v, a) => v == null ? null : (v === a.true ? 1 : 0),
        // ambient/onboard temperature -> Matter raw °C × 100 (multiplier 0.01).
        temp_c100:     (v)    => { const n = _num(v); return n == null ? null : Math.round(n * 100); },
        // relative humidity -> Matter raw %RH × 100 (unit "0.01% RH").
        humidity_c100: (v)    => { const n = _num(v); return n == null ? null : Math.round(n * 100); },
        // YoLink battery 0-4 level -> Matter BatPercentRemaining 0-200 (level×50).
        battery_50:    (v)    => { const n = _num(v); return n == null ? null : Math.max(0, Math.min(200, n * 50)); },
        // YoLink battery 0-4 level -> Matter BatReplacementNeeded (boolean).
        //
        // The SAME source field as battery_50, asked a different question. A
        // percentage cannot be watched for "getting low" — a watch matches a
        // VALUE, not a slope — so the threshold has to become a state of its own
        // before anyone can be told about it. That is what this is for.
        //
        // arg.at_or_below is the level that counts as needing replacement, in
        // YoLink's own 0-4 units, and lives in the definition file rather than
        // here: which level is "low" is a judgement about a device, not a
        // property of the conversion. 1 (25%) is the shipped answer — 2 would
        // cry wolf for months on a cell that is still half full.
        bat_low:       (v, a) => { const n = _num(v); return n == null ? null : n <= (a?.at_or_below ?? 1); },
        // YoLink brightness 0-100 -> Matter CurrentLevel raw 0-254.
        level:         (v)    => { const n = _num(v); return n == null ? null : Math.round((n / 100) * 254); },
        // RF signal: read loraInfo.signal (RSSI dBm) straight off the blob — it's
        // per-node and rides MQTT reports only, so getState-derived tuples are
        // null (later backfilled from the persisted value in _backfillRssi).
        signal:        (_v, _a, blob) => _num(blob?.loraInfo?.signal),
    };

    // ── Command param builders ──────────────────────────────────────────────
    // For commands whose YoLink params are COMPUTED from the command value
    // (can't be a static `params` object). Named by a command's `param_builder`.
    static _PARAM_BUILDERS = {
        // MoveToLevel(WithOnOff): Matter Level 0-254 -> YoLink Dimmer.setState.
        // Level 0 = off (YoLink brightness is 1-100, so express it as a plain
        // close; the dimmer remembers its brightness for the next on). A non-zero
        // level implies on, so state is pinned open (brightness alone closes it).
        level_params: (value) => {
            const raw = (value && typeof value === 'object') ? (value.level ?? value.Level) : value;
            const n   = Number(raw);
            if (Number.isNaN(n)) return null;   // no usable level — caller won't send
            const pct = Math.max(0, Math.min(100, Math.round((n / 254) * 100)));
            return pct <= 0 ? { state: 'close' } : { state: 'open', brightness: pct };
        },

        // Play/On on a SpeakerHub -> SpeakerHub.playAudio.
        //
        // ⚠ THE ROUND TRIP THROUGH playCount IS NOT REDUNDANT. Their doc is
        // explicit — "0 or null means not repeat", so repeat 0 sounds the tone
        // ONCE and repeat 2 sounds it three times — and since migration 2018
        // the canonical Repeat counts repeats too, so the number that comes out
        // equals the number that went in. What playCount is doing here is
        // NORMALIZING: absent, negative, '3' and nonsense all become a real
        // repeat count in the one place that decides what those mean, rather
        // than in a private clamp that drifts from the Pi's by one round.
        //
        // On carries no arguments, so it lands here with a null value and comes
        // out as one Alert tone — Play with everything defaulted, the same
        // reading the Local adapter gives On.
        //
        // No volume: its scale is undocumented, so the params omit it and the
        // hub uses its own global volume (see migration 2013).
        speaker_audio: (value) => {
            const Args_   = (value && typeof value === 'object') ? value : {};
            const level   = playLevel(Args_.Urgency ?? Args_.urgency);
            const message = Args_.Message ?? Args_.message;
            const repeat  = playCount(Args_.Repeat ?? Args_.repeat) - 1;   // plays -> repeats

            const params = {
                tone:   _SPEAKER_TONES[level] ?? _SPEAKER_TONES[LEVEL.SERIOUS],
                repeat: Math.max(0, Math.min(YoLinkAdapter.SPEAKER_MAX_REPEAT, repeat)),
            };
            if (message) params.message = String(message);
            return params;
        },
    };

    // ── Cluster event builders ──────────────────────────────────────────────
    // For device types whose reports carry a THING THAT HAPPENED rather than a
    // value that now holds. A press is not a state: it has no current value to
    // read back, and two identical presses are two events — which is exactly
    // what the attribute path's change-detection is built to suppress. So these
    // never touch _LAST_VALUES; they emit node_event and are matched by their
    // PAYLOAD FIELDS (watch_source_field), the same substrate a lock's unlock
    // method uses.
    //
    // Named by an event declaration's `builder`. Signature:
    //   (raw, Decl_, blob) -> [{ cluster_event_id, data }]
    // where `data` is keyed by catalog field name and `Decl_.events` maps the
    // native token to the canonical event id (validated at load).
    static _EVENT_BUILDERS = {
        // A YoLink remote's keypad: one report names a press TYPE and a BITMASK
        // of the keys it applies to, and each set bit is its own canonical event.
        //
        // ★ THE KEY IS THE POSITION, NOT THE ENDPOINT. Matter models a multi-
        // button remote as one endpoint per button, which cannot be expressed
        // here: `SmartRemoter` is the type of every model YoLink sells, so a
        // static definition would have to declare all eight and mint phantom
        // services on a four-key fob. One Switch cluster whose NewPosition names
        // the key says the same thing, works for any key count, and gives
        // battery and signal one obvious place to live.
        key_press: (Event_, Decl_) => {
            const cluster_event_id = Decl_.events?.[Event_?.type];
            const mask             = _num(Event_?.keyMask);
            if (cluster_event_id == null || mask == null) return [];

            // Bits above the declared key count belong to a model with more keys
            // than this definition describes — see the WARN in _emitClusterEvents.
            const keys  = Decl_.builder_arg?.key_count ?? 8;
            const field = Decl_.builder_arg?.position_field ?? 'NewPosition';

            const Emissions_ = [];
            for (let bit = 0; bit < keys; bit++) {
                if (mask & (1 << bit)) Emissions_.push({ cluster_event_id, data: { [field]: bit + 1 } });
            }
            return Emissions_;
        },
    };

    constructor(app, config = {}) {
        super();
        this.app      = app;
        this.protocol = YoLinkAdapter.PROTOCOL;

        this._uacId     = config.uac_id     || '';
        this._uacSecret = config.uac_secret || '';
        this._apiUrl    = config.api_url    || 'https://api.yosmart.com/open/yolink/v2/api';
        this._tokenUrl  = config.token_url  || 'https://api.yosmart.com/open/yolink/token';
        this._mqttUrl   = config.mqtt_url   || 'mqtt://api.yosmart.com:8003';

        this._onConnected = config.onConnected || null;

        this.Fabric = null;           // populated by connect()
        this._homeId = null;          // YoLink home id == fabric_id

        this._token        = null;
        this._refreshTimer = null;
        // Failure backoff for the token refresh; 0 = no failures since the last
        // good token. See _scheduleRefresh.
        this._refreshBackoffMs = 0;
        this._mqtt         = null;
        this._reconnectTimer = null;  // armed by the inherited reconnect loop
        this._disconnecting = 0;
        this._connectedFired = 0;     // guards the one-time post-connect sync

        // node_id (deviceId) -> { deviceId, token, type, name }
        this._DEVICES = new Map();
        // node_id (deviceId) -> last raw state blob (primed by getNodeList)
        this._SYNC_CACHE = new Map();
        // `${deviceId}.${cluster_id}.${attr_id}` -> last emitted canonical value.
        // YoLink reports FULL state every message (Matter sends only deltas), so
        // the adapter diffs here and emits attribute_updated only on real change —
        // honoring the "attribute_updated == a change" contract the rest of the
        // system assumes. Primed during sync (getClusterList) so the first report
        // after startup doesn't re-announce unchanged values.
        this._LAST_VALUES = new Map();
        // deviceId -> { target, running, lastSentAt, busy } — per-device brightness
        // send queue (coalesce to latest + throttle, see _enqueueLevel).
        this._levelSenders = new Map();
        // `${deviceId}.${endpoint_id}` -> { Timer_, settle, Done_ }. The timeout
        // that will report the sound as finished — a SpeakerHub never tells us
        // it stopped, so the adapter has to (see _markSounding) — and the
        // promise a waiting routine step holds, which `settle` resolves down
        // every path that ends the sound or gives the speaker to a later one.
        this._soundingTimers = new Map();
        // node_id -> last-known RSSI (dBm). YoLink delivers signal ONLY on async
        // MQTT reports (loraInfo) and can't re-read it via getState, so after a
        // reboot the signal would be blank until a device next reports. Persisted
        // to node.last_wifi_rssi on each change and preloaded at sync so the
        // synthesized signal cluster is backfilled immediately (see _backfillRssi).
        this._LAST_RSSI = new Map();
        // node_id -> the hub that last heard it (loraInfo.gatewayId). Like
        // signal, only a REPORT names it, so it is written through to
        // node.last_gateway_id for the network map to read after a restart.
        // Here only so an unchanged hub is not rewritten on every report.
        this._LAST_GATEWAY = new Map();

        // node_id -> 'wifi' | 'ethernet': how a HUB itself reaches the house
        // network, from its own state (wifi.enable / eth.enable) read at sync.
        // Kept apart from the sync cache because a later report replaces that
        // entry and need not repeat the block.
        this._HUB_UPLINK = new Map();
        // yolink_type -> { endpoints:[{ endpoint_id, endpoint_type_id,
        //   attrs:[{ source_field, cluster_id, attribute_id, transform, transform_arg }],
        //   events:[{ cluster_id, source_field, report_events, builder, events, builder_arg }] }],
        //   commands: Map<"cluster command", { method, params, param_builder, echo }> }.
        // The declarative successor to the old hardcoded _DEVICE_MAP; built once
        // at connect() by _loadCatalog from the per-type files in data/yolink/types.
        this._MODEL = new Map();
        // `${deviceId}.${endpoint_id}.${cluster_id}` -> the id of the last report
        // whose cluster events we emitted. YoLink resends the WHOLE state blob
        // every time, so the same press object rides along on later reports; this
        // is what stops one press being announced twice. Keyed on the REPORT
        // (reportAt), never on the event's content — two presses of the same key
        // are byte-identical and both must fire.
        this._LAST_REPORTS = new Map();
        // `${type}.${report_event}` pairs already reported as carrying an event we
        // are not declared to act on — so that stays one WARN, not one per report.
        this._SEEN_REPORTS = new Set();
        // deviceIds with a proof-of-life re-sync in flight (see _restoreIfOffline).
        this._RESTORE_PENDING = new Set();
    }

    // ========================================================================
    // LIFECYCLE
    // ========================================================================

    async connect() {
        this._disconnecting = 0;
        this._connectedFired = 0;

        await this._loadCatalog();
        await this._authenticate();

        const general = await this._api('Home.getGeneralInfo');
        this._homeId  = general?.id;
        if (!this._homeId) throw new Error('YoLink: Home.getGeneralInfo returned no home id');

        const fabric_id = String(this._homeId);
        this.Fabric = new Fabric({
            fabric_cid: buildId(this.protocol, fabric_id),
            protocol:   this.protocol,
            fabric_id,
        });
        log(this.app, 'INFO', 'YoLinkAdapter.connect', `Fabric CID: ${this.Fabric.fabric_cid}`);

        await this._connectMqtt();

        // Fully up — retire any retry armed by an earlier failed attempt so it
        // can't fire later and needlessly rebuild a healthy session.
        this._cancelReconnect();

        await this._fireConnected();

        return this.Fabric.fabric_cid;
    }

    /**
     * Run the one-time post-connect sync (SyncService.syncAdapter).
     *
     * Guarded by a flag rather than living inline in connect(), because the MQTT
     * session can come up on a background reconnect long after connect() itself
     * gave up — see the subscribe handler in _connectMqtt(). A failed sync clears
     * the flag so the next reconnect retries it.
     */
    async _fireConnected() {
        if (this._connectedFired || !this._onConnected) return;
        this._connectedFired = 1;
        try {
            await this._onConnected();
        } catch (err) {
            this._connectedFired = 0;
            throw err;
        }
    }

    async disconnect() {
        this._disconnecting = 1;
        this._cancelReconnect();
        if (this._refreshTimer) { clearTimeout(this._refreshTimer); this._refreshTimer = null; }
        // A pending "it stopped" would fire into a torn-down adapter, and the
        // sound it was counting outlives us anyway. Anything WAITING on one is
        // released rather than dropped — a routine step parked on a promise
        // whose timer we just cancelled would never wake up again.
        for (const Pending_ of this._soundingTimers.values()) {
            clearTimeout(Pending_.Timer_);
            Pending_.settle();
        }
        this._soundingTimers.clear();
        if (this._mqtt) {
            await new Promise(resolve => this._mqtt.end(false, {}, resolve));
            this._mqtt = null;
        }
        this._token = null;
    }

    isConnected() {
        return !!(this._token && this._mqtt?.connected);
    }

    getFabric() {
        return this.Fabric;
    }

    getFabricId() {
        return this.Fabric?.fabric_id ?? null;
    }

    // ========================================================================
    // AUTH (UAC client-credentials) + token refresh
    // ========================================================================

    async _authenticate() {
        const body = new URLSearchParams({
            grant_type:    'client_credentials',
            client_id:     this._uacId,
            client_secret: this._uacSecret,
        });

        const res = await this._fetchJson(this._tokenUrl, {
            method:  'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body:    body.toString(),
        });

        if (!res?.access_token) {
            throw new Error(`YoLink auth failed: ${res?.error ?? 'no access_token'}`);
        }

        this._token = res.access_token;
        log(this.app, 'INFO', 'YoLinkAdapter.authenticate', 'Access token acquired');

        // Refresh ahead of expiry. expires_in is in seconds.
        //
        // ⚠ THE FLOOR BELONGS ON THE DELAY, NOT ON THE TTL. It used to sit on
        // ttlMs, and the margin was then subtracted from the floored value — so
        // any expires_in under 60 produced a NEGATIVE delay, which
        // _scheduleRefresh clamped to its own 1s minimum. That is a token POST
        // plus a full MQTT teardown, reconnect and resubscribe EVERY SECOND,
        // for as long as the server runs, against a vendor cloud that answers
        // it by rate-limiting or blocking the account. Flooring what is
        // actually scheduled is the only place the guarantee can be made.
        const ttlMs   = (Number(res.expires_in) || 7200) * 1000;
        const delayMs = ttlMs - YoLinkAdapter.TOKEN_REFRESH_MARGIN_MS;
        this._scheduleRefresh(delayMs);
        this._refreshBackoffMs = 0;   // a good token resets the failure backoff
    }

    /**
     * Arm the next token refresh.
     *
     * ⚠ MIN_REFRESH_MS IS A CEILING ON HOW HARD WE MAY ASK, and it applies to
     * every caller — the expiry path above and the failure path below. A cloud
     * that answers "this token lasts 10 seconds", or that refuses every attempt,
     * must not be able to turn this into a hot loop.
     */
    _scheduleRefresh(delayMs) {
        if (this._refreshTimer) clearTimeout(this._refreshTimer);

        const asked = Number(delayMs);
        const wait  = Math.max(YoLinkAdapter.MIN_REFRESH_MS,
                               Number.isFinite(asked) ? asked : YoLinkAdapter.MIN_REFRESH_MS);
        if (wait !== asked) {
            log(this.app, 'WARN', 'YoLinkAdapter.refresh',
                `Token refresh asked for in ${Math.round(asked / 1000)}s — holding to ${wait / 1000}s`);
        }

        this._refreshTimer = setTimeout(async () => {
            this._refreshTimer = null;
            if (this._disconnecting) return;
            try {
                await this._authenticate();
                // The MQTT username IS the access token, so a new token means a
                // new MQTT session — reconnect with the refreshed credential.
                await this._connectMqtt();
            } catch (err) {
                // ⚠ BACK OFF ON REPEATED FAILURE. A flat retry meant permanently
                // bad credentials hammered the auth endpoint every 5s forever;
                // doubling to a cap keeps a real outage recoverable without
                // making a misconfiguration look like an attack.
                this._refreshBackoffMs = Math.min(
                    this._refreshBackoffMs ? this._refreshBackoffMs * 2 : YoLinkAdapter.RECONNECT_DELAY_MS,
                    YoLinkAdapter.MAX_REFRESH_BACKOFF_MS);
                log(this.app, 'ERROR', 'YoLinkAdapter.refresh',
                    `Token refresh failed: ${err.message} — retrying in ${this._refreshBackoffMs / 1000}s`);
                this._scheduleRefresh(this._refreshBackoffMs);
            }
        }, wait);
        this._refreshTimer.unref?.();
    }

    // ========================================================================
    // MQTT (asynchronous device reports)
    // ========================================================================

    async _connectMqtt() {
        // Replace any existing session (e.g. on token refresh).
        if (this._mqtt) {
            await new Promise(resolve => this._mqtt.end(true, {}, resolve));
            this._mqtt = null;
        }

        const topic = `yl-home/${this._homeId}/+/report`;

        await new Promise((resolve, reject) => {
            const client = mqtt.connect(this._mqttUrl, {
                username:        this._token,   // YoLink uses the access token as the username
                password:        '',
                reconnectPeriod: YoLinkAdapter.RECONNECT_DELAY_MS,
                connectTimeout:  YoLinkAdapter.REQUEST_TIMEOUT_MS,
                clean:           true,
            });

            let settled = 0;
            client.on('connect', () => {
                client.subscribe(topic, (err) => {
                    if (err) { if (!settled) { settled = 1; reject(err); } return; }
                    log(this.app, 'INFO', 'YoLinkAdapter.mqtt', `Subscribed to ${topic}`);
                    if (!settled) { settled = 1; resolve(); return; }

                    // Already settled, so this is a background reconnect by
                    // mqtt.js. If connect() bailed before its sync ran — the
                    // broker refusing the very first connection is enough —
                    // reports would now flow into an adapter whose nodes were
                    // never synced. Run the deferred sync here instead.
                    if (this._disconnecting) return;
                    this._fireConnected().catch(e =>
                        log(this.app, 'ERROR', 'YoLinkAdapter.mqtt', `Deferred sync failed`, e));
                });
            });
            client.on('message', (t, payload) => this._handleMqttMessage(t, payload));
            client.on('error', (err) => {
                // Transient/self-healing: reconnectPeriod means mqtt.js retries
                // on its own, and a cloud broker across the public internet
                // blips far more than a local socket. A gap that closes itself
                // seconds later is a log line and nothing more; HealthMonitor
                // debounces the link and announces only a confirmed outage.
                log(this.app, 'ERROR', 'YoLinkAdapter.mqtt', `MQTT error: ${err.message}`);
                if (!settled) { settled = 1; reject(err); }
            });
            this._mqtt = client;
        });
    }

    /**
     * Inbound MQTT report -> canonical attribute_updated events.
     * A single YoLink report can change several attributes (state + battery);
     * each becomes its own normalized attribute_updated, dispatched through the
     * inherited ProtocolAdapter.dispatchEvent().
     */
    _handleMqttMessage(topic, payload) {
        let msg;
        try { msg = JSON.parse(payload.toString()); }
        catch (e) {
            log(this.app, 'WARN', 'YoLinkAdapter.mqtt', `Unparseable report on ${topic}`);
            return;
        }

        const deviceId = msg.deviceId || topic.split('/')[2];
        const Device   = this._DEVICES.get(deviceId);
        if (!Device) {
            // Report for a device we haven't synced yet — ignore; the next sync
            // will pick it up.
            log(this.app, 'DEBUG', 'YoLinkAdapter.mqtt', `Report for unknown device ${deviceId}`);
            return;
        }

        this._restoreIfOffline(deviceId);
        this._emitState(deviceId, msg.data);
        // The device's own report timestamp is the report's identity: it is
        // stable across a re-delivery, where the envelope's msgid is not.
        this._emitClusterEvents(deviceId, msg.data, msg.event,
            msg.data?.reportAt ?? msg.msgid ?? null);
    }

    /**
     * A report is proof of life — restore the node if we have it marked offline.
     *
     * YoLink pushes no node-status event, so a node that failed its startup ping
     * would otherwise stay offline permanently while its reports were thrown
     * away: _handleNodeOffline() removes an offline node's clusters from the
     * index, and DeviceService.processAttributeChange() deliberately discards
     * attribute events whose node is offline. The device would be reporting
     * normally and the app would never notice.
     *
     * Dispatching node_updated routes into the standard restore path
     * (Event.onNodeChange → SyncService.syncNodeById → _handleNodeRestored),
     * which re-reads live state — so the values from THIS report being dropped
     * downstream costs nothing.
     *
     * Status comes from the in-memory index, not the database: this runs on
     * every inbound report, and the common case must not touch storage.
     */
    _restoreIfOffline(deviceId) {
        if (this._RESTORE_PENDING.has(deviceId)) return;

        const node_cid = buildId(this.protocol, this.Fabric?.fabric_id, deviceId);
        // Status 2 = OFFLINE. An un-indexed node (undefined) is left to the
        // periodic re-check — we can't tell what it needs from here.
        if (this.app.DeviceService?.getNode(node_cid)?.status !== 2) return;

        log(this.app, 'INFO', 'YoLinkAdapter.mqtt',
            `Report from an offline device — restoring: ${node_cid}`);

        this._RESTORE_PENDING.add(deviceId);
        setTimeout(() => this._RESTORE_PENDING.delete(deviceId), YoLinkAdapter.RESTORE_DEBOUNCE_MS).unref?.();

        this.dispatchEvent({ event: 'node_updated', node_id: deviceId });
    }

    // ========================================================================
    // DEVICE-TYPE CATALOG (declarative synthesis — replaces _DEVICE_MAP)
    // ========================================================================

    /**
     * Load the shipped device definitions into _MODEL once at connect().
     *
     * These live in committed JSON files rather than database tables because
     * they are static, adapter-private, and VERSION-LOCKED TO THIS FILE — every
     * `transform` and `param_builder` names a member of the _TRANSFORMS /
     * _PARAM_BUILDERS registries above, so a definition can never usefully be
     * newer than the code. Supporting a new device type is a new file, not a
     * schema migration — and not an edit to a shared one, so types stay
     * independently reviewable and their git history stays per-type.
     *
     * Every id the definitions point at is validated against the in-memory
     * dictionaries as it loads — a warning, not a failure, so one stale entry
     * flags itself without stopping startup. A file that won't parse DOES throw:
     * these are shipped, lint-checked artifacts, so a broken one means a broken
     * release and should fail where it can be seen rather than quietly leaving a
     * device type unsupported.
     */
    async _loadCatalog() {
        const Dict  = this.app.Dictionaries;
        const MODEL = new Map();
        const warn  = (msg) => log(this.app, 'WARN', 'YoLinkAdapter.catalog', msg);

        // Filename (minus .json) IS the type key — one source for it, so it can't
        // drift from an inner field. Sorted for deterministic load order. A missing
        // directory is the same condition as an empty one, so it reads as ENOENT →
        // [] and falls into the single guard below rather than a raw fs error.
        const files = (await readdir(_DEFINITIONS_DIR, { withFileTypes: true })
            .catch(err => { if (err.code === 'ENOENT') return []; throw err; }))
            .filter(Ent_ => Ent_.isFile() && Ent_.name.endsWith('.json'))
            .map(Ent_ => Ent_.name)
            .sort();

        // No definitions means they never made it into the build (see the manifest
        // check in deploy/make-release.sh) — every YoLink device would otherwise
        // sync as an unknown type. Refuse to come up instead.
        if (!files.length) {
            throw new Error(`YoLink: no device definitions found in ${_DEFINITIONS_DIR}`);
        }

        const Definitions_ = await Promise.all(files.map(async name => {
            const text = await readFile(path.join(_DEFINITIONS_DIR, name), 'utf8');
            try {
                return [name.slice(0, -'.json'.length), JSON.parse(text)];
            } catch (err) {
                throw new Error(`YoLink: ${name} is not valid JSON — ${err.message}`);
            }
        }));

        for (const [type, Type_] of Definitions_) {
            const endpoints = (Type_.endpoints ?? []).map(Ep_ => {
                if (!Dict.ENDPOINT_TYPE_DICT?.[this.protocol]?.[Ep_.endpoint_type_id]) {
                    warn(`${type}.${Ep_.endpoint_id}: unknown endpoint_type_id ${Ep_.endpoint_type_id}`);
                }
                // A cluster that takes commands and reports nothing (a garage
                // opener's pulse). Declared, never inferred from a missing value:
                // a state not yet reported must not read as no state at all.
                const stateless = (Ep_.stateless_clusters ?? []).map(Number);
                for (const cluster_id of stateless) {
                    if (!Object.keys(Type_.commands ?? {}).map(Number).includes(cluster_id)) {
                        warn(`${type}.${Ep_.endpoint_id}: stateless cluster ${cluster_id} has no commands`);
                    }
                    if ((Ep_.attributes ?? []).some(A_ => A_.cluster_id === cluster_id)) {
                        warn(`${type}.${Ep_.endpoint_id}: stateless cluster ${cluster_id} also maps an attribute`);
                    }
                }
                return {
                    endpoint_id:      Ep_.endpoint_id,
                    endpoint_type_id: Ep_.endpoint_type_id,
                    stateless,
                    features:         this._featureMaps(type, Ep_),
                    events:           this._eventDecls(type, Ep_),
                    attrs: (Ep_.attributes ?? []).map(A_ => {
                        if (!Dict.ATTRIBUTE_DICT?.[this.protocol]?.[A_.cluster_id]?.[A_.attribute_id]) {
                            warn(`${type}.${Ep_.endpoint_id}: unknown attribute ${A_.cluster_id}.${A_.attribute_id}`);
                        }
                        if (!YoLinkAdapter._TRANSFORMS[A_.transform]) {
                            warn(`${type}.${Ep_.endpoint_id}: unknown transform '${A_.transform}'`);
                        }
                        return {
                            source_field:  A_.source_field,
                            cluster_id:    A_.cluster_id,
                            attribute_id:  A_.attribute_id,
                            transform:     A_.transform,
                            transform_arg: A_.transform_arg ?? null,
                            inferred:      !!A_.inferred,
                        };
                    }),
                };
            });

            // Flattened to "<cluster_id> <command_name>" — the key _commandToYoLink
            // looks up. The file nests by cluster so related commands read together.
            const commands = new Map();
            for (const [cluster_id, By_Name_] of Object.entries(Type_.commands ?? {})) {
                for (const [command_name, Cmd_] of Object.entries(By_Name_)) {
                    if (Cmd_.param_builder && !YoLinkAdapter._PARAM_BUILDERS[Cmd_.param_builder]) {
                        warn(`${type}: unknown param_builder '${Cmd_.param_builder}'`);
                    }
                    commands.set(`${cluster_id} ${command_name}`, {
                        method:        Cmd_.method,
                        params:        Cmd_.params ?? null,
                        param_builder: Cmd_.param_builder ?? null,
                        echo:          Cmd_.echo ?? null,
                        max_attempts:  Cmd_.max_attempts ?? null,
                    });
                }
            }

            MODEL.set(type, { endpoints, commands });
        }

        this._MODEL = MODEL;
        log(this.app, 'INFO', 'YoLinkAdapter.catalog', `Loaded device definitions for ${MODEL.size} type(s)`);
    }

    /**
     * An endpoint's CLUSTER EVENT declarations, validated against the catalog.
     *
     * Each declaration says which native field carries a happening
     * (`source_field`), which canonical cluster it belongs to, which report
     * names deliver it (`report_events`), and how to turn one payload into
     * canonical events (`builder` + `events` + `builder_arg`).
     *
     * ★ THE CANONICAL EVENT IDS LIVE HERE, NOT IN THE BUILDER, so they can be
     * checked against cluster_event_dict as they load — the same rule the
     * attribute side follows for cluster/attribute ids. A builder holds only
     * what is specific to a wire SHAPE.
     *
     * @returns {object[]} [{ cluster_id, source_field, report_events, builder,
     *                        events, builder_arg }]
     */
    _eventDecls(type, Ep_) {
        const Dict = this.app.Dictionaries;
        const warn = (msg) => log(this.app, 'WARN', 'YoLinkAdapter.catalog', msg);

        return (Ep_.events ?? []).map(Ev_ => {
            if (!YoLinkAdapter._EVENT_BUILDERS[Ev_.builder]) {
                warn(`${type}.${Ep_.endpoint_id}: unknown event builder '${Ev_.builder}'`);
            }
            for (const [token, event_id] of Object.entries(Ev_.events ?? {})) {
                if (!Dict.CLUSTER_EVENT_DICT?.[this.protocol]?.[Ev_.cluster_id]?.[event_id]) {
                    warn(`${type}.${Ep_.endpoint_id}: '${token}' names unknown event ${Ev_.cluster_id}.${event_id}`);
                }
            }
            if (!(Ev_.report_events ?? []).length) {
                warn(`${type}.${Ep_.endpoint_id}: event on cluster ${Ev_.cluster_id} names no report_events — it can never fire`);
            }
            return {
                cluster_id:    Ev_.cluster_id,
                source_field:  Ev_.source_field,
                report_events: Ev_.report_events ?? [],
                builder:       Ev_.builder,
                events:        Ev_.events ?? {},
                builder_arg:   Ev_.builder_arg ?? null,
            };
        });
    }

    /**
     * The FeatureMap value each of an endpoint's clusters should report.
     *
     * YoLink devices have no FeatureMap on the wire — they have no clusters at
     * all — so the adapter synthesizes one from the definition's `features`, the
     * same way it synthesizes every other part of the tree. That is what lets
     * required_feature do its job: it is the ONE filter every command lister
     * applies, so a command that only some services can answer needs nothing new
     * (see migration 2013).
     *
     * ★ A CLUSTER-6 ENDPOINT IS A SWITCH UNLESS IT SAYS OTHERWISE. The default
     * keeps the five existing definitions untouched and makes the failure mode
     * safe: forgetting a line leaves a valve with its Off button, rather than
     * silently taking it away.
     *
     * Bit positions come from cluster_bit_dict, never from a number in the
     * definition — one place says which bit ANN is.
     *
     * @returns {Map<number, number>} cluster_id -> FeatureMap bitmask
     */
    _featureMaps(type, Ep_) {
        const Declared_ = Ep_.features ?? {};
        const Maps_     = new Map();
        const clusters  = new Set([
            ...Object.keys(Declared_).map(Number),
            YoLinkAdapter.ONOFF_CLUSTER_ID,
        ]);

        for (const cluster_id of clusters) {
            const codes = Declared_[cluster_id] ?? Declared_[String(cluster_id)]
                ?? (cluster_id === YoLinkAdapter.ONOFF_CLUSTER_ID ? YoLinkAdapter.ONOFF_FEATURES_DEFAULT : null);
            if (!codes) continue;

            const Bits_ = this.app.Dictionaries?.CLUSTER_BIT_DICT?.[`${this.protocol}_${cluster_id}`] ?? [];
            let mask = 0;
            for (const code of codes) {
                const Bit_ = Bits_.find(b => b.code === code);
                if (!Bit_) {
                    log(this.app, 'WARN', 'YoLinkAdapter.catalog',
                        `${type}.${Ep_.endpoint_id}: unknown feature '${code}' on cluster ${cluster_id}`);
                    continue;
                }
                mask |= (1 << Bit_.bit_position);
            }
            Maps_.set(cluster_id, mask);
        }
        return Maps_;
    }

    /** Does this device type's endpoint answer Play — i.e. is it an annunciator? */
    _isAnnunciator(type, endpoint_id) {
        const ep = this._MODEL.get(type)?.endpoints.find(e => e.endpoint_id === endpoint_id);
        const Bits_ = this.app.Dictionaries?.CLUSTER_BIT_DICT?.[`${this.protocol}_${YoLinkAdapter.ONOFF_CLUSTER_ID}`] ?? [];
        const Bit_  = Bits_.find(b => b.code === YoLinkAdapter.ANNUNCIATOR_FEATURE);
        if (!ep || !Bit_) return false;
        return ((ep.features?.get(YoLinkAdapter.ONOFF_CLUSTER_ID) ?? 0) & (1 << Bit_.bit_position)) !== 0;
    }

    /**
     * The status enum ("open"/"closed"/"alert"/...) that YoLink delivers as a
     * bare data.state STRING on some types (Outlet, Dimmer) but nested at
     * data.state.state on others (THSensor, sensors). Returns it from either shape.
     */
    _statusStr(blob) {
        return (typeof blob?.state === 'string') ? blob.state : blob?.state?.state;
    }

    /**
     * Resolve a map's documented source_field against a raw blob. The one rule
     * that reproduces every old per-extractor string/object check:
     *   - 'state' | 'state.state'  -> the status enum (either wire shape)
     *   - any other 'state.x.y'    -> read x.y from _stateObj (the object that
     *                                 holds readings: data.state, or data root
     *                                 when reports hoist readings out of state)
     *   - a non-state path         -> read it from _stateObj as well (so root-
     *                                 level readings like Dimmer 'brightness' work)
     */
    _resolveField(blob, source_field) {
        if (source_field === 'state' || source_field === 'state.state') return this._statusStr(blob);
        const leaf = source_field.startsWith('state.') ? source_field.slice('state.'.length) : source_field;
        return leaf.split('.').reduce((o, k) => (o == null ? undefined : o[k]), _stateObj(blob));
    }

    /**
     * Generic extractor for ANY type: declare an endpoint's FULL canonical
     * attribute topology from its map rows, running each field through its named
     * transform. A tuple's value is null when unknown (never omit it) so cluster
     * structure stays independent of which values a given blob happens to carry —
     * every cluster is indexed at sync time and a later live report has a home.
     */
    _extract(type, endpoint_id, blob) {
        const ep = this._MODEL.get(type)?.endpoints.find(e => e.endpoint_id === endpoint_id);
        if (!ep) return [];

        const Tuples_ = ep.attrs.map(a => {
            const fn  = YoLinkAdapter._TRANSFORMS[a.transform];
            const raw = this._resolveField(blob, a.source_field);
            return {
                cluster_id: a.cluster_id, attribute_id: a.attribute_id,
                value: fn ? fn(raw, a.transform_arg, blob) : null,
                inferred: a.inferred,
            };
        });

        // The synthesized FeatureMap rides along as an ordinary attribute,
        // because that is where SyncService reads it from (65532 -> bit rows ->
        // Cluster.active_features). Marked inferred: it comes from the
        // definition, so no device report can ever contradict it.
        //
        // ★ A cluster is ON this endpoint when the definition declares it —
        // an attribute, a stateless cluster or an event — the same topology
        // getClusterList registers. Asking only the attributes dropped the
        // garage opener's SW (its cluster 6 is stateless), which took Toggle
        // out of every command list: nothing to offer, so no action target.
        const declared = new Set([
            ...Tuples_.map(t => t.cluster_id),
            ...(ep.stateless ?? []),
            ...(ep.events ?? []).map(Decl_ => Decl_.cluster_id),
        ]);
        for (const [cluster_id, mask] of ep.features ?? []) {
            if (!declared.has(cluster_id)) continue;   // cluster not on this endpoint
            Tuples_.push({
                cluster_id,
                attribute_id: YoLinkAdapter.FEATURE_MAP_ATTRIBUTE_ID,
                value:        mask,
                inferred:     true,
            });
        }
        return Tuples_;
    }

    /**
     * Translate a YoLink state blob — from an MQTT report OR a setState reply —
     * into canonical attribute_updated events and refresh the sync cache.
     * Shared so an actuator command's own response can satisfy the write
     * confirmation without waiting on a (possibly delayed) MQTT report.
     */
    _emitState(deviceId, data) {
        const Device = this._DEVICES.get(deviceId);
        const model  = Device && this._MODEL.get(Device.type);
        if (!model || data == null) return;

        // Keep the sync cache fresh so a follow-up read sees current state.
        this._SYNC_CACHE.set(deviceId, data);

        const gateway_id = data.loraInfo?.gatewayId;
        if (gateway_id && this._LAST_GATEWAY.get(deviceId) !== gateway_id) {
            this._persistGateway(deviceId, gateway_id);
        }

        // A report updates every synthesized endpoint of the device.
        for (const ep of model.endpoints) {
            for (const attr of this._extract(Device.type, ep.endpoint_id, data)) {
                if (attr.value == null) continue;   // unknown value — nothing to report
                // An inferred attribute is ours to know, not the device's to
                // report. A SpeakerHub sends no "sounding" field, so extracting
                // one from its report would yield the declared default (false)
                // and silently cancel a play we are still counting down — the
                // card would say the house is quiet mid-alarm.
                if (attr.inferred) continue;
                const key = `${deviceId}.${ep.endpoint_id}.${attr.cluster_id}.${attr.attribute_id}`;
                // Suppress unchanged attributes — YoLink resends full state on
                // every report, so only true deltas become events (matches Matter).
                if (this._LAST_VALUES.get(key) === attr.value) continue;
                this._LAST_VALUES.set(key, attr.value);

                // Persist a changed RSSI so it survives a reboot (YoLink only
                // ever delivers signal here, on async reports — see _backfillRssi).
                if (attr.cluster_id === 54 && attr.attribute_id === 4) {
                    this._persistWifiRssi(deviceId, attr.value);
                }

                const event_cid = buildId(
                    this.Fabric.fabric_cid, deviceId, ep.endpoint_id,
                    attr.cluster_id, attr.attribute_id, attr.value
                );
                this.dispatchEvent({ event: 'attribute_updated', event_cid });
            }
        }
    }

    /**
     * Turn a LIVE report into canonical cluster events — a thing the device DID.
     *
     * ★★ ONLY FROM AN MQTT REPORT, never from getState or a command reply. A
     * poll is not a happening, and YoLink's getState answers with the LAST
     * reported state — which holds the last press for ever. Reading events off
     * it would announce a press at every sync and once more on every reboot.
     * That is also why this is not part of _emitState: that path is shared with
     * the command echo, and it exists to diff VALUES.
     *
     * ★ TWO GUARDS, ANSWERING TWO DIFFERENT QUESTIONS.
     *   · `report_events` — is this KIND of report a press? The blob carries the
     *     last event whatever prompted the report, so a battery heartbeat would
     *     otherwise re-announce it. Fail-CLOSED: a report name we do not know is
     *     ignored and logged with the name, so a wrong guess costs a press that
     *     did not fire (visible, one line of JSON to fix) rather than a routine
     *     that ran at 3am because a fob mentioned a button nobody touched.
     *   · `report_id` — is this the SAME report arriving twice? Keyed on the
     *     report, never on the event's content: two presses of one key are
     *     byte-identical and both must fire.
     *
     * @param {string} deviceId
     * @param {object} data         - the report's `data` blob
     * @param {string} report_event - the report's event name, e.g. "SmartRemoter.Report"
     * @param {string} report_id    - what identifies this report; null disables the dedup
     */
    _emitClusterEvents(deviceId, data, report_event, report_id) {
        const Device = this._DEVICES.get(deviceId);
        const model  = Device && this._MODEL.get(Device.type);
        if (!model || data == null) return;

        for (const ep of model.endpoints) {
            for (const Decl_ of ep.events ?? []) {
                const raw = this._resolveField(data, Decl_.source_field);
                if (raw == null) continue;                  // no happening in this report

                if (!Decl_.report_events.includes(report_event)) {
                    // ⚠ ONCE PER REPORT NAME, then DEBUG. Being ignored here is
                    // the NORMAL case as well as the diagnostic one: a heartbeat
                    // resends the whole blob, stale press and all, so a correctly
                    // declared device still lands here several times a day. A
                    // WARN that fires for a healthy device every few hours is a
                    // WARN people learn to scroll past, and this one has to be
                    // read the one time it means the declaration is wrong.
                    const seen = `${Device.type}.${report_event}`;
                    log(this.app, this._SEEN_REPORTS.has(seen) ? 'DEBUG' : 'WARN', 'YoLinkAdapter.event',
                        `${Device.type} report '${report_event}' carries ${Decl_.source_field} but is not a declared press report — ignoring. `
                        + `Add it to report_events in ${Device.type}.json if this is how presses arrive.`);
                    this._SEEN_REPORTS.add(seen);
                    continue;
                }

                const guard = `${deviceId}.${ep.endpoint_id}.${Decl_.cluster_id}`;
                if (report_id != null) {
                    if (this._LAST_REPORTS.get(guard) === report_id) continue;   // already announced
                    this._LAST_REPORTS.set(guard, report_id);
                }

                const build = YoLinkAdapter._EVENT_BUILDERS[Decl_.builder];
                const Emissions_ = build ? (build(raw, Decl_, data) ?? []) : [];
                if (!Emissions_.length) {
                    log(this.app, 'WARN', 'YoLinkAdapter.event',
                        `${Device.type} ${Decl_.source_field} produced no event: ${JSON.stringify(raw)}`);
                    continue;
                }

                const cluster_cid = buildId(
                    this.Fabric.fabric_cid, deviceId, ep.endpoint_id, Decl_.cluster_id);

                for (const E_ of Emissions_) {
                    const Resolved = this._resolveEventPayload(
                        Decl_.cluster_id, E_.cluster_event_id, E_.data);
                    log(this.app, 'DEBUG', 'YoLinkAdapter.event',
                        `${report_event} -> ${Resolved.event_name ?? E_.cluster_event_id} `
                        + `${JSON.stringify(E_.data)} on ${cluster_cid}`);
                    this.dispatchEvent({
                        event:            'node_event',
                        // ⚠ cluster_cid is the ADDRESS; the event's identity rides
                        // in the payload. A cid's sixth segment is the attribute
                        // slot, so `...59.1` is equally CurrentPosition and
                        // InitialPress. Same rule as MatterAdapter.normalizeEvent.
                        event_cid:        buildId(cluster_cid, E_.cluster_event_id),
                        event_data:       E_.data,
                        cluster_cid,
                        cluster_event_id: E_.cluster_event_id,
                        event_name:       Resolved.event_name,
                        fields:           Resolved.fields,
                        // Which report this came from. Not per-event: two keys
                        // pressed at once arrive in one report and honestly
                        // share it.
                        sequence:         report_id,
                    });
                }
            }
        }
    }

    // Every YoLink device talks to its hub over LoRa, with YoLink's own
    // protocol on top.
    connectionOf() {
        return 'lora';
    }

    // The device types that carry other devices. A hub's own link to the
    // internet is its business; what the map needs is that devices hang off it.
    static HUB_TYPES = new Set(['Hub', 'SpeakerHub']);

    // Record how a hub reaches the house network, from a state just read.
    // Called from _readRawState, so EVERY successful read of a hub counts —
    // not only the one at sync. A hub that did not answer at boot (YoLink's
    // "Cannot connect to the device") had no uplink until the next restart,
    // and the map drew no line between it and the router. A failed read never
    // gets here, so it never erases an uplink already known.
    _noteHubUplink(Device, state) {
        if (!YoLinkAdapter.HUB_TYPES.has(Device.type)) return;
        const uplink = state?.eth?.enable ? 'ethernet' : state?.wifi?.enable ? 'wifi' : null;
        if (uplink) this._HUB_UPLINK.set(Device.deviceId, uplink);
        else this._HUB_UPLINK.delete(Device.deviceId);
    }

    /**
     * YoLink's part of the network map (ProtocolAdapter.networkSegment).
     *
     * ★ THE SERVER NEVER TALKS TO A HUB. Both reach YoLink's cloud over the
     * internet, which the house reaches through its router ('lan'). So the
     * cloud hangs off the router, the hubs off the cloud, and every YoLink
     * device sits behind both the house network and the internet — which is
     * exactly what a command to one goes through.
     *
     * A hub's OWN link to the router (its Wi-Fi or wire) is drawn too, but
     * marked placement:false: it is why the hub dies with the Wi-Fi, not the
     * way a command reaches it. Placing the hub by it would read as the server
     * talking to the hub across the LAN.
     *
     * Each device hangs off the hub that last heard it (node.last_gateway_id,
     * kept from its reports), with its signal as that hub hears it. A device
     * that has not reported since it was added hangs off the cloud, unmeasured.
     */
    networkSegment(Rows_) {
        const cloud   = `${this.protocol}.cloud`;
        const nodes   = [{ id: cloud, role: 'cloud', name: this.protocol }];
        const links   = [{ from: 'lan', to: cloud, kind: 'internet' }];
        const devices = {};
        const hub_of  = new Map();   // node_id -> device_cid, hubs only

        for (const Row of Rows_) {
            if (!YoLinkAdapter.HUB_TYPES.has(this._DEVICES.get(Row.node_id)?.type)) continue;
            hub_of.set(Row.node_id, Row.device_cid);
            devices[Row.device_cid] = { role: 'hub' };
            links.push({ from: cloud, to: Row.device_cid, kind: 'internet' });
            const uplink = this._HUB_UPLINK.get(Row.node_id);
            if (uplink) links.push({ from: 'lan', to: Row.device_cid, kind: uplink, placement: false });
        }
        for (const Row of Rows_) {
            if (hub_of.has(Row.node_id)) continue;
            const hub = hub_of.get(Row.last_gateway_id);
            if (!hub) {
                links.push({ from: cloud, to: Row.device_cid, kind: 'lora' });
                continue;
            }
            const rssi = this.app.DeviceService.getWifiRssi(Row.node_cid, this.protocol) ?? Row.last_wifi_rssi ?? null;
            links.push({ from: hub, to: Row.device_cid, kind: 'lora', radio: 'LoRa', rssi, measured: rssi != null });
        }
        return { nodes, devices, links };
    }

    // ========================================================================
    // PROTOCOL ADAPTER - SYNC INTERFACE
    // ========================================================================

    async getNodeList() {
        // Fetch the list BEFORE discarding anything. The cached registry is what
        // pingNode() resolves a node_id through, so clearing first made a failed
        // list call destructive: _DEVICES was left empty, every _readRawState()
        // threw "unknown device", and pingNode() reported false for the entire
        // fabric — indistinguishable from every device being unreachable. One
        // rate-limited call ("010301 Access denied due to limits reached") then
        // marked all 25 devices offline. A list call that throws must leave the
        // adapter exactly as it found it, so the previous registry stays usable
        // until a later attempt succeeds.
        const list    = await this._api('Home.getDeviceList');
        const devices = list?.devices ?? [];

        this._SYNC_CACHE.clear();
        this._DEVICES.clear();
        this._LAST_VALUES.clear();

        // Preload last-known RSSI persisted from prior reports. YoLink can't
        // re-read signal on demand, so this seeds the signal indicator right
        // after a reboot until each device next reports (see _backfillRssi).
        this._LAST_RSSI.clear();
        try {
            const rows = await this.app.Database.all(
                `SELECT node_id, last_wifi_rssi FROM node WHERE protocol = ? AND last_wifi_rssi IS NOT NULL`,
                [this.protocol]
            );
            for (const r of rows) this._LAST_RSSI.set(r.node_id, r.last_wifi_rssi);
        } catch (err) {
            log(this.app, 'WARN', 'YoLinkAdapter.getNodeList', `Preload of last RSSI failed: ${err.message}`);
        }

        const node_list = [];
        for (const d of devices) {
            // Only surface types with a mapping defined; others are skipped for
            // now (a catalog row without map rows is documented-but-unimplemented).
            if (!this._MODEL.has(d.type)) {
                log(this.app, 'DEBUG', 'YoLinkAdapter.getNodeList', `Skipping unmapped type ${d.type} (${d.deviceId})`);
                continue;
            }
            // Register the device FIRST so it's always known to pingNode and
            // commands, even if its initial state read fails below — otherwise a
            // single getState hiccup leaves it "unknown device" and the
            // verification pass marks it offline.
            this._DEVICES.set(d.deviceId, {
                deviceId: d.deviceId,
                token:    d.token,
                type:     d.type,
                name:     d.name,
            });
            // A failed state read for ONE device must not abort the whole node
            // list — that would drop every YoLink device from the sync and mark
            // them all offline. Cache an empty blob (clusters still get declared
            // via the extractors' full-topology contract) and let the value
            // populate on the next report or ping.
            try {
                this._SYNC_CACHE.set(d.deviceId, await this._readRawState(d.deviceId));
            } catch (err) {
                log(this.app, 'WARN', 'YoLinkAdapter.getNodeList',
                    `Initial state read failed for ${d.deviceId} (${d.type}): ${err.message}`);
                this._SYNC_CACHE.set(d.deviceId, {});
            }
            node_list.push(this._buildNodeInfo(d));
        }
        return node_list;
    }

    async getNodeInfo(node_id) {
        const list   = await this._api('Home.getDeviceList');
        const device = (list?.devices ?? []).find(d => d.deviceId === node_id);
        if (!device || !this._MODEL.has(device.type)) return null;

        this._DEVICES.set(device.deviceId, {
            deviceId: device.deviceId, token: device.token, type: device.type, name: device.name,
        });
        this._SYNC_CACHE.set(device.deviceId, await this._readRawState(device.deviceId));
        return this._buildNodeInfo(device);
    }

    async getEndpointList(node_id) {
        const Device = this._DEVICES.get(node_id);
        if (!Device) {
            log(this.app, 'WARN', 'YoLinkAdapter.getEndpointList', `Device ${node_id} not in sync cache`);
            return [];
        }
        const model = this._MODEL.get(Device.type);
        if (!model) return [];
        return model.endpoints.map(ep => ({
            endpoint_id:            ep.endpoint_id,
            endpoint_type_id:       ep.endpoint_type_id,
            endpoint_type_revision: 1,
        }));
    }

    async getClusterList(node_id, endpoint_id) {
        const Device = this._DEVICES.get(node_id);
        const state  = this._SYNC_CACHE.get(node_id);
        if (!Device || state === undefined) {
            log(this.app, 'WARN', 'YoLinkAdapter.getClusterList', `No cached state for ${node_id}`);
            return [];
        }
        if (!this._MODEL.get(Device.type)?.endpoints.some(e => e.endpoint_id === endpoint_id)) return [];

        // Group THIS endpoint's extracted attribute tuples by cluster into the
        // cluster-info shape SyncService expects (attributes: Map<attr_id, value>).
        const byCluster = new Map();
        for (const attr of this._backfillRssi(node_id, this._extract(Device.type, endpoint_id, state))) {
            // Register the cluster from the declared topology even when its value
            // is unknown — that's what guarantees a home for later live reports.
            if (!byCluster.has(attr.cluster_id)) byCluster.set(attr.cluster_id, new Map());
            if (attr.value == null) continue;
            byCluster.get(attr.cluster_id).set(attr.attribute_id, attr.value);
            // Prime the change-detection baseline so the first live report after
            // sync doesn't re-emit these already-known values.
            this._LAST_VALUES.set(`${node_id}.${endpoint_id}.${attr.cluster_id}.${attr.attribute_id}`, attr.value);
        }

        // A cluster an EVENT happens on, with no attribute of its own. The
        // declared-topology rule again, one level up: a fob's Switch cluster
        // holds no readable value, and if it is not indexed here the press has
        // no home — processAttributeChange's "cluster not found" for the
        // attribute path, and for events something quieter and worse, since the
        // watch event picker offers only the clusters an endpoint actually has.
        for (const Decl_ of this._MODEL.get(Device.type)?.endpoints
                .find(e => e.endpoint_id === endpoint_id)?.events ?? []) {
            if (!byCluster.has(Decl_.cluster_id)) byCluster.set(Decl_.cluster_id, new Map());
            // Prime the report guard from the state we just read, so the press
            // this blob already describes is not re-announced if the cloud
            // repeats it. Events are never emitted from a read — see
            // _emitClusterEvents — so this only ever suppresses a duplicate.
            const report_id = state?.reportAt ?? null;
            if (report_id != null) {
                this._LAST_REPORTS.set(`${node_id}.${endpoint_id}.${Decl_.cluster_id}`, report_id);
            }
        }

        // A cluster that only takes commands — the declared-topology rule once
        // more: with no attribute to register it, a command sent to it would
        // find no cluster at all.
        for (const cluster_id of this._MODEL.get(Device.type)?.endpoints
                .find(e => e.endpoint_id === endpoint_id)?.stateless ?? []) {
            if (!byCluster.has(cluster_id)) byCluster.set(cluster_id, new Map());
        }

        const cluster_list = [];
        for (const [cluster_id, attributes] of byCluster) {
            cluster_list.push({ cluster_id, revision: 1, is_server: 1, attributes });
        }
        return cluster_list;
    }

    // ========================================================================
    // PROTOCOL ADAPTER - RUNTIME INTERFACE
    // ========================================================================

    async readEndpointState(node_id, endpoint_id, Attribute_Mappings) {
        const Device = this._DEVICES.get(node_id);
        if (!Device) return {};
        if (!this._MODEL.get(Device.type)?.endpoints.some(e => e.endpoint_id === endpoint_id)) return {};

        const raw  = await this._readRawState(node_id);
        this._SYNC_CACHE.set(node_id, raw);

        // Index THIS endpoint's freshly extracted canonical values by
        // "cluster/attr" so we can answer each requested mapping.
        const values = new Map();
        for (const a of this._backfillRssi(node_id, this._extract(Device.type, endpoint_id, raw))) {
            // Inferred attributes are omitted rather than answered: a re-read
            // asks the DEVICE what is true, and on this one the answer would be
            // the declared default dressed up as a fresh reading.
            if (a.value != null && !a.inferred) values.set(`${a.cluster_id}/${a.attribute_id}`, a.value);
        }

        const state = {};
        for (const m of Attribute_Mappings) {
            const v = values.get(`${m.cluster_id}/${m.attribute_id}`);
            if (v !== undefined) state[m.name] = v;
        }
        return state;
    }

    async sendClusterCommand(cluster_cid, command_name, value = null) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);   // node_id is the deviceId string
        const Device = this._DEVICES.get(node_id);
        if (!Device) throw new Error(`YoLink: unknown device ${node_id}`);

        const command = this._commandToYoLink(Device.type, cluster_id, command_name, value);
        if (!command) {
            throw new Error(`YoLink: unsupported command ${command_name} on cluster ${cluster_id} for ${Device.type}`);
        }

        log(this.app, 'DEBUG', 'YoLinkAdapter.sendClusterCommand',
            `${cluster_cid} ${command_name} -> ${command.method} ${JSON.stringify(command.params)}`);

        // Brightness (LevelControl): a slider produces a stream of MoveToLevel
        // commands and YoLink caps ~6 req/device/min. Coalesce to the latest level
        // and send it in the BACKGROUND, throttled — so only the final position is
        // sent and a transient "busy" is retried rather than shown. On/Off and
        // other commands send inline (a single meaningful action; a real failure
        // should surface), with a short busy-retry.
        //
        // ★ RETURNS AT ONCE, BUT NOT SILENTLY. Returning before the send is what
        // lets the slider's next move reach the queue and replace this one; the
        // `delivery` promise is how the caller still learns what happened (see
        // ProtocolAdapter.sendClusterCommand). Until 2026-11-28 it returned `{}`
        // and a given-up level was a WARN nobody read: the Counter dimmer's
        // motion "On" (MoveToLevelWithOnOff) could fail without a notice while
        // its Off, sent inline, raised Routine Failed for the same cause.
        if (cluster_id === 8) {
            return { delivery: this._enqueueLevel(Device, command) };
        }

        const result = await this._sendCommand(Device, command);

        // An annunciator's OnOff is inferred from what we just told it to do —
        // started here, ended by a timer, because the device reports neither.
        // Only after the send resolves: a command that failed made no noise, and
        // a service that claims to be sounding when nothing is would be the one
        // lie this whole design exists to avoid.
        if (cluster_id === YoLinkAdapter.ONOFF_CLUSTER_ID
            && (command_name === 'On' || command_name === 'Play')
            && this._isAnnunciator(Device.type, endpoint_id)) {
            this._markSounding(Device.deviceId, endpoint_id, value);
        }
        return result;
    }

    /**
     * Report an annunciator as sounding, and schedule the report that it stopped.
     *
     * ⚠ THE END IS AN ESTIMATE — the device cannot be asked and cannot be told
     * to stop (YoLink documents no stop for a SpeakerHub). The window is the
     * plays we asked for times SPEAKER_TONE_MS, deliberately generous, and a new
     * play REPLACES the pending timer rather than stacking with it — otherwise
     * an earlier, shorter sound would report the later one as finished.
     *
     * The one property that must hold: this can never stick ON. Every path that
     * sets it also arms the timer that clears it.
     */
    _markSounding(deviceId, endpoint_id, value) {
        const key   = `${deviceId}.${endpoint_id}`;
        const Args_ = (value && typeof value === 'object') ? value : {};
        const plays = playCount(Args_.Repeat ?? Args_.repeat);

        // The play being replaced releases anything waiting on it: its timer is
        // about to be cancelled, and a routine parked on a promise that can no
        // longer be resolved would wait forever. Handing that waiter the LATER
        // sound's window instead would be the more precise answer and the wrong
        // one — the estimate it would be waiting on is not the sound it asked
        // for, and this whole window is generous guesswork already.
        const Prev_ = this._soundingTimers.get(key);
        if (Prev_) { clearTimeout(Prev_.Timer_); Prev_.settle(); }

        this._emitSounding(deviceId, endpoint_id, true);

        let settle;
        const Done_  = new Promise(resolve => { settle = resolve; });
        const Timer_ = setTimeout(() => {
            this._soundingTimers.delete(key);
            this._emitSounding(deviceId, endpoint_id, false);
            settle();
        }, plays * YoLinkAdapter.SPEAKER_TONE_MS);
        Timer_.unref?.();                       // never hold the process open for a chime
        this._soundingTimers.set(key, { Timer_, settle, Done_ });
    }

    /**
     * Resolves when this annunciator's sound is over — by the same estimate
     * `_markSounding` reports it by, because there is no better one to be had:
     * the hub is told to play and never says another word about it.
     *
     * ⚠ AN ESTIMATE IS WHAT A ROUTINE GETS HERE, and it is deliberately the
     * SAME estimate the service card shows. A second, cleverer guess would put
     * the routine's next step and the speaker's own status on different clocks —
     * two answers to "is it still sounding", differing by seconds, at the moment
     * someone is standing in front of a shrieking hub.
     */
    async whenSilent(cluster_cid) {
        const { node_id, endpoint_id } = parseId(cluster_cid);
        await this._soundingTimers.get(`${node_id}.${endpoint_id}`)?.Done_;
    }

    /** Report whether an annunciator is making a noise. */
    _emitSounding(deviceId, endpoint_id, sounding) {
        const key = `${deviceId}.${endpoint_id}.${YoLinkAdapter.ONOFF_CLUSTER_ID}.${YoLinkAdapter.ONOFF_ATTRIBUTE_ID}`;
        if (this._LAST_VALUES.get(key) === sounding) return;
        this._LAST_VALUES.set(key, sounding);

        this.dispatchEvent({
            event:     'attribute_updated',
            event_cid: buildId(this.Fabric.fabric_cid, deviceId, endpoint_id,
                               YoLinkAdapter.ONOFF_CLUSTER_ID, YoLinkAdapter.ONOFF_ATTRIBUTE_ID, sounding),
        });
    }

    /** Send one command with bounded retry on transient failures (busy / cannot
     *  connect). Used for inline (On/Off) sends where a genuine, non-transient
     *  failure should propagate to the caller.
     *
     *  A definition can buy its command a longer ladder with `max_attempts`,
     *  because how long a transient is worth outlasting is a property of the
     *  COMMAND, not of the protocol. Giving up costs almost nothing on a light
     *  and costs a great deal on a siren that is still screaming — and a siren
     *  mid-alarm is exactly when the cloud struggles to reach it, so the one
     *  command that most needs to land is the one most likely to be refused.
     *  The backoff doubles either way, so extra attempts wait longer rather
     *  than asking harder (see BUSY_MAX_ATTEMPTS). */
    async _sendCommand(Device, command) {
        const max_attempts = command.max_attempts ?? YoLinkAdapter.BUSY_MAX_ATTEMPTS;
        for (let attempt = 1; ; attempt++) {
            try {
                return await this._sendCommandOnce(Device, command);
            } catch (err) {
                if (YoLinkAdapter._isTransient(err) && attempt < max_attempts) {
                    await new Promise(r => setTimeout(r, YoLinkAdapter._retryDelayMs(err, attempt)));
                    continue;
                }
                throw err;
            }
        }
    }

    /** True for a failure worth asking again: one YoLink calls transient, or a
     *  connection that never opened. The one rule both senders share. */
    static _isTransient(err) {
        return YoLinkAdapter.RETRYABLE_RE.test(err.message) || YoLinkAdapter._neverConnected(err);
    }

    /** True when fetch() failed while opening the connection — every cause it
     *  names is in CONNECT_FAILED_CODES (see there for why ONLY those). */
    static _neverConnected(err) {
        const codes = YoLinkAdapter._networkCodes(err);
        return codes.length > 0 && codes.every(code => YoLinkAdapter.CONNECT_FAILED_CODES.has(code));
    }

    /** The system error codes under a fetch() failure. undici throws a bare
     *  "fetch failed" and puts the reason in `cause`; when Node tried several
     *  addresses, `cause` is an AggregateError holding one error per address. */
    static _networkCodes(err) {
        const cause = err?.cause;
        if (!cause) return [];
        const inner = Array.isArray(cause.errors) && cause.errors.length ? cause.errors : [cause];
        return inner.map(e => e?.code ?? null);
    }

    /**
     * How long to wait before retry number `attempt + 1`, in ms. A rate-limit
     * refusal starts from LIMIT_RETRY_MS (3 / 6 / 12s), anything else from
     * BUSY_RETRY_MS. See BUSY_MAX_ATTEMPTS for why it doubles rather than
     * repeating.
     */
    static _retryDelayMs(err, attempt) {
        const base = YoLinkAdapter.LIMIT_RE.test(err.message)
            ? YoLinkAdapter.LIMIT_RETRY_MS
            : YoLinkAdapter.BUSY_RETRY_MS;
        return base * 2 ** (attempt - 1);
    }

    /** One YoLink API call; emit the echoed state so the write confirmation
     *  resolves from the command response instead of waiting on an MQTT report. */
    async _sendCommandOnce(Device, command) {
        const result = await this._api(command.method, {
            targetDevice: Device.deviceId,
            token:        Device.token,
            params:       command.params,
        });
        // Emit the echoed state if the reply carries one; otherwise fall back to
        // the commanded state (optimistic) so a device that doesn't echo still
        // resolves the write confirmation. (A stateless cluster — the garage
        // opener — has no state to echo and nothing waiting on one.)
        const echo = (result?.state !== undefined) ? result
                   : (command.echo ?? (command.params?.state !== undefined ? command.params : null));
        if (echo) this._emitState(Device.deviceId, echo);
        return result;
    }

    /**
     * Queue a brightness command: keep only the LATEST target per device and let
     * the background sender deliver it, throttled (first send immediate). A fresh
     * slider move resets the busy budget. Coalescing collapses a slider sweep to
     * one send; throttling keeps repeated moves under YoLink's command rate.
     *
     * Returns this command's delivery: DELIVERED once sent, SUPERSEDED when a
     * newer level replaced it before it went out, rejected when the sender gave
     * up on it. A target already on the wire when a newer one arrives is not
     * superseded — its own send decides it.
     */
    _enqueueLevel(Device, command) {
        let sender = this._levelSenders.get(Device.deviceId);
        if (!sender) {
            sender = { target: null, inflight: null, running: false, lastSentAt: 0, busy: 0 };
            this._levelSenders.set(Device.deviceId, sender);
        }
        const Prev_ = sender.target;
        if (Prev_ && Prev_ !== sender.inflight) Prev_.resolve(DELIVERY.SUPERSEDED);

        let resolve, reject;
        const delivery = new Promise((res, rej) => { resolve = res; reject = rej; });
        delivery.catch(() => {});   // the caller reads it; never an unhandled rejection
        sender.target = { command, resolve, reject };   // latest wins
        sender.busy   = 0;         // fresh user intent — reset the busy budget
        if (!sender.running) this._runLevelSender(Device, sender);
        return delivery;
    }

    async _runLevelSender(Device, sender) {
        sender.running = true;
        try {
            while (sender.target) {
                const wait = YoLinkAdapter.LEVEL_MIN_INTERVAL_MS - (Date.now() - sender.lastSentAt);
                if (wait > 0) await new Promise(r => setTimeout(r, wait));

                const Entry_ = sender.target;
                sender.inflight   = Entry_;
                sender.lastSentAt = Date.now();
                try {
                    await this._sendCommandOnce(Device, Entry_.command);
                    Entry_.resolve(DELIVERY.DELIVERED);
                    if (sender.target === Entry_) sender.target = null;
                } catch (err) {
                    if (sender.target !== Entry_) {
                        // A newer level arrived while this one was on the wire;
                        // it goes next, and this one's outcome no longer matters.
                        Entry_.resolve(DELIVERY.SUPERSEDED);
                    } else if (YoLinkAdapter._isTransient(err) && ++sender.busy < YoLinkAdapter.LEVEL_MAX_BUSY) {
                        // Keep the target — the throttle interval doubles as the
                        // backoff; the latest level is retried next cycle.
                        log(this.app, 'DEBUG', 'YoLinkAdapter.level', `${Device.deviceId} transient (${err.message}) — retry latest (${sender.busy})`);
                    } else {
                        // Given up. The caller is told and logs it with the
                        // device's name (DeviceService.processClusterCommand).
                        sender.target = null;
                        Entry_.reject(err);
                    }
                } finally {
                    sender.inflight = null;
                }
            }
        } finally {
            sender.running = false;
        }
    }

    /**
     * YoLink has no native Toggle command. Resolve a cluster-6 Toggle to a
     * concrete On/Off from the current state up front — protocol-specific
     * normalization only — so the write-confirmation tracks the command that
     * actually goes on the wire (a static On/Off result) instead of an inverted
     * Toggle YoLink can't perform. Unknown state defaults to On. The protocol-
     * neutral level-curve swap is applied by DeviceService after this returns.
     *
     * Reads getPrimaryActive() — the LOGICAL state — never hot_value, which is
     * a display flag a device type is free to invert (a valve shows its hot icon
     * when Closed while still being logically active when Open).
     */
    resolveCommand(cluster_cid, command_name, value = null, initiated_by = null) {
        const { cluster_id } = parseId(cluster_cid);
        // A stateless cluster has no state to resolve FROM: its Toggle is the
        // pulse the definition maps directly (the garage opener).
        if (this.isStateless(cluster_cid)) return { cluster_cid, command_name, value };
        if (cluster_id === 6 && command_name === 'Toggle') {
            const Cluster = this.app.DeviceService.getCluster?.(cluster_cid);
            const isOn    = Cluster?.getPrimaryActive?.() === true;
            return { cluster_cid, command_name: isOn ? 'Off' : 'On', value: null };
        }
        return { cluster_cid, command_name, value };
    }

    /** True for a cluster the endpoint's definition declares `stateless_clusters`. */
    isStateless(cluster_cid) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);
        const type = this._DEVICES.get(node_id)?.type;
        return !!this._MODEL.get(type)?.endpoints
            .find(e => e.endpoint_id === endpoint_id)?.stateless.includes(cluster_id);
    }

    async pingNode(node_id) {
        try {
            await this._readRawState(node_id, YoLinkAdapter.PING_TIMEOUT_MS);
            return true;
        } catch {
            // Deliberately silent — see the pingNode contract in
            // ProtocolAdapter: only the caller knows whether a failure is news.
            return false;
        }
    }

    // ========================================================================
    // YOLINK INTERNALS
    // ========================================================================

    /**
     * Translate a canonical cluster command to a YoLink { method, params, echo }
     * from the type's command definitions (in _MODEL). params come from a static
     * `params` object, or — when the command carries a runtime value like a
     * brightness level — from a named param builder. echo is an optimistic
     * result for a device whose reply carries no state, so the write
     * confirmation still resolves. Returns null for an unmapped command or when a
     * builder can't produce usable params (e.g. a non-numeric level).
     */
    _commandToYoLink(type, cluster_id, command_name, value) {
        const cmd = this._MODEL.get(type)?.commands.get(`${cluster_id} ${command_name}`);
        if (!cmd) return null;

        let params = cmd.params ?? {};
        if (cmd.param_builder) {
            const build = YoLinkAdapter._PARAM_BUILDERS[cmd.param_builder];
            params = build ? build(value) : null;
            if (params == null) return null;   // no usable params — don't send a bad command
        }
        return {
            // Every YoLink device command is "<DeviceType>.<action>", always the
            // device's own type — so the definition stores just the action and we
            // prefix it here (the type is the entry's own key).
            method: `${type}.${cmd.method}`,
            params,
            ...(cmd.echo ? { echo: cmd.echo } : {}),
            ...(cmd.max_attempts ? { max_attempts: cmd.max_attempts } : {}),
        };
    }

    /**
     * Numeric conversions ValueResolver delegates to the adapter (conversion_type
     * attributes). YoLink reuses Matter's canonical scales, so 'level' is the
     * same raw 0-254 -> percent mapping. Other types pass through unchanged.
     */
    resolveConversion(Attr_Def, raw_value) {
        if (Attr_Def.conversion_type === 'level') {
            const raw = parseInt(raw_value, 10);
            if (Number.isNaN(raw)) return { new_value: null, display_name: 'Unknown' };
            const pct = Math.round((Math.max(0, Math.min(254, raw)) / 254) * 100);
            return { new_value: pct, display_name: `${pct}%` };
        }
        return { new_value: raw_value, display_name: String(raw_value) };
    }

    /**
     * Backfill a null RSSI tuple with the persisted last-known value. YoLink
     * never returns loraInfo synchronously, so getState-derived tuples carry a
     * null signal — after a reboot that would leave the indicator blank until the
     * device next reports. Fill it from _LAST_RSSI (seeded from the DB at sync);
     * a live report, which DOES carry RSSI, overwrites it via _emitState. Mutates
     * and returns the tuple array so callers can iterate the result inline.
     */
    _backfillRssi(node_id, tuples) {
        const known = this._LAST_RSSI.get(node_id);
        if (known == null) return tuples;
        for (const t of tuples) {
            if (t.cluster_id === 54 && t.attribute_id === 4 && t.value == null) t.value = known;
        }
        return tuples;
    }

    /**
     * Persist a device's last-known RSSI so it survives a reboot (YoLink can't
     * re-read signal on demand). Updates the in-memory cache and writes through
     * to node.last_wifi_rssi. Fire-and-forget: a failed write just means the
     * indicator is blank until the next report after a restart.
     */
    _persistWifiRssi(node_id, rssi) {
        this._LAST_RSSI.set(node_id, rssi);
        const node_cid = buildId(this.Fabric.fabric_cid, node_id);
        Node.setWifiRssi(this.app.Database, node_cid, rssi)
            .catch(err => log(this.app, 'WARN', 'YoLinkAdapter.rssi', `Persist RSSI failed for ${node_id}: ${err.message}`));
    }

    /**
     * Keep the hub that last heard a device (see _LAST_GATEWAY).
     * Fire-and-forget, like _persistWifiRssi: a failed write only leaves the
     * device under "hub unknown" on the map after the next restart.
     */
    _persistGateway(node_id, gateway_id) {
        this._LAST_GATEWAY.set(node_id, gateway_id);
        const node_cid = buildId(this.Fabric.fabric_cid, node_id);
        Node.setLastGateway(this.app.Database, node_cid, gateway_id)
            .catch(err => log(this.app, 'WARN', 'YoLinkAdapter.gateway', `Persist hub failed for ${node_id}: ${err.message}`));
    }

    /** Fetch a device's live raw state blob via {Type}.getState. */
    async _readRawState(node_id, timeoutMs = YoLinkAdapter.REQUEST_TIMEOUT_MS) {
        const Device = this._DEVICES.get(node_id);
        if (!Device) throw new Error(`unknown device ${node_id}`);
        const raw = await this._api(`${Device.type}.getState`, {
            targetDevice: Device.deviceId,
            token:        Device.token,
        }, timeoutMs);
        this._noteHubUplink(Device, raw);
        return raw;
    }

    /** Build the clean node-info object SyncService consumes. */
    // ★ The vendor deviceId IS this unit's identity and is stable across a
    // factory reset — it is also the node_id, which is why a YoLink node never
    // moves and has nothing to remap. YoLink exposes no radio address, so
    // hardware_id is left at its null default rather than invented from a value
    // that already answers a different question.
    _buildNodeInfo(device) {
        return this.nodeInfo({
            node_id:       device.deviceId,            // opaque string id
            vendor_name:   'YoLink',
            product_name:  device.name || device.type,
            product_id:    device.modelName || device.type,
            serial_number: device.deviceId,
            unique_id:     device.deviceId,
        });
    }

    /** POST a BDDP request to the YoLink API and return the BUDP data block. */
    async _api(method, body = {}, timeoutMs = YoLinkAdapter.REQUEST_TIMEOUT_MS) {
        const payload = { time: Date.now(), method, ...body };
        const res = await this._fetchJson(this._apiUrl, {
            method:  'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization:  `Bearer ${this._token}`,
            },
            body: JSON.stringify(payload),
        }, timeoutMs);

        if (res?.code !== '000000') {
            throw new Error(`YoLink ${method} failed: ${res?.code ?? '?'} ${res?.desc ?? ''}`.trim());
        }
        return res.data;
    }

    /** fetch() with a timeout, returning parsed JSON. */
    async _fetchJson(url, options, timeoutMs = YoLinkAdapter.REQUEST_TIMEOUT_MS) {
        const ctrl = new AbortController();
        const t    = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await fetch(url, { ...options, signal: ctrl.signal });
            return await res.json();
        } catch (err) {
            // undici's message is a bare "fetch failed" whatever went wrong; the
            // reason lives only in `cause`, which no log line prints. Name it in
            // the message, so the log and the failure notice say WHY.
            const codes = [...new Set(YoLinkAdapter._networkCodes(err).filter(Boolean))];
            if (codes.length) err.message = `${err.message} (${codes.join(', ')})`;
            throw err;
        } finally {
            clearTimeout(t);
        }
    }
}
