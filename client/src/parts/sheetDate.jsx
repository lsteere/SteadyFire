// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetDate.jsx — add or change one date
// ============================================================================
// design/Dates_Design.md §5.2. Header ✕ and Save: the Organizer saves as you
// go, so pressing Save keeps the date (Save rules rule 5 — the Save icon is for
// whatever is kept when pressed). Nothing in this sheet is kept until Save; ✕
// or a tap outside discards the changes without asking (user, 2026-11-13).
//
// ★ A date stores its END, never a length (D19). "30 minutes" is a quick
//   choice that fills in the end time; an end earlier than the start rolls to
//   the next day (an overnight span), the same rule the server checks.
// ★ The check is shared/DateRules.js dateProblem — the server refuses exactly
//   what this sheet refuses, so a date it accepts always syncs.
// ★ A REPEATING reminder opens at ONE of its times (`occ`; design §24.2), and a
//   Save that moves it asks which it is for: that one, it and later ones, or
//   every one (utils/organizer.js changeRepeating). A name, Details, category or
//   share is always every one's, and never asks. Skip is this one's, at once.
// ★ On a date shared WITH you, Notice is yours alone (D10): it is written to
//   your own notice row, not to the date. Sharing stays the owner's.
// ★ A HOLIDAY OR SPECIAL DATE opens this same sheet (`house`, user
//   2026-12-09), working as much as possible like a reminder's: its name, day
//   and kind are the server's and only shown; Details, Share and Show on my
//   Coming Up are yours. What is typed in Details is kept for THAT YEAR as
//   your own reminder tied to the date (migration 5035) — created by the first
//   Save with something typed, removed by a Save with Details emptied, and
//   never a row of its own (utils/dates.js dateRows). Details others shared
//   with you on the same day are shown under yours, read only.
// ============================================================================

import { useState, useEffect } from 'react';
import { useT } from '../context/I18nContext.jsx';
import {
    dateProblem, endDateForTime, addMinutesToClock, addDays, daysBetween, DEFAULT_HOUSE_NOTICE_DAYS,
    NO_REPEAT, repeatFields, repeatMoved, repeatStart, isRepeating, noticeForRepeat,
} from '../../../shared/DateRules.js';
import { lengthText, whenParts, rowNoticeValue } from '../utils/dates.js';
import NoticePicker from './pickerNotice.jsx';
import RepeatPicker from './pickerRepeat.jsx';
import ScopeSheet from './sheetScope.jsx';
import SnoozedRow from './rowSnoozed.jsx';
import CategoryPicker from './pickerCategory.jsx';
import { formatWallDate } from '../utils/display.js';
import { useUser } from '../context/UserContext.js';
import { shareValuesOf, toggleShareValue, sharedWithOf, shareText, userName,
         changeScopes, changeRepeating, SCOPE } from '../utils/organizer.js';
import Sheet from './sheet.jsx';
import { CancelIcon, SaveIcon } from '../utils/Icons.jsx';
import AutoTextarea from './inputTextarea.jsx';

// The lengths offered for a timed date (minutes). A length only fills in the
// end time — the date stores its end, never a length (D19).
const _LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720];
// The pick list's one row that is not a length.
const _NO_END = '__no_end__';

// How long from a start CLOCK time to an end one, in minutes — an end at or
// before the start is the next day, as endDateForTime has it. (Not
// utils/dates.js minutesBetween, which measures between two moments.)
function _clockLength(start, end) {
    const toMin = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
    const d = (toMin(end) - toMin(start) + 1440) % 1440;
    return d === 0 ? 1440 : d;
}

// `occ`: the time of it that was opened, whose day a repeating one shows.
function _draftOf(entry, occ, day, defaultNotice) {
    const start = occ?.start ?? entry?.start_date ?? day;
    const end   = occ?.end ?? entry?.end_date;
    return {
        title:          entry?.title ?? '',
        start_date:     start,
        all_day:        entry ? entry.start_time == null : true,
        start_time:     entry?.start_time ?? '',
        end_time:       entry?.end_time ?? '',
        // An all-day date's last day; a timed one derives its end day (see _fields).
        last_day:       entry && entry.start_time == null && end && end !== start ? end : '',
        notice_days:    entry?.notice_days ?? defaultNotice,
        // Until it is chosen, the default gives way to a repeat it would fill.
        notice_chosen:  isRepeating(entry),
        // The repeat, and the day it was chosen on: a day picked later moves it.
        repeat:         repeatFields(entry),
        repeat_day:     start,
        skip_days:      entry?.skip_days ?? [],
        body:           entry?.body ?? '',
        shared_with:    entry?.shared_with ?? null,
        category_cid:   entry?.category_cid ?? null,
    };
}

