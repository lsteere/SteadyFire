// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardRange.jsx
// ============================================================================
// One Range in the library: its name, what it measures, and its bands drawn as
// the tags they shade — so the card shows what each level looks like, not just
// says it. Built on <EditableCard> (swipe-to-delete, card menu, duplicate),
// like the curve card. A Range has no enable switch and nothing to run.
//
// Props:
//   range              — { range_cid, name, measures, unit, bands, used_by, description }
//   measuresLabel      — what it measures or times, in words ("Humidity", "Times Open")
//   send               — server comms
//   onOpenEdit(range)  — open the editor
//   onDelete(range)    — request the delete confirm in the parent
//   onDuplicate(range) — append the copy to the parent list

import { COMMANDS } from '../../../shared/Shared.js';
import { sortedBands } from '../../../shared/Ranges.js';
import EditableCard from '../parts/cardEditable.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function CardRange({ range, measuresLabel, send, onOpenEdit, onDelete, onDuplicate }) {
    const { t } = useT();

    // The copy is made where the Range lives; the card says only what to call it.
    async function duplicate() {
        const { range: created } = await send(COMMANDS.RANGE_DUPLICATE, {
            range_cid: range.range_cid,
            name:      t('common.copy_of', { name: range.name }),
        });
        onDuplicate?.(created);
    }

    return (
        <EditableCard
            name={range.name}
            onOpen={() => onOpenEdit(range)}
            onDelete={() => onDelete(range)}
            onDuplicate={duplicate}
            duplicateTitle={t('range.duplicate_title')}
            duplicateBody={t('range.duplicate_body', { name: range.name })}
        >
            <div className="font-sm dim">
                {measuresLabel}{range.unit ? ` · ${range.unit}` : ''}
                {' · '}{t('range.worn_by', { count: range.used_by ?? 0 })}
            </div>
            <div className="row wrap gap-xs mt-xs">
                {sortedBands(range).map(b => (
                    <span key={b.band_id} className="reading-tag font-sm" data-level={b.level}>{b.name}</span>
                ))}
            </div>
            {range.description && (
                <div className="item-desc"><span className="font-sm dim">{range.description}</span></div>
            )}
        </EditableCard>
    );
}
