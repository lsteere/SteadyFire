// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sectionReminders.jsx
// ============================================================================
// The Organizer's Reminders tab (design/Dates_Design.md §5, §12–§16). Its
// toolbar line has "Archived ›" on the left and the three views on the right;
// under it, a card for every month from this one through the later of your last
// reminder and eleven months from now — a year ahead always, further when a
// reminder is.
// ★ PAST MONTHS ARE HIDDEN UNTIL ASKED FOR (user, 2026-12-22): "Earlier months"
//   above this month's card opens those back to your oldest reminder not
//   archived, under the line, and closes them again. While they are open the
//   line is PINNED below the page header, wherever you scroll (user,
//   2026-12-22). Never remembered: they are hidden each time the tab opens. The
//   line is there only when there are any, and counts the to-dos in them still
//   overdue. Each card
// lists its days as date lines with that day's reminders under them; a reminder
// of several days is under each of them (rowDate.jsx says "Day 2 of 3").
// The date line says the date and how far off it is; the rows under it never
// repeat either (user, 2026-11-23).
// A one-time date is on its own days, kept after it ends until someone
// archives it (D11). A date that comes round again — a holiday, a special
// date, a repeating reminder — is on EVERY day it falls in the months shown, a
// passed one faded (user, 2026-12-09): it never leaves its month for its next
// one. Only a reminder that is over for good can keep an earlier month on the
// page.
// ★ A reminder NEVER moves off its month card (user, 2026-11-16): how near it
//   is borders its row instead (rowDate.jsx). There is no Now or Past card: a
//   month that is over is among the earlier months until its reminders are
//   archived.
// ★ THREE VIEWS (VIEWS), chosen once for every card on a toolbar under
//   the tab line and remembered on this device (user, 2026-11-17): only the
//   days with reminders, every day as a list, or the month as a calendar. The
//   buttons are plain icon buttons like the Notes tab's filter; the chosen one
//   is FILLED, as the nav bar marks its page — never a colour change alone.
//   The tab is "Calendar" and its grid view "Month" (user, 2026-12-09); in
//   code the grid view keeps its key, 'calendar'.
// ★ The Month view is a grid from Sunday, its cards edge to edge and, on a wide
//   screen, side by side reading across. Every reminder is
//   a bar — start time, end time where there is room, then the name — one
//   unbroken bar across the days it spans, and a week grows to fit its bars
//   (utils/dates.js calendarWeeks). How many lines the name may take is the
//   person's choice, My Settings › Calendar Names (utils/nameFit.js; user,
//   2026-12-17); never hidden, since a bar has no icon to say what it is. Tapping a day shows that day
//   under the grid, the way the lists draw it. In all three views each row's
//   Details are written out under it (user, 2026-12-22).
//   A bar whose reminder or holiday has Details starts with a small dot, in
//   the bar's own colour.
//   A bar is FILLED with its category's colour — a reminder's own, or the one
//   holidays, special dates and to-dos each wear (user, 2026-12-22). How near
//   it is borders its list row only, not its bar (user, 2027-01-01); a bar that
//   is over is faded. A key under the grid names the colours that month uses.
//   The tag in the page's header opens them.
// ★ RED IS TODAY in the grid: its number and its whole column, whichever
//   day is picked; any other picked day is blue (user, 2027-01-01).
// ★ The ＋ beside a day's date adds a reminder on that day, while the
//   Organizer switch is on (D15: the switch removes adding). The ＋ is the tap
//   target, not the whole date line (user, 2026-11-24).
// ★ An overlap's warning is laid over the pair, centred across their two rows
//   (parts/listDateRows.jsx) or their two bars, under each day their times
//   cross (utils/dates.js overlapNotes), and counted on the month's title, so
//   a collapsed card still says it has one.
// A date is a line, never a card (D1). Your own dates slide like a card does:
// left deletes, right archives; a date shared with you, or a house date, does
// not. ★ Deleting a REPEATING one asks which of its times go (`onDelete` opens
// the question), so its slide has no cancel window of its own.
// ★ A hidden house date is in List view only — the one place it can be shown
//   again (user, 2026-11-23).
// ★ A day's date line is dim only once the day is past, in every view
//   (user, 2026-11-24). The Reminders and Calendar views' rows carry no
//   "Show on Coming Up" line; the List view is the one that keeps it. No
//   view's rows say "today" (the date line says it) or "ended" (the faded row
//   says it).
//   The choice is still in each reminder's sheet.
// ★ EVERY row opens its sheet, a holiday's or special date's too, at the day
//   it is listed under (user, 2026-12-09): the reminder sheet, where its
//   Details for that year are typed (parts/sheetDate.jsx). A due to-do's row
//   opens its list on the To-Dos tab instead, and its circle checks it off.
//
// The rows, and what a tap does, are the page's (pageOrganizer.jsx): it owns
// the reminder sheet, which a Coming Up line on Home opens too, and the Show on
// Coming Up picker, which only the List view opens.
// ============================================================================

