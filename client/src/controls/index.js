// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controls/index.js
// ============================================================================
// Device page registry — maps an endpoint TYPE to a custom rendering component
// for the service card and the service detail page.
//
// ★ KEYED BY `Protocol.endpoint_type_id`, NOT by type name.
//
// The name is not unique across protocols, and the collisions are not
// hypothetical — they are on the three most numerous sensor types in the field:
//
//     type 67   Matter 'WaterLeakDetector'  vs  YoLink 'LeakSensor'
//     type 21   Matter 'ContactSensor'      vs  YoLink 'DoorSensor'
//     type 263  Matter 'OccupancySensor'    vs  YoLink 'MotionSensor'
//
// Keyed by name, a leak-sensor control registered as 'LeakSensor' works on every
// YoLink leak sensor and does NOTHING on a Matter one: no error, no warning,
// just the generic icon on half the fleet. (protocol, endpoint_type_id) is the
// primary key of endpoint_type_dict itself, so it is the only key that can't be
// ambiguous. A type serviced by both protocols is registered twice, on purpose —
// see TemperatureSensor.
//
// controlRegistry.test.js asserts every key here resolves to a real seeded type,
// so a typo or a retired type id fails the suite rather than the device page.
//
// To add a custom control for a new device type:
//   1. Create a component in this directory (e.g. MyDevice.jsx)
//   2. Import it here and add one line per protocol that serves the type
//
// ── The component contract ───────────────────────────────────────────────────
// Custom components receive:
//   service     — service POJO from DEVICE_GET (carries primary_attrs, which
//                 holds EVERY non-metadata attribute of every cluster, not just
//                 the headline one — see Device.buildPrimaryAttrs)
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
// _deviceComponents.jsx, which carries variant resolution and the 404 fallback.
// CARD_ICON_HEIGHT comes from there too — importing it back out of this file
// would be a module cycle, since this is the file that imports the controls.
// ============================================================================

import { parseId } from '../../../shared/cid.js';

import Thermostat        from './_Thermostat.jsx';
import TemperatureSensor from './_TemperatureSensor.jsx';

export const CONTROL_REGISTRY = {
    'Matter.769': Thermostat,
    // Type 770 is served by both protocols and both spell it the same way —
    // which is exactly the coincidence the old name key was relying on.
    'Matter.770': TemperatureSensor,
    'YoLink.770': TemperatureSensor,
};

/**
 * The custom control a service wears, or null for the generic icon treatment.
 *
 * THE one lookup — both call sites (_serviceCard and pageDeviceDetail) go
 * through this, so the key can never be built two ways. The protocol comes from
 * the endpoint_cid, which always leads with it, rather than from a `protocol`
 * field that not every service POJO shape carries.
 *
 * @param {object|null} svc - service POJO
 * @returns {Function|null} React component, or null
 */
export function controlFor(svc) {
    if (!svc?.endpoint_cid || svc.endpoint_type_id == null) return null;
    // A kit's cid names no protocol; it wears the type it looks like.
    const protocol = svc.look_like?.protocol ?? parseId(svc.endpoint_cid).protocol;
    if (!protocol) return null;
    return CONTROL_REGISTRY[`${protocol}.${svc.endpoint_type_id}`] ?? null;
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
