// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// rowDate.jsx
// ============================================================================
// One date as a line (design/Dates_Design.md D1: a date is never a card):
// when it happens above its name (user, 2026-11-16), and how far off it is. Coming Up on Home and the
// Dates tab both draw it, from the rows utils/dates.js builds.
//
// On Coming Up a line says its whole date; on the Reminders tab it is listed
// under a date line (`day`), so it says only its time on that day.
//
// A date shared with you carries the share glyph. A house date (a special date
// or holiday you chose to see) says so in WORDS — "Holiday", "Special date" —
// not with the house glyph, which means the Home page everywhere else.
//
// How near it is tints the row (utils/dates.js reminderPhase: yellow the day
// before, red from an hour before until an hour after, gray once it is over),
// and the words on the right say the same thing — the tint is never the only
// cue.
//
// A reminder whose time crosses another's says so with the warning glyph AND
// the other's name. Which of the two carries it, and on which day, is the
// caller's (utils/dates.js overlapNotes); this only draws `overlaps`.
// ============================================================================

import { useT }      from '../context/I18nContext.jsx';
import { useUser }   from '../context/UserContext.js';
import { ShareIcon, IssueIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { whenText, dayText, awayText, reminderPhase } from '../utils/dates.js';

export default function DateRow({ row, now, day, overlaps, onClick }) {
    const { t } = useT();
    const { settings } = useUser();
    const today = now.slice(0, 10);
    const away  = awayText(row, now, t, settings);
    return (
        <div className="list-row" data-phase={reminderPhase(row, now) ?? undefined} onClick={onClick}>
            <span className="col flex-1 min-w-0">
                <span className="dim font-sm">
                    {day ? dayText(row, day, t, settings) : whenText(row, today, settings)}
                    {row.kind === 'house' && ` · ${t(row.rule?.set_code ? 'dates.kind_holiday' : 'dates.kind_special')}`}
                </span>
                <span className="row gap-sm">
                    {row.kind === 'shared' && <ShareIcon title={t('dates.shared_with_you')} />}
                    <span>{row.name || t('dates.untitled')}</span>
                </span>
                {overlaps?.length > 0 && (
                    <span className="font-sm">
                        <IssueIcon size={ICON_SIZE_SM} className="severity-mark" />
                        {t('dates.overlaps', { names: overlaps.map(O_ => O_.name || t('dates.untitled')).join(', ') })}
                    </span>
                )}
            </span>
            {away && <span className="dim font-sm">{away}</span>}
        </div>
    );
}
