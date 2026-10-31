// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// askMark.jsx
// ============================================================================
// The "?" toggle — the control that leaves a value for whoever RUNS the routine
// to supply, instead of fixing it here.
//
// It is the mark ITSELF, not a checkbox describing one. PARAM_MARK is literally
// '?': the routine's derived name grows a "?", the action summary shows "?"
// where the value would be, and the watch / schedule / mode that links the
// routine is asked to fill it. One glyph, one meaning, everywhere — so the
// control that sets it is that glyph too, and needs no sentence beside it.
//
// It always sits IN FRONT of the input it governs, which is why the whole field
// — title, row, and the lines under it — ships as one component: three surfaces
// offer a "?" (a command argument, a written attribute's value, and WHICH
// command to send) and the mark has to read as a property of that one field
// rather than a line the eye associates back. Assembling the pair by hand at
// each site is how they drift, and how the mark keeps losing its alignment.
// ============================================================================

import { useT }      from '../context/I18nContext.jsx';
import { PARAM_MARK } from '../../../shared/RoutineParam.js';
import { useFeature } from '../hooks/useFeature.js';

/**
 * It owns the WHOLE field, not just the mark, because the mark governs the
 * value alone and has to be centred against the box that value is entered in.
 * Everything else the field carries is laid out around that row: the title on
 * its own full-width line above, and anything the field says about the value —
 * a hint sentence, a "use default" switch — on its own lines below.
 *
 * ⚠ ONLY THE CONTROL MAY SHARE THE MARK'S ROW. The row centres the mark against
 * its content, so a second line beside it (a title left inside the input, a
 * hint under it, a checkbox over it) silently slides the "?" off the input and
 * makes it read as a question about the block. This has come back every time a
 * field grew a new line, which is why the pieces are named slots here rather
 * than left to whatever the caller happens to hand over as children.
 *
 * @param label    — the field's title, rendered above the row
 * @param under    — the field's other lines, rendered below the row
 * @param asking   — is this value currently left to the caller?
 * @param disabled — the mark is spoken for elsewhere (only ONE per routine)
 * @param offered  — false where this value can't be asked for at all; the input
 *                   renders bare rather than beside a mark it can never use
 * @param clash    — what ANOTHER step already asks for, when marking this one
 *                   would ask something else ({label, kind}, shared questionOf).
 *                   The mark is disabled and the field says why; a mark already
 *                   set stays live, or it could not be taken off.
 * @param onToggle — fn(nextAsking)
 * @param children — the CONTROL the mark governs, and nothing else
 */
export default function AskMark({ label, under, asking, disabled = false, offered = true, clash = null, onToggle, children }) {
    const { t } = useT();
    // ★ Every "?" in the app is offered here, so this is the one place the
    // Routine Parameters switch is read. A mark already set stays on offer, or
    // it could not be taken off again.
    const featureOffered = useFeature('routine_parameters');

    const title = label ? <label className="dim">{label}</label> : null;

    // Not askable: the field is still a titled field, it just has no mark in
    // front of it. The title has to be printed here either way — the input no
    // longer carries one.
    if (!offered || (!featureOffered && !asking)) return <div className="field mb-xs">{title}{children}{under}</div>;

    // The sentence the checkbox used to carry stays as the accessible name: a
    // bare "?" button is meaningless to a screen reader, and the tooltip is
    // where a first-time user finds out what the glyph promises.
    const hint = t('routineedit.ask_each_time');
    const blocked = !asking && clash;

    return (
        <div className="field mb-xs">
            {title}
            <div className="row">
                <button
                    type="button"
                    className={`ask-mark${asking ? ' ask-mark--on' : ''}`}
                    aria-pressed={asking}
                    aria-label={hint}
                    title={hint}
                    disabled={disabled || !!blocked}
                    onClick={() => onToggle(!asking)}
                >
                    {PARAM_MARK}
                </button>
                <div className="grow">{children}</div>
            </div>
            {/* Only an attribute's label is a name a person knows; the rest are
                said generically rather than in the server's English. */}
            {blocked && (
                <p className="font-sm dim">
                    {clash.kind === 'attribute'
                        ? t('routineedit.ask_clash_named', { what: clash.label })
                        : t('routineedit.ask_clash')}
                </p>
            )}
            {under}
        </div>
    );
}
