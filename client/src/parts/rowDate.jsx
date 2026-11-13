// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// rowDate.jsx
// ============================================================================
// One date as a line (design/Dates_Design.md D1: a date is never a card):
// its name, when it happens, and how far off it is. Coming Up on Home and the
// Dates tab both draw it, from the rows utils/dates.js builds.
//
// A date shared with you carries the share glyph. A house date (a special date
// or holiday you chose to see) says so in WORDS — "Holiday", "Special date" —
// not with the house glyph, which means the Home page everywhere else. Words,
// not colour, carry "today" and "tomorrow" too.
// ============================================================================

import { useT }      from '../context/I18nContext.jsx';
import { useUser }   from '../context/UserContext.js';
import { ShareIcon } from '../utils/Icons.jsx';
import { whenText, awayText } from '../utils/dates.js';

export default function DateRow({ row, today, onClick }) {
    const { t } = useT();
    const { settings } = useUser();
    const away = awayText(row, today, t);
    return (
        <div className="list-row" onClick={onClick}>
            <span className="col flex-1 min-w-0">
                <span className="row gap-sm">
                    {row.kind === 'shared' && <ShareIcon title={t('dates.shared_with_you')} />}
                    <span>{row.name || t('dates.untitled')}</span>
                </span>
                <span className="dim font-sm">
                    {whenText(row, today, settings)}
                    {row.kind === 'house' && ` · ${t(row.rule?.set_code ? 'dates.kind_holiday' : 'dates.kind_special')}`}
                </span>
            </span>
            {away && <span className="dim font-sm">{away}</span>}
        </div>
    );
}
