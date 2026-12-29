// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardGlossary.jsx — one group of a look-it-up page
// ============================================================================
// A titled card of "icon, name, what it is" lines. The words page and the icons
// page (reached from About) are both made of these.
//
// ★ Every line is always there. One for something switched off says so, because
// on a page people come to for looking things up, a missing line is more
// confusing than an extra one.
//
//   <GlossaryCard title={…} Items={[{ key, glyph, name, text, feature, protocol }]} in_use={…} />
//
//   glyph     the icon as the app draws it, or null
//   feature   the FEATURES switch it belongs to, if any
//   protocol  the protocol it belongs to, if any
//   in_use    { [feature]: bool } a switched-off feature that still shows
//             because something uses it (useFeature.js featureOffer)
// ============================================================================

import { HelpItem }     from '../parts/helpBody.jsx';
import SectionHeader    from '../parts/sectionHeader.jsx';
import { featureOffer } from '../hooks/useFeature.js';
import { useUser }      from '../context/UserContext.js';
import { useT }         from '../context/I18nContext.jsx';

export default function GlossaryCard({ title, Items, in_use = {} }) {
    const { t } = useT();
    const { settings } = useUser();

    const isOff = Item =>
        (!!Item.feature && !featureOffer(settings?.features, Item.feature, in_use[Item.feature]).shown)
        || (!!Item.protocol && (settings?.protocols ?? []).some(P => P.protocol === Item.protocol && !P.on));

    return (
        <div className="card">
            <SectionHeader title={title} />
            <div>
                {Items.map(Item => (
                    <HelpItem
                        key={Item.key}
                        term={
                            <span className="row gap-sm">
                                {Item.glyph && <span className="row-inline shrink-0">{Item.glyph}</span>}
                                <span>{Item.name}</span>
                            </span>
                        }
                        desc={isOff(Item) ? <>{Item.text} <em>{t('about.switched_off')}</em></> : Item.text}
                    />
                ))}
            </div>
        </div>
    );
}
