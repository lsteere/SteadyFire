// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DATA FUNCTIONS
// ============================================================================
// Application-level data access for protocol adapters.
// Handles dictionary loading and lookup queries.
//
// Dictionary loading will eventually move to a DictionaryCache class.
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { SERVICE_RANK_DEFAULT } from '../../../shared/ImageStates.js';
import { KIT_PROTOCOL } from '../../../shared/KitTypes.js';

/**
 * May this attribute be offered as a WATCH SOURCE? The one rule, read by every
 * picker and eligibility check (command/_shared.js _resolveEndpointAttrRows
 * among them).
 *
 * Two different questions, both of which must say yes: suppress_watch is a
 * curation CHOICE; is_fixed is a spec FACT — the device declares the value once
 * and it never changes, so a watch on it could never fire (migration 3018).
 * A missing dictionary row is offered, as before.
 *
 * @param {object|undefined} Attr_ - an ATTRIBUTE_DICT row
 * @returns {boolean}
 */
export function offeredToWatches(Attr_) {
    return !Attr_?.suppress_watch && !Attr_?.is_fixed;
}

// Rows a dictionary must NOT put in front of the runtime, by table.
//
// `cluster_command_dict` holds both halves of a request/reply pair, and since
// migration 2065 it can hold both at the same command id. Only the client half
// is a command anything may SEND; the server half is a shape we decode when it
// comes back. Loading both would put them in the same in-memory slot — the
// exact collision the migration removed from the table.
const _DICT_FILTER = {
    cluster_command_dict: "direction = 'client'",
};

// The catalog names server code looks ids up by — the protocols' shared
// vocabulary (Matter's names; YoLink's catalog uses them too), declared ONCE
// and resolved through clusterId / attributeId / endpointTypeId.
//
// ★ A LOOKUP BY NAME FAILS SILENTLY: a misspelt name finds nothing and the
// feature behind it just switches off. That is how the live Wi-Fi badge never
// moved — it matched 'WiFiNetworkDiagnostics' / 'Rssi', names no catalog has.
// So every name here is checked at boot (_auditCatalogNames): one that NO
// protocol's catalog has is a typo, and is reported. A protocol lacking one
// only lacks that thing — Local has no battery.
//
// ★ RESOLVED PER PROTOCOL. These were once cached for whichever protocol asked
// first, so a Local or YoLink device asked first switched Wi-Fi or battery off
// for every protocol until the next restart.
//
// A name only one protocol has is not shared vocabulary and does not belong
// here: whether a node is on a Thread mesh is MatterAdapter's (isMeshNode).
export const CATALOG_NAME = Object.freeze({
    POWER_SOURCE:     { cluster: 'PowerSource' },
    BAT_PERCENT:      { cluster: 'PowerSource', attribute: 'BatPercentRemaining' },
    BAT_CHARGE_LEVEL: { cluster: 'PowerSource', attribute: 'BatChargeLevel' },
    WIFI_DIAG:        { cluster: 'Wi-FiNetworkDiagnostics' },
    WIFI_RSSI:        { cluster: 'Wi-FiNetworkDiagnostics', attribute: 'RSSI' },
    // The cluster AND the command sent to it — the audit checks the pair.
    IDENTIFY:         { cluster: 'Identify', command: 'Identify' },
    AGGREGATOR:       { endpoint_type: 'Aggregator' },
});

export class Dictionaries {
    constructor(app) {
        this.app = app;
        // `${protocol}|${what}` → id, or null when that protocol has none.
        // Cleared whenever a dictionary is (re)loaded — the catalog editor
        // reloads at runtime.
        this.NAME_IDS = new Map();
    }

    // ========================================================================
    // DICTIONARY LOADING
    // ========================================================================

    /**
     * Warn about any device type whose HEADLINE is a fixed attribute.
     *
     * The headline (primary_attribute_id) is what a card shows in place of
     * missing artwork and what its state text reads. A fixed attribute never
     * changes, so the card shows a constant — a generic switch showed "2", its
     * NumberOfPositions. Logged, not refused: the catalog editor can set it and
     * the device still works; the card is just saying nothing useful.
     */
    _auditFixedHeadlines() {
        for (const [protocol, Types_] of Object.entries(this.ENDPOINT_TYPE_DICT ?? {})) {
            for (const Type_ of Object.values(Types_)) {
                if (Type_.primary_cluster_id == null) continue;
                const Attr_ = this.ATTRIBUTE_DICT?.[protocol]?.[Type_.primary_cluster_id]?.[Type_.primary_attribute_id ?? 0];
                if (Attr_?.is_fixed) {
                    log(this.app, 'WARN', 'Dictionaries',
                        `${protocol} ${Type_.name}: headline attribute ${Attr_.name} is fixed by spec — ` +
                        `its card shows a value that never changes. Choose another in the Device Catalog.`);
                }
            }
        }
    }

