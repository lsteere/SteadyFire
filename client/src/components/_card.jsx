// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _card.jsx
// ============================================================================
// Ultra-thin card layout primitive — the universal skeleton every list card
// shares: an optional left status slot, the card-left column (standard name
// row + the caller's meta children), and a card-right actions region.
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
//   className    — extra class(es) appended after the base "card-layout".
//   status       — left-edge slot (e.g. the enable/disable status indicator).
//   name         — primary label rendered in the standard name row.
//   broken       — when true, shows the ⚠ badge before the name.
//   brokenTitle  — tooltip for the ⚠ badge (default "Broken").
//   nameAccessories — optional node(s) rendered inline after the name (badges,
//                  lock icon, …); when present the name row becomes a wrapping
//                  flex row so the accessories sit beside the name.
//   actions      — card-right contents; the region is omitted when falsy.
//   children     — card-left meta lines rendered under the name.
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
        <Root className={`card-layout${className ? ' ' + className : ''}`} {...rootProps}>
            {status}
            <div className="card-left">
                <div className="name font-lg"
                     style={nameAccessories ? { display: 'flex', alignItems: 'center', gap: 'var(--space-sm)', flexWrap: 'wrap' } : undefined}>
                    {broken && <span className="broken-badge" title={brokenTitle}>⚠</span>}
                    <span className="font-lg">{name}</span>
                    {nameAccessories}
                </div>
                {children}
            </div>
            {actions != null && (
                <div className="card-right"
                     onPointerDown={e => e.stopPropagation()}
                     onClick={e => e.stopPropagation()}>
                    {actions}
                </div>
            )}
        </Root>
    );
}
