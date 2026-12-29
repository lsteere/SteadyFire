// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// YOLINK PROTOCOL ADAPTER
// ============================================================================
// All YoLink-specific logic lives in protocol/yolink/ (the analogue of
// protocol/matter/). This file is the adapter; it uses three others:
//   YoLinkCatalog.js  what each device TYPE is — the declarative definitions
//                     and every rule that reads them
//   YoLinkCloud.js    the HTTPS client — token, API calls, command retries,
//                     the brightness send queue
//   YoLinkCertificate.js  the client certificate the MQTT connection needs
//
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
//     The adapter SYNTHESIZES that tree from the device type using DECLARATIVE
//     definitions (server/data/yolink/types/<Type>.json, read by YoLinkCatalog
//     at connect()), emitting the SAME canonical cluster ids + raw value shapes
//     as Matter so the domain + client layers treat YoLink and Matter devices
//     identically. New device types are just new definition files.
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
// sync cycle. Raw YoLink objects never leave protocol/yolink/.
// ============================================================================

import mqtt from 'mqtt';
import { ProtocolAdapter } from '../ProtocolAdapter.js';
import { YoLinkCatalog }   from './YoLinkCatalog.js';
import { YoLinkCloud }     from './YoLinkCloud.js';
import { YoLinkCertificate } from './YoLinkCertificate.js';
import { playCount }       from '../../../../shared/Audio.js';
import { log, isDebug }             from '../../../../shared/Utils.js';
import { buildId, parseId } from '../../../../shared/cid.js';
import { Fabric }          from '../../domain/Fabric.js';
import { Node }            from '../../domain/Node.js';

// Report fields left out of the log, whichever device sends them.
const _SECRET_FIELD = /pass|pwd|pin(code)?$|code$|token|secret|credential/i;

export class YoLinkAdapter extends ProtocolAdapter {
    // The switch on the YoLink settings page. OFF unless switched on. The
    // account secret is a separate question: switched on without one, the
    // adapter is simply not started (startRefusal).
    static PROTOCOL       = 'YoLink';
    static CONFIG_SECTION = 'yolink';
    static isSwitchedOn(config) {
        return !!config?.yolink?.enabled;
    }

    // ★ The secret is checked at start, and a missing one skips the adapter
    // instead of ending the process. `enabled` is left exactly as the user
    // stored it — self-healing it to false would silently rewrite their
    // setting, and the moment they add the secret this starts working.
    static startRefusal(config) {
        if (config?.yolink?.uac_secret) return null;
        return 'YoLink is enabled but YOLINK_UAC_SECRET is not set — adapter not started. '
             + 'Enter the account secret in YoLink settings to activate it.';
    }

    // The MQTT connection carries the account's access token, so it is encrypted
    // or not made at all: there is no unencrypted fallback.
    static MQTT_URL_DEFAULT = 'mqtts://api.yosmart.com:8883';
    // What config.example.json shipped until 0.12.1, so what every older install
    // has saved without anyone choosing it. Dropped from config.json at boot.
    static _MQTT_URL_RETIRED = 'mqtt://api.yosmart.com:8003';

    static _mqttUrlEncrypted(url) {
        return /^mqtts:\/\//i.test(String(url ?? '').trim() || YoLinkAdapter.MQTT_URL_DEFAULT);
    }

    static saveRefusal(config) {
        if (YoLinkAdapter._mqttUrlEncrypted(config?.yolink?.mqtt_url)) return null;
        return 'The YoLink MQTT URL must start with mqtts://, so the connection is encrypted. '
             + 'Leave it blank to use YoLink\'s own.';
    }

    // ★ Removed, not rewritten: blank means this release's default, and to an
    // older release it means ITS default — so a rollback still connects.
    static upgradeConfig(config) {
        if (config?.yolink?.mqtt_url !== YoLinkAdapter._MQTT_URL_RETIRED) return false;
        delete config.yolink.mqtt_url;
        return true;
    }

    static PING_TIMEOUT_MS         = 8_000;
    // RECONNECT_DELAY_MS is inherited from ProtocolAdapter, which also owns the
    // retry loop. Reused below as mqtt.js's own reconnectPeriod so the broker
    // leg and the auth leg back off at the same cadence.
    // How long a proof-of-life re-sync suppresses further ones for the same
    // device. A device that wakes up can push a burst of reports before the
    // re-sync finishes and clears its offline status — without this, each one
    // would queue another sync (see _restoreIfOffline).
    static RESTORE_DEBOUNCE_MS     = 30_000;