    async loadAllDictionaries() {
        await this.loadDictionary('endpoint_type_dict',
            ['protocol', 'endpoint_type_id']);

        // Ordered image-state rules per type — read through imageStatesOf().
        await this.loadDictionary('endpoint_type_image_dict',
            ['protocol', 'endpoint_type_id', 'sort']);

        // Kit types: which services fill each role, and the calculated
        // attributes a type makes — read through kitTypes().
        await this.loadDictionary('kit_type_role_dict',
            ['endpoint_type_id', 'role']);
        await this.loadDictionary('kit_type_role_cluster_dict',
            ['endpoint_type_id', 'role', 'cluster_id']);
        // The safety interlocks a kit type builds in (migration 5027) — read
        // through kitTypes() as `interlocks`, by Interlocks._kitRules.
        await this.loadDictionary('kit_type_interlock_dict',
            ['endpoint_type_id', 'sort']);
        // What network Thread radios announce themselves as (migration 5032)
        // — read through threadRadioServices().
        await this.loadDictionary('thread_radio_service_dict',
            ['service']);

        await this.loadDictionary('cluster_dict',
            ['protocol', 'cluster_id']);

        await this.loadDictionary('attribute_dict',
            ['protocol', 'cluster_id', 'attribute_id']);

        this._auditFixedHeadlines();

        // ====================================================================
        // RUNTIME RESOLUTION DICTIONARIES
        // ====================================================================
        // These two dictionaries are loaded so that all attribute value
        // resolution in ValueResolver is fully synchronous at runtime —
        // no live DB queries are made during event processing.
        //
        // CLUSTER_ADAPTER_DICT key structure:
        //   [protocol][cluster_id][attribute_id][inbound_value]
        //   → { full row }   (access .internal_value, .hot_value, etc.)
        //
        // CLUSTER_TYPE_DICT key structure:
        //   [protocol][cluster_id][type]
        //   → { full row }   (access .type_kind)
        //
        // CLUSTER_TYPE_DICT is needed to distinguish bitmap attributes from
        // enum/boolean attributes inside resolveMapped() without a DB
        // round-trip: bitmap decomposition requires a different code path than
        // the direct single-row inbound_value lookup used for enums/booleans.
        // ====================================================================

        await this.loadClusterAdapterDict();

        await this.loadDictionary('cluster_type_def_dict',
            ['protocol', 'cluster_id', 'type']);

        await this.loadDictionary('cluster_command_dict',
            ['protocol', 'cluster_id', 'command_id']);

        // A command's ARGUMENTS, by direction ('client' = what we send,
        // 'server' = the fields of a device's reply). Under a thousand rows;
        // read through commandArgs below, so nothing queries the table.
        await this.loadDictionary('cluster_command_arg_dict',
            ['protocol', 'direction', 'cluster_id', 'command_id', 'argument_id']);

        await this.loadReplyDict();

        await this.loadClusterBitDict();

        // ====================================================================
        // CLUSTER EVENT DICTIONARIES
        // ====================================================================
        // A protocol cluster EVENT arrives as a bag of anonymous numbers. These
        // three turn it into something nameable without a DB round-trip, which
        // is the same constraint the runtime resolution dictionaries above are
        // loaded for: event handling must stay synchronous.
        //
        //   CLUSTER_EVENT_DICT        [protocol][cluster_id][event_id]
        //                             → the event itself (name, log_changes)
        //   CLUSTER_EVENT_FIELD_DICT  [protocol][cluster_id][event_id][field_id]
        //                             → one field (name, type) in payload order
        //   CLUSTER_TYPE_VALUE_DICT   [protocol][cluster_id][type][item_id]
        //                             → the NAME of an enum value
        //
        // ⚠ The key column is `event_id`, not `id`. These loaders sat commented
        // out for weeks keyed on a column that does not exist, so restoring them
        // as written would have thrown on the first boot.
        await this.loadDictionary('cluster_event_dict',
            ['protocol', 'cluster_id', 'event_id']);

        await this.loadDictionary('cluster_event_field_dict',
            ['protocol', 'cluster_id', 'event_id', 'field_id']);

        // Not attribute-scoped like CLUSTER_ADAPTER_DICT: an event field names
        // its TYPE ('OperationSourceEnum'), so the lookup is by type, not by the
        // attribute that happens to share the vocabulary.
        await this.loadDictionary('cluster_type_value_dict',
            ['protocol', 'cluster_id', 'type', 'item_id']);

        this._auditCatalogNames();
    }

    /**
     * Report every CATALOG_NAME that no protocol's catalog has — a typo, and
     * whatever looks it up is silently off.
     */
    _auditCatalogNames() {
        const protocols = [...new Set([
            ...Object.keys(this.CLUSTER_DICT ?? {}),
            ...Object.keys(this.ENDPOINT_TYPE_DICT ?? {}),
        ])];
        for (const [key, Name_] of Object.entries(CATALOG_NAME)) {
            const found = protocols.some(protocol =>
                  Name_.endpoint_type ? this.endpointTypeId(protocol, Name_) != null
                : Name_.attribute     ? this.attributeId(protocol, Name_) != null
                : Name_.command       ? this.commandId(protocol, Name_) != null
                :                       this.clusterId(protocol, Name_) != null);
            if (!found) {
                log(this.app, 'WARN', 'Dictionaries',
                    `Catalog name ${key} (${Object.values(Name_).join(' · ')}) is in no protocol's catalog — ` +
                    `whatever looks it up is switched off. A typo in CATALOG_NAME, or a renamed catalog row.`);
            }
        }
    }

    // ========================================================================
    // LOOKUP HELPERS
    // ========================================================================

    /**
     * A CATALOG_NAME's cluster id in this protocol, or null when it has none.
     *
     * @param {string} protocol
     * @param {object} Name_ - a CATALOG_NAME entry
     * @returns {number|null}
     */
    clusterId(protocol, Name_) {
        return this._nameId(protocol, `cluster:${Name_.cluster}`, () =>
            Object.values(this.CLUSTER_DICT?.[protocol] ?? {})
                .find(C_ => C_.name === Name_.cluster)?.cluster_id);
    }

    /** A CATALOG_NAME's attribute id, within its cluster, or null. */
    attributeId(protocol, Name_) {
        return this._nameId(protocol, `attribute:${Name_.cluster}.${Name_.attribute}`, () => {
            const cluster_id = this.clusterId(protocol, Name_);
            if (cluster_id == null) return null;
            return Object.values(this.ATTRIBUTE_DICT?.[protocol]?.[cluster_id] ?? {})
                .find(A_ => A_.name === Name_.attribute)?.attribute_id;
        });
    }

    /** A CATALOG_NAME's command id, within its cluster, or null. */
    commandId(protocol, Name_) {
        return this._nameId(protocol, `command:${Name_.cluster}.${Name_.command}`, () => {
            const cluster_id = this.clusterId(protocol, Name_);
            if (cluster_id == null) return null;
            return Object.values(this.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {})
                .find(C_ => C_.name === Name_.command)?.command_id;
        });
    }

