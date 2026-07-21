// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageScheduleEdit.jsx
// ============================================================================
// Full-screen editor for one Schedule (a reusable time predicate). A schedule
// is an OR of segments; the editor surfaces them as:
//   - Active times : weekly day-groups, each with one or more time frames.
//                    Days are DISJOINT across groups (tapping a day moves it),
//                    so "what does Monday do?" is always one place.
//   - Special dates: holiday- or calendar-date rows, each with time frames.
// Progressive disclosure: a new schedule opens as one all-week group; extra
// frames / day-groups / special dates are opt-in. A preview summarises the
// week so the built result is legible.
//
// Editor state <-> server segments conversion lives in stateToSegments /
// segmentsToState. Time-spec + day-chip building blocks come from _timeSpec.
// ============================================================================

import { useState, useRef, useEffect } from 'react';
import { COMMANDS, DAYS } from '../../../shared/Shared.js';
import { AddIcon, CancelIcon, SaveIcon } from '../utils/Icons.jsx';
import Page         from './_page.jsx';
import NameInput    from './_nameInput.jsx';
import ModalConfirm from './_modalConfirm.jsx';
import DeleteFooter, { ImpactList } from './_deleteFooter.jsx';
import BottomSheet  from './_bottomSheet.jsx';
import SwipeRow from './_swipeRow.jsx';
import { DAY_LABELS, normalizeSpec, specValid, specLabel, TimeSpecField, DayChips } from './_timeSpec.jsx';
import { useUser }   from '../context/UserContext.js';
import { formatClock } from '../utils/helpers.js';
import { useT }      from '../context/I18nContext.jsx';

const HOLIDAY_RULES = [
    { value: 'ignore', labelKey: 'schededit.holiday_ignore' },
    { value: 'skip',   labelKey: 'schededit.holiday_skip' },
    { value: 'only',   labelKey: 'schededit.holiday_only' },
];
const holidayRuleLabel = (v, t) => t(HOLIDAY_RULES.find(r => r.value === v)?.labelKey ?? 'schededit.holiday_ignore');

const ADD_SPECIFIC = '__specific_date__';
const emptyFrame   = () => ({ start: null, end: null });

// Signature of the editable state, for dirty detection. State objects are
// built with stable shapes (segmentsToState / literal spreads), so a plain
// stringify compares content reliably.
const schedSig = (name, groups, specials) => JSON.stringify([(name ?? '').trim(), groups, specials]);

// ── segment <-> editor-state conversion ─────────────────────────────────────

function segmentsToState(segments = []) {
    const weekly  = new Map();   // `${days}|${holidays}` -> group
    const special = new Map();   // JSON(recurrence)      -> row

    for (const seg of segments) {
        const r = seg.recurrence || {};
        const frame = { start: normalizeSpec(seg.start_spec), end: normalizeSpec(seg.end_spec) };

        if (r.type === 'weekly') {
            const holidays = r.holidays || 'ignore';
            const key = `${r.days}|${holidays}`;
            if (!weekly.has(key)) weekly.set(key, { days: r.days, holidays, frames: [] });
            weekly.get(key).frames.push(frame);
        } else {
            const key = JSON.stringify(r);
            if (!special.has(key)) special.set(key, { recurrence: r, frames: [] });
            special.get(key).frames.push(frame);
        }
    }
    return { groups: [...weekly.values()], specials: [...special.values()] };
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
            });
        }
    }
    for (const s of specials) {
        const frames = s.frames.length ? s.frames : [emptyFrame()];
        for (const f of frames) {
            segments.push({ recurrence: s.recurrence, start_spec: f.start || null, end_spec: f.end || null });
        }
    }
    return segments;
}

// ── shared frame list (one or more From/Until rows) ─────────────────────────

function FrameList({ frames, onChange, settings }) {
    const { t } = useT();
    const set = (i, frame) => onChange(frames.map((f, j) => j === i ? frame : f));
    return (
        <>
            {frames.map((f, i) => (
                <div key={i} className="item-row" style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-end', gap: 'var(--space-8)', marginTop: 'var(--space-6)' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <label className="font-sm dim">{t('watchedit.from')}</label>
                        <TimeSpecField allowNone settings={settings} value={f.start} onChange={s => set(i, { ...f, start: s })} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <label className="font-sm dim">{t('schededit.until')}</label>
                        <TimeSpecField allowNone settings={settings} value={f.end} onChange={s => set(i, { ...f, end: s })} />
                    </div>
                    {frames.length > 1 && (
                        <button className="btn btn-icon" title={t('schededit.remove_frame')}
                            onClick={() => onChange(frames.filter((_, j) => j !== i))}>
                            <CancelIcon />
                        </button>
                    )}
                </div>
            ))}
            <button className="btn btn-secondary" style={{ marginTop: 'var(--space-6)' }}
                onClick={() => onChange([...frames, emptyFrame()])}>
                {t('schededit.add_frame')}
            </button>
        </>
    );
}

