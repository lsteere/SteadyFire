// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageScheduleAllowEdit.jsx
// ============================================================================
// Full-screen editor for one Schedule of the ALLOW kind (a reusable time
// predicate — a window that GATES a watch), the half of the Schedule Manager
// under the "Allow" header.
//
// The DO kind — a schedule that makes something happen at a time — is a watch,
// so it is edited by pageWatchEdit.jsx + scheduleDoGrid.jsx. Both screens are
// titled "Edit Schedule": the user's word covers both kinds.
//
// A schedule is an OR of segments; the editor surfaces them as:
//   - Active times : weekly day-groups, each with one or more time frames.
//                    Days are DISJOINT across groups (tapping a day moves it),
//                    so "what does Monday do?" is always one place.
//   - Special dates: holiday- or calendar-date rows, each with time frames.
// Progressive disclosure: a new schedule opens as one all-week group; extra
// frames / day-groups / special dates are opt-in. A preview summarises the
// week so the built result is legible.
//
// Editor state <-> server segments conversion lives in stateToSegments /
// segmentsToState. Time-spec + day-chip building blocks come from parts/timeSpec.
// ============================================================================

import { useState, useRef, useEffect } from 'react';
import { COMMANDS, DAYS } from '../../../shared/Shared.js';
import { AddIcon, CancelIcon, CheckIcon } from '../utils/Icons.jsx';
import SaveButton from '../parts/buttonSave.jsx';
import Page         from '../parts/page.jsx';
import NameInput    from '../parts/inputName.jsx';
import { AutoField } from '../parts/inputAutoName.jsx';
import { AUTO_NAME_PREFIX, enabledFlag, isEnabled } from '../../../shared/Utils.js';
import { newKey }   from '../utils/helpers.js';
import EditorFooter, { WatchImpacts } from '../parts/editorFooter.jsx';
import Sheet  from '../parts/sheet.jsx';
import SwipeRow from '../parts/rowSwipe.jsx';
import { TimeSpecField, DayChips } from '../parts/timeSpec.jsx';
import DateFields   from '../parts/inputDates.jsx';
import { DAY_LABELS, normalizeSpec, specValid, specLabel, specMinutes,
         HOLIDAY_RULES, holidayRuleLabel, specialDateOptions } from '../parts/timeSpec.js';
import { useUser }   from '../context/UserContext.js';
import { formatClock } from '../utils/display.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }      from '../context/I18nContext.jsx';

const ADD_SPECIFIC = '__specific_date__';
const emptyFrame   = () => ({ start: null, end: null });

// Frames read in time order (like the curve editor); unset starts sort last.
const byTime     = (a, b) => specMinutes(a.start) - specMinutes(b.start);
const sortFrames = frames => [...frames].sort(byTime);

// Signature of the editable state, for dirty detection. State objects are
// built with stable shapes (segmentsToState / literal spreads), so a plain
// stringify compares content reliably.
const schedSig = (name, description, groups, specials) => JSON.stringify([(name ?? '').trim(), (description ?? '').trim(), groups, specials]);

// ── segment <-> editor-state conversion ─────────────────────────────────────

// Every day-group and special-date row carries a client-only `_key` (never
// serialized — stateToSegments names its fields). A swipe-delete waits out a
// cancel window, and a row keyed by its POSITION hands that pending delete to
// whichever row slides into the slot when an earlier one goes first.
const keyed = row => ({ _key: newKey('allow-row'), ...row });
const defaultGroup = () => keyed({ days: DAYS.ALL, holidays: 'ignore', enabled: 1, frames: [emptyFrame()] });