    /** A CATALOG_NAME's endpoint type id, or null. */
    endpointTypeId(protocol, Name_) {
        return this._nameId(protocol, `endpoint_type:${Name_.endpoint_type}`, () =>
            Object.values(this.ENDPOINT_TYPE_DICT?.[protocol] ?? {})
                .find(T_ => T_.name === Name_.endpoint_type)?.endpoint_type_id);
    }

    _nameId(protocol, what, find) {
        if (!protocol) return null;
        const key = `${protocol}|${what}`;
        if (!this.NAME_IDS.has(key)) this.NAME_IDS.set(key, find() ?? null);
        return this.NAME_IDS.get(key);
    }

    /**
     * One command's argument rows, in argument order.
     *
     * ⚠ `direction` IS PART OF THE QUESTION, not a detail. Direction is in
     * cluster_command_arg_dict's key (migration 2065): a request and its reply
     * are separate rows that were once one, so asking without it hands an
     * editor the device's ANSWER fields as things to fill in. 'client' (the
     * default) is what we send; 'server' is a reply's fields.
     *
     * @param {string} protocol
     * @param {number} cluster_id
     * @param {number} command_id
     * @param {'client'|'server'} [direction]
     * @returns {object[]} cluster_command_arg_dict rows
     */
    commandArgs(protocol, cluster_id, command_id, direction = 'client') {
        return Object.values(this.CLUSTER_COMMAND_ARG_DICT?.[protocol]?.[direction]?.[cluster_id]?.[command_id] ?? {})
            .sort((a, b) => a.argument_id - b.argument_id);
    }

    /**
     * Does this command take arguments when we SEND it — a MoveToLevel, as
     * against an On? A command with no client-direction argument rows is
     * parameterless.
     *
     * @param {string} protocol
     * @param {number} cluster_id
     * @param {number} command_id
     * @returns {boolean}
     */
    commandHasArgs(protocol, cluster_id, command_id) {
        return this.commandArgs(protocol, cluster_id, command_id).length > 0;
    }

    /**
     * A device type's image-state rules, in the order they are tried
     * (shared/ImageStates.js). Empty when the type has none — the image then
     * follows the hot/cold axis alone.
     *
     * @param {string} protocol
     * @param {number} endpoint_type_id
     * @returns {object[]}
     */
    /**
     * Every kit type, as shared/KitTypes.js takes it: the type row's identity
     * and headline, its roles in order with their eligible clusters in
     * priority order, and the calculated attributes it makes.
     *
     * @returns {object[]}
     */
    /**
     * The DNS-SD service types network Thread radios announce, and the TXT key
     * that is each radio's identity (D10): [{ service, identity_key }] in
     * browse order.
     */
    threadRadioServices() {
        return Object.values(this.THREAD_RADIO_SERVICE_DICT ?? {})
            .sort((a, b) => a.sort - b.sort)
            .map(Row => ({ service: Row.service, identity_key: Row.identity_key }));
    }

    kitTypes() {
        return Object.values(this.ENDPOINT_TYPE_DICT?.[KIT_PROTOCOL] ?? {}).map(T_ => {
            const id = T_.endpoint_type_id;
            return {
                endpoint_type_id:   id,
                name:               T_.name,
                primary_cluster_id: T_.primary_cluster_id ?? null,
                roles: Object.values(this.KIT_TYPE_ROLE_DICT?.[id] ?? {})
                    .sort((a, b) => a.sort - b.sort)
                    .map(R_ => ({
                        role:      R_.role,
                        sort:      R_.sort,
                        min_count: R_.min_count,
                        max_count: R_.max_count ?? null,
                        clusters:  Object.values(this.KIT_TYPE_ROLE_CLUSTER_DICT?.[id]?.[R_.role] ?? {})
                            .sort((a, b) => a.sort - b.sort).map(C_ => C_.cluster_id),
                    })),
                interlocks: Object.values(this.KIT_TYPE_INTERLOCK_DICT?.[id] ?? {})
                    .sort((a, b) => a.sort - b.sort)
                    .map(I_ => ({
                        guard_role:          I_.guard_role,
                        command_name:        I_.command_name,
                        target_role:         I_.target_role,
                        target_attribute_id: I_.target_attribute_id,
                        comparison_operator: I_.comparison_operator,
                        internal_value:      I_.internal_value,
                        sort:                I_.sort,
                    })),
            };
        }).sort((a, b) => a.endpoint_type_id - b.endpoint_type_id);
    }

    /** One kit type (kitTypes' shape), or null. */
    kitType(endpoint_type_id) {
        return this.kitTypes().find(T_ => T_.endpoint_type_id === Number(endpoint_type_id)) ?? null;
    }

    imageStatesOf(protocol, endpoint_type_id) {
        return Object.values(this.ENDPOINT_TYPE_IMAGE_DICT?.[protocol]?.[endpoint_type_id] ?? {})
            .sort((a, b) => a.sort - b.sort)
            .map(R_ => ({
                image_state:         R_.image_state,
                subject:             R_.subject ?? 'attribute',
                cluster_id:          R_.cluster_id ?? null,
                attribute_id:        R_.attribute_id ?? null,
                comparison_operator: R_.comparison_operator,
                internal_value:      R_.internal_value ?? null,
                threshold_value:     R_.threshold_value ?? null,
            }));
    }

    /**
     * Is this type an ENUM — one value at a time from a fixed list?
     *
     * The one place `type_kind` is interpreted for callers deciding what kind of
     * thing they are looking at. A BITMAP is many values at once (a thermostat's
     * RunningState is Heat AND Fan) and a STRUCT is named members, and neither
     * can be offered as a list to pick one from.
     *
     * @param {string} protocol
     * @param {number} cluster_id
     * @param {string} type
     * @returns {boolean}
     */
    isEnumType(protocol, cluster_id, type) {
        if (!type) return false;
        return this.CLUSTER_TYPE_DEF_DICT?.[protocol]?.[cluster_id]?.[type]?.type_kind === 'enum';
    }

