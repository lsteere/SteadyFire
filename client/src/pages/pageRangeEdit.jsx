// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageRangeEdit.jsx
// ============================================================================
// Full-screen editor for one Range: its name, what it measures, the unit its
// numbers are in, how far a reading must fall back before it leaves a band
// (settle), and its bands — each a name, a level 0–5, the value it starts at,
// and optionally how long a reading must stay before it counts (dwell).
//
// What a Range measures is chosen once, when it is made: the readings wearing
// it were fitted to it. Opened from a reading's Range picker ("＋ New range…")
// it arrives with that reading's measure and unit already chosen, and the save
// puts it on that reading in the same trip (attach_to).
//
// The rule the save refuses with is shared/Ranges.js rangeProblem — the editor
// asks it first, so a Range that cannot be saved says so here, in the same
// words.
// ============================================================================

import { useState, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { CALC_KINDS } from '../../../shared/Calc.js';
import { LEVELS, unitsFor, rangeProblem, sortedBands } from '../../../shared/Ranges.js';
import { SaveIcon, AddIcon, DeleteIcon, ForwardIcon } from '../utils/Icons.jsx';
import Page         from '../parts/page.jsx';
import NameInput    from '../parts/nameInput.jsx';
import BottomSheet  from '../parts/bottomSheet.jsx';
import EditorFooter, { ImpactList } from '../parts/editorFooter.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { measuresOptions, measuresLabel } from '../utils/attributes.js';
import { useT }    from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';

// A band as the form holds it: numbers as the strings being typed.
function bandForm(B_, i) {
    return {
        key:         `b${B_?.band_id ?? i}-${i}`,
        band_id:     B_?.band_id ?? null,
        name:        B_?.name ?? '',
        level:       B_?.level ?? 0,
        lower_bound: B_?.lower_bound != null ? String(B_.lower_bound) : '',
        dwell_hours: B_?.dwell_seconds ? String(+(B_.dwell_seconds / 3600).toFixed(2)) : '',
    };
}

// A band as the server takes it.
function bandWire(F_, i) {
    const hours = parseFloat(F_.dwell_hours);
    return {
        band_id:       F_.band_id,
        sort:          i + 1,
        name:          F_.name.trim(),
        level:         F_.level,
        lower_bound:   i === 0 ? null : parseFloat(F_.lower_bound),
        dwell_seconds: Number.isFinite(hours) && hours > 0 ? Math.round(hours * 3600) : null,
    };
}

function rangeSig(name, measures, unit, settle, description, bands) {
    return JSON.stringify([name.trim(), measures, unit, settle, description.trim(),
        bands.map(b => [b.name, b.level, b.lower_bound, b.dwell_hours])]);
}

// Every kind of reading a Range can measure: the house's readings, plus each
// calculated kind, so a Range can be made before the reading that will wear it.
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
    devices = [], send, showToast, onSaved, onClose, navGuardRef, active,
}) {
    const { t }        = useT();
    const { settings } = useUser();
    const isNew        = !initialRange?.range_cid;
    const range_cid    = initialRange?.range_cid ?? null;

    const choices = measureChoices(devices, t);
    const initialMeasures = initialRange?.measures ?? preset?.measures ?? null;
    const descriptorOf = m => choices.find(c => c.measures === m)?.descriptor ?? preset ?? null;
    // A new temperature Range starts in the user's own scale.
    const defaultUnit = m => {
        const units = unitsFor(descriptorOf(m));
        if (units.includes('°F') && settings?.temperature === 'F') return '°F';
        return units[0] ?? null;
    };

    const [name,        setName]        = useState(initialRange?.name ?? '');
    const [measures,    setMeasures]    = useState(initialMeasures);
    const [unit,        setUnit]        = useState(initialRange?.unit ?? (initialMeasures ? defaultUnit(initialMeasures) : null));
    const [settle,      setSettle]      = useState(initialRange?.settle ? String(initialRange.settle) : '');
    const [description, setDescription] = useState(initialRange?.description ?? '');
    const [bands,       setBands]       = useState(() => initialRange
        ? sortedBands(initialRange).map(bandForm)
        : [bandForm({ name: t('range.default_band_normal'), level: 0 }, 0), bandForm({ name: '', level: 3 }, 1)]);
    const [measuresOpen, setMeasuresOpen] = useState(false);
    const [saving,      setSaving]      = useState(false);
    const [saveError,   setSaveError]   = useState(null);

    const loadedSig = useRef(rangeSig(name, measures, unit, settle, description, bands));
    const isDirty = open && rangeSig(name, measures, unit, settle, description, bands) !== loadedSig.current;
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        bodyKey: 'range.discard_body',
    });

    const units = measures ? unitsFor(descriptorOf(measures)) : [];

    function setBand(i, patch) {
        setBands(prev => prev.map((b, j) => j === i ? { ...b, ...patch } : b));
    }

    async function handleSave() {
        const Range_ = {
            name, measures, unit,
            settle: settle === '' ? 0 : parseFloat(settle),
            description,
            bands: bands.map(bandWire),
        };
        const problem = rangeProblem(Range_);
        if (problem) { setSaveError(t(problem)); return; }

        setSaving(true);
        setSaveError(null);
        try {
            const res = isNew
                ? await send(COMMANDS.RANGE_CREATE, { ...Range_, attach_to: attachTo ?? undefined })
                : await send(COMMANDS.RANGE_UPDATE, { range_cid, ...Range_ });
            onSaved?.(res.range);
            if (navGuardRef) navGuardRef.current = null;
            onClose();
        } catch (e) {
            // A refusal from the rule arrives as its i18n key.
            const msg = e?.message ?? '';
            setSaveError(msg.startsWith('range.') ? t(msg) : (msg || t('common.save_failed')));
        } finally {
            setSaving(false);
        }
    }

    return (
        <Page open={open} title={isNew ? t('range.title_new') : t('range.title_edit')}
            onClose={onClose}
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
                            <label className="font-sm dim">{t('range.name_label')}</label>
                            <NameInput value={name} onChange={setName} placeholder={t('range.name_placeholder')} />
                        </div>

                        {/* What it measures — chosen once. */}
                        <div className={`drawer-item drawer-item--spread${isNew && !preset ? ' pointer' : ''}`}
                             onClick={isNew && !preset ? () => setMeasuresOpen(true) : undefined}>
                            <span className="dim">{t('range.measures_label')}</span>
                            <span className="row">
                                <span className="font-md">{measures ? measuresLabel(measures, devices, t) : t('range.measures_pick')}</span>
                                {isNew && !preset && <ForwardIcon />}
                            </span>
                        </div>

                        {units.length > 1 && (
                            <div className="drawer-item drawer-item--spread">
                                <span className="dim">{t('range.unit_label')}</span>
                                <span className="row gap-xs">
                                    {units.map(u => (
                                        <button key={u} className={`btn ${unit === u ? 'btn-primary' : 'btn-secondary'}`}
                                                aria-pressed={unit === u} onClick={() => setUnit(u)}>{u}</button>
                                    ))}
                                </span>
                            </div>
                        )}

                        <div className="field">
                            <label className="font-sm dim">{t('range.settle_label', { unit: unit ?? '' })}</label>
                            <input type="number" inputMode="decimal" value={settle} placeholder="0"
                                   onChange={e => setSettle(e.target.value)} />
                            <span className="font-sm dim">{t('range.settle_hint')}</span>
                        </div>

                        <div className="field">
                            <label className="font-sm dim">{t('common.description_optional')}</label>
                            <input type="text" value={description} placeholder={t('range.description_placeholder')}
                                   onChange={e => setDescription(e.target.value)} />
                        </div>
                    </div>

                    {/* The bands, lowest first. The first has no starting value:
                        it is everything below the second. */}
                    <div className="separator-line">
                        <div className="drawer-item font-md dim">{t('range.bands_hint')}</div>
                        {bands.map((b, i) => (
                            <div key={b.key} className="col gap-sm px-md pb-md">
                                <div className="row">
                                    <input type="text" className="flex-1" value={b.name}
                                           placeholder={t('range.band_name_placeholder')}
                                           onChange={e => setBand(i, { name: e.target.value })} />
                                    {bands.length > 2 && (
                                        <button className="btn btn-icon" title={t('range.remove_band')}
                                                onClick={() => setBands(prev => prev.filter((_, j) => j !== i))}>
                                            <DeleteIcon />
                                        </button>
                                    )}
                                </div>
                                <div className="row wrap gap-xs">
                                    {LEVELS.map(level => (
                                        <button key={level} className="reading-tag font-sm" data-level={level}
                                                aria-pressed={b.level === level}
                                                onClick={() => setBand(i, { level })}>
                                            {b.level === level ? '✓ ' : ''}{t(`range.level_${level}`)}
                                        </button>
                                    ))}
                                </div>
                                <div className="row wrap gap-md">
                                    {i === 0
                                        ? <span className="font-sm dim">{t('range.first_band_hint')}</span>
                                        : (
                                            <label className="field">
                                                <span className="font-sm dim">{t('range.from_label', { unit: unit ?? '' })}</span>
                                                <input type="number" inputMode="decimal" value={b.lower_bound}
                                                       onChange={e => setBand(i, { lower_bound: e.target.value })} />
                                            </label>
                                        )}
                                    <label className="field">
                                        <span className="font-sm dim">{t('range.dwell_label')}</span>
                                        <input type="number" inputMode="decimal" value={b.dwell_hours} placeholder="0"
                                               onChange={e => setBand(i, { dwell_hours: e.target.value })} />
                                    </label>
                                </div>
                            </div>
                        ))}
                        <div className="drawer-item pointer"
                             onClick={() => setBands(prev => [...prev, bandForm({ name: '', level: Math.min(5, (prev.at(-1)?.level ?? 0) + 1) }, prev.length)])}>
                            <AddIcon />{t('range.add_band')}
                        </div>
                    </div>

                    {saveError && <p className="status-error">{saveError}</p>}

                    {!isNew && (
                        <EditorFooter
                            send={send}
                            onError={showToast}
                            command={COMMANDS.RANGE_DELETE}
                            idParams={{ range_cid }}
                            itemName={name || initialRange?.name}
                            title={t('range.delete_title')}
                            renderImpacts={r => (
                                <ImpactList heading={t('range.delete_worn_by')}
                                            items={r.readings} keyOf={x => x.value_cid} />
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
                onSelect={m => { setMeasures(m); setUnit(defaultUnit(m)); }}
                onClose={() => setMeasuresOpen(false)}
            />

            {dirtyModal}
        </Page>
    );
}
