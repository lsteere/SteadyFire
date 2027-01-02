// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetItemDue.jsx — a to-do item's due date
// ============================================================================
// Opened from an item's ⋮ menu or the "Due …" line under it
// (cards/cardNote.jsx), on the Organizer page and on Home. Laid out like the
// reminder sheet: the day with All day beside it, a time when it is not all
// day, and Show on Coming Up. Header ✕ and Save, as the reminder sheet's:
// nothing is kept until Save, and ✕ leaves without asking.
//
// ★ The time is a DEADLINE ("due by 3:00 PM"), so there is no end time and a
//   due item never overlaps a reminder (utils/dates.js).
// ★ Remove due date takes the item off the Calendar and Coming Up at once,
//   and is offered only while it has one.
// ★ It can REPEAT (design/Dates_Design.md §24.4): checked off, it moves to its
//   next due date. Skip this time moves it on without its being done. A new day
//   on one that repeats asks whether the rest move too — putting the trash off
//   to Wednesday this week is not moving it to Wednesdays.
// ============================================================================

import { useState, useEffect } from 'react';
import { useT } from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { useOrganizer } from '../context/OrganizerContext.jsx';
import { parseYmd, isClock, defaultNoticeDays, repeatFields, repeatMoved, repeatStart, repeatProblem,
         noticeForRepeat, nextDueDate } from '../../../shared/DateRules.js';
import { NO_DUE, SCOPE } from '../utils/organizer.js';
import { formatWallDate, houseToday } from '../utils/display.js';
import Sheet from './sheet.jsx';
import NoticePicker from './pickerNotice.jsx';
import RepeatPicker from './pickerRepeat.jsx';
import ScopeSheet from './sheetScope.jsx';
import SnoozedRow from './rowSnoozed.jsx';
import { CancelIcon, SaveIcon } from '../utils/Icons.jsx';

function _draftOf(item, today, defaultNotice) {
    return {
        due_date:    item?.due_date ?? today,
        all_day:     !item?.due_time,
        due_time:    item?.due_time ?? '',
        notice_days: item?.notice_days ?? defaultNoticeDays(defaultNotice),
        notice_chosen: item?.notice_days != null && repeatFields(item).repeat_unit != null,
        // The repeat, and the day it was set on: a day picked after that moves it.
        repeat:      { ...repeatFields(item), repeat_from: item?.repeat_from ?? null },
        repeat_day:  item?.repeat_start ?? item?.due_date ?? today,
    };
}

/**
 * @param {object}   [props.target]   { entry_id, item_id }: the item whose due date this is; null is closed
 * @param {Function} props.snoozeOf   what keeps it off Coming Up now (hooks/useSnoozeOf.js)
 * @param {Function} props.onClose
 */
