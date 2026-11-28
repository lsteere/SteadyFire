// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DEVICE PROJECTION
// ============================================================================
// The device and service SHAPES a client receives — the one place each is
// written down — and the two ways of gathering them:
//
//   getAll()            the LIST, batched over every row (DEVICE_GET_ALL)
//   buildDevicePojo     the device shape — also built by the SINGLE fetch,
//                       command/Device.js _assembleDevice, from its own queries
//   buildServicePojo    the service shape inside it
//   buildGroupDevice / buildKitDevice   the device-SHAPED containers
//
// Reads only: the device tables, the live DeviceService index, the
// dictionaries. Writing a device — sync, names, removal — is App.Device's
// (managers/Device.js), which this asks for a device's hardware identity.
// ============================================================================

import { log, containerStatus, enabledFlag, stripAutoName } from '../../../shared/Utils.js';
import { parseId, withAttrSuffix } from '../../../shared/cid.js';
import { LOG_EVENT, formatPascalCase } from '../../../shared/Shared.js';
import { offeredToWatches } from '../storage/Dictionaries.js';
import { inheritResponse, DEFAULT_RESPONSE } from '../../../shared/Severity.js';
import { KIT_PROTOCOL, headlineCluster, kitProblem } from '../../../shared/KitTypes.js';

/**
 * THE COLUMNS A SERVICE POJO IS BUILT FROM.
 *
 * ★ buildServicePojo is the single source of truth for the service SHAPE, and
 * its doc already had to say "the row must carry the override columns; both
 * callers select them" — a sentence asking a person to keep two SELECT lists
 * equal. This is that sentence as code. The two callers are the full device
 * list (getAll) and the single-device assembly
 * (_assembleDevice), and they differ only in their WHERE and ORDER BY.
 *
 * ⚠ ADDING A FIELD TO buildServicePojo MEANS ADDING ITS COLUMN HERE. Getting
 * one of the two lists and not the other is how on_off_cluster_cid once went
 * missing from the getAll() services and not the single-device ones: the same
 * card, rendered two ways, disagreeing about a device depending on how the
 * user arrived at it.
 */
export const SERVICE_POJO_COLUMNS = `
    ds.device_cid, ds.endpoint_cid, ds.sort, ds.name, ds.service_image,
    ss.user_override_seconds, ss.override_indicator_cid,
    ss.level_curve_cid, ss.state_verification,
    ss.enabled
  FROM device_service ds
  LEFT JOIN service_settings ss ON ss.endpoint_cid = ds.endpoint_cid`;

// Matter global metadata attributes (FeatureMap, AttributeList, …) live at the
// top of the id space and are noise in a service payload — exclude at this floor.
const _METADATA_ATTR_FLOOR = 65000;

export class DeviceProjection {
    constructor(app) {
        this.App = app;
    }

    /**
     * Build the primary_attrs array for one endpoint — the one place that shape
     * is written. Read by buildServicePojo (every service a client receives),
     * buildNodeTelemetryAttrs, and the state snapshot in command/Device.js.
     *
     * @param {Endpoint} ep           - Endpoint domain object
     * @param {object}   attrDict     - Dictionaries.ATTRIBUTE_DICT
     * @returns {object[]}
     */
    buildPrimaryAttrs(ep, attrDict) {
        const epTypeEntry = this.App.Dictionaries?.ENDPOINT_TYPE_DICT?.[ep.protocol]?.[ep.endpoint_type_id];

        // Explicit primary-cluster mapping per endpoint type (from endpoint_type_dict).
        // null when the type hasn't been seeded yet — client falls back to the
        // legacy "first non-utility" heuristic via pickPrimaryAttr().
        const primary_cluster_id = epTypeEntry?.primary_cluster_id ?? null;

        // primary_attribute_id (endpoint_type_dict, default 0) — which attr of
        // the primary cluster is the HEADLINE reading (is_primary). Which IMAGE
        // the service wears is not decided here: image-state rules name their
        // own attribute (migration 3025).
        const headline_attr_id = epTypeEntry?.primary_attribute_id ?? 0;

        const result = [];

        for (const cl of this.App.DeviceService.getClustersByEndpoint(ep.endpoint_cid)) {
            const clusterAttrs      = attrDict?.[ep.protocol]?.[cl.cluster_id] ?? {};
            const clusterDictEntry  = this.App.Dictionaries?.CLUSTER_DICT?.[ep.protocol]?.[cl.cluster_id];
            const cluster_system_name = clusterDictEntry?.name ?? null;
            const is_utility        = !!clusterDictEntry?.is_utility;
            const describes_node    = !!clusterDictEntry?.describes_node;
            const in_primary_cluster = primary_cluster_id != null && cl.cluster_id === primary_cluster_id;
            const primaryAttrDef    = clusterAttrs[0] ?? null;  // attribute_id 0 = primary

            // The states this cluster's commands can put an attribute into
            // (LockDoor → 'Locked'), so a service whose state is COMMANDED rather
            // than written gets a control surface from its catalog rows alone.
            // Resolved once per cluster, and only for the primary cluster — the
            // headline state is the one the service page controls.
            const state_commands_by_attr = in_primary_cluster
                ? this.App.DeviceService.getStateCommandsByAttribute(cl.cluster_cid)
                : {};

            // One payload entry per attribute — shape is identical for attr 0
            // and the extras; only the role flags differ per attribute.
            const buildEntry = (attrDef, value, display_name, hot_value, is_active) => {
            // ★ DECLARED IS NOT REPORTED. Most devices over-declare, and the
            // worst offenders are the commonest: a smart plug advertises
            // sixteen ElectricalPowerMeasurement attributes and reports three.
            // The other thirteen render an empty chart and a chip pinned at 0,
            // which reads as a broken app rather than a lying device.
            //
            // So an attribute the catalog calls telemetry must also have a
            // reading somewhere in the telemetry store before it may claim a
            // chart or a chip. Nothing else is touched: the attribute still
            // ships (custom controls read arbitrary attributes off
            // primary_attrs), it simply stops advertising a history it does
            // not have.
            //
            // Scoped to telemetry attributes ON PURPOSE. A display_in_ui
            // DESCRIPTOR (PowerMode AC/DC and its like) is a constant by
            // nature, writes no time series, and could never clear an
            // evidence bar meant for measurements — so it is left alone.
            const declares_telemetry = this.App.TelemetryLog.isTelemetry(attrDef);
            const has_reported       = !declares_telemetry
                || this.App.TelemetryLog.hasReported(`${cl.cluster_cid}.${attrDef.attribute_id ?? 0}`);
            const is_primary         = in_primary_cluster && (attrDef.attribute_id ?? 0) === headline_attr_id;

            return {
                cluster_cid:         cl.cluster_cid,
                cluster_id:          cl.cluster_id,
                cluster_system_name,
                endpoint_id:         ep.endpoint_id,
                attribute_id:        attrDef.attribute_id ?? 0,
                system_name:         attrDef.name,
                // The attribute this one is the device's own rating of (CO₂
                // LevelValue → MeasuredValue, migration 3054) — named
                // "CO₂ · Device rating" by the client's readingLabel.
                rates_attribute_id:  attrDef.rates_attribute_id ?? null,
                // Not one of this service's own attributes. A cluster that
                // describes the DEVICE (its battery, its radio) is the
                // device's wherever it sits — unless it is what the service
                // is about: a YoLink button's headline is its battery state.
                is_utility:          is_utility || (describes_node && !is_primary),
                describes_node,
                // Role facets — the client switches on these, never on names.
                is_primary,
                is_telemetry:        declares_telemetry && has_reported,
                // ★ ITS OWN COLUMN since migration 2070. This used to derive
                // from attribute_dict.user_interactive, which answers "did a
                // PERSON physically operate the device" and feeds origin
                // attribution in Event.js. The two agreed on all six rows that
                // existed, and diverged at the first row the capability layer
                // needed: Thermostat SystemMode earns a control and is never
                // touched by hand. See _ATTR_FLAG_MEANING in command/Catalog.js.
                earns_control:       !!attrDef.earns_control,
                display_in_ui:       !!attrDef.display_in_ui && has_reported,
                value_category:      attrDef.value_category ?? null,
                type:                attrDef.type ?? null,
                // The unit the reading is in (the DEVICE's, where it chooses),
                // so a Range picker can fit a Range to it without a round trip.
                unit:                this.App.ValueResolver?.unitOf(attrDef, cl.cluster_cid) ?? null,
                // The band its Range puts it in right now — decided by the
                // server alone (App.Range); BAND_CHANGED patches it live.
                band:                this.App.Range?.bandOf(`${cl.cluster_cid}.${attrDef.attribute_id ?? 0}`) ?? null,
                precision:           attrDef.precision ?? null,
                min_value:           attrDef.min_value ?? null,
                max_value:           attrDef.max_value ?? null,
                value,
                display_value:       display_name ?? String(value ?? ''),
                // hot_value drives the bright/dim TEXT only (never the image — see
                // image_states); is_active is the logical on/off. They usually
                // agree — never assume they must.
                hot_value,
                is_active:           is_active ?? null,
                // Commands that set this attribute to a named state. Null (not
                // []) when there are none, so the client's pick is a plain
                // presence test.
                state_commands:      state_commands_by_attr[attrDef.attribute_id ?? 0] ?? null,
                // The values this attribute may be SET to, when it is a writable
                // enum that earns a control. Null (not []) when there are none,
                // so the client's pick is a plain presence test.
                options:             this._attributeOptions(ep, cl, attrDef),
            };
            };

            // Primary attribute entry — only when the cluster actually exposes
            // attribute 0. Diagnostic clusters (e.g. Wi-Fi RSSI, cluster 54 attr 4)
            // have no primary attr but still carry telemetry extras below.
            if (cl.hasPrimaryAttribute() && primaryAttrDef?.name) {
                result.push(buildEntry(primaryAttrDef,
                    cl.getPrimaryAttribute(), cl.getPrimaryDisplayName(), cl.getPrimaryHotValue(),
                    cl.getPrimaryActive()));
            }

            // Extra attributes: every non-primary attribute the service exposes
            // rides along in the payload (global metadata attrs at the top of the
            // id space excluded). Consumers pick what they need by role facet —
            // the client charts is_telemetry entries and custom control components
            // (e.g. Thermostat) read their setpoints/limits directly. attribute_id
            // 0 is skipped here — it's already the primary entry above.
            const extraDefs = Object.values(clusterAttrs).filter(a =>
                a.attribute_id !== 0
                && a.attribute_id < _METADATA_ATTR_FLOOR);
            for (const attrDef of extraDefs) {
                const value = cl.getAttribute(attrDef.attribute_id);
                if (value == null) continue;
                result.push(buildEntry(attrDef,
                    value, cl.getDisplayName(attrDef.attribute_id), cl.getHotValue(attrDef.attribute_id),
                    cl.getActiveState(attrDef.attribute_id)));
            }
        }

        return result;
    }

