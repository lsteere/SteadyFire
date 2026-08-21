// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _inventoryRow.js
// ============================================================================
// How one System Monitor inventory row decides what it says and where it goes.
//
// Pure, and separate from _subsystemStatusStrip.jsx, because this is a RULE and
// the strip is a CONTROL. It got the answer wrong once already: rows broken by
// a missing home location were filed under "Schedule · Does nothing" beside
// genuinely half-built records, and clicking one opened the editor of a record
// that had nothing wrong with it.
//
// ★ The two decisions are ONE decision. A row is grouped by its cause and sent
// to that cause's repair, so a heading can never promise a fix the click does
// not deliver.
// ============================================================================

import { REASON_FIX } from '../../../shared/Broken.js';

/**
 * Group heading and destination for a BROKEN row.
 *
 * Rows whose repair lives in a server setting are gathered under that setting —
 * all of them, whatever kind of record they are. That is the useful statement:
 * one thing is unset, here is everything it has stopped, fix it once. The
 * "<Function> · <Why>" grammar the other rows share is deliberately dropped for
 * these, because the function is the least interesting fact about such a row.
 *
 * @param {object}   row            - { function, situation, reason }
 * @param {function} t              - translator
 * @param {object}   situationKeys  - situation → i18n key
 * @returns {{group: string, fix: string|null}}
 */
export function brokenRowPresentation(row, t, situationKeys) {
    const fix = REASON_FIX[row?.reason] ?? null;
    // ★ The heading IS the reason's own sentence — the same string the card
    // shows. Naming the setting is the whole message, so a separate heading key
    // would only be a second wording of it, free to drift.
    if (fix) return { group: t(row.reason), fix };

    return {
        group: `${t(`monitor.fn_${row?.function}`)} · `
             + `${t(situationKeys[row?.situation] ?? 'monitor.why_dangling')}`,
        fix: null,
    };
}
