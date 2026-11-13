// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetDate.jsx — add or change one date
// ============================================================================
// design/Dates_Design.md §5.2. Header ✕ and ✓ (Done), per Save rules §1.4 — a
// sheet's button is Done, never the Save icon. Nothing in this sheet is kept
// until ✓; ✕ or a tap outside with changes asks before discarding them. The
// Organizer saves as you go, so ✓ keeps the date quietly (rule 7).
//
// ★ A date stores its END, never a length (D19). "30 minutes" is a quick
//   choice that fills in the end time; an end earlier than the start rolls to
//   the next day (an overnight span), the same rule the server checks.
// ★ The check is shared/DateRules.js dateProblem — the server refuses exactly
//   what this sheet refuses, so a date it accepts always syncs.
// ★ On a date shared WITH you, Notice is yours alone (D10): it is written to
//   your own notice row, not to the date. Sharing stays the owner's.
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { useT } from '../context/I18nContext.jsx';
import {
    dateProblem, endDateForTime, addMinutesToClock, addDays, daysBetween, NOTICE_DAYS,
} from '../../../shared/DateRules.js';
import { noticeText, lengthText } from '../utils/dates.js';
import Sheet from './sheet.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { CancelIcon, CheckIcon } from '../utils/Icons.jsx';
import AutoTextarea from './inputTextarea.jsx';

// The lengths offered for a timed date (minutes). A length only fills in the
// end time — the date stores its end, never a length (D19).
const _LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720];
// The pick list's one row that is not a length.
const _NO_END = '__no_end__';

// Minutes from one wall-clock time to the next later one (an end at or before
// the start is the next day, as endDateForTime has it).
function _minutesBetween(start, end) {
    const toMin = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
    const d = (toMin(end) - toMin(start) + 1440) % 1440;
    return d === 0 ? 1440 : d;
}

function _draftOf(entry, today, defaultNotice) {
    return {
        title:          entry?.title ?? '',
        start_date:     entry?.start_date ?? today,
        all_day:        entry ? entry.start_time == null : true,
        start_time:     entry?.start_time ?? '',
        end_time:       entry?.end_time ?? '',
        // An all-day date's last day; a timed one derives its end day (see _fields).
        last_day:       entry && entry.start_time == null ? (entry.end_date ?? '') : '',
        notice_days:    entry?.notice_days ?? defaultNotice,
        repeats_yearly: entry?.repeats_yearly ? 1 : 0,
        body:           entry?.body ?? '',
    };
}

// The draft as the stored fields (design §3.1).
function _fields(D_) {
    if (D_.all_day) {
        return {
            title: D_.title.trim(), body: D_.body,
            start_date: D_.start_date, start_time: null, end_time: null,
            end_date: D_.last_day && D_.last_day !== D_.start_date ? D_.last_day : null,
            notice_days: Number(D_.notice_days), repeats_yearly: D_.repeats_yearly,
        };
    }
    const end_time = D_.end_time || null;
    return {
        title: D_.title.trim(), body: D_.body,
        start_date: D_.start_date, start_time: D_.start_time || null, end_time,
        end_date: endDateForTime(D_.start_date, D_.start_time, end_time),
        notice_days: Number(D_.notice_days), repeats_yearly: D_.repeats_yearly,
    };
}

/**
 * @param {object}   props
 * @param {boolean}  props.open
 * @param {object}   [props.entry]          the date being changed; absent = a new one
 * @param {boolean}  props.isOwner
 * @param {number}   [props.myNotice]       a recipient's own notice, when set
 * @param {number}   props.defaultNotice    a new date's notice (config, D18)
 * @param {string}   props.today            'YYYY-MM-DD', house clock
 * @param {Function} props.onCreate(fields)
 * @param {Function} props.onChange(fields) a change to an existing date
 * @param {Function} [props.onMyNotice(n)]  a recipient's own notice (async)
 * @param {Function} [props.onShare]        owner, existing date: open sharing
 * @param {Function} props.onClose
 */