    /**
     * Telemetry that belongs to the NODE ITSELF rather than to any of its
     * services — its signal and its battery.
     *
     * ★ WHICH PROTOCOL GETS A SIGNAL CHART IS NOT ENDPOINT NUMBERING'S CALL.
     * A root/administrative endpoint never becomes a device_service row —
     * syncNode filters it out with the same isNodeEndpointType predicate used
     * here — so its clusters never reach the client through the per-service
     * walk in buildPrimaryAttrs. On Matter that hid RSSI completely, because it
     * sits on the root endpoint.
     *
     * ★ The reverse holds too: YoLink carries signal on a FUNCTIONAL endpoint,
     * so it rode in as one of the service's own charts and the device page's
     * Wi-Fi badge had nothing behind it. A cluster that describes the node
     * (cluster_dict.describes_node — Wi-Fi diagnostics, PowerSource) is
     * node-level wherever it sits, so it is taken from every endpoint; the
     * client drops these cids from the service's charts so none is drawn twice.
     *
     * Only telemetry survives the filter. The rest of a root endpoint is
     * administrative — network config, ACLs, OTA — which is not a reading and
     * has no history worth drawing.
     *
     * @param {string} node_cid
     * @param {string} protocol
     * @param {object} attrDict  - Dictionaries.ATTRIBUTE_DICT
     * @returns {object[]} primary_attrs-shaped entries, telemetry only
     */
    buildNodeTelemetryAttrs(node_cid, protocol, attrDict) {
        const Dict = this.App.Dictionaries;
        return this.App.DeviceService.getEndpointsByNode(node_cid).flatMap(ep => {
            const node_level = Dict?.isNodeEndpointType(protocol, ep.endpoint_type_id);
            return this.buildPrimaryAttrs(ep, attrDict)
                .filter(a => a.is_telemetry && (node_level || a.describes_node));
        });
    }

    /**
     * The values a writable enum attribute may be set to — the picklist behind
     * a mode control, resolved to {value, label} pairs.
     *
     * Null unless the attribute EARNS A CONTROL and is WRITABLE — both, and
     * neither alone. Writable by itself is far too wide: 155 attributes are
     * writable and most are configuration a person sets once, so offering all of
     * them would put ACRefrigerantType on the service page; `earns_control` is
     * the curated answer to that (migration 2070). Control-earning by itself is
     * too wide the other way — see the LockState note below.
     *
     * ★ THE NARROWING IS NOT DECIDED HERE. Which of an enum's values a device
     * can actually reach is DeviceService.allowedAttrValues — shared with the
     * routine editor, because "what may I set this to" is one question however
     * many screens ask it.
     *
     * @param {Endpoint}  ep
     * @param {Cluster}   cl
     * @param {object}    attrDef  - the attribute_dict row
     * @returns {Array<{value: number, state: *, label: string}>|null}
     */
    _attributeOptions(ep, cl, attrDef) {
        // ⚠ WRITABLE IS THE POINT, not an extra safety check. These are the
        // values the attribute may be SET to, and LockState is the counter-
        // example that proves it: it earns a control, it is a mapped enum, and
        // it is is_writable=0 because a lock is COMMANDED (LockDoor/UnlockDoor,
        // which arrive as state_commands). Without this line every lock grew a
        // second control offering "Not Fully Locked / Locked / Unlocked /
        // Unlatched" as if they were positions to write.
        if (!attrDef?.earns_control || !attrDef.is_writable) return null;

        // Enum only. A BITMAP is many values at once (RunningState is Heat AND
        // Fan) and cannot be a pick-one list, and its adapter rows — one per bit
        // — would read exactly like a vocabulary.
        const Dict = this.App.Dictionaries;
        if (!Dict?.isEnumType(ep.protocol, cl.cluster_id, attrDef.type)) return null;

        const attribute_id = attrDef.attribute_id ?? 0;

        // ★★ FROM THE SAME TABLE THAT RESOLVES THE REPORT. Every option carries
        // BOTH spellings a mapped value has, because both are needed and they
        // are not interchangeable:
        //   · `value` — the protocol number, which is what a write must carry
        //     (ValueResolver.toWire passes a mapped value through untouched).
        //   · `state` — the resolved internal_value, which is what the device's
        //     own report comes back as and therefore the only thing the current
        //     selection can be compared against.
        // Reading them from cluster_adapter_dict rather than the type catalog is
        // what guarantees they agree: it is the table resolve() reads, so an
        // option cannot be spelled differently from the report it produces, and
        // a per-endpoint-type override is honoured on both sides at once.
        const rows = Dict.adapterValues(ep.protocol, cl.cluster_id, attribute_id, ep.endpoint_type_id);

        let options = Object.entries(rows)
            .map(([inbound_value, Row_]) => ({
                value: Number(inbound_value),
                state: Row_.internal_value,
                label: Row_.internal_value,
            }))
            .sort((a, b) => a.value - b.value);

        if (options.length === 0) return null;

        // Which of them THIS device can reach. Shared with the routine editor —
        // the same question, so deliberately not answered twice. A null means no
        // rule applies; an empty set means one applies and nothing satisfies it,
        // and the control does not appear until the device says otherwise.
        const allowed = this.App.DeviceService.allowedAttrValues(cl.cluster_cid, attribute_id);
        if (allowed) options = options.filter(o => allowed.has(String(o.state)));

        return options.length > 0 ? options : null;
    }

