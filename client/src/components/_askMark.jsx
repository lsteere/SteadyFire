// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _askMark.jsx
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
// It always sits IN FRONT of the input it governs, which is why the row and the
// mark ship as one component: three surfaces offer a "?" (a command argument, a
// written attribute's value, and WHICH command to send) and the mark has to
// read as a property of that one field rather than a line the eye associates
// back. Assembling the pair by hand at each site is how they drift.
// ============================================================================

import { useT }      from '../context/I18nContext.jsx';
import { PARAM_MARK } from '../../../shared/RoutineParam.js';

/**
 * @param asking   — is this value currently left to the caller?
 * @param disabled — the mark is spoken for elsewhere (only ONE per routine)
 * @param offered  — false where this value can't be asked for at all; the input
 *                   renders bare rather than beside a mark it can never use
 * @param onToggle — fn(nextAsking)
 * @param children — the input the mark governs
 */
export default function AskMark({ asking, disabled = false, offered = true, onToggle, children }) {
    const { t } = useT();
    if (!offered) return <>{children}</>;

    // The sentence the checkbox used to carry stays as the accessible name: a
    // bare "?" button is meaningless to a screen reader, and the tooltip is
    // where a first-time user finds out what the glyph promises.
    const label = t('routineedit.ask_each_time');

    return (
        <div className="row mb-xs">
            <button
                type="button"
                className={`ask-mark${asking ? ' ask-mark--on' : ''}`}
                aria-pressed={asking}
                aria-label={label}
                title={label}
                disabled={disabled}
                onClick={() => onToggle(!asking)}
            >
                {PARAM_MARK}
            </button>
            <div className="grow">{children}</div>
        </div>
    );
}
