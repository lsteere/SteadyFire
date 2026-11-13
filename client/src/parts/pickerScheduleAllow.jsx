// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pickerScheduleAllow.jsx
// ============================================================================
// Reusable picker for attaching one or more reusable Schedules (by
// schedule_allow_cid) to anything — watch modifiers, notes, etc. Self-contained:
// fetches the schedule list, renders a sheet-trigger + multi-select Sheet,
// and handles the "＋ New schedule…" round-trip (push the editor, auto-select
// the schedule on return) when the host wires the create callbacks.
//
// Props:
//   value                 the selected schedules — bare cids, or `{ cid, enabled }`
//                         rows where the host stores a per-attachment switch
//   onChange(entries)     selection changed; entries come back in the shape
//                         `parkable` asks for
//   parkable              rows gain slide-to-disable, and `onChange` emits rows
//                         instead of cids. Opt-in because only ONE of this
//                         component's two hosts has somewhere to put the flag:
//                         `watch_mod` has an `enabled` column, `routine_mod`
//                         deliberately does not — a hand-run is a routine's park
//                         switch, so a second one there would be a switch with
//                         nothing to store it and nothing to throw it.
//   send                  command sender
//   active                truthy when this surface is on top (drives reload +
//                         the new-schedule return detection)
//   label, placeholder    display text
//   onCreateSchedule, newScheduleId, onConsumeNewSchedule
//                         optional "＋ New schedule…" flow (mirrors the mode picker)
//
// ★ PARKED ≠ REMOVED, and the difference is the whole point of the switch.
// Removing the last Allow row and parking it produce the same firing behaviour —
// the constraint is suspended and the watch fires unconstrained (see
// Watch.readMods) — but a parked row is still on screen, still reversible, and
// still counted by the System Monitor's Disabled inventory. Delete is how you
// mean it permanently; park is how you mean it this week.
// ============================================================================

import { useState, useEffect, useRef, useMemo } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import Sheet, { newItemOption } from './sheet.jsx';
import SwipeRow from './rowSwipe.jsx';
import { AddIcon, EditIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { enabledFlag, isEnabled } from '../../../shared/Utils.js';

const ADD_SCHEDULE = '__add_schedule__';

export default function ScheduleAllowPicker({
    value = [],
    onChange,
    send,
    active,
    single = false,
    parkable = false,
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
    const { fromCid } = useLabel();
    label       = label ?? t('schedallowpicker.default_label');
    placeholder = placeholder ?? t('schedallowpicker.any_time');
    const [scheduleAllows, setScheduleAllows] = useState([]);
    const [sheetOpen, setSheetOpen] = useState(false);
    const [awaiting,  setAwaiting]  = useState(false);
    const baselineRef = useRef(null);

    // One normalized shape INSIDE, whatever the host holds outside: a row per
    // selected schedule, each carrying its own switch. Held as rows rather than
    // as a cid list plus a set of parked cids, because two collections
    // describing one set is how they drift — the same call the mode modifier
    // made one level up.
    const rows = useMemo(() => (value ?? []).map(v => (
        typeof v === 'string' ? { cid: v, enabled: 1 }
                              : { cid: v.cid, enabled: enabledFlag(v.enabled) }
    )), [value]);
    // Membership only — for the sheet and the header affordance, neither of
    // which cares whether a member is currently in force.
    const cids = rows.map(r => r.cid);

    // Hand the selection back in the shape the host asked for. A host with
    // nowhere to store a switch never sees one.
    const emit = next => onChange(parkable ? next : next.map(r => r.cid));
    const setRowEnabled = (cid, on) =>
        emit(rows.map(r => r.cid === cid ? { ...r, enabled: enabledFlag(on) } : r));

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
            const fresh = { cid: newScheduleId, enabled: 1 };
            emit(single ? [fresh]
                        : (cids.includes(newScheduleId) ? rows : [...rows, fresh]));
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
            // Swapping the schedule replaces the row, switch and all: the new
            // one was just chosen, so it starts in force.
            emit([{ cid: v, enabled: 1 }]);
            setSheetOpen(false);
            return;
        }
        emit(cids.includes(v) ? rows.filter(r => r.cid !== v)
                              : [...rows, { cid: v, enabled: 1 }]);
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
                        title={single && rows.length > 0 ? t('common.change') : t('common.add')}
                        onClick={() => setSheetOpen(true)}>
                        {single && rows.length > 0 ? <EditIcon/> : <AddIcon/>}
                    </button>
                </div>
            </div>

            {rows.length === 0 && (
                <p className="detail-empty">{placeholder}</p>
            )}
            {/* Every row parked = no schedule gates this record, so it fires at
                any hour. Said in words because the rows are still on screen and
                would otherwise read as a live restriction — the same note the
                mode modifier carries, for the same reason. */}
            {parkable && rows.length > 0 && rows.every(r => !isEnabled(r.enabled)) && (
                <p className="detail-empty">{t('schedallowpicker.all_held')}</p>
            )}
            {rows.map(({ cid, enabled: rowOn }) => {
                const schedule = scheduleOf(cid);
                const canOpen  = !!schedule && !!onOpenSchedule;
                return (
                    <div key={cid}>
                        <SwipeRow className="item-row item-row--compact"
                            onDelete={() => emit(rows.filter(r => r.cid !== cid))}
                            undoLabel="common.removing"
                            onDisable={parkable && rowOn !== 0 ? () => setRowEnabled(cid, false) : undefined}
                            onEnable={parkable && rowOn === 0 ? () => setRowEnabled(cid, true)  : undefined}
                            open={parkable && rowOn === 0}>
                            <div className="item-header">
                                {/* A schedule known only by cid — deleted, or the
                                    list not loaded yet — has nothing to open, so it
                                    stays inert rather than offering a dead tap. */}
                                <span className={`font-md${canOpen ? ' pointer' : ''}`}
                                    onClick={canOpen ? () => onOpenSchedule(schedule) : undefined}>
                                    {schedule?.name ?? fromCid(cid).qualified}
                                </span>
                            </div>
                        </SwipeRow>
                    </div>
                );
            })}

            {single
                ? <Sheet open={sheetOpen} title={label} options={options}
                    value={cids[0] ?? ''} onSelect={handlePick} onClose={() => setSheetOpen(false)} />
                : <Sheet open={sheetOpen} title={label} options={options} multiSelect
                    values={cids} onSelect={handlePick} onClose={() => setSheetOpen(false)} />}
        </div>
    );
}
