// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _programGrid.jsx
// ============================================================================
// The "program" presentation of a schedule watch: a list of time-frames, each
// with the routines/alerts it runs nested beneath it. Each row is one schedule
// SOURCE — it fires on a clock moment (fixed time / sunrise / sunset ± offset,
// optionally limited to certain days) and runs its OWN routine/alert list (the
// per-source run that overrides the watch default). The thermostat driver: the
// row reads "6:00 · every day" with "↳ Morning (68°)" under it, because that
// routine sets the setpoint.
//
// A named reusable Schedule is deliberately NOT a firing option here: a Schedule
// is a window/predicate (a blocker), used only to GATE a device-change watch, not
// to drive one. The program fires on explicit moments instead.
//
// Row shape (client):
//   { _key, spec:{type,time|offset_minutes}, days:bitmask,
//     holidays:'ignore'|'skip'|'only', special_date:{name,offset_days}|null,
//     run:[linkedAction] }
//
// Which DAYS a row may fire on is gated one of two ways, mirroring "Allow":
// either a weekday set (optionally narrowed by a holiday rule), or an anchor to
// one named special date ± an offset. A special date IS the anchor, so it
// replaces the weekday gate rather than narrowing it.
//
// This file owns the row: how one is made (newProgramRow), ordered
// (sortProgramRows), checked (programRowsError), signed for dirty tracking
// (programRowSig) and translated to/from the watch's schedule sources
// (programRowsFromSources / programRowsToSources). An editor renders the grid
// and calls those — it never spells a row out itself.
//
// Reuses TimeSpecField + DayChips + HOLIDAY_RULES (_timeSpec) and RoutineList
// (one per row, scoped by a unique dragKey).
// ============================================================================

import { useState } from 'react';
import { TimeSpecField, DayChips, specLabel, specValid, specMinutes, DAY_LABELS,
         HOLIDAY_RULES, holidayRuleLabel } from './_timeSpec.jsx';
import RoutineList, { linkedFromAction, actionsFromLinked } from './_routineList.jsx';
import SwipeRow  from './_swipeRow.jsx';
import BottomSheet    from './_bottomSheet.jsx';
import { AddIcon, ActionIcon, AlertIcon, CornerDownRightIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useUser }    from '../context/UserContext.js';
import { useT }       from '../context/I18nContext.jsx';

// Sentinel for the "no special date — use weekdays" option in the picker.
const NO_SPECIAL = '__none__';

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
    return {
        _key: `pr-${++_seq}`, spec: { type: 'fixed', time: '' }, days: 0,
        holidays: 'ignore', special_date: null, run: [],
    };
}

// A program reads down the clock, so rows are shown — and saved — in time order
// rather than the order they were typed. Rows with no time yet sort last (a
// freshly added row stays at the bottom until it gets one). Sort is stable, so
// rows firing at the same moment keep their relative order.
export function sortProgramRows(rows) {
    return (rows || []).slice().sort((a, b) => specMinutes(a.spec) - specMinutes(b.spec));
}

// What a set of rows is missing, as the i18n key of the message to show — the
// caller owns the wording, this owns the rules. null = ready to save.
export function programRowsError(rows) {
    if (!rows?.length) return 'program.need_row';
    for (const r of rows) {
        if (!specValid(r.spec))     return 'program.need_time';
        if (!(r.run?.length))       return 'program.need_run';
    }
    return null;
}

// ── Program rows ⇄ the watch's schedule sources ─────────────────────────────
// The row shape is defined at the top of this file, so its wire translation
// belongs here too: an editor hands over sources and gets rows back, and never
// has to know how a row is spelled on the server.

function _parseSpec(time_spec) {
    if (time_spec == null) return null;
    if (typeof time_spec === 'object') return time_spec;
    try { return JSON.parse(time_spec); } catch { return null; }
}

// The day-gate fields ride on the row, not on the time spec — strip them so a
// round-trip through the editor can't smuggle a stale copy back into the spec.
function _specOnly(spec) {
    if (!spec) return { type: 'fixed', time: '' };
    const { days, holidays, special_date, ...rest } = spec;
    return rest;
}

// Build rows from a watch's schedule sources. A source's own per-source run
// (s.run) wins; a migrated single-source watch with no per-source run folds the
// watch-default run into its one row. `keyOf` mints the row's _key.
export function programRowsFromSources(sources, watchDefaultRun, keyOf) {
    const sched = (sources || []).filter(s => s.fire_mode === 'schedule')
        .slice().sort((a, b) => (a.evaluation_order ?? 0) - (b.evaluation_order ?? 0));
    return sched.map(s => {
        const spec = _parseSpec(s.time_spec);
        const own  = (s.run && s.run.length) ? s.run.map(linkedFromAction) : null;
        return {
            _key:         keyOf(),
            spec:         _specOnly(spec),
            days:         spec?.days ? daysToMask(spec.days) : 0,
            holidays:     spec?.holidays ?? 'ignore',
            special_date: spec?.special_date?.name
                ? { name: spec.special_date.name, offset_days: spec.special_date.offset_days ?? 0 }
                : null,
            run:          own ?? (sched.length === 1 ? (watchDefaultRun || []) : []),
        };
    });
}

