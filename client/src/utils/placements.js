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
// A person's choices ride on the projection (`svc.placements`, App.Placement);
// everything not chosen takes the catalog's default:
//   · under the picture — the headline, when its TYPE prints it
//     (typeCaptionsHeadline); otherwise the worst level, when a reading wears a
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
import { typeCaptionsHeadline } from '../../../shared/ImageStates.js';
import { pickPrimaryAttr, readingCid, serviceWorstBand } from './attributes.js';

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
 *             defaultPicture: ?string }} defaultPicture: the key the catalog
 *             puts under the picture, whatever has been chosen
 */
export function placements(svc, { pictureSlot = true } = {}) {
    const chosen    = svc?.placements ?? {};
    const headline  = pickPrimaryAttr(svc?.primary_attrs);
    const captioned = typeCaptionsHeadline(svc, headline);
    const all       = [...(svc?.primary_attrs || []), ...(svc?.calc_readings || [])];
    // `band` is there whenever a reading wears a Range — on a door wearing only
    // an Open Range, even while it is Closed and none is in force.
    const wearsRange = all.some(r => r?.band);

    const items = [
        ...(svc?.primary_attrs || [])
            .filter(a => a.cluster_cid && !a.is_utility
                && (a.is_telemetry || a.display_in_ui || a.band || a.states || a.member_headline
                    || (a === headline && captioned)))
            .map(a => ({ key: readingCid(a), kind: 'reading', reading: a })),
        ...(svc?.calc_readings || []).map(c => ({ key: c.calc_cid, kind: 'reading', reading: c })),
        ...(wearsRange ? [levelItem(serviceWorstBand(svc))] : []),
    ];

    const headlineKey   = headline ? readingCid(headline) : null;
    const has           = key => items.some(i => i.key === key);
    const defaultPicture = !pictureSlot ? null
        : captioned && has(headlineKey) ? headlineKey
        : wearsRange ? LEVEL_ITEM
        : null;
    const choicePicture = pictureSlot
        ? items.find(i => chosen[i.key] === PLACEMENT.PICTURE)?.key ?? null
        : null;
    const pictureKey = choicePicture
        ?? (defaultPicture && chosen[defaultPicture] == null ? defaultPicture : null);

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
