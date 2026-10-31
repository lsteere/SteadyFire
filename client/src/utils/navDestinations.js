// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// navDestinations.js — the top-level places both nav surfaces can send you
// ============================================================================
// ★ ONE TABLE, BECAUSE TWO SURFACES NOW OFFER THE SAME SIX DESTINATIONS.
// The hamburger menu used to be the only one, so its rows carried their own
// icon, label and gate inline. The bottom nav bar shows the same six, and a
// second hand-written copy of icon+label+gate is the kind of duplication that
// only shows up as a bug the day somebody edits one of them: a menu row and a
// bar button for the same page, drawn with different glyphs, or offered to
// different users.
//
// The Organizer (then Notes) is in the table for that reason and not by
// accident. It used to be a glyph in the Home header and a hand-written row of its own in the hamburger
// — two copies, and reachable from Home alone. It is a top-level page like the
// rest, so it is a row like the rest, and the hamburger no longer spells it out
// separately.
//
// Adding a top-level destination is adding a row here, and nothing else.
//
// A row is:
//   page     — the page key, which is also how the route guard and the active
//              marker identify it. Must exist in App.jsx's renderPage switch.
//   navKey   — the NavContext action that goes there. Both surfaces call
//              useNav()[navKey], so both inherit the dirty-editor guard and the
//              already-on-this-page no-op that guardedNav() wraps them in.
//   labelKey — i18n key. The bar shows icons only, but it still needs this for
//              the tooltip and the accessible name.
//   Icon     — the component, not an element: the callers size and place it.
//   bar      — false keeps a destination OUT of the bottom bar (hamburger
//              only). The bar holds the places visited daily; the Range library
//              is set up once and revisited rarely.
//
// ⚠ THERE IS NO `command` FIELD, AND ADDING ONE WOULD BE A THIRD COPY. Whether
// a user may open a page is already answered once, by PAGE_COMMAND in
// pageAccess.js, and that is the answer the route guard enforces on push. A
// gate written here could disagree with it — offering a row that pushing then
// silently refuses, or hiding one the user is perfectly entitled to. Callers
// filter with `visibleDestinations(user)` below, which asks pageAccess.
//
// `hidden` is the other question — not whether this user MAY open a page, but
// whether a feature switch has put it out of sight (the Range library, with
// the Ranges switch off and nothing using a Range). App answers it once, as
// NavContext's `hiddenPages`, and both surfaces pass it through.

import {
    LocationIcon,
    DeviceIcon,
    ActionIcon,
    WatchIcon,
    ScheduleIcon,
    NotesIcon,
    RangeIcon,
} from './Icons.jsx';
import { pageAllowed } from './pageAccess.js';

/** Top-level destinations, in the order both surfaces present them. */
export const NAV_DESTINATIONS = [
    { page: 'location',  navKey: 'onLocationManager',  labelKey: 'menu.locations',  Icon: LocationIcon },
    { page: 'devices',   navKey: 'onDevices',          labelKey: 'menu.devices',    Icon: DeviceIcon   },
    { page: 'routine',   navKey: 'onRoutineManager',   labelKey: 'menu.routines',   Icon: ActionIcon   },
    { page: 'watches',   navKey: 'onWatchesManager',   labelKey: 'menu.watches',    Icon: WatchIcon    },
    { page: 'schedules', navKey: 'onSchedulesManager', labelKey: 'menu.schedules',  Icon: ScheduleIcon },
    { page: 'ranges',    navKey: 'onRangesManager',    labelKey: 'menu.ranges',     Icon: RangeIcon,   bar: false },
    { page: 'organizer', navKey: 'onOrganizer',        labelKey: 'menu.organizer',  Icon: NotesIcon    },
];

/** The rows this user may actually open — the same answer the route guard gives. */
export function visibleDestinations(user, hidden = []) {
    return NAV_DESTINATIONS.filter(d => pageAllowed(user, d) && !hidden.includes(d.page));
}

/** The rows the bottom bar shows: the visible ones it is not kept out of. */
export function barDestinations(user, hidden = []) {
    return visibleDestinations(user, hidden).filter(d => d.bar !== false);
}

/** Is this page key one of the top-level destinations? */
export function isNavDestination(page) {
    return NAV_DESTINATIONS.some(d => d.page === page);
}