import { useState, useRef, useLayoutEffect } from 'react';
import { useT }     from '../context/I18nContext.jsx';
import { useUser }  from '../context/UserContext.js';
import { loadString, saveString } from '../utils/localPrefs.js';
import { nameFit, nameFitProps } from '../utils/nameFit.js';
import SwipeRow     from './rowSwipe.jsx';
import DateRow      from './rowDate.jsx';
import DateRowList, { OverlapMark } from './listDateRows.jsx';
import ArchivedButton from './buttonArchived.jsx';
import CategoryMark from './markCategory.jsx';
import { byOccurrence, daysOf, timeOf, overlapPairs, overlapNotes, cellTimes, reminderPhase, calendarWeeks,
         dayAwayText, daysKept, rowsBetween, categoriesOf } from '../utils/dates.js';
import { addDays, weekdayOf, isRepeating } from '../../../shared/DateRules.js';
import { formatWallMonth, formatWallDate, formatWallWeekday } from '../utils/display.js';
import { AddIcon, ArchiveIcon, IssueIcon, ReminderIcon, CalendarGridIcon, EveryDayIcon, CheckIcon,
         ICON_SIZE_SM, ICON_SIZE_XS } from '../utils/Icons.jsx';
import styles from './sectionReminders.module.css';

// The three views, in toolbar order, and the device key the chosen one is kept
// under. Month is first and the default (user, 2026-12-09).
const VIEW_KEY = 'reminders_view';
const VIEWS = [
    { key: 'calendar',  Icon: CalendarGridIcon },
    { key: 'reminders', Icon: ReminderIcon },
    { key: 'list',      Icon: EveryDayIcon },
];
const DEFAULT_VIEW = 'calendar';

const MONTHS_AHEAD = 11;

