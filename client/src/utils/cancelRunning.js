// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cancelRunning.js — the cancels behind the In progress list (cardActiveTimers)
// ============================================================================
// Home and a device's own page each show the list over their own copy of the
// timers and the holds, so each hands over the setters of its copy.
//
// Nothing is reported on a refusal: the row is still there, and the server's
// timer event or the next poll says what is really running.
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';

export function cancelRunning(send, { setTimers, setHolds }) {
    return {
        async cancelTimer(timer_cid) {
            try {
                await send(COMMANDS.TIMER_CANCEL, { timer_cid });
                setTimers(prev => prev.filter(t => t.timer_cid !== timer_cid));
            } catch { }
        },

        async cancelReminder(watch_cid, member_cid) {
            try {
                await send(COMMANDS.WATCH_REMINDER_CANCEL, { watch_cid, member_cid });
            } catch { }
        },

        async releaseHold(cluster_cid) {
            setHolds(prev => prev.filter(h => h.cluster_cid !== cluster_cid));
            try {
                await send(COMMANDS.OVERRIDE_HOLD_RELEASE, { cluster_cid });
            } catch { }
        },
    };
}
