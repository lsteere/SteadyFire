// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _card.jsx
// ============================================================================
// Ultra-thin card layout primitive — the universal skeleton every list card
// shares: an optional left status slot, then the text column (standard name row
// + the caller's meta children) with the actions floated into its top-right
// corner, so the name and the meta lines WRAP AROUND the actions and continue
// full width underneath them rather than stopping at their edge. The layout
// itself lives in .card-flow (index.css) and is shared with the device cards.
//
// The root element is polymorphic via `as` so a card can wrap itself in
// SwipeRow (swipe-to-delete) or use a plain <div>; any prop not listed
// below (onClick, onDelete, disabled, style, …) is forwarded to that root.
//
// This owns layout only — no card knows about commands, menus, or modals here.
// Editable behaviour (swipe + card menu + duplicate confirm) is layered on top
// by <EditableCard>; richer cards just supply their own `status`/`actions`.
//
// Props:
//   as          — root element/component (default 'div'); pass SwipeRow to
//                 make the whole card swipe-to-delete.
//   className    — extra class(es) appended after the base "card-flow".
//   status       — left-edge slot (e.g. the enable/disable status indicator).
//   name         — primary label rendered in the standard name row.
//   broken       — when true, shows the ⚠ badge before the name.
//   brokenTitle  — tooltip for the ⚠ badge (default "Broken").
//   nameAccessories — optional node(s) rendered inline after the name (badges,
//                  lock icon, …); when present the name row becomes a wrapping
//                  flex row so the accessories sit beside the name.
//   actions      — floated top-right corner contents; omitted when falsy.
//   children     — meta lines rendered under the name.
// ============================================================================

import { useT } from '../context/I18nContext.jsx';

export default function Card({
    as: Root = 'div',
    className = '',
    status = null,
    name,
    broken = false,
    brokenTitle,        // defaults to t('editcard.broken') below
    nameAccessories = null,
    actions = null,
    children,
    ...rootProps
}) {
    const { t } = useT();
    brokenTitle = brokenTitle ?? t('editcard.broken');
    return (
        <Root className={`card-flow${className ? ' ' + className : ''}`} {...rootProps}>
            {status}
            <div className="card-flow-text">
                {/* Floated FIRST — a float only affects the content after it. */}
                {actions != null && (
                    <div className="card-flow-actions"
                         onPointerDown={e => e.stopPropagation()}
                         onClick={e => e.stopPropagation()}>
                        {actions}
                    </div>
                )}
                {/* One run of INLINE content — name and accessories alike. A flex
                    row here would be a box, and a box can only sit beside the
                    float; inline content wraps under it. Spacing comes from
                    .card-flow-text .name, not a flex gap. */}
                <div className="name font-lg">
                    {broken && <span className="broken-badge" title={brokenTitle}>⚠</span>}
                    <span className="font-lg">{name}</span>
                    {nameAccessories}
                </div>
                {children}
            </div>
        </Root>
    );
}
