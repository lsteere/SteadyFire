// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// VALUE RESOLVER
// ============================================================================
// Protocol-agnostic conversion of raw attribute values to resolved values.
// Called by DeviceService.processAttributeChange().
//
// Responsibilities:
//   - Apply linear conversions (multiplier, precision)
//   - Delegate protocol-specific numeric conversions to the protocol adapter
//   - Pass strings through unchanged
//   - Dispatch custom conversions by cluster/attribute identity
//   - Resolve mapped values (enum and bitmap) via CLUSTER_ADAPTER_DICT
//
// All resolution is fully synchronous — no live DB queries are made at
// runtime. All lookups go through in-memory dictionary maps loaded by
// Dictionaries.js at startup.
//
// Does NOT know about:
//   - Protocol wire formats (that's the adapter)
//   - How values are stored in the cluster index (that's DeviceService)
//   - Watch evaluation (that's Watch)
// ============================================================================

import { log }          from '../../../shared/Utils.js';
import { parseId }      from '../../../shared/cid.js';

export class ValueResolver {
    constructor(app) {
        this.app = app;
        this._SAID = new Set();   // gaps already logged
    }

    // A gap in the catalog, once per start: every report and every sync meets it.
    _missing(where, what) {
        if (this._SAID.has(what)) return;
        this._SAID.add(what);
        log(this.app, 'MISSING_DATA', where, what);
    }

    // ========================================================================
    // ENTRY POINT
    // ========================================================================

    /**
     * Look up the attribute definition and resolve a raw wire value to a
     * typed resolved value + display string.
     *
     * This is the single entry point for all value conversion. Callers only
     * need to supply identity and the raw wire value — ValueResolver owns
     * the dictionary lookup and all conversion logic.
     *
     * @param {string} event_cid          - Composite ID containing protocol, cluster_id,
     *                                       attribute_id, and raw_value
     * @param {number|null} endpoint_type_id
     * @param {*} [raw_value_override]    - When provided, used instead of the raw_value
     *                                       extracted from event_cid. Use this for complex
     *                                       (object/array) values that cannot be embedded
     *                                       in a dot-separated CID without corruption.
     * @returns {{ new_value: *, display_name: string } | null}
     *   Returns null if no dictionary entry exists or value_category is 'ignore'.
     */
    resolve(event_cid, endpoint_type_id = null, raw_value_override = undefined) {
        const { protocol, cluster_id, attribute_id, raw_value: cid_raw_value, endpoint_cid, cluster_cid } = parseId(event_cid);
        const raw_value = raw_value_override !== undefined ? raw_value_override : cid_raw_value;
        const Attribute_ = this.app.Dictionaries.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id] ?? null;

        // endpoint_type_id may be provided directly (startup sync, before the endpoint
        // is in the DeviceService index) or resolved from the live index (hot-loop path).
        // Both paths then go through the same _resolveMapped lookup.
        const ep_type_id = endpoint_type_id ?? this.app.DeviceService?.getEndpoint(endpoint_cid)?.endpoint_type_id ?? 0;

        if (!Attribute_) {
            // Manufacturer-specific clusters and attributes carry a non-zero
            // vendor code in the upper 16 bits of their 32-bit id (e.g. Eve's
            // 0x130AFC01). Standard Matter cluster and attribute ids are always
            // ≤ 0xFFFF. Anything above that — whether it's the cluster or the
            // attribute (including a standard global attribute reported on a
            // vendor cluster) — is a vendor extension that won't be in our
            // dictionary by design, so skip it silently instead of warning.
            if (cluster_id > 0xFFFF || attribute_id > 0xFFFF) return null;
            this._missing('ValueResolver.resolve',
                `attribute_dict: protocol=${protocol} cluster_id=${cluster_id} attribute_id=${attribute_id}`
            );
            return null;
        }
        if (Attribute_.value_category === 'ignore') return null;

        let Resolved;

