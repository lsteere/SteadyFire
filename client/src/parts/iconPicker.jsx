// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// iconPicker.jsx
// ============================================================================
// Reusable collapsible icon picker for choosing an icon from the curated user/
// set — the icons that can be assigned to anything drawn as a tile on the home
// screen (a mode, a favourited routine). Rendered as a CollapseCard:
// collapsed it shows the current selection (preview + name) in the header;
// expanded it shows a grid of masked swatches — so each swatch inherits
// currentColor and themes — plus a "Default" option (the generic shield) that
// clears the selection. No server fetch: choices come from the client icon glob.
//
// Props:
//   value             selected icon name, or null
//   onChange(name)    selection changed (null = cleared / use default)
//   label             card title
//   defaultGlyph      what the "Default" swatch shows — i.e. what the caller's
//                     tile actually falls back to when nothing is chosen
// ============================================================================

import { getIconChoices, ModeIcon } from '../utils/Icons.jsx';
import CollapseCard from './collapseCard.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function IconPicker({ value = null, onChange, label, defaultGlyph = <ModeIcon /> }) {
    const { t } = useT();
    const choices  = getIconChoices();
    const selected = choices.find(c => c.name === value) || null;

    const preview = selected
        ? <span className="tile-btn-icon" style={{ '--tile-icon-url': `url("${selected.url}")`, opacity: 1 }} aria-hidden="true" />
        : defaultGlyph;

    return (
        <CollapseCard
            title={label}
            persistKey="iconPicker"
            headerLeft={preview}
            summary={selected ? selected.name : t('iconpicker.default')}
        >
            <div className="icon-picker-grid">
                <button
                    type="button"
                    className={`icon-picker-swatch${!value ? ' selected' : ''}`}
                    title={t('iconpicker.default')}
                    onClick={() => onChange(null)}
                >
                    {defaultGlyph}
                </button>
                {choices.map(({ name, url }) => (
                    <button
                        key={name}
                        type="button"
                        className={`icon-picker-swatch${value === name ? ' selected' : ''}`}
                        title={name}
                        onClick={() => onChange(name)}
                    >
                        <span className="tile-btn-icon" style={{ '--tile-icon-url': `url("${url}")` }} aria-hidden="true" />
                    </button>
                ))}
            </div>
        </CollapseCard>
    );
}
