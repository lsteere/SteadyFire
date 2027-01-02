// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// PROTOCOL ADAPTER - Base Class
// ============================================================================
// Defines the interface contract every protocol adapter must implement.
//
// Domain objects (Fabric, Node, Endpoint) call these methods during the sync
// hierarchy walk. The key invariant: raw protocol wire objects never leave an
// adapter. Only clean, protocol-agnostic data objects cross the boundary.
//
// Implementing a new protocol (Zigbee, Z-Wave, etc.):
//   1. Create a new adapter class that extends ProtocolAdapter
//   2. Implement every method below
//   3. Register the adapter on AutoServer (e.g. this.zigbee = new Zigbee(...))
//   4. Assign it to the fabric_cid prefix so event routing works automatically
//
// Sync interface -- called by SyncService during hierarchy sync:
//   getNodeList()                    full sync: fetches all nodes, primes cache
//   getNodeInfo(node_id)             incremental sync: fetches one node, primes cache
//   getEndpointList(node_id)         reads from sync cache
//   getClusterList(node_id, ep_id)   reads from sync cache
//
// Calling getNodeList() OR getNodeInfo() before getEndpointList/getClusterList
// is mandatory — they populate the internal cache. The cache is an
// implementation detail of the concrete adapter.
//
// Runtime interface -- called during normal operation:
//   sendClusterCommand(cluster_cid, command_name, value)
//   reportedUnit(cluster_cid, attribute_id)   the unit this device reports in
//   isStateless(cluster_cid)                  takes commands, reports no state
//   listsProperty(cluster_id, attribute_id)   shown on the device's Properties page
//   signal_radio                              the band table a node's own RSSI reads on
//
// Pairing interface -- adding and removing a node from the fabric:
//   commissionDiscovered(protocol_ref, opts, Hooks_)   pair a discovered device
//   can_pair_with_code                         does it pair a device from a setup code at all
//   acceptsSetupCode(setup_code)               is this code one of ours
//   requireReadableCode(setup_code)            throws when a digit of it is wrong
//   commissionWithCode(setup_code, Hooks_)     pair the device a code names
//   can_remove_node / removeNode(node_id)      unpair, IF this protocol owns pairing
//   lists_every_node                           is a node left out of getNodeList() gone for good
//
// Firmware interface -- the DEVICE's own firmware, IF this protocol updates it:
//   can_update_firmware                        does this protocol update firmware
//   getFirmware(node_id)                       local: installed version + progress
//   checkFirmwareUpdate(node_id)               network: is something newer out
//   applyFirmwareUpdate(node_id, version)      start the transfer
//
// Sharing interface -- another app controlling the same device, IF this protocol allows it:
//   can_share_node                             can a device be shared from here
//   getSharing(node_id)                        which apps have it, how many it holds, a code still open
//   shareNode(node_id)                         a one-time code another app adds it with
//   stopSharing(node_id)                       close that code before it runs out
//   removeNodeFromApp(node_id, app_id)         take the device out of another app
//
// Mesh interface -- the radio network's own map, IF this protocol has one:
//   can_map_mesh                               can this protocol draw its mesh
//   getMeshTopology()                          devices, links, signal per link
//   hasMeshRadio()                             has this server a radio to map it with
//   isMeshNode(node_cid)                       is this node on that mesh
//   repeaterRole(node_cid)                     does it relay for the mesh
//
// Network interface -- choosing the radio network, IF this protocol runs one:
//   can_choose_network                         can this server choose its network
//   network_technology                         that network's name for a person ('Thread')
//   selectedNetwork()                          the one chosen (sync, held)
//   networkOf(node_id)                         which network a node is on
//   getNetworks()                              every network seen, and who is where
//   getNetworkCredentials()                    our own network's, to share
//   chooseNetwork(choice)                      make a network this server's
//   moveNodeNetwork(node_id)                   move one device onto it
//   switchBorderRouter()                       move our own radio onto it, last
//   startNetwork(name)                         our own radio, running none: start one
//   getRadios() / setRadio(choice)             which radio our own border router drives
//   installBorderRouter(actor)                 install one here, where none is; update ours
//   can_onboard_wifi / wifiCredentials()       the Wi-Fi a new device is handed, IF any
//   setWifiCredentials(ssid, password)
//   onboarding_networks                        the networks a new device can join, and which are set up
//
// Bluetooth interface -- IF this protocol pairs over the host's radio:
//   pairs_over_bluetooth                       does it use the radio at all
//   bluetoothAdapterInUse()                    the hci number it uses now
//   prepareBluetoothAdapter(hci_id)            use this one from the next start on
//
// Host interface:
//   sudoCommands()                             root commands it runs (the sudoers rule)
//   libraryVersion()                           the protocol library's version, for a person
//
// Lifecycle interface:
//   static startRefusal(config)                switched on, but cannot start: why
//   static saveRefusal(config)                 settings that may not be saved: why
//   static upgradeConfig(config)               drop settings a release retired
//   connect() / disconnect() / isConnected()
//
// Health interface -- this protocol's rows on the System Monitor:
//   health()                                   its own row: reachable + gaps
//   borderRouterHealth()                       the border router its mesh runs on
//
// Connection recovery — concrete here, NOT reimplemented per protocol:
//   connectWithRetry()   what startup calls; retries until the link comes up
//   _scheduleReconnect() / _cancelReconnect()
//
// All unimplemented methods throw immediately so integration gaps surface at
// startup rather than silently producing wrong results at runtime.
// ============================================================================

import { log }   from '../../../shared/Utils.js';
import { nodeCidOf } from '../../../shared/cid.js';

/**
 * The camelCase spelling of a catalog name ("NewPosition" -> "newPosition").
 * Wire payloads use it; the dictionaries store the PascalCase original.
 * Exported for an adapter's own parts that are not adapters themselves
 * (MatterCommands), so the rule has one copy.
 *
 * @param {string} name
 * @returns {string}
 */
export function camelKey(name) {
    return name.charAt(0).toLowerCase() + name.slice(1);
}

/** How a coalesced send ended — see sendClusterCommand's `delivery`. */
export const DELIVERY = Object.freeze({
    DELIVERED:  'delivered',
    SUPERSEDED: 'superseded',
});

export class ProtocolAdapter {

    // ========================================================================
    // EVENT DISPATCH (concrete — inherited by all adapters)
    // ========================================================================

    /**
     * Route a normalized event to the protocol-agnostic Event handler.
     * Called by every adapter after normalizeEvent() returns a clean object.
     * normalizeEvent() guarantees full translation — no protocol knowledge
     * is needed here or anywhere downstream.
     *
     * Normalized event shapes (discriminated by event field):
     *   attribute_updated: {
     *     event, event_cid, value_category, raw_value,
     *     resolved_value, display_name, attr_def
     *   }
     *   node_added/updated: { event, node_id }
     *   node_removed: { event, node_id, left } — left: true when nobody here
     *     asked for it (the device left by itself), which admins are told about
     *   node_rebooted: { event, node_cid }
     *   unknown: { event, raw }
     *
     * @param {object} Normalized - Clean typed event from normalizeEvent()
     */
    dispatchEvent(Normalized) {
        // Helper: attach a catch so async event handlers can't leak unhandled
        // rejections into the process. Common case: a stray attribute event
        // fires for a node that's mid-removal and the follow-up sendCommand
        // rejects with "peer not initialized".
        const safe = (label, promise) => {
            if (promise && typeof promise.catch === 'function') {
                promise.catch(err => log(this.app, 'ERROR', 'ProtocolAdapter.dispatchEvent',
                    `${label} failed: ${err?.message ?? err}`));
            }
        };

        switch (Normalized.event) {
            case 'attribute_updated':
                // Pass the full normalized object — Event and DeviceService
                // need value_category, raw_value, and attr_def downstream.
                safe('onEndpointAttributeChange',
                    this.app.Event?.onEndpointAttributeChange(Normalized.event_cid));
                break;

            case 'node_added':
            case 'node_updated':
            case 'node_removed':
                safe('onNodeChange',
                    this.app.Event?.onNodeChange(
                        Normalized.event,
                        this.protocol,
                        Normalized.node_id,
                        { left: Normalized.left === true }
                    ));
                break;

            case 'node_rebooted':
                // The device restarted, so its first measurements may be
                // placeholders (Event.onNodeRebooted). Telling a restart apart
                // is the adapter's job; an adapter that cannot never sends this.
                this.app.Event?.onNodeRebooted(Normalized.node_cid);
                break;

            case 'node_event':
                // One-shot cluster events — a thing the device DID, as opposed to
                // a value it now holds. The adapter has already named the event
                // and its fields from the catalog; routing is protocol-blind
                // from here.
                safe('onClusterEvent', this.app.Event?.onClusterEvent(Normalized));
                break;

            default:
                log(this.app, 'WARN', "ProtocolAdapter.dispatchEvent",
                    `Unhandled event: ${Normalized.event}`
                );
        }
    }

    /** The camelCase spelling of a catalog name — see camelKey. */
    _camelKey(name) {
        return camelKey(name);
    }