function segmentsToState(segments = []) {
    const weekly  = new Map();   // `${days}|${holidays}` -> group
    const special = new Map();   // JSON(recurrence)      -> row

    for (const seg of segments) {
        const r = seg.recurrence || {};
        const frame = { start: normalizeSpec(seg.start_spec), end: normalizeSpec(seg.end_spec) };
        // ★ THE HELD FLAG IS PART OF THE GROUPING KEY. One editor row is N
        // segments — the day-group is split one per time frame on save — and the
        // editor always writes the flag uniformly across a group, so grouping on
        // it costs nothing and a half-held group (only reachable by editing the
        // database by hand) splits into two honest rows instead of silently
        // collapsing into one whose switch is a coin toss.
        const enabled = enabledFlag(seg.enabled);

        if (r.type === 'weekly') {
            const holidays = r.holidays || 'ignore';
            const key = `${r.days}|${holidays}|${enabled}`;
            if (!weekly.has(key)) weekly.set(key, { days: r.days, holidays, enabled, frames: [] });
            weekly.get(key).frames.push(frame);
        } else {
            const key = `${JSON.stringify(r)}|${enabled}`;
            if (!special.has(key)) special.set(key, { recurrence: r, enabled, frames: [] });
            special.get(key).frames.push(frame);
        }
    }
    return {
        groups:   [...weekly.values()].map(g => keyed({ ...g, frames: sortFrames(g.frames) })),
        specials: [...special.values()].map(s => keyed({ ...s, frames: sortFrames(s.frames) })),
    };
}

function stateToSegments(groups, specials) {
    const segments = [];
    for (const g of groups) {
        if (!g.days) continue;
        const frames = g.frames.length ? g.frames : [emptyFrame()];
        for (const f of frames) {
            segments.push({
                recurrence: { type: 'weekly', days: g.days, holidays: g.holidays || 'ignore' },
                start_spec: f.start || null,
                end_spec:   f.end   || null,
                enabled:    enabledFlag(g.enabled),
            });
        }
    }
    for (const s of specials) {
        const frames = s.frames.length ? s.frames : [emptyFrame()];
        for (const f of frames) {
            segments.push({ recurrence: s.recurrence, start_spec: f.start || null, end_spec: f.end || null,
                            enabled: enabledFlag(s.enabled) });
        }
    }
    return segments;
}

// Cancel puts back what was edited in the drawer, but not a row held or resumed
// with a swipe while it stood open: that press was not part of the edit.
function restoreRows(backup, now) {
    return backup.map(row => {
        const Now = now.find(x => x._key === row._key);
        return Now ? { ...row, enabled: Now.enabled } : row;
    });
}

// ── shared frame list (one or more From/Until rows) ─────────────────────────

function FrameList({ frames, onChange, settings }) {
    const { t } = useT();
    const set = (i, frame) => onChange(frames.map((f, j) => j === i ? frame : f));
    return (
        <>
            {frames.map((f, i) => (
                <div key={i} className="item-row" style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-end', gap: 'var(--space-sm)', marginTop: 'var(--space-sm)' }}>
                    <div className="grow">
                        <label className="font-sm dim">{t('schedallow.from')}</label>
                        <TimeSpecField allowNone settings={settings} value={f.start} onChange={s => set(i, { ...f, start: s })} />
                    </div>
                    <div className="grow">
                        <label className="font-sm dim">{t('schedallow.until')}</label>
                        <TimeSpecField allowNone settings={settings} value={f.end} onChange={s => set(i, { ...f, end: s })} />
                    </div>
                    {frames.length > 1 && (
                        <button className="btn btn-icon" title={t('schedallow.remove_frame')}
                            onClick={() => onChange(frames.filter((_, j) => j !== i))}>
                            <CancelIcon />
                        </button>
                    )}
                </div>
            ))}
            <button className="btn btn-secondary mt-sm"
                onClick={() => onChange([...frames, emptyFrame()])}>
                {t('schedallow.add_frame')}
            </button>
        </>
    );
}

// ── one special-date row label ──────────────────────────────────────────────
// A holiday row's name is the server's, as the date is called now; one that
// names nothing (deleted) says so rather than going blank.
function specialLabel(recurrence, t) {
    if (recurrence.type === 'holiday') {
        const off = recurrence.offset_days || 0;
        const tail = off === 0 ? '' : ` ${off > 0 ? '+' : '−'}${Math.abs(off)}d`;
        return `${recurrence.name ?? t('scheddo.special_missing')}${tail}`;
    }
    if (recurrence.type === 'date') {
        const y = recurrence.year ? `/${recurrence.year}` : '';
        return `${recurrence.month}/${recurrence.day}${y}`;
    }
    return '—';
}

