// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardComingUp.jsx
// ============================================================================
// Coming Up on Home (design/Dates_Design.md D5): every date this person sees —
// their own, ones shared with them, every house date they have not hidden —
// from its notice day through the end of its last day, soonest first. A derived card,
// like High Priority: no record, never dragged, never a favourite. The caller
// draws it only while it has rows (hidden when empty).
//
// A line's alarm clock puts it away until a time picked here (user,
// 2026-12-22), or dismisses it (user, 2026-12-24). One that starts within the
// hour, or is over, can only be dismissed: every time offered would bring it back
// too late.
//
// Tapping a line opens that date on the Organizer's Reminders tab — a due to-do
// opens its list, where it is checked off: its line has no circle here (user,
// 2026-12-22). The arrow opens the tab itself.
// ============================================================================

import { useState }        from 'react';
import { useT }            from '../context/I18nContext.jsx';
import { useUser }         from '../context/UserContext.js';
import { CollapseChevron } from '../parts/cardCollapse.jsx';
import DateRow             from '../parts/rowDate.jsx';
import DateRowList         from '../parts/listDateRows.jsx';
import Sheet               from '../parts/sheet.jsx';
import { ForwardIcon }     from '../utils/Icons.jsx';
import { snoozeOptions }   from '../utils/dates.js';
import styles              from './cardNote.module.css';

// Reserved key for this card's collapse state in the Organizer's collapse map,
// like High Priority's: no entry id can take this shape.
export const COMING_UP_COLLAPSE_KEY = '__coming_up__';

export default function ComingUpCard({ rows, overlaps, now, collapsed, onToggleCollapsed, onOpenDates, onOpenDate, onSnooze }) {
    const { t } = useT();
    const { settings } = useUser();
    // The row being snoozed, or null.
    const [snoozing, setSnoozing] = useState(null);
    const options = snoozing ? snoozeOptions(snoozing, now, t, settings) : [];
    const name    = snoozing?.name || t('dates.untitled');
    return (
        <div className={`card ${styles.noteCard}`}>
            <div className={`card-header--sticky row pointer ${styles.noteHeader}`}
                 onClick={onToggleCollapsed}>
                <CollapseChevron open={!collapsed} onToggle={onToggleCollapsed} />
                <span className="font-lg dim row flex-1">
                    {t('dates.coming_up')}
                    <span className="count-badge">{rows.length}</span>
                </span>
                <div className="row-actions">
                    <button className="btn btn-icon" title={t('dates.all_dates')}
                            onClick={e => { e.stopPropagation(); onOpenDates(); }}>
                        <ForwardIcon />
                    </button>
                </div>
            </div>
            {!collapsed && (
                <div className="card-body">
                    <DateRowList rows={rows} notes={overlaps}
                                 renderRow={(R_, inRow) => <DateRow row={R_} now={now} overlaps={inRow} onClick={() => onOpenDate(R_)}
                                                  onSnooze={() => setSnoozing(R_)} />} />
                </div>
            )}
            <Sheet open={snoozing != null}
                   title={t(options.length > 1 ? 'dates.snooze_title' : 'dates.dismiss_title', { name })}
                   options={options}
                   onSelect={until_at => onSnooze(snoozing, until_at)}
                   onClose={() => setSnoozing(null)} />
        </div>
    );
}