    /**
     * Name a cluster event and its payload from the catalog — the shape
     * `dispatchEvent`'s node_event case carries and `Event.onClusterEvent`
     * consumes. Concrete here because it reads nothing but the dictionaries: a
     * lock's LockOperation and a fob's InitialPress are resolved by the same
     * three lookups, and the one place they happen is this one.
     *
     * `data` is keyed by field name in EITHER spelling — the catalog's
     * ("NewPosition") or the camelCase a wire payload uses ("newPosition") —
     * because an adapter that synthesizes a payload has no reason to adopt
     * another protocol's casing to be understood here.
     *
     * @param {number} cluster_id
     * @param {number} event_id
     * @param {object} data - payload keyed by field name
     * @returns {{event_name: string|null, fields: object[]}}
     */
    _resolveEventPayload(cluster_id, event_id, data) {
        const Dict   = this.app.Dictionaries;
        const Event_ = Dict?.CLUSTER_EVENT_DICT?.[this.protocol]?.[cluster_id]?.[event_id];
        const Fields = Dict?.CLUSTER_EVENT_FIELD_DICT?.[this.protocol]?.[cluster_id]?.[event_id] ?? {};
        const Values = Dict?.CLUSTER_TYPE_VALUE_DICT?.[this.protocol]?.[cluster_id] ?? {};

        const fields = [];
        // Declared order, not payload order: field_id IS the spec's ordering, and
        // it is what makes two devices' rows of the same event line up.
        for (const field_id of Object.keys(Fields).sort((a, b) => a - b)) {
            const Field_ = Fields[field_id];
            const Data_  = data ?? {};
            const key    = (Field_.name in Data_) ? Field_.name : this._camelKey(Field_.name);
            if (!(key in Data_)) continue;   // optional field the device omitted

            const value = Data_[key];
            // ⚠ ONLY A SCALAR GETS A NAME. A dictionary lookup coerces its key to
            // a string, so a LIST field like NetworkFaultChange's `[1]` would
            // silently resolve as if it were the scalar 1 — right by accident for
            // one element, and quietly nameless for two. Struct fields (a lock's
            // CredentialStruct) have no enum row at all. Both keep their raw
            // value and simply go undisplayed, which is honest; guessing at a
            // name for a shape the catalog does not describe is not.
            const scalar  = typeof value === 'number' || typeof value === 'string';
            const display = scalar ? (Values?.[Field_.type]?.[value]?.name ?? null) : null;
            // field_id travels with the field, because it is how a watch source
            // addresses one: names in this catalog are not stable enough to key
            // on (`FrontEsceutcheonRemoved`), and the array index is not the id —
            // an optional field the device omitted is skipped above.
            fields.push({ field_id: Number(field_id), name: Field_.name, type: Field_.type, value, display });
        }

        return { event_name: Event_?.name ?? null, fields };
    }

    // ========================================================================
    // TELEMETRY POLLING (concrete — no-op default)
    // ========================================================================

    /**
     * Sample "pull-only" telemetry — sensed values the device exposes on read
     * but never pushes as attribute reports (e.g. Matter Wi-Fi RSSI). Called on
     * an interval by App.TelemetryPoller. The event-driven telemetry logger only
     * captures pushed changes, so these values need active sampling to build a
     * time series.
     *
     * Implementations read each value live and route it through
     * App.Event.onEndpointAttributeChange() — exactly like a device push — so all
     * downstream handling (state refresh, telemetry write, watch evaluation)
     * is reused, not duplicated.
     *
     * Default is a no-op: protocols that stream every reading (e.g. YoLink, whose
     * MQTT reports already carry signal) have nothing to poll.
     *
     * @returns {Promise<string[]>} node_cids that returned a reading this pass
     */
    async pollTelemetry() {
        return [];
    }

    // ========================================================================
    // DEBUG LOGGING (concrete — no-op default)
    // ========================================================================

    /**
     * Follow the app's debug switch (`isDebug()`), now. Called whenever the
     * logging setting is saved, so a protocol library with its own log level
     * turns its detail on and off with ours rather than needing a restart.
     *
     * Default is a no-op: a protocol that logs only through `log()` is already
     * gated by the switch.
     */
    applyDebug() {}

    // ========================================================================
    // COMMISSIONABLE DISCOVERY (concrete — no-op default)
    // ========================================================================

    /**
     * OPTIONAL capability — a protocol that can see devices which are in range
     * but not yet paired (advertising themselves as commissionable) overrides
     * this. Returning [] means "this protocol has no notion of an unpaired
     * device in range", which is a valid, COMPLETE implementation.
     *
     * This is the one interface method that deliberately does NOT throw. The
     * throwing convention elsewhere exists so a protocol that forgets a
     * mandatory sync/runtime method fails loudly at integration time. Discovery
     * is genuinely optional per protocol, so the absence of an override is
     * correctness, not a gap — hence a no-op default rather than a throw.
     *
     * App.Discovery polls this across every enabled adapter and merges the
     * results. Raw protocol wire objects must never leave the adapter: return
     * the protocol-agnostic Discovered_Device shape, hiding any protocol-only
     * fields (e.g. a Matter long discriminator) inside the opaque protocol_ref.
     *
     * @returns {Promise<object[]>} Array of Discovered_Device POJOs:
     *   {
     *     discovery_id, protocol, display_name, vendor_name, product_id,
     *     type_name, is_open_window, pairing_instruction, pairing_hint,
     *     protocol_ref
     *   }
     */
    async discoverCommissionable() {
        return [];
    }

    /**
     * What a phone's helper app listens for to hear this protocol's waiting
     * devices: the Bluetooth services whose data says so. Default: nothing.
     *
     * @returns {string[]} full ids, lower case
     */
    phoneAdvertServices() {
        return [];
    }

    /**
     * Read an advertisement a phone's helper app reported. Not to be trusted.
     *
     * @param {object} Advert_ RELAY_EVENTS.ADVERT's data
     * @returns {Promise<?object>} a Discovered_Device, with `is_named` — is its
     *          name its own? — and `label_tail`, what tells it from another of its
     *          name; or null when it is not one of ours
     */
    async readPhoneAdvert(Advert_) {
        return null;
    }

    /**
     * Read what a person has typed so far for a device this adapter discovered.
     * Says only whether it COULD be right: the device decides.
     *
     * @param {object} protocol_ref
     * @param {string} text
     * @returns {{state: 'partial'|'invalid'|'other_device'|'valid', Secret_: ?object}}
     *          Secret_: { setup_code } or { setup_pin_code }, for App.Pairing.prepare
     */
    readDeviceCode(protocol_ref, text) {
        return { state: 'invalid', Secret_: null };
    }

    /** Could this setup code be for a device this adapter discovered (its protocol_ref)? */
    isCodeForDiscovered(protocol_ref, setup_code) {
        return false;
    }

    /** A setup code as a person would type it, or null: a QR code is not something to type. */
    typedCodeOf(setup_code) {
        return null;
    }

    /**
     * Pair a device this adapter surfaced via discoverCommissionable(). Unlike
     * the browse above, this is a mandatory-IF-you-discover action: an adapter
     * that returns anything from discoverCommissionable() MUST implement this so
     * App.Discovery can complete the add. It therefore throws by default (a real
     * integration gap), rather than no-op'ing like the browse.
     *
     * `protocol_ref` is the adapter's own opaque blob from the Discovered_Device
     * — the adapter alone knows how to interpret it. `opts` carries the user's
     * secret (e.g. { passcode }); discovery only adds targeting, never the code.
     *
     * `Hooks_` comes from App.Pairing, which every pairing runs through:
     * `signal` is aborted when a person presses Stop, and an adapter that can
     * stop a pairing still searching rejects with `signal.reason`;
     * `onSuperseded()` is called when a newer request for the same device takes
     * this one's place, so Home does not list one pairing twice; `onStage()` is
     * told how far it has got (PAIRING_STAGE). An adapter that ignores them
     * still works — Stop then waits for the pairing's own end.
     *
     * @param {object} protocol_ref  opaque, adapter-defined
     * @param {object} opts          { passcode, ... }
     * @param {object} [Hooks_]      { signal?: AbortSignal, onSuperseded?: Function, onStage?: Function }
     * @returns {Promise<object>} commissioning result ({ node_id, ... }). Throws
     *   ERRORS.COMMISSION_UNFINISHED when the pairing ran
     *   past COMMISSION_TIMEOUT_MS without an answer — it may still arrive later
     *   as an ordinary node_added.
     */
    async commissionDiscovered(protocol_ref, opts, Hooks_) {
        throw new Error(`${this.constructor.name}.commissionDiscovered() not implemented`);
    }

    /**
     * Is this a setup code this protocol pairs with — by its FORM, before
     * anything is decoded? Asked of every adapter by pairing.withCode, which
     * hands the code to the one that says yes, so the client never has to name
     * a protocol to pair a device from its label. Cheap and local: it must
     * answer while the protocol is still connecting.
     *
     * @param {string} setup_code
     * @returns {boolean}
     */
    acceptsSetupCode(setup_code) {
        return false;
    }

    /**
     * Refuse a code that has the right form but cannot be read (a wrong digit),
     * in this protocol's words. Passes one it cannot judge while it is still
     * connecting: pairing refuses that itself.
     *
     * @param {string} setup_code
     */
    requireReadableCode(setup_code) {}

    /**
     * Does this protocol pair a device from a setup code at all? The app offers
     * Add Device only while one that is on does: a code is the only way it adds
     * one. A vendor-cloud protocol's devices arrive from the vendor's account.
     * Default false — overridden to true with acceptsSetupCode().
     *
     * @returns {boolean}
     */
    get can_pair_with_code() {
        return false;
    }

    /**
     * Pair the device a setup code names. The code proves ownership of the
     * device and is never logged. Hooks_ comes from App.Pairing.
     *
     * `Hooks_.relay`, when present, is a phone's helper app lending its
     * Bluetooth for this pairing (App.BluetoothRelay; design/
     * Bluetooth_Helper_Design.md), reached through `relay.request`. Only an
     * adapter with phoneAdvertServices is handed one. commissionDiscovered
     * takes one the same way.
     *
     * Mandatory-IF-you-declare-it (acceptsSetupCode).
     *
     * @param {string} setup_code
     * @param {object} Hooks_
     * @returns {Promise<{node_id: number}>}
     */
    async commissionWithCode(setup_code, Hooks_) {
        throw new Error(`${this.constructor.name}.commissionWithCode() not implemented`);
    }

    /**
     * Whether this protocol owns pairing, and can therefore unpair a node on
     * request. Default false — overridden to true by an adapter that implements
     * removeNode() below.
     *
     * ★ This flag exists because "can't unpair" is a real, permanent property of
     * some protocols, not an integration gap. Matter owns its fabric, so it can
     * remove a node. A vendor-cloud protocol does not: YoLink's pairing lives in
     * the user's YoLink account, getNodeList() rebuilds the registry from that
     * account on every sync, and nothing this server does can change it.
     *
     * Callers MUST check this before calling removeNode(), the same way they
     * already check that an adapter exists at all. Without it the check has to
     * be `typeof adapter.removeNode === 'function'`, which was exactly the bug:
     * removeNode() lived only on Matter, so deleting a YoLink device threw
     * "adapter.removeNode is not a function" out of the command handler and
     * surfaced to the user as INTERNAL_ERROR — a message that describes our
     * object graph rather than their device.
     *
     * @returns {boolean}
     */
    get can_remove_node() {
        return false;
    }