    /**
     * The WIRE value behind a resolved one — 'CoolingAndHeating' back to 4.
     *
     * ★★ THE INVERSE OF THE RESOLUTION EVERY READER SEES. A mapped attribute is
     * stored and reported as its `internal_value` (ValueResolver._resolveMapped),
     * so `Cluster.getAttribute(27)` answers 'CoolingAndHeating', NOT 4 — and any
     * code that compares that against a protocol number silently matches
     * nothing. It cost the SystemMode gate exactly that, and the failure was
     * invisible: the control simply never appeared.
     *
     * Read from CLUSTER_ADAPTER_DICT, the same table `resolve()` reads forward,
     * so the two directions cannot drift and per-endpoint-type overrides are
     * honoured in both.
     *
     * ⚠ NOT A CONVERTER FOR THE WRITE PATH. ValueResolver.toWire deliberately
     * passes a mapped value through untouched, because callers there already
     * hand it protocol numbers. This answers a narrower question — "what number
     * IS this resolved value" — for code holding one and needing the other.
     *
     * @param {string} protocol
     * @param {number} cluster_id
     * @param {number} attribute_id
     * @param {*}      internal_value
     * @param {number} endpoint_type_id
     * @returns {number|null} null when no row claims that value
     */
    wireValueFor(protocol, cluster_id, attribute_id, internal_value, endpoint_type_id = 0) {
        if (internal_value == null) return null;
        const rows = this.adapterValues(protocol, cluster_id, attribute_id, endpoint_type_id);
        for (const [inbound_value, Row_] of Object.entries(rows)) {
            if (String(Row_.internal_value) === String(internal_value)) return Number(inbound_value);
        }
        return null;
    }

    /**
     * The VOCABULARY of an enum type — its values in numeric order.
     *
     * ⚠ ONLY AN ENUM IS A VOCABULARY. `cluster_type_value_dict` also holds
     * STRUCT members and BITMAP bits under the identical shape, so asking it
     * for a struct's type returns that struct's MEMBER NAMES (a lock's
     * Credentials would offer "CredentialType, CredentialIndex") as if they
     * were values to choose between. `cluster_type_def_dict.type_kind` is what
     * separates the three, and it is checked here so no caller has to remember.
     *
     * Two callers ask this question — the watch event-source picker and the
     * attribute option list on the service page — and they were about to ask it
     * with two copies of the same three lookups.
     *
     * @param {string} protocol
     * @param {number} cluster_id
     * @param {string} type        - the type NAME ('SystemModeEnum')
     * @returns {Array<{item_id: number, name: string}>} empty when the type is
     *          unknown, or is not an enum
     */
    /**
     * Is this a PLAIN NUMBER a person can compare against as-is — a count, an
     * index, a position? Base integer types and percent only.
     *
     * ⚠ Scaled types (temperature, energy_mwh, amperage_ma, elapsed_s …) are
     * NOT: their stored number is not the one a person would type, so offering
     * a comparison on them would match nothing sensible. They wait for a
     * conversion-aware control.
     *
     * @param {string} type - a catalog type name (int8u, INT64U, percent, …)
     * @returns {boolean}
     */
    isPlainNumberType(type) {
        return /^int(8|16|24|32|40|48|56|64)[us]$/i.test(type ?? '') || type === 'percent';
    }

    getEnumValues(protocol, cluster_id, type) {
        if (!this.isEnumType(protocol, cluster_id, type)) return [];

        const vocab = this.CLUSTER_TYPE_VALUE_DICT?.[protocol]?.[cluster_id]?.[type] ?? {};
        return Object.keys(vocab)
            .sort((a, b) => a - b)
            .map(item_id => ({ item_id: Number(item_id), name: vocab[item_id].name }));
    }

    /**
     * The BITS of a bitmap type, in bit order — getEnumValues' sibling for the
     * other kind of named-value type. Empty when the type is unknown or is not
     * a bitmap.
     *
     * @param {string} protocol
     * @param {number} cluster_id
     * @param {string} type        - the type NAME ('OptionsBitmap')
     * @returns {Array<{item_id: number, name: string, bit_position: number|null}>}
     */
    getBitmapValues(protocol, cluster_id, type) {
        if (this.CLUSTER_TYPE_DEF_DICT?.[protocol]?.[cluster_id]?.[type]?.type_kind !== 'bitmap') return [];
        return Object.values(this.CLUSTER_TYPE_VALUE_DICT?.[protocol]?.[cluster_id]?.[type] ?? {})
            .map(R_ => ({ item_id: R_.item_id, name: R_.name, bit_position: R_.bit_position ?? null }))
            .sort((a, b) => (a.bit_position ?? 0) - (b.bit_position ?? 0));
    }

    /**
     * Resolve an endpoint type display name from the loaded dictionary.
     * Falls back to a formatted hex string when no entry is found.
     *
     * Centralises the lookup + callback so callers (e.g. Commands.js) never
     * need to know the internal dictionary structure.
     *
     * @param {string} protocol
     * @param {number} endpoint_type_id
     * @returns {string}
     */
    getEndpointTypeName(protocol, endpoint_type_id) {
        return this.ENDPOINT_TYPE_DICT?.[protocol]?.[endpoint_type_id]?.name
            || `Unknown (0x${endpoint_type_id?.toString(16)})`;
    }

    /**
     * Where this type's service stands among a device's services — lower comes
     * first. See SERVICE_RANKS (shared/ImageStates.js).
     *
     * @param {string} protocol
     * @param {number} endpoint_type_id
     * @returns {number}
     */
    serviceRank(protocol, endpoint_type_id) {
        return this.ENDPOINT_TYPE_DICT?.[protocol]?.[endpoint_type_id]?.service_rank ?? SERVICE_RANK_DEFAULT;
    }

