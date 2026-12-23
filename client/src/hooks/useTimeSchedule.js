// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useTimeSchedule — editing the time a nightly job runs at
// ============================================================================
// For a card on a page with no Save (Backup, OS Updates): the time spec and its
// days, kept in config as they change (design/Save_Rules_Design.md rule 1).
//
//   config_key  — the config section holding the job's `time_spec`
//   time_spec   — what the server arms, from the card's status
//   loadStatus  — asks for that status again
//   onSaving()  — a save is starting (clear the last error)
//   onError(e)  — the server refused it
//
// Returns { schedule, editSchedule, schedDirty, canSchedule }. `schedule` is
// { spec, mask } or null until the status arrives: the spec without its days,
// and the days as the chips' bitmask. A lit chip is a day it runs, literally —
// no days stored (the default) lights all seven, and none lit saves as none.
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { useUser } from '../context/UserContext.js';
import { maskToDays, daysToMask } from '../parts/scheduleDoRow.js';

export function useTimeSchedule(send, { config_key, time_spec, loadStatus, onSaving, onError }) {
    const { user } = useUser();
    const [schedule,   setSchedule]   = useState(null);
    // An edit not yet on the server — waiting for a time, or in flight.
    const [schedDirty, setSchedDirty] = useState(false);
    const inFlight = useRef(0);

    // Seed the editor from what the server arms — unless it is mid-edit, so a
    // poll during a run cannot overwrite what the person is choosing.
    useEffect(() => {
        if (!time_spec || schedDirty) return;
        const { days, ...spec } = time_spec;
        setSchedule({ spec, mask: days ? daysToMask(days) : 0x7F });
    }, [time_spec, schedDirty]);

    // A clock time with no time picked yet would never fire, so that one waits
    // until a time is chosen.
    function editSchedule(patch) {
        const next = { ...schedule, ...patch };
        setSchedule(next);
        setSchedDirty(true);
        if (next.spec.type === 'fixed' && !next.spec.time) return;
        _save(next);
    }

    // Changes made in quick succession each go up; the editor waits for the
    // last before it takes the server's word again. A refusal puts it back
    // (the reseed above) and says why.
    async function _save(next) {
        onSaving();
        inFlight.current++;
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, {
                patch: { [config_key]: { time_spec: { ...next.spec, days: maskToDays(next.mask) } } },
            });
        } catch (e) { onError(e); }
        if (--inFlight.current > 0) return;
        await loadStatus();
        setSchedDirty(false);
    }

    return {
        schedule, editSchedule, schedDirty,
        // The time is a config key, so changing it is SYSTEM_CONFIG_SET's
        // capability, not the card's.
        canSchedule: canRun(user, COMMANDS.SYSTEM_CONFIG_SET),
    };
}
