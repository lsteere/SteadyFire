// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// rowSnoozed.jsx — "Snoozed until …" or "Dismissed", with Show now
// ============================================================================
// A line on Coming Up put away until later, or for good, is gone from Home, so its sheet is
// where it is brought back: the reminder sheet's and a to-do item's due-date
// sheet's both carry this row while it is snoozed. Show now acts at once — it
// is not part of the sheet's draft, and needs no Save.
// ============================================================================

import { useT }       from '../context/I18nContext.jsx';
import { useUser }    from '../context/UserContext.js';
import { momentText } from '../utils/dates.js';

/**
 * @param {object|null} props.snooze     { until_at }: when it comes back, null when dismissed; no snooze draws nothing
 * @param {string}      props.today      'YYYY-MM-DD', server clock
 * @param {Function}    props.onShowNow
 */
export default function SnoozedRow({ snooze, today, onShowNow }) {
    const { t } = useT();
    const { settings } = useUser();
    if (!snooze) return null;
    return (
        <div className="row items-center">
            <span className="dim font-sm flex-1 min-w-0">
                {snooze.until_at == null
                    ? t('dates.dismissed')
                    : t('dates.snoozed_until', { when: momentText(snooze.until_at, today, settings) })}
            </span>
            <button type="button" className="btn shrink-0" onClick={onShowNow}>{t('dates.snooze_end')}</button>
        </div>
    );
}
