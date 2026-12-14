// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// barTabs.jsx — a page's tab strip (Devices, Routines, Schedules, Catalog, Notes)
// ============================================================================
// One strip of large tabs across the top of a page, each a glyph, its name,
// and an optional count pip.
//
// ★ EVERY TAB CARRIES A GLYPH (user, 2026-12-14). A tab is where a glyph sits
// beside its name, which is what teaches it for the places it appears alone —
// so a page whose tabs have none is the odd one out. Use the glyph the app
// already draws for that thing; invent one only where none exists. The pages used to write this markup out
// by hand, so a change to one (a count, a glyph) left its siblings looking like
// a different control.
//
//   <BarTabs active={tab} onChange={setTab} tabs={[
//       { key: 'devices', label: 'Devices', Icon: DeviceIcon, count: 12 },
//       …
//   ]} />
//
// `count` is what the tab HOLDS, not what its search or filter is showing — the
// filter button carries its own count, and two numbers moving at once would
// argue. Leave it undefined while the list is still unknown: a 0 that becomes
// 7 a moment later reads as "you have none".
//
// `children` sit at the trailing end of the strip (Notes' filter / sort).
//
// The strip is inset from the page header and the page edges by the same
// --space-md a card grid pads its cards by — it was Routines' look, which it
// had only by accident (its strip sat INSIDE the grid, and so was one column
// wide above 560px). Render it as a sibling of the grid, never inside one.
//
// Fewer than two tabs renders nothing: one tab is not a choice.
// ============================================================================

import { ICON_SIZE_SM } from '../utils/Icons.jsx';

export default function BarTabs({ tabs, active, onChange, children }) {
    if (tabs.length < 2) return null;
    return (
        <div className="tab-bar mt-md mx-md" role="tablist">
            {tabs.map(({ key, label, Icon, count }) => (
                <button
                    key={key}
                    role="tab"
                    aria-selected={active === key}
                    className={`tab tab-lg ${active === key ? 'tab-active' : ''}`}
                    onClick={() => onChange(key)}
                >
                    {/* A row inside the button, because .tab itself is a COLUMN
                        — the service tabs on the device page stack a name over a
                        caption in it. Without the wrapper the glyph and the pip
                        land above and below the word instead of beside it. */}
                    <span className="row gap-xs">
                        {Icon && <Icon size={ICON_SIZE_SM} />}
                        {label}
                        {count != null && <span className="count-badge">{count}</span>}
                    </span>
                </button>
            ))}
            {children}
        </div>
    );
}
