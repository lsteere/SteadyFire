// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _programGrid.jsx
// ============================================================================
// The "program" presentation of a schedule watch: a list of Time → Run rows.
// Each row is one schedule SOURCE — it fires on a clock moment (fixed time /
// sunrise / sunset ± offset, optionally limited to certain days) and runs its
// OWN routine/alert list (the per-source run that overrides the watch default).
// The thermostat driver: row reads "6:00 → Morning (68°)" because that routine
// sets the setpoint.
//
// A named reusable Schedule is deliberately NOT a firing option here: a Schedule
// is a window/predicate (a blocker), used only to GATE a device-change watch, not
// to drive one. The program fires on explicit moments instead.
//
// Row shape (client):
//   { _key, spec:{type,time|offset_minutes}, days:bitmask, run:[linkedAction] }
//
// Reuses TimeSpecField + DayChips (_timeSpec) and RoutineList (one per row,
// scoped by a unique dragKey).
// ============================================================================

import { useState } from 'react';
import { TimeSpecField, DayChips, specLabel, specValid, DAY_LABELS } from './_timeSpec.jsx';
import RoutineList    from './_routineList.jsx';
import SwipeRow  from './_swipeRow.jsx';
import { AddIcon }    from '../utils/Icons.jsx';
import { useUser }    from '../context/UserContext.js';
import { useT }       from '../context/I18nContext.jsx';

// time_spec.days is an array of weekday numbers (0=Sun … 6=Sat, matching
// Date.getDay()); the chips use a bitmask (bit i = 1<<i). 0 / all-7 = every day.
export function maskToDays(mask) {
    const out = [];
    for (let i = 0; i < 7; i++) if (mask & (1 << i)) out.push(i);
    return out;
}
export function daysToMask(arr) {
    return (arr || []).reduce((m, i) => m | (1 << i), 0);
}

let _seq = 0;
export function newProgramRow() {
    return { _key: `pr-${++_seq}`, spec: { type: 'fixed', time: '' }, days: 0, run: [] };
}

// Whether a row is complete enough to fire (a resolvable time + at least one run).
export function programRowValid(row) {
    return specValid(row.spec) && (row.run?.length ?? 0) > 0;
}

export default function ProgramGrid({
    rows, onChange, active,
    routines = [], alerts = [],
    onCreateRoutine, onCreateAlert, newRoutineId, newAlertId, onConsumeNewRoutine, onConsumeNewAlert,
    // One-tap quick actions for the program's target service (see RoutineList).
    quickActions = [], onQuickAction,
}) {
    const { t } = useT();
    const { settings } = useUser();
    const [expandedKey, setExpandedKey] = useState(null);

    function patchRow(key, patch) {
        onChange(rows.map(r => r._key === key ? { ...r, ...patch } : r));
    }
    function addRow() {
        const row = newProgramRow();
        onChange([...rows, row]);
        setExpandedKey(row._key);
    }
    function deleteRow(key) {
        onChange(rows.filter(r => r._key !== key));
        if (expandedKey === key) setExpandedKey(null);
    }

    function timeSummary(row) {
        return specValid(row.spec) ? specLabel(row.spec, settings, t) : t('program.pick_time');
    }
    function runSummary(row) {
        if (!row.run?.length) return t('program.no_run');
        return row.run.map(a => a.name || '?').join(', ');
    }
    function daysSummary(mask) {
        if (!mask || mask === 0x7F) return t('program.every_day');
        return maskToDays(mask).map(i => t(DAY_LABELS[i])).join(', ');
    }

    return (
        <div className="separator-line">
            <div className="section-header">
                <div className="name font-lg dim">
                    {t('program.label')}
                    <button className="btn btn-icon btn-icon--small ml-sm" title={t('program.add_time')}
                        onClick={addRow}><AddIcon /></button>
                </div>
            </div>

            {rows.length === 0 && <p className="detail-empty">{t('program.empty')}</p>}

            {rows.map((row) => {
                const open = expandedKey === row._key;
                return (
                    <div key={row._key}>
                        <SwipeRow className="item-row item-row--compact" onDelete={() => deleteRow(row._key)}>
                            <div className="item-header">
                                <span className="font-md flex-1 pointer"
                                    onClick={() => setExpandedKey(open ? null : row._key)}>
                                    <span className="fw-semibold text-accent">{timeSummary(row)}</span>
                                    {' → '}{runSummary(row)}
                                    {daysSummary(row.days) && <span className="font-sm dim"> · {daysSummary(row.days)}</span>}
                                </span>
                            </div>
                        </SwipeRow>

                        <div className={`drawer--inline${open ? ' open' : ''}`}>
                            <div className="drawer-body">
                                {open && (
                                    <div className="editor-form">
                                        {/* When this row fires: a clock moment (time / sunrise / sunset) */}
                                        <div className="field">
                                            <label className="dim">{t('program.fires_at')}</label>
                                            <TimeSpecField value={row.spec} onChange={spec => patchRow(row._key, { spec })} settings={settings} />
                                        </div>

                                        <div className="field">
                                            <label className="dim">{t('program.on_days')}</label>
                                            <DayChips value={row.days}
                                                onToggle={bit => patchRow(row._key, { days: row.days ^ bit })} />
                                            <p className="font-sm dim mt-xs">{t('program.days_hint')}</p>
                                        </div>

                                        {/* This row's own Run (per-source override of the watch default) */}
                                        <RoutineList
                                            routines={routines}
                                            alerts={alerts}
                                            linked={row.run}
                                            label={t('program.run')}
                                            dragKey={row._key}
                                            onChange={run => patchRow(row._key, { run })}
                                            active={active}
                                            onCreateRoutine={onCreateRoutine}
                                            onCreateAlert={onCreateAlert}
                                            newRoutineId={newRoutineId}
                                            newAlertId={newAlertId}
                                            onConsumeNewRoutine={onConsumeNewRoutine}
                                            onConsumeNewAlert={onConsumeNewAlert}
                                            quickActions={quickActions}
                                            onQuickAction={onQuickAction}
                                        />
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
