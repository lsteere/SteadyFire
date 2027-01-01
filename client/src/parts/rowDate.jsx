// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// rowDate.jsx
// ============================================================================
// One date as a line (design/Dates_Design.md D1: a date is never a card), in
// ONE layout for a reminder, a holiday and a special date (user, 2026-11-23):
//
//   Thu, Nov 27                                 in 4 days    ← Coming Up only
//   ● Thanksgiving                                All day    ← name · time frame
//   Show on Coming Up: On the day ›                          ← `onNotice` only (List view)
//
// On the Reminders tab a row is listed under its day's date line (`day`),
// which says the date and how far off it is, so the row does not repeat
// either (user, 2026-11-23); a span's time frame says which of its days it is.
// Coming Up on Home has no date lines, so each row there carries its own.
//
// A date shared with you carries the share glyph. A house date (a special date
// or holiday) never wears the house glyph, which means the Home page everywhere
// else. A holiday that lands on a weekend may give another day off; that is
// said under its time frame — "observed Fri, Jul 3" — on the one row, never a
// second row (migration 5013).
//
// The third line is the Reminders tab's List view's (`onNotice`, user
// 2026-11-24): whether and how early the date is on Coming Up, opened by
// tapping it, apart from the row's own tap. An ended reminder has no such line:
// only a one-time one ever ends (a repeating one moves on to its next time), so it
// can never be on Coming Up again.
//
// How near it is borders the row (utils/dates.js reminderPhase, drawn by
// index.css: yellow the day before, red from an hour before until 15 minutes
// after; once it is over the whole row is faded instead, user 2026-11-23), and
// words say the same thing — the colour is never the only cue. On Coming Up
// they sit at the right of its date. Under a date line, "tomorrow" / "today"
// are the line's; what the line cannot say — "starts in 30 minutes", "now",
// "just ended" — sits at the right of the third line, never "today", which the
// date line says. An ended reminder says nothing, here or on Coming Up: the
// fade says it (user, 2026-11-24).
//
// What it is counted under on the Calendar — "Holiday", "To-do", or its own
// category — is a dot of its bar's colour in front of the name, with no word
// (user, 2027-01-01): the dot's tooltip names it, and so does the key under the
// month. Coming Up has no bars and no key, so there the word stays, ending the
// time frame after the dot.
//
// `details` ([{ key, body, who }]) are drawn under the name, written out in
// full — where the caller gives them: every view of the Calendar tab (user,
// 2026-12-22). On Coming Up they are read in the sheet. `who` names
// someone else's Details on a holiday ("Details from Larry"). The Details are
// italic, a dash in front of their first line (user, same day).
//
// A TO-DO ITEM with a due date (kind 'todo', user 2026-12-09) is a row like a
// reminder's, with the item's own check circle in front (`onToggleDone`), so it
// can be checked off from the Calendar; Coming Up draws no circle (user,
// 2026-12-22). Not done past its time, it says "Overdue".
//
// `onSnooze` draws the alarm clock at the row's right edge, which puts the line
// away until later or dismisses it — Coming Up's alone (user, 2026-12-22): a button rather than
// a slide, because sliding a reminder right already means archive.
//
// A reminder whose time crosses another's says so with the warning glyph AND
// the other's name. Which of the two carries it, and on which day, is the
// caller's (utils/dates.js overlapNotes); this only draws `overlaps`. The words
// are OverlapNote, which listDateRows.jsx draws on its own, centred over the
// two rows, whenever both are listed — one glyph and one wording either way.
// ============================================================================

