// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controls/index.js
// ============================================================================
// Device page registry — maps endpoint type system_name to a custom rendering
// component for pageServiceDetail.jsx.
//
// To add a custom control for a new device type:
//   1. Create a component in this directory (e.g. MyDevice.jsx)
//   2. Import it here and add one line to CONTROL_REGISTRY
//
// Custom components receive these props:
//   service  — service object from DEVICE_GET (includes primary_attrs)
//   online   — boolean
//   send     — WebSocket send function for issuing commands
// ============================================================================

import Thermostat   from './Thermostat.jsx';
import LightSensor  from './LightSensor.jsx';
import TemperatureSensor from './TemperatureSensor.jsx';

export const CONTROL_REGISTRY = {
    'Thermostat':        Thermostat,
    'LightSensor':       LightSensor,
    'TemperatureSensor': TemperatureSensor,
};