    /**
     * Whether an endpoint exposes at least one watch-eligible attribute
     * (offeredToWatches). Drives watch-source eligibility: it rides on
     * the service POJO, where the watch editor's source list filters by it.
     *
     * @param {Endpoint} ep
     * @param {object}   attrDict    - Dictionaries.ATTRIBUTE_DICT
     * @returns {boolean}
     */
    hasWatchAttrs(ep, attrDict) {
        return !this.App.Dictionaries?.isNodeEndpointType(ep.protocol, ep.endpoint_type_id)
            && this.App.DeviceService.getClustersByEndpoint(ep.endpoint_cid)
            .some(cl => cl.getAttributeIds().some(attr_id =>
                offeredToWatches(attrDict?.[ep.protocol]?.[cl.cluster_id]?.[attr_id])));
    }

    /**
     * Whether a SERVICE has anything a routine could command: a cluster command
     * the device will accept, or a writable attribute, neither of them
     * suppressed. Rides on the service POJO, where the routine editor's action
     * target list filters by it.
     *
     * ★ It lives beside hasWatchAttrs because it is the same kind of question
     * asked of the other half of the catalog — what can be DONE to this thing
     * versus what can be WATCHED on it — and, like that one, of ONE endpoint.
     * ⚠ It used to be asked of the whole NODE and stamped onto every endpoint of
     * it, so one switch on a device made all of its services action targets.
     *
     * The command half is eligibleCommands, not the raw catalog, because that is
     * the set the action picker itself lists (ROUTINE_GET_ENDPOINT_ACTIONS). The
     * catalog also counted commands feature-gated off or missing from the
     * device's AcceptedCommandList, offering a service with nothing to pick.
     *
     * @param {Endpoint} ep
     * @param {object}   attrDict - Dictionaries.ATTRIBUTE_DICT
     * @returns {boolean}
     */
    hasCommands(ep, attrDict) {
        return !this.App.Dictionaries?.isNodeEndpointType(ep.protocol, ep.endpoint_type_id)
            && this.App.DeviceService.getClustersByEndpoint(ep.endpoint_cid)
            .some(cl =>
                this.App.DeviceService.eligibleCommands(cl.cluster_cid).some(c => !c.suppress_routine)
                || cl.getAttributeIds().some(attr_id => {
                    const ad = attrDict?.[ep.protocol]?.[cl.cluster_id]?.[attr_id];
                    return ad?.is_writable === 1 && !ad?.suppress_routine;
                })
            );
    }

    /**
     * Build the canonical per-service POJO. Single source of truth for the
     * service shape so the full device list (getAll) and the single-device
     * assembly (Commands._assembleDevice) can never drift — the drift that
     * previously left on_off_cluster_cid off the getAll() services.
     *
     * The row `s` comes from a SELECT built on SERVICE_POJO_COLUMNS, which is
     * what guarantees every field read below is actually present.
     *
     * @param {object} s           - device_service row
     * @param {object} allClusters - DeviceService.getAllClusters() snapshot
     * @param {object} attrDict    - Dictionaries.ATTRIBUTE_DICT
     * @returns {object} service POJO
     */
    buildServicePojo(s, allClusters, attrDict) {
        const ep = this.App.DeviceService.getEndpoint(s.endpoint_cid);

        // Per-service config, present on every service POJO. level_curve_cid is a
        // reference into the reusable App.Curve library ("brightness by time of
        // day"); the resolved name rides along for display.
        const level_curve_cid  = s.level_curve_cid ?? null;
        const level_curve_name = level_curve_cid
            ? (this.App.Curve?.getById(level_curve_cid)?.name ?? null)
            : null;
        // The per-instance service-image OVERRIDE, shipped RAW — never collapsed
        // with the type default below it.
        //
        // ★ It goes over the wire meaning exactly what the device_service column,
        // the DEVICE_UPDATE param and the DEVICE_UPDATED broadcast mean by it: the
        // override, or null for "no override". This used to ship pre-collapsed
        // with endpoint_type_dict.service_image, which made one field mean the
        // resolved image here and the override in the three places above — so the
        // Service Settings row and its picker, which are EDITORS, read a type
        // default as if the user had pinned it. The collapse now happens in one
        // place on the client (Icons.serviceImageKey), where every renderer
        // already goes; `service_image_default` below is the other half it needs.
        const service_image = s.service_image ?? null;

        const override = {
            user_override_seconds:   s.user_override_seconds ?? null,
            // Resolved server-side (null is Off, and gated on the service being
            // on/off and of an overridable type) so the client can draw the hold
            // icon and gate the hold-indicator row without re-deriving any of it:
            // true for the toggle latch and every timed window on a service that
            // can hold, false otherwise.
            override_engages_hold:   this.App.UserOverride.engagesHold(s.endpoint_cid, s.user_override_seconds ?? null),
            // The service or group lit while a hold lasts, as picked.
            override_indicator_cid:  s.override_indicator_cid ?? null,
            has_interlock:           this.App.Interlocks.has(s.endpoint_cid),
            level_curve_cid,
            level_curve_name,
            // Opt-in state verification ("Layer 3"): await the state-change echo
            // confirming a command reached its commanded value (default off).
            state_verification:      s.state_verification === 1,
            // Out of service, per service (migration 2009). INDEPENDENT of the
            // device-level `enabled` on the device POJO — a card shows both at
            // once and neither implies the other, so a client must read the two
            // separately. A service with no settings row is in service.
            //
            // Shipped as 0/1 rather than a boolean like state_verification just
            // above, deliberately: this is the same flag at a second level, and
            // `x.enabled === 0` has to mean the same thing whichever of the two
            // objects `x` is. Two spellings of one concept is how a client ends
            // up testing a boolean against 0 and silently reading every disabled
            // service as enabled.
            enabled:                 enabledFlag(s.enabled),
            // The kit this service is absorbed into, or null. Its card shows
            // through the kit's; its settings stay here, on its own page.
            kit_cid:                 this.App.Kit?.kitOf(s.endpoint_cid)?.kit_cid ?? null,
            kit_name:                this.App.Kit?.kitOf(s.endpoint_cid)?.name ?? null,
        };

        // Endpoint not yet in the in-memory index (mid-sync / removed) — return
        // the minimal shape the clients tolerate.
        if (!ep) {
            return {
                endpoint_cid:       s.endpoint_cid,
                endpoint_id:        null,
                endpoint_type_name: null,
                name:               s.name ?? null,
                primary_attrs:      [],
                has_watch_attrs:  false,
                has_commands:       false,
                on_off_cluster_cid: null,
                press_cluster_cid:  null,
                headline_cluster_id: null,
                control:            null,
                service_image,
                // No indexed endpoint, so no type entry to read a default from.
                // Present anyway: the field's absence and its null must not be
                // two different things to a client.
                service_image_default: null,
                calc_readings:      this.App.Calc?.forHost(s.endpoint_cid) ?? [],
                placements:         this.App.Placement?.forHost(s.endpoint_cid) ?? {},
                placement_order:    this.App.Placement?.orderFor(s.endpoint_cid) ?? [],
                ...override,
            };
        }

        const has_watch_attrs = this.hasWatchAttrs(ep, attrDict);
        const has_commands    = this.hasCommands(ep, attrDict);

        const dict_type_entry = this.App.Dictionaries?.ENDPOINT_TYPE_DICT?.[ep.protocol]?.[ep.endpoint_type_id];
        const dict_type_name  = dict_type_entry?.name ?? null;
        const dict_type_image = dict_type_entry?.service_image ?? null;

        return {
            endpoint_cid:           ep.endpoint_cid,
            endpoint_id:            ep.endpoint_id,
            endpoint_type_id:       ep.endpoint_type_id,
            endpoint_type_name:     ep.endpoint_type_name,
            endpoint_type_category: ep.endpoint_type_category,
            name:                   s.name ?? null,
            // The protocol's own name for this service, when it has one — read
            // live from the adapter, stored nowhere. `name` above is the SERVICE's
            // own — a person's, or one the server derived and marked "·" — and it
            // goes over the wire marked, because only the marker tells the client
            // which of the two it is holding. This is a name they already
            // gave the same hardware elsewhere (the Pi's audio device card), and
            // the display shows it in parentheses so two identical services are
            // told apart by something meaningful instead of an ordinal.
            provided_name:          this.App.adapterFor(ep.protocol)?.getServiceName?.(ep.endpoint_cid) ?? null,
            // Is THIS service reachable, independently of its device?
            //
            // ★ A THIRD, SEPARATE FLAG, and the same argument as `enabled` above:
            // the device POJO's `status` says whether the DEVICE answers, this
            // says whether the service does, and neither implies the other. A Pi
            // speaker is the case that forced it — the host cannot be offline
            // (it is the process asking) while the USB speaker it presents as a
            // service is unplugged. Reachability, never intent: a service the
            // user switched off is `enabled: 0` and still perfectly available.
            available:              this.App.DeviceService.isServiceAvailable(ep.endpoint_cid),
            // The custom control this type wears (endpoint_type_dict.control,
            // the CONTROL_REGISTRY key), or null for the generic image.
            control:                dict_type_entry?.control ?? null,
            // Canonical type key for type tests (pageContainerDetail's
            // 'Aggregator' skip). NOT an image name — see
            // Icons.serviceImageKey for why the type key stopped standing in for
            // one; `service_image_default` below is the type's image, or null.
            icon_name:              dict_type_name,
            primary_attrs:          this.buildPrimaryAttrs(ep, attrDict),
            // The calculated readings this service hosts (a reading on two
            // services lives on a kit instead — Calc.js).
            calc_readings:          this.App.Calc?.forHost(ep.endpoint_cid) ?? [],
            // What a person chose for where each reading shows; the client's
            // resolver fills in the catalog's defaults (utils/placements.js).
            placements:             this.App.Placement?.forHost(ep.endpoint_cid) ?? {},
            placement_order:        this.App.Placement?.orderFor(ep.endpoint_cid) ?? [],
            has_watch_attrs,
            has_commands,
            on_off_cluster_cid:     this.App.DeviceService.getOnOffClusterCid(ep.endpoint_cid),
            // The type's headline cluster — what a kit type's roles are filled
            // by (shared/KitTypes.js), known even while the device is offline.
            headline_cluster_id:    dict_type_entry?.primary_cluster_id ?? null,
            // An on/off cluster with no state (a garage opener): the service
            // gets a Press button that sends Toggle, not a power switch.
            press_cluster_cid:      this.App.DeviceService.getPressClusterCid(ep.endpoint_cid),
            service_image,                                   // the OVERRIDE (raw, may be null)
            service_image_default:  dict_type_image,         // the TYPE default under it
            // The type's ordered image-state rules (migrations 3024/3025) — the
            // only thing that picks an image variant — evaluated
            // on the client by shared/ImageStates.js against primary_attrs —
            // which live changes patch in place, so a variant decided here
            // would go stale at the first state change.
            image_states:           this.App.Dictionaries?.imageStatesOf(ep.protocol, ep.endpoint_type_id) ?? [],
            // Whether the type prints its headline under the picture — the
            // DEFAULT for what sits there (migration 3031; shared/ImageStates.js
            // typeCaptionsHeadline, read by client/src/utils/placements.js).
            headline_caption:       dict_type_entry?.headline_caption ?? 'auto',
            // Two more type-level flags (migration 2032), shipped off the same
            // dict entry so the client never re-derives them:
            //
            //   is_overridable — may a user override hold against autonomous
            //     control here? Gates the User Override card. The card is only
            //     the polite half; UserOverride.isSuppressed is what
            //     actually enforces it, so a stale client cannot grant an
            //     override the server will not honour.
            //   is_annunciator — does this service make noise? Suppresses the
            //     routine editor's "Don't wait" flag, because a per-output queue
            //     serialises plays and parallelism there would be a lie.
            //
            // plays_sound_library is the adapter's answer, not the type's
            // (ProtocolAdapter.playsSoundLibrary): a noise-maker may have no
            // Sound choice, or its own tones. It puts the Sounds link on the
            // service's page.
            //
            // ⚠ All three are absent from the minimal (unindexed endpoint) shape
            // above, which is safe only because that shape also carries
            // on_off_cluster_cid: null — every consumer gates on that first.
            is_overridable:         !!dict_type_entry?.is_overridable,
            is_annunciator:         !!dict_type_entry?.is_annunciator,
            plays_sound_library:    !!this.App.adapterFor(ep.protocol)?.playsSoundLibrary?.(ep.endpoint_cid),
            ...override,
        };
    }

