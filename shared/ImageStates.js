// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// IMAGE STATES
// ============================================================================
// Which image variant a service wears, from its device type's ordered rule list
// (endpoint_type_image_dict, migration 3024). Browser-safe: the client decides
// the variant, because live changes patch primary_attrs in place and nothing
// rebuilds the service object; the server reads only the shape rule, to refuse
// a list the client could never evaluate.
//
// A row is { image_state, cluster_id, attribute_id, comparison_operator,
// internal_value, threshold_value }. A row with no attribute is the DEFAULT: it
// always holds, and it may only stand last, since nothing after it is reached.
// ============================================================================

import { matchesCondition, COMPARISON_OPERATORS, isRangeOperator } from './Severity.js';

// A variant SUFFIX — the part after the last '-' in <image>-<state>.svg — so
// a hyphen can never be part of one.
export const IMAGE_STATE_RE = /^[a-z0-9_]+$/;

export const isDefaultImageRow = (Row_) => Row_?.attribute_id == null;

/**
 * The variant the first holding row names, or null when the type has no rows
 * or none holds (the caller then falls back to the hot/cold axis).
 *
 * A condition on an attribute the service does not carry, or has never
 * reported, does not hold — an unknown reading must not pick a picture.
 *
 * @param {object[]|null} rows          - the type's rows, in sort order
 * @param {object[]|null} primary_attrs - the service's live attribute list
 * @returns {string|null}
 */
export function pickImageState(rows, primary_attrs) {
    for (const Row_ of rows ?? []) {
        if (isDefaultImageRow(Row_)) return Row_.image_state;
        const Attr_ = (primary_attrs ?? []).find(a =>
            a.cluster_id === Row_.cluster_id && a.attribute_id === Row_.attribute_id);
        if (Attr_ && matchesCondition(Row_, Attr_.value)) return Row_.image_state;
    }
    return null;
}

/**
 * Why this row list cannot be saved, or null when it can.
 *
 * @param {object[]} rows
 * @returns {string|null}
 */
export function imageStatesProblem(rows) {
    for (const [i, Row_] of rows.entries()) {
        if (!IMAGE_STATE_RE.test(Row_?.image_state ?? '')) {
            return `"${Row_?.image_state}" is not an image state`;
        }
        if (isDefaultImageRow(Row_)) {
            if (i !== rows.length - 1) return 'the default image state must be last';
            continue;
        }
        if (!Number.isInteger(Row_.cluster_id) || !Number.isInteger(Row_.attribute_id)) {
            return 'an image state condition needs a cluster and an attribute';
        }
        if (!COMPARISON_OPERATORS.has(Row_.comparison_operator)) {
            return `unknown comparison "${Row_.comparison_operator}"`;
        }
        if (Row_.internal_value == null || Row_.internal_value === '') {
            return 'an image state condition needs a value';
        }
        if (isRangeOperator(Row_.comparison_operator)
            && (Row_.threshold_value == null || Row_.threshold_value === '')) {
            return 'a range needs an upper value';
        }
    }
    return null;
}
