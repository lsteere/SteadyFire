// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardRoutine.jsx
// ============================================================================
// Routine summary card for the routines list. Tapping it opens the full-screen
// editor (pageRoutineEdit.jsx) via onOpenEdit; the card itself only renders the
// summary plus the enable / run / duplicate affordances.
//
// Built on <EditableCard>, which owns the swipe-to-delete + status indicator +
// card menu + duplicate-confirm modal; this card supplies the summary content,
// the Run button, and the async toggle/duplicate bodies.
//
// Props:
//   auto         — routine summary (routine_cid, name, description, enabled, …)
//   send         — server comms function
//   watches     — all watches, for the "(N watches)" count
//   onOpenEdit(routine_cid) — open the editor page for this routine
//   onDelete(cid)           — request delete confirm in the parent
//   onRun(cid)              — run the routine
//   onUpdate(auto)          — patch the routine in the parent list (enable toggle)
//   onDuplicate(routine)    — append a duplicated routine to the parent list
//   showMenu     — show the counts + card menu (false on embedded surfaces)
//   swipe        — allow swipe-to-delete (default true; false on the Home page)
//   dragHandle   — optional drag-handle element

import { COMMANDS } from '../../../shared/Shared.js';
import { RunIcon }  from '../utils/Icons.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';
import EditableCard from './_editableCard.jsx';
import ReasonLine   from './_reasonLine.jsx';
import { useT }     from '../context/I18nContext.jsx';

export default function CardRoutine({ auto, send, watches = [], onOpenEdit, onDelete, onRun, onUpdate, onDuplicate, showMenu = true, swipe = true, dragHandle = null }) {
    const { t } = useT();
    const severity = useSeverity();
    const actionCount = auto.actions?.length ?? auto.action_count ?? 0;
    const watchCount = watches.filter(t => (t.routine_cids || []).includes(auto.routine_cid)).length;

    // Plain-language reason when this routine is broken (does nothing / dangling
    // device). WORDS ONLY — the reason line's colour comes from the card's own
    // level, not from here.
    //
    // ⚠ Do NOT add `level` back to this destructure to feed the reason line. This
    // call passes no `devices`, so anything derived from a record's INHERITED
    // importance is wrong here by construction: it silently resolves at the
    // default. That is exactly what painted a level-3 routine's ⚠ amber while
    // IssueCard — which does get the devices — drew the border red. The reason
    // TEXT needs none of that, which is why the argument is still safe to omit.
    const { reasonKey, reasonVars } = auto.routine_cid
        ? severity.forRecord(auto)
        : { reasonKey: null, reasonVars: {} };

    async function handleToggle() {
        const result = await send(COMMANDS.ROUTINE_TOGGLE, { routine_cid: auto.routine_cid }).catch(() => null);
        if (result) onUpdate({ ...auto, enabled: result.enabled });
    }

    async function duplicate() {
        const { routine: full } = await send(COMMANDS.ROUTINE_GET, { routine_cid: auto.routine_cid });
        const actions = (full.actions || []).map(a => ({
            action_type:          a.action_type,
            target_cid:           a.target_cid           ?? null,
            command:              a.command              ?? null,
            params:               a.params               ?? null,
            delay_ms:             a.delay_ms             ?? null,
            target_routine_cid:   a.target_routine_cid   ?? null,
            on_error:             a.on_error             ?? 'continue',
        }));
        const result = await send(COMMANDS.ROUTINE_CREATE, {
            name:        t('common.copy_of', { name: full.name }),
            description: full.description ?? null,
            actions,
        });
        onDuplicate?.({
            routine_cid: result.routine_cid,
            _local_key:  `dup-${result.routine_cid}`,
            name:        t('common.copy_of', { name: full.name }),
            description: full.description ?? null,
            actions:     full.actions || [],
            action_count: (full.actions || []).length,
            enabled:     1,
            is_dangling: 0,
        });
    }

    return (
        <EditableCard
            saved={!!auto.routine_cid}
            enabled={!!auto.enabled}
            name={auto.name}
            onOpen={() => { if (auto.routine_cid) onOpenEdit(auto.routine_cid); }}
            onDelete={() => onDelete(auto.routine_cid)}
            onToggle={handleToggle}
            onDuplicate={duplicate}
            duplicateTitle={t('cardroutine.duplicate_title')}
            duplicateBody={t('watch.duplicate_body', { name: auto.name })}
            showMenu={showMenu}
            swipe={swipe}
            rightActions={auto.routine_cid && (<>
                <button className="btn btn-icon" title={t('cardroutine.run')} onClick={() => onRun(auto.routine_cid)}><RunIcon/></button>
                {dragHandle}
            </>)}
        >
            {showMenu && (
                <div className="font-sm dim">
                    {`(${t('cardroutine.action_count', { count: actionCount })}) (${t('cardroutine.watch_count', { count: watchCount })})`}
                </div>
            )}
            <ReasonLine reasonKey={reasonKey} reasonVars={reasonVars} />
            {/* The auto-derived description is the auto-derived NAME reordered
                ("*Dimmer Switch (razeed) — On" / "*On — Dimmer Switch (razeed)"),
                so while the card is naming an offline device it would print that
                device a third time. The cause list takes the line instead. */}
            {!reasonVars.devices && auto.description && (
                <div className="item-desc">
                    <span className="font-sm dim">{auto.description}</span>
                </div>
            )}
        </EditableCard>
    );
}