    /**
     * Is a node that getNodeList() leaves out gone for good?
     *
     * Default false: a list read over a network can come back short, so a node
     * missing from it is only marked offline. True only where the list cannot
     * be wrong — this server's own speakers, listed from its own config — and
     * there the sync removes the node.
     *
     * @returns {boolean}
     */
    get lists_every_node() {
        return false;
    }

    /**
     * Does this protocol reach its devices over IPv6 on the LAN?
     *
     * Read by the health monitor, which reports the LAN interface losing IPv6
     * only when something running here would lose its devices with it. A cloud
     * protocol rides whatever reaches the internet, IPv4 included, so the
     * default is no.
     *
     * @returns {boolean}
     */
    get needs_lan_ipv6() {
        return false;
    }

    /**
     * What this adapter needs from a bootable backup's settle pass
     * (design/Backup_Design.md §3, §4.2), or null for nothing.
     *
     * A backup copies the whole disk while everything runs. Files a running
     * process keeps open can be copied mid-write, so an adapter that holds such
     * state on disk names it here, and how to hold it still for a moment:
     *
     *   { paths:   [absolute paths re-copied while quiesced],
     *     exclude: [file NAMES never to leave on the copy, e.g. lock files],
     *     quiesce: async () => …,   // stop writing
     *     resume:  async () => … }  // start again
     *
     * ★ The caller runs resume() in a finally. A settle pass that fails must
     * never leave a protocol stopped: every other way a backup can fail only
     * means no backup.
     *
     * Paths must belong to the server's own account; the root-side script
     * refuses anything else.
     *
     * @returns {Promise<object|null>}
     */
    async backupSettle() {
        return null;
    }

    /**
     * Unpair a node from this protocol's fabric.
     *
     * Mandatory-IF-you-declare-it: an adapter whose can_remove_node is true MUST
     * implement this. It therefore throws by default (a real integration gap for
     * such an adapter), while an adapter that leaves the flag false is complete
     * without it and callers never reach here.
     *
     * @param {number} node_id
     * @returns {Promise<*>} protocol-defined removal result
     */
    async removeNode(node_id) {
        throw new Error(`${this.constructor.name}.removeNode() not implemented`);
    }

    // ========================================================================
    // FIRMWARE — the DEVICE's own firmware, from its manufacturer
    // ========================================================================
    // Unrelated to this server's update path: that ships US, this ships THEM.
    //
    // Split into three calls because they cost wildly different amounts and a
    // caller that only wants to draw a version number must not pay for a
    // network round-trip:
    //   getFirmware(node_id)        local read — what is installed, and whether
    //                               an update is presently running
    //   checkFirmwareUpdate(...)    goes to the vendor/distribution network;
    //                               swept centrally by App.Firmware, never
    //                               called per-device from a screen
    //   applyFirmwareUpdate(...)    starts the transfer
    // ========================================================================

    /**
     * Whether firmware on this protocol's devices can be updated FROM HERE.
     *
     * Same shape and the same reason as can_remove_node: "this protocol does not
     * update firmware" is a permanent property of some protocols, not a gap we
     * have yet to fill. Matter defines an update path we can drive. YoLink's
     * firmware is pushed by the vendor cloud on its own schedule and nothing
     * this server does can start it.
     *
     * Callers MUST check this before the two methods below, so an adapter that
     * leaves it false never has to implement them.
     *
     * @returns {boolean}
     */
    get can_update_firmware() {
        return false;
    }

    /**
     * What firmware is on this device now, and is an update running?
     *
     * Local and cheap — no device round-trip — because it decides whether a UI
     * surface exists and what it says at rest. An adapter answers from what it
     * already holds; one that cannot say returns nulls rather than guessing.
     *
     * `state` is protocol-neutral and deliberately small, because these are the
     * only distinctions a person acts on: 'idle' (nothing happening), 'checking',
     * 'downloading', 'applying', 'failed'. `progress` is 0-100 or null — null
     * means "running but the device does not say how far", which is a different
     * thing from 0 and must not be drawn as an empty bar.
     *
     * `reported_at` (ISO string or null) is when the device last said anything
     * about an update, or when one was started. A device that stops responding
     * mid-transfer never sends a final state, so `state` alone reads as running
     * forever; App.Firmware.isStalled() judges it from this.
     *
     * `attempt` (number or null) is how many downloads have begun since the
     * update was started — above 1 means the device keeps starting over, which
     * a percentage alone shows as slow progress. Null when not counted.
     *
     * @param {number} node_id
     * @returns {{version:number|null, version_string:string|null,
     *            state:string, progress:number|null, reported_at:string|null,
     *            attempt:number|null}}
     */
    getFirmware(node_id) {
        return { version: null, version_string: null, state: 'idle', progress: null,
                 reported_at: null, attempt: null };
    }

    /**
     * Ask whether a newer firmware exists for this device.
     *
     * EXPENSIVE — reaches the protocol's distribution network (for Matter, the
     * DCL). Called only by App.Firmware's sweep, which runs daily and on an
     * explicit Check Now; never on a page open or a status poll.
     *
     * Returns null for "nothing newer", which is a successful answer. A failure
     * to ASK throws: the two must not collapse, or a network outage reads as
     * "you are up to date" and the device stays unpatched.
     *
     * Mandatory-IF-you-declare-it (can_update_firmware).
     *
     * @param {number} node_id
     * @returns {Promise<{version:number, version_string:string|null,
     *                    release_notes_url:string|null, source:string|null}|null>}
     */
    async checkFirmwareUpdate(node_id) {
        throw new Error(`${this.constructor.name}.checkFirmwareUpdate() not implemented`);
    }

    /**
     * Start updating this device to a stated version.
     *
     * Returns once the transfer has been STARTED, not once it has finished — a
     * firmware download runs for minutes and reboots the device at the end, so
     * there is nothing useful to await. Progress arrives through getFirmware().
     *
     * The target version is passed explicitly rather than implied by "the latest"
     * so that what the user was shown and agreed to is what gets installed, even
     * if a newer image lands between the check and the tap.
     *
     * Mandatory-IF-you-declare-it (can_update_firmware).
     *
     * @param {number} node_id
     * @param {number} version - target version, from checkFirmwareUpdate()
     * @returns {Promise<void>}
     */
    async applyFirmwareUpdate(node_id, version) {
        throw new Error(`${this.constructor.name}.applyFirmwareUpdate() not implemented`);
    }

    // ========================================================================
    // SHARING — the same device in another app as well
    // ========================================================================
    // A person adds a device they already have here to another app (another
    // server, a phone's home app) without resetting it. The other app takes a
    // one-time code; this server's own pairing is untouched.
    //
    // ★ The code is handed to the person who asked and to nobody else: whoever
    // holds it can add the device to an app of their own, and a lock shared
    // that way opens for them. Never logged, stored or broadcast.

    /**
     * Whether a device on this protocol can be shared from here.
     *
     * Same shape as can_remove_node. A cloud protocol (YoLink) shares in its
     * vendor's own app, which this server cannot do for it.
     *
     * @returns {boolean}
     */
    get can_share_node() {
        return false;
    }

    /**
     * Which apps the device is in, how many it can hold, and whether a code
     * this server gave out is still open. Asks the device, so it can be slow.
     *
     * Mandatory-IF-you-declare-it (can_share_node).
     *
     * @param {number} node_id
     * @returns {Promise<{apps: Array<{app_id: string, short_id: string, label: ?string,
     *                    maker: ?string, this_server: boolean}>, max: ?number, open_until: ?string}>}
     *          app_id: names this entry to removeNodeFromApp, and means nothing
     *          else; short_id: a few characters that tell two alike apart;
     *          label: what the app calls itself; maker: who made it; max: null
     *          when the device does not say; open_until: ISO, null when no code
     *          of ours is open
     */
    async getSharing(node_id) {
        throw new Error(`${this.constructor.name}.getSharing() not implemented`);
    }

    /**
     * Open the device to one more app, for a limited time, and return the code
     * that app adds it with. A code given out before is closed first.
     *
     * Mandatory-IF-you-declare-it (can_share_node).
     *
     * @param {number} node_id
     * @returns {Promise<{code: string, expires_at: string}>} the code as a person types it
     * @throws with words worth showing when the device cannot be reached or refuses
     */
    async shareNode(node_id) {
        throw new Error(`${this.constructor.name}.shareNode() not implemented`);
    }

    /**
     * Close a code given out by shareNode before it runs out. A code already
     * used or run out is not an error.
     *
     * Mandatory-IF-you-declare-it (can_share_node).
     *
     * @param {number} node_id
     * @returns {Promise<void>}
     */
    async stopSharing(node_id) {
        throw new Error(`${this.constructor.name}.stopSharing() not implemented`);
    }

    /**
     * Take the device out of another app, freeing the place it held. It must
     * refuse this server's own entry (removing the device is that), and an
     * app_id no longer in the device's list. Any code still open is closed.
     *
     * Mandatory-IF-you-declare-it (can_share_node).
     *
     * @param {number} node_id
     * @param {string} app_id - from getSharing
     * @returns {Promise<object>} getSharing's answer afterwards, plus
     *          removed: { label, maker }
     * @throws with words worth showing when it was not removed, or cannot be known
     */
    async removeNodeFromApp(node_id, app_id) {
        throw new Error(`${this.constructor.name}.removeNodeFromApp() not implemented`);
    }

    // ========================================================================
    // MESH
    // ========================================================================

    /**
     * Whether this protocol runs a mesh it can map from here — which devices
     * relay for which, and how well each link hears.
     *
     * Same shape as can_update_firmware: a cloud protocol (YoLink) has no mesh
     * this server can see, and that is permanent rather than a gap.
     *
     * @returns {boolean}
     */
    get can_map_mesh() {
        return false;
    }