    /**
     * Does this endpoint type represent the NODE ITSELF rather than anything it
     * does? Only the root/administrative type (endpoint_type_dict.class 'Node')
     * qualifies. Such an endpoint must never become a service row.
     *
     * This replaces per-protocol conventions like "endpoint 0 is the root" —
     * a Matter detail that has no business outside MatterAdapter.js and says nothing
     * about how other protocols number their endpoints.
     *
     * @param {string} protocol
     * @param {number} endpoint_type_id
     * @returns {boolean}
     */
    isNodeEndpointType(protocol, endpoint_type_id) {
        return this.ENDPOINT_TYPE_DICT?.[protocol]?.[endpoint_type_id]?.class === 'Node';
    }

    /**
     * Does this endpoint type MAKE NOISE — a siren, a speaker, an annunciator?
     *
     * Stated on the type because nothing already derivable answers it. The two
     * near-misses are worth naming so neither is reached for again:
     *   · `cluster_command_dict.is_repeatable` marks Local.Play and YoLink.Play
     *     and nothing else, so it misses the SIREN — which sounds via `On`
     *     (migration 2021 made `On` non-repeatable on purpose).
     *   · The `ANN` FeatureMap is declared only by SpeakerHub.json; Local's Play
     *     is `required_feature NULL` and the Siren declares no features at all.
     *
     * Two callers, both of which need the Siren included: the user-override
     * guard (a speaker has no durable state for an override to protect) and the
     * routine editor's "Don't wait" flag (a per-output queue serialises plays,
     * so parallelism there would be a lie).
     *
     * @param {string} protocol
     * @param {number} endpoint_type_id
     * @returns {boolean}
     */
    isAnnunciatorType(protocol, endpoint_type_id) {
        return !!this.ENDPOINT_TYPE_DICT?.[protocol]?.[endpoint_type_id]?.is_annunciator;
    }

    /**
     * May a USER OVERRIDE hold against autonomous control on this type?
     *
     * ⚠ OPT-IN — an unknown or unseeded type answers FALSE. That polarity is
     * deliberate (migration 2032): a new noisemaker type defaulting to
     * overridable would let a silenced speaker swallow an alarm, while a new
     * light type defaulting the other way merely ignores an override until
     * someone flips it on the Device Catalog page. The first is a safety
     * failure; the second is an annoyance.
     *
     * @param {string} protocol
     * @param {number} endpoint_type_id
     * @returns {boolean}
     */
    isOverridableType(protocol, endpoint_type_id) {
        return !!this.ENDPOINT_TYPE_DICT?.[protocol]?.[endpoint_type_id]?.is_overridable;
    }

    /**
     * Is this endpoint type a good stand-in for the whole device when naming it?
     *
     * Narrower than isNodeEndpointType, and deliberately so — the two answer
     * different questions. scope 'Node' types describe the device rather than a
     * capability of it (PowerSource, OTARequestor/Provider, ElectricalSensor),
     * so naming a device after one gives "Power Source" or "Electrical Sensor"
     * where the product name would have read far better. Some of them are still
     * legitimate services in their own right, which is why they are filtered
     * here and not by isNodeEndpointType.
     *
     * Unseeded types (scope null) count as representative: a type we haven't
     * classified yet is far more likely to be a real service than plumbing.
     *
     * @param {string} protocol
     * @param {number} endpoint_type_id
     * @returns {boolean}
     */
    isRepresentativeEndpointType(protocol, endpoint_type_id) {
        return this.ENDPOINT_TYPE_DICT?.[protocol]?.[endpoint_type_id]?.scope !== 'Node';
    }

    /**
     * Choose the ONE type that represents an endpoint, out of the several a
     * protocol may declare for it.
     *
     * An endpoint can conform to more than one device type: an APPLICATION type
     * (class 'Simple' — what the endpoint is for) and any it extends, any number
     * of UTILITY types riding alongside it, and on a root endpoint the type
     * standing for the node itself. Taking the first entry off the wire is a
     * coin flip between them, and it lands wrong: a lock listing OTARequestor
     * ahead of RootNode on endpoint 0 became an OTA Requestor SERVICE sitting
     * beside the lock, because the service filter (isNodeEndpointType) only
     * ever saw the utility type that won the toss.
     *
     * Precedence, and each rank is load-bearing:
     *   1. 'Simple' — the application type; what the endpoint DOES. Of several,
     *                 the most specific: Matter has a wall switch declare On/Off
     *                 Plug-in Unit too, for older clients, in either order
     *   2. 'Node'   — the root; isNodeEndpointType then excludes it as always
     *   3. first    — a utility-only endpoint (ElectricalSensor, PowerSource,
     *                 BridgedNode on their own endpoints) is a real service and
     *                 must keep resolving to itself
     *
     * Rank 3 is why this is a precedence and not a filter: the same type that
     * must be suppressed when it shares the root endpoint is a legitimate
     * service when it has an endpoint to itself. The endpoint it sits on, not
     * the type, is what separates the two cases.
     *
     * @param {string} protocol
     * @param {Array<{endpoint_type_id: number}>} candidates - declared types, wire order
     * @returns {object|null} the winning candidate, or null when there are none
     */
    pickEndpointType(protocol, candidates) {
        if (!Array.isArray(candidates) || candidates.length === 0) return null;
        if (candidates.length === 1) return candidates[0];

        const classOf = (c) => this.ENDPOINT_TYPE_DICT?.[protocol]?.[c.endpoint_type_id]?.class ?? null;

        const simple = candidates.filter(c => classOf(c) === 'Simple');

        return simple.find(c => !simple.some(o => this._extendsType(protocol, o.endpoint_type_id, c.endpoint_type_id)))
            ?? candidates.find(c => classOf(c) === 'Node')
            ?? candidates[0];
    }

