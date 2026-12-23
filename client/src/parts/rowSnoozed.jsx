// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// rowSnoozed.jsx — "Snoozed until …" with Show now
// ============================================================================
// A line on Coming Up put away until later is gone from Home, so its sheet is
// where it is brought back: the reminder sheet's and a to-do item's due-date
// sheet's both carry this row while it is snoozed. Show now acts at once — it
// is not part of the sheet's draft, and needs no Save.
// ============================================================================

import { useT }       from '../context/I18nContext.jsx';
import { useUser }    from '../context/UserContext.js';
import { momentText } from '../utils/dates.js';

/**
 * @param {string|null} props.until      when it comes back ('YYYY-MM-DD HH:MM'); null draws nothing
 * @param {string}      props.today      'YYYY-MM-DD', server clock
 * @param {Function}    props.onShowNow
 */
export default function SnoozedRow({ until, today, onShowNow }) {
    const { t } = useT();
    const { settings } = useUser();
    if (!until) return null;
    return (
        <div className="row items-center">
            <span className="dim font-sm flex-1 min-w-0">
                {t('dates.snoozed_until', { when: momentText(until, today, settings) })}
            </span>
            <button type="button" className="btn shrink-0" onClick={onShowNow}>{t('dates.snooze_end')}</button>
        </div>
    );
}