    /**
     * Map the mesh as it stands now. A live walk of the network, so callers
     * run it on demand (or on a slow timer), never on a status poll.
     *
     * Protocol-neutral shape:
     *   technology   the radio network's name for a person ('Thread')
     *   network      the mesh's own name, or null
     *   captured_at  ISO instant of the walk
     *   devices      { id, node_cid|null, role, sleepy, answered }
     *                  id        the protocol's own address for the radio
     *                  node_cid  null for a radio on the mesh that is not one of
     *                            our nodes (another hub's border router)
     *                  role      'border_router' | 'router' | 'end_device'
     *                  answered  false for a router that did not reply — it is
     *                            on the map because a neighbour reported it
     *                  path      the hops its traffic takes to the border
     *                            router, nearest first: { from, to, rssi,
     *                            quality, weakest } with the lowest-signal hop
     *                            marked weakest. [] for the border router, null
     *                            when a router on the way did not answer
     *   links        { from, to, kind, rssi, quality, on_path, readings[] }
     *                  kind      'router' (two relays) | 'child' (a device and
     *                            its parent)
     *                  rssi      dBm, the WEAKER end's average
     *                  quality   0–3, the weaker end's link quality
     *                  on_path   it carries a device to the border router;
     *                            every device has exactly one such way home
     *                  readings  one per end that reported: { heard_by,
     *                            average_rssi, last_rssi, link_margin,
     *                            frame_error_rate }
     *   network_id   the mesh's own unique id (Thread: extended PAN id, hex), or null
     *   border_routers  every border router heard on the LAN, ours included,
     *                whatever mesh it runs: { network_id, network, id, name,
     *                address, server } — `server` the name of the server of
     *                ours it runs on, or null. What a device on ANOTHER mesh reaches us through
     *
     * Throws when the mesh cannot be read at all; a router that does not answer
     * is reported on the map, not thrown.
     *
     * Mandatory-IF-you-declare-it (can_map_mesh).
     *
     * @returns {Promise<object>}
     */
    async getMeshTopology() {
        throw new Error(`${this.constructor.name}.getMeshTopology() not implemented`);
    }

    /**
     * Has this server a radio in use to map the mesh with? Asked only after
     * getMeshTopology fails: false makes that "does not apply here" rather than
     * a fault. The mesh itself may be fine, carried by another machine's radio.
     *
     * @returns {Promise<boolean>}
     */
    async hasMeshRadio() {
        return true;
    }

    /**
     * Is this node on the mesh this protocol maps (can_map_mesh)? What a device
     * card's mesh badge, its mesh signal and the mesh poller all ask. Read from
     * what the node reported at its last sync.
     *
     * @param {string} node_cid
     * @returns {boolean}
     */
    isMeshNode(node_cid) {
        return false;
    }

    /**
     * A mesh node's part in carrying the mesh, as last known. walkMesh tells
     * clients when a walk changes the answer:
     *   'active'  — relaying traffic for the mesh now
     *   'standby' — able to relay, promoted by the mesh only when needed
     *   null      — never relays, or the role is unknown
     *
     * @param {string} node_cid
     * @returns {'active'|'standby'|null}
     */
    repeaterRole(node_cid) {
        return null;
    }

    // ========================================================================
    // NETWORK
    // ========================================================================

    /**
     * Whether this server chooses the radio network its devices join — and
     * can move a device onto it. A cloud protocol has no network of ours.
     *
     * @returns {boolean}
     */
    get can_choose_network() {
        return false;
    }

    /**
     * The radio network's name for a person ('Thread'), for a protocol that
     * chooses one. Known without asking anything, so a sentence about the
     * network is right from the moment the server starts.
     *
     * @returns {string|null}
     */
    get network_technology() {
        return null;
    }

    /**
     * The network this server has chosen, from what is already held — cheap
     * enough for a status poll: { network_id, network } or null.
     *
     * @returns {object|null}
     */
    selectedNetwork() {
        return null;
    }

    /**
     * Which network a node is joined to, as it reports it:
     *   { network_id, network, own, selected, moving }
     *   own       on the network this server's own radio runs (null: unknown)
     *   selected  on the network this server has chosen (null: none chosen)
     *   moving    a move onto the chosen network is under way
     * Null when the protocol cannot say — never a guess.
     *
     * @param {string|number} node_id
     * @returns {object|null}
     */
    networkOf(node_id) {
        return null;
    }

    /**
     * Every network this server can see, which it has chosen, and the devices
     * not on it. Shape in the implementing adapter.
     *
     * Mandatory-IF-you-declare-it (can_choose_network).
     */
    async getNetworks() {
        throw new Error(`${this.constructor.name}.getNetworks() not implemented`);
    }

    /**
     * The credentials of the network this server's own radio runs, for
     * another server to join it with. A secret.
     *
     * Mandatory-IF-you-declare-it (can_choose_network).
     */
    async getNetworkCredentials() {
        throw new Error(`${this.constructor.name}.getNetworkCredentials() not implemented`);
    }

    /**
     * Make a network this server's: { own: true } for the one its own radio
     * runs, or { credentials } for another's. Only records the choice: nothing
     * moves until moveNodeNetwork and switchBorderRouter are asked to.
     *
     * Mandatory-IF-you-declare-it (can_choose_network).
     */
    async chooseNetwork(choice) {
        throw new Error(`${this.constructor.name}.chooseNetwork() not implemented`);
    }

    /**
     * Move one device onto the chosen network without a factory reset.
     * Resolves once it is there; throws, leaving it where it was, otherwise.
     *
     * Mandatory-IF-you-declare-it (can_choose_network).
     */
    async moveNodeNetwork(node_id) {
        throw new Error(`${this.constructor.name}.moveNodeNetwork() not implemented`);
    }

    /**
     * Move this server's own radio onto the chosen network, alone. Refuses while
     * any of its devices would be left with no way to be reached.
     *
     * Mandatory-IF-you-declare-it (can_choose_network).
     */
    async switchBorderRouter() {
        throw new Error(`${this.constructor.name}.switchBorderRouter() not implemented`);
    }

    /**
     * Start a network of its own on this server's radio, when it runs none.
     * Refuses on a radio already on a network. Like chooseNetwork's record, it
     * does not make the new network this server's choice.
     *
     * Mandatory-IF-you-declare-it (can_choose_network).
     */
    async startNetwork(name) {
        throw new Error(`${this.constructor.name}.startNetwork() not implemented`);
    }

    /**
     * The radio this server's own border router drives, and the radios it
     * could: { current, usb: [...], network: [...] }. Looks on the LAN, so it
     * takes a couple of seconds.
     *
     * Mandatory-IF-you-declare-it (can_choose_network).
     */
    async getRadios() {
        throw new Error(`${this.constructor.name}.getRadios() not implemented`);
    }

    /**
     * Make one of getRadios()'s radios the border router's, and restart it on
     * that radio: { ok, changed, radio, firmware } or { ok: false, reason,
     * detail }. A change also answers `network`, the { network_id, network }
     * being put onto the new radio, or null when there is none to put there.
     *
     * Mandatory-IF-you-declare-it (can_choose_network).
     */
    async setRadio(choice) {
        throw new Error(`${this.constructor.name}.setRadio() not implemented`);
    }

    /**
     * Install this server's own border router, where none is installed, or
     * update the one we installed, where a newer one is on offer
     * (App.BorderRouterInstall). Returns at once; its progress rides on
     * getNetworks as `install`.
     *
     * Mandatory-IF-you-declare-it (can_choose_network).
     */
    async installBorderRouter(actor) {
        throw new Error(`${this.constructor.name}.installBorderRouter() not implemented`);
    }

    /**
     * Whether this protocol hands a new device the house's Wi-Fi as it pairs —
     * so this server must hold that network's name and password. A cloud
     * protocol (YoLink) pairs in its vendor's app and holds none.
     *
     * @returns {boolean}
     */
    get can_onboard_wifi() {
        return false;
    }

    /**
     * What this protocol holds of that Wi-Fi, for its settings page — never the
     * password, only whether one is kept: { wifi_credentials_set, wifi_ssid },
     * or null when it onboards no Wi-Fi.
     *
     * @returns {{wifi_credentials_set: boolean, wifi_ssid: string|null}|null}
     */
    wifiCredentials() {
        return null;
    }

    /**
     * The networks this protocol hands a new device as it pairs, and whether
     * this server holds what it takes to hand each one over. Without any, a new
     * device pairs and then has nothing to join. From what is already held —
     * cheap enough for a status poll. One row each:
     *   kind        'wifi' | 'mesh'
     *   technology  its name for a person ('Wi-Fi', 'Thread')
     *   subsystem   the key the client opens its settings by (subsystemRoutes.js)
     *   ready       a device paired now would join it
     *
     * @returns {Array<{kind: string, technology: string, subsystem: string, ready: boolean}>}
     */
    get onboarding_networks() {
        return [];
    }

    /**
     * Keep the Wi-Fi a new device is handed.
     *
     * Mandatory-IF-you-declare-it (can_onboard_wifi).
     *
     * @param {string} ssid
     * @param {string} password
     */
    async setWifiCredentials(ssid, password) {
        throw new Error(`${this.constructor.name}.setWifiCredentials() not implemented`);
    }

    // ========================================================================
    // BLUETOOTH — IF this protocol pairs over the host's radio
    // ========================================================================
    // The radio is the host's (host/Bluetooth.js) and the choice of it is the
    // server's (host/BluetoothChoice.js); a protocol that pairs over it is told
    // which one, by hci number, and takes it when the server next starts — a
    // change restarts the server (BluetoothChoice.restartForBluetooth), because
    // the radio cannot safely be taken again inside a running one.

    /**
     * Does this protocol pair over the host's Bluetooth radio? Only one that
     * does is handed the chosen radio.
     *
     * @returns {boolean}
     */
    get pairs_over_bluetooth() {
        return false;
    }

    /**
     * The hci number this protocol pairs through now, or null for none.
     *
     * @returns {Promise<number|null>}
     */
    async bluetoothAdapterInUse() {
        return null;
    }