function _addMonths(month, n) {
    const [y, m] = month.split('-').map(Number);
    const i = y * 12 + (m - 1) + n;
    return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`;
}

// Does a row touch this month? A daily reminder has a row for every day of the
// year, so a month draws from its own.
function _inMonth(R_, month) {
    const T_ = timeOf(R_);
    return !!T_ && T_.start.slice(0, 7) <= month && T_.end.slice(0, 7) >= month;
}

/**
 * @param {object[]} props.rows        every date row (utils/dates.js dateRows)
 * @param {string}   props.now         'YYYY-MM-DD HH:MM', house clock
 * @param {string}   props.user_id
 * @param {Function} props.onOpen(R_)    a row tapped: its sheet (a holiday's, at that row's day)
 * @param {Function} props.onNotice(R_)  its "Show on Coming Up" line tapped (List view)
 * @param {Function} props.onArchived    "Archived ›"
 * @param {Function} [props.onAdd(day)]  a day's ＋ tapped — absent while nothing can be added
 * @param {Function} props.onDelete(R_)  your own reminder slid left
 * @param {Function} props.onArchive(R_) your own reminder slid right
 * @param {Function} props.detailsOf(R_)  a row's Details, [{ key, body, who }]
 * @param {Function} props.onToggleDone(R_) a due to-do's circle tapped
 */
export default function RemindersSection({ rows, now, user_id, onOpen, onNotice, onArchived, onAdd, onDelete, onArchive,
                                           detailsOf, onToggleDone }) {
    const { t } = useT();
    const { settings } = useUser();
    // Which view every month card is drawn in (VIEWS), remembered on this device.
    const [mode, setMode] = useState(() => {
        const v = loadString(VIEW_KEY, DEFAULT_VIEW);
        return VIEWS.some(V_ => V_.key === v) ? v : DEFAULT_VIEW;
    });
    function chooseMode(v) {
        setMode(v);
        saveString(VIEW_KEY, v);
    }
    // The day picked on each calendar card ({ [month]: day }), for this visit.
    const [picked, setPicked] = useState({});
    // The months before this one, hidden until asked for (see above). They open
    // ABOVE this month, so the page is scrolled by as much as this month's card
    // moved: it stays where it was.
    const [earlierOpen, setEarlierOpen] = useState(false);
    const thisMonthRef = useRef(null);
    const thisMonthTop = useRef(null);
    function toggleEarlier() {
        thisMonthTop.current = thisMonthRef.current?.getBoundingClientRect().top ?? null;
        setEarlierOpen(o => !o);
    }
    useLayoutEffect(() => {
        if (thisMonthTop.current == null || !thisMonthRef.current) return;
        window.scrollBy({ top: thisMonthRef.current.getBoundingClientRect().top - thisMonthTop.current, behavior: 'instant' });
        thisMonthTop.current = null;
    }, [earlierOpen]);
    const today = now.slice(0, 10);

    // The toolbar line: the archive on the left, the three views on the right.
    const toolbar = (
        <div className="grid-toolbar">
            <ArchivedButton onClick={onArchived} />
            <div className="row-actions ml-auto">
                {VIEWS.map(({ key, Icon }) => (
                    <button key={key} type="button"
                            className={`btn btn-icon${mode === key ? ' btn-primary' : ''}`}
                            aria-pressed={mode === key}
                            title={t(`dates.view_${key}`)}
                            aria-label={t(`dates.view_${key}`)}
                            onClick={() => chooseMode(key)}>
                        <Icon />
                    </button>
                ))}
            </div>
        </div>
    );

    // Nothing to list says so only in the view that lists only days with
    // something. Month and Every day draw their months regardless — with no
    // holiday set and no reminder yet, they used to say "No dates" instead of
    // showing a calendar.
    if (rows.length === 0 && mode === 'reminders') {
        return (
            <main className={styles.section}>
                <div className="card-grid">
                    {toolbar}
                    <div className="empty-state">
                        <h2>{t('dates.none')}</h2>
                        {onAdd && <p>{t('notes.empty_hint_1')}<AddIcon />{t('dates.empty_hint_2')}</p>}
                    </div>
                </div>
            </main>
        );
    }

    // A hidden house date is in List view only (see above).
    const shownRows = rows.filter(R_ => !R_.hidden || mode === 'list');
    // The months: this one through MONTHS_AHEAD, widened only by the days a row
    // keeps (utils/dates.js daysKept) — there are earlier months while a
    // reminder in one is not archived yet, drawn only when asked for.
    const onceDays   = shownRows.flatMap(daysKept).sort();
    const thisMonth  = today.slice(0, 7);
    const ahead      = _addMonths(thisMonth, MONTHS_AHEAD);
    const firstOnce  = onceDays.length ? onceDays[0].slice(0, 7) : thisMonth;
    const lastOnce   = onceDays.length ? onceDays[onceDays.length - 1].slice(0, 7) : thisMonth;
    const hasEarlier = firstOnce < thisMonth;
    const first = hasEarlier && earlierOpen ? firstOnce : thisMonth;
    const last  = lastOnce > ahead ? lastOnce : ahead;
    const months = [];
    for (let m = first; m <= last; m = _addMonths(m, 1)) months.push(m);
    // Every time each date falls in those months, passed ones included.
    const listed = rowsBetween(shownRows, `${first}-01`, addDays(`${_addMonths(last, 1)}-01`, -1))
                       .sort(byOccurrence);
    const pairs  = overlapPairs(listed, now);
    const notes  = overlapNotes(pairs, listed);
    const byDay = new Map();
    for (const R_ of listed) {
        for (const day of daysOf(R_)) {
            if (!byDay.has(day)) byDay.set(day, []);
            byDay.get(day).push(R_);
        }
    }
    const overlapDays = new Set(pairs.flatMap(P_ => P_.days));

    // One reminder under one day (DateRowList keys and wraps it). Its Coming Up
    // line is the List view's (see above).
    const inList = mode === 'list';
    const overdue = rows.filter(R_ => R_.kind === 'todo' && !R_.done && R_.occ.end.slice(0, 7) < thisMonth).length;
    const earlierLine = hasEarlier && (
        <div className={styles.earlierBar} data-open={earlierOpen || undefined}>
            <button type="button" className="drawer-toggle" aria-expanded={earlierOpen} onClick={toggleEarlier}>
                {earlierOpen ? t('dates.earlier_hide') : <>
                    {t('dates.earlier')}
                    {overdue > 0 && ` · ${overdue === 1 ? t('dates.earlier_overdue_one') : t('dates.earlier_overdue', { n: overdue })}`} ›
                </>}
            </button>
        </div>
    );
    const line = (R_, day, overlaps) => {
        const row = <DateRow row={R_} now={now} day={day} overlaps={overlaps}
                             details={detailsOf(R_)}
                             onToggleDone={() => onToggleDone(R_)}
                             onNotice={inList ? () => onNotice(R_) : undefined}
                             onClick={() => onOpen(R_)} />;
        if (R_.kind !== 'own' || R_.entry.owner_user_id !== user_id) return row;
        return (
            <SwipeRow onDelete={() => onDelete(R_)} undo={!isRepeating(R_.entry)}
                      onSwipeRight={() => onArchive(R_)} rightLabel="notes.archiving" rightIcon={<ArchiveIcon />}>
                {row}
            </SwipeRow>
        );
    };

    // A day's date line, dim only once the day is past, with its ＋ beside the
    // date (see above); its rows with their Details.
    const dayBlock = day => (
        <div key={day}>
            <div className={`row items-center gap-sm py-xs font-md${day < today ? ' dim' : ''}`}>
                <span className="row items-center gap-sm flex-1 min-w-0">
                    {formatWallDate(day, today)}
                    {onAdd && (
                        <button type="button" className="btn btn-icon btn-icon--small"
                                title={t('fab.new_reminder')} aria-label={t('fab.new_reminder')}
                                onClick={() => onAdd(day)}>
                            <AddIcon />
                        </button>
                    )}
                </span>
                {day >= today && <span className="shrink-0 text-right">{dayAwayText(day, today, t)}</span>}
            </div>
            {byDay.has(day)
                ? <DateRowList rows={byDay.get(day)} notes={notes} day={day} className="pl-lg"
                               renderRow={(R_, overlaps) => line(R_, day, overlaps)} />
                : <div className="pl-lg dim font-sm">{t('dates.day_none')}</div>}
        </div>
    );

    // The month as a grid from Sunday, then the picked day under it: today on
    // this month's card; on any other, nothing until a day is tapped.
    const calendar = (month, days) => {
        const lead  = weekdayOf(days[0]);
        const sel   = picked[month] ?? (today.startsWith(month) ? today : null);
        const weeks = calendarWeeks(listed.filter(R_ => _inMonth(R_, month)), month, pairs);
        const key   = categoriesOf(weeks.flatMap(W_ => W_.bars.map(B_ => B_.R_)), t);
        // A week is one grid: each day's button fills its column under every
        // line (it is what a tap lands on); the day numbers, the bars and the
        // overlap warnings are laid over it and let taps through.
        return (<>
            <div className={styles.monthGrid} {...nameFitProps(nameFit(settings, 'calendar_names'))}>
                <div className={styles.week}>
                    {Array.from({ length: 7 }, (_, i) => (
                        <div key={i} className={styles.weekday}>{formatWallWeekday(addDays(days[0], i - lead))}</div>
                    ))}
                </div>
                {weeks.map((W_, w) => (
                    <div key={w} className={styles.week}>
                        {W_.days.map((day, c) => {
                            if (!day) return null;
                            const here = byDay.get(day) ?? [];
                            const label = [formatWallDate(day, today),
                                ...(here.length ? [here.map(R_ => R_.name || t('dates.untitled')).join(', ')] : []),
                                ...(overlapDays.has(day) ? [t('dates.overlap_label')] : [])].join(' · ');
                            return (
                                <button key={day} type="button" className={styles.dayCell}
                                        style={{ gridColumn: c + 1, gridRow: `1 / span ${W_.lanes + 2}` }}
                                        aria-pressed={day === sel}
                                        aria-label={label} title={label}
                                        onClick={() => setPicked(P_ => ({ ...P_, [month]: day }))} />
                            );
                        })}
                        {W_.days.includes(today) && (
                            <span className={styles.todayBox} aria-hidden="true"
                                  style={{ gridColumn: W_.days.indexOf(today) + 1, gridRow: `1 / span ${W_.lanes + 2}` }} />
                        )}
                        {W_.days.map((day, c) => day && (
                            <span key={`n${day}`} className={styles.dayHead} aria-hidden="true"
                                  style={{ gridColumn: c + 1, gridRow: 1 }}
                                  data-today={day === today || undefined}
                                  data-past={day < today || undefined}
                                  data-picked={day === sel || undefined}>
                                {Number(day.slice(8))}
                            </span>
                        ))}
                        {W_.bars.map(B_ => {
                            const T_ = cellTimes(B_.R_, B_.first, settings);
                            return (
                                <span key={B_.R_.key} className={styles.dayEntry} aria-hidden="true"
                                      style={{ gridColumn: `${B_.c1 + 1} / ${B_.c2 + 2}`, gridRow: B_.lane + 2 }}
                                      data-category={B_.R_.category?.color}
                                      data-phase={reminderPhase(B_.R_, now) ?? undefined}
                                      data-details={detailsOf(B_.R_).length > 0 || undefined}
                                      data-cont-start={B_.contStart || undefined}
                                      data-cont-end={B_.contEnd || undefined}>
                                    {T_ && <span className={styles.entryTime}>
                                        {T_.start}{T_.end && <span className={styles.entryEnd}>–{T_.end}</span>}
                                    </span>}
                                    <span className={styles.entryName}>
                                        {/* A due to-do checked off: faded like an ended reminder, and a check. */}
                                        {B_.R_.kind === 'todo' && B_.R_.done && <CheckIcon size={ICON_SIZE_XS} aria-hidden="true" />}
                                        {B_.R_.name || t('dates.untitled')}
                                    </span>
                                </span>
                            );
                        })}
                        {W_.marks.map(M_ => (
                            <OverlapMark key={M_.key}
                                         style={{ gridColumn: M_.c + 1, gridRow: `${M_.from + 2} / ${M_.to + 3}` }}>
                                <IssueIcon size={ICON_SIZE_SM} tone="inherit" aria-hidden="true" />
                            </OverlapMark>
                        ))}
                    </div>
                ))}
            </div>
            {key.length > 0 && (
                <div className="row wrap gap-md dim font-sm pb-sm">
                    {key.map(C_ => <CategoryMark key={C_.category_cid} category={C_} />)}
                </div>
            )}
            {sel && dayBlock(sel)}
        </>);
    };

    const monthCard = month => {
        const days = [];
        for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) days.push(d);
        const shown = mode === 'reminders' ? days.filter(d => byDay.has(d)) : days;
        // Each overlapping pair once, in the month their times cross.
        const count = pairs.filter(P_ => P_.days.some(d => d.startsWith(month))).length;
        return (
            <div key={month} ref={month === thisMonth ? thisMonthRef : undefined}
                 className={`card${mode === 'calendar' ? ` ${styles.monthCard}` : ''}`}>
                <div className="section-header">
                    <div className="drawer-section-title font-lg fw-bold dim">
                        {formatWallMonth(`${month}-01`)}
                        {count > 0 && ` · ${count === 1 ? t('dates.overlap_one') : t('dates.overlap_many', { n: count })}`}
                    </div>
                </div>
                {mode === 'calendar' ? calendar(month, days)
                    : shown.length > 0 ? shown.map(dayBlock)
                    : <div className="dim font-sm">{t('dates.month_none')}</div>}
            </div>
        );
    };

    // The line is outside the grids: nothing can be pinned inside .card-grid's
    // columns. The earlier months are a grid of their own, so opening them
    // never moves this month's card to another column.
    const earlier = months.filter(m => m < thisMonth);
    return (
        <main className={styles.section} data-view={mode}>
            <div className="card-grid">{toolbar}</div>
            {earlierLine}
            {earlier.length > 0 && <div key="earlier" className="card-grid">{earlier.map(monthCard)}</div>}
            <div key="months" className="card-grid">{months.filter(m => m >= thisMonth).map(monthCard)}</div>
        </main>
    );
}
