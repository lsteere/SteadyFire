// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// placements.js — where each of a service's readings shows
// ============================================================================
// ★ THE ONE RULE (design/Ranges_Design.md §5.6). Every reading a service or
// kit could show sits UNDER THE PICTURE, as a CHIP, or HIDDEN. The card, the
// service page and the kit page all ask this, and nothing else decides it.
//
// ★★ ONLY WHAT THE PICTURE DEPICTS MAY SIT UNDER IT, AND IT IS A SWITCH
// (decided 2026-10-20, made a switch on Service/Kit Settings 2026-10-21): the
// subject is under the picture or nowhere — never a chip, so it never says the
// same thing twice. Every other reading is a chip or hidden. The subject is
// (shared/ImageStates.js pictureSubject):
//   · the headline, on any ordinary picture,
//   · on a LEVEL picture (air quality) — the worst level once a Range is
//     attached, otherwise the device's own rating.
//
// ★★ THE WORST LEVEL EXISTS ONLY ON A LEVEL PICTURE (2026-10-21). On a door
// there is no band to show: how long it has been open is its counter. And
// once a level picture's Ranges take over, the device's rating is offered
// nowhere — two verdicts on one service is what the Ranges were attached to
// settle.
//
// A person's choices ride on the projection (`svc.placements`, App.Placement);
// everything not chosen takes the catalog's default:
//   · the subject — on when the TYPE prints its headline (typeCaptionsHeadline),
//     always on a level picture,
//   · a chip — a calculated reading, a reading wearing a Range, a reading the
//     catalog shows (display_in_ui) and that has a value, a kit member's own
//     headline,
//   · hidden — everything else, the time-in-state counter ("Open · 23m",
//     on a timed headline) included.
//
// Only what is displayed is decided here. The headline — what the service is
// ABOUT, which its image rules test and its "last changed" follows — stays the
// catalog's, and a hidden reading still wears its Range and still darkens the
// picture.
//
// A custom layout (the thermostat) draws its own picture and owns what sits
// under it: `pictureSlot: false`, no subject, and the headline its art already
// shows is hidden by default rather than repeated as a chip.
// ============================================================================

import { PLACEMENT, LEVEL_ITEM, TIME_IN_STATE_ITEM } from '../../../shared/Placements.js';
import { typeCaptionsHeadline, pictureSubject, isLevelPicture, isRatingAttr, IMAGE_SUBJECT } from '../../../shared/ImageStates.js';
import { pickPrimaryAttr, readingCid, serviceWorstBand, wearsRange } from './attributes.js';

// The worst level as an item: its level for the shade, the band's name for
// the words. A level is a number (0–5) and says nothing by itself; "Left Open"
// and "Pipes sweating" do.
const levelItem = Worst_ => ({ key: LEVEL_ITEM, kind: 'level',
                               level: Worst_?.level ?? null, band_name: Worst_?.name ?? null });

/**
 * @typedef {object} PlacedItem
 * @property {string}  key        - the reading's cid, 'level' or 'time_in_state'
 * @property {string}  kind       - 'reading' | 'level' | 'time'
 * @property {object}  [reading]  - the reading (kind 'reading'), or the timed
 *                                  headline (kind 'time')
 * @property {?number} [level]    - the worst level in force (kind 'level'), null when none
 * @property {?string} [band_name] - the band at that level, by its own name — what the
 *                                  chip says; the level is only its shade
 * @property {string}  placement  - 'picture' | 'chip' | 'hidden'
 * @property {string}  default    - where it would be with no choice made
 * @property {boolean} chosen     - a person chose it, rather than the default
 */

/**
 * @param {object}  svc
 * @param {object}  [opts]
 * @param {boolean} [opts.pictureSlot=true] - false for a custom layout
 * @returns {{ picture: ?PlacedItem, chips: PlacedItem[], items: PlacedItem[],
 *             subject: ?string, defaultPicture: ?string }}
 *             subject: the key of what the picture depicts — the only item that
 *             may sit under it; null when nothing can (no picture slot, or a
 *             level picture with neither a Range nor a rating of the device's
 *             own). defaultPicture: the subject when the
 *             catalog puts it there, whatever has been chosen.
 */