    /**
     * Pair through this radio from the next start on: KEEP the number, since a
     * restarted server reads it back. True when that is a change — the caller
     * then restarts the server, the only place it takes effect.
     *
     * @param {number} hci_id
     * @returns {Promise<boolean>}
     */
    async prepareBluetoothAdapter(hci_id) {
        return false;
    }

    // ========================================================================
    // HOST
    // ========================================================================

    /**
     * The root commands this protocol runs, for the one sudoers rule the
     * install needs (Host.sudoersRule).
     *
     * @returns {string[]}
     */
    sudoCommands() {
        return [];
    }

    /**
     * The version of the library that speaks this protocol, for a person
     * reading its settings page, or null when there is none to name.
     *
     * @returns {string|null}
     */
    libraryVersion() {
        return null;
    }

    // ========================================================================
    // CONNECTION
    // ========================================================================

    /**
     * How a node reaches us, as a protocol-neutral key the client translates:
     *   'thread' | 'wifi' | 'ethernet' | 'ip' | 'lora' | 'built_in'
     * ('ip' is Wi-Fi or Ethernet, not known which) or null when this protocol
     * cannot say. A BRIDGED device is not asked — it reaches us through its
     * bridge, and that is decided by the caller from the device row, not by the
     * protocol.
     *
     * Must answer for a node that is offline or no longer indexed, so it is
     * still counted where it belongs: anything live is a refinement over what
     * the stored node row can say.
     *
     * @param {object} node_row  `node` row (hardware_id, ...)
     * @returns {string|null}
     */
    connectionOf(node_row) {
        return null;
    }

    /**
     * The radio a node's OWN signal reading (the device's `wifi_rssi`) is
     * measured on, naming the band table the client judges it against:
     * 'WiFi' | 'LoRa' | 'Thread', the same names as networkSegment's `radio`.
     * A reading at -95 dBm is a good LoRa link and a weak Wi-Fi one, so the
     * client must be told which it is rather than guess from the protocol.
     *
     * @returns {string}
     */
    get signal_radio() {
        return 'WiFi';
    }

    /**
     * Place this protocol's devices on the network map (NetworkMap.js).
     *
     * Given the protocol's own device rows (bridged devices excluded — the map
     * hangs those off their bridge itself), answer with:
     *   nodes    equipment this protocol puts between its devices and the
     *            server: { id, role, name?, detail?, count? }. Ids are this
     *            protocol's own. `count` makes the node that many devices that
     *            are not ours, drawn as one.
     *            Two ids are reserved and defined by the map: 'server', and
     *            'lan' — the house's router and Wi-Fi, which every protocol on
     *            the LAN and the internet itself hang off. Return one only to
     *            add what you know of it: { id: 'lan', detail }, or
     *            { id: 'server', border_router: { network } } when this server
     *            is itself the border router, which is then not a node.
     *   devices  { [device_cid]: { role?, sleepy? } } — what the map cannot
     *            know: a Thread repeater, a hub, a sleeping device
     *   links    { from, to, kind, radio?, rssi?, quality?, measured?,
     *            readings? } with devices by device_cid. `radio` names the
     *            signal band table ('WiFi' | 'LoRa' | 'Thread'); `measured`
     *            false is a connection with no signal reading; `placement`
     *            false is drawn but does not decide where a node sits.
     *
     * The default hangs every device straight off the server, unmeasured — true
     * of a protocol whose devices are the server itself (Local).
     *
     * @param {object[]} Rows_  deviceConnections() rows for this protocol
     * @returns {{nodes: object[], devices: object, links: object[]}}
     */
    networkSegment(Rows_) {
        return {
            nodes:   [],
            devices: {},
            links:   Rows_.map(Row => ({ from: 'server', to: Row.device_cid, kind: Row.connection })),
        };
    }

    // ========================================================================
    // LIFECYCLE
    // ========================================================================

    /**
     * Connect to the protocol server and initialize the Fabric domain object.
     * Must be called before any other method.
     * @returns {Promise<string>} fabric_cid of the connected fabric
     */
    async connect() {
        throw new Error(`${this.constructor.name}.connect() not implemented`);
    }

    /**
     * Disconnect from the protocol server and clean up all resources.
     */
    async disconnect() {
        throw new Error(`${this.constructor.name}.disconnect() not implemented`);
    }

    /**
     * Whether the adapter is currently connected to its protocol server.
     * @returns {boolean}
     */
    isConnected() {
        throw new Error(`${this.constructor.name}.isConnected() not implemented`);
    }

    /**
     * What a restart of the server would cut short in this protocol right now,
     * as sentences a person reads ("A device is moving to another Thread
     * network."). A server update refuses to start while there are any
     * (ServerUpdate._blocker). Pairing and firmware transfers are asked of
     * App.Pairing and App.Firmware, so they are not repeated here.
     * @returns {string[]}
     */
    restartBlockers() {
        return [];
    }

    /**
     * Why this protocol, switched on, cannot be started with `config` as it
     * stands — one sentence for the log — or null when it can. Asked by
     * Server.js before constructing the adapter. A refusal skips the adapter
     * for this boot rather than ending the process, and leaves the switch as
     * the person set it: the moment the missing piece is entered, the next
     * start succeeds with no second trip to the switch.
     *
     * @param {object} config
     * @returns {string|null}
     */
    static startRefusal(config) {
        return null;
    }

    /**
     * Why `config` may not be saved with this protocol's section as it stands —
     * one sentence for the person saving — or null when it may.
     *
     * @param {object} config - the config as it would be after the save
     * @returns {string|null}
     */
    static saveRefusal(config) {
        return null;
    }

    /**
     * Drop what this protocol's section still carries from a retired default.
     * Edits `config` in place; asked once at boot (Config.upgradeLegacyKeys).
     *
     * @param {object} config
     * @returns {boolean} true when something changed and must be written
     */
    static upgradeConfig(config) {
        return false;
    }

    // ========================================================================
    // HEALTH — this protocol's rows on the System Monitor
    // ========================================================================

    /**
     * This protocol's own subsystem row (the subsystem whose key is its
     * CONFIG_SECTION), read by HealthMonitor once per check cycle:
     *
     *   reachable   true | false | null — null is "cannot tell"
     *   gaps        string[] — why it is degraded though reachable
     *   ble_in_use  true when it holds a Bluetooth adapter right now: evidence
     *               for the host radio's own row, which BlueZ may not give
     *               while another process holds the radio
     *
     * The default is the link alone: a protocol with nothing more to say about
     * itself is up while it is connected.
     *
     * @returns {Promise<{reachable: boolean|null, gaps: string[], ble_in_use: boolean}>}
     */
    async health() {
        return { reachable: this.isConnected(), gaps: [], ble_in_use: false };
    }

    /**
     * The border router this protocol's mesh runs through, for the
     * 'border_router' subsystem: { reachable, gaps }, or null when this
     * protocol has none. `hold_recovery` says it is up but not yet doing its
     * job, so no recovery is announced.
     *
     * @returns {Promise<{reachable: boolean|null, gaps: string[], hold_recovery?: boolean}|null>}
     */
    async borderRouterHealth() {
        return null;
    }

    // ========================================================================
    // CONNECTION RECOVERY (concrete — inherited by all adapters)
    // ========================================================================
    // Every adapter talks to something that can be absent when the server
    // starts: a store still locked by something else, a cloud API
    // behind an internet link that comes up minutes after the Pi does. An
    // adapter that gives up after its one startup attempt stays dead until a
    // human restarts the server — the exact failure a power cut produces, since
    // the Pi always wins the race against the modem.
    //
    // So the retry loop lives here, not in each adapter: a protocol cannot
    // forget to implement what it inherits.

    static RECONNECT_DELAY_MS = 5_000;

    /**
     * Connect, and keep retrying in the background for as long as it takes.
     * This is what startup should call — plain connect() is a single attempt.
     *
     * A failure still rejects, so the caller can report that this boot didn't
     * come up with the adapter live. By then the retry loop is armed, so that
     * log line describes a delay, not a permanent loss.
     *
     * @returns {Promise<string>} fabric_cid, if the first attempt succeeds
     */
    async connectWithRetry() {
        try {
            return await this.connect();
        } catch (error) {
            this._scheduleReconnect(error?.message);
            throw error;
        }
    }

    /**
     * Arm one deferred connect() attempt.
     *
     * Idempotent on purpose. An adapter can notice the same outage through two
     * channels at once — a socket 'close' event AND a rejected connect() — and
     * the second call must not stack a second loop. Whoever gets here first
     * owns the timer; everyone else is a no-op.
     *
     * A retry that fails re-arms itself, so the loop outlives an outage of any
     * length rather than quietly stopping after one more try.
     *
     * @param {string|null} reason - what prompted the retry, for the log line
     */
    _scheduleReconnect(reason = null) {
        if (this._disconnecting)  return;   // deliberate shutdown, not a fault
        if (this._reconnectTimer) return;   // already armed

        const delayMs = this.constructor.RECONNECT_DELAY_MS;
        log(this.app, 'INFO', `${this.protocol}.scheduleReconnect`,
            `Reconnecting in ${delayMs / 1000}s${reason ? ` — ${reason}` : ''}`);

        this._reconnectTimer = setTimeout(() => {
            this._reconnectTimer = null;
            if (this._disconnecting) return;
            this.connect().catch(error => this._scheduleReconnect(error?.message));
        }, delayMs);
    }

