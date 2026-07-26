// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _issueCard.jsx
// ============================================================================
// Card wrapper for an editable routine/watch row. Centralizes the severity tint
// so every list (Routines, Watches, device-page Watches) behaves the same, and
// suppresses it while the card is expanded for editing (the editor body must
// not inherit a coloured background).
//
// The level comes from the severity matrix, not from this component: a watch
// that does nothing is as loud as the importance of the devices it touches says
// it should be, which is why the same situation can be quiet on a porch light
// and loud on a water-main valve.
//
// Props:
//   record   — the routine or watch
//   devices  — full device list (resolves the offending device's importance)
//   routines — full routine list (lets a watch resolve a broken routine it runs)
//   expanded — true while this card's editor is open → no tint
//   children — the CardRoutine / CardWatch content

import { useSeverity } from '../context/SeverityContext.jsx';

export default function IssueCard({ record, devices, routines, expanded, children }) {
    const { forRecord } = useSeverity();
    const { level, kind } = forRecord(record, devices, routines);

    return (
        <div
            className="card"
            data-severity={expanded || !level ? undefined : level}
            data-kind={expanded || !level ? undefined : kind}
        >
            {children}
        </div>
    );
}
