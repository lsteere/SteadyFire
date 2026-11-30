// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _rowInventory.js
// ============================================================================
// How one System Monitor inventory row decides what it says and where it goes.
//
// Pure, and separate from subsystemStatusStrip.jsx, because this is a RULE and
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
import { severityOf, levelOfResponse, RESPONSE } from '../../../shared/Severity.js';

/**
 * The severity LEVEL of one inventory row — or of one summary-line tally entry,
 * which carries the same fact fields (Inventory.js `inventoryCounts`).
 *
 * ★ ONE rule for both, so a pill on the Service Status summary line can never
 * read a different level from the rows it counts. Each section reads its level
 * a different way, and that is the reason it lives in one place:
 *
 *   offline   through the device resolver (`forDevice`), from the importance
 *             the server shipped as a FACT, so a device reads the same level
 *             here as it does on its own card.
 *   broken    through severityOf, from the situation and the response the
 *             record inherited from whatever broke it. Deliberately not
 *             levelOfResponse() directly: that happened to give the same answer,
 *             but it re-implemented the last step of severityOf() and would have
 *             silently disagreed with the cards the next time the model moved.
 *             It already had, once — see CONFIGURABLE_SITUATIONS.
 *   disabled  levelOfResponse, and this is the one place that distinction is
 *             deliberate rather than the shortcut the Broken rows warn against:
 *             severityOf answers "how bad is what is WRONG here", and nothing is
 *             wrong here. A switched-off device reports no situation at all — by
 *             design, so that switching one off to stop it alarming cannot
 *             produce the alarm — which makes severityOf structurally incapable
 *             of levelling this list. The question these rows ask is how much it
 *             matters that this is off (a switched-off freezer must not look like
 *             a switched-off porch lamp), and a response IS that answer.
 *
 * @param {'offline'|'broken'|'disabled'} section
 * @param {object}   row       - { importance, situation? }
 * @param {function} forDevice - useSeverity().forDevice
 * @returns {number} a LEVEL
 */
export function inventoryLevel(section, row, forDevice) {
    if (section === 'offline')  return forDevice({ status: 2, importance: row.importance }).level;
    if (section === 'broken')   return severityOf([row.situation], row.importance).level;
    return levelOfResponse(row.importance);
}

/**
 * A level → the response the user chose to get it, for words beside a colour.
 * Derived from levelOfResponse rather than written as a second table: the two
 * are one-to-one by construction (shared/Severity.js), and a copy would be free
 * to drift.
 *
 * @param {number} level
 * @returns {string|null} a RESPONSE value
 */
export function responseOfLevel(level) {
    return Object.values(RESPONSE).find(r => levelOfResponse(r) === level) ?? null;
}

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
