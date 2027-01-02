// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useWakeAt.js
// ============================================================================
// Redraw the calling component at one wall-clock moment on the server clock
// ('YYYY-MM-DD HH:MM'), or at the next midnight if that comes first — one
// timer for the next thing that changes, never a tick every minute.
//
// A phone asleep may hold the timer still, so coming back to the app redraws
// too: the moment may have passed while nobody was looking.
//
// `now` is the caller's own houseNow(), so the moment is counted from the
// same clock the caller drew with. The wait is worked out on wall-clock text,
// which is an hour out across a daylight-saving change; capping it at an hour
// means a wrong guess only costs one extra redraw.
// ============================================================================

import { useEffect, useState } from 'react';
import { addDays }             from '../../../shared/DateRules.js';
import { minutesBetween }      from '../utils/dates.js';

const MAX_WAIT_MS = 60 * 60 * 1000;

export function useWakeAt(at, now) {
    const [, setTick] = useState(0);
    useEffect(() => {
        const midnight = `${addDays(now.slice(0, 10), 1)} 00:00`;
        const target   = at && at < midnight ? at : midnight;
        // `now` is whole minutes; take off how far into this minute we already are.
        const clock    = new Date();
        const intoMin  = clock.getSeconds() * 1000 + clock.getMilliseconds();
        const wait     = minutesBetween(now, target) * 60000 - intoMin + 500;
        const id = setTimeout(() => setTick(n => n + 1), Math.min(Math.max(wait, 1000), MAX_WAIT_MS));
        return () => clearTimeout(id);
    }, [at, now]);

    useEffect(() => {
        const onVisible = () => { if (!document.hidden) setTick(n => n + 1); };
        document.addEventListener('visibilitychange', onVisible);
        return () => document.removeEventListener('visibilitychange', onVisible);
    }, []);
}
