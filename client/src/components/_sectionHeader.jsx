// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _sectionHeader.jsx
// ============================================================================
// Reusable section header bar — title on the left, optional action button(s)
// passed in as children on the right. Used by the Watches section, the Timer
// card on the device page, and the Events section so all three share the same
// bar styling.
//
// Props:
//   title    — section label text
//   children — optional right-side action button(s) (e.g. AddIcon, Show/Hide)
// ============================================================================

export default function SectionHeader({ title, children }) {
    return (
        <div className="drawer-section-title" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', marginBottom: 0 }}>
            <span className="font-lg dim">{title}</span>
            {children}
        </div>
    );
}
