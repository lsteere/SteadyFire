// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// IMAGE STATES
// ============================================================================
// Which image variant a service wears, from its device type's ordered rule list
// (endpoint_type_image_dict, migrations 3024/3025) — the ONLY thing that picks
// one; hot means the service is active right now. Browser-safe: the client decides
// the variant, because live changes patch primary_attrs in place and nothing
// rebuilds the service object; the server reads only the shape rule, to refuse
// a list the client could never evaluate.
//
// A row is { image_state, subject, cluster_id, attribute_id,
// comparison_operator, internal_value, threshold_value }. `subject` says what
// it tests (migration 3038):
//   'attribute'  one of the service's attributes — or, with no attribute, the
//                DEFAULT: it always holds, and may only stand last, since
//                nothing after it is reached.
//   'level'      the service's WORST Range level, 0–5, held in internal_value
//                and compared with 'gte' (design/Ranges_Design.md §1.5). A
//                service with no band in force has no worst level, and no level
//                row holds.
// ============================================================================

import { matchesCondition, COMPARISON_OPERATORS, isRangeOperator } from './Severity.js';

// A variant SUFFIX — the part after the last '-' in <image>-<state>.svg — so
// a hyphen can never be part of one.
export const IMAGE_STATE_RE = /^[a-z0-9_]+$/;

export const IMAGE_SUBJECT = Object.freeze({ ATTRIBUTE: 'attribute', LEVEL: 'level' });

export const isLevelImageRow   = (Row_) => Row_?.subject === IMAGE_SUBJECT.LEVEL;
export const isDefaultImageRow = (Row_) => !isLevelImageRow(Row_) && Row_?.attribute_id == null;

/**
 * What a service's picture DEPICTS: the worst Range level when its type's rules
 * test the level (the air-quality picture), otherwise its headline (a door's
 * Open/Closed, a thermometer's temperature). The one thing that may sit under
 * the picture (client/src/utils/placements.js) — anything else is a chip, so
 * the caption can never disagree with the artwork above it.
 *
 * @param {object[]|null} rows - the type's image rules
 * @returns {string} IMAGE_SUBJECT.LEVEL | IMAGE_SUBJECT.ATTRIBUTE
 */
export function pictureSubject(rows) {
    return (rows ?? []).some(isLevelImageRow) ? IMAGE_SUBJECT.LEVEL : IMAGE_SUBJECT.ATTRIBUTE;
}

/**
 * The variant a service wears right now.
 *
 *   offline   → cold. What is on file is only the LAST state heard, so a
 *               light that went offline while on must not keep glowing.
 *   no rows   → hot: nothing says when it is active, so a reachable
 *               reading-only service (a thermometer, a bridge) is.
 *   rows      → the first that holds; none holding → cold, because the rows
 *               ARE the statement of when the service is active.
 *
 * A condition on an attribute the service does not carry, or has never
 * reported, does not hold — an unknown reading must not pick a picture.
 *
 * @param {object[]|null} rows          - the type's rows, in sort order
 * @param {object[]|null} primary_attrs - the service's live attribute list
 * @param {boolean}       online
 * @param {number|null}   worst_level   - the service's worst Range level, or
 *                                        null when no band is in force
 * @returns {string}
 */
export function pickImageState(rows, primary_attrs, online, worst_level = null) {
    if (!online) return 'cold';
    if (!rows?.length) return 'hot';
    for (const Row_ of rows) {
        if (isDefaultImageRow(Row_)) return Row_.image_state;
        if (isLevelImageRow(Row_)) {
            if (worst_level != null && worst_level >= Number(Row_.internal_value)) return Row_.image_state;
            continue;
        }
        const Attr_ = (primary_attrs ?? []).find(a =>
            a.cluster_id === Row_.cluster_id && a.attribute_id === Row_.attribute_id);
        if (Attr_ && matchesCondition(Row_, Attr_.value)) return Row_.image_state;
    }
    return 'cold';
}

// Whether a card prints its headline reading under the picture — a per-type
// choice (endpoint_type_dict.headline_caption, migration 3031).
//   auto    a measurement (no hot/cold concept) on a type whose pictures do not
//           carry its state: a thermometer shows "22°", a switch whose image
//           rules already show it pressed does not repeat a bare "0".
//   always  even when the rules pick the picture — a SCALE the picture can only
//           suggest, like an air-quality rating's six steps.
//   never   the picture says enough.
export const HEADLINE_CAPTIONS = ['auto', 'always', 'never'];

// Where a type's service stands among a device's services — the first one's
// picture stands for the whole device and opens its page (endpoint_type_dict.
// service_rank, migration 3035). Lower comes first; ties keep the device's own
// endpoint order. Most types stay at the default: only a reading that rides
// along on another device's job (a motion sensor's light level) is pushed back.
export const SERVICE_RANKS = [10, 20, 30, 40, 50, 60, 70, 80, 90];
export const SERVICE_RANK_DEFAULT = 50;

/**
 * Does this service's TYPE put its headline under the picture by default?
 * The catalog's answer (endpoint_type_dict.headline_caption) — a default the
 * service's own placements may override (client/src/utils/placements.js). Asked
 * of the type, not the value: a reading that is momentarily empty does not move.
 *
 * @param {object}      svc      - the service POJO (image_states, headline_caption)
 * @param {object|null} headline - the headline attribute
 * @returns {boolean}
 */
export function typeCaptionsHeadline(svc, headline) {
    if (!headline) return false;
    switch (svc?.headline_caption ?? 'auto') {
        case 'always': return true;
        case 'never':  return false;
        default:       return !svc?.image_states?.length && headline.hot_value == null;
    }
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
        if (isLevelImageRow(Row_)) {
            const level = Number(Row_.internal_value);
            if (!(Number.isInteger(level) && level >= 0 && level <= 5)) {
                return 'a worst-level image state needs a level from 0 to 5';
            }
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