import { useT }      from '../context/I18nContext.jsx';
import { useUser }   from '../context/UserContext.js';
import { CategoryDot } from './markCategory.jsx';
import { ShareIcon, IssueIcon, CircleIcon, CircleCheckIcon, SnoozeIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { whenParts, awayText, reminderPhase, rowNoticeText, categoryName } from '../utils/dates.js';
import { formatWallDate } from '../utils/display.js';

export default function DateRow({ row, now, day, overlaps, details, onNotice, onToggleDone, onSnooze, onClick }) {
    const { t } = useT();
    const { settings } = useUser();
    const today = now.slice(0, 10);
    const phase = reminderPhase(row, now);
    const away  = awayText(row, now, t, settings);
    // Under a date line, only what the line cannot say (see above).
    const state = day && phase === 'due' && away !== t('dates.today') ? away : '';
    const choice = onNotice && phase !== 'ended';
    const W_    = whenParts(row, today, settings, t, day);
    const kindWord = row.kind === 'house' ? t(row.rule?.set_code ? 'dates.kind_holiday' : 'dates.kind_special')
                   : row.kind === 'todo'  ? t('dates.kind_todo')
                   : row.category ? categoryName(row.category, t)
                   : null;
    const dot = row.category && <CategoryDot color={row.category.color} name={day ? kindWord : undefined} />;
    return (
        <div className="list-row" data-phase={phase ?? undefined} data-static={!onClick || undefined}
             onClick={onClick}>
            {row.kind === 'todo' && onToggleDone && (
                <button type="button" className="btn-bare shrink-0"
                        title={row.done ? t('notes.todo_mark_undone') : t('notes.todo_mark_done')}
                        onClick={e => { e.stopPropagation(); onToggleDone(); }}>
                    {row.done ? <CircleCheckIcon /> : <CircleIcon />}
                </button>
            )}
            <span className="col flex-1 min-w-0">
                {!day && (
                    <span className="row items-start dim font-sm">
                        <span className="flex-1 min-w-0">{W_.date}</span>
                        {away && <span className="shrink-0 text-right">{away}</span>}
                    </span>
                )}
                <span className="row items-start gap-sm">
                    {row.kind === 'shared' && <ShareIcon title={t('dates.shared_with_you')} />}
                    <span className="flex-1 min-w-0">{day && dot && <>{dot} </>}{row.name || t('dates.untitled')}</span>
                    <span className="col gap-xs shrink-0 text-right dim font-sm">
                        <span>
                            {W_.frame}
                            {!day && kindWord && <> · {dot} {kindWord}</>}
                        </span>
                        {row.observed && <span>{t('dates.observed', { when: formatWallDate(row.observed, today) })}</span>}
                    </span>
                </span>
                {details?.map(D_ => (
                    <span key={D_.key} className="col min-w-0 font-sm">
                        {D_.who && <span className="dim">{t('dates.details_from', { name: D_.who })}</span>}
                        {/* One line per typed line, so a blank line stays. */}
                        {D_.body.split('\n').map((text, i) => (
                            <em key={i}>{i === 0 ? `– ${text}` : (text || '\u00a0')}</em>
                        ))}
                    </span>
                ))}
                {(choice || state) && (
                    <span className="row items-start dim font-sm">
                        <span className="flex-1 min-w-0">
                            {choice && (
                                <span className="pointer" onClick={e => { e.stopPropagation(); onNotice(); }}>
                                    {t('dates.notice_line', { choice: rowNoticeText(row, t) })} ›
                                </span>
                            )}
                        </span>
                        {state && <span className="shrink-0 text-right">{state}</span>}
                    </span>
                )}
                {overlaps?.length > 0 && <OverlapNote others={overlaps} />}
            </span>
            {onSnooze && (
                <button type="button" className="btn btn-icon btn-icon--small shrink-0"
                        title={t('dates.snooze_or_dismiss')} aria-label={t('dates.snooze_or_dismiss')}
                        onClick={e => { e.stopPropagation(); onSnooze(); }}>
                    <SnoozeIcon />
                </button>
            )}
        </div>
    );
}

// "⚠ Overlaps Dentist" — the reminders whose times cross this one. Amber,
// glyph and words alike (user, 2026-11-17): the glyph takes the words' colour.
export function OverlapNote({ others }) {
    const { t } = useT();
    return (
        <span className="font-sm text-warning">
            <IssueIcon size={ICON_SIZE_SM} tone="inherit" className="severity-mark" />
            {t('dates.overlaps', { names: others.map(O_ => O_.name || t('dates.untitled')).join(', ') })}
        </span>
    );
}