    /**
     * Order a device's service rows by sort and identify the representative row.
     * There is no primary flag anymore: services come out in sort order and the
     * representative ("primary") is simply the first (lowest sort). Its name is
     * the device's display label, and the client treats services[0] as the hero.
     * Shared by getAll() and the single-device assembler in Commands.js.
     *
     * @param {object[]} rows - device_service rows (need endpoint_cid, sort)
     * @returns {{ services: object[], primary: object|null }}
     */
    orderServicesPrimaryFirst(rows) {
        const list = (rows ?? []).slice().sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
        return { services: list, primary: list[0] ?? null };
    }

    /**
     * Whether a device on this protocol can be unpaired from here — the adapter's
     * own answer (ProtocolAdapter.can_remove_node), shipped to the client so the
     * UI never has to know a protocol name to decide what the swipe does.
     *
     * An UNREGISTERED protocol answers true, not false. The two are different
     * failures with different fixes, and false has exactly one meaning: the
     * adapter says this protocol cannot unpair. A device whose adapter is simply
     * absent (e.g. Matter disabled) still goes down the remove path and gets the
     * handler's "No adapter registered" error, rather than being told its device
     * is paired in some vendor app.
     *
     * Shared by getAll() and the single-device assembler in command/Device.js so
     * both projections carry the same answer.
     *
     * @param {string|null} protocol
     * @returns {boolean}
     */
    canRemove(protocol) {
        const Adapter = protocol ? this.App.adapterFor(protocol) : null;
        return Adapter ? Adapter.can_remove_node : true;
    }

    // The projection's `mesh_network`, from the adapter's one rule (networkOf):
    // { name, selected, moving, target } — target the chosen network's name,
    // what a Move would put it on.
    _meshNetwork(protocol, node_id) {
        const Adapter = this.App.adapterFor(protocol);
        if (!Adapter?.can_choose_network) return null;
        const Network_ = Adapter.networkOf(node_id);
        const Target   = Adapter.selectedNetwork();
        return Network_
            ? { name: Network_.network ?? Network_.network_id, selected: Network_.selected,
                moving: Network_.moving, target: Target ? Target.network ?? Target.network_id : null }
            : null;
    }

