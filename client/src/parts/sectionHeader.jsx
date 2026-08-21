// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _sectionHeader.jsx
// ============================================================================
// Reusable section header bar — title on the left, optional action button(s)
// passed in as children on the right. The System Monitor's two icon cards use
// it; it is written to be shared, which is why it does not lean on anything
// about them.
//
// ⚠ `.section-header` IS THE CLASS FOR THIS, and it was not the one being used.
// This rendered `.drawer-section-title row mb-0`, which carries a 12px bottom
// margin meant for drawer contexts and then tried to cancel it with a utility
// that CANNOT WIN: `.mb-0` and `.drawer-section-title` have equal specificity
// and the spacing utilities are defined ABOVE the component rules in index.css,
// so source order hands it to the component every time. The margin had never
// once been cancelled. Inside a card — a flex column that already gaps its own
// children — that put 20px under a header the card had asked to space by 8, and
// the fix is not a bigger hammer on the utility but the class that was already
// built for a header with an inline right-side action.
//
// Props:
//   title    — section label text
//   children — optional right-side action button(s) (e.g. AddIcon, Show/Hide)
// ============================================================================

export default function SectionHeader({ title, children }) {
    return (
        <div className="section-header">
            <span className="font-lg dim">{title}</span>
            {children}
        </div>
    );
}
