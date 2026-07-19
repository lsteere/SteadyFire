// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _issueCard.jsx
// ============================================================================
// Card wrapper for an editable routine/watch row. Centralizes the "broken"
// tint so every list (Routines, Watches, device-page Watches) behaves the
// same: the card colours by the offending device's offline tier, and the tint
// is suppressed while the card is expanded for editing (the editor body must
// not inherit a warning/error background).
//
// Props:
//   record   — the routine or watch
//   devices  — full device list (needed to resolve the offending tier colour)
//   routines — full routine list (lets a watch resolve a broken routine it runs)
//   expanded — true while this card's editor is open → no tint
//   children — the CardRoutine / CardWatch content

import { recordHealth } from '../utils/helpers.js';

export default function IssueCard({ record, devices, routines, expanded, children }) {
    // recordHealth adds the structural "does nothing" case (watch with no routine,
    // routine with no actions) on top of the device-driven brokenCardStatus.
    return (
        <div className="card" data-status={expanded ? undefined : recordHealth(record, devices, routines).status}>
            {children}
        </div>
    );
}
