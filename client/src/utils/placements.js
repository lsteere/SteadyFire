// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// placements.js — where each of a service's readings shows
// ============================================================================
// ★ THE ONE RULE (design/Ranges_Design.md §5.6). Every reading a service or
// kit could show, and the worst level across its Ranges, sits UNDER THE
// PICTURE, as a CHIP, or HIDDEN. The card, the service page and the kit page
// all ask this, and nothing else decides it.
//
// ★★ ONLY WHAT THE PICTURE DEPICTS MAY SIT UNDER IT (decided 2026-10-20):
// the headline, or the worst level when the type's pictures follow the level
// (shared/ImageStates.js pictureSubject). It is a switch — that, or nothing —
// so a caption can never disagree with the artwork above it. Every other
// reading is a chip or hidden.
//
// A person's choices ride on the projection (`svc.placements`, App.Placement);
// everything not chosen takes the catalog's default:
//   · under the picture — the subject, on when the TYPE prints its headline
//     (typeCaptionsHeadline) or, for a level picture, when a reading wears a
//     Range; otherwise nothing,
//   · a chip — a calculated reading, a reading wearing a Range, a reading the
//     catalog shows (display_in_ui) and that has a value, a kit member's own
//     headline; and a default that a choice pushed out from under the picture,
//   · hidden — everything else, and the worst level when not under the picture.
//
// Only what is displayed is decided here. The headline — what the service is
// ABOUT, which its image rules test and its "last changed" follows — stays the
// catalog's, and a hidden reading still wears its Range and still darkens the
// picture.
//
// A custom layout (the thermostat) draws its own picture and owns what sits
// under it: `pictureSlot: false`, and the headline its art already shows is
// hidden by default rather than repeated as a chip.
// ============================================================================

import { PLACEMENT, LEVEL_ITEM } from '../../../shared/Placements.js';
import { typeCaptionsHeadline, pictureSubject, IMAGE_SUBJECT } from '../../../shared/ImageStates.js';
import { pickPrimaryAttr, readingCid, serviceWorstBand, durationReadings } from './attributes.js';

// The worst level as an item: its level for the shade, the band's name for
// the words. A level is a number (0–5) and says nothing by itself; "Left Open"
// and "Pipes sweating" do.
const levelItem = Worst_ => ({ key: LEVEL_ITEM, kind: 'level',
                               level: Worst_?.level ?? null, band_name: Worst_?.name ?? null });

/**
 * @typedef {object} PlacedItem
 * @property {string}  key        - the reading's cid, or 'level'
 * @property {string}  kind       - 'reading' | 'level'
 * @property {object}  [reading]  - the reading (kind 'reading')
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
 *             level picture with no Range). defaultPicture: the subject when the
 *             catalog puts it there, whatever has been chosen.
 */
export function placements(svc, { pictureSlot = true } = {}) {
    const chosen    = svc?.placements ?? {};
    const headline  = pickPrimaryAttr(svc?.primary_attrs);
    const captioned = typeCaptionsHeadline(svc, headline);
    const durations = durationReadings(svc);
    const all       = [...(svc?.primary_attrs || []), ...(svc?.calc_readings || []), ...durations];
    // `band` is there whenever a reading wears a Range — on a door's "Open
    // for", even while it is Closed and in no band.
    const wearsRange = all.some(r => r?.band);

    const items = [
        ...(svc?.primary_attrs || [])
            .filter(a => a.cluster_cid && !a.is_utility
                && (a.is_telemetry || a.display_in_ui || a.band || a.member_headline
                    || (a === headline && pictureSlot)))
            .map(a => ({ key: readingCid(a), kind: 'reading', reading: a })),
        // "Open for", "Closed for" — under the headline they time.
        ...durations.map(d => ({ key: d.value_cid, kind: 'reading', reading: d })),
        ...(svc?.calc_readings || []).map(c => ({ key: c.calc_cid, kind: 'reading', reading: c })),
        ...(wearsRange ? [levelItem(serviceWorstBand(svc))] : []),
    ];

    const headlineKey   = headline ? readingCid(headline) : null;
    const has           = key => items.some(i => i.key === key);
    const byLevel       = pictureSubject(svc?.image_states) === IMAGE_SUBJECT.LEVEL;
    const subject = !pictureSlot ? null
        : byLevel ? (wearsRange ? LEVEL_ITEM : null)
        : has(headlineKey) ? headlineKey
        : null;
    const defaultPicture = subject && (byLevel || captioned) ? subject : null;
    const pictureKey = !subject ? null
        : chosen[subject] === PLACEMENT.PICTURE ? subject
        : subject === defaultPicture && chosen[subject] == null ? subject
        : null;

    for (const it of items) {
        const own = chosen[it.key];
        it.chosen  = own != null;
        // Where it sits with nothing chosen — what a choice equal to it should
        // be stored as: nothing at all.
        it.default = it.key === defaultPicture ? PLACEMENT.PICTURE
            : _default(it, { defaultPicture: null, headlineKey, captioned, pictureSlot });
        if (it.key === pictureKey)                               it.placement = PLACEMENT.PICTURE;
        else if (own === PLACEMENT.CHIP || own === PLACEMENT.HIDDEN) it.placement = own;
        else                                                     it.placement = _default(it, { defaultPicture, headlineKey, captioned, pictureSlot });
    }

    return {
        picture: items.find(i => i.placement === PLACEMENT.PICTURE) ?? null,
        chips:   items.filter(i => i.placement === PLACEMENT.CHIP),
        items,
        subject,
        defaultPicture,
    };
}

function _default(it, { defaultPicture, headlineKey, captioned, pictureSlot }) {
    // Pushed out from under the picture by a choice: still shown, as a chip.
    if (it.key === defaultPicture) return PLACEMENT.CHIP;
    if (it.kind === 'level') return PLACEMENT.HIDDEN;
    // A custom layout's art already shows the headline its type captions.
    if (!pictureSlot && captioned && it.key === headlineKey) return PLACEMENT.HIDDEN;
    const r = it.reading;
    if (r.calc_cid || r.band) return PLACEMENT.CHIP;
    if ((r.display_in_ui || r.member_headline) && r.value != null) return PLACEMENT.CHIP;
    return PLACEMENT.HIDDEN;
}