export function placements(svc, { pictureSlot = true } = {}) {
    const chosen    = svc?.placements ?? {};
    const rows      = svc?.image_states;
    const headline  = pickPrimaryAttr(svc?.primary_attrs);
    const captioned = typeCaptionsHeadline(svc, headline);
    const ranged    = wearsRange(svc);
    const byLevel   = isLevelPicture(rows);
    // A level picture's rating: what it follows with no Range attached, and
    // what a Range then supersedes.
    const superseded = a => byLevel && ranged && isRatingAttr(rows, a);
    const rating     = byLevel && !ranged ? (svc?.primary_attrs || []).find(a => isRatingAttr(rows, a)) ?? null : null;

    const items = [
        ...(svc?.primary_attrs || [])
            .filter(a => a.cluster_cid && !a.is_utility && !superseded(a)
                && (a.is_telemetry || a.display_in_ui || a.band || a.member_headline || a === rating
                    || (a === headline && pictureSlot)))
            .map(a => ({ key: readingCid(a), kind: 'reading', reading: a })),
        // "Open · 23m" — how long the headline has been in its state.
        ...(headline?.is_timed ? [{ key: TIME_IN_STATE_ITEM, kind: 'time', reading: headline }] : []),
        ...(svc?.calc_readings || []).map(c => ({ key: c.calc_cid, kind: 'reading', reading: c })),
        ...(byLevel && ranged ? [levelItem(serviceWorstBand(svc))] : []),
    ];

    const headlineKey = headline ? readingCid(headline) : null;
    const has         = key => items.some(i => i.key === key);
    const subject = !pictureSlot ? null
        : pictureSubject(rows, ranged) === IMAGE_SUBJECT.LEVEL ? LEVEL_ITEM
        : byLevel ? (rating ? readingCid(rating) : null)
        : has(headlineKey) ? headlineKey
        : null;
    const defaultPicture = subject && (byLevel || captioned) ? subject : null;
    // A stored "chip" on the subject is a choice the switch no longer offers:
    // it reads as no choice.
    const on = !!subject && (chosen[subject] === PLACEMENT.PICTURE
        || (chosen[subject] !== PLACEMENT.HIDDEN && subject === defaultPicture));

    for (const it of items) {
        const own = chosen[it.key];
        it.chosen = own != null;
        if (it.key === subject) {
            it.default   = subject === defaultPicture ? PLACEMENT.PICTURE : PLACEMENT.HIDDEN;
            it.placement = on ? PLACEMENT.PICTURE : PLACEMENT.HIDDEN;
            continue;
        }
        // Where it sits with nothing chosen — what a choice equal to it should
        // be stored as: nothing at all.
        it.default   = _default(it, { headlineKey, captioned, pictureSlot });
        it.placement = own === PLACEMENT.CHIP || own === PLACEMENT.HIDDEN ? own : it.default;
    }

    return {
        picture: items.find(i => i.placement === PLACEMENT.PICTURE) ?? null,
        chips:   items.filter(i => i.placement === PLACEMENT.CHIP),
        items,
        subject,
        defaultPicture,
    };
}

function _default(it, { headlineKey, captioned, pictureSlot }) {
    // A custom layout's art already shows the headline its type captions.
    if (!pictureSlot && captioned && it.key === headlineKey) return PLACEMENT.HIDDEN;
    if (it.kind === 'level' || it.kind === 'time') return PLACEMENT.HIDDEN;
    const r = it.reading;
    if (r.calc_cid || r.band) return PLACEMENT.CHIP;
    if ((r.display_in_ui || r.member_headline) && r.value != null) return PLACEMENT.CHIP;
    return PLACEMENT.HIDDEN;
}

/**
 * The item the picture depicts — the one the "Under the picture" switch
 * moves — or null when the picture can show nothing.
 *
 * @param {object}  svc
 * @param {object}  [opts] - as placements()
 * @returns {?PlacedItem}
 */
export function pictureSubjectItem(svc, opts) {
    const P_ = placements(svc, opts);
    return P_.subject ? P_.items.find(i => i.key === P_.subject) ?? null : null;
}