    // ⚠ AN ESTIMATE, NOT A MEASUREMENT. A SpeakerHub cannot report whether it is
    // sounding and has no documented stop, so how long it sounds is inferred
    // from what we told it to do: plays x this. YoLink documents no tone length,
    // so this is a deliberate over-estimate — the state reading "sounding" a
    // moment too long is a small lie, while one that clears early says the house
    // is quiet while it is still shrieking. Replace it the moment the hub's own
    // MQTT reports show what it actually does when it plays.
    static SPEAKER_TONE_MS         = 5_000;

    constructor(app, config = {}) {
        super();
        this.app      = app;
        this.protocol = YoLinkAdapter.PROTOCOL;

        this._mqttUrl = String(config.mqtt_url ?? '').trim() || YoLinkAdapter.MQTT_URL_DEFAULT;

        this._Catalog = new YoLinkCatalog(app, this.protocol);
        this._Cloud   = new YoLinkCloud(app, {
            uac_id:     config.uac_id,
            uac_secret: config.uac_secret,
            api_url:    config.api_url,
            token_url:  config.token_url,
            isStopped:        () => !!this._disconnecting,
            nodeCidOf:        (deviceId) => (this.Fabric ? buildId(this.Fabric.fabric_cid, deviceId) : deviceId),
            // The MQTT username IS the access token, so a new token means a
            // new MQTT session.
            onTokenRefreshed: () => this._connectMqtt(),
            onCommandReply:   (Device, command, result) => this._emitEcho(Device, command, result),
        });
        this._Certificate = new YoLinkCertificate(app, this._Cloud, config);

        this._onConnected = config.onConnected || null;

        this.Fabric = null;           // populated by connect()
        this._homeId = null;          // YoLink home id == fabric_id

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

        // node_id -> why its last ping failed (see pingFailure).
        this._PING_FAILURES = new Map();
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

        // Both before anything is sent: the retry loop comes back every few
        // seconds, and neither clears in one.
        this._requireEncryptedUrl();
        this._Certificate.throwIfHeld();

        await this._Catalog.load();
        await this._Cloud.authenticate();

        const general = await this._Cloud.api('Home.getGeneralInfo');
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
        this._Cloud.stop();   // no more token refreshes; the token is forgotten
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
    }

    isConnected() {
        return !!(this._Cloud.token && this._mqtt?.connected);
    }

    // The link, and why it is down when the reason is one a person can act on.
    // Gaps show as monitor.gap_<code>.
    async health() {
        const gaps = [];
        if (!YoLinkAdapter._mqttUrlEncrypted(this._mqttUrl)) gaps.push('yolink_mqtt_unencrypted');
        else if (this._Certificate.refused)                  gaps.push('yolink_certificate_refused');
        return { reachable: this.isConnected(), gaps, ble_in_use: false };
    }

    _requireEncryptedUrl() {
        const refusal = YoLinkAdapter.saveRefusal({ yolink: { mqtt_url: this._mqttUrl } });
        if (refusal) throw new Error(refusal);
    }

    // ========================================================================
    // MQTT (asynchronous device reports)
    // ========================================================================