    /** Does one endpoint type extend another, directly or through the types between (endpoint_type_dict.superset)? */
    _extendsType(protocol, endpoint_type_id, base_type_id) {
        const seen = new Set();
        let id = endpoint_type_id;
        while (id != null && !seen.has(id)) {
            seen.add(id);
            const base = this.ENDPOINT_TYPE_DICT?.[protocol]?.[id]?.superset;
            id = base ? this.endpointTypeId(protocol, { endpoint_type: base }) : null;
            if (id === base_type_id) return true;
        }
        return false;
    }

    /**
     * Load a database table into a nested in-memory map and store it as an
     * UPPERCASE property on this instance (e.g. attribute_dict →
     * this.ATTRIBUTE_DICT).
     *
     * For attribute_dict specifically, this function also handles the
     * "universal attribute" fan-out described below. All other tables use the
     * simple SELECT * path.
     *
     * @param {string}   table_name - Table name, also becomes the UPPERCASE map key
     * @param {string[]} keys       - Column names that form the nested key path
     */
    async loadDictionary(table_name, keys) {
        let Rows;
        // A table may hold rows the runtime must never treat as callable. The
        // filter lives HERE, keyed by table, rather than at the call sites: the
        // command dictionary is loaded from two places (boot and the catalog
        // editor's reload), and a filter passed as an argument is a filter one
        // of them will eventually forget.
        const filter = _DICT_FILTER[table_name];
        // Ids found by name were found in the tables being replaced.
        this.NAME_IDS.clear();
        try {
            if (table_name === 'endpoint_type_dict') {
                Rows = await this.app.Database.all(`
                    SELECT etd.*
                    FROM endpoint_type_dict etd
                `);
            } else if (table_name === 'attribute_dict') {
                Rows = await this.app.Database.all(`
                    SELECT cad.*
                    FROM attribute_dict cad
                `);
            } else {
                Rows = await this.app.Database.all(
                    `SELECT * FROM ${table_name}${filter ? ` WHERE ${filter}` : ''}`);
            }

            if (Rows.length === 0) {
                log(this.app, 'WARN', 'Dictionaries', `Table is empty: ${table_name}`);
                this[table_name.toUpperCase()] = {};
                return;
            }

            // Build the nested map from the flat database rows.
            // Each row is stored at the leaf formed by its key column values.
            const map = {};
            for (const Row of Rows) {
                let level = map;
                for (let i = 0; i < keys.length - 1; i++) {
                    const key = Row[keys[i]];
                    if (!level[key]) level[key] = {};
                    level = level[key];
                }
                level[Row[keys[keys.length - 1]]] = Row;
            }

            // ================================================================
            // UNIVERSAL ATTRIBUTE FAN-OUT (attribute_dict only)
            // ================================================================
            // The Matter specification defines five "global" attributes that are
            // present on EVERY cluster server — named in shared/GlobalAttributes.js
            // (GeneratedCommandList, AcceptedCommandList, AttributeList,
            // FeatureMap, ClusterRevision).
            //
            // Rather than storing identical rows for every cluster in the
            // database we store these attributes ONCE under the sentinel cluster_id=0. 
            // No real Matter cluster
            // uses cluster_id=0, so it is safe to use as a storage convention.
            //
            // At load time we fan those sentinel rows out into every real
            // cluster that exists in the map. The result is that the in-memory
            // ATTRIBUTE_DICT looks exactly the same as if the rows had
            // been stored individually per cluster — runtime code in
            // ValueResolver, Cluster.js, etc. sees no difference and requires
            // no changes.
            //
            // If a specific cluster ever needs to override a universal attribute
            // (extremely rare in practice), add a cluster-specific row
            // to the database.
            //
            // cluster_dict is loaded before attribute_dict so that the fan-out
            // can iterate all known clusters — including clusters that have no
            // cluster-specific rows in attribute_dict.
            // ================================================================
            if (table_name === 'attribute_dict') {
                // ⚠ EVERY PROTOCOL, NOT JUST MATTER. This read `const protocol =
                // 'Matter'` with a comment asserting that other protocols do not
                // use the cluster_id=0 sentinel. That stopped being true when the
                // YoLink adapter began synthesizing a FeatureMap (migration 2013)
                // so its cluster 6 could gate a switch's commands apart from an
                // annunciator's: its FeatureMap arrived on six endpoints and
                // matched no dictionary row, logging MISSING_DATA on every sync.
                //
                // The gating kept working only by accident — a resolver miss
                // falls back to storing the raw value, which is what
                // getFeatureMap reads. Matter's FeatureMap is 'ignore' and takes
                // that same path DELIBERATELY; YoLink's took it by luck, and the
                // noise buried the one signal that says a mapping is missing.
                //
                // A hardcoded protocol name in a protocol-neutral loader is also
                // the thing this codebase is built not to have.
                //
                // A protocol with no sentinel bucket simply has none — Local's
                // one cluster has no global attributes — so that is skipped in
                // silence rather than warned about. A Matter import that lost its
                // universal rows shows up as a missing fan-out line here, plus the
                // MISSING_DATA flood that found this bug in the first place.
                for (const protocol of Object.keys(map)) {

                    // Sentinel bucket — rows stored under cluster_id=0
                    const universalAttrs = map[protocol]?.[0];

                    if (!universalAttrs || Object.keys(universalAttrs).length === 0) {
                        // No global attributes for this protocol — nothing to fan out.
                    } else {
                        // Fan out to every cluster in cluster_dict, not just those
                        // that already have rows in attribute_dict. This ensures
                        // clusters with only universal attributes are covered.
                        for (const cluster_key of Object.keys(this.CLUSTER_DICT?.[protocol] ?? {})) {
                            if (!map[protocol][cluster_key]) map[protocol][cluster_key] = {};
                            const cluster_id = parseInt(cluster_key);

                            for (const [attr_id, Sentinel_Row] of Object.entries(universalAttrs)) {

                                // Never overwrite a cluster-specific row. If the
                                // database contains an explicit row for this
                                // cluster+attribute combination, that row takes
                                // precedence over the universal sentinel.
                                if (map[protocol][cluster_key][attr_id] !== undefined) continue;

                                // Clone the sentinel row and stamp it with the
                                // real cluster_id so consumers see consistent data.
                                map[protocol][cluster_key][attr_id] = {
                                    ...Sentinel_Row,
                                    cluster_id
                                };
                            }
                        }

                        // Remove the sentinel bucket from the final map.
                        // cluster_id=0 is a storage convention, not a real cluster,
                        // and leaving it in the map could confuse downstream code
                        // that iterates over all clusters.
                        delete map[protocol][0];

                        const clusterCount = Object.keys(this.CLUSTER_DICT?.[protocol] ?? {}).length;
                        const fanOutCount  = Object.keys(universalAttrs).length * clusterCount;
                        log(this.app, 'INFO', 'Dictionaries',
                            `Fanned out ${Object.keys(universalAttrs).length} universal attributes ` +
                            `across ${clusterCount} clusters ` +
                            `for protocol="${protocol}" (${fanOutCount} virtual rows added)`);
                    }
                }
            }
            // ================================================================
            // END UNIVERSAL ATTRIBUTE FAN-OUT
            // ================================================================

            this[table_name.toUpperCase()] = map;
            log(this.app, 'INFO', 'Dictionaries',
                `Loaded ${Rows.length} rows from table: ${table_name}`);

        } catch (error) {
            log(this.app, 'ERROR', 'Dictionaries', `Failed to load ${table_name}`, error);
            this[table_name.toUpperCase()] = {};
        }
    }