export default function DateSheet({ open, entry, isOwner, myNotice, defaultNotice, today,
                                    onCreate, onChange, onMyNotice, onShare, onClose }) {
    const { t } = useT();
    const [D_, setD]          = useState(() => _draftOf(entry, today, defaultNotice));
    const [endsOpen,  setEndsOpen]  = useState(false);
    const [mine, setMine]     = useState(myNotice ?? null);
    const [noticeOpen, setNoticeOpen] = useState(false);
    const [error, setError]   = useState(null);

    // A fresh draft each time the sheet opens on a date; `start` is what it
    // opened with, so the guard can tell a change from none.
    const start = useRef({ D_: null, mine: null });
    useEffect(() => {
        if (!open) return;
        const fresh = _draftOf(entry, today, defaultNotice);
        start.current = { D_: fresh, mine: myNotice ?? null };
        setD(fresh); setMine(myNotice ?? null); setError(null);
    }, [open, entry?.entry_id]); // eslint-disable-line react-hooks/exhaustive-deps

    // Nothing is kept until Save; leaving with changes asks first. The guard is
    // the sheet's own (a local ref): ✕ and a tap outside both go through it.
    const guardRef = useRef(null);
    const isDirty  = open && (JSON.stringify(D_) !== JSON.stringify(start.current.D_) || mine !== start.current.mine);
    const { dirtyModal, saved } = useDirtyNavGuard({
        navGuardRef: guardRef, open, active: true, isDirty, onClose,
        bodyKey: 'dates.discard_body', closeOnSave: true,
    });
    function requestClose() {
        if (guardRef.current && !guardRef.current()) return;   // holding: the discard prompt is up
        onClose();
    }

    const set = patch => setD(prev => ({ ...prev, ...patch }));
    const recipient = !!entry && !isOwner;

    const fields  = _fields(D_);
    const problem = !D_.all_day && !D_.start_time ? 'dates.problem.no_time' : dateProblem(fields);

    // The end time is edited directly, like Time; the pick list on the right
    // only fills it in from a length, and says the length whatever set it.
    const length    = D_.start_time && D_.end_time ? _minutesBetween(D_.start_time, D_.end_time) : null;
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
            if (!entry) onCreate(fields);
            else {
                onChange(fields);
                if (recipient && mine !== (myNotice ?? null)) await onMyNotice?.(mine);
            }
            saved();   // no toast: closes and clears the guard
        } catch (e) {
            setError(e?.message || t('common.save_failed'));
        }
    }

    // A recipient's Notice row shows their own notice, falling back to the
    // creator's (which is what applies until they choose).
    const noticeShown = recipient ? (mine ?? entry?.notice_days) : D_.notice_days;

    return (
        <>
        <Sheet open={open} title={entry ? t('dates.edit_title') : t('dates.new_title')} onClose={requestClose}
               showCancel={false}
               headerActions={<>
                   <button className="btn btn-icon" title={t('common.cancel')} onClick={requestClose}><CancelIcon /></button>
                   <button className="btn btn-icon" title={t('common.done')} onClick={finish}
                           disabled={!!problem || (!!entry && !isDirty)}><CheckIcon /></button>
               </>}>
            <div className="col gap-md pt-sm px-lg pb-md">
                <input type="text" value={D_.title} placeholder={t('dates.name_placeholder')}
                       autoFocus={!entry} onChange={e => set({ title: e.target.value })} />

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

                <div className="row pointer" onClick={() => setNoticeOpen(true)}>
                    <span className="dim font-sm">{recipient ? t('dates.my_notice') : t('dates.notice')}</span>
                    <span className="row gap-sm ml-auto">
                        <span className="dim font-sm">{noticeText(noticeShown, t)}</span>
                        <span className="dim">›</span>
                    </span>
                </div>

                <label className="row pointer">
                    <span className="dim font-sm">{t('dates.repeats_yearly')}</span>
                    <span className="toggle-switch ml-auto">
                        <input type="checkbox" checked={!!D_.repeats_yearly}
                               onChange={e => set({ repeats_yearly: e.target.checked ? 1 : 0 })} />
                        <span className="toggle-slider" />
                    </span>
                </label>

                <AutoTextarea value={D_.body} placeholder={t('dates.details_placeholder')}
                              onChange={e => set({ body: e.target.value })} />

                {entry && isOwner && onShare && (
                    <div className="row pointer" onClick={onShare}>
                        <span className="dim font-sm">{t('notes.share')}</span>
                        <span className="dim ml-auto">›</span>
                    </div>
                )}

                {error && <p className="status-error">{error}</p>}
                {/* Save stays off while the date is not one that can be kept; this says why. */}
                {problem && D_.start_date && <span className="dim font-sm">{t(problem)}</span>}
            </div>
        </Sheet>
        <Sheet open={endsOpen} title={t('dates.ends')}
               options={[
                   { value: _NO_END, label: t('dates.ends_none') },
                   ..._LENGTHS.map(min => ({ value: min, label: lengthText(min, t) })),
               ]}
               value={endsValue}
               onSelect={pickEnds}
               onClose={() => setEndsOpen(false)} />
        <Sheet open={noticeOpen} title={recipient ? t('dates.my_notice') : t('dates.notice')}
               options={NOTICE_DAYS.map(n => ({ value: n, label: noticeText(n, t) }))}
               value={noticeShown}
               onSelect={n => { if (recipient) setMine(n); else set({ notice_days: n }); setNoticeOpen(false); }}
               onClose={() => setNoticeOpen(false)} />
        {dirtyModal}
        </>
    );
}