export default function ItemDueSheet({ target, snoozeOf, onClose }) {
    const { t } = useT();
    const { settings } = useUser();
    const { todos, patchItem } = useOrganizer();
    // Read live, so the sheet shows the item as it stands.
    const item = target
        ? todos.find(c => c.entry_id === target.entry_id)?.items?.find(it => it.item_id === target.item_id) ?? null
        : null;
    const open          = item != null;
    const today         = houseToday(settings);
    const defaultNotice = settings?.default_notice_days;
    const { snooze, onShowNow } = snoozeOf(item?.item_id);
    const onSave = fields => patchItem(target.entry_id, target.item_id, fields);
    const [D_, setD]        = useState(() => _draftOf(item, today, defaultNotice));
    const [start, setStart] = useState(null);
    useEffect(() => {
        if (!open) return;
        const fresh = _draftOf(item, today, defaultNotice);
        setD(fresh); setStart(fresh);
    }, [open, item?.item_id]); // eslint-disable-line react-hooks/exhaustive-deps

    const set = patch => setD(prev => ({ ...prev, ...patch }));
    // The day moved on one that repeats by its due date, the repeat left alone:
    // is it this one, or this and later ones?
    const [asking, setAsking] = useState(false);
    const repeats   = D_.repeat.repeat_unit != null;
    const byDone    = D_.repeat.repeat_from === 'done';
    const wasSame   = JSON.stringify(D_.repeat) === JSON.stringify(start?.repeat);
    const dayMoved  = D_.due_date !== start?.due_date;
    const mustAsk   = !!item?.due_date && repeats && !byDone && wasSame && dayMoved;
    const kept      = !!item?.due_date && wasSame && !dayMoved;     // neither the day nor the repeat changed
    const Moved_    = { ...repeatMoved(D_.repeat, wasSame ? start?.due_date : D_.repeat_day, D_.due_date),
                        repeat_from: D_.repeat.repeat_from };
    const firstDay  = byDone || kept ? D_.due_date : repeatStart(Moved_, D_.due_date);
    const notice    = D_.notice_chosen ? D_.notice_days : noticeForRepeat(Moved_, D_.notice_days);
    const problem   = repeatProblem(Moved_, firstDay);
    const skipTo    = item?.due_date ? nextDueDate(item, today, true) : null;

    const ready = !!parseYmd(D_.due_date) && (D_.all_day || isClock(D_.due_time)) && !problem;
    const dirty = !item?.due_date || JSON.stringify(D_) !== JSON.stringify(start);

    function save(scope) {
        if (mustAsk && !scope) { setAsking(true); return; }
        setAsking(false);
        // For this one alone the repeat, and the day it counts from, stay put.
        const alone = scope === SCOPE.ONE || kept;
        onSave({
            due_date:     alone ? D_.due_date : firstDay,
            due_time:     D_.all_day ? null : D_.due_time,
            notice_days:  Number(notice),
            ...(alone ? D_.repeat : Moved_),
            repeat_start: !repeats ? null : alone ? (item.repeat_start ?? item.due_date) : firstDay,
            last_done_on: repeats ? (item?.last_done_on ?? null) : null,
        });
        onClose();
    }

    return (<>
        <Sheet open={open} title={t('notes.due')} onClose={onClose} showCancel={false}
               headerActions={<>
                   <button className="btn btn-icon" title={t('common.cancel')} onClick={onClose}><CancelIcon /></button>
                   <button className="btn btn-icon" title={t('common.save')} onClick={() => save()}
                           disabled={!ready || !dirty}><SaveIcon /></button>
               </>}>
            <div className="col gap-md pt-sm px-lg pb-md">
                <span className="dim">{item?.text || t('notes.todo_placeholder')}</span>

                <div className="field">
                    <span className="dim font-sm">{t('dates.day')}</span>
                    {/* The day, with All day beside it at the right. */}
                    <div className="row wrap">
                        <input type="date" value={D_.due_date} onChange={e => set({ due_date: e.target.value })} />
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

                {!D_.all_day && (
                    <label className="field">
                        <span className="dim font-sm">{t('notes.due_by')}</span>
                        <input type="time" value={D_.due_time} onChange={e => set({ due_time: e.target.value })} />
                    </label>
                )}

                <RepeatPicker value={Moved_} todo today={today}
                              day={D_.due_date} ruleDay={kept ? D_.repeat_day : D_.due_date}
                              onChange={v => { if (v) set({ repeat: v, repeat_day: D_.due_date }); }} />
                {firstDay !== D_.due_date && (
                    <span className="dim font-sm">{t('dates.repeat_starts', { when: formatWallDate(firstDay, today) })}</span>
                )}
                {problem && <span className="dim font-sm">{t(problem)}</span>}
                <NoticePicker label={t('dates.notice')} value={notice}
                              onChange={n => set({ notice_days: n, notice_chosen: true })} />
                <SnoozedRow snooze={snooze} today={today} onShowNow={onShowNow} />

                {skipTo && (
                    <button type="button" className="btn" onClick={() => { onSave({ due_date: skipTo }); onClose(); }}>
                        {t('notes.skip_to', { when: formatWallDate(skipTo, today) })}
                    </button>
                )}
                {item?.due_date && (
                    <button type="button" className="btn" onClick={() => { onSave({ ...NO_DUE }); onClose(); }}>
                        {t('notes.due_remove')}
                    </button>
                )}
            </div>
        </Sheet>
        <ScopeSheet title={t('dates.scope_change')} scopes={asking ? [SCOPE.ONE, SCOPE.LATER] : null}
                    onPick={save} onClose={() => setAsking(false)} />
    </>);
}
