// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageRangeEdit.jsx
// ============================================================================
// Full-screen editor for one Range, top to bottom: its name, what it measures
// and the unit its numbers are in; its bands — each a name, a level 0–5, the
// value it starts at, and optionally how long a reading must stay before it
// counts (dwell) — each band laid out as where it ENDS (the first "Below:",
// the next "800 to below:", the last open), Must stay, Level, then its name,
// which is its level's word until the user names it; the readings that use
// it; then settle and a description.
//
// What a Range measures is chosen once, when it is made: the readings using it
// were fitted to it. Opened from a reading's Range picker ("＋ New range…") it
// arrives with that reading's measure and unit already chosen, and that reading
// already in "Used by".
//
// ★ THE PREVIEW. Each band states its span ("1,000 – 1,400 ppm"), and each
// reading in "Used by" shows the band its value falls in under the bands AS
// TYPED — shared/Ranges.js bandForValue, settle included, dwell not: the
// client draws, it never decides a live band.
//
// ★ "USED BY" IS SAVED WITH THE REST. The whole list goes with the save
// (range.update value_cids / range.create attach_to), so the bands and who
// uses them never land half-saved. For a Range already saved, the list comes
// from the server (range.get), not the device list: a reading the device list
// is missing for a moment must not fall off on the next save.
//
// ★ SWITCHING °C/°F CONVERTS every edge and the settle — the numbers keep
// their meaning, they do not keep their digits.
//
// ★ TWO KINDS, chosen once, when it is made: a Range that MEASURES a reading,
// or one that TIMES a state ("Open"). A time Range's bands are set by how long
// the state has lasted — each edge picked as a duration — and it has no unit,
// no Must stay and no settle. Opened from a state's picker it is a time Range
// already, offering that reading's own states.
//
// The rule the save refuses with is shared/Ranges.js rangeProblem — the editor
// asks it first, so a Range that cannot be saved says so here, in the same
// words.
// ============================================================================

import { Fragment, useState, useRef, useEffect } from 'react';
import { COMMANDS, canRun, formatDurationHMS, formatPascalCase } from '../../../shared/Shared.js';
import { baseCid } from '../../../shared/cid.js';
import { CALC_KINDS } from '../../../shared/Calc.js';
import {
    LEVELS, unitsFor, rangeProblem, sortedBands, bandForValue, toRangeUnit,
    convertRangeUnit, attachProblem, RANGE_KIND,
} from '../../../shared/Ranges.js';
import { SaveIcon, AddIcon, DeleteIcon, ForwardIcon } from '../utils/Icons.jsx';
import Page           from '../parts/page.jsx';
import NameInput      from '../parts/nameInput.jsx';
import BottomSheet    from '../parts/bottomSheet.jsx';
import DurationPicker from '../parts/durationPicker.jsx';
import SwipeRow       from '../parts/swipeRow.jsx';
import EditorFooter, { ImpactList } from '../parts/editorFooter.jsx';
import ModalConfirm   from '../parts/modalConfirm.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import {
    measuresOptions, measuresLabel, stateOptions, houseReadings, readingCid, readingDescriptor, rangeTiming,
} from '../utils/attributes.js';
import { readingValueText } from '../utils/display.js';
import { useT }     from '../context/I18nContext.jsx';
import { useUser }  from '../context/UserContext.js';
import { useLabel } from '../context/LabelContext.jsx';

// A dwell long enough for "above 60% for two days": the engine rebuilds a wait
// from up to 14 days of raw telemetry, so a week is well inside it.
const MAX_DWELL_HOURS = 168;

// A band as the form holds it: the starting value as the string being typed.
function bandForm(B_, i) {
    return {
        key:           `b${B_?.band_id ?? 'new'}-${i}-${Math.random().toString(36).slice(2, 7)}`,
        band_id:       B_?.band_id ?? null,
        name:          B_?.name ?? '',
        level:         B_?.level ?? 0,
        lower_bound:   B_?.lower_bound != null ? String(B_.lower_bound) : '',
        dwell_seconds: B_?.dwell_seconds || null,
    };
}