    /**
     * ★★ THE DEVICE POJO — the one shape every client-facing device projection
     * returns, and the only place it is written down.
     *
     * There are two ways a device reaches a client: the LIST (getAll, batched
     * over every row) and the SINGLE fetch (DEVICE_GET/_assembleDevice, one
     * device with its own queries). Those two gather their inputs completely
     * differently and always will — batching is the whole point of one and
     * pointless in the other — but the SHAPE they hand back has to be identical,
     * so the shape lives here and the gathering stays with the callers.
     *
     * ⚠ THEY HAD DRIFTED IN SIX PLACES, and every one was invisible until
     * something read the wrong copy:
     *
     *   is_new, date_commissioned   list only — a single-device refresh dropped
     *                               them, so a renamed device silently left the
     *                               home page's "Newly Commissioned" queue
     *   is_bridge                   the list read the stored column; the single
     *                               fetch derived a substitute from the node,
     *                               because its SELECT never asked for the
     *                               column. That is the whole reason the second
     *                               derivation exists. (Both answers agreed on
     *                               every live row — checked before collapsing
     *                               them — so this is a consolidation, not a
     *                               behaviour change.)
     *   repeater_role               guarded on is_thread in one, on node in the
     *                               other
     *   importance fallback         a hardcoded 'notify' in one, DEFAULT_RESPONSE
     *                               in the other
     *
     * `offline_since` is a PARAMETER rather than something looked up here: the
     * list resolves it for every offline node in one grouped query and the
     * single fetch runs one query for itself. That is the gathering difference
     * the split exists for, and it is the only field it reaches.
     *
     * @param {object}  dev          - `device` row, INCLUDING is_bridge
     * @param {?object} node         - live DeviceService Node, or null if unindexed
     * @param {?object} node_row     - `node` row: importance, date_commissioned,
     *                                 offline_acked_since, commission_acked_at
     * @param {object[]} services    - already-built service POJOs
     * @param {?object} primary      - the primary service row
     * @param {?string} offline_since
     */
    buildDevicePojo({ dev, node, node_row, services, primary, offline_since = null }) {
        // From the cid when the node is not indexed: a device whose protocol is
        // not running, or that the protocol no longer lists, is still a device
        // of that protocol.
        const protocol  = node?.protocol ?? parseId(dev.node_cid).protocol ?? null;
        // Spoken for by the device's own service — see hardwareIdentity.
        const Hardware_ = this.App.Device.hardwareIdentity(
            primary?.endpoint_cid ?? services?.[0]?.endpoint_cid ?? dev.node_cid
        );
        // The mesh and the radio are the adapter's to name (ProtocolAdapter
        // isMeshNode / repeaterRole / signal_radio).
        const Adapter   = protocol ? this.App.adapterFor(protocol) : null;
        const is_thread = node ? !!Adapter?.isMeshNode(dev.node_cid) : false;
        const wifi_rssi = node ? this.App.DeviceService.getWifiRssi(dev.node_cid, protocol) : null;
        const battery_cid = node ? this.App.DeviceService.batteryCid(dev.node_cid, protocol) : null;

        return {
            device_cid:           dev.device_cid,
            // A device's name is its OWN row, at every service count. This used
            // to hand back the sole service's name instead — one of five copies
            // of that fork, and the one that mattered most because it is what
            // the client receives.
            name:                 dev.name ?? null,
            serial_number:        dev.serial_number ?? null,
            location_id:          dev.location_id,
            node_cid:             dev.node_cid,
            bridge_cid:           dev.bridge_cid,
            // What the hardware says it is → what an unnamed device falls back
            // to (hardwareName), the same input AutoName derives the stored name
            // from. The DEVICE's identity, not the node's: a bridged child's
            // node is its bridge's.
            reported_name:        Hardware_?.reported_name ?? null,
            vendor_name:          Hardware_?.vendor_name   ?? null,
            product_name:         Hardware_?.product_name  ?? null,
            primary_endpoint_cid: primary?.endpoint_cid ?? null,
            protocol,
            status:               node?.status ?? 2,
            // Whether the user has this device in service. Ships alongside
            // `status` rather than folded into it because the client has to tell
            // "dark because I switched it off" from "dark because it died" —
            // situationsForNode reads both, and only this one silences the
            // offline situation.
            enabled:              enabledFlag(node?.enabled),
            is_bridge:            dev.is_bridge ? 1 : 0,
            // A protocol that pairs in its own account cannot remove from here —
            // unless that account no longer lists it, when there is nothing left
            // to unpair and removing is forgetting our records (NODE_REMOVE asks
            // the vendor again before it does).
            can_remove:           this.canRemove(protocol) || !!this.App.SyncService?.isUnlisted(dev.node_cid),
            // One of the two operands of severity (the other is `status`). Both
            // go out as FACTS — the server never stamps a level, so a policy
            // edit costs a client re-render rather than a rebroadcast.
            importance:           node_row?.importance ?? DEFAULT_RESPONSE,
            // Newly-commissioned-and-not-yet-acknowledged (migration 0010):
            // drives the home page's setup queue. NULL = new; stamped on ack.
            is_new:               node_row?.commission_acked_at == null,
            // "First known to the system" — the fallback timestamp a card shows
            // ("Added <date>") when its primary attribute has no recorded change.
            date_commissioned:    node_row?.date_commissioned ?? null,
            offline_since,
            // WHY it is dark, when the answer is not "it stopped answering":
            //   protocol_down  its protocol is not running here at all
            //                  ({ protocol, reason: 'off'|'not_started', section })
            //   unlisted       the protocol's own list no longer has it
            // Either replaces the per-device offline issue — see ProtocolSwitch
            // and SyncService.isUnlisted.
            protocol_down:        this.App.ProtocolSwitch?.downReason(protocol) ?? null,
            unlisted:             this.App.SyncService?.isUnlisted(dev.node_cid) ?? false,
            // Acknowledged iff the stored ack matches THIS episode's
            // offline_since (migration 0007), so a re-offline always re-surfaces.
            offline_acked:        offline_since != null
                                  && node_row?.offline_acked_since === offline_since,
            wifi_rssi,
            // The band table that reading is judged on ('WiFi' | 'LoRa'):
            // -95 dBm is a good LoRa link and a weak Wi-Fi one.
            signal_radio:         wifi_rssi != null ? Adapter?.signal_radio ?? null : null,
            // Chartable telemetry the NODE carries rather than any of its
            // services. Device-level for exactly the reason wifi_rssi and
            // battery above are: it describes the unit, not one of the things
            // the unit does — and there is no service for it to ride in on.
            //
            // ⚠ THE NODE-OWNING DEVICE ONLY. A bridged child shares its parent's
            // node_cid but not its radio, so without this test every child
            // hanging off a bridge is handed the parent's series and the same
            // one chart is drawn once per device.
            node_telemetry_attrs: node && dev.bridge_cid == null
                                  ? this.buildNodeTelemetryAttrs(
                                        dev.node_cid, protocol,
                                        this.App.Dictionaries?.ATTRIBUTE_DICT)
                                  : [],
            is_thread,
            repeater_role:        is_thread ? Adapter.repeaterRole(dev.node_cid) : null,
            // Which radio network it is on, and whether that is the one this
            // server chose: { name, selected, moving }. `selected` null is
            // "cannot tell" — no warning shown for it. The node-owning device
            // only: a bridged child rides its bridge's radio.
            mesh_network:         is_thread && node && dev.bridge_cid == null
                                  ? this._meshNetwork(protocol, node.node_id) : null,
            // The WEAKEST hop on the mesh path to the border router, from the
            // last walk — a mesh device's answer to wifi_rssi. The chart key is
            // sent only once a reading exists, so no empty chart is offered.
            mesh_rssi:            is_thread ? this.App.DeviceService.getMeshSignal(dev.node_cid)?.rssi ?? null : null,
            mesh_signal_cid:      is_thread && this.App.TelemetryLog?.hasReported(this.App.DeviceService.meshSignalCid(dev.node_cid))
                                  ? this.App.DeviceService.meshSignalCid(dev.node_cid) : null,
            battery:              node ? this.App.DeviceService.getBatteryLevel(dev.node_cid, protocol) : null,
            // The battery's history, behind its badge — sent only once a
            // reading exists, as mesh_signal_cid is.
            battery_cid:          battery_cid && this.App.TelemetryLog?.hasReported(battery_cid) ? battery_cid : null,
            // Whether the device page offers Identify — the cluster the command
            // itself would send to (DeviceService.identifyCluster).
            can_identify:         !!this.App.DeviceService.identifyCluster((services || []).map(s => s.endpoint_cid)),
            services,
        };
    }