    // ========================================================================
    // REPLY COMMANDS
    // ========================================================================
    // The SERVER half of cluster_command_dict — the commands a device sends
    // back (GetUserResponse). CLUSTER_COMMAND_DICT holds only the client half
    // (see _DICT_FILTER: the two can share a command id, and only the client
    // half is something we may send), so a reply's NAME lives here, apart:
    //   CLUSTER_REPLY_DICT[protocol][cluster_id][command_id] → row
    // A command names its reply through response_command_id (migration 2067).
    // ========================================================================
    async loadReplyDict() {
        try {
            const Rows = await this.app.Database.all(
                `SELECT * FROM cluster_command_dict WHERE direction = 'server'`);
            const map = {};
            for (const R_ of Rows) {
                ((map[R_.protocol] ??= {})[R_.cluster_id] ??= {})[R_.command_id] = R_;
            }
            this.CLUSTER_REPLY_DICT = map;
        } catch (error) {
            log(this.app, 'ERROR', 'Dictionaries', 'Failed to load reply commands', error);
            this.CLUSTER_REPLY_DICT = {};
        }
    }

    // ========================================================================
    // CLUSTER ADAPTER DICT LOADING
    // ========================================================================
    // cluster_adapter_dict rows now carry an endpoint_type_id column.
    // Rows with endpoint_type_id=0 are generic defaults; rows with a non-zero
    // endpoint_type_id are device-type-specific value overrides
    // (currently only for boolean attributes).
    //
    // Generic rows go into CLUSTER_ADAPTER_DICT using the existing key structure:
    //   [protocol][cluster_id][attribute_id][inbound_value] → row
    //
    // Override rows go into CLUSTER_ADAPTER_OVERRIDE_DICT:
    //   [protocol][endpoint_type_id][cluster_id][attribute_id][inbound_value] → row
    //
    // Nothing reads those two maps directly — adapterValues() below merges them
    // for a given endpoint type, so every caller resolves a value the same way.
    // ========================================================================
    async loadClusterAdapterDict() {
        try {
            const Rows = await this.app.Database.all(`SELECT * FROM cluster_adapter_dict`);

            const generic_map  = {};
            const override_map = {};

            for (const Row of Rows) {
                if (!Row.endpoint_type_id) {
                    // Generic row — existing 4-key structure
                    if (!generic_map[Row.protocol])                                  generic_map[Row.protocol]                                  = {};
                    if (!generic_map[Row.protocol][Row.cluster_id])                  generic_map[Row.protocol][Row.cluster_id]                  = {};
                    if (!generic_map[Row.protocol][Row.cluster_id][Row.attribute_id]) generic_map[Row.protocol][Row.cluster_id][Row.attribute_id] = {};
                    generic_map[Row.protocol][Row.cluster_id][Row.attribute_id][Row.inbound_value] = Row;
                } else {
                    // Override row — endpoint_type_id added as a key level
                    if (!override_map[Row.protocol])                                                                    override_map[Row.protocol]                                                                    = {};
                    if (!override_map[Row.protocol][Row.endpoint_type_id])                                              override_map[Row.protocol][Row.endpoint_type_id]                                              = {};
                    if (!override_map[Row.protocol][Row.endpoint_type_id][Row.cluster_id])                              override_map[Row.protocol][Row.endpoint_type_id][Row.cluster_id]                              = {};
                    if (!override_map[Row.protocol][Row.endpoint_type_id][Row.cluster_id][Row.attribute_id])            override_map[Row.protocol][Row.endpoint_type_id][Row.cluster_id][Row.attribute_id]            = {};
                    override_map[Row.protocol][Row.endpoint_type_id][Row.cluster_id][Row.attribute_id][Row.inbound_value] = Row;
                }
            }

            this.CLUSTER_ADAPTER_DICT          = generic_map;
            this.CLUSTER_ADAPTER_OVERRIDE_DICT = override_map;
            this._adapter_value_cache          = new Map();

            const generic_count  = Rows.filter(r => !r.endpoint_type_id).length;
            const override_count = Rows.length - generic_count;
            log(this.app, 'INFO', 'Dictionaries',
                `Loaded cluster_adapter_dict: ${generic_count} generic rows, ${override_count} override rows`);

            this._reportInternalValueDrift(Rows);

        } catch (error) {
            log(this.app, 'ERROR', 'Dictionaries', `Failed to load cluster_adapter_dict`, error);
            this.CLUSTER_ADAPTER_DICT          = {};
            this.CLUSTER_ADAPTER_OVERRIDE_DICT = {};
            this._adapter_value_cache          = new Map();
        }
    }