        if (!Attribute_.value_category) {
            this._missing('ValueResolver.resolve',
                `value_category is null: protocol=${protocol} ` +
                `cluster_id=${cluster_id} attribute_id=${attribute_id}`
            );
            Resolved = { new_value: raw_value, display_name: String(raw_value ?? '') };
        } else if (raw_value === null || raw_value === undefined) {
            Resolved = { new_value: null, display_name: 'Unknown' };
        } else {
            // ★ One value that cannot be resolved must not take its whole device out
            // of the index. Node sync and live reports both come through here, and a
            // throw used to fail the node's sync: prd's Eve Energy was dark for a day
            // over one time attribute (MatterAdapter.resolveConversion, 'epoch').
            try {
                switch (Attribute_.value_category) {
                    case 'mapped':
                        Resolved = this._resolveMapped(Attribute_, raw_value, ep_type_id);
                        break;
                    case 'numeric':
                        Resolved = this._resolveNumeric(Attribute_, raw_value, cluster_cid);
                        break;
                    case 'string':
                        Resolved = { new_value: String(raw_value), display_name: String(raw_value) };
                        break;
                    case 'complex':
                        Resolved = this._resolveComplex(Attribute_, raw_value);
                        break;
                    case 'custom':
                        Resolved = this._resolveCustom(Attribute_, raw_value);
                        break;
                    default:
                        log(this.app, 'WARN', 'ValueResolver.resolve',
                            `No resolver for event_cid="${event_cid}", value_category="${Attribute_.value_category}" — passing raw`);
                        Resolved = { new_value: raw_value, display_name: String(raw_value) };
                }
            } catch (error) {
                log(this.app, 'ERROR', 'ValueResolver.resolve',
                    `Could not resolve ${event_cid}, so it reads Unknown and the rest of the device carries on`, error);
                Resolved = { new_value: null, display_name: 'Unknown' };
            }
        }

