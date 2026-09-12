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
//
// A SYSTEM routine (one carrying a system_key) withholds its own delete and
// disable affordances, and its card menu with them — see the note beside
// `isSystem` below. Callers pass nothing extra for that; the card reads it off
// the routine, so no page can render one with the controls back on.

import { COMMANDS } from '../../../shared/Shared.js';
import { RunIcon, ChosenIcon } from '../utils/Icons.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';
import EditableCard from '../parts/editableCard.jsx';
import ReasonLine   from '../parts/reasonLine.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { isSystemRoutine } from '../utils/behavior.js';
import { enabledFlag } from '../../../shared/Utils.js';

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

    // ★★ A SYSTEM ROUTINE OFFERS NEITHER GESTURE, AND THE CARD DECIDES THAT —
    // not each page that renders one. HealthMonitor, SyncService and the fault
    // handler reach these BY NAME, so deleting one breaks a reference no
    // dangling check can see (the reference is a string in code, not a cid in a
    // column) and disabling one is deleting it slowly. The server refuses both.
    //
    // ⚠ THE UI WAS OFFERING THEM ANYWAY, which is worse than it sounds: the
    // list page probed the delete, swallowed the refusal, opened an ordinary
    // "Delete this routine?" confirm, sent the delete, swallowed THAT refusal
    // too — so the gesture looked like it worked and silently did nothing.
    //
    // EditableCard already gates each affordance on its callback being present
    // (`canDelete`/`canToggle`), so withholding them removes the slide gestures
    // AND the menu items together — no new prop, and no chance of the two
    // disagreeing. Run stays: running one is how you test it.
    //
    // ★ AND THE MENU ITSELF IS WITHHELD. What is left in it for a system routine
    // is not a menu — the toggle is gone in the direction that matters and
    // delete never appears, so the hamburger opened onto Duplicate alone, an
    // affordance the card offers nowhere else and one the user has to open a
    // menu to discover is all that remains. A control that leads to one item
    // reads as a control that is broken. Duplicate goes with it: it was the
    // honest way to get an editable copy of a system routine, and there is now
    // no path to one from this card.
    //
    // ⚠⚠ THE TOGGLE IS WITHHELD ONE WAY, EXACTLY AS THE SERVER REFUSES IT. The
    // refusal is about SILENCING, so re-enabling stays allowed at both ends —
    // and withholding it in both directions would have been worse than useless
    // here, because EditableCard reads `open={canToggle && !enabled}` and the
    // slid-open pause state IS how a disabled card says so. A card with no
    // toggle at all would therefore have drawn an already-disabled system
    // routine as a perfectly healthy one, and removed the only control that
    // could fix it. Nothing on the box is in that state today; the point is that
    // the display cannot lie if one ever is.
    const isSystem = isSystemRoutine(auto);
    const canDisable = !isSystem || !auto.enabled;
    // ⚠ THE MENU ONLY. `showMenu` gates the counts line as well, and a system
    // routine's action and watch counts are as worth reading as any other's —
    // it is the hamburger that has nothing behind it, not the summary.
    //
    // ⚠ RE-ENABLING SURVIVES THIS. EditableCard's canToggle is `swipe && saved
    // && !!onToggle`, independent of showMenu, so a disabled system routine
    // still slides open on its Enable action and still READS as disabled. The
    // menu was the second way to reach that toggle, never the only one.
    const showCardMenu = showMenu && !isSystem;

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
        // ⚠ THE ALLOW GATE TRAVELS WITH THE COPY. An Allow is a RESTRICTION —
        // "only between these hours" — so dropping it here does not produce a
        // slightly-less-configured duplicate, it produces one that runs at times
        // the original never would, silently and for good. The watch card has
        // carried its modifiers through duplicate() from the start; this side
        // did not, and the gate is the one field where the difference is a
        // safety question rather than a convenience.
        const schedule_allow_cids = (full.schedule_allow_modifier || [])
            .map(a => ({ cid: a.schedule_allow_cid, enabled: enabledFlag(a.enabled) }));

        const result = await send(COMMANDS.ROUTINE_CREATE, {
            name:        t('common.copy_of', { name: full.name }),
            description: full.description ?? null,
            // The copy looks like the original on the Home page too — an icon
            // dropped here would leave a duplicate that reads as a different
            // kind of thing than the routine it was copied from.
            icon:        full.icon ?? null,
            actions,
            schedule_allow_cids,
        });
        onDuplicate?.({
            routine_cid: result.routine_cid,
            _local_key:  `dup-${result.routine_cid}`,
            name:        t('common.copy_of', { name: full.name }),
            description: full.description ?? null,
            icon:        full.icon ?? null,
            actions:     full.actions || [],
            action_count: (full.actions || []).length,
            // Carried for the same reason the create call carries it: this object
            // IS the list entry until the next refetch, so a copy shown ungated
            // would misreport a routine that is in fact gated.
            schedule_allow_modifier: full.schedule_allow_modifier || [],
            enabled:     1,
            is_dangling: 0,
        });
    }

    return (
        <EditableCard
            saved={!!auto.routine_cid}
            enabled={!!auto.enabled}
            name={auto.name}
            // The chosen icon sits AFTER the name, inline in the name row, so
            // the names still start on one straight left edge whether or not a
            // routine picked one. It is the only place a non-favourited
            // routine's icon is visible at all — everywhere else it takes a
            // tile to show, and only a favourite gets one.
            nameAccessories={<ChosenIcon icon={auto.icon} />}
            onOpen={() => { if (auto.routine_cid) onOpenEdit(auto.routine_cid); }}
            onDelete={isSystem ? undefined : () => onDelete(auto.routine_cid)}
            onToggle={canDisable ? handleToggle : undefined}
            // Withheld at the callback as well as by showCardMenu — the menu
            // button is gone either way, but EditableCard also mounts a
            // duplicate-confirm modal off this prop, and a modal nothing can
            // open is a control left lying around.
            onDuplicate={isSystem ? undefined : duplicate}
            duplicateTitle={t('cardroutine.duplicate_title')}
            duplicateBody={t('watch.duplicate_body', { name: auto.name })}
            showMenu={showCardMenu}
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