    async _connectMqtt() {
        // Before the existing session is torn down, so a certificate YoLink
        // will not give us cannot cost a session that is still working.
        this._requireEncryptedUrl();
        const Tls_ = await this._Certificate.tlsOptions();
        if (this._disconnecting) throw new Error('YoLink is being stopped');

        // Replace any existing session (e.g. on token refresh).
        if (this._mqtt) {
            await new Promise(resolve => this._mqtt.end(true, {}, resolve));
            this._mqtt = null;
        }

        const topic = `yl-home/${this._homeId}/+/report`;

        await new Promise((resolve, reject) => {
            const client = mqtt.connect(this._mqttUrl, {
                username:        this._Cloud.token,   // YoLink uses the access token as the username
                password:        '',
                reconnectPeriod: YoLinkAdapter.RECONNECT_DELAY_MS,
                connectTimeout:  YoLinkCloud.REQUEST_TIMEOUT_MS,
                clean:           true,
                ...Tls_,
                rejectUnauthorized: true,   // only YoLink's own server is given the token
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
            // ★ A throw here is an uncaught exception, which ends the server.
            client.on('message', (t, payload) => {
                try {
                    this._handleMqttMessage(t, payload);
                } catch (err) {
                    log(this.app, 'ERROR', 'YoLinkAdapter.mqtt', `Could not read a report on ${t}`, err);
                }
            });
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
        if (msg === null || typeof msg !== 'object') {
            log(this.app, 'WARN', 'YoLinkAdapter.mqtt', `Not a report on ${topic}`);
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

        // As sent, before anything reads it: nothing else says what a device
        // really reports. A lock's codes are not for a log.
        if (isDebug()) {
            log(this.app, 'DEBUG', 'YoLinkAdapter.mqtt',
                `${buildId(this.Fabric.fabric_cid, deviceId)} sent ${msg.event ?? 'a report'}: ` +
                JSON.stringify(msg.data ?? null, (key, value) => (_SECRET_FIELD.test(key) ? '(hidden)' : value)));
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
    // STATE AND EVENTS (a report or a command reply -> canonical events)
    // ========================================================================

    /**
     * Translate a YoLink state blob — from an MQTT report OR a setState reply —
     * into canonical attribute_updated events and refresh the sync cache.
     * Shared so an actuator command's own response can satisfy the write
     * confirmation without waiting on a (possibly delayed) MQTT report.
     */
    _emitState(deviceId, data) {
        const Device = this._DEVICES.get(deviceId);
        if (!Device || !this._Catalog.has(Device.type) || data == null) return;

        // Keep the sync cache fresh so a follow-up read sees current state.
        this._SYNC_CACHE.set(deviceId, data);

        const gateway_id = data.loraInfo?.gatewayId;
        if (gateway_id && this._LAST_GATEWAY.get(deviceId) !== gateway_id) {
            this._persistGateway(deviceId, gateway_id);
        }

        // A report updates every synthesized endpoint of the device.
        for (const ep of this._Catalog.endpoints(Device.type)) {
            for (const attr of this._Catalog.extract(Device.type, ep.endpoint_id, data)) {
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
     * A command YoLink accepted (YoLinkCloud's onCommandReply): emit the state
     * it echoed, so the write confirmation resolves from the command's own
     * response instead of waiting on an MQTT report. A reply that carries no
     * state falls back to the commanded state (optimistic), so a device that
     * doesn't echo still resolves the write confirmation. (A stateless cluster —
     * the garage opener — has no state to echo and nothing waiting on one.)
     */
    _emitEcho(Device, command, result) {
        const echo = (result?.state !== undefined) ? result
                   : (command.echo ?? (command.params?.state !== undefined ? command.params : null));
        if (echo) this._emitState(Device.deviceId, echo);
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
        if (!Device || !this._Catalog.has(Device.type) || data == null) return;

        for (const ep of this._Catalog.endpoints(Device.type)) {
            for (const Decl_ of ep.events ?? []) {
                const raw = this._Catalog.resolveField(data, Decl_.source_field);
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

                const Emissions_ = this._Catalog.buildEvents(Decl_, raw, data);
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

    // ========================================================================
    // NETWORK MAP
    // ========================================================================

    // Every YoLink device talks to its hub over LoRa, with YoLink's own
    // protocol on top. LoRa carries much further than Wi-Fi — down to about
    // -110 dBm — so its readings are judged on their own bands.
    get signal_radio() {
        return 'LoRa';
    }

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
            links.push({ from: hub, to: Row.device_cid, kind: 'lora', radio: this.signal_radio, rssi, measured: rssi != null });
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
        const list    = await this._Cloud.api('Home.getDeviceList');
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
            if (!this._Catalog.has(d.type)) {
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
            //
            // ★ A read that worked is also the liveness check (`answered`): it
            // is the same getState a ping sends. Asking every device again
            // seconds later doubled a start to ~51 requests for 24 devices, and
            // two starts in five minutes ran into YoLink's request limit — the
            // last two devices in the list were called offline (prd, 2026-12).
            let answered = false;
            try {
                this._SYNC_CACHE.set(d.deviceId, await this._readRawState(d.deviceId));
                answered = true;
            } catch (err) {
                log(this.app, 'WARN', 'YoLinkAdapter.getNodeList',
                    `Initial state read failed for ${d.deviceId} (${d.type}): ${err.message}`);
                this._SYNC_CACHE.set(d.deviceId, {});
            }
            node_list.push(this._buildNodeInfo(d, answered));
        }
        return node_list;
    }

    async getNodeInfo(node_id) {
        const list   = await this._Cloud.api('Home.getDeviceList');
        const device = (list?.devices ?? []).find(d => d.deviceId === node_id);
        if (!device || !this._Catalog.has(device.type)) return null;

        this._DEVICES.set(device.deviceId, {
            deviceId: device.deviceId, token: device.token, type: device.type, name: device.name,
        });
        this._SYNC_CACHE.set(device.deviceId, await this._readRawState(device.deviceId));
        return this._buildNodeInfo(device, true);
    }

    async getEndpointList(node_id) {
        const Device = this._DEVICES.get(node_id);
        if (!Device) {
            log(this.app, 'WARN', 'YoLinkAdapter.getEndpointList', `Device ${node_id} not in sync cache`);
            return [];
        }
        return this._Catalog.endpoints(Device.type).map(ep => ({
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
        const Ep_ = this._Catalog.endpoint(Device.type, endpoint_id);
        if (!Ep_) return [];

        // Group THIS endpoint's extracted attribute tuples by cluster into the
        // cluster-info shape SyncService expects (attributes: Map<attr_id, value>).
        const byCluster = new Map();
        for (const attr of this._backfillRssi(node_id, this._Catalog.extract(Device.type, endpoint_id, state))) {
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
        for (const Decl_ of Ep_.events ?? []) {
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
        for (const cluster_id of Ep_.stateless ?? []) {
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

    async sendClusterCommand(cluster_cid, command_name, value = null) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);   // node_id is the deviceId string
        const Device = this._DEVICES.get(node_id);
        if (!Device) throw new Error(`YoLink: unknown device ${node_id}`);

        const command = this._Catalog.commandFor(Device.type, cluster_id, command_name, value);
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
            return { delivery: this._Cloud.queueLevel(Device, command) };
        }

        const result = await this._Cloud.sendCommand(Device, command);

        // An annunciator's OnOff is inferred from what we just told it to do —
        // started here, ended by a timer, because the device reports neither.
        // Only after the send resolves: a command that failed made no noise, and
        // a service that claims to be sounding when nothing is would be the one
        // lie this whole design exists to avoid.
        if (cluster_id === YoLinkCatalog.ONOFF_CLUSTER_ID
            && (command_name === 'On' || command_name === 'Play')
            && this._Catalog.isAnnunciator(Device.type, endpoint_id)) {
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
        const key = `${deviceId}.${endpoint_id}.${YoLinkCatalog.ONOFF_CLUSTER_ID}.${YoLinkCatalog.ONOFF_ATTRIBUTE_ID}`;
        if (this._LAST_VALUES.get(key) === sounding) return;
        this._LAST_VALUES.set(key, sounding);

        this.dispatchEvent({
            event:     'attribute_updated',
            event_cid: buildId(this.Fabric.fabric_cid, deviceId, endpoint_id,
                               YoLinkCatalog.ONOFF_CLUSTER_ID, YoLinkCatalog.ONOFF_ATTRIBUTE_ID, sounding),
        });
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
        return this._Catalog.isStateless(this._DEVICES.get(node_id)?.type, endpoint_id, cluster_id);
    }

    async pingNode(node_id) {
        try {
            await this._readRawState(node_id, YoLinkAdapter.PING_TIMEOUT_MS);
            this._PING_FAILURES.delete(node_id);
            return true;
        } catch (err) {
            // Deliberately silent — see the pingNode contract in
            // ProtocolAdapter: only the caller knows whether a failure is news.
            this._PING_FAILURES.set(node_id, err.message);
            return YoLinkCloud.isLimit(err) ? null : false;
        }
    }

    pingFailure(node_id) {
        return this._PING_FAILURES.get(node_id) ?? null;
    }

    // ========================================================================
    // YOLINK INTERNALS
    // ========================================================================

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
    async _readRawState(node_id, timeoutMs) {
        const Device = this._DEVICES.get(node_id);
        if (!Device) throw new Error(`unknown device ${node_id}`);
        const raw = await this._Cloud.api(`${Device.type}.getState`, {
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
    _buildNodeInfo(device, answered) {
        return this.nodeInfo({
            answered,
            node_id:       device.deviceId,            // opaque string id
            vendor_name:   'YoLink',
            product_name:  device.name || device.type,
            product_id:    device.modelName || device.type,
            serial_number: device.deviceId,
            unique_id:     device.deviceId,
        });
    }

}