    /**
     * Warn when two protocols give one attribute two different internal
     * vocabularies.
     *
     * ★ `internal_value` IS THE PROTOCOL-AGNOSTIC HALF OF THE ADAPTER TABLE.
     * `inbound_value` is the protocol's word and is expected to differ;
     * `internal_value` is ours, and is what the resolver stores, a watch source
     * holds and the editor offers. The primary key puts protocol on both halves,
     * so nothing structurally prevents an adapter from inventing a second name
     * for a state another adapter has already named — and three had (migration
     * 2072): Matter said 'Occupied' where YoLink said 'Motion' on Occupancy,
     * and similarly on SensorFault and BatReplacementNeeded.
     *
     * The failure is silent and it lands on GROUPS. Watch._checkCondition
     * compares strings, so a mixed-protocol group offers one value list and the
     * members speaking the other vocabulary never match — no error, no warning,
     * half the group simply deaf. Nothing else detects it: the editor is
     * populated from one member, and both spellings are individually valid.
     *
     * Checked at load rather than by a test because the rows come from
     * migrations and the importer, not from the source tree, and because the
     * next protocol adapter is where this comes back.
     *
     * @param {Array<object>} Rows - every cluster_adapter_dict row, as loaded
     */
    _reportInternalValueDrift(Rows) {
        // (cluster_id.attribute_id) → protocol → sorted internal_value list.
        // Generic rows only: an endpoint-type override is a deliberate rename
        // scoped to one type ("Open/Closed" for a valve's cluster-6 boolean),
        // and types do not span protocols.
        const by_attr = new Map();
        for (const Row of Rows) {
            if (Row.endpoint_type_id) continue;
            const key = `${Row.cluster_id}.${Row.attribute_id}`;
            if (!by_attr.has(key)) by_attr.set(key, new Map());
            const by_protocol = by_attr.get(key);
            if (!by_protocol.has(Row.protocol)) by_protocol.set(Row.protocol, new Set());
            by_protocol.get(Row.protocol).add(String(Row.internal_value));
        }

        for (const [key, by_protocol] of by_attr) {
            if (by_protocol.size < 2) continue;

            const Listed_ = [...by_protocol].map(([protocol, Values_]) =>
                ({ protocol, list: [...Values_].sort().join(', ') }));
            if (Listed_.every(e => e.list === Listed_[0].list)) continue;

            const spellings = Listed_.map(e => `${e.protocol}=[${e.list}]`);
            log(this.app, 'MISSING_DATA', 'Dictionaries.loadClusterAdapterDict',
                `cluster_adapter_dict: cluster/attribute ${key} has a different ` +
                `internal_value set per protocol — ${spellings.join(' ')}. ` +
                `A group mixing these protocols can only offer one spelling, and ` +
                `the members using the other will never match a watch.`);
        }
    }

    /**
     * Every value an attribute can hold ON THIS ENDPOINT TYPE, keyed by
     * inbound_value — the type's override rows laid over the generic ones.
     *
     * ⚠ THE ONE PLACE THE OVERRIDE FALLBACK IS SPELLED OUT. A type override is
     * per VALUE, not per attribute: GarageDoor overrides both of cluster 6's
     * booleans, but a type that overrode only one would still need the generic
     * row for the other. Two callers read this — the resolver turning a device
     * report into a state, and the command layer working out which state a
     * command lands on — and they MUST agree, because a write confirmation
     * compares one against the other. They disagreed: the resolver was
     * override-aware and the command layer was not, so a garage door commanded
     * On stored 'Open' and waited for 'On'.
     *
     * Dictionaries are static between startups, so the merged map is built once
     * per (type, attribute) and cached; the cache is dropped whenever the rows
     * are reloaded.
     *
     * @param {string} protocol
     * @param {number} cluster_id
     * @param {number} attribute_id
     * @param {number} endpoint_type_id  0 (or unknown) = generic rows only
     * @returns {Object<string, object>} inbound_value → cluster_adapter_dict row
     */
    adapterValues(protocol, cluster_id, attribute_id, endpoint_type_id = 0) {
        const key = `${protocol}|${cluster_id}|${attribute_id}|${endpoint_type_id ?? 0}`;
        const Cached_ = this._adapter_value_cache?.get(key);
        if (Cached_) return Cached_;

        const generic  = this.CLUSTER_ADAPTER_DICT?.[protocol]?.[cluster_id]?.[attribute_id] ?? {};
        const override = endpoint_type_id
            ? this.CLUSTER_ADAPTER_OVERRIDE_DICT?.[protocol]?.[endpoint_type_id]?.[cluster_id]?.[attribute_id] ?? {}
            : {};

        const Merged_ = { ...generic, ...override };
        this._adapter_value_cache?.set(key, Merged_);
        return Merged_;
    }

    // ========================================================================
    // CLUSTER BIT DICT LOADING
    // ========================================================================
    // Loads cluster_bit_dict into a flat map keyed by "${protocol}_${cluster_id}"
    // → array of bit rows. Used by SyncService to derive active_features from
    // the FeatureMap attribute on each cluster during sync.
    // ========================================================================
    async loadClusterBitDict() {
        try {
            const Rows = await this.app.Database.all(`SELECT * FROM cluster_bit_dict`);

            const map = {};
            for (const Row of Rows) {
                const key = `${Row.protocol}_${Row.cluster_id}`;
                if (!map[key]) map[key] = [];
                map[key].push(Row);
            }

            this.CLUSTER_BIT_DICT = map;
            log(this.app, 'INFO', 'Dictionaries',
                `Loaded cluster_bit_dict: ${Rows.length} rows`);

        } catch (error) {
            log(this.app, 'ERROR', 'Dictionaries', `Failed to load cluster_bit_dict`, error);
            this.CLUSTER_BIT_DICT = {};
        }
    }
}