// A band as the server takes it.
function bandWire(F_, i) {
    return {
        band_id:       F_.band_id,
        sort:          i + 1,
        name:          F_.name.trim(),
        level:         F_.level,
        lower_bound:   i === 0 ? null : parseFloat(F_.lower_bound),
        dwell_seconds: F_.dwell_seconds || null,
    };
}

function rangeSig(kind, name, measures, timedValue, unit, settle, description, bands) {
    return JSON.stringify([kind, name.trim(), measures, timedValue, unit, settle, description.trim(),
        bands.map(b => [b.name, b.level, b.lower_bound, b.dwell_seconds])]);
}

// One decimal is as fine as a band edge is ever written.
const round1 = v => String(+v.toFixed(1));

// A time band's edge — seconds, as the form holds them — in words ("10m").
const _durationText = s => {
    const v = parseInt(s, 10);
    return Number.isFinite(v) ? formatDurationHMS(v) : '…';
};

// Every kind of reading a Range can measure: the house's readings, plus each
// calculated kind, so a Range can be made before the reading that will use it.
function measureChoices(devices, t) {
    const out = measuresOptions(devices, t);
    for (const [kind, K_] of Object.entries(CALC_KINDS)) {
        const measures = `calc.${kind}`;
        if (out.some(o => o.measures === measures)) continue;
        out.push({ measures, label: t(`calc.kind_${kind}`), descriptor: { measures, unit: '°C', type: K_.type } });
    }
    return out.sort((a, b) => a.label.localeCompare(b.label));
}