    /**
     * Return every device with its services and all per-service fields the
     * home-screen card needs (no further server calls required from the client).
     *
     * Joins the live DeviceService indexes for protocol/runtime info — DB only
     * holds the persistent user-facing fields (location_id, grouping). A device's
     * name + primary_endpoint_cid are derived from its primary service.
     */
    async getAll() {
        const device_rows = await this.App.Database.all(
            `SELECT device_cid, name, serial_number, location_id, node_cid, bridge_cid, is_bridge FROM device`
        );
        const service_rows = await this.App.Database.all(
            `SELECT ${SERVICE_POJO_COLUMNS}`
        );

        // importance is an admin-set node flag — the second operand of every
        // severity lookup, inherited by every watch, routine and alert that
        // references this device. date_commissioned ("first known to the system") is the
        // fallback timestamp a card shows ("Added <date>") when its primary
        // attribute has no recorded change yet. Both come from the DB — the
        // in-memory node is built from protocol data, which carries no commission
        // date for protocols whose nodes simply appear (YoLink). Batch-loaded so
        // the list stays one query, not one per node.
        // ONE map of the whole row, not four of its columns. buildDevicePojo
        // reads the fields it wants; splitting them out here meant every field
        // it gained needed a fifth map, and the single-device path — which has
        // the row in hand — silently answered differently for the two nobody
        // remembered to add.
        const node_rows      = await this.App.Database.all(`SELECT node_cid, importance, date_commissioned, offline_acked_since, commission_acked_at FROM node`);
        const nodeRowByCid   = new Map(node_rows.map(r => [r.node_cid, r]));

        const servicesByDevice = new Map();
        for (const r of service_rows) {
            if (!servicesByDevice.has(r.device_cid)) servicesByDevice.set(r.device_cid, []);
            servicesByDevice.get(r.device_cid).push(r);
        }

        const allClusters = this.App.DeviceService.getAllClusters();
        const attrDict    = this.App.Dictionaries?.ATTRIBUTE_DICT;

        // offline_since is resolved BEFORE the POJOs are built, because the
        // shape now takes it as an input rather than having it stamped on
        // afterwards. Still one grouped query for every offline node — the
        // batching this path exists for is untouched; only where its answer is
        // handed over has moved.
        const offlineNodeCids = [...new Set(device_rows
            .map(d => d.node_cid)
            .filter(nc => (this.App.DeviceService.getNode(nc)?.status ?? 2) !== 1))];
        const sinceByNode = new Map();
        if (offlineNodeCids.length > 0) {
            const placeholders = offlineNodeCids.map(() => '?').join(',');
            const rows = await this.App.Database.all(
                `SELECT target_cid, MAX(timestamp) AS ts FROM event_log
                  WHERE event_type = ? AND new_value = 'offline'
                    AND target_cid IN (${placeholders})
                  GROUP BY target_cid`,
                [LOG_EVENT.NODE_STATUS, ...offlineNodeCids]
            );
            for (const r of rows) sinceByNode.set(r.target_cid, r.ts);
        }

        const devices = [];
        for (const dev of device_rows) {
            const node = this.App.DeviceService.getNode(dev.node_cid);

            const { services: rawServices, primary } =
                this.orderServicesPrimaryFirst(servicesByDevice.get(dev.device_cid));
            const services = rawServices.map(s => this.buildServicePojo(s, allClusters, attrDict));

            devices.push(this.buildDevicePojo({
                dev,
                node,
                node_row: nodeRowByCid.get(dev.node_cid) ?? null,
                services,
                primary,
                offline_since: (node?.status ?? 2) !== 1
                    ? (sinceByNode.get(dev.node_cid) ?? null)
                    : null,
            }));
        }

        // Attach the most recent attribute_change timestamp to each service.
        const allEpCids = devices.flatMap(d =>
            d.services.filter(s => s.endpoint_id > 0 && s.endpoint_cid).map(s => s.endpoint_cid)
        );
        const { byEndpoint, byAttr } = await this.getLastChangedMap(allEpCids);
        for (const dev of devices) {
            for (const svc of dev.services) {
                svc.last_changed = byEndpoint.get(svc.endpoint_cid) ?? null;
                // Node-level first-seen, denormalised onto every service so the
                // card can fall back to it ("Added <date>") with no prop plumbing;
                // group/kit members reuse these service objects and inherit it.
                // Read back off the POJO, which is where buildDevicePojo put it.
                svc.date_commissioned = dev.date_commissioned ?? null;
                this.stampPrimaryAttrTimestamps(svc.primary_attrs, byAttr);
            }
        }

        return devices;
    }

    /**
     * Build a device-shaped POJO for a GROUP.
     *
     * A group's members live on real devices elsewhere. We surface the group to
     * the client as a synthetic "device" whose services ARE those members, so
     * the existing multi-service device card and detail page render it with no
     * group-specific layout. Member services are pulled straight from the
     * already-assembled `devices` list (getAll output), so live values, icons
     * and last_changed flow through with zero re-query.
     *
     * ★ Kits used to share this builder, when a kit was a card of its members'
     * cards. A kit is ONE service now (buildKitDevice) — the two stopped
     * looking alike, which was the whole reason for one builder. `kind` stays a
     * parameter so the POJO's flag and the log line keep saying what they are.
     *
     * @param {object}   Container   - { name, members: [member_cid] } plus its own cid
     * @param {object[]} devices     - assembled device list from getAll()
     * @param {object}   Spec
     * @param {string}   Spec.device_cid  - the container's cid
     * @param {string}   Spec.kind        - 'group' | 'kit'; becomes is_group / is_kit
     * @param {Function} Spec.endpointOf  - member cid → the endpoint_cid it names
     * @param {Function} [Spec.annotate]  - (svc, member_cid) → extra fields on that member
     * @returns {object} device-shaped POJO
     */
    _buildContainerDevice(Container, devices, { device_cid, kind, endpointOf, annotate }) {
        const byEndpoint = _servicesByEndpoint(devices);

        const services = [];

        for (const member_cid of (Container.members || [])) {
            const found = byEndpoint.get(endpointOf(member_cid));
            if (!found) {
                // Say so. Skipping quietly is what hid a dead member from the UI
                // while the routine engine kept commanding it — the container
                // looked fine and only a failed routine ever revealed the
                // difference. The reference sweep (CidReferences) should have
                // removed it.
                log(this.App, 'WARN', 'Device',
                    `${kind === 'kit' ? 'Kit' : 'Group'} "${Container.name}" has an ` +
                    `unresolvable member — ${member_cid}`);
                continue;
            }
            const { svc, dev } = found;

            services.push({
                ...svc,
                ...(annotate?.(svc, member_cid) ?? {}),
                device_name:   dev.name ?? null,
                location_id:   dev.location_id ?? null,
                // Per-member chrome: a container is NOT the member's native
                // device card, so each member renders as a standalone
                // single-service card and needs its own parent-device status
                // and badges.
                status:        dev.status,
                protocol:      dev.protocol ?? null,
                is_thread:     dev.is_thread ?? null,
                repeater_role: dev.repeater_role ?? null,
                mesh_network:  dev.mesh_network ?? null,
                battery:       dev.battery ?? null,
                wifi_rssi:     dev.wifi_rssi ?? null,
                signal_radio:  dev.signal_radio ?? null,
                mesh_rssi:     dev.mesh_rssi ?? null,
                offline_since: dev.offline_since ?? null,
                protocol_down: dev.protocol_down ?? null,
                unlisted:      dev.unlisted ?? false,
                importance:    dev.importance ?? 'notify',
                // The member's DEVICE flag (a bridged child's is its bridge's).
                // `enabled` above is only the service's own, and a service on a
                // disabled device is out of service whatever that one says.
                device_enabled: dev.enabled,
            });
        }

        return {
            device_cid,
            name:                 Container.name,
            [`is_${kind}`]:       true,
            node_cid:             null,
            bridge_cid:           null,
            primary_endpoint_cid: null,
            protocol:             null,
            location_id:          null,
            status:               containerStatus(services),
            // A container has no response of its own — nobody configures one on
            // a group or a kit — so it INHERITS the loudest of its members, the
            // same way a watch inherits from the devices it touches. Without
            // this the field was simply absent and resolveResponse() fell back
            // to the default, so a container made entirely of "Ignore" devices
            // still went dark with a warning and a level-2 edge. Matching
            // `status` above, which is likewise a rollup of the members rather
            // than a fact about the container.
            importance:           inheritResponse(services.map(s => s.importance)),
            services,
        };
    }

