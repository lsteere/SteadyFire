// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// YOLINK CATALOG — what each YoLink device type IS, in the app's vocabulary
// ============================================================================
// YoLink devices are FLAT and typed (Outlet, MotionSensor, ...) with a single
// state blob; there is no endpoint/cluster/attribute tree on the wire. This
// file holds the declarative definitions that synthesize one
// (server/data/yolink/types/<Type>.json, loaded into _MODEL by load()), and
// every rule that reads them:
//
//   extract       a state blob -> canonical attribute tuples, through the
//                 closed _TRANSFORMS registry the definitions name
//   commandFor    a canonical cluster command -> a YoLink { method, params }
//   buildEvents   a press in a report -> canonical cluster events
//
// The canonical ids and raw value shapes are Matter's (On/Off -> boolean,
// Occupancy -> 0/1, battery -> Matter 0-200 scale), so the domain and client
// layers treat YoLink and Matter devices identically.
//
// ★ NO TRANSPORT AND NO DEVICE STATE. Nothing here talks to YoLink's cloud or
// remembers a device; it answers questions about a TYPE. The adapter owns the
// devices (YoLinkAdapter) and the cloud client owns the wire (YoLinkCloud).
// ============================================================================

import { readFile, readdir } from 'node:fs/promises';
import path                from 'node:path';
import { fileURLToPath }   from 'node:url';
import { playCount, playLevel } from '../../../../shared/Audio.js';
import { LEVEL }           from '../../../../shared/Severity.js';
import { log }             from '../../../../shared/Utils.js';
import { GLOBAL_ATTRIBUTE } from '../../../../shared/GlobalAttributes.js';

