// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardCurve.jsx
// ============================================================================
// Curve summary card for the curves library list. Tapping it opens the
// full-screen editor (pageCurveEdit.jsx) via onOpenEdit; the card renders the
// description plus the duplicate affordance. Built on <EditableCard> (swipe-to-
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
import EditableCard from '../parts/editableCard.jsx';
import { useT } from '../context/I18nContext.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';
import ReasonLine from '../parts/reasonLine.jsx';

export default function CardCurve({ curve, send, onOpenEdit, onDelete, onDuplicate, showMenu = true, swipe = true }) {
    const { t } = useT();
    const severity = useSeverity();

    // A curve has no devices and runs no routines, so the rule needs neither —
    // it inherits nothing and lands on the default response, the same accepted
    // cost as any record with nothing to be as important as.
    const { reasonKey, reasonVars } = curve.curve_cid
        ? severity.forRecord({ ...curve, row_count: (curve.rows || []).length }, [], [])
        : { reasonKey: null, reasonVars: {} };

    // The copy is made where the curve lives — the card states only what it is
    // copying and what to call it. Re-declaring the create payload here is what
    // lost a copied curve its description.
    async function duplicate() {
        const { curve: created } = await send(COMMANDS.CURVE_DUPLICATE, {
            curve_cid: curve.curve_cid,
            name:      t('common.copy_of', { name: curve.name }),
        });
        onDuplicate?.({ ...created, _local_key: `dup-${created.curve_cid}` });
    }

    return (
        <EditableCard
            saved={!!curve.curve_cid}
            name={curve.name}
            onOpen={() => { if (curve.curve_cid) onOpenEdit(curve); }}
            onDelete={() => onDelete(curve.curve_cid)}
            onDuplicate={duplicate}
            duplicateTitle={t('curves.duplicate_title')}
            duplicateBody={t('curves.duplicate_body', { name: curve.name })}
            showMenu={showMenu}
            swipe={swipe}
        >
            {/* A curve whose sun-based points cannot be placed on the clock is
                the one failure with no other symptom: evaluateCurveRows drops
                the point and returns a value from the rows that DID resolve, so
                the light simply sits at the wrong level and nothing looks
                wrong. The sentence is a link to the setting that fixes it. */}
            <ReasonLine reasonKey={reasonKey} reasonVars={reasonVars} />
            {/* ★★ THE POINTS ARE THE DESCRIPTION'S JOB, and this card once drew
                them a second time on the count line above — the line the watch,
                routine and Allow cards fill with "(3 actions) (1 watch)". A
                curve's count is its point list, so counting them and then
                listing them said the same thing twice in two vocabularies
                ("10:30 AM → 100%" over "100% at 10:30"). AutoName._deriveCurve
                is now the only speller; read its ⚠ about the stored clock
                before putting a live-formatted list back here.

                An EMPTY curve is the one thing the description cannot say — it
                derives to null, by the rule that a description the server
                cannot write is better left blank — so the card says it. A blank
                description with points is a person having cleared the box, and
                is left blank on purpose. */}
            {curve.description
                ? (
                    <div className="item-desc">
                        <span className="font-sm dim">{curve.description}</span>
                    </div>
                )
                : !(curve.rows || []).length && (
                    <div className="font-sm dim">{t('curves.empty')}</div>
                )}
        </EditableCard>
    );
}