        // Ensure hot_value and is_active are always present. The mapped/bitmap
        // paths set hot_value explicitly and the mapped path sets is_active;
        // all other categories default to null here.
        return { hot_value: null, is_active: null, ...Resolved };
    }

    // ========================================================================
    // OUTBOUND — the resolved value on its way back to the wire
    // ========================================================================

    /**
     * The wire value for a resolved one — the inverse of resolve().
     *
     * ★★ THIS IS THE HALF THAT WAS MISSING, and its absence was silent in the
     * one way that matters: every attribute in the system has a multiplier of 1
     * except the scaled ones, so `write_attribute` worked everywhere it was
     * tried and was wrong only for temperatures and currents. A routine that set
     * a thermostat to 71 sent the integer 71 to a Matter setpoint held in
     * hundredths of a degree — 0.71 °C, which the device rejects as out of
     * range. The write is acknowledged, no error is raised, and the setpoint
     * simply does not move.
     *
     * ⚠ THE CALLER SPEAKS THE SYSTEM'S UNIT, NEVER THE USER'S AND NEVER THE
     * PROTOCOL'S. A temperature crosses this boundary in Celsius — the very
     * number resolve() reports and every index, event and card already holds —
     * and the ×100 belongs to Matter alone. Fahrenheit is the CLIENT's business
     * and is converted at the input; it must never reach the server, which has
     * no user to ask.
     *
     * Kept beside resolve() rather than in DeviceService so the two directions
     * of one conversion cannot drift: a multiplier changed in the dictionary
     * moves both at once.
     *
     * @param {string} protocol
     * @param {number} cluster_id
     * @param {number} attribute_id
     * @param {*}      value - the resolved value (Celsius, percent, plain int…)
     * @returns {*} the value to hand the adapter
     */
    toWire(protocol, cluster_id, attribute_id, value) {
        const Attribute_ = this.app.Dictionaries.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id] ?? null;

        // Only a numeric attribute is scaled. A mapped value, a string or a
        // struct passes through as itself — and so does an attribute the
        // dictionary has never heard of, which must reach the device unaltered
        // rather than be quietly zeroed by a conversion that cannot be looked up.
        if (!Attribute_ || Attribute_.value_category !== 'numeric') return value;
        if (typeof value !== 'number') return value;

        const conversion_type = Attribute_.conversion_type || 'linear';
        if (conversion_type !== 'linear') {
            // Protocol-specific encodings are the adapter's to invert, exactly as
            // they are its to resolve. An adapter that has not needed to write one
            // yet says so by having no method, and the value passes through.
            const Adapter = this.app.adapterFor(Attribute_.protocol ?? protocol);
            return Adapter?.toWireConversion
                ? Adapter.toWireConversion(Attribute_, value)
                : value;
        }

        const multiplier = Attribute_.multiplier ?? 1.0;
        if (!multiplier || multiplier === 1) return value;

        // Rounded, because the wire holds an integer: 21.666… °C is 2167, and
        // the fraction that survives the division is an artefact of the unit the
        // user typed in, not a precision the device can accept.
        return Math.round(value / multiplier);
    }

    // ========================================================================
    // MAPPED
    // ========================================================================

    /**
     * Resolve a mapped attribute (enum, boolean, or bitmap) via
     * CLUSTER_ADAPTER_DICT.
     *
     * Determines whether the attribute type is a bitmap by checking
     * CLUSTER_TYPE_DEF_DICT. Bitmaps are dispatched to _resolveBitmap() which
     * decomposes the raw integer into its active bit fields. Enums and
     * booleans are resolved by a direct single-row inbound_value lookup.
     *
     * Falls back to the raw value on a lookup miss so the attribute still
     * gets stored.
     *
     * @param {object} Attribute_     - Row from attribute_dict (includes .type)
     * @param {*}      raw_value      - Wire value from adapter
     * @param {number} endpoint_type_id
     * @returns {{ new_value: *, display_name: string, hot_value: number|null, is_active: boolean|null }}
     */
    _resolveMapped(Attribute_, raw_value, endpoint_type_id = 0) {

        // Look up the type_kind (enum vs bitmap) from CLUSTER_TYPE_DEF_DICT.
        const type_kind = this.app.Dictionaries
            .CLUSTER_TYPE_DEF_DICT?.[Attribute_.protocol]
                                   ?.[Attribute_.cluster_id]
                                   ?.[Attribute_.type]
            ?.type_kind ?? null;

        // Dispatch to bitmap resolver if the type is a bitmap.
        // endpoint_type_id is forwarded so override rows are checked per-bit.
        if (type_kind === 'bitmap') {
            return this._resolveBitmap(Attribute_, raw_value, endpoint_type_id);
        }

        // ── Enum / Boolean — direct single-row lookup ──────────────────────
        // For boolean attributes, try the endpoint-type-specific override first
        // so device-specific display names (e.g. Open/Closed, Wet/Dry) are used.
        // Falls back to the generic (endpoint_type_id=0) row for all other cases.
        const inbound_value = raw_value?.toString() ?? String(raw_value);

        // Dictionaries.adapterValues lays the endpoint type's override rows over
        // the generic ones — the single place that fallback is expressed, shared
        // with DeviceService.resolveCommandExpectedValue so a commanded state and
        // the state a report resolves to cannot disagree.
        const Cad = this.app.Dictionaries.adapterValues(
            Attribute_.protocol, Attribute_.cluster_id, Attribute_.attribute_id, endpoint_type_id,
        )[inbound_value] ?? null;

        if (!Cad) {
            this._missing('ValueResolver._resolveMapped',
                `CLUSTER_ADAPTER_DICT: protocol=${Attribute_.protocol} cluster_id=${Attribute_.cluster_id} ` +
                `attribute_id=${Attribute_.attribute_id} inbound_value=${inbound_value}`
            );
            return { new_value: raw_value, display_name: String(raw_value) };
        }

        return {
            new_value:    Cad.internal_value,
            display_name: Cad.internal_value,
            hot_value:    Cad.hot_value ?? null,
            is_active:    this._isActiveState(Attribute_, Cad),
        };
    }

    /**
     * Is this resolved value the LOGICALLY ACTIVE state (on / open / engaged)?
     *
     * The single place the wire-level truthiness convention is interpreted.
     * cluster_adapter_dict.inbound_value carries whatever the protocol sends for
     * that attribute — overwhelmingly enum ordinals ('0', '1', '2', '4' …) that
     * mean nothing on their own ('1' on cluster 769 attribute 2 is LampFailure).
     * Only mapped BOOLEAN attributes speak the true/false convention, so only
     * they get a verdict; everything else is null ("not a toggle"). A protocol
     * that one day sends '1'/'0' for a boolean widens the test HERE, not at each
     * consumer.
     *
     * Deliberately separate from hot_value, which is purely VISUAL. The two
     * coincide for nearly every value, but not by definition: a water valve is
     * logically active when Open, while Closed is the state that warrants the
     * hot icon. Anything asking "is this on?" must read this, never hot_value.
     *
     * @param {object} Attribute_ - Row from attribute_dict (.type, .value_category)
     * @param {object} Cad        - Matched cluster_adapter_dict row
     * @returns {boolean|null} true = active, false = inactive, null = not a toggle
     */
    _isActiveState(Attribute_, Cad) {
        if (Attribute_.type !== 'boolean' || Attribute_.value_category !== 'mapped') return null;
        return Cad.inbound_value === 'true';
    }

    // ========================================================================
    // BITMAP
    // ========================================================================

    /**
     * Resolve a bitmap attribute by decomposing the inbound integer into its
     * active bit fields and looking up each active field's display name.
     *
     * Each bit field in CLUSTER_ADAPTER_DICT is stored with inbound_value equal
     * to its mask (e.g. '1', '2', '4'). A field is active when the bitwise AND
     * of the raw integer and the mask is non-zero.
     *
     * When no bits are set (raw value = 0), the explicit zero-value row
     * (inbound_value = '0') is looked up directly. The importer always
     * generates this row with internal_value = 'None' as a default —
     * hand-curate per attribute for context-specific labels such as 'Unoccupied'.
     *
     * Per-bit override rows (endpoint_type_id != 0) are checked first for each
     * active bit so device-type-specific display names and hot_value are used
     * when available. Falls back to the generic row for bits with no override.
     *
     * new_value is stored as the raw integer so downstream logic (watches,
     * routines) can do bitwise comparisons against the original value.
     * The zero-value row's internal_value ('None') is used as new_value when
     * no bits are set, giving fires a clean discrete value to compare
     * against rather than a raw 0.
     *
     * @param {object} Attribute_       - Row from attribute_dict
     * @param {*}      raw_value        - Wire value from adapter (integer)
     * @param {number} endpoint_type_id - Used to check override rows per bit
     * @returns {{ new_value: *, display_name: string }}
     */
    _resolveBitmap(Attribute_, raw_value, endpoint_type_id = 0) {
        const int_value = parseInt(raw_value, 10);

        // Every mask this attribute can carry on this endpoint type — the type's
        // override rows laid over the generic ones, per mask key.
        const Rows_ = this.app.Dictionaries.adapterValues(
            Attribute_.protocol, Attribute_.cluster_id, Attribute_.attribute_id, endpoint_type_id,
        );

        // ── Zero value — look up the explicit zero row ─────────────────────
        // The importer always generates inbound_value='0' for every bitmap
        // attribute so this lookup is always expected to succeed.
        if (int_value === 0 || isNaN(int_value)) {
            const Zero_ = Rows_['0'] ?? null;

            if (!Zero_) {
                this._missing('ValueResolver._resolveBitmap',
                    `zero-value row missing: protocol=${Attribute_.protocol} ` +
                    `cluster_id=${Attribute_.cluster_id} attribute_id=${Attribute_.attribute_id}`
                );
                return { new_value: 0, display_name: 'None' };
            }

            return { new_value: Zero_.internal_value, display_name: Zero_.internal_value, hot_value: Zero_.hot_value ?? null };
        }

        // ── Non-zero — scan all bit field rows and find active bits ────────
        const mask_rows = Object.values(Rows_).filter(row => row.inbound_value !== '0');

        if (mask_rows.length === 0) {
            this._missing('ValueResolver._resolveBitmap',
                `CLUSTER_ADAPTER_DICT: protocol=${Attribute_.protocol} ` +
                `cluster_id=${Attribute_.cluster_id} attribute_id=${Attribute_.attribute_id}`
            );
            return { new_value: int_value, display_name: String(raw_value) };
        }

        // The rows are already the type's own, so an active bit needs no second
        // lookup — the override, where there is one, is what is being scanned.
        const active = mask_rows.filter(row => {
            const mask = parseInt(row.inbound_value, 10);
            return !isNaN(mask) && (int_value & mask) !== 0;
        });

        const display_name = active.length > 0
            ? active.map(row => row.internal_value).join(', ')
            : 'None';

        // Use internal_value for consistency with the zero-value path.
        // Single active bit → return that row's internal_value (e.g. 'Occupied').
        // Multiple active bits → join internal_values as a comma-separated string.
        // Fallback to raw integer if no rows matched (should not happen).
        const new_value = active.length === 1
            ? active[0].internal_value
            : active.length > 1
                ? active.map(row => row.internal_value).join(', ')
                : int_value;

        // hot_value: 1 if any active bit is hot, null if no bit defines hot_value, else 0
        const hot_value = active.some(row => row.hot_value === 1)
            ? 1
            : active.every(row => row.hot_value === null)
                ? null
                : 0;

        return { new_value, display_name, hot_value };
    }

    // ========================================================================
    // NUMERIC
    // ========================================================================

    _resolveNumeric(Attribute_, raw_value, cluster_cid = null) {
        const conversion_type = Attribute_.conversion_type || 'linear';

        switch (conversion_type) {
            case 'linear':
                return this._resolveLinear(Attribute_, raw_value, cluster_cid);

            case 'illuminance':
            case 'color_temp':
            case 'epoch':
            case 'level':
                // Protocol-specific encodings — delegate to the protocol adapter
                // so ValueResolver stays free of protocol wire-format knowledge.
                return this.app.adapterFor(Attribute_.protocol)
                    .resolveConversion(Attribute_, raw_value);

            case 'custom':
                // Concrete custom encodings are registered in the adapter's
                // resolveConversion() method as new device types require them.
                return this.app.adapterFor(Attribute_.protocol)
                    .resolveConversion(Attribute_, raw_value);

            default:
                log(this.app, 'WARN', 'ValueResolver._resolveNumeric',
                    `Unknown conversion_type="${conversion_type}" — using linear`);
                return this._resolveLinear(Attribute_, raw_value, cluster_cid);
        }
    }

    _resolveLinear(Attribute_, raw_value, cluster_cid = null) {
        const multiplier   = Attribute_.multiplier ?? 1.0;
        const precision    = Attribute_.precision  ?? 2;

        // `precision` is the DISPLAY decimal count. Temperature is stored in °C but
        // shown (and rounded) in the user's unit on the client, so keep its stored
        // value at ≥1 decimal even when display precision is 0 — otherwise rounding
        // the stored °C to a whole number makes °F display jump in ~1.8° steps and
        // breaks whole-degree °F setpoint stepping (two °F map to one whole °C).
        const stored_precision = Attribute_.type === 'temperature'
            ? Math.max(precision, 1)
            : precision;

        const new_value    = parseFloat((raw_value * multiplier).toFixed(stored_precision));

        return { new_value, display_name: this._format(Attribute_, new_value, this.unitOf(Attribute_, cluster_cid)) };
    }

    /**
     * The unit a reading is printed in: the one the DEVICE says it reports in,
     * when its protocol lets the device choose (see ProtocolAdapter.reportedUnit),
     * else the dictionary's. THE one answer, so a card and a chart of the same
     * reading cannot name two different units.
     *
     * @param {object}      Attribute_  - Row from attribute_dict
     * @param {string|null} cluster_cid - the reading's cluster; null when there is
     *                                    no device in the question (a routine name)
     * @returns {string|null}
     */
    unitOf(Attribute_, cluster_cid = null) {
        const reported = cluster_cid
            ? this.app.adapterFor(Attribute_.protocol)?.reportedUnit?.(cluster_cid, Attribute_.attribute_id)
            : null;
        return reported ?? Attribute_.unit ?? null;
    }

    /**
     * A resolved number as its dictionary says to print it — precision, then
     * unit. A unit that is a word or abbreviation stands apart from the number
     * ("1019 ppm", "230 V"); a sign hugs it ("52.9%", "21.5°C").
     */
    _format(Attribute_, value, unit = Attribute_.unit) {
        const formatted = Number(value).toFixed(Attribute_.precision ?? 2);
        if (!unit) return formatted;
        return /^[A-Za-zµ]/.test(unit) ? `${formatted} ${unit}` : `${formatted}${unit}`;
    }

    /**
     * A stored value printed the way a report should print it — the same
     * rounding and unit an incoming reading gets.
     *
     * ★ THE ONE SPELLING, for the things that name a value without having
     * received one: an auto-derived routine name says what a step writes, and
     * the number in `params` is the system's (21.666… °C), not a sentence. It
     * has always been printed with String(), which was harmless only while every
     * such value happened to be a whole number.
     *
     * ⚠ SAYS °C AND MEANS IT. The server has no user and therefore no unit
     * preference; a name derived here is the SERVER's word for the step. Where
     * there IS a user — every client surface — the conversion is theirs to do.
     *
     * @returns {string|null} null when the attribute is unknown or non-numeric,
     *                        so the caller keeps whatever it was going to print.
     */
    displayOf(protocol, cluster_id, attribute_id, value) {
        const Attribute_ = this.app.Dictionaries.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id] ?? null;
        if (!Attribute_ || Attribute_.value_category !== 'numeric') return null;
        if (typeof value !== 'number') return null;
        return this._format(Attribute_, value);
    }

    /**
     * A reading at an attribute cid, as a sentence should print it — displayOf
     * for a numeric reading, the value as stored for anything else. For the
     * tokens that quote a live reading into a message: {source_value} and
     * {if_value} printed "21.666666666" until they came through here.
     *
     * @param {string} attribute_cid
     * @param {*}      value
     * @returns {string|null} null only when the value is
     */
    displayAt(attribute_cid, value) {
        if (value == null) return null;
        const { protocol, cluster_id, attribute_id, cluster_cid } = parseId(attribute_cid ?? '');
        const Attribute_ = this.app.Dictionaries.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id] ?? null;
        if (Attribute_?.value_category === 'numeric' && typeof value === 'number') {
            return this._format(Attribute_, value, this.unitOf(Attribute_, cluster_cid));
        }
        return String(value);
    }

    // ========================================================================
    // COMPLEX
    // ========================================================================

    /**
     * Handle structured attributes (arrays and named structs). The wire value
     * is already a parsed JS object or array from the protocol adapter —
     * store it as-is and produce a terse display string.
     *
     * Complex attributes are not evaluated by watches or routines at
     * this level; that is a future concern handled on a per-field basis.
     *
     * @param {object} _Attribute_ - Row from attribute_dict (reserved for future per-attribute overrides)
     * @param {*}      raw_value  - Parsed object/array from protocol adapter
     * @returns {{ new_value: *, display_name: string }}
     */
    _resolveComplex(_Attribute_, raw_value) {
        if (raw_value === null || raw_value === undefined) {
            return { new_value: null, display_name: 'None' };
        }
        const display_name = Array.isArray(raw_value)
            ? `[${raw_value.length} item${raw_value.length !== 1 ? 's' : ''}]`
            : '[Struct]';
        return { new_value: raw_value, display_name };
    }

    // ========================================================================
    // CUSTOM
    // ========================================================================

    /**
     * Dispatch by cluster/attribute identity for truly one-off conversions.
     * Add cases here as new device types require special handling.
     *
     * @param {object} Attribute_  - Row from attribute_dict
     * @param {*}      raw_value   - Raw value from protocol adapter
     * @returns {{ new_value: *, display_name: string }}
     */
    _resolveCustom(Attribute_, raw_value) {
        log(this.app, 'WARN', 'ValueResolver._resolveCustom',
            `No custom resolver for cluster=${Attribute_.cluster_id} ` +
            `attr=${Attribute_.attribute_id} — passing raw`);
        return { new_value: raw_value, display_name: String(raw_value) };
    }
}