// The draft's repeat, moved with its day.
function _repeat(D_) {
    return repeatMoved(D_.repeat, D_.repeat_day, D_.start_date);
}

// The draft as the stored fields (design §3.1). Weekdays that leave the chosen
// day out move the start to the first one that is in.
function _fields(D_) {
    const Repeat_ = _repeat(D_);
    const F_      = _onceFields(D_);
    const start   = repeatStart(Repeat_, F_.start_date);
    return {
        ...F_, ...Repeat_,
        start_date:  start,
        end_date:    F_.end_date && start !== F_.start_date ? addDays(F_.end_date, daysBetween(F_.start_date, start)) : F_.end_date,
        notice_days: D_.notice_chosen ? F_.notice_days : noticeForRepeat(Repeat_, F_.notice_days),
        skip_days:   D_.skip_days,
    };
}

// The same as a one-time reminder.
function _onceFields(D_) {
    if (D_.all_day) {
        return {
            title: D_.title.trim(), body: D_.body, shared_with: D_.shared_with,
            start_date: D_.start_date, start_time: null, end_time: null,
            end_date: D_.last_day && D_.last_day !== D_.start_date ? D_.last_day : null,
            notice_days: Number(D_.notice_days), ...NO_REPEAT,
            category_cid: D_.category_cid,
        };
    }
    const end_time = D_.end_time || null;
    return {
        title: D_.title.trim(), body: D_.body, shared_with: D_.shared_with,
        start_date: D_.start_date, start_time: D_.start_time || null, end_time,
        end_date: endDateForTime(D_.start_date, D_.start_time, end_time),
        notice_days: Number(D_.notice_days), ...NO_REPEAT,
        category_cid: D_.category_cid,
    };
}

// A note on a holiday or special date, as the stored fields: an all-day,
// one-time reminder on the day the date fell, under its name. Its own notice
// only matters if the date goes and it stands alone: then it is on the day.
function _houseFields(D_, house) {
    return {
        title: house.name, body: D_.body, shared_with: D_.shared_with,
        start_date: house.occ.start, start_time: null, end_date: null, end_time: null,
        notice_days: DEFAULT_HOUSE_NOTICE_DAYS, ...NO_REPEAT,
        special_date_cid: house.subject_cid,
    };
}

/**
 * @param {object}   props
 * @param {boolean}  props.open
 * @param {object}   [props.entry]          the date being changed; absent = a new one
 * @param {{start:string,end:string}} [props.occ]  the time of it that was opened
 * @param {boolean}  props.isOwner
 * @param {number}   [props.myNotice]       a recipient's own notice, when set
 * @param {number}   props.defaultNotice    a new date's notice (config, D18)
 * @param {string}   props.today            'YYYY-MM-DD', house clock
 * @param {string}   [props.startDate]      a new date's day, when a day was tapped; else today
 * @param {Function} props.onCreate(fields)  a new date — or the part of a repeating one split off
 * @param {Function} props.onChange(fields) a change to an existing date
 * @param {Function} [props.onMyNotice(n)]  a recipient's own notice (async)
 * @param {object[]} props.shareOptions     the share picker's rows (shareOptionsFor)
 * @param {object[]} props.users            for naming who it is shared with
 * @param {object}   [props.house]          a holiday or special date's row, at the
 *                                          occurrence opened (`entry` is then your
 *                                          note on it, if any; `myNotice` unused)
 * @param {object[]} [props.others]         notes on that day shared with you
 * @param {Function} [props.onDelete]       remove your note (Details emptied)
 * @param {object}   [props.snooze]         what keeps it off Coming Up now (utils/dates.js activeSnooze)
 * @param {Function} [props.onShowNow]      put it back on Coming Up now
 * @param {Function} props.onClose
 */