// ── one special-date row label ──────────────────────────────────────────────
function specialLabel(recurrence) {
    if (recurrence.type === 'holiday') {
        const off = recurrence.offset_days || 0;
        const tail = off === 0 ? '' : ` ${off > 0 ? '+' : '−'}${Math.abs(off)}d`;
        return `${recurrence.name}${tail}`;
    }
    if (recurrence.type === 'date') {
        const y = recurrence.year ? `/${recurrence.year}` : '';
        return `${recurrence.month}/${recurrence.day}${y}`;
    }
    return '—';
}

// ── summary builders for the collapsed row labels ───────────────────────────
function daysLabel(days, t) {
    if (!days)                  return t('schededit.no_days');
    if (days === DAYS.ALL)      return t('schededit.every_day');
    if (days === DAYS.WEEKDAYS) return t('schededit.weekdays');
    if (days === DAYS.WEEKENDS) return t('schededit.weekends');
    return DAY_LABELS.filter((_, i) => days & (1 << i)).map(k => t(k)).join(', ');
}

function framesLabel(frames, settings, t) {
    if (!frames?.length) return t('schededit.all_day');
    return frames
        .map(f => `${f.start ? specLabel(f.start, settings, t) : formatClock('00:00', settings)}–${f.end ? specLabel(f.end, settings, t) : t('schededit.midnight')}`)
        .join(', ');
}

function groupSummary(g, settings, t) {
    const rule = g.holidays === 'only' ? t('schededit.holidays_only_suffix')
        : g.holidays === 'skip' ? t('schededit.no_holidays_suffix')
        : '';
    return `${daysLabel(g.days, t)} · ${framesLabel(g.frames, settings, t)}${rule}`;
}

