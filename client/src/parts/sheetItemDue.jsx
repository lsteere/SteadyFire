// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetItemDue.jsx — a to-do item's due date
// ============================================================================
// Opened from the calendar button beside an item's Save while it is edited, or
// from the "Due …" line under it (cards/cardNote.jsx). Laid out like the
// reminder sheet: the day with All day beside it, a time when it is not all
// day, and Show on Coming Up. Header ✕ and Save, as the reminder sheet's:
// nothing is kept until Save, and ✕ leaves without asking.
//
// ★ The time is a DEADLINE ("due by 3:00 PM"), so there is no end time and a
//   due item never overlaps a reminder (utils/dates.js).
// ★ Remove due date takes the item off the Calendar and Coming Up at once,
//   and is offered only while it has one.
// ============================================================================

import { useState, useEffect } from 'react';
import { useT } from '../context/I18nContext.jsx';
import { parseYmd, isClock, defaultNoticeDays } from '../../../shared/DateRules.js';
import Sheet from './sheet.jsx';
import NoticePicker from './pickerNotice.jsx';
import SnoozedRow from './rowSnoozed.jsx';
import { CancelIcon, SaveIcon } from '../utils/Icons.jsx';

function _draftOf(item, today, defaultNotice) {
    return {
        due_date:    item?.due_date ?? today,
        all_day:     !item?.due_time,
        due_time:    item?.due_time ?? '',
        notice_days: item?.notice_days ?? defaultNoticeDays(defaultNotice),
    };
}

/**
 * @param {boolean}  props.open
 * @param {object}   [props.item]         the item whose due date this is
 * @param {number}   props.defaultNotice  a new due date's notice (config, as a reminder's)
 * @param {string}   props.today          'YYYY-MM-DD', house clock
 * @param {object}   [props.snooze]       what keeps it off Coming Up now (utils/dates.js activeSnooze)
 * @param {Function} [props.onShowNow]    put it back on Coming Up now
 * @param {Function} props.onSave({ due_date, due_time, notice_days })
 * @param {Function} props.onRemove       clear the due date
 * @param {Function} props.onClose
 */
export default function ItemDueSheet({ open, item, defaultNotice, today, snooze, onShowNow, onSave, onRemove, onClose }) {
    const { t } = useT();
    const [D_, setD]        = useState(() => _draftOf(item, today, defaultNotice));
    const [start, setStart] = useState(null);
    useEffect(() => {
        if (!open) return;
        const fresh = _draftOf(item, today, defaultNotice);
        setD(fresh); setStart(fresh);
    }, [open, item?.item_id]); // eslint-disable-line react-hooks/exhaustive-deps

    const set = patch => setD(prev => ({ ...prev, ...patch }));
    const ready = !!parseYmd(D_.due_date) && (D_.all_day || isClock(D_.due_time));
    const dirty = !item?.due_date || JSON.stringify(D_) !== JSON.stringify(start);

    function save() {
        onSave({
            due_date:    D_.due_date,
            due_time:    D_.all_day ? null : D_.due_time,
            notice_days: Number(D_.notice_days),
        });
        onClose();
    }

    return (
        <Sheet open={open} title={t('notes.due')} onClose={onClose} showCancel={false}
               headerActions={<>
                   <button className="btn btn-icon" title={t('common.cancel')} onClick={onClose}><CancelIcon /></button>
                   <button className="btn btn-icon" title={t('common.save')} onClick={save}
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

                <NoticePicker label={t('dates.notice')} value={D_.notice_days}
                              onChange={n => set({ notice_days: n })} />
                <SnoozedRow snooze={snooze} today={today} onShowNow={onShowNow} />

                {item?.due_date && (
                    <button type="button" className="btn" onClick={() => { onRemove(); onClose(); }}>
                        {t('notes.due_remove')}
                    </button>
                )}
            </div>
        </Sheet>
    );
}