export default function DateSheet({ open, entry, occ, isOwner, myNotice, defaultNotice, today, startDate,
                                    onCreate, onChange, onMyNotice, shareOptions, users, onClose,
                                    house, others, onDelete, snooze, onShowNow }) {
    const { t } = useT();
    const { settings, user } = useUser();
    // Your Show on Coming Up as the sheet opens: a recipient's own notice, or a
    // holiday's choice (which can be Don't show).
    const firstMine = () => (house ? rowNoticeValue(house) : (myNotice ?? null));
    const [D_, setD]          = useState(() => _draftOf(entry, occ, startDate || today, defaultNotice));
    const [endsOpen,  setEndsOpen]  = useState(false);
    const [mine, setMine]     = useState(firstMine);
    // Sharing is part of the draft like every other field: kept on Save, undone
    // by ✕. `shareValues` is the picker's working list while it is open.
    const [shareValues, setShareValues] = useState(null);
    const [error, setError]   = useState(null);

    // A fresh draft each time the sheet opens on a date; `start` is what it
    // opened with, so Save can tell a change from none.
    const [start, setStart] = useState({ D_: null, mine: null });
    useEffect(() => {
        if (!open) return;
        const fresh = _draftOf(entry, occ, startDate || today, defaultNotice);
        setStart({ D_: fresh, mine: firstMine() });
        setD(fresh); setMine(firstMine()); setError(null); setAsking(null);
    }, [open, entry?.entry_id, occ?.start, house?.key]); // eslint-disable-line react-hooks/exhaustive-deps

    // ✕ or a tap outside simply closes: nothing is kept until Save, and nothing
    // asks first (user, 2026-11-13).
    const isDirty = open && (JSON.stringify(D_) !== JSON.stringify(start.D_) || mine !== start.mine);

    const set = patch => setD(prev => ({ ...prev, ...patch }));
    const recipient = !!entry && !isOwner;

    const fields  = house ? _houseFields(D_, house) : _fields(D_);
    const problem = house ? null
                  : !D_.all_day && !D_.start_time ? 'dates.problem.no_time' : dateProblem(fields);

    // What a Save would change about WHEN a repeating one is, and so whether it
    // has to ask which of its times that is for. An ending alone never asks:
    // it takes nothing from the times already past.
    const repeating    = !house && isRepeating(entry);
    const opened       = start.D_?.start_date;
    const noEnding     = R_ => JSON.stringify({ ...R_, repeat_until: null });
    const ruleEdited   = !!start.D_ && noEnding(D_.repeat) !== noEnding(start.D_.repeat);
    const repeatEdited = ruleEdited || (!!start.D_ && D_.repeat.repeat_until !== start.D_.repeat.repeat_until);
    const sameDay      = D_.start_date === opened;
    const whenEdited   = ruleEdited || !sameDay || (!!start.D_ && ['all_day', 'start_time', 'end_time', 'last_day']
        .some(k => D_[k] !== start.D_[k]));
    const skipped      = D_.skip_days.filter(d => d >= today);
    // Which times a change is for, asked: SCOPE values, or null.
    const [asking, setAsking] = useState(null);
    const canSkip = repeating && !!opened && (occ?.end ?? opened) >= today
        && changeScopes(entry, opened).includes(SCOPE.ONE);

    // Keep a change to a repeating reminder.
    async function keep(scope) {
        setAsking(null);
        const once = { ..._onceFields(D_), notice_days: Number(noticeShown) };
        const { patch, copy } = changeRepeating(entry, opened, fields, once, scope, user?.user_id, sameDay && !ruleEdited);
        const { shared_with, ...rest } = patch;
        onChange(recipient ? rest : patch);
        if (copy) onCreate(copy);
        try {
            if (recipient && scope !== SCOPE.ONE && mine !== (myNotice ?? null)) await onMyNotice?.(mine);
            onClose();
        } catch (e) {
            setError(e?.message || t('common.save_failed'));
        }
    }

    // The end time is edited directly, like Time; the pick list on the right
    // only fills it in from a length, and says the length whatever set it.
    const length    = D_.start_time && D_.end_time ? _clockLength(D_.start_time, D_.end_time) : null;
    const endsValue = !D_.end_time ? _NO_END : (_LENGTHS.includes(length) ? length : null);
    const endsText  = !D_.start_time ? t('dates.ends_needs_time')
                    : !D_.end_time   ? t('dates.ends_none')
                    : lengthText(length, t);

    function pickEnds(value) {
        setEndsOpen(false);
        if (value === _NO_END) set({ end_time: '' });
        else set({ end_time: addMinutesToClock(D_.start_time, value).time });
    }

    // The overnight case, said in words beside the end time.
    const endsNextDay = !D_.all_day && fields.end_date && daysBetween(D_.start_date, fields.end_date) === 1;

    async function finish() {
        if (problem) { setError(t(problem)); return; }
        try {
            if (house) {
                // The choice first: it needs the server, and a refusal leaves
                // the sheet open with nothing kept, so a second Save is safe.
                if (mine !== start.mine) await onMyNotice?.(mine);
                const typed = D_.body.trim() !== '';
                if (!entry)      { if (typed) onCreate(fields); }
                else if (!typed) onDelete?.();
                else             onChange({ body: fields.body, shared_with: fields.shared_with });
                onClose();
                return;
            }
            if (!entry) onCreate(fields);
            else if (repeating) {
                const scopes = whenEdited ? changeScopes(entry, opened, { repeatEdited, sameDay }) : [SCOPE.ALL];
                if (scopes.length > 1) setAsking(scopes);
                else await keep(scopes[0]);
                return;
            } else {
                const { shared_with, ...rest } = fields;
                onChange(recipient ? rest : fields);
                if (recipient && mine !== (myNotice ?? null)) await onMyNotice?.(mine);
            }
            onClose();
        } catch (e) {
            setError(e?.message || t('common.save_failed'));
        }
    }

    // A recipient's Notice row shows their own notice, falling back to the
    // creator's (which is what applies until they choose); a holiday's is yours.
    const noticeShown = house ? mine : recipient ? (mine ?? entry?.notice_days) : fields.notice_days;
    const ownNotice   = recipient || !!house;
    // A holiday's day and kind, as its row says them.
    const W_ = house ? whenParts(house, today, settings, t) : null;

    return (
        <>
        <Sheet open={open} title={house ? (house.name || t('dates.untitled')) : entry ? t('dates.edit_title') : t('dates.new_title')}
               onClose={onClose}
               showCancel={false}
               headerActions={<>
                   <button className="btn btn-icon" title={t('common.cancel')} onClick={onClose}><CancelIcon /></button>
                   <button className="btn btn-icon" title={t('common.save')} onClick={finish}
                           disabled={!!problem || ((!!entry || !!house) && !isDirty)}><SaveIcon /></button>
               </>}>
            <div className="col gap-md pt-sm px-lg pb-md">
                {house ? (
                    <div className="row items-start dim font-sm">
                        <span className="flex-1 min-w-0">{W_.date}</span>
                        <span className="col gap-xs shrink-0 text-right">
                            <span>{`${W_.frame} · ${t(house.rule?.set_code ? 'dates.kind_holiday' : 'dates.kind_special')}`}</span>
                            {house.observed && <span>{t('dates.observed', { when: formatWallDate(house.observed, today) })}</span>}
                        </span>
                    </div>
                ) : (
                    <input type="text" value={D_.title} placeholder={t('dates.name_placeholder')}
                           autoFocus={!entry} onChange={e => set({ title: e.target.value })} />
                )}
                <AutoTextarea value={D_.body} placeholder={t('dates.details_placeholder')}
                              onChange={e => set({ body: e.target.value })} />
                {house && (others ?? []).map(O_ => (
                    <div key={O_.entry_id} className="col gap-xs">
                        <span className="dim font-sm">{t('dates.details_from', { name: userName(users, O_.owner_user_id) || t('dates.someone') })}</span>
                        <AutoTextarea value={O_.body} readOnly minRows={1} />
                    </div>
                ))}

                {!house && (<>
                <div className="field">
                    <span className="dim font-sm">{t('dates.day')}</span>
                    {/* The day, with All day beside it at the right. */}
                    <div className="row wrap">
                        <input type="date" value={D_.start_date} onChange={e => set({ start_date: e.target.value })} />
                        <label className="row gap-sm ml-auto pointer">
                            <span>{t('dates.all_day')}</span>
                            <span className="toggle-switch">
                                <input type="checkbox" checked={D_.all_day}
                                       onChange={e => set({ all_day: e.target.checked })} />
                                <span className="toggle-slider" />
                            </span>
                        </label>
                    </div>
                </div>

                {D_.all_day ? (
                    <label className="field">
                        <span className="dim font-sm">{t('dates.last_day')}</span>
                        <input type="date" value={D_.last_day} min={D_.start_date}
                               max={D_.start_date ? addDays(D_.start_date, 365) : undefined}
                               onChange={e => set({ last_day: e.target.value })} />
                        <span className="dim font-sm">{t('dates.last_day_hint')}</span>
                    </label>
                ) : (
                    <>
                    <label className="field">
                        <span className="dim font-sm">{t('dates.time')}</span>
                        <input type="time" value={D_.start_time} onChange={e => set({ start_time: e.target.value })} />
                    </label>
                    {/* Ends — a pick list of lengths, like Show on Coming Up. */}
                    <div className="field">
                        <span className="dim font-sm">{t('dates.ends')}</span>
                        {/* The end time, with the length pick list beside it at the right. */}
                        <div className="row wrap">
                            <input type="time" value={D_.end_time} onChange={e => set({ end_time: e.target.value })} />
                            <span className={`row gap-sm ml-auto${D_.start_time ? ' pointer' : ''}`}
                                  onClick={() => { if (D_.start_time) setEndsOpen(true); }}>
                                <span className="dim font-sm">{endsText}</span>
                                <span className="dim">›</span>
                            </span>
                        </div>
                    </div>
                    {endsNextDay && <span className="dim font-sm">{t('dates.ends_next_day')}</span>}
                    </>
                )}

                </>)}

                {!house && (<>
                    {/* One on the 31st, opened at its February 28th, is still on the 31st. */}
                    <RepeatPicker value={_repeat(D_)} today={today}
                                  day={D_.start_date}
                                  ruleDay={repeating && sameDay && !ruleEdited ? entry.start_date : D_.start_date}
                                  since={repeating && !ruleEdited && entry.start_date < opened ? entry.start_date : undefined}
                                  skipped={skipped}
                                  onChange={(v, kept) => set({
                                      ...(v ? { repeat: repeatFields(v), repeat_day: D_.start_date } : {}),
                                      skip_days: D_.skip_days.filter(d => !skipped.includes(d) || kept.includes(d)),
                                  })} />
                    {fields.start_date !== D_.start_date && (
                        <span className="dim font-sm">{t('dates.repeat_starts', { when: formatWallDate(fields.start_date, today) })}</span>
                    )}
                </>)}

                <NoticePicker label={ownNotice ? t('dates.my_notice') : t('dates.notice')}
                              value={noticeShown} canHide={!!house}
                              onChange={n => { if (ownNotice) setMine(n); else set({ notice_days: n, notice_chosen: true }); }} />
                {!house && <CategoryPicker value={D_.category_cid} onChange={v => set({ category_cid: v })} />}
                <SnoozedRow snooze={snooze} today={today} onShowNow={onShowNow} />

                {/* Sharing is the owner's (a new date's creator is its owner). */}
                {isOwner && (
                    <div className="row pointer" onClick={() => setShareValues(shareValuesOf(D_.shared_with))}>
                        <span className="dim font-sm">{t('notes.share')}</span>
                        <span className="row gap-sm ml-auto">
                            <span className="dim font-sm">{shareText(D_.shared_with, users ?? [], t)}</span>
                            <span className="dim">›</span>
                        </span>
                    </div>
                )}

                {canSkip && (
                    <button type="button" className="btn" onClick={() => {
                        onChange({ skip_days: [...(entry.skip_days ?? []), opened].sort() });
                        onClose();
                    }}>
                        {t('dates.skip', { when: formatWallDate(opened, today) })}
                    </button>
                )}

                {error && <p className="status-error">{error}</p>}
                {/* Save stays off while the date is not one that can be kept; this says why. */}
                {problem && D_.start_date && <span className="dim font-sm">{t(problem)}</span>}
            </div>
        </Sheet>
        <Sheet open={shareValues != null} title={t('notes.share_with')}
               multiSelect
               options={shareOptions ?? []}
               values={shareValues ?? []}
               onSelect={v => setShareValues(prev => toggleShareValue(prev ?? [], v))}
               onClose={() => { set({ shared_with: sharedWithOf(shareValues ?? []) }); setShareValues(null); }}
               onCancel={() => setShareValues(null)} />
        <Sheet open={endsOpen} title={t('dates.ends')}
               options={[
                   { value: _NO_END, label: t('dates.ends_none') },
                   ..._LENGTHS.map(min => ({ value: min, label: lengthText(min, t) })),
               ]}
               value={endsValue}
               onSelect={pickEnds}
               onClose={() => setEndsOpen(false)} />
        <ScopeSheet title={t('dates.scope_change')} scopes={asking} onPick={keep} onClose={() => setAsking(null)} />
        </>
    );
}