export default function RangeEditPage({
    open, initialRange = null, preset = null, attachTo = null,
    devices = [], ranges = [], send, showToast, onSaved, onClose, navGuardRef, active,
}) {
    const { t }              = useT();
    const { settings, user } = useUser();
    const Label              = useLabel();
    const isNew              = !initialRange?.range_cid;
    const range_cid          = initialRange?.range_cid ?? null;
    const canAttach          = canRun(user, COMMANDS.RANGE_ATTACH);

    const choices = measureChoices(devices, t);
    // A state to time: every one the house has, or — from a reading's picker —
    // that reading's own.
    const states  = stateOptions(devices, t).filter(o => !preset
        || (o.measures === preset.measures && preset.states?.includes(o.timed_value)));
    const initialKind     = initialRange?.kind ?? (preset?.states ? RANGE_KIND.TIME : RANGE_KIND.READING);
    const initialMeasures = initialRange?.measures ?? preset?.measures ?? null;
    const descriptorOf = m => choices.find(c => c.measures === m)?.descriptor ?? preset ?? null;
    // A new temperature Range starts in the user's own scale.
    const defaultUnit = m => {
        const units = unitsFor(descriptorOf(m));
        if (units.includes('°F') && settings?.temperature === 'F') return '°F';
        return units[0] ?? null;
    };

    const [kind,        setKind]        = useState(initialKind);
    const time = kind === RANGE_KIND.TIME;
    const [name,        setName]        = useState(initialRange?.name ?? '');
    const [measures,    setMeasures]    = useState(initialMeasures);
    // From a state's own line in the Readings sheet, that state.
    const [timedValue,  setTimedValue]  = useState(initialRange?.timed_value ?? preset?.timed_value
        ?? (preset?.states?.length === 1 ? preset.states[0] : null));
    const [unit,        setUnit]        = useState(initialRange?.unit
        ?? (initialMeasures && initialKind === RANGE_KIND.READING ? defaultUnit(initialMeasures) : null));
    const [settle,      setSettle]      = useState(initialRange?.settle ? String(initialRange.settle) : '');
    const [description, setDescription] = useState(initialRange?.description ?? '');
    // ★ A LEVEL IS A NUMBER, 0 (normal) to 5 (worst), and a band is NAMED by
    // the user — a new band starts blank, and saving asks for a name. The
    // level words (Good … Extremely poor) were air-quality words; on a door
    // "Left Open" read as "Poor", and a band left at its default was named by
    // the very word its level showed.
    const [bands,       setBands]       = useState(() => initialRange
        ? sortedBands(initialRange).map(bandForm)
        : [bandForm({ name: '', level: 0 }, 0), bandForm({ name: '', level: 3 }, 1)]);
    // The readings that use it: null until a saved Range's list has arrived.
    const [wearers,     setWearers]     = useState(isNew ? (attachTo ?? []) : null);
    const [measuresOpen, setMeasuresOpen] = useState(false);
    const [levelFor,    setLevelFor]    = useState(null);   // band index whose level sheet is open
    const [dwellFor,    setDwellFor]    = useState(null);   // band index whose dwell sheet is open
    const [endFor,      setEndFor]      = useState(null);   // time Range: band index whose end sheet is open
    const [statesOpen,  setStatesOpen]  = useState(false);
    const [addOpen,     setAddOpen]     = useState(false);
    const addSnapshot = useRef(null);                   // the list as it was when "Add" opened
    const [saving,      setSaving]      = useState(false);
    const [focusEnd,    setFocusEnd]    = useState(null);   // key of a band whose end input wants the cursor

    const loadedSig     = useRef(rangeSig(kind, name, measures, timedValue, unit, settle, description, bands));
    const loadedWearers = useRef(JSON.stringify(wearers));
    useEffect(() => {
        if (isNew || !open) return;
        let live = true;
        send(COMMANDS.RANGE_GET, { range_cid })
            .then(res => {
                if (!live) return;
                const cids = res.range?.value_cids ?? [];
                loadedWearers.current = JSON.stringify(cids);
                setWearers(cids);
            })
            .catch(e => showToast?.(e?.message || t('range.problem_unknown')));
        return () => { live = false; };
    }, [range_cid, open]); // eslint-disable-line react-hooks/exhaustive-deps

    const isDirty = open && (rangeSig(kind, name, measures, timedValue, unit, settle, description, bands) !== loadedSig.current
        || JSON.stringify(wearers) !== loadedWearers.current);
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        bodyKey: 'range.discard_body',
    });

    const descriptor = measures && !time ? descriptorOf(measures) : null;
    const units      = descriptor ? unitsFor(descriptor) : [];

    // A Range starts over when its kind changes: what it measures, the state
    // it times and who uses it all belong to the kind.
    function switchKind(next) {
        if (next === kind) return;
        setKind(next);
        setMeasures(null);
        setTimedValue(null);
        setUnit(null);
        setSettle('');
        setWearers([]);
        setBands(prev => prev.map(b => ({ ...b, lower_bound: '', dwell_seconds: null })));
    }

    function setBand(i, patch) {
        setBands(prev => prev.map((b, j) => j === i ? { ...b, ...patch } : b));
    }

    function setLevel(i, level) {
        setBand(i, { level });
    }

    // Insert a band after band i: it splits band i, taking over band i's old
    // end, and band i's end is left empty — the cursor goes there, since the
    // split point is the one number the user has to give.
    function insertAfter(i) {
        setFocusEnd(bands[i].key);
        setBands(prev => {
            const level = prev[i].level;
            const added = bandForm({ name: '', level }, prev.length);
            return [...prev.slice(0, i + 1), added, ...prev.slice(i + 1)];
        });
    }
    useEffect(() => {
        if (!focusEnd) return;
        document.querySelector(`[data-end-of="${focusEnd}"]`)?.focus();
        setFocusEnd(null);
    }, [focusEnd]);

    // Switching the unit rewrites every number in it, so each keeps its meaning.
    function switchUnit(next) {
        if (next === unit) return;
        const convert = (s, difference) => {
            const v = parseFloat(s);
            if (!Number.isFinite(v)) return s;
            const out = convertRangeUnit(v, descriptor, unit, next, { difference });
            return out == null ? s : round1(out);
        };
        setBands(prev => prev.map(b => ({ ...b, lower_bound: convert(b.lower_bound, false) })));
        setSettle(prev => convert(prev, true));
        setUnit(next);
    }

    // ── The preview ─────────────────────────────────────────────────────────
    // The bands as typed, in the shape bandForValue takes. A band not yet saved
    // has no id, so each is known here by its place.
    const previewRange = {
        settle: parseFloat(settle) || 0,
        bands:  bands.map((b, i) => ({
            band_id: i, sort: i + 1, name: b.name, level: b.level,
            lower_bound: i === 0 ? null : parseFloat(b.lower_bound),
        })),
    };
    const previewBand = reading => {
        // A state is in a band only while it is the timed one, by how long it
        // has lasted — known only for a reading this Range is already timing.
        if (time) {
            const since = reading.band?.range_cid === range_cid ? reading.band?.since : null;
            if (String(reading.value) !== timedValue || !since) return null;
            const i = bandForValue(previewRange, (Date.now() - new Date(since).getTime()) / 1000);
            return i == null ? null : { name: bands[i].name || t('range.band_name_placeholder'), level: bands[i].level };
        }
        const value = toRangeUnit(reading?.value, readingDescriptor(reading), unit);
        // Settle counts from the band it is in now, when that band is still here.
        const now = reading.band?.range_cid === range_cid
            ? bands.findIndex(b => b.band_id != null && b.band_id === reading.band.band_id)
            : -1;
        const i = bandForValue(previewRange, value, now >= 0 ? now : null);
        return i == null ? null : { name: bands[i].name || t('range.band_name_placeholder'), level: bands[i].level };
    };
    // The last band has no end: it is everything from its start up.
    const openTop = () => {
        const from = parseFloat(bands.at(-1).lower_bound);
        if (time) return t('range.time_span_above', { from: Number.isFinite(from) ? formatDurationHMS(from) : '…' });
        return t('range.span_above', { from: Number.isFinite(from) ? from : '…', unit: unit ?? '' });
    };

    // ── Used by ─────────────────────────────────────────────────────────────
    const readings   = houseReadings(devices);
    const readingOf  = cid => readings.find(r => readingCid(r) === cid) ?? null;
    const placeName  = r => (r.device?.is_kit ? Label.device(r.device) : Label.service(r.service, r.device)).qualified;
    // A group wears a Range for its members: named as the group, with how many.
    const groupOf    = cid => devices.find(d => d.is_group && d.device_cid === baseCid(cid)) ?? null;
    const wearerName = cid => {
        const r = readingOf(cid);
        const g = r ? null : groupOf(cid);
        if (g) return `${Label.fromCid(cid).qualified} (${g.services?.length ?? 0})`;
        if (!r) return Label.fromCid(cid).qualified;
        return r.calc_cid ? `${r.name} · ${placeName(r)}` : placeName(r);
    };
    // What "Add readings" offers: every reading this Range fits.
    const fitting = measures
        ? readings.filter(r => !attachProblem({ kind, measures, unit, timed_value: timedValue }, readingDescriptor(r)))
        : [];
    const rangeName = cid => ranges.find(R_ => R_.range_cid === cid)?.name ?? null;

    function toggleWearer(cid) {
        setWearers(prev => prev.includes(cid) ? prev.filter(c => c !== cid) : [...prev, cid]);
    }

    // The watches a save would leave needing a band — the bands they fire on
    // were taken out. The server answers with them instead of saving; the
    // save goes ahead only once the user has seen them.
    const [losing, setLosing] = useState(null);

    async function handleSave(confirmed = false) {
        setLosing(null);
        const Range_ = {
            kind, name, measures, unit,
            timed_value: time ? timedValue : null,
            settle: settle === '' || time ? 0 : parseFloat(settle),
            description,
            bands: bands.map(bandWire),
        };
        const problem = rangeProblem(Range_);
        if (problem) { showToast?.(t(problem)); return; }

        // "Used by" goes only when it is known and the user may change it.
        const sendWearers = canAttach && wearers != null;
        setSaving(true);
        try {
            const res = isNew
                ? await send(COMMANDS.RANGE_CREATE, { ...Range_, attach_to: sendWearers && wearers.length ? wearers : undefined })
                : await send(COMMANDS.RANGE_UPDATE, { range_cid, ...Range_, value_cids: sendWearers ? wearers : undefined,
                                                      confirmed });
            if (res.confirm_required) { setLosing(res.watches ?? []); return; }
            onSaved?.(res.range);
            if (navGuardRef) navGuardRef.current = null;
            onClose();
        } catch (e) {
            // A refusal from the rule arrives as its i18n key.
            const msg = e?.message ?? '';
            showToast?.(msg.startsWith('range.') ? t(msg) : (msg || t('common.save_failed')));
        } finally {
            setSaving(false);
        }
    }

    return (
        <Page open={open} title={isNew ? t('range.title_new') : t('range.title_edit')}
            onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={() => handleSave()} disabled={saving || !isDirty}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }>
            <ModalConfirm
                open={!!losing}
                danger={false}
                title={t('range.bands_in_use_title')}
                confirmLabel={t('common.save')}
                body={<ImpactList heading={t('range.bands_in_use')} items={losing} keyOf={x => x.watch_cid} />}
                onConfirm={() => handleSave(true)}
                onCancel={() => setLosing(null)}
            />
            <main className="card-grid">
                <div className="editor-content">

                    <div className="separator-line">
                        <div className="field">
                            <label className="font-sm dim">{t('range.name_label')}</label>
                            <NameInput value={name} onChange={setName} placeholder={t('range.name_placeholder')} />
                        </div>

                        {/* Measures a reading, or times a state — chosen once. */}
                        {isNew && !preset && (
                            <div className="drawer-item drawer-item--spread">
                                <span className="dim">{t('range.kind_label')}</span>
                                <span className="row wrap gap-xs">
                                    {[RANGE_KIND.READING, RANGE_KIND.TIME].map(k => (
                                        <button key={k} className={`btn ${kind === k ? 'btn-primary' : 'btn-secondary'}`}
                                                aria-pressed={kind === k} onClick={() => switchKind(k)}>
                                            {t(`range.kind_${k}`)}
                                        </button>
                                    ))}
                                </span>
                            </div>
                        )}

                        {/* What it measures — chosen once. */}
                        {!time && (
                            <div className={`drawer-item drawer-item--spread${isNew && !preset ? ' pointer' : ''}`}
                                 onClick={isNew && !preset ? () => setMeasuresOpen(true) : undefined}>
                                <span className="dim">{t('range.measures_label')}</span>
                                <span className="row">
                                    <span className="font-md">{measures ? measuresLabel(measures, devices, t) : t('range.measures_pick')}</span>
                                    {isNew && !preset && <ForwardIcon />}
                                </span>
                            </div>
                        )}

                        {/* The state it times — chosen once. */}
                        {time && (
                            <div className={`drawer-item drawer-item--spread${isNew ? ' pointer' : ''}`}
                                 onClick={isNew ? () => setStatesOpen(true) : undefined}>
                                <span className="dim">{t('range.times_label')}</span>
                                <span className="row">
                                    <span className="font-md">
                                        {timedValue
                                            ? states.find(o => o.measures === measures && o.timed_value === timedValue)?.label
                                                ?? formatPascalCase(timedValue)
                                            : t('range.measures_pick')}
                                    </span>
                                    {isNew && <ForwardIcon />}
                                </span>
                            </div>
                        )}

                        {units.length > 1 && (
                            <div className="drawer-item drawer-item--spread">
                                <span className="dim">{t('range.unit_label')}</span>
                                <span className="row gap-xs">
                                    {units.map(u => (
                                        <button key={u} className={`btn ${unit === u ? 'btn-primary' : 'btn-secondary'}`}
                                                aria-pressed={unit === u} onClick={() => switchUnit(u)}>{u}</button>
                                    ))}
                                </span>
                            </div>
                        )}
                    </div>

                    {/* The bands, lowest first. Each is set by its end; the last
                        has none — it is everything from its start up. */}
                    <div className="separator-line">
                        <div className="drawer-item font-md dim">{t(time ? 'range.time_bands_hint' : 'range.bands_hint')}</div>
                        {bands.map((b, i) => (
                            <Fragment key={b.key}>
                            {/* Each band is a card that slides left to delete, like a
                                record anywhere else; held by its labels, since its
                                inputs and buttons answer their own taps. A Range keeps
                                two bands, so the last two still slide but say why. */}
                            <SwipeRow className="card col gap-sm"
                                undo={bands.length > 2}
                                onDelete={bands.length > 2
                                    ? () => setBands(prev => prev.filter(x => x.key !== b.key))
                                    : () => showToast?.(t('range.problem_two_bands'))}>
                                {/* Each band sets where it ENDS, which is where the next one
                                    starts — so the input is the next band's lower_bound.
                                    The words never wrap; the input gives up the width. */}
                                {i < bands.length - 1 && time && (
                                    <div className="row gap-sm">
                                        <span className="font-lg dim shrink-0">{i === 0
                                            ? t('range.time_end_under')
                                            : t('range.time_end_from', { from: _durationText(bands[i].lower_bound) })}</span>
                                        <button className="sheet-trigger name-edit" onClick={() => setEndFor(i)}>
                                            <span className={bands[i + 1].lower_bound ? undefined : 'sheet-trigger-placeholder'}>
                                                {bands[i + 1].lower_bound
                                                    ? _durationText(bands[i + 1].lower_bound)
                                                    : t('range.measures_pick')}
                                            </span>
                                            <span className="sheet-trigger-arrow">▾</span>
                                        </button>
                                    </div>
                                )}
                                {time && i === bands.length - 1 && <span className="font-lg dim">{openTop()}</span>}
                                {!time && (i < bands.length - 1
                                    ? (
                                        <label className="row gap-sm">
                                            <span className="font-lg dim shrink-0">{i === 0
                                                ? t('range.end_below')
                                                : t('range.end_from', { from: bands[i].lower_bound || '…' })}</span>
                                            <input type="number" inputMode="decimal" className="name-edit font-md grow"
                                                   data-end-of={b.key}
                                                   value={bands[i + 1].lower_bound}
                                                   onChange={e => setBand(i + 1, { lower_bound: e.target.value })} />
                                            {unit && <span className="font-lg dim shrink-0">{unit}</span>}
                                        </label>
                                    )
                                    : <span className="font-lg dim">{openTop()}</span>)}
                                {!time && (
                                <div className="row gap-sm">
                                    <span className="font-sm dim shrink-0">{t('range.dwell_label')}</span>
                                    {/* name-edit: the inline field's padding, so it sits as
                                        snug as the band name under it. */}
                                    <button className="sheet-trigger name-edit" onClick={() => setDwellFor(i)}>
                                        <span className={b.dwell_seconds ? undefined : 'sheet-trigger-placeholder'}>
                                            {b.dwell_seconds ? formatDurationHMS(b.dwell_seconds) : t('range.dwell_none')}
                                        </span>
                                        <span className="sheet-trigger-arrow">▾</span>
                                    </button>
                                </div>
                                )}
                                <div className="row gap-sm">
                                    <span className="font-sm dim shrink-0">{t('range.level_label')}</span>
                                    <button className="reading-tag font-sm" data-level={b.level}
                                            onClick={() => setLevelFor(i)}>
                                        {b.level} ▾
                                    </button>
                                </div>
                                <div className="row">
                                    <span className="font-sm dim shrink-0">{t('range.band_name_label')}</span>
                                    <NameInput size="md" value={b.name} placeholder={t('range.band_name_placeholder')}
                                               onChange={name => setBand(i, { name })} />
                                </div>
                            </SwipeRow>
                            {/* Between two bands: insert one here, splitting the band above. */}
                            {i < bands.length - 1 && (
                                <div className="row px-md">
                                    <button className="btn btn-icon" title={t('range.insert_band')}
                                            onClick={() => insertAfter(i)}>
                                        <AddIcon />
                                    </button>
                                </div>
                            )}
                            </Fragment>
                        ))}
                        <div className="drawer-item pointer"
                             onClick={() => setBands(prev => {
                                 const level = Math.min(5, (prev.at(-1)?.level ?? 0) + 1);
                                 return [...prev, bandForm({ name: '', level }, prev.length)];
                             })}>
                            <AddIcon />{t('range.add_band')}
                        </div>
                    </div>

                    {/* Used by — each reading with the band it falls in under the
                        bands as typed. */}
                    <div className="separator-line">
                        <div className="drawer-item font-md dim">{t('range.used_by_label')}</div>
                        {wearers == null
                            ? <p className="status-loading">{t('common.loading')}</p>
                            : (
                                <>
                                    {wearers.length === 0 && (
                                        <p className="font-sm dim px-md">{t('range.used_by_none')}</p>
                                    )}
                                    {wearers.length > 0 && (
                                        <p className="font-sm dim px-md">{t('range.used_by_hint')}</p>
                                    )}
                                    {wearers.map(cid => {
                                        const r    = readingOf(cid);
                                        const band = r ? previewBand(r) : null;
                                        const text = r ? readingValueText(r, settings) : '';
                                        const isGroupWearer = !r && !!groupOf(cid);
                                        return (
                                            <div key={cid} className="drawer-item drawer-item--spread">
                                                <span className="flex-1">{wearerName(cid)}</span>
                                                <span className="row gap-xs">
                                                    {!isGroupWearer && (
                                                        <span className="reading-tag font-sm"
                                                              data-level={band ? band.level : undefined}>
                                                            {text || t('calc.no_reading')}{band ? ` · ${band.name}` : ''}
                                                        </span>
                                                    )}
                                                    {canAttach && (
                                                        <button className="btn btn-icon" title={t('range.remove_reading')}
                                                                onClick={() => toggleWearer(cid)}>
                                                            <DeleteIcon />
                                                        </button>
                                                    )}
                                                </span>
                                            </div>
                                        );
                                    })}
                                    {canAttach && measures && (
                                        <div className="drawer-item pointer"
                                             onClick={() => { addSnapshot.current = wearers; setAddOpen(true); }}>
                                            <AddIcon />{t('range.used_by_add')}
                                        </div>
                                    )}
                                </>
                            )}
                    </div>

                    <div className="separator-line">
                        {!time && (
                            <div className="field">
                                <label className="row gap-sm">
                                    <span className="font-sm dim shrink-0">{t('range.settle_label', { unit: unit ?? '' })}</span>
                                    <input type="number" inputMode="decimal" className="name-edit font-md grow"
                                           value={settle} placeholder="0"
                                           onChange={e => setSettle(e.target.value)} />
                                </label>
                                <span className="font-sm dim">{t('range.settle_hint')}</span>
                            </div>
                        )}

                        <div className="field">
                            <label className="font-sm dim">{t('common.description_optional')}</label>
                            <input type="text" value={description} placeholder={t('range.description_placeholder')}
                                   onChange={e => setDescription(e.target.value)} />
                        </div>
                    </div>

                    {!isNew && (
                        <EditorFooter
                            send={send}
                            onError={showToast}
                            command={COMMANDS.RANGE_DELETE}
                            idParams={{ range_cid }}
                            itemName={name || initialRange?.name}
                            title={t('range.delete_title')}
                            renderImpacts={r => (
                                <>
                                    <ImpactList heading={t('range.delete_worn_by')}
                                                items={r.readings} keyOf={x => x.value_cid} />
                                    <ImpactList heading={t('range.delete_watches')}
                                                items={r.watches} keyOf={x => x.watch_cid} />
                                </>
                            )}
                            navGuardRef={navGuardRef}
                            onDeleted={onClose}
                        />
                    )}
                </div>
            </main>

            <BottomSheet
                open={measuresOpen}
                title={t('range.measures_label')}
                options={choices.map(c => ({ value: c.measures, label: c.label }))}
                value={measures}
                searchable
                onSelect={m => { setMeasures(m); setUnit(defaultUnit(m)); setWearers([]); }}
                onClose={() => setMeasuresOpen(false)}
            />

            <BottomSheet
                open={statesOpen}
                title={t('range.times_label')}
                options={states.map(o => ({ value: o.key, label: o.label }))}
                value={measures && timedValue ? `${measures}|${timedValue}` : null}
                searchable
                onSelect={key => {
                    const o = states.find(x => x.key === key);
                    if (!o) return;
                    // Another reading kind's state fits other readings.
                    if (o.measures !== measures && !preset) setWearers([]);
                    setMeasures(o.measures);
                    setTimedValue(o.timed_value);
                }}
                onClose={() => setStatesOpen(false)}
            />

            {/* A time band's end: how long into the state the next band starts. */}
            <BottomSheet
                open={endFor != null}
                title={t('range.time_end_label')}
                onClose={() => setEndFor(null)}
            >
                {endFor != null && bands[endFor + 1] && (
                    <div className="col gap-sm px-md pb-md">
                        <DurationPicker value={parseInt(bands[endFor + 1].lower_bound, 10) || 0} maxHours={MAX_DWELL_HOURS}
                                        onChange={sec => setBand(endFor + 1, { lower_bound: sec > 0 ? String(sec) : '' })} />
                    </div>
                )}
            </BottomSheet>

            {/* Each level drawn as the shade it gives a tag. */}
            <BottomSheet
                open={levelFor != null}
                title={t('range.level_sheet_title')}
                options={LEVELS.map(level => ({
                    value: level,
                    label: <span className="reading-tag" data-level={level}>{level}</span>,
                }))}
                value={levelFor != null ? bands[levelFor]?.level : null}
                onSelect={level => setLevel(levelFor, level)}
                onClose={() => setLevelFor(null)}
            />

            {/* Must stay: applied as the wheels turn; zero is no wait. */}
            <BottomSheet
                open={dwellFor != null}
                title={t('range.dwell_label')}
                onClose={() => setDwellFor(null)}
            >
                {dwellFor != null && bands[dwellFor] && (
                    <div className="col gap-sm px-md pb-md">
                        <span className="font-sm dim">{t('range.dwell_hint')}</span>
                        <DurationPicker value={bands[dwellFor].dwell_seconds ?? 0} maxHours={MAX_DWELL_HOURS}
                                        onChange={s => setBand(dwellFor, { dwell_seconds: s > 0 ? s : null })} />
                    </div>
                )}
            </BottomSheet>

            <BottomSheet
                open={addOpen}
                title={t('range.used_by_add')}
                multiSelect
                searchable
                options={fitting.map(r => {
                    const cid   = readingCid(r);
                    // The Range this one would replace: the reading's own, or
                    // for a state, the one timing the same state.
                    const held  = time ? rangeTiming(r, timedValue)?.range_cid : r.band?.range_cid;
                    const other = held && held !== range_cid ? rangeName(held) : null;
                    return {
                        value: cid,
                        label: other ? `${wearerName(cid)} · ${t('range.now_on', { name: other })}` : wearerName(cid),
                    };
                })}
                values={wearers ?? []}
                onSelect={toggleWearer}
                onClose={() => setAddOpen(false)}
                onCancel={() => { setWearers(addSnapshot.current); setAddOpen(false); }}
            />

            {dirtyModal}
        </Page>
    );
}