// ── summary builders for the collapsed row labels ───────────────────────────
function daysLabel(days, t) {
    if (!days)                  return t('schedallow.no_days');
    if (days === DAYS.ALL)      return t('schedallow.every_day');
    if (days === DAYS.WEEKDAYS) return t('schedallow.weekdays');
    if (days === DAYS.WEEKENDS) return t('schedallow.weekends');
    return DAY_LABELS.filter((_, i) => days & (1 << i)).map(k => t(k)).join(', ');
}

function framesLabel(frames, settings, t) {
    if (!frames?.length) return t('schedallow.all_day');
    return frames
        .map(f => `${f.start ? specLabel(f.start, settings, t) : formatClock('00:00', settings)}–${f.end ? specLabel(f.end, settings, t) : t('schedallow.midnight')}`)
        .join(', ');
}

function groupSummary(g, settings, t) {
    const rule = g.holidays === 'only' ? t('schedallow.holidays_only_suffix')
        : g.holidays === 'skip' ? t('schedallow.no_holidays_suffix')
        : '';
    return `${daysLabel(g.days, t)} · ${framesLabel(g.frames, settings, t)}${rule}`;
}

export default function ScheduleAllowEditPage({ open, initialSchedule = null, send, showToast, onSaved, onClose, navGuardRef, active }) {
    const isNew        = !initialSchedule?.schedule_allow_cid;
    const schedule_allow_cid = initialSchedule?.schedule_allow_cid ?? null;

    const { settings } = useUser();
    const { t } = useT();

    const [nameValue, setNameValue] = useState(initialSchedule?.name ?? '');
    // A NEW schedule starts with its description handed to the server — the
    // marker alone, which is what "auto" is (shared/Utils.js). The name is not:
    // an Allow's name has always been the user's, and nothing derives it.
    const [descValue, setDescValue] = useState(initialSchedule?.description ?? AUTO_NAME_PREFIX);
    const [groups,    setGroups]    = useState(() => [defaultGroup()]);
    const [specials,  setSpecials]  = useState([]);

    const [specialDates, setSpecialDates] = useState([]);   // for the special-date picker
    const [holidaySheet, setHolidaySheet] = useState(false);
    const [ruleSheetFor, setRuleSheetFor] = useState(null); // group index whose holiday-rule sheet is open
    const [openGroup,    setOpenGroup]    = useState(null);  // expanded day-group drawer
    const [openSpecial,  setOpenSpecial]  = useState(null);  // expanded special-date drawer
    // Snapshots taken when a drawer opens so Cancel can discard edits. Groups
    // are snapshotted whole because the disjoint-day "steal" mutates siblings.
    const [groupsBackup,   setGroupsBackup]   = useState(null);
    const [specialsBackup, setSpecialsBackup] = useState(null);

    const [saving,    setSaving]    = useState(false);
    const [saveError, setSaveError] = useState(null);

    // ── Dirty tracking + unsaved-changes guard ────────────────────────────────
    // Baseline signature: the initial state on first render covers a NEW
    // schedule; the load effect below re-captures it once the saved schedule
    // arrives (edit is async, unlike the curve editor).
    const loadedSig = useRef(null);
    if (loadedSig.current === null) loadedSig.current = schedSig(nameValue, descValue, groups, specials);

    // Load the full schedule (edit) and the calendar's named dates (picker).
    useEffect(() => {
        if (!open) return;
        (async () => {
            try {
                const cal = await send(COMMANDS.CALENDAR_GET_ALL, {});
                setSpecialDates(cal.special_dates || []);
            } catch { /* picker just shows the specific-date option */ }

            if (!isNew) {
                try {
                    const res  = await send(COMMANDS.SCHEDULE_ALLOW_GET, { schedule_allow_cid });
                    const full = res.schedule_allow;
                    if (full) {
                        const { groups: g, specials: s } = segmentsToState(full.segments);
                        const gg = g.length ? g : [defaultGroup()];
                        setNameValue(full.name ?? '');
                        setDescValue(full.description ?? AUTO_NAME_PREFIX);
                        setGroups(gg);
                        setSpecials(s);
                        loadedSig.current = schedSig(full.name ?? '', full.description ?? AUTO_NAME_PREFIX, gg, s);
                    }
                } catch (e) { setSaveError(e.message); }
            }
        })();
    }, [open]); // eslint-disable-line

    // Disjoint days: tapping a day turns it on here and strips it from every
    // other group (or just toggles it off here).
    function toggleDay(groupIndex, bit) {
        setGroups(prev => prev.map((g, i) => {
            if (i === groupIndex) {
                const has = (g.days & bit) !== 0;
                return { ...g, days: has ? (g.days & ~bit) : (g.days | bit) };
            }
            return { ...g, days: g.days & ~bit };
        }));
    }
    const mutedFor = idx => groups.reduce((acc, g, i) => i === idx ? acc : (acc | g.days), 0);

    const setGroup   = (i, patch) => setGroups(prev => prev.map((g, j) => j === i ? { ...g, ...patch } : g));
    const setSpecial = (i, patch) => setSpecials(prev => prev.map((s, j) => j === i ? { ...s, ...patch } : s));

    // ⚠ HOLDING EVERY ROW CLOSES THE GATE, it does not open it. A schedule with
    // nothing in force matches no instant, so isActive() answers false and every
    // watch and routine gated on it stops — the opposite of what holding the
    // ATTACHMENT does on a watch, which suspends the constraint and lets that
    // one record fire freely. Both rows are a slide apart, so the consequence is
    // said in words rather than left to be discovered.
    const allHeld = (groups.length + specials.length) > 0
        && groups.every(g => !isEnabled(g.enabled)) && specials.every(x => !isEnabled(x.enabled));

    // ── Day-group drawer open/close (with Cancel = discard) ─────────────────
    function openGroupEditor(i) { setGroupsBackup(groups); setOpenGroup(i); }
    function closeGroup(commit) {
        if (!commit && groupsBackup) setGroups(prev => restoreRows(groupsBackup, prev));
        else if (commit && openGroup !== null)
            setGroups(prev => prev.map((g, j) => j === openGroup ? { ...g, frames: sortFrames(g.frames) } : g));
        setGroupsBackup(null);
        setOpenGroup(null);
    }
    function addGroup() {
        setGroupsBackup(groups);   // pre-add snapshot — Cancel removes the new group
        setGroups(prev => {
            setOpenGroup(prev.length);
            return [...prev, keyed({ days: 0, holidays: 'ignore', enabled: 1, frames: [emptyFrame()] })];
        });
    }

    // ── Special-date drawer open/close (with Cancel = discard) ──────────────
    function openSpecialEditor(i) { setSpecialsBackup(specials); setOpenSpecial(i); }
    function closeSpecial(commit) {
        if (!commit && specialsBackup) setSpecials(prev => restoreRows(specialsBackup, prev));
        else if (commit && openSpecial !== null)
            setSpecials(prev => prev.map((s, j) => j === openSpecial ? { ...s, frames: sortFrames(s.frames) } : s));
        setSpecialsBackup(null);
        setOpenSpecial(null);
    }
    function addSpecialDate(value) {
        setHolidaySheet(false);
        const recurrence = value === ADD_SPECIFIC
            ? { type: 'date', month: 1, day: 1, year: null }
            : { type: 'holiday', special_date_cid: value, offset_days: 0,
                name: holidayOptions.find(o => o.value === value)?.label ?? null };
        setSpecialsBackup(specials);   // pre-add snapshot
        setSpecials(prev => {
            setOpenSpecial(prev.length);   // open the new row's drawer
            return [...prev, keyed({ recurrence, enabled: 1, frames: [emptyFrame()] })];
        });
    }

    // Weekly preview: per weekday, the frames that apply to it. A HELD group
    // applies to no day — the server skips it (ScheduleAllow._loadSegments), so
    // the preview does too, or it shows a week the schedule does not keep.
    const previewRows = DAY_LABELS.map((label, i) => {
        const bit = 1 << i;
        const frames = groups
            .filter(g => isEnabled(g.enabled) && (g.days & bit))
            .flatMap(g => g.frames);
        const text = frames.length === 0
            ? '—'
            : frames.map(f => `${f.start ? specLabel(f.start, settings, t) : formatClock('00:00', settings)}–${f.end ? specLabel(f.end, settings, t) : t('schedallow.midnight')}`).join(', ');
        return { label, text, off: frames.length === 0 };
    });

    async function handleSave() {
        if (!nameValue.trim()) { setSaveError(t('schedallow.need_name')); return; }

        const allFrames = [...groups.flatMap(g => g.frames), ...specials.flatMap(s => s.frames)];
        for (const f of allFrames) {
            if (f.start && !specValid(f.start)) { setSaveError(t('schedallow.finish_from')); return; }
            if (f.end   && !specValid(f.end))   { setSaveError(t('schedallow.finish_until')); return; }
        }
        if (groups.every(g => !g.days) && specials.length === 0) {
            setSaveError(t('schedallow.need_day'));
            return;
        }

        setSaving(true);
        setSaveError(null);
        // The description goes up exactly as shown: blank or marked hands it to
        // the server, which writes the segments back out in words.
        const params = { name: nameValue.trim(), description: descValue.trim(), segments: stateToSegments(groups, specials) };
        try {
            const res = isNew
                ? await send(COMMANDS.SCHEDULE_ALLOW_CREATE, params)
                : await send(COMMANDS.SCHEDULE_ALLOW_UPDATE, { schedule_allow_cid, ...params });
            onSaved?.(res.schedule_allow);
            saved();
        } catch (e) {
            setSaveError(e.message || t('common.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    const holidayOptions = [
        ...specialDateOptions(specialDates),
        { value: ADD_SPECIFIC, label: t('schedallow.specific_date') },
    ];

    const isDirty = open && schedSig(nameValue, descValue, groups, specials) !== loadedSig.current;


    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal, saved } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        showToast, closeOnSave: true,
        bodyKey: 'schedallow.discard_body',
    });


    return (
        <Page open={open} title={isNew ? t('schedallow.title_new') : t('schedallow.title_edit')}
            onClose={onClose}
            actions={
                <SaveButton onSave={handleSave} ready={isDirty} saving={saving} />
            }>
            <main className="card-grid">
                <div className="editor-content">

                    <div className="separator-line">
                        <div className="field">
                            <label className="font-sm dim">{t('schedallow.name_label')}</label>
                            <NameInput value={nameValue} onChange={setNameValue} placeholder={t('schedallow.name_placeholder')} />
                        </div>
                        {/* The description writes itself from the segments below
                            unless the user takes it back — the same control the
                            watch and routine editors use, so "·" means one thing
                            in every editor. */}
                        <AutoField
                            label={t('common.description_optional')}
                            value={descValue}
                            onChange={setDescValue}
                            placeholder={t('common.description_placeholder')}
                            autoPlaceholder={t('common.description_auto_placeholder')}
                            field="description"
                            multiline
                        />
                    </div>

                    {/* ── Active times: weekly day-groups ── */}
                    <div className="separator-line">
                        <div className="section-header">
                            <div className="name font-lg dim">
                                {t('schedallow.active_times')}
                                <button className="btn btn-icon btn-icon--small ml-sm" title={t('schedallow.add_days')}
 onClick={addGroup}><AddIcon /></button>
                            </div>
                        </div>

                        {groups.length === 0 && <p className="detail-empty">{t('schedallow.no_active_times')}</p>}
                        {allHeld && <p className="detail-empty">{t('schedallow.all_held')}</p>}

                        {groups.map((g, i) => {
                            const isOpen = openGroup === i;
                            return (
                                <div key={g._key}>
                                    <SwipeRow className="item-row item-row--compact pointer" disabled={isOpen}
                                        onDelete={() => { setGroupsBackup(null); setOpenGroup(null); setGroups(prev => prev.filter(x => x._key !== g._key)); }}
                                        onDisable={isEnabled(g.enabled) ? () => setGroup(i, { enabled: 0 }) : undefined}
                                        onEnable={!isEnabled(g.enabled) ? () => setGroup(i, { enabled: 1 }) : undefined}
                                        open={!isEnabled(g.enabled)}
                                        onClick={() => isOpen ? closeGroup(true) : openGroupEditor(i)}>
                                        <div className="item-header">
                                            <span className="font-md flex-1">{groupSummary(g, settings, t)}</span>
                                        </div>
                                    </SwipeRow>
                                    <div className={`drawer--inline${isOpen ? ' open' : ''}`}>
                                        <div className="drawer-body">
                                            {isOpen && (
                                                <div className="editor-form">
                                                    <h4 className="mb-sm">{t('schedallow.days_times')}</h4>
                                                    <div className="field">
                                                        <label className="dim">{t('schedallow.on_days')}</label>
                                                        <DayChips value={g.days} mutedMask={mutedFor(i)} onToggle={bit => toggleDay(i, bit)} />
                                                    </div>
                                                    <div className="field">
                                                        <label className="dim">{t('timespec.holidays')}</label>
                                                        <button className="sheet-trigger" onClick={() => setRuleSheetFor(i)}>
                                                            <span>{holidayRuleLabel(g.holidays, t)}</span>
                                                            <span className="sheet-trigger-arrow">▾</span>
                                                        </button>
                                                    </div>
                                                    <div className="field">
                                                        <label className="dim">{t('schedallow.times')}</label>
                                                        <FrameList frames={g.frames} settings={settings} onChange={frames => setGroup(i, { frames })} />
                                                    </div>
                                                    <div className="row-actions form-actions">
                                                        <button className="btn btn-icon" title={t('common.cancel')} onClick={() => closeGroup(false)}><CancelIcon /></button>
                                                        <button className="btn btn-icon" title={t('common.done')} onClick={() => closeGroup(true)}><CheckIcon /></button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {/* ── Special dates: holidays + calendar dates ── */}
                    <div className="separator-line">
                        <div className="section-header">
                            <div className="name font-lg dim">
                                {t('schedallow.special_dates_section')}
                                <button className="btn btn-icon btn-icon--small ml-sm" title={t('schedallow.add_special')}
 onClick={() => setHolidaySheet(true)}><AddIcon /></button>
                            </div>
                        </div>

                        {specials.length === 0 && <p className="detail-empty">{t('schedallow.no_special')}</p>}

                        {specials.map((s, i) => {
                            const isOpen = openSpecial === i;
                            return (
                                <div key={s._key}>
                                    <SwipeRow className="item-row item-row--compact pointer" disabled={isOpen}
                                        onDelete={() => { setSpecialsBackup(null); setOpenSpecial(null); setSpecials(prev => prev.filter(x => x._key !== s._key)); }}
                                        onDisable={isEnabled(s.enabled) ? () => setSpecial(i, { enabled: 0 }) : undefined}
                                        onEnable={!isEnabled(s.enabled) ? () => setSpecial(i, { enabled: 1 }) : undefined}
                                        open={!isEnabled(s.enabled)}
                                        onClick={() => isOpen ? closeSpecial(true) : openSpecialEditor(i)}>
                                        <div className="item-header">
                                            <span className="font-md flex-1">
                                                {specialLabel(s.recurrence, t)} · {framesLabel(s.frames, settings, t)}
                                            </span>
                                        </div>
                                    </SwipeRow>
                                    <div className={`drawer--inline${isOpen ? ' open' : ''}`}>
                                        <div className="drawer-body">
                                            {isOpen && (
                                                <div className="editor-form">
                                                    <h4 className="mb-sm">{specialLabel(s.recurrence, t)}</h4>

                                                    {s.recurrence.type === 'holiday' && (
                                                        <div className="field">
                                                            <label className="dim">{t('schedallow.day_offset')}</label>
                                                            <div className="row">
                                                                <input className="name-edit" type="number" step="1" style={{ width: 80 }}
                                                                    value={s.recurrence.offset_days ?? 0}
                                                                    onChange={e => setSpecial(i, { recurrence: { ...s.recurrence, offset_days: parseInt(e.target.value, 10) || 0 } })} />
                                                                <span className="font-sm dim">{t('schedallow.days_offset_hint')}</span>
                                                            </div>
                                                        </div>
                                                    )}

                                                    {s.recurrence.type === 'date' && (
                                                        <div className="field">
                                                            <label className="dim">{t('common.date')}</label>
                                                            <DateFields
                                                                month={s.recurrence.month} day={s.recurrence.day} year={s.recurrence.year}
                                                                yearPlaceholder={t('schedallow.year_any')}
                                                                onChange={(field, value) => setSpecial(i, { recurrence: {
                                                                    ...s.recurrence,
                                                                    // A recurrence has to name a day; only the year may be
                                                                    // blank, which is what "every year" is.
                                                                    [field]: field === 'year' ? value : (value ?? 1),
                                                                } })} />
                                                        </div>
                                                    )}

                                                    <div className="field">
                                                        <label className="dim">{t('schedallow.times')}</label>
                                                        <FrameList frames={s.frames} settings={settings} onChange={frames => setSpecial(i, { frames })} />
                                                    </div>
                                                    <div className="row-actions form-actions">
                                                        <button className="btn btn-icon" title={t('common.cancel')} onClick={() => closeSpecial(false)}><CancelIcon /></button>
                                                        <button className="btn btn-icon" title={t('common.done')} onClick={() => closeSpecial(true)}><CheckIcon /></button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {/* ── Preview ── */}
                    <div className="separator-line">
                        <label className="font-lg dim">{t('schedallow.preview')}</label>
                        <div className="mt-sm">
                            {previewRows.map(r => (
                                <div key={r.label} style={{ display: 'flex', gap: 'var(--space-md)', padding: 'var(--space-xs) 0' }}>
                                    <span style={{ width: 28, fontWeight: 'var(--font-weight-semibold)' }}>{t(r.label)}</span>
                                    <span className={r.off ? 'font-sm dim' : 'font-sm'}>{r.text}</span>
                                </div>
                            ))}
                            {specials.length > 0 && (
                                <p className="font-sm dim mt-sm">
                                    + {specials.map(s => specialLabel(s.recurrence, t)).join(', ')}
                                </p>
                            )}
                        </div>
                    </div>

                    {saveError && <p className="status-error">{saveError}</p>}

                    {!isNew && (
                        <EditorFooter
                            send={send}
                            onError={showToast}
                            command={COMMANDS.SCHEDULE_ALLOW_DELETE}
                            idParams={{ schedule_allow_cid }}
                            itemName={nameValue || initialSchedule?.name}
                            title={t('schedules.delete_title')}
                            renderImpacts={r => (
                                <WatchImpacts records={[...(r.watches ?? []), ...(r.routines ?? [])]}
                                    soleHeading={t('schedules.impact_sole')}
                                    sharedHeading={t('schedules.impact_shared')} />
                            )}
                            navGuardRef={navGuardRef}
                            onDeleted={onClose}
                        />
                    )}
                </div>
            </main>

            {/* Discard unsaved changes */}
            {dirtyModal}

            <Sheet open={holidaySheet} title={t('schedallow.add_special')} options={holidayOptions}
                onSelect={addSpecialDate} onClose={() => setHolidaySheet(false)} />

            <Sheet open={ruleSheetFor !== null} title={t('timespec.holidays')} options={HOLIDAY_RULES}
                value={ruleSheetFor !== null ? (groups[ruleSheetFor]?.holidays ?? 'ignore') : 'ignore'}
                onSelect={v => { setGroup(ruleSheetFor, { holidays: v }); setRuleSheetFor(null); }}
                onClose={() => setRuleSheetFor(null)} />
        </Page>
    );
}