    /**
     * A Group as a device. Members are CLUSTERS spread across real devices, so
     * each is annotated with its own cluster_cid (needed to remove it), and the
     * group carries the shared cluster type that drives the watch editor's Turn
     * On / Turn Off availability — the same field GROUP_GET_ALL annotates.
     *
     * @param {object}   group   - { cluster_group_cid, name, members: [cluster_cid] }
     * @param {object[]} devices - assembled device list from getAll()
     * @returns {object} device-shaped POJO with is_group: true
     */
    buildGroupDevice(group, devices) {
        let cluster_system_name = null;

        const Device_ = this._buildContainerDevice(group, devices, {
            device_cid: group.cluster_group_cid,
            kind:       'group',
            endpointOf: (cluster_cid) => parseId(cluster_cid).endpoint_cid,
            annotate:   (svc, cluster_cid) => {
                if (!cluster_system_name) {
                    cluster_system_name = (svc.primary_attrs || [])
                        .find(a => a.cluster_cid === cluster_cid)?.cluster_system_name ?? null;
                }
                return { member_cluster_cid: cluster_cid };
            },
        });

        Device_.cluster_system_name = cluster_system_name;
        Device_.group_reading = this._groupReading(group, Device_.services);
        return Device_;
    }

    /**
     * The reading a group's members share — their headline — as the group's
     * Readings sheet sets its Ranges on: "Group.<uuid>:<attr_id>", fitted by
     * App.Range to what EVERY member can be.
     * Null for an empty group, or one whose members share no reading.
     *
     * @param {object}   group
     * @param {object[]} services - the group's member services, as projected
     */
    _groupReading(group, services) {
        const first = services[0];
        const attr  = (first?.primary_attrs || [])
            .find(a => a.cluster_cid === first.member_cluster_cid && a.is_primary);
        if (!attr) return null;
        const value_cid = withAttrSuffix(group.cluster_group_cid, attr.attribute_id);
        const reading   = this.App.Range?.readingOf(value_cid);
        if (!reading) return null;
        return {
            value_cid,
            cluster_id:          attr.cluster_id,
            attribute_id:        attr.attribute_id,
            cluster_system_name: attr.cluster_system_name,
            system_name:         attr.system_name,
            type:                reading.type,
            unit:                reading.unit,
            is_telemetry:        services.every(s => (s.primary_attrs || [])
                .some(a => a.cluster_cid === s.member_cluster_cid && a.is_primary && a.is_telemetry)),
            band:                this.App.Range?.bandOf(value_cid) ?? null,
        };
    }

    /**
     * A Kit as a device: ONE synthesized service surfacing every member's
     * readings, events and controls as if they were one service
     * (design/Ranges_Design.md §5.5).
     *
     * ★★ REFERENCES, NOT COPIES OF MEANING. Each member attribute keeps its own
     * cluster_cid, so a control on the kit commands the member, a Range on it is
     * the member's Range, and the live patches that key on cluster_cid reach the
     * kit's copy like any other. Each is marked with the member it came from
     * (`member_endpoint_cid`), and named by that member when two share it.
     *
     * What is the kit's own: its name, location (NULL = the first member's),
     * the type it looks like (NULL = the first member's), its placements, and
     * its calculated readings — beside which the members' own calculated
     * readings are shown, since their cards are absorbed into this one.
     *
     * A power button only when exactly ONE member can be switched: with two,
     * the card cannot know which was meant, and the page shows each member's
     * controls under its label instead.
     *
     * @param {object}   Kit_    - App.Kit item
     * @param {object[]} devices - assembled device list from getAll()
     * @returns {object} device-shaped POJO with is_kit: true and one service
     */
    buildKitDevice(Kit_, devices) {
        const byEndpoint = _servicesByEndpoint(devices);

        const parts = [];
        for (const endpoint_cid of (Kit_.members || [])) {
            const found = byEndpoint.get(endpoint_cid);
            if (!found) {
                // Never in silence — see _buildContainerDevice.
                log(this.App, 'WARN', 'Device',
                    `Kit "${Kit_.name}" has an unresolvable member — ${endpoint_cid}`);
                continue;
            }
            parts.push(found);
        }
        const first = parts[0] ?? null;

        // ★ THE KIT'S TYPE DECIDES (design/Kit_Types_Design.md): its picture,
        // its image rules and its headline, as any device's type does.
        const KitType_ = this.App.Kit?.typeOf(Kit_.kit_cid) ?? null;
        const Type_    = this.App.Dictionaries?.ENDPOINT_TYPE_DICT?.[KIT_PROTOCOL]?.[Kit_.endpoint_type_id] ?? null;
        const clusters = parts.map(p => p.svc.headline_cluster_id ?? null);

        // ★ THE HEADLINE MEMBER GOES FIRST, AND ITS HEADLINE IS THE KIT'S. The
        // headline is what a service is ABOUT — the reading the type's image
        // rules test, its "last changed" — so it is the member the type names
        // (KitTypes.headlineCluster: the type's own cluster, else the first in
        // role order). First, because a control reads its reading by name.
        const head      = headlineCluster(KitType_, clusters.filter(c => c != null));
        const look_part = parts.find(p => p.svc.headline_cluster_id === head) ?? first;
        const ordered = look_part ? [look_part, ...parts.filter(p => p !== look_part)] : parts;

        // ★ A READING TWO MEMBERS SHARE is named by its member (an air
        // thermometer and a pipe probe both read Temperature). The member's own
        // service name does it — renamed on its device page, one name
        // everywhere — so a kit needs no labels of its own (migration 3042).
        const seen = new Map();
        for (const { svc } of ordered) {
            for (const a of svc.primary_attrs || []) {
                const key = `${parseId(a.cluster_cid ?? '').cluster_id}.${a.attribute_id}`;
                seen.set(key, (seen.get(key) ?? 0) + 1);
            }
        }
        const shared = a => seen.get(`${parseId(a.cluster_cid ?? '').cluster_id}.${a.attribute_id}`) > 1;
        const memberName = svc => stripAutoName(svc.name)
            || formatPascalCase(svc.endpoint_type_name ?? '') || null;

        const primary_attrs = ordered.flatMap(({ svc }) =>
            (svc.primary_attrs || []).map(a => ({
                ...a,
                is_primary:          svc === look_part.svc && !!a.is_primary,
                member_endpoint_cid: svc.endpoint_cid,
                member_name:         shared(a) ? memberName(svc) : null,
                // This member's own headline, whatever the kit's is — a chip
                // by default (utils/placements.js).
                member_headline:     !!a.is_primary,
            })));

        const switchable = parts.filter(p => p.svc.on_off_cluster_cid && !p.svc.press_cluster_cid);
        const pressable  = parts.filter(p => p.svc.press_cluster_cid);
        // ★ OPERABLE: one member that can only be pressed (an opener) and a
        // headline that is a TWO-STATE reading (a door) — the kit's toggle is
        // then kit.operate, the press guarded by and proven on that reading
        // (Kit.operate is the rule; this answers the same question for the card).
        const head_attr = look_part?.svc.primary_attrs?.find(a => a.is_primary) ?? null;
        const operable  = pressable.length === 1 && !!head_attr && look_part !== pressable[0]
            && new Set(Object.values(this.App.Dictionaries?.adapterValues(
                parseId(look_part.svc.endpoint_cid).protocol, head_attr.cluster_id, head_attr.attribute_id,
                look_part.svc.endpoint_type_id) ?? {}).map(R_ => String(R_.internal_value))).size === 2;

        const service = {
            endpoint_cid:           Kit_.kit_cid,
            endpoint_id:            null,
            endpoint_type_id:       Kit_.endpoint_type_id ?? null,
            endpoint_type_name:     Type_?.name ?? null,
            endpoint_type_category: look_part?.svc.endpoint_type_category ?? null,
            name:                   Kit_.name,
            provided_name:          null,
            available:              parts.some(p => p.svc.available !== false),
            icon_name:              Type_?.name ?? null,
            control:                Type_?.control ?? null,
            primary_attrs,
            calc_readings:          [
                ...(this.App.Calc?.forHost(Kit_.kit_cid) ?? []),
                ...parts.flatMap(p => p.svc.calc_readings || []),
            ],
            has_watch_attrs:        parts.some(p => p.svc.has_watch_attrs),
            has_commands:           parts.some(p => p.svc.has_commands),
            on_off_cluster_cid:     switchable.length === 1 ? switchable[0].svc.on_off_cluster_cid : null,
            press_cluster_cid:      pressable.length === 1 ? pressable[0].svc.press_cluster_cid : null,
            kit_operable:           operable,
            service_image:          null,
            service_image_default:  Type_?.service_image ?? null,
            image_states:           this.App.Dictionaries?.imageStatesOf(KIT_PROTOCOL, Kit_.endpoint_type_id) ?? [],
            headline_caption:       Type_?.headline_caption ?? 'auto',
            placements:             this.App.Placement?.forHost(Kit_.kit_cid) ?? {},
            placement_order:        this.App.Placement?.orderFor(Kit_.kit_cid) ?? [],
            // Settings belong to each member's own service page (behind its
            // device page), never to the kit.
            is_overridable:          false,
            is_annunciator:          false,
            plays_sound_library:     false,
            user_override_seconds:   null,
            override_engages_hold:   false,
            override_indicator_cid:  null,
            has_interlock:           parts.some(p => p.svc.has_interlock) || this.App.Interlocks.has(Kit_.kit_cid),
            level_curve_cid:         null,
            level_curve_name:        null,
            state_verification:      false,
            enabled:                 1,
            kit_cid:                 null,
        };

        return {
            device_cid:           Kit_.kit_cid,
            name:                 Kit_.name,
            is_kit:               true,
            node_cid:             null,
            bridge_cid:           null,
            primary_endpoint_cid: Kit_.kit_cid,
            protocol:             null,
            location_id:          Kit_.location_id ?? first?.dev.location_id ?? null,
            // The kit's OWN choice, NULL while it follows its first member — the
            // editor needs to tell the two apart, which location_id cannot.
            kit_location_id:      Kit_.location_id ?? null,
            // Online while any member answers; the card says how many do not.
            status:               containerStatus(parts.map(p => ({ status: p.dev.status }))),
            offline_members:      parts.filter(p => p.dev.status !== 1).length,
            // What keeps it from being a whole kit of its type — a member gone
            // (removed, re-paired away) — or null (Broken.js, Current Issues).
            kit_problem:          kitProblem(KitType_, clusters.filter(c => c != null)),
            importance:           inheritResponse(parts.map(p => p.dev.importance ?? 'notify')),
            enabled:              1,
            // Who is in it, in order — references only. A member's live state is
            // read from its own device in the list, never from a copy here.
            members:              parts.map(p => ({
                endpoint_cid: p.svc.endpoint_cid,
                device_cid:   p.dev.device_cid,
                node_cid:     p.dev.node_cid,
            })),
            services:             [service],
        };
    }


