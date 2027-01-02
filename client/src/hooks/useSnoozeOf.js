// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useSnoozeOf — what an open sheet says about Coming Up
// ============================================================================
// The row an open sheet is about, when it is snoozed on Coming Up or dismissed
// from it — with the way to bring it back, since nothing on Home shows it. A
// holiday's sheet, or a repeating reminder's, is about the day it was opened at
// (`R_`), and only that one can be snoozed.
//
// @param {object[]} dateList   every date's row (utils/dates.js dateRows)
// @param {string}   now        the server's now
// @param {boolean}  connected
// @param {Function} showToast
// @returns {(subject_cid: string, R_?: object) => { snooze, onShowNow }}
// ============================================================================

import { useT }         from '../context/I18nContext.jsx';
import { useOrganizer } from '../context/OrganizerContext.jsx';
import { activeSnooze } from '../utils/dates.js';

export function useSnoozeOf(dateList, now, connected, showToast) {
    const { t, tError } = useT();
    const { setSnooze } = useOrganizer();
    return (subject_cid, R_ = null) => {
        const live = dateList.find(r => r.subject_cid === subject_cid);
        const row  = live && R_ ? { ...R_, snooze: live.snooze } : live;
        return {
            snooze:    activeSnooze(row, now),
            onShowNow: async () => {
                if (!connected) { showToast?.(t('dates.notice_offline')); return; }
                try { await setSnooze(row, null); }
                catch (err) { showToast?.(tError(err)); }
            },
        };
    };
}
