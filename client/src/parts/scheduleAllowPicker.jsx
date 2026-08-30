// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _scheduleAllowPicker.jsx
// ============================================================================
// Reusable picker for attaching one or more reusable Schedules (by
// schedule_allow_cid) to anything — watch modifiers, notes, etc. Self-contained:
// fetches the schedule list, renders a sheet-trigger + multi-select BottomSheet,
// and handles the "＋ New schedule…" round-trip (push the editor, auto-select
// the schedule on return) when the host wires the create callbacks.
//
// Props:
//   value                 array of selected schedule_allow_cids
//   onChange(cids)        selection changed
//   send                  command sender
//   active                truthy when this surface is on top (drives reload +
//                         the new-schedule return detection)
//   label, placeholder    display text
//   onCreateSchedule, newScheduleId, onConsumeNewSchedule
//                         optional "＋ New schedule…" flow (mirrors the mode picker)
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import BottomSheet, { newItemOption } from './bottomSheet.jsx';
import SwipeRow from './swipeRow.jsx';
import { AddIcon, EditIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

const ADD_SCHEDULE = '__add_schedule__';

export default function ScheduleAllowPicker({
    value = [],
    onChange,
    send,
    active,
    single = false,
    label,         // defaults to t('schedallowpicker.default_label') below
    placeholder,   // defaults to t('schedallowpicker.any_time') below
    onCreateSchedule, newScheduleId, onConsumeNewSchedule,
    // Tapping a listed schedule opens its own editor — the same stance as a mode
    // row in the watch editor and a Run row opening its routine. Receives the
    // whole schedule, which this component already holds: SCHEDULE_ALLOW_GET_ALL
    // returns each row with its segments, so what is handed over is complete
    // enough for the editor to open on and save from.
    onOpenSchedule,
}) {
    const { t } = useT();
    label       = label ?? t('schedallowpicker.default_label');
    placeholder = placeholder ?? t('schedallowpicker.any_time');
    const [scheduleAllows, setScheduleAllows] = useState([]);
    const [sheetOpen, setSheetOpen] = useState(false);
    const [awaiting,  setAwaiting]  = useState(false);
    const baselineRef = useRef(null);

    async function load() {
        try {
            const res = await send(COMMANDS.SCHEDULE_ALLOW_GET_ALL);
            setScheduleAllows(res.schedule_allows || []);
        } catch { /* leave list empty */ }
    }

    // Load on mount and whenever this surface returns to the top (e.g. back
    // from the schedule editor), so a freshly created schedule shows up.
    useEffect(() => { if (active !== false) load(); }, [active]); // eslint-disable-line

    // Auto-select a schedule created via "＋ New schedule…" on return.
    useEffect(() => {
        if (!awaiting || active === false) return;
        if (newScheduleId != null && newScheduleId !== baselineRef.current) {
            onChange(single ? [newScheduleId]
                            : (value.includes(newScheduleId) ? value : [...value, newScheduleId]));
            onConsumeNewSchedule?.();
        }
        setAwaiting(false);
    }, [awaiting, active, newScheduleId]); // eslint-disable-line

    function handlePick(v) {
        if (v === ADD_SCHEDULE) {
            baselineRef.current = newScheduleId ?? null;
            setAwaiting(true);
            setSheetOpen(false);
            onCreateSchedule?.();
            return;
        }
        if (single) {
            onChange([v]);
            setSheetOpen(false);
            return;
        }
        onChange(value.includes(v) ? value.filter(c => c !== v) : [...value, v]);
    }

    const scheduleOf = cid => scheduleAllows.find(s => s.schedule_allow_cid === cid);

    const options = [
        ...scheduleAllows.map(s => ({ value: s.schedule_allow_cid, label: s.name })),
        ...newItemOption(ADD_SCHEDULE, t('noun.schedule'), !!onCreateSchedule),
    ];

    // ＋-button header + removable row list, matching the mode modifier. A
    // single picker shows at most one row; multi shows the full selected set.
    return (
        <div className="separator-line">
            <div className="section-header">
                <div className="name font-lg dim">
                    {label}
                    {/* Once a (single) schedule is applied, ＋ "add" reads wrong —
                        tapping swaps it, so show a change/edit affordance instead. */}
                    <button className="btn btn-icon btn-icon--small"
                        title={single && value.length > 0 ? t('common.change') : t('common.add')}
                        onClick={() => setSheetOpen(true)}>
                        {single && value.length > 0 ? <EditIcon/> : <AddIcon/>}
                    </button>
                </div>
            </div>

            {value.length === 0 && (
                <p className="detail-empty">{placeholder}</p>
            )}
            {value.map(cid => {
                const schedule = scheduleOf(cid);
                const canOpen  = !!schedule && !!onOpenSchedule;
                return (
                    <div key={cid}>
                        <SwipeRow className="item-row item-row--compact" onDelete={() => onChange(value.filter(c => c !== cid))}>
                            <div className="item-header">
                                {/* A schedule known only by cid — deleted, or the
                                    list not loaded yet — has nothing to open, so it
                                    stays inert rather than offering a dead tap. */}
                                <span className={`font-md${canOpen ? ' pointer' : ''}`}
                                    onClick={canOpen ? () => onOpenSchedule(schedule) : undefined}>
                                    {schedule?.name ?? cid}
                                </span>
                            </div>
                        </SwipeRow>
                    </div>
                );
            })}

            {single
                ? <BottomSheet open={sheetOpen} title={label} options={options}
                    value={value[0] ?? ''} onSelect={handlePick} onClose={() => setSheetOpen(false)} />
                : <BottomSheet open={sheetOpen} title={label} options={options} multiSelect
                    values={value} onSelect={handlePick} onClose={() => setSheetOpen(false)} />}
        </div>
    );
}
