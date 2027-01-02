// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardMenu.jsx — Card kebab menu (shared)
// ============================================================================
// The "⋮" options menu on a collapsed card. Renders the watch button and a
// fixed-position panel anchored to it, flipped above the button when there
// isn't room below, so cards near the bottom of the screen don't clip it.
//
// ★ The panel is PORTALLED to <body>, as Sheet's overlay is. Drawn inside the
//   card it was trapped in the card header's stacking context (the sticky
//   header's z-index), so every card BELOW painted over the menu whatever
//   --z-card-menu said — and a transform on any ancestor (the nav pane's
//   slide) would make that ancestor the panel's containing block too. React
//   events still bubble through the portal to the card; data-no-activate is
//   what keeps a pick from folding the card or starting its slide.
//
// Props:
//   items        — the rows, in order: { key, icon, label, run }
//   children     — or a render prop, for a menu that is more than a list of
//                  rows: receives close() so menu items can dismiss it
//   highPriority — fill the button: the to-do item it belongs to is high
//                  priority (index.css, [data-high-priority])
//
// Usage:
//   <CardMenu items={[{ key: 'share', icon: <ShareIcon />, label: …, run: … }]} />
//   <CardMenu>
//       {close => (<>
//           <div className="drawer-item" onClick={() => { close(); doThing(); }}>…</div>
//       </>)}
//   </CardMenu>

import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { MenuIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

const _MENU_HEIGHT = 160;   // approx height of the options panel

export default function CardMenu({ items, children, highPriority = false }) {
    const { t } = useT();
    const [isOpen, setIsOpen] = useState(false);
    const [pos,    setPos]    = useState({});
    const panelRef = useRef(null);
    const btnRef   = useRef(null);

    useEffect(() => {
        if (!isOpen) return;
        function handleDown(e) {
            if (panelRef.current && !panelRef.current.contains(e.target) &&
                btnRef.current   && !btnRef.current.contains(e.target)) {
                setIsOpen(false);
            }
        }
        document.addEventListener('pointerdown', handleDown);
        return () => document.removeEventListener('pointerdown', handleDown);
    }, [isOpen]);

    function toggle(e) {
        e.stopPropagation();
        if (btnRef.current) {
            const r     = btnRef.current.getBoundingClientRect();
            const right = window.innerWidth - r.right;
            if (window.innerHeight - r.bottom < _MENU_HEIGHT + 8) {
                setPos({ bottom: window.innerHeight - r.top + 4, right });
            } else {
                setPos({ top: r.bottom + 4, right });
            }
        }
        setIsOpen(o => !o);
    }

    return (
        <>
            <button ref={btnRef} className="btn btn-icon" data-high-priority={highPriority ? '' : undefined}
                    title={highPriority ? `${t('notes.high_priority')} · ${t('common.actions')}` : t('common.actions')}
                    onClick={toggle}>
                <MenuIcon />
            </button>
            {isOpen && createPortal(
                // data-no-activate: the panel's rows are not buttons, and React
                // bubbles their events up to the card the menu belongs to —
                // without it a pick would also fold the card (cardActivate) or
                // start its slide (useSwipeRow).
                <div ref={panelRef} className="card-menu-panel" style={pos} data-no-activate="">
                    {items ? items.map(m => (
                        <div key={m.key} className="drawer-item" onClick={() => { setIsOpen(false); m.run(); }}>
                            {m.icon}{m.label}
                        </div>
                    )) : children(() => setIsOpen(false))}
                </div>,
                document.body,
            )}
        </>
    );
}