// Shipped device definitions — one file per YoLink device type, the FILENAME
// being the type key (Dimmer.json defines "Dimmer", the exact string YoLink
// returns in device.type). See YoLinkCatalog.load. Resolved from this module so it
// works identically from the repo and from an installed release.
const _DEFINITIONS_DIR = path.join(
    path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data', 'yolink', 'types',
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

export class YoLinkCatalog {
    // ── Annunciators (SpeakerHub) ───────────────────────────────────────────
    // The cluster that carries "is this making a noise", and the features that
    // split it into its two honest kinds (migration 2013). SW is the DEFAULT for
    // every cluster-6 endpoint so the five switch definitions need no line and
    // none of them can lose its Off button to a forgotten one; an annunciator
    // overrides it by naming its own features.
    static ONOFF_CLUSTER_ID        = 6;
    static ONOFF_ATTRIBUTE_ID      = 0;
    static ONOFF_FEATURES_DEFAULT  = ['SW'];
    static ANNUNCIATOR_FEATURE     = 'ANN';
    // playAudio's documented ceiling ("Integer(0~10)").
    static SPEAKER_MAX_REPEAT      = 10;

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
        // null (later backfilled from the persisted value in YoLinkAdapter._backfillRssi).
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
                repeat: Math.max(0, Math.min(YoLinkCatalog.SPEAKER_MAX_REPEAT, repeat)),
            };
            if (message) params.message = String(message);
            return params;
        },
    };

    // ── Cluster event builders ──────────────────────────────────────────────
    // For device types whose reports carry a THING THAT HAPPENED rather than a
    // value that now holds. A press is not a state: it has no current value to
    // read back, and two identical presses are two events — which is exactly
    // what the attribute path's change-detection is built to suppress. So what
    // these build never touches the adapter's _LAST_VALUES: it is emitted as
    // node_event and matched by its PAYLOAD FIELDS (watch_source_field), the
    // same substrate a lock's unlock method uses.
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
            // than this definition describes — see the WARN in YoLinkAdapter._emitClusterEvents.
            const keys  = Decl_.builder_arg?.key_count ?? 8;
            const field = Decl_.builder_arg?.position_field ?? 'NewPosition';

            const Emissions_ = [];
            for (let bit = 0; bit < keys; bit++) {
                if (mask & (1 << bit)) Emissions_.push({ cluster_event_id, data: { [field]: bit + 1 } });
            }
            return Emissions_;
        },
    };

    constructor(app, protocol) {
        this.app      = app;
        this.protocol = protocol;
        // yolink_type -> { endpoints:[{ endpoint_id, endpoint_type_id,
        //   attrs:[{ source_field, cluster_id, attribute_id, transform, transform_arg }],
        //   events:[{ cluster_id, source_field, report_events, builder, events, builder_arg }] }],
        //   commands: Map<"cluster command", { method, params, param_builder, echo }> }.
        // The declarative successor to the old hardcoded _DEVICE_MAP; built once
        // at connect() by load() from the per-type files in data/yolink/types.
        this._MODEL = new Map();
    }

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
    async load() {
        const Dict  = this.app.Dictionaries;
        const MODEL = new Map();
        const warn  = (msg) => log(this.app, 'WARN', 'YoLinkCatalog.load', msg);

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
                        if (!YoLinkCatalog._TRANSFORMS[A_.transform]) {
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

            // Flattened to "<cluster_id> <command_name>" — the key commandFor
            // looks up. The file nests by cluster so related commands read together.
            const commands = new Map();
            for (const [cluster_id, By_Name_] of Object.entries(Type_.commands ?? {})) {
                for (const [command_name, Cmd_] of Object.entries(By_Name_)) {
                    if (Cmd_.param_builder && !YoLinkCatalog._PARAM_BUILDERS[Cmd_.param_builder]) {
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
        log(this.app, 'INFO', 'YoLinkCatalog.load', `Loaded device definitions for ${MODEL.size} type(s)`);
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
        const warn = (msg) => log(this.app, 'WARN', 'YoLinkCatalog.load', msg);

        return (Ep_.events ?? []).map(Ev_ => {
            if (!YoLinkCatalog._EVENT_BUILDERS[Ev_.builder]) {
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
            YoLinkCatalog.ONOFF_CLUSTER_ID,
        ]);

        for (const cluster_id of clusters) {
            const codes = Declared_[cluster_id] ?? Declared_[String(cluster_id)]
                ?? (cluster_id === YoLinkCatalog.ONOFF_CLUSTER_ID ? YoLinkCatalog.ONOFF_FEATURES_DEFAULT : null);
            if (!codes) continue;

            const Bits_ = this.app.Dictionaries?.CLUSTER_BIT_DICT?.[`${this.protocol}_${cluster_id}`] ?? [];
            let mask = 0;
            for (const code of codes) {
                const Bit_ = Bits_.find(b => b.code === code);
                if (!Bit_) {
                    log(this.app, 'WARN', 'YoLinkCatalog.load',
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
    isAnnunciator(type, endpoint_id) {
        const ep = this._MODEL.get(type)?.endpoints.find(e => e.endpoint_id === endpoint_id);
        const Bits_ = this.app.Dictionaries?.CLUSTER_BIT_DICT?.[`${this.protocol}_${YoLinkCatalog.ONOFF_CLUSTER_ID}`] ?? [];
        const Bit_  = Bits_.find(b => b.code === YoLinkCatalog.ANNUNCIATOR_FEATURE);
        if (!ep || !Bit_) return false;
        return ((ep.features?.get(YoLinkCatalog.ONOFF_CLUSTER_ID) ?? 0) & (1 << Bit_.bit_position)) !== 0;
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
    resolveField(blob, source_field) {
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
    extract(type, endpoint_id, blob) {
        const ep = this._MODEL.get(type)?.endpoints.find(e => e.endpoint_id === endpoint_id);
        if (!ep) return [];

        const Tuples_ = ep.attrs.map(a => {
            const fn  = YoLinkCatalog._TRANSFORMS[a.transform];
            const raw = this.resolveField(blob, a.source_field);
            return {
                cluster_id: a.cluster_id, attribute_id: a.attribute_id,
                value: fn ? fn(raw, a.transform_arg, blob) : null,
                inferred: a.inferred,
            };
        });

        // The synthesized FeatureMap rides along as an ordinary attribute,
        // because that is where SyncService reads it from (FeatureMap -> bit rows ->
        // Cluster.active_features). Marked inferred: it comes from the
        // definition, so no device report can ever contradict it.
        //
        // ★ A cluster is ON this endpoint when the definition declares it —
        // an attribute, a stateless cluster or an event — the same topology
        // YoLinkAdapter.getClusterList registers. Asking only the attributes
        // dropped the garage opener's SW (its cluster 6 is stateless), which
        // took Toggle out of every command list: nothing to offer, so no
        // action target.
        const declared = new Set([
            ...Tuples_.map(t => t.cluster_id),
            ...(ep.stateless ?? []),
            ...(ep.events ?? []).map(Decl_ => Decl_.cluster_id),
        ]);
        for (const [cluster_id, mask] of ep.features ?? []) {
            if (!declared.has(cluster_id)) continue;   // cluster not on this endpoint
            Tuples_.push({
                cluster_id,
                attribute_id: GLOBAL_ATTRIBUTE.FEATURE_MAP,
                value:        mask,
                inferred:     true,
            });
        }
        return Tuples_;
    }

    // ========================================================================
    // QUESTIONS ABOUT A TYPE
    // ========================================================================

    /** Is this a device type we have a definition for? */
    has(type) {
        return this._MODEL.has(type);
    }

    /** A type's synthesized endpoints, in definition order; [] when unknown. */
    endpoints(type) {
        return this._MODEL.get(type)?.endpoints ?? [];
    }

    /** One synthesized endpoint of a type, or undefined. */
    endpoint(type, endpoint_id) {
        return this.endpoints(type).find(e => e.endpoint_id === endpoint_id);
    }

    /** True for a cluster the endpoint's definition declares `stateless_clusters`. */
    isStateless(type, endpoint_id, cluster_id) {
        return !!this.endpoint(type, endpoint_id)?.stateless.includes(cluster_id);
    }

    /**
     * The canonical cluster events one press in a report stands for, by the
     * declaration's named builder. [] when the builder is unknown or the payload
     * yields nothing — the caller logs that, with the device in hand.
     */
    buildEvents(Decl_, raw, blob) {
        const build = YoLinkCatalog._EVENT_BUILDERS[Decl_.builder];
        return build ? (build(raw, Decl_, blob) ?? []) : [];
    }

    /**
     * Translate a canonical cluster command to a YoLink { method, params, echo }
     * from the type's command definitions (in _MODEL). params come from a static
     * `params` object, or — when the command carries a runtime value like a
     * brightness level — from a named param builder. echo is an optimistic
     * result for a device whose reply carries no state, so the write
     * confirmation still resolves. Returns null for an unmapped command or when a
     * builder can't produce usable params (e.g. a non-numeric level).
     */
    commandFor(type, cluster_id, command_name, value) {
        const cmd = this._MODEL.get(type)?.commands.get(`${cluster_id} ${command_name}`);
        if (!cmd) return null;

        let params = cmd.params ?? {};
        if (cmd.param_builder) {
            const build = YoLinkCatalog._PARAM_BUILDERS[cmd.param_builder];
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
}