export default function ScheduleEditPage({ open, initialSchedule = null, send, onSaved, onClose, navGuardRef, active }) {
    const isNew        = !initialSchedule?.schedule_cid;
    const schedule_cid = initialSchedule?.schedule_cid ?? null;

    const { settings } = useUser();
    const { t } = useT();

    const [nameValue, setNameValue] = useState(initialSchedule?.name ?? '');
    const [groups,    setGroups]    = useState([{ days: DAYS.ALL, holidays: 'ignore', frames: [emptyFrame()] }]);
    const [specials,  setSpecials]  = useState([]);

    const [holidayNames, setHolidayNames] = useState([]);   // for the special-date picker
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
    if (loadedSig.current === null) loadedSig.current = schedSig(nameValue, groups, specials);

    // Load the full schedule (edit) and the calendar's named dates (picker).
    useEffect(() => {
        if (!open) return;
        (async () => {
            try {
                const cal = await send(COMMANDS.CALENDAR_GET_ALL, {});
                const names = [...new Set((cal.dates || []).map(d => d.name))];
                setHolidayNames(names);
            } catch { /* picker just shows the specific-date option */ }

            if (!isNew) {
                try {
                    const res  = await send(COMMANDS.SCHEDULE_GET, { schedule_cid });
                    const full = res.schedule;
                    if (full) {
                        const { groups: g, specials: s } = segmentsToState(full.segments);
                        const gg = g.length ? g : [{ days: DAYS.ALL, holidays: 'ignore', frames: [emptyFrame()] }];
                        setNameValue(full.name ?? '');
                        setGroups(gg);
                        setSpecials(s);
                        loadedSig.current = schedSig(full.name ?? '', gg, s);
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

    // ── Day-group drawer open/close (with Cancel = discard) ─────────────────
    function openGroupEditor(i) { setGroupsBackup(groups); setOpenGroup(i); }
    function closeGroup(commit) {
        if (!commit && groupsBackup) setGroups(groupsBackup);
        setGroupsBackup(null);
        setOpenGroup(null);
    }
    function addGroup() {
        setGroupsBackup(groups);   // pre-add snapshot — Cancel removes the new group
        setGroups(prev => {
            setOpenGroup(prev.length);
            return [...prev, { days: 0, holidays: 'ignore', frames: [emptyFrame()] }];
        });
    }

    // ── Special-date drawer open/close (with Cancel = discard) ──────────────
    function openSpecialEditor(i) { setSpecialsBackup(specials); setOpenSpecial(i); }
    function closeSpecial(commit) {
        if (!commit && specialsBackup) setSpecials(specialsBackup);
        setSpecialsBackup(null);
        setOpenSpecial(null);
    }
    function addSpecialDate(name) {
        setHolidaySheet(false);
        const recurrence = name === ADD_SPECIFIC
            ? { type: 'date', month: 1, day: 1, year: null }
            : { type: 'holiday', name, offset_days: 0 };
        setSpecialsBackup(specials);   // pre-add snapshot
        setSpecials(prev => {
            setOpenSpecial(prev.length);   // open the new row's drawer
            return [...prev, { recurrence, frames: [emptyFrame()] }];
        });
    }

    // Weekly preview: per weekday, the frames that apply to it.
    const previewRows = DAY_LABELS.map((label, i) => {
        const bit = 1 << i;
        const frames = groups
            .filter(g => g.days & bit)
            .flatMap(g => g.frames);
        const text = frames.length === 0
            ? '—'
            : frames.map(f => `${f.start ? specLabel(f.start, settings, t) : formatClock('00:00', settings)}–${f.end ? specLabel(f.end, settings, t) : t('schededit.midnight')}`).join(', ');
        return { label, text, off: frames.length === 0 };
    });

    async function handleSave() {
        if (!nameValue.trim()) { setSaveError(t('schededit.need_name')); return; }

        const allFrames = [...groups.flatMap(g => g.frames), ...specials.flatMap(s => s.frames)];
        for (const f of allFrames) {
            if (f.start && !specValid(f.start)) { setSaveError(t('schededit.finish_from')); return; }
            if (f.end   && !specValid(f.end))   { setSaveError(t('schededit.finish_until')); return; }
        }
        if (groups.every(g => !g.days) && specials.length === 0) {
            setSaveError(t('schededit.need_day'));
            return;
        }

        setSaving(true);
        setSaveError(null);
        const params = { name: nameValue.trim(), description: null, segments: stateToSegments(groups, specials) };
        try {
            const res = isNew
                ? await send(COMMANDS.SCHEDULE_CREATE, params)
                : await send(COMMANDS.SCHEDULE_UPDATE, { schedule_cid, ...params });
            onSaved?.(res.schedule);
            if (navGuardRef) navGuardRef.current = null;   // saved — bypass the dirty guard
            onClose();
        } catch (e) {
            setSaveError(e.message || t('common.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    const holidayOptions = [
        ...holidayNames.map(n => ({ value: n, label: n })),
        { value: ADD_SPECIFIC, label: t('schededit.specific_date') },
    ];

    const isDirty = open && schedSig(nameValue, groups, specials) !== loadedSig.current;
    const isDirtyRef = useRef(false);
    useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);

    const [discardOpen, setDiscardOpen] = useState(false);

    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.
    const pendingNavRef = useRef(null);

    // While this is the ACTIVE (top) page, register a nav guard so the back arrow
    // / browser-back / Home logo / hamburger prompt before discarding unsaved
    // edits. Returning false blocks the navigation; the stashed `proceed` runs it
    // after confirm. Gated on `active`, not just `open`: if a sub-editor is
    // pushed on top, this page stays mounted but must release the shared guard.
    useEffect(() => {
        if (!open || !active || !navGuardRef) return;
        navGuardRef.current = (proceed) => {
            if (!isDirtyRef.current) return true;
            pendingNavRef.current = proceed ?? null;
            setDiscardOpen(true);
            return false;
        };
        const onBeforeUnload = (e) => { if (isDirtyRef.current) { e.preventDefault(); e.returnValue = ''; } };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => { navGuardRef.current = null; window.removeEventListener('beforeunload', onBeforeUnload); };
    }, [open, active, navGuardRef]);

    function confirmDiscard() {
        setDiscardOpen(false);
        if (navGuardRef) navGuardRef.current = null;
        const proceed = pendingNavRef.current;
        pendingNavRef.current = null;
        if (proceed) proceed(); else onClose();
    }

    return (
        <Page open={open} title={isNew ? t('schededit.title_new') : t('schededit.title_edit')} onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={handleSave} disabled={saving || !isDirty}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }>
            <main className="card-grid">
                <div className="editor-content">

                    <div className="separator-line">
                        <div className="field">
                            <label className="font-sm dim">{t('schededit.name_label')}</label>
                            <NameInput value={nameValue} onChange={setNameValue} placeholder={t('schededit.name_placeholder')} />
                        </div>
                    </div>

                    {/* ── Active times: weekly day-groups ── */}
                    <div className="separator-line">
                        <div className="section-header">
                            <div className="name font-lg dim">
                                {t('schededit.active_times')}
                                <button className="btn btn-icon btn-icon--small" title={t('schededit.add_days')}
                                    style={{ marginLeft: 'var(--space-6)' }} onClick={addGroup}><AddIcon /></button>
                            </div>
                        </div>

                        {groups.length === 0 && <p className="detail-empty">{t('schededit.no_active_times')}</p>}

                        {groups.map((g, i) => {
                            const isOpen = openGroup === i;
                            return (
                                <div key={i}>
                                    <SwipeRow className="item-row" disabled={isOpen}
                                        onDelete={() => { setGroupsBackup(null); setOpenGroup(null); setGroups(prev => prev.filter((_, j) => j !== i)); }}>
                                        <div className="item-header">
                                            <span className="font-md" style={{ flex: 1, cursor: 'pointer' }}
                                                onClick={() => isOpen ? closeGroup(true) : openGroupEditor(i)}>{groupSummary(g, settings, t)}</span>
                                        </div>
                                    </SwipeRow>
                                    <div className={`drawer--inline${isOpen ? ' open' : ''}`}>
                                        <div className="drawer-body">
                                            {isOpen && (
                                                <div className="editor-form">
                                                    <h4 style={{ marginBottom: 'var(--space-6)' }}>{t('schededit.days_times')}</h4>
                                                    <div className="field">
                                                        <label className="dim">{t('schededit.on_days')}</label>
                                                        <DayChips value={g.days} mutedMask={mutedFor(i)} onToggle={bit => toggleDay(i, bit)} />
                                                    </div>
                                                    <div className="field">
                                                        <label className="dim">{t('schededit.holidays')}</label>
                                                        <button className="sheet-trigger" onClick={() => setRuleSheetFor(i)}>
                                                            <span>{holidayRuleLabel(g.holidays, t)}</span>
                                                            <span className="sheet-trigger-arrow">▾</span>
                                                        </button>
                                                    </div>
                                                    <div className="field">
                                                        <label className="dim">{t('schededit.times')}</label>
                                                        <FrameList frames={g.frames} settings={settings} onChange={frames => setGroup(i, { frames })} />
                                                    </div>
                                                    <div className="form-actions">
                                                        <button className="btn btn-icon" title={t('common.cancel')} onClick={() => closeGroup(false)}><CancelIcon /></button>
                                                        <button className="btn btn-icon" title={t('common.done')} onClick={() => closeGroup(true)}><SaveIcon /></button>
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
                                {t('schededit.special_dates_section')}
                                <button className="btn btn-icon btn-icon--small" title={t('schededit.add_special')}
                                    style={{ marginLeft: 'var(--space-6)' }} onClick={() => setHolidaySheet(true)}><AddIcon /></button>
                            </div>
                        </div>

                        {specials.length === 0 && <p className="detail-empty">{t('schededit.no_special')}</p>}

                        {specials.map((s, i) => {
                            const isOpen = openSpecial === i;
                            return (
                                <div key={i}>
                                    <SwipeRow className="item-row" disabled={isOpen}
                                        onDelete={() => { setSpecialsBackup(null); setOpenSpecial(null); setSpecials(prev => prev.filter((_, j) => j !== i)); }}>
                                        <div className="item-header">
                                            <span className="font-md" style={{ flex: 1, cursor: 'pointer' }}
                                                onClick={() => isOpen ? closeSpecial(true) : openSpecialEditor(i)}>
                                                {specialLabel(s.recurrence, t)} · {framesLabel(s.frames, settings, t)}
                                            </span>
                                        </div>
                                    </SwipeRow>
                                    <div className={`drawer--inline${isOpen ? ' open' : ''}`}>
                                        <div className="drawer-body">
                                            {isOpen && (
                                                <div className="editor-form">
                                                    <h4 style={{ marginBottom: 'var(--space-6)' }}>{specialLabel(s.recurrence, t)}</h4>

                                                    {s.recurrence.type === 'holiday' && (
                                                        <div className="field">
                                                            <label className="dim">{t('schededit.day_offset')}</label>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                                                                <input className="name-edit" type="number" step="1" style={{ width: 80 }}
                                                                    value={s.recurrence.offset_days ?? 0}
                                                                    onChange={e => setSpecial(i, { recurrence: { ...s.recurrence, offset_days: parseInt(e.target.value, 10) || 0 } })} />
                                                                <span className="font-sm dim">{t('schededit.days_offset_hint')}</span>
                                                            </div>
                                                        </div>
                                                    )}

                                                    {s.recurrence.type === 'date' && (
                                                        <div className="field">
                                                            <label className="dim">{t('schededit.date')}</label>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', flexWrap: 'wrap' }}>
                                                                <input className="name-edit" type="number" min="1" max="12" style={{ width: 70 }}
                                                                    placeholder="MM" value={s.recurrence.month}
                                                                    onChange={e => setSpecial(i, { recurrence: { ...s.recurrence, month: parseInt(e.target.value, 10) || 1 } })} />
                                                                <input className="name-edit" type="number" min="1" max="31" style={{ width: 70 }}
                                                                    placeholder="DD" value={s.recurrence.day}
                                                                    onChange={e => setSpecial(i, { recurrence: { ...s.recurrence, day: parseInt(e.target.value, 10) || 1 } })} />
                                                                <input className="name-edit" type="number" style={{ width: 90 }}
                                                                    placeholder={t('schededit.year_any')} value={s.recurrence.year ?? ''}
                                                                    onChange={e => setSpecial(i, { recurrence: { ...s.recurrence, year: e.target.value ? parseInt(e.target.value, 10) : null } })} />
                                                            </div>
                                                        </div>
                                                    )}

                                                    <div className="field">
                                                        <label className="dim">{t('schededit.times')}</label>
                                                        <FrameList frames={s.frames} settings={settings} onChange={frames => setSpecial(i, { frames })} />
                                                    </div>
                                                    <div className="form-actions">
                                                        <button className="btn btn-icon" title={t('common.cancel')} onClick={() => closeSpecial(false)}><CancelIcon /></button>
                                                        <button className="btn btn-icon" title={t('common.done')} onClick={() => closeSpecial(true)}><SaveIcon /></button>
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
                        <label className="font-lg dim">{t('schededit.preview')}</label>
                        <div style={{ marginTop: 'var(--space-6)' }}>
                            {previewRows.map(r => (
                                <div key={r.label} style={{ display: 'flex', gap: 'var(--space-10)', padding: 'var(--space-2) 0' }}>
                                    <span style={{ width: 28, fontWeight: 'var(--font-weight-semibold)' }}>{t(r.label)}</span>
                                    <span className={r.off ? 'font-sm dim' : 'font-sm'}>{r.text}</span>
                                </div>
                            ))}
                            {specials.length > 0 && (
                                <p className="font-sm dim" style={{ marginTop: 'var(--space-6)' }}>
                                    + {specials.map(s => specialLabel(s.recurrence, t)).join(', ')}
                                </p>
                            )}
                        </div>
                    </div>

                    {saveError && <p className="status-error">{saveError}</p>}

                    {!isNew && (
                        <DeleteFooter
                            send={send}
                            command={COMMANDS.SCHEDULE_DELETE}
                            idParams={{ schedule_cid }}
                            itemName={nameValue || initialSchedule?.name}
                            label={t('schededit.delete')}
                            title={t('schedules.delete_title')}
                            renderImpacts={r => (
                                <ImpactList heading={t('schedules.used_by_watches')}
                                    items={r.watches} keyOf={x => x.watch_cid} />
                            )}
                            navGuardRef={navGuardRef}
                            onDeleted={onClose}
                        />
                    )}
                </div>
            </main>

            {/* Discard unsaved changes */}
            <ModalConfirm
                open={discardOpen}
                title={t('common.discard_title')}
                body={t('schededit.discard_body')}
                confirmLabel={t('common.discard')}
                danger={true}
                onConfirm={confirmDiscard}
                onCancel={() => { pendingNavRef.current = null; setDiscardOpen(false); }}
            />

            <BottomSheet open={holidaySheet} title={t('schededit.add_special')} options={holidayOptions}
                onSelect={addSpecialDate} onClose={() => setHolidaySheet(false)} />

            <BottomSheet open={ruleSheetFor !== null} title={t('schededit.holidays')} options={HOLIDAY_RULES}
                value={ruleSheetFor !== null ? (groups[ruleSheetFor]?.holidays ?? 'ignore') : 'ignore'}
                onSelect={v => { setGroup(ruleSheetFor, { holidays: v }); setRuleSheetFor(null); }}
                onClose={() => setRuleSheetFor(null)} />
        </Page>
    );
}
