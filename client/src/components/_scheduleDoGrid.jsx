// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _scheduleDoGrid.jsx
// ============================================================================
// The editing surface for a Schedule of the DO kind — "make something happen at
// a time", the Schedule Manager's "Do" header. A Do schedule is not its own
// record: it is a watch whose sources all fire on the clock, so this grid is
// rendered inside pageWatchEdit and the rows are that watch's sources.
//
// Each row is one time-frame, with the routines/alerts it runs nested beneath
// it: it fires on a clock moment (fixed time / sunrise / sunset ± offset,
// optionally limited to certain days) and runs its OWN routine/alert list (the
// per-source run that overrides the watch default). The thermostat driver: the
// row reads "6:00 · every day" with "↳ Morning (68°)" under it, because that
// routine sets the setpoint.
//
// An ALLOW schedule is deliberately NOT a firing option here: it is a window
// (a gate on a device-change watch), never a driver. A Do fires on explicit
// moments instead.
//
// This file is the CONTROL. What a row IS — its shape, its identity, its order,
// its validity, its dirty signature and its wire translation — lives in
// _scheduleDoRow.js, so it can be tested without a DOM. Import the rule from
// there, never restate it here.
//
// Reuses TimeSpecField + DayChips + HOLIDAY_RULES (_timeSpec) and RoutineList
// (one per row, scoped by a unique dragKey).
// ============================================================================

import { useState, useMemo } from 'react';
import { TimeSpecField, DayChips } from './_timeSpec.jsx';
import { specLabel, specValid, DAY_LABELS, HOLIDAY_RULES, holidayRuleLabel } from './_timeSpec.js';
import RoutineList from './_routineList.jsx';
import { linkedName, itemKind } from './_routineLink.js';
import { newScheduleDoRow, sortScheduleDoRows, maskToDays } from './_scheduleDoRow.js';
import SwipeRow  from './_swipeRow.jsx';
import BottomSheet    from './_bottomSheet.jsx';
import { AddIcon, ActionIcon, AlertIcon, CornerDownRightIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useUser }    from '../context/UserContext.js';
import { useT }       from '../context/I18nContext.jsx';

// Sentinel for the "no special date — use weekdays" option in the picker.
const NO_SPECIAL = '__none__';