// Each row → one schedule source carrying its own run, emitted in the same time
// order the grid shows so evaluation_order matches what the user read.
export function programRowsToSources(rows) {
    return sortProgramRows(rows).map((r, i) => {
        // A special date anchors the row outright — the weekday gate and its
        // holiday rule don't apply, so they're left off the spec entirely
        // rather than stored as dead fields.
        const special = r.special_date?.name
            ? { name: r.special_date.name, offset_days: r.special_date.offset_days || 0 }
            : null;
        const mask = r.days || 0;
        const days = (!special && mask && mask !== 0x7F) ? maskToDays(mask) : undefined;
        const rule = (!special && r.holidays && r.holidays !== 'ignore') ? r.holidays : undefined;
        return {
            fire_mode:        'schedule',
            target_type:      'moment',
            target_cid:       null,
            time_spec: {
                ...r.spec,
                ...(days    ? { days }                  : {}),
                ...(rule    ? { holidays: rule }        : {}),
                ...(special ? { special_date: special } : {}),
            },
            evaluation_order: i + 1,
            actions:          actionsFromLinked(r.run),   // per-row run (override)
        };
    });
}

// Serialize a row for an editor's dirty signature (time + day gate + run identity).
export function programRowSig(r) {
    return [JSON.stringify(r.spec ?? null), r.days || 0,
            r.holidays || 'ignore', JSON.stringify(r.special_date ?? null),
            (r.run || []).map(a => [a.kind ?? 'routine', a.kind === 'alert' ? a.alert_id : a.routine_cid])];
}

export default function ProgramGrid({
    rows, onChange, active,
    holidayNames = [],
    routines = [], alerts = [],
    onCreateRoutine, onCreateAlert, newRoutineId, newAlertId, onConsumeNewRoutine, onConsumeNewAlert,
    // Tapping a routine — nested under a time-frame, or in a row's Run list —
    // opens that routine's editor. Receives the routine_cid.
    onOpenRoutine,
    // One-tap quick actions for the program's target service (see RoutineList).
    quickActions = [], onQuickAction,
}) {
    const { t } = useT();
    const { settings } = useUser();
    const [expandedKey,    setExpandedKey]    = useState(null);
    const [ruleSheetFor,   setRuleSheetFor]   = useState(null);  // row key whose holiday-rule sheet is open
    const [specialSheetFor, setSpecialSheetFor] = useState(null); // row key whose special-date sheet is open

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
            ? t('program.every_day')
            : maskToDays(mask).map(i => t(DAY_LABELS[i])).join(', ');
        const rule = row.holidays && row.holidays !== 'ignore'
            ? ` · ${holidayRuleLabel(row.holidays, t)}`
            : '';
        return base + rule;
    }

    const sheetRow    = key => rows.find(r => r._key === key) ?? null;
    const specialOpts = [
        { value: NO_SPECIAL, label: t('program.special_none') },
        ...holidayNames.map(n => ({ value: n, label: n })),
    ];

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

            {/* Sorted at the render so the list is time-ordered no matter which
                path changed a row (add, time edit, delete). */}
            {sortProgramRows(rows).map((row) => {
                const open = expandedKey === row._key;
                return (
                    <div key={row._key}>
                        <SwipeRow className="item-row item-row--compact" onDelete={() => deleteRow(row._key)}>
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
                                    // A routine name opens the ROUTINE editor — it is the thing
                                    // named, and the time-frame it hangs under is already open
                                    // in front of the user. Alerts have no editor reachable
                                    // from here, so they fall back to expanding the row.
                                    const isAlert = (a.kind ?? 'routine') === 'alert';
                                    const openIt  = !isAlert && onOpenRoutine
                                        ? () => onOpenRoutine(a.routine_cid)
                                        : () => setExpandedKey(row._key);
                                    return (
                                        <div key={a._key ?? `${row._key}-run-${i}`}
                                            className="row-inline pl-md pointer" onClick={openIt}>
                                            <CornerDownRightIcon size={ICON_SIZE_SM} className="shrink-0" />
                                            {isAlert
                                                ? <AlertIcon  size={ICON_SIZE_SM} className="shrink-0" />
                                                : <ActionIcon size={ICON_SIZE_SM} className="shrink-0" />}
                                            <span className="font-md grow ellipsis">{a.name || '?'}</span>
                                        </div>
                                    );
                                })
                                : (
                                    <div className="row-inline pl-md pointer"
                                        onClick={() => setExpandedKey(row._key)}>
                                        <CornerDownRightIcon size={ICON_SIZE_SM} className="shrink-0" />
                                        <span className="font-md dim">{t('program.no_run')}</span>
                                    </div>
                                ))}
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

                                        {/* Which days it may land on. A special date anchors the
                                            row outright, so the weekday gate is hidden while one
                                            is set rather than sitting there doing nothing. */}
                                        {!row.special_date?.name && (
                                            <>
                                                <div className="field">
                                                    <label className="dim">{t('program.on_days')}</label>
                                                    <DayChips value={row.days}
                                                        onToggle={bit => patchRow(row._key, { days: row.days ^ bit })} />
                                                    <p className="font-sm dim mt-xs">{t('program.days_hint')}</p>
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
                                            <label className="dim">{t('program.special_date')}</label>
                                            <button className="sheet-trigger" onClick={() => setSpecialSheetFor(row._key)}>
                                                <span>{row.special_date?.name ?? t('program.special_none')}</span>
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
                                                    <span className="font-sm dim">{t('program.offset_hint')}</span>
                                                </div>
                                            )}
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
                                            onOpenRoutine={onOpenRoutine}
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
                title={t('program.special_date')}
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