    /**
     * Build the last-changed timestamps for a set of endpoints, at TWO
     * granularities from one batch query:
     *
     *   • byAttr     — target_cid (`cluster_cid.attribute_id`) → its own most
     *     recent change. The honest per-attribute timestamp: a displayed
     *     attribute value is paired with the exact moment THAT attribute last
     *     changed, never a sibling's (a leak sensor's "no leak" reading must not
     *     borrow the WiFi-RSSI or battery report time).
     *   • byEndpoint — endpoint_cid → most recent change across ALL its
     *     attributes. The endpoint-level rollup, used where a single service
     *     "last updated" is wanted rather than a specific attribute's.
     *
     * Centralised so getAll(), the DEVICE_GET single-device assembler, and
     * DEVICE_SYNC_STATE all derive both identically. stampPrimaryAttrTimestamps()
     * consumes byAttr; callers wanting the rollup read byEndpoint.
     *
     * @param {string[]} endpoint_cids
     * @returns {Promise<{ byEndpoint: Map<string,string>, byAttr: Map<string,string> }>}
     */
    async getLastChangedMap(endpoint_cids) {
        const byEndpoint = new Map();
        const byAttr     = new Map();
        const epCids = [...new Set((endpoint_cids || []).filter(Boolean))];
        if (epCids.length === 0) return { byEndpoint, byAttr };

        const patterns    = epCids.map(ep => `${ep}.%`);
        const whereClause = patterns.map(() => 'target_cid LIKE ?').join(' OR ');

        // Fold a result set's per-target_cid timestamps into both maps, keeping
        // the most recent. ISO timestamps compare correctly as strings.
        const merge = (rows) => {
            for (const row of rows) {
                if (!row.last_changed) continue;
                const { endpoint_cid: ep_cid, depth } = parseId(row.target_cid);
                if (depth < 4) continue;
                // Per-attribute: target_cid is already the attribute cid.
                const curAttr = byAttr.get(row.target_cid);
                if (!curAttr || row.last_changed > curAttr) byAttr.set(row.target_cid, row.last_changed);
                // Per-endpoint rollup.
                const curEp = byEndpoint.get(ep_cid);
                if (!curEp || row.last_changed > curEp) byEndpoint.set(ep_cid, row.last_changed);
            }
        };

        try {
            // "Last updated" must span BOTH stores: discrete attribute changes live
            // in event_log, but continuous sensor readings (is_telemetry=1:
            // temperature, humidity, illuminance, …) live in the telemetry table.
            // Considering only event_log left telemetry-only services (e.g. a
            // humidity sensor) with no timestamp at all.
            const [eventRows, telemetryRows] = await Promise.all([
                this.App.Database.all(
                    `SELECT target_cid, MAX(timestamp) AS last_changed
                     FROM event_log
                     WHERE event_type = ? AND (${whereClause})
                     GROUP BY target_cid`,
                    [LOG_EVENT.ATTRIBUTE_CHANGE, ...patterns]
                ),
                this.App.Database.all(
                    `SELECT target_cid, MAX(recorded_at) AS last_changed
                     FROM telemetry
                     WHERE ${whereClause}
                     GROUP BY target_cid`,
                    patterns
                ),
            ]);
            merge(eventRows);
            merge(telemetryRows);
        } catch { /* non-fatal — callers default last_changed to null */ }

        return { byEndpoint, byAttr };
    }

    /**
     * Stamp each primary-attr entry with its OWN last-changed timestamp from a
     * getLastChangedMap byAttr map, so a displayed value carries the moment that
     * exact attribute changed — never a sibling attribute's. null when the
     * attribute has no recorded history (we show no time rather than a wrong one).
     *
     * @param {object[]} primary_attrs
     * @param {Map<string,string>} byAttr
     */
    stampPrimaryAttrTimestamps(primary_attrs, byAttr) {
        for (const attr of primary_attrs || []) {
            attr.last_changed = byAttr.get(`${attr.cluster_cid}.${attr.attribute_id}`) ?? null;
        }
    }
}

// endpoint_cid → { svc, dev } over the assembled device list — what a group or a
// kit resolves its members against. Real devices only: a container's services
// are not members of anything.
function _servicesByEndpoint(devices) {
    const byEndpoint = new Map();
    for (const dev of devices || []) {
        if (dev.is_group || dev.is_kit) continue;
        for (const svc of (dev.services || [])) {
            if (svc.endpoint_cid) byEndpoint.set(svc.endpoint_cid, { svc, dev });
        }
    }
    return byEndpoint;
}