export default function ScheduleDoGrid({
    rows, onChange, active,
    holidayNames = [],
    routines = [], alerts = [],
    onCreateRoutine, onCreateAlert, newRoutineId, newAlertId, onConsumeNewRoutine, onConsumeNewAlert,
    // Tapping a run row — nested under a time-frame, or in a row's Run list —
    // opens what it points at in its editor. Receives the LINKED ITEM, so an
    // alert row opens the alert editor exactly as a routine row opens the
    // routine editor (see RoutineList's onOpenItem).
    onOpenItem,
    // One-tap quick actions for the Do schedule's target service (see RoutineList).
    quickActions = [], onQuickAction,
    // Forwarded to each row's RoutineList so a parameterized routine can be
    // answered per time-frame — the case this grid exists for.
    send,
}) {
    const { t } = useT();
    const { settings } = useUser();
    // Routine lookup for the collapsed rows' names — a linked routine's value
    // lives on the LINK, but whether it asks for one lives on the routine.
    const routineByCid = useMemo(
        () => new Map((routines || []).map(r => [r.routine_cid, r])), [routines]);
    const [expandedKey,    setExpandedKey]    = useState(null);
    const [ruleSheetFor,   setRuleSheetFor]   = useState(null);  // row key whose holiday-rule sheet is open
    const [specialSheetFor, setSpecialSheetFor] = useState(null); // row key whose special-date sheet is open

    function patchRow(key, patch) {
        onChange(rows.map(r => r._key === key ? { ...r, ...patch } : r));
    }
    function addRow() {
        const row = newScheduleDoRow();
        onChange([...rows, row]);
        setExpandedKey(row._key);
    }
    function deleteRow(key) {
        onChange(rows.filter(r => r._key !== key));
        if (expandedKey === key) setExpandedKey(null);
    }
    // Park (disable) / resume one time-frame. Buffered like every other edit
    // here — it rides the editor's Save and a Cancel discards it. Parking is the
    // reversible answer to "not this season": deleting the row throws away the
    // time, the day gate and the run list it took to build.
    function setRowEnabled(key, on) {
        patchRow(key, { enabled: on ? 1 : 0 });
    }

    function timeSummary(row) {
        return specValid(row.spec) ? specLabel(row.spec, settings, t) : t('scheddo.pick_time');
    }
    // What gates this row's days, for the collapsed summary. A special date
    // replaces the weekday set, so it is reported instead of it — never both.
    function daysSummary(row) {
        if (row.special_date?.name) {
            // Same "Name +2d" shorthand the Allow editor uses for its anchors.
            const off  = row.special_date.offset_days || 0;
            const tail = off === 0 ? '' : ` ${off > 0 ? '+' : '−'}${Math.abs(off)}d`;
            return `${row.special_date.name}${tail}`;
        }
        const mask = row.days;
        const base = (!mask || mask === 0x7F)
            ? t('scheddo.every_day')
            : maskToDays(mask).map(i => t(DAY_LABELS[i])).join(', ');
        const rule = row.holidays && row.holidays !== 'ignore'
            ? ` · ${holidayRuleLabel(row.holidays, t)}`
            : '';
        return base + rule;
    }

    const sheetRow    = key => rows.find(r => r._key === key) ?? null;
    const specialOpts = [
        { value: NO_SPECIAL, label: t('scheddo.special_none') },
        ...holidayNames.map(n => ({ value: n, label: n })),
    ];

    return (
        <div className="separator-line">
            <div className="section-header">
                <div className="name font-lg dim">
                    {t('scheddo.label')}
                    <button className="btn btn-icon btn-icon--small ml-sm" title={t('scheddo.add_time')}
                        onClick={addRow}><AddIcon /></button>
                </div>
            </div>

            {rows.length === 0 && <p className="detail-empty">{t('scheddo.empty')}</p>}

            {/* Sorted at the render so the list is time-ordered no matter which
                path changed a row (add, time edit, delete). */}
            {sortScheduleDoRows(rows).map((row) => {
                const open = expandedKey === row._key;
                return (
                    <div key={row._key}>
                        <SwipeRow className="item-row item-row--compact" onDelete={() => deleteRow(row._key)}
                            onDisable={row.enabled !== 0 ? () => setRowEnabled(row._key, false) : undefined}
                            onEnable={row.enabled === 0 ? () => setRowEnabled(row._key, true)  : undefined}
                            open={row.enabled === 0}>
                            <div className="item-header">
                                <span className="font-md flex-1 pointer"
                                    onClick={() => setExpandedKey(open ? null : row._key)}>
                                    <span className="fw-semibold text-accent">{timeSummary(row)}</span>
                                    {daysSummary(row) && <span className="font-sm dim"> · {daysSummary(row)}</span>}
                                </span>
                            </div>

                            {/* What this time-frame runs, nested BENEATH it with the
                                ↳ connector the Behaviors "Controls" lens uses, so the
                                run reads as a consequence of the time rather than as
                                a second thing on the same line. Inside the row, so the
                                divider falls below the whole cluster and the routines
                                read as tied to the time above them. Hidden while the
                                row is open — the drawer's Run list is the editable
                                copy, and both at once would list each routine twice. */}
                            {!open && (row.run?.length
                                ? row.run.map((a, i) => {
                                    // The name opens what it names — the routine editor for a
                                    // routine, the alert editor for an alert — since the
                                    // time-frame it hangs under is already open in front of
                                    // the user. Without an opener it falls back to expanding
                                    // the row.
                                    const isAlert = itemKind(a) === 'alert';
                                    const openIt  = onOpenItem
                                        ? () => onOpenItem(a)
                                        : () => setExpandedKey(row._key);
                                    return (
                                        <div key={a._key ?? `${row._key}-run-${i}`}
                                            className="row-inline pl-md pointer" onClick={openIt}>
                                            <CornerDownRightIcon size={ICON_SIZE_SM} className="shrink-0" />
                                            {isAlert
                                                ? <AlertIcon  size={ICON_SIZE_SM} className="shrink-0" />
                                                : <ActionIcon size={ICON_SIZE_SM} className="shrink-0" />}
                                            {/* A parked run is dimmed here: the collapsed row is the only
                                                place it shows while the drawer is shut, and listing it at
                                                full strength would read as something that still fires.
                                                Named through the run list's own rule, so a time-frame
                                                reads "Cool To ?=73" — the whole reason five time-frames
                                                can share one routine — and not five identical "?"s. */}
                                            <span className={`font-md grow ellipsis${a.enabled === 0 ? ' dim' : ''}`}>
                                                {linkedName(a, routineByCid.get(a.routine_cid), t)}</span>
                                        </div>
                                    );
                                })
                                : (
                                    <div className="row-inline pl-md pointer"
                                        onClick={() => setExpandedKey(row._key)}>
                                        <CornerDownRightIcon size={ICON_SIZE_SM} className="shrink-0" />
                                        <span className="font-md dim">{t('scheddo.no_run')}</span>
                                    </div>
                                ))}
                        </SwipeRow>

                        <div className={`drawer--inline${open ? ' open' : ''}`}>
                            <div className="drawer-body">
                                {open && (
                                    <div className="editor-form">
                                        {/* When this row fires: a clock moment (time / sunrise / sunset) */}
                                        <div className="field">
                                            <label className="dim">{t('scheddo.fires_at')}</label>
                                            <TimeSpecField value={row.spec} onChange={spec => patchRow(row._key, { spec })} settings={settings} />
                                        </div>

                                        {/* Which days it may land on. A special date anchors the
                                            row outright, so the weekday gate is hidden while one
                                            is set rather than sitting there doing nothing. */}
                                        {!row.special_date?.name && (
                                            <>
                                                <div className="field">
                                                    <label className="dim">{t('scheddo.on_days')}</label>
                                                    <DayChips value={row.days}
                                                        onToggle={bit => patchRow(row._key, { days: row.days ^ bit })} />
                                                    <p className="font-sm dim mt-xs">{t('scheddo.days_hint')}</p>
                                                </div>

                                                <div className="field">
                                                    <label className="dim">{t('timespec.holidays')}</label>
                                                    <button className="sheet-trigger" onClick={() => setRuleSheetFor(row._key)}>
                                                        <span>{holidayRuleLabel(row.holidays, t)}</span>
                                                        <span className="sheet-trigger-arrow">▾</span>
                                                    </button>
                                                </div>
                                            </>
                                        )}

                                        <div className="field">
                                            <label className="dim">{t('scheddo.special_date')}</label>
                                            <button className="sheet-trigger" onClick={() => setSpecialSheetFor(row._key)}>
                                                <span>{row.special_date?.name ?? t('scheddo.special_none')}</span>
                                                <span className="sheet-trigger-arrow">▾</span>
                                            </button>
                                            {row.special_date?.name && (
                                                <div className="row wrap mt-xs">
                                                    <input
                                                        className="name-edit" type="number" style={{ width: 90 }}
                                                        value={row.special_date.offset_days ?? 0}
                                                        onChange={e => patchRow(row._key, {
                                                            special_date: {
                                                                ...row.special_date,
                                                                offset_days: Number(e.target.value) || 0,
                                                            },
                                                        })}
                                                    />
                                                    <span className="font-sm dim">{t('scheddo.offset_hint')}</span>
                                                </div>
                                            )}
                                        </div>

                                        {/* This row's own Run (per-source override of the watch default).
                                            `holdable` because these are `action` rows exactly like the
                                            Watch editor's Run list, so one entry can be parked without
                                            parking the whole time-frame. */}
                                        <RoutineList
                                            routines={routines}
                                            alerts={alerts}
                                            linked={row.run}
                                            label={t('scheddo.run')}
                                            holdable
                                            dragKey={row._key}
                                            onChange={run => patchRow(row._key, { run })}
                                            active={active}
                                            onCreateRoutine={onCreateRoutine}
                                            onCreateAlert={onCreateAlert}
                                            onOpenItem={onOpenItem}
                                            newRoutineId={newRoutineId}
                                            newAlertId={newAlertId}
                                            onConsumeNewRoutine={onConsumeNewRoutine}
                                            onConsumeNewAlert={onConsumeNewAlert}
                                            quickActions={quickActions}
                                            onQuickAction={onQuickAction}
                                            send={send}
                                        />
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                );
            })}

            <BottomSheet
                open={ruleSheetFor !== null}
                title={t('timespec.holidays')}
                options={HOLIDAY_RULES.map(r => ({ value: r.value, label: t(r.labelKey) }))}
                value={sheetRow(ruleSheetFor)?.holidays ?? 'ignore'}
                onSelect={v => { patchRow(ruleSheetFor, { holidays: v }); setRuleSheetFor(null); }}
                onClose={() => setRuleSheetFor(null)}
            />

            <BottomSheet
                open={specialSheetFor !== null}
                title={t('scheddo.special_date')}
                options={specialOpts}
                value={sheetRow(specialSheetFor)?.special_date?.name ?? NO_SPECIAL}
                onSelect={v => {
                    patchRow(specialSheetFor, {
                        special_date: v === NO_SPECIAL
                            ? null
                            : { name: v, offset_days: sheetRow(specialSheetFor)?.special_date?.offset_days ?? 0 },
                    });
                    setSpecialSheetFor(null);
                }}
                onClose={() => setSpecialSheetFor(null)}
            />
        </div>
    );
}
