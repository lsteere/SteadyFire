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
// ★ NO TAP OF ITS OWN (user, 2026-12-19). A line here used to open its routine,
// and it fills the row's width, so only the thin line above it opened the row's
// editor. A tap anywhere on the row opens the row; the routine opens from the
// Run list inside.
//
// Props:
//   run         — the pair's linked items (routineLink shape)
//   routines    — full routine list, to ask whether a linked routine takes a value
//   emptyLabel  — what the line says when the pair runs nothing
// ============================================================================

import { useMemo } from 'react';
import { linkedName } from './routineLink.js';
import { ActionIcon, CornerDownRightIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useUser } from '../context/UserContext.js';
import { useT }    from '../context/I18nContext.jsx';
import { isEnabled } from '../../../shared/Utils.js';

export default function RunPreview({ run, routines, emptyLabel }) {
    const { t } = useT();
    const { settings } = useUser();
    // A linked routine's value lives on the LINK, but whether it asks for one
    // lives on the routine.
    const routineByCid = useMemo(
        () => new Map((routines || []).map(r => [r.routine_cid, r])), [routines]);

    if (!run?.length) {
        return (
            <div className="row-inline pl-md">
                <CornerDownRightIcon size={ICON_SIZE_SM} className="shrink-0" />
                <span className="font-md dim">{emptyLabel}</span>
            </div>
        );
    }

    return run.map((a, i) => (
        <div key={a._key ?? `run-${i}`} className="row-inline pl-md">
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
