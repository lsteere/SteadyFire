// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// runPreview.jsx
// ============================================================================
// What one When runs, nested BENEATH it with the ↳ connector the Behaviors
// "Controls" lens uses, so the run reads as a consequence of the row above it
// rather than as a second thing on the same line. The read-only half of a
// When → Run pair: a Do time-frame and a watch's condition row both render
// their collapsed Run through this, and each editor's open drawer holds the
// editable RoutineList instead — both at once would list each routine twice.
//
// Props:
//   run         — the pair's linked items (routineLink shape)
//   routines    — full routine list, to ask whether a linked routine takes a value
//   onOpenItem  — tapping a name opens that routine (optional)
//   onExpand    — fallback tap target, and the empty line's tap (opens the row)
//   emptyLabel  — what the line says when the pair runs nothing
// ============================================================================

import { useMemo } from 'react';
import { linkedName } from './routineLink.js';
import { ActionIcon, CornerDownRightIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useUser } from '../context/UserContext.js';
import { useT }    from '../context/I18nContext.jsx';
import { isEnabled } from '../../../shared/Utils.js';

export default function RunPreview({ run, routines, onOpenItem, onExpand, emptyLabel }) {
    const { t } = useT();
    const { settings } = useUser();
    // A linked routine's value lives on the LINK, but whether it asks for one
    // lives on the routine.
    const routineByCid = useMemo(
        () => new Map((routines || []).map(r => [r.routine_cid, r])), [routines]);

    // A tap here is this line's own, never also the row's: the row it hangs
    // under may open on a tap anywhere (a watch's When), and a routine name
    // that opened the routine AND the row's drawer would do two things at once.
    const own = (fn) => fn ? (e) => { e.stopPropagation(); fn(e); } : undefined;

    if (!run?.length) {
        return (
            <div className="row-inline pl-md pointer" onClick={own(onExpand)}>
                <CornerDownRightIcon size={ICON_SIZE_SM} className="shrink-0" />
                <span className="font-md dim">{emptyLabel}</span>
            </div>
        );
    }

    return run.map((a, i) => (
        // The name opens the routine it names, since the row it hangs under is
        // already open in front of the user. Without an opener it falls back to
        // expanding the row.
        <div key={a._key ?? `run-${i}`}
            className="row-inline pl-md pointer" onClick={own(onOpenItem ? () => onOpenItem(a) : onExpand)}>
            <CornerDownRightIcon size={ICON_SIZE_SM} className="shrink-0" />
            <ActionIcon size={ICON_SIZE_SM} className="shrink-0" />
            {/* A parked run is dimmed: the collapsed row is the only place it
                shows while the drawer is shut, and listing it at full strength
                would read as something that still fires. Named through the run
                list's own rule, so a time-frame reads "Cool To ?=73" — the whole
                reason five time-frames can share one routine — and not five
                identical "?"s. */}
            <span className={`font-md grow ellipsis${!isEnabled(a.enabled) ? ' dim' : ''}`}>
                {linkedName(a, routineByCid.get(a.routine_cid), t, settings)}</span>
        </div>
    ));
}
