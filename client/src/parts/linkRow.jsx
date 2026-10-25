// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// linkRow.jsx
// ============================================================================
// One READ-ONLY row naming a record that points at the one being edited — a
// routine's "Run by", a mode's "Used by". The link lives on that other record,
// so there is no swipe and nothing to save; the tap goes to where it is
// authored. A row with no `onOpen` is not tappable rather than tappable and
// doing nothing.
// ============================================================================

import { useT } from '../context/I18nContext.jsx';

export default function LinkRow({ icon = null, name, labelKey, onOpen = null }) {
    const { t } = useT();
    return (
        <div className="item-row item-row--compact">
            <div className="item-header">
                <span className={`font-md row-inline gap-sm${onOpen ? ' pointer' : ''}`}
                    onClick={onOpen ?? undefined}>
                    {icon}{name}
                    <span className="font-sm dim">{t(labelKey)}</span>
                </span>
            </div>
        </div>
    );
}
