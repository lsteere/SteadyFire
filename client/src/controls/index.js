// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controls/index.js
// ============================================================================
// Device page registry — maps the control a service TYPE wears to a custom
// rendering component for the service card and the service detail page.
//
// ★ KEYED BY THE CATALOG'S `endpoint_type_dict.control`, which the service
// carries as `svc.control` (DeviceProjection). The type row says which control
// it wears, so no protocol name is written here, and a type two protocols serve
// (a temperature sensor) wears the same control because each row says so — a
// table keyed `Protocol.type_id` had to list every protocol by hand, and a
// second one serving a type got the generic icon until somebody noticed.
//
// controlRegistry.test.js holds the two halves together: every key here is a
// control the migration stream names, and every control it names has a key —
// either mismatch is silent, the generic icon on that type with nothing said.
//
// To add a custom control for a new device type:
//   1. Create a component in this directory (e.g. _MyDevice.jsx)
//   2. Import it here under a control name
//   3. A migration sets endpoint_type_dict.control to that name on each type
//      (every protocol) that wears it
//
// ── The component contract ───────────────────────────────────────────────────
// Custom components receive:
//   service     — service POJO from DEVICE_GET (carries primary_attrs, which
//                 holds EVERY non-metadata attribute of every cluster, not just
//                 the headline one — see DeviceProjection.buildPrimaryAttrs)
//   online      — boolean
//   send        — WebSocket send fn; returns a Promise
//   variant     — 'card' | 'detail'
//   iconHeight  — optional pixel override; otherwise derived from `variant`
//
// ⚠ `variant` IS THE CONTEXT SIGNAL. Never infer context from iconHeight.
// Controls used to gate their interactive parts on `iconHeight >= 100`, meaning
// "am I the full-size hero?" — but the detail page passes no height at all, so
// the answer came from each component's OWN default, and the three defaults
// disagreed (150, 95, 95). A new control defaulting under 100 would have
// rendered no controls at all on the page it was written for, silently.
//
// A control must not resolve its own artwork: render `ServiceImage` from
// deviceComponents.jsx, which carries variant resolution and the 404 fallback.
// CARD_ICON_HEIGHT comes from there too — importing it back out of this file
// would be a module cycle, since this is the file that imports the controls.
// ============================================================================

import Thermostat        from './_Thermostat.jsx';
import TemperatureSensor from './_TemperatureSensor.jsx';

export const CONTROL_REGISTRY = {
    thermostat:         Thermostat,
    temperature_sensor: TemperatureSensor,
};

/**
 * The custom control a service wears, or null for the generic icon treatment.
 *
 * THE one lookup — every call site goes through this. A kit wears what its kit
 * type names, the same way.
 *
 * @param {object|null} svc - service POJO
 * @returns {Function|null} React component, or null
 */
export function controlFor(svc) {
    return (svc?.control && CONTROL_REGISTRY[svc.control]) || null;
}

// The controls that draw the service's readings THEMSELVES — the thermostat's
// dial carries its temperatures and setpoints — and so own the slot under the
// picture. Every other control draws only a picture (the thermometer) and
// puts the ordinary picture chip under it (PictureChip).
const OWNS_PICTURE_SLOT = new Set([Thermostat]);

/**
 * Does this service have the standard slot under its picture? What the
 * placements resolver is told (utils/placements.js `pictureSlot`).
 *
 * @param {object|null} svc - service POJO
 * @returns {boolean}
 */
export function hasPictureSlot(svc) {
    return !OWNS_PICTURE_SLOT.has(controlFor(svc));
}
