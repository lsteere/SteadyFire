// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardCurve.jsx
// ============================================================================
// Curve summary card for the curves library list. Tapping it opens the
// full-screen editor (pageCurveEdit.jsx) via onOpenEdit; the card renders the
// row summary plus the duplicate affordance. Built on <EditableCard> (swipe-to-
// delete + card menu + duplicate-confirm), mirroring cardScheduleAllow. A curve has
// no enable/disable state and nothing to "run".
//
// Props:
//   curve        — curve summary (curve_cid, name, value_type, rows)
//   send         — server comms function
//   onOpenEdit(curve)  — open the editor page
//   onDelete(cid)      — request delete confirm in the parent
//   onDuplicate(curve) — append a duplicated curve to the parent list

import { COMMANDS } from '../../../shared/Shared.js';
import EditableCard from './_editableCard.jsx';
import { CARD_TAG_STYLE } from '../utils/helpers.js';
import { useT } from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { specLabel } from './_timeSpec.jsx';

export default function CardCurve({ curve, send, onOpenEdit, onDelete, onDuplicate, showMenu = true, swipe = true, tag = null }) {
    const { t } = useT();
    const { settings } = useUser();

    function summarize() {
        const rows = curve.rows || [];
        if (!rows.length) return t('curves.empty');
        return rows.map(r => `${specLabel(r.from, settings, t)} → ${r.value}%`).join(' · ');
    }

    async function duplicate() {
        const { curve: created } = await send(COMMANDS.CURVE_CREATE, {
            name:       t('common.copy_of', { name: curve.name }),
            rows:       curve.rows || [],
            value_type: curve.value_type || 'level_percent',
        });
        onDuplicate?.({ ...created, _local_key: `dup-${created.curve_cid}` });
    }

    return (
        <EditableCard
            saved={!!curve.curve_cid}
            name={curve.name}
            nameAccessories={tag ? <span style={CARD_TAG_STYLE}>{tag}</span> : null}
            onOpen={() => { if (curve.curve_cid) onOpenEdit(curve); }}
            onDelete={() => onDelete(curve.curve_cid)}
            onDuplicate={duplicate}
            duplicateTitle={t('curves.duplicate_title')}
            duplicateBody={t('curves.duplicate_body', { name: curve.name })}
            showMenu={showMenu}
            swipe={swipe}
        >
            {showMenu && <div className="font-sm dim">{summarize()}</div>}
        </EditableCard>
    );
}
