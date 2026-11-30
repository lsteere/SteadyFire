// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER VALUES — the library's values, in and out of the app's vocabulary
// ============================================================================
// Inside protocol/matter/ a value is what @matter/main hands us: named struct
// fields, raw bytes, a bitmap as an object of named flags. The rest of the app
// speaks one vocabulary for every protocol, so the shape changes at this edge:
//
//   bitmap   an integer. ValueResolver matches it against the catalog, and a
//            value travels as text in the event cid, where an object would read
//            as "[object Object]".
//   bytes    lower-case hex
//   bigint   a number when one holds it exactly, otherwise its decimal text
//
// ★ Conversion runs all the way down a value. A struct can reach a client as
// JSON, and JSON.stringify throws on a bigint.
//
// Takes the library's attribute model as an argument, so this file imports
// nothing of the library's and can be loaded before the library is configured.
// ============================================================================

import { GLOBAL_ATTRIBUTE } from '../../../../shared/GlobalAttributes.js';

const _METATYPE_BITMAP = 'bitmap';

// Every cluster has these, and the library keeps them apart from its own attributes.
// The library's state names for them:
const _GLOBAL_ATTRIBUTES = [
    { id: GLOBAL_ATTRIBUTE.GENERATED_COMMAND_LIST, name: 'generatedCommandList' },
    { id: GLOBAL_ATTRIBUTE.ACCEPTED_COMMAND_LIST,  name: 'acceptedCommandList' },
    { id: GLOBAL_ATTRIBUTE.ATTRIBUTE_LIST,         name: 'attributeList' },
    { id: GLOBAL_ATTRIBUTE.FEATURE_MAP,            name: 'featureMap' },
    { id: GLOBAL_ATTRIBUTE.CLUSTER_REVISION,       name: 'clusterRevision' },
];

/**
 * The bits a bitmap member occupies. A member's constraint is either one bit
 * ("0") or an inclusive range ("5 to 15").
 *
 * @param {object} Member - a field of the bitmap's model
 * @returns {{ first: number, last: number }|null} null if it states no position
 */
function _bitsOf(Member) {
    const Constraint = Member.constraint;
    const first = Constraint?.value ?? Constraint?.min;
    if (typeof first !== 'number') return null;
    return { first, last: Constraint.max ?? first };
}

/**
 * Pack a bitmap's named flags into an integer.
 *
 * Uses multiplication rather than `<<` because a 32-bit map's top bit would make
 * a shifted result negative.
 *
 * @param {object} Flags_     - e.g. { occupied: true }
 * @param {object} Attribute_ - the attribute's model
 * @returns {number}
 */
function _packBitmap(Flags_, Attribute_) {
    let packed = 0;
    for (const Member of Attribute_.definingModel?.children ?? []) {
        const value = Flags_[Member.propertyName];
        if (!value) continue;
        const Bits = _bitsOf(Member);
        if (Bits) packed += Number(value) * 2 ** Bits.first;
    }
    return packed;
}

function _plain(value) {
    if (typeof value === 'bigint') {
        const number = Number(value);
        return Number.isSafeInteger(number) ? number : value.toString();
    }
    if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');
    if (Array.isArray(value)) return value.map(_plain);
    if (value !== null && typeof value === 'object') {
        const Out = {};
        for (const key of Object.keys(value)) Out[key] = _plain(value[key]);
        return Out;
    }
    return value;
}

/**
 * Convert one attribute's value from the library into the app's vocabulary.
 *
 * @param {*}      value      - as the library holds it
 * @param {object} Attribute_ - the attribute's model, or null for one the
 *                              library has no definition of
 * @returns {*}
 */
export function toAppValue(value, Attribute_ = null) {
    if (value === null || value === undefined) return value;
    if (Attribute_?.effectiveMetatype === _METATYPE_BITMAP
     && typeof value === 'object' && !(value instanceof Uint8Array)) {
        return _packBitmap(value, Attribute_);
    }
    return _plain(value);
}

/**
 * Unpack a bitmap integer into the named flags the library takes. The reverse of
 * _packBitmap. A multi-bit member keeps its number; a one-bit member is a flag.
 */
function _unpackBitmap(packed, Attribute_) {
    const Flags_ = {};
    for (const Member of Attribute_.definingModel?.children ?? []) {
        const Bits = _bitsOf(Member);
        if (!Bits) continue;
        const width = Bits.last - Bits.first + 1;
        const value = Math.floor(packed / 2 ** Bits.first) % 2 ** width;
        Flags_[Member.propertyName] = width === 1 ? value === 1 : value;
    }
    return Flags_;
}

/**
 * Convert a value from the app's vocabulary into what the library takes, as
 * described by the model of the argument or attribute it is for.
 *
 * @param {*}      value  - a bitmap as an integer, bytes as Uint8Array or hex
 * @param {object} Model_ - the library's model, or null to pass the value through
 * @returns {*}
 */
export function fromAppValue(value, Model_ = null) {
    if (value === null || value === undefined || !Model_) return value;

    switch (Model_.effectiveMetatype) {
        case _METATYPE_BITMAP:
            return typeof value === 'number' ? _unpackBitmap(value, Model_) : value;
        case 'bytes':
            return typeof value === 'string' ? new Uint8Array(Buffer.from(value, 'hex')) : value;
        case 'array': {
            const Entry = Model_.children?.[0] ?? null;
            return Array.isArray(value) ? value.map(Item => fromAppValue(Item, Entry)) : value;
        }
        case 'object': {
            if (typeof value !== 'object' || value instanceof Uint8Array) return value;
            const Fields_ = Model_.definingModel?.children ?? Model_.children ?? [];
            const Out = {};
            for (const key of Object.keys(value)) {
                Out[key] = fromAppValue(value[key], Fields_.find(Field_ => Field_.propertyName === key) ?? null);
            }
            return Out;
        }
        default:
            return value;
    }
}

/**
 * Pack a cluster's feature flags into its FeatureMap integer. A cluster's
 * features name their own bit: { lighting: { id: 0, name: 'lighting' } }.
 *
 * @param {object} Flags_    - e.g. { lighting: true, offOnly: false }
 * @param {object} Features_ - the library's cluster.features
 * @returns {number}
 */
function _packFeatures(Flags_, Features_) {
    let packed = 0;
    for (const name of Object.keys(Features_ ?? {})) {
        if (Flags_?.[name]) packed += 2 ** Features_[name].id;
    }
    return packed;
}

/**
 * Every attribute one cluster on one endpoint holds, in the app's vocabulary.
 *
 * @param {object} State_   - the library's state for the cluster on that endpoint
 * @param {object} Cluster_ - the library's cluster definition
 * @returns {Map<number, *>} attribute_id -> value
 */
export function clusterValues(State_, Cluster_) {
    const Values = new Map();

    for (const [name, Attribute_] of Object.entries(Cluster_.attributes ?? {})) {
        if (Attribute_?.id === undefined || !(name in State_)) continue;
        Values.set(Attribute_.id, toAppValue(State_[name], Attribute_.schema ?? null));
    }
    for (const { id, name } of _GLOBAL_ATTRIBUTES) {
        if (!(name in State_)) continue;
        Values.set(id, id === GLOBAL_ATTRIBUTE.FEATURE_MAP ? _packFeatures(State_[name], Cluster_.features) : toAppValue(State_[name]));
    }
    return Values;
}