    /**
     * Cancel any armed retry — on a successful connect, and on disconnect() so
     * shutdown is final and a pending timer can't resurrect the connection.
     */
    _cancelReconnect() {
        if (this._reconnectTimer) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = null;
        }
    }

    // ========================================================================
    // SYNC INTERFACE
    // ========================================================================

    /**
     * Fetch ALL nodes from the protocol server and return clean node info
     * objects. MUST also prime the internal sync cache so subsequent calls
     * to getEndpointList() and getClusterList() need no extra server round-trips.
     *
     * Used by SyncService.syncNodes() for a full hierarchy sync.
     *
     * @returns {Promise<object[]>} Array of node info objects:
     *   {
     *     node_id:           number,
     *     protocol:          string,
     *     fabric_id:         string,
     *     vendor_id:         string|null,
     *     product_name:      string|null,
     *     product_id:        string|null,
     *     serial_number:     string|null,
     *     unique_id:         string|null,
     *     hardware_id:       string|null,
     *     is_bridge:         boolean,
     *     date_commissioned: string|null,
     *     available:         boolean,
     *     answered:          boolean   the device itself answered this read
     *   }
     *
     * The three identity fields answer three different questions and an adapter
     * supplies whichever its protocol can actually prove, null for the rest:
     *   serial_number  what the unit's label says
     *   unique_id      what the vendor calls this unit
     *   hardware_id    which radio this is (MAC / EUI64), canonical lower hex
     * No protocol is expected to fill all three. They are never concatenated
     * into one key — a field that reads null intermittently would change the
     * key and break the comparison it exists to serve.
     */
    async getNodeList() {
        throw new Error(`${this.constructor.name}.getNodeList() not implemented`);
    }

    /**
     * Build a node info object from the fields THIS protocol can actually
     * answer, with the rest defaulted.
     *
     * ★ The shape above is a contract with thirteen fields and most protocols
     * can prove four or five of them. Stated in full by each adapter, the
     * unanswerable ones become a wall of `null` that reads like data — and the
     * next field added to the contract silently arrives as `undefined` on every
     * adapter that was not edited, which is not the same thing as null and is
     * not what the readers below are written against. Defaults belong in the
     * base object; an override should be rare and explicit.
     *
     * `protocol` and `fabric_id` are supplied rather than defaulted: they are
     * facts about the adapter, not about the node, and no caller should have to
     * repeat them per row.
     *
     * @param {object} Fields  whatever this protocol knows
     * @returns {object} a complete node info object
     */
    nodeInfo(Fields = {}) {
        return {
            protocol:          this.protocol,
            fabric_id:         this.Fabric?.fabric_id ?? null,
            vendor_name:       null,
            vendor_id:         null,
            product_name:      null,
            product_id:        null,
            part_number:       null,
            serial_number:     null,
            // The three identity fields answer three different questions; an
            // adapter fills whichever its protocol can prove. See getNodeList.
            unique_id:         null,
            hardware_id:       null,
            is_bridge:         false,
            date_commissioned: null,
            available:         true,
            // True when building this read the DEVICE itself, not a list or a
            // cache: the post-sync check then has nothing left to ask it.
            answered:          false,
            ...Fields,
        };
    }

    /**
     * Fetch a SINGLE node from the protocol server and return a clean node info
     * object. MUST also prime the internal sync cache for that node so subsequent
     * calls to getEndpointList() and getClusterList() need no extra round-trips.
     *
     * Used by SyncService.syncNodeById() for incremental single-node sync
     * (e.g. after node_added or node_updated events).
     *
     * @param {number} node_id
     * @returns {Promise<object|null>} Clean node info object (same shape as
     *   getNodeList() entries), or null if the node was not found.
     */
    async getNodeInfo(node_id) {
        throw new Error(`${this.constructor.name}.getNodeInfo() not implemented`);
    }

    /**
     * Get all functional endpoints for a node (root endpoint 0 excluded).
     * Reads from the sync cache primed by getNodeList() or getNodeInfo().
     *
     * @param {number} node_id
     * @returns {Promise<object[]>} Array of endpoint info objects:
     *   {
     *     endpoint_id:            number,
     *     endpoint_type_id:       number,
     *     endpoint_type_revision: number
     *   }
     */
    async getEndpointList(node_id) {
        throw new Error(`${this.constructor.name}.getEndpointList() not implemented`);
    }

    /**
     * Get all server clusters and their attributes for one endpoint.
     * Reads from the sync cache primed by getNodeList() or getNodeInfo().
     *
     * @param {number} node_id
     * @param {number} endpoint_id
     * @returns {Promise<object[]>} Array of cluster info objects:
     *   {
     *     cluster_id: number,
     *     revision:   number|null,
     *     is_server:  number,           // always 1 from this method
     *     attributes: Map<number, *>    // attribute_id -> raw value
     *   }
     */
    async getClusterList(node_id, endpoint_id) {
        throw new Error(`${this.constructor.name}.getClusterList() not implemented`);
    }

    // ========================================================================
    // RUNTIME INTERFACE
    // ========================================================================

    /**
     * Send a cluster command to a device. Resolves once the device has it;
     * throws when it could not be sent.
     *
     * An adapter that COALESCES a stream of commands (YoLink brightness) may
     * instead resolve at once with `{ delivery }`: a promise that resolves
     * DELIVERY.DELIVERED when the command is sent, DELIVERY.SUPERSEDED when a
     * newer command for the same target replaced it unsent, and rejects when
     * the adapter gave up on it. Returning early is what lets the next command
     * reach the adapter to replace this one; DeviceService awaits `delivery`
     * after it has let that next command through, so a caller is still told
     * the truth.
     *
     * @param {string}  cluster_cid  - Composite cluster ID
     * @param {string}  command_name - Protocol command name (e.g. 'Toggle', 'On')
     * @param {*|null}  value        - Optional value parameter
     * @returns {Promise<object>} the adapter's reply; may carry `delivery`
     */
    async sendClusterCommand(cluster_cid, command_name, value) {
        throw new Error(`${this.constructor.name}.sendClusterCommand() not implemented`);
    }

    /**
     * The unit this device reports an attribute in, when the DEVICE decides it
     * rather than the protocol. A Matter air-quality sensor names its own unit
     * for each concentration (CO₂ in ppm, PM2.5 in µg/m³, TVOC in either), so a
     * unit written into the catalog would be wrong for some device. Null means
     * the catalog's unit stands — the answer for almost every attribute.
     *
     * Cheap and local — no device round-trip — because ValueResolver asks it for
     * every reading it prints.
     *
     * @param {string} cluster_cid  - Composite cluster ID
     * @param {number} attribute_id
     * @returns {string|null} the unit as it should be printed, or null
     */
    reportedUnit(cluster_cid, attribute_id) {
        return null;
    }

    /**
     * Whether a device's Properties page lists this attribute. The page shows
     * everything a device reported, so the default is yes; a protocol answers
     * no for bookkeeping that would only bury the readings — a list of the
     * attribute ids printed beside the attributes themselves.
     *
     * @param {number} cluster_id
     * @param {number} attribute_id
     * @returns {boolean}
     */
    listsProperty(cluster_id, attribute_id) {
        return true;
    }

    /**
     * The attribute holding the READING behind a rating. A Matter air-quality
     * sensor reports its CO₂ as a level (Low, High) AND as the ppm that put it
     * there; the level alone says something changed but not how much. The event
     * log quotes the reading beside the level so "Low → High" has its number.
     * Null — the answer for almost every attribute — means nothing stands behind it.
     *
     * @param {number} cluster_id
     * @param {number} attribute_id
     * @returns {number|null} the reading's attribute_id on the same cluster
     */
    readingBehind(cluster_id, attribute_id) {
        return null;
    }

    /**
     * Whether this service can hold access credentials (a lock's PIN codes and
     * the like) that we are able to read and write.
     *
     * Cheap and local — no device round-trip — because it decides whether a UI
     * surface exists at all. An adapter answers from what the device DECLARED,
     * never from its model or vendor.
     *
     * @param {string} cluster_cid - Composite cluster ID
     * @returns {boolean}
     */
    supportsCredentials(cluster_cid) {
        return false;
    }

    /**
     * Read the access credentials a service holds.
     *
     * The returned shape is protocol-neutral: `capacity` bounds the list,
     * `min_length`/`max_length` state the rules a new code must satisfy, and
     * each entry names a slot without ever carrying the secret itself — a PIN
     * is write-only, and no protocol we support hands one back.
     *
     * ★ `include_codes` false reads only the LIMITS, and exists because the two
     * cost wildly different amounts: the limits are a few attribute reads, while
     * the slots are one device round-trip EACH — measured at ~1s per slot on a
     * Thread lock, so a 250-slot lock would spend minutes. A caller that only
     * needs to know whether a surface exists must not pay for the walk. `used`
     * and `codes` are absent, not empty, when the walk did not run: an empty
     * list would claim the lock holds nothing.
     *
     * @param {string}  cluster_cid   - Composite ID of the credential-holding cluster
     * @param {boolean} include_codes - false to read only the limits
     * @returns {Promise<{capacity:number, min_length:number|null,
     *                    max_length:number|null, used?:number, codes?:object[]}>}
     */
    async listCredentials(cluster_cid, include_codes = true) {
        throw new Error(`${this.constructor.name}.listCredentials() not implemented`);
    }

    /**
     * Describe a cluster event for a human reading a timeline.
     *
     * The adapter answers because the vocabulary is its own: which field names
     * the operation, which one names the actor, and how a credential index
     * becomes a person are all protocol questions. Callers get plain strings and
     * need to know nothing about locks.
     *
     * `annotates` names the ATTRIBUTE this event explains and the VALUE it moved
     * that attribute to, for a device that reports the same happening twice —
     * once as the event, once as the attribute. The timeline folds such a pair
     * into one row, the attribute's, so an unlock is not printed as two things
     * that happened. Omitted by an event that stands alone; `value` may be null
     * where the event does not say where the attribute landed.
     *
     * @param {string} cluster_cid
     * @param {string} event_name
     * @param {object[]} fields - resolved event fields
     * @returns {{label:string, actor:string|null, method?:string|null,
     *            annotates?:{attribute:string, value:string|null}}|null}
     *          null when unremarkable
     */
    describeClusterEvent(cluster_cid, event_name, fields) {
        return null;
    }

    /**
     * The exact values THIS DEVICE can send in one field of one event, when
     * they are a short known list rather than any number — for the watch
     * editor to offer as choices instead of a comparison.
     *
     * The adapter answers because the list comes from the device's own fixed
     * attributes, which only the protocol can connect to the field: a button's
     * press count runs 1…MultiPressMax, and 0 means "more than that". A range
     * comparison on such a field reads sensibly and matches wrongly ("above 1"
     * misses the 0), so exact choices are the only honest control.
     *
     * Each choice is { value, presses } | { value, more_than_presses } |
     * { value, position } | { value, person, slot } — a protocol-neutral
     * vocabulary the client words. `person` is who a credential slot belongs
     * to (null when the slot has no name), and a field offering people is a
     * "Who". `value` is what the payload carries, compared exactly. A list of
     * ONE is a field with nothing to choose — unless the field may arrive
     * EMPTY, when that one still tells events apart — and the editor leaves it
     * out. Synchronous: anything read from the device is read beforehand
     * (DeviceService.warmCredentialNames).
     *
     * @param {string} cluster_cid
     * @param {number} event_id
     * @param {string} field_name - catalog name of the field
     * @returns {object[]|null} null → treat the field generically
     */
    eventFieldChoices(cluster_cid, event_id, field_name) {
        return null;
    }

    /**
     * Something a person choosing this event as a watch source needs to know,
     * or null. `{ every_press: true, use_event }`: the event fires on EVERY
     * press, including each press of a multi-press, and `use_event` is the one
     * that tells them apart.
     *
     * @param {string} cluster_cid
     * @param {number} event_id
     * @returns {{every_press: boolean, use_event: string}|null}
     */
    watchEventNote(cluster_cid, event_id) {
        return null;
    }

    /**
     * Names for the credentials a service holds, keyed by slot.
     *
     * Cached: a timeline showing who opened the door must not cost a device
     * round-trip per row. `refresh` re-reads from the device.
     *
     * @param {string}  cluster_cid
     * @param {boolean} refresh
     * @returns {Promise<Map<number,string|null>>}
     */
    async credentialNames(cluster_cid, refresh = false) {
        return new Map();
    }

    /**
     * Would credentialNames answer from the cache? False means a device read,
     * which a list of everything must not wait for.
     *
     * @param {string} cluster_cid
     * @returns {boolean}
     */
    credentialNamesKnown(cluster_cid) {
        return true;
    }

    /**
     * Add an access credential to a service.
     *
     * `code.index` names the slot to write. Omit it and the adapter takes the
     * lowest free one — which is what a caller with no opinion wants, and what
     * the card does when a person just asks for another code. A caller that DOES
     * name one is answering a question only it can answer ("put this in slot 3,
     * where the old one was"), so the adapter checks the slot is free and
     * refuses rather than silently writing somewhere else.
     *
     * Returns the slot actually written so the UI can name it.
     *
     * ⚠ THE SECRET GOES IN AND NEVER COMES BACK. Implementations must not log
     * it, return it, or record it — see cluster_command_arg_dict.is_secret.
     *
     * @param {string} cluster_cid
     * @param {object} code - { name, pin, index? }
     * @returns {Promise<{index:number, name:string|null}>}
     */
    async addCredential(cluster_cid, code) {
        throw new Error(`${this.constructor.name}.addCredential() not implemented`);
    }

    /**
     * Replace the secret on an existing credential, keeping its slot and name.
     *
     * @param {string} cluster_cid
     * @param {number} index - the slot, as listCredentials reported it
     * @param {string} pin
     * @returns {Promise<void>}
     */
    async changeCredentialPin(cluster_cid, index, pin) {
        throw new Error(`${this.constructor.name}.changeCredentialPin() not implemented`);
    }

    /**
     * Remove an access credential, and whatever slot held it.
     *
     * @param {string} cluster_cid
     * @param {number} index - the slot, as listCredentials reported it
     * @returns {Promise<void>}
     */
    async removeCredential(cluster_cid, index) {
        throw new Error(`${this.constructor.name}.removeCredential() not implemented`);
    }

    /**
     * Normalize an outbound command before DeviceService registers its write
     * confirmation and sends it. Adapters may rewrite the command here (e.g. a
     * value/command substitution) so the confirmation tracks the command that
     * actually goes on the wire. Default: pass through unchanged.
     *
     * @param {string}  cluster_cid  - Composite cluster ID
     * @param {string}  command_name - Protocol command name
     * @param {*|null}  value        - Optional value parameter
     * @param {string}  initiated_by - Origin of the command (e.g. 'ui', 'watch')
     * @returns {{cluster_cid:string, command_name:string, value:*}} normalized command
     */
    resolveCommand(cluster_cid, command_name, value = null, initiated_by = null) {
        return { cluster_cid, command_name, value };
    }

    /**
     * Does this cluster take commands while reporting no state at all — a
     * momentary relay, a garage opener that only pulses? Then nothing will
     * ever confirm a command to it, and no command can name a state it lands
     * in. A fact about the device's definition, never about a value that just
     * has not been reported yet. Default: every cluster holds its state.
     *
     * @param {string} cluster_cid
     * @returns {boolean}
     */
    isStateless(cluster_cid) {
        return false;
    }

    /**
     * Resolves once whatever was last commanded here has STOPPED SOUNDING.
     * Default: nothing on this protocol makes a noise, so there is nothing to
     * wait for and this resolves at once.
     *
     * ★ WHY THE WAIT IS A SEPARATE QUESTION FROM THE SEND. `sendClusterCommand`
     * deliberately returns as soon as the sound has STARTED — an alert, a card
     * tap and a group fan-out all want the command acknowledged, not the siren
     * outlived. But a ROUTINE is a list of steps in order, and a step that
     * speaks "Intruder — leave immediately" is not finished while it is still
     * being said: the next step turns the hardware siren on, and it talked over
     * the message. So the routine engine asks this, and nobody else does.
     *
     * ⚠ IT MUST NEVER HANG. A routine awaits this in-line, so an implementation
     * that can leave a promise unresolved stalls the routine — and the running
     * guard then refuses to re-run it. Every path that arms one of these
     * (finishing, being stopped, being preempted, being replaced by a later
     * sound) has to settle it.
     *
     * @param {string} cluster_cid
     * @returns {Promise<void>}
     */
    async whenSilent(cluster_cid) {
    }

    /**
     * The name this PROTOCOL has for a service, when the protocol is where the
     * name actually comes from. Default: none.
     *
     * ⚠ THIS IS NOT THE SERVICE'S NAME. `device_service.name` is user data and
     * stays NULL until a human types one — the server never auto-names a
     * service, because identity is type + location and a synthesized name would
     * be indistinguishable from a chosen one forever after. This is the other
     * thing: a name the user already gave the same hardware SOMEWHERE ELSE, and
     * which the display can borrow to tell two otherwise identical services
     * apart. It is read fresh on every payload, never stored, so editing it at
     * its source is the only way it changes and nothing can go stale.
     *
     * The Local adapter is the reason it exists: two speakers on one machine are
     * both an Annunciator with no location, so the only thing distinguishing
     * "Annunciator 1" from "Annunciator 2" was an ordinal derived from a hash —
     * arbitrary, and the user has already named both on the audio device card.
     *
     * @param {string} endpoint_cid
     * @returns {string|null} display-only name, or null when the protocol has none
     */
    getServiceName(endpoint_cid) {
        return null;
    }

    /**
     * What the HARDWARE behind a device says it is — the input to the device's
     * auto-name (hardwareName in shared/Utils.js). Given the device's endpoint
     * (or its node cid, for a device with none):
     *
     *   reported_name  a name the hardware reports for this ONE unit, set by its
     *                  owner or its vendor's app (Matter's NodeLabel). null when
     *                  the protocol has no such thing or it is blank.
     *   vendor_name    who made it
     *   product_name   what model it is
     *   serial_number  what this unit's label says
     *
     * ★ An endpoint is passed, not a node, because a node is not always one piece
     * of hardware: a bridge's children share its node, and each says what it is
     * on its own endpoint. Answering from the node there named every bridged
     * sensor after its hub. A protocol with bridged children overrides this.
     *
     * Default: the node's own identity, no reported name.
     *
     * @param {string} cid  endpoint_cid (or node_cid)
     * @returns {?{reported_name: ?string, vendor_name: ?string, product_name: ?string, serial_number: ?string}}
     *   null while the node is not known yet — a transient answer, never "no name"
     */
    hardwareIdentity(cid) {
        const Node = this.app.DeviceService?.getNode?.(nodeCidOf(cid));
        if (!Node) return null;
        return {
            reported_name: null,
            vendor_name:   Node.vendor_name,
            product_name:  Node.product_name,
            serial_number: Node.serial_number,
        };
    }

    /**
     * Return { min_attr_id, max_attr_id } for writable attributes whose valid
     * range is defined by live sibling attributes rather than the static dict.
     * Returns null if no live limits apply for this cluster/attribute.
     * Concrete adapters override this for protocol-specific cluster knowledge.
     *
     * @param {number} cluster_id
     * @param {number} attribute_id
     * @returns {{ min_attr_id: number, max_attr_id: number } | null}
     */
    getAttrLimits(cluster_id, attribute_id) {
        return null;
    }

    /**
     * When a writable enum attribute may only be set to SOME of its declared
     * values, and which ones depends on another attribute of the same cluster.
     * Default: no such rule — every value the catalog declares is offerable.
     *
     * ★ THE ADAPTER STATES THE RULE; THE CALLER READS THE VALUES. Same shape as
     * getAttrLimits above, and for the same reason: the gate's value is LIVE
     * state, and an adapter that reached for it here would be answering a
     * question about a device it was only asked a question about a catalog.
     * Device.js reads the gate attribute off the cluster it already has.
     *
     * ⚠ AN UNLISTED VALUE IS EXCLUDED, not passed through. A gate that only
     * narrowed the values it had an opinion about would offer every mode it had
     * never heard of, which is the behaviour this exists to prevent.
     *
     * @param {number} cluster_id
     * @param {number} attribute_id
     * @returns {{ gate_attr_id: number, allowed: Object<number, number[]> } | null}
     *          `allowed` maps a VALUE of the gate attribute to the item_ids
     *          permitted while it holds.
     */
    getAttrOptionGate(cluster_id, attribute_id) {
        return null;
    }

    /**
     * When one of a command's arguments only applies for certain values of
     * ANOTHER argument. Default: no such rule — every declared argument applies.
     *
     * ⚠ THE ARGUMENT LIST IS STATIC; THE ANSWER IS NOT. `cluster_command_arg_dict`
     * says what a command CAN take, which is the right thing for a dictionary to
     * say and the wrong thing for an editor to show: Play declares both Duration
     * and Repeat, and which of them means anything depends on the sound the
     * chosen Urgency resolves to. The schema is fetched once, before any value is
     * picked, so the server cannot simply omit the row — it states the RULE and
     * the editor evaluates it as the user types.
     *
     * Returning the rule rather than hiding the argument is also what keeps this
     * out of the client: a page must never learn that Duration is about looping,
     * only that some arguments carry a condition. See `argApplies` (client
     * helpers) for the evaluator — its `null` sentinel is what "the other
     * argument was left blank" tests against, since blank still means SOMETHING
     * (Play with no Urgency sounds at SERIOUS).
     *
     * @param {number} cluster_id
     * @param {string} arg_name
     * @returns {{ arg: string, values: Array<*> } | null} `values` lists the
     *          other argument's values for which this one applies; include
     *          `null` when it also applies while that argument is unset.
     */
    getArgApplies(cluster_id, arg_name) {
        return null;
    }

    /**
     * The picklist for an argument whose choices are LIVE rather than dictionary
     * rows. Default: none — the argument's declared type decides its control.
     *
     * ⚠ A DICTIONARY CANNOT ENUMERATE A DIRECTORY. `cluster_type_value_dict` is
     * the right home for a fixed vocabulary (the SpeakerHub's four tones are
     * four rows and always will be), and the wrong home for a list the user
     * changes by dropping a file on disk: seeding it would make an import step
     * out of copying a .wav in, and the table would be wrong the moment they
     * did it any other way.
     *
     * Returning the OPTIONS rather than a source name is what keeps the client
     * out of it — an argument with options renders as a picklist and the page
     * never learns that these particular ones were a directory listing a moment
     * ago. The same hook is what "pick a Curve", "pick a Mode" and "pick a
     * Routine" will use.
     *
     * ★ IT ALSO DEFINES WHAT MAY BE SENT. `_buildArgList` hands these to the
     * editor and the adapter validates against the same list when the command
     * arrives, so an argument whose values come from the filesystem cannot be
     * used to name a file that is not in it.
     *
     * @param {number} cluster_id
     * @param {string} arg_name
     * @returns {Array<{value: *, label: string}> | null}
     */
    getArgOptions(cluster_id, arg_name) {
        return null;
    }

    /**
     * Bring whatever `getArgOptions` reads up to date. Default: nothing to do.
     *
     * Called once per arg-schema request, which is a person opening an editor —
     * not on the command path, where a stale list is better than a syscall
     * between an alert and the noise it needs to make.
     */
    async refreshArgOptions() {}

    /**
     * Does this service play the server's sound library (App.Sound)?
     *
     * Not the same question as `is_annunciator`, which says the service makes
     * noise. A siren has no Sound choice at all, and some speakers carry a few
     * built-in tones of their own instead of the library. Only the adapter knows
     * which kind its speaker is. The client uses the answer to decide whether a
     * service's page links to the Sounds page.
     *
     * @param {string} endpoint_cid
     * @returns {boolean}
     */
    playsSoundLibrary(endpoint_cid) {
        return false;
    }

    /**
     * What to CALL this argument, when its protocol name is not the whole story.
     *
     * The last member of the same family as getArgHint / getArgOptions /
     * getArgApplies / getArgDefault: the dictionary states what an argument IS,
     * and the adapter answers the parts only a protocol can know. Default null
     * means "use the argument's own name, spaced" — which is right for almost
     * everything, and the reason this is an override rather than a column.
     *
     * ★ FOR A QUALIFIER, NOT A RENAME. `name` is the wire identifier and the
     * params key; this only changes the words above the box. A label that hid
     * which argument it was would make a routine's stored params unreadable
     * against the form that produced them.
     *
     * ⚠ A LABEL IS NOT A HINT. Use this for something the user must know BEFORE
     * they fill the field in — a dependency they may not have — and getArgHint
     * for what the value means once they are typing. A sentence underneath is
     * read after the decision it was meant to inform.
     *
     * @param {number} cluster_id
     * @param {string} arg_name
     * @returns {string|null}
     */
    getArgLabel(cluster_id, arg_name) {
        return null;
    }

    /**
     * Last word on the argument list, after every per-argument hook has run.
     * Default: the list the dictionary produced, unchanged.
     *
     * The rest of this family answers ABOUT one argument. This one may change
     * WHICH arguments there are, because some protocols spell a single decision
     * as several wire fields and an editor must not make the user assemble it.
     * Matter's LevelControl/ColorControl Options pair is the case in hand: a
     * mask and an override, where the bit means anything only when it is set in
     * BOTH. Shown raw, the obvious action — tick the one that names what you
     * want — is a silent no-op, and the routine reports success having done
     * nothing.
     *
     * ★ WHATEVER IS TAKEN OUT HERE MUST BE PUT BACK ON THE WIRE. The fields are
     * still mandatory to the device; removing them from the schema only moves
     * who supplies them, from the user to the adapter's own send path. An
     * adapter that revises the list without substituting a value has not
     * simplified the form, it has broken the command.
     *
     * @param {number} cluster_id
     * @param {object[]} args  descriptors, in argument_id order
     * @returns {object[]}
     */
    reviseArgList(cluster_id, args) {
        return args;
    }

    /**
     * Where an argument's control should OPEN when the user has chosen nothing.
     *
     * ⚠ THIS IS A PROMISE ABOUT LEAVING IT ALONE. Whatever a control is parked
     * on reads as an answer already given, so the value shown has to be the
     * value that would actually be used — otherwise the editor says 50% and the
     * speaker sounds at 80%. Answer only where that is true, and never invent a
     * pleasant-looking number to fill the gap.
     *
     * `cluster_command_arg_dict.default_value` is the static form of the same
     * idea and covers most arguments (a Repeat resting on 0). This exists for
     * the ones whose resting value is LIVE — read from config, or from the
     * device — which a dictionary row cannot keep true. It therefore WINS over
     * the column when both answer.
     *
     * @param {number} cluster_id
     * @param {string} arg_name
     * @returns {number|string|null} null = no opinion; the column, then the
     *          minimum. A string for an argument whose options are live (see
     *          getArgOptions) — the value must be one of those options.
     */
    getArgDefault(cluster_id, arg_name) {
        return null;
    }

    /**
     * Verify that a node is reachable by performing a lightweight attribute read.
     * Returns true if the node responds, false if the read fails or times out.
     *
     * Returns null when the question was never put to the node — a cloud that
     * refuses the call because the account is over its request limit. That says
     * nothing about the node, so a caller must neither count it as a miss nor
     * read it as an answer; it asks again later. It is true of the ADAPTER just
     * now, so a pass over many nodes stops asking at the first one.
     *
     * Called by SyncService.verifyOnlineNodes() on every startup to detect
     * broken sessions (e.g. after a power outage or protocol server restart),
     * and by recheckOfflineNodes() on a timer to notice a node coming back.
     *
     * ★ MUST NOT LOG THE FAILURE. Return false and stay quiet. Whether a failed
     * ping is news depends entirely on what the caller already believes:
     * verifyOnlineNodes pings nodes it thinks are UP, so silence is news;
     * recheckOfflineNodes pings nodes it knows are DOWN, so failure is the
     * expected answer and logging it means one line per node per interval,
     * forever, for a state nobody has changed their mind about. The probe
     * cannot tell those apart — the caller always can, and every caller already
     * branches on the result and logs the transition itself. The reason, where
     * the protocol gives one, is pingFailure()'s.
     *
     * @param {number} node_id
     * @returns {Promise<boolean|null>}
     */
    async pingNode(node_id) {
        throw new Error(`${this.constructor.name}.pingNode() not implemented`);
    }

    /**
     * Why this node's last pingNode() did not return true, in the protocol's own
     * words, or null when it did or the protocol gives no reason. For the
     * caller's log line.
     *
     * @param {number} node_id
     * @returns {string|null}
     */
    pingFailure(node_id) {
        return null;
    }

    /**
     * Is ONE endpoint of an otherwise-reachable node usable right now?
     *
     * ★ WHY THIS EXISTS AT ALL. For almost every device a service is reachable
     * exactly when its device is, and this default says so — one answer for the
     * whole node, which is what Matter and YoLink both want and why neither
     * overrides it. But a node can own outputs that come and go independently of
     * it: the Local adapter's node IS this process and can never be offline,
     * while the USB speaker it presents as an endpoint can be unplugged at any
     * moment. Without this hook the only ways to express that were to mark the
     * whole machine offline — hiding its other speakers — or to delete the
     * endpoint, which turns a transient unplug into a DANGLING reference and
     * sends the user off to re-add a speaker sitting on the shelf. See
     * shared/Broken.js on why those two must stay apart.
     *
     * ⚠ SYNCHRONOUS, AND IT HAS TO BE. This is asked on the command hot path and
     * once per target when a record is read — the same places node status is
     * already read from an in-memory index. An adapter that cannot answer
     * without I/O caches in refreshEndpointAvailability and leaves this a map
     * lookup.
     *
     * ⚠ IT MAY ONLY EVER TAKE AWAY. The node's own status is checked first and
     * this cannot overturn it: returning true for an endpoint of an offline node
     * would resurrect a dark device one service at a time.
     *
     * @param {number|string} node_id
     * @param {number}        endpoint_id
     * @returns {boolean}
     */
    isEndpointAvailable(node_id, endpoint_id) {
        return true;
    }

    /**
     * Re-probe whatever isEndpointAvailable reads, for adapters that cache it.
     *
     * Called on the HealthMonitor tick. The default does nothing, which is
     * correct for every adapter whose endpoints live and die with their node.
     *
     * ★ MUST NOT THROW. It runs inside the health tick, and a probe that rejects
     * would take down the poll that every subsystem dot depends on.
     *
     * @returns {Promise<void>}
     */
    async refreshEndpointAvailability() {
    }
}