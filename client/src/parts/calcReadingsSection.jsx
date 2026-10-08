// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// calcReadingsSection.jsx — a service's "Calculated readings" card
// ============================================================================
// A calculated reading is a value no device sends, computed from readings that
// devices do send: dew point and dew point gap from a temperature and a
// humidity (design/Ranges_Design.md §5). This card lists every reading the
// host shows, and adds new ones through a short walk of sheets: what kind →
// each input reading → a name.
//
// ★ THE HOST IS A SERVICE OR A KIT, AND INPUTS COME FROM ITS OWN SERVICES — the
// service itself, or the kit's members. A reading that needs two services needs
// them combined into a kit (design/Ranges_Design.md §5.5). The server refuses
// anything else. A step with only one choice is not asked.
//
// ★ "COMBINE THEM?" When this service cannot make a reading alone but it can
// together with its device's other services (a YoLink sensor reports
// temperature and humidity on two), the card says so and offers to combine
// them into a kit — the only way that reading can exist. `siblings` are those
// other services, already free of any kit; `onCombine` does the combining.
//
// Inputs are not editable afterwards. The reading's history was computed from
// them, so a different input is a different reading: delete it and add another.
// A tap renames.
// ============================================================================

import { useState } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { useFeature } from '../hooks/useFeature.js';
import { CALC_KINDS } from '../../../shared/Calc.js';
import { serviceRows } from '../utils/labels.js';
import { formatAttributeValue } from '../utils/display.js';
import BottomSheet  from './bottomSheet.jsx';
import SwipeRow     from './swipeRow.jsx';
import CollapseCard from './collapseCard.jsx';
import HelpButton, { HelpBody } from './helpBody.jsx';
import { AddIcon, serviceImageKey } from '../utils/Icons.jsx';
import { deviceOrGroupOption } from './deviceComponents.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useUser }  from '../context/UserContext.js';

// The walk: NONE, KIND, then one INPUT step per role of the chosen kind, then
// NAME. `role` indexes the kind's roles while step is INPUT.
const STEP = { NONE: 0, KIND: 1, INPUT: 2, NAME: 3 };

// The reading a service offers of this type, if any — the attribute cid an
// input stores. Telemetry only: a calculated reading is drawn as a chart.
function readingOf(svc, attr_type) {
    const a = (svc.primary_attrs || []).find(p => p.type === attr_type && p.is_telemetry && p.cluster_cid);
    return a ? `${a.cluster_cid}.${a.attribute_id}` : null;
}

/**
 * @param {string}   host_cid - the service's endpoint cid, or the kit's cid
 * @param {object}   device   - device-shaped, its `services` being exactly the
 *                              services the host may read from
 * @param {object[]} readings - the readings the host shows
 * @param {object[]} [siblings]  - the device's other services, none in a kit
 * @param {Function} [onCombine] - (services) → Promise; combines them into a kit
 */
export default function CalcReadingsSection({ host_cid, device, readings, send, siblings = [], onCombine = null }) {
    const { t }        = useT();
    const { user, settings } = useUser();
    const { service: labelService } = useLabel();

    const [step,    setStep]    = useState(STEP.NONE);
    const [kind,    setKind]    = useState(null);
    const [role,    setRole]    = useState(0);
    const [inputs,  setInputs]  = useState({});
    const [name,    setName]    = useState('');
    const [renaming, setRenaming] = useState(null);   // the reading being renamed
    const [busy,    setBusy]    = useState(false);
    const [error,   setError]   = useState(null);

    const canAdd    = canRun(user, COMMANDS.CALC_CREATE);
    const canRename = canRun(user, COMMANDS.CALC_UPDATE);
    const canDelete = canRun(user, COMMANDS.CALC_DELETE);
    const kitsOn    = useFeature('kits');
    const canCombine = !!onCombine && kitsOn && canAdd && canRun(user, COMMANDS.KIT_CREATE);

    if (!host_cid || !device) return null;

    const kindLabel = k => t(`calc.kind_${k}`);
    const Kind_     = kind ? CALC_KINDS[kind] : null;
    const Role_     = Kind_?.roles[role] ?? null;

    // The host's services that offer a reading of this type. The value is the
    // ATTRIBUTE cid, which is what an input stores. serviceRows over the host
    // alone, so the rows are labelled exactly as every other service picklist.
    // `over` is the device-shaped set to look in — the host's, unless asking
    // what combining with the siblings would make possible.
    const optionsFor = (attr_type, over = device) => serviceRows([over], {
        label:    labelService,
        imageKey: serviceImageKey,
        include:  s => readingOf(s, attr_type) != null,
    }).map(row => {
        const svc = over.services.find(s => s.endpoint_cid === row.endpoint_cid);
        return { ...deviceOrGroupOption(row), value: readingOf(svc, attr_type), endpoint_cid: svc.endpoint_cid };
    });

    // Is there already a reading of kind `k` on exactly these inputs?
    const exists = (k, picked) => (readings || []).some(r =>
        r.kind === k && (r.inputs || []).every(i => picked[i.role] === i.source_cid));

    // Can the walk still reach a combination of kind `k` that is not already
    // calculated, given the roles picked so far? Enumerated, because the sets
    // are one host's readings — a handful at most.
    function hasFree(k, i, picked, over = device) {
        const roles = CALC_KINDS[k].roles;
        if (i === roles.length) return !exists(k, picked);
        return optionsFor(roles[i].attr_type, over)
            .some(o => hasFree(k, i + 1, { ...picked, [roles[i].role]: o.value }, over));
    }

    // The choices at role `i`: only readings that still lead somewhere new.
    function optionsAt(k, i, picked) {
        const roles = CALC_KINDS[k].roles;
        return optionsFor(roles[i].attr_type)
            .filter(o => hasFree(k, i + 1, { ...picked, [roles[i].role]: o.value }));
    }

    // A kind is offered only while this host has a combination of readings
    // it is not already calculated from. The server refuses a duplicate too.
    const kinds = Object.keys(CALC_KINDS).filter(k => hasFree(k, 0, {}));
    const offerAdd = canAdd && kinds.length > 0;

    // What this service could make together with its device's other services,
    // when it can make nothing alone — and which services that takes.
    const wide = { ...device, services: [...device.services, ...siblings] };
    const combineKinds = canCombine && kinds.length === 0 && siblings.length > 0
        ? Object.keys(CALC_KINDS).filter(k => hasFree(k, 0, {}, wide))
        : [];
    const combineWith = [...new Set(combineKinds.flatMap(k => CALC_KINDS[k].roles
        .flatMap(r => optionsFor(r.attr_type, wide).map(o => o.endpoint_cid))))];
    const offerCombine = combineKinds.length > 0
        && combineWith.some(cid => siblings.some(s => s.endpoint_cid === cid));

    if (!offerAdd && !offerCombine && !(readings?.length)) return null;

    const inputOptions = Role_ ? optionsAt(kind, role, inputs) : [];

    function cancel() {
        setStep(STEP.NONE); setKind(null); setRole(0); setInputs({}); setName(''); setError(null);
    }

    // Move the walk on from role `from`, filling every role this host has
    // only one reading for without asking, then stopping at the first real
    // choice — or at the name, when there is none.
    function advance(k, from, picked) {
        const roles = CALC_KINDS[k].roles;
        let i = from;
        const next = { ...picked };
        while (i < roles.length) {
            const opts = optionsAt(k, i, next);
            if (opts.length !== 1) break;
            next[roles[i].role] = opts[0].value;
            i++;
        }
        setKind(k);
        setInputs(next);
        if (i < roles.length) { setRole(i); setStep(STEP.INPUT); return; }
        setName(kindLabel(k));
        setStep(STEP.NAME);
    }

    async function create() {
        setBusy(true); setError(null);
        try {
            await send(COMMANDS.CALC_CREATE, { name, kind, host_cid, inputs });
            cancel();
        } catch (e) {
            setError(e?.message || t('calc.create_failed'));
        } finally {
            setBusy(false);
        }
    }

    async function rename() {
        setBusy(true); setError(null);
        try {
            await send(COMMANDS.CALC_UPDATE, { calc_cid: renaming.calc_cid, name });
            setRenaming(null); setName('');
        } catch (e) {
            setError(e?.message || t('calc.rename_failed'));
        } finally {
            setBusy(false);
        }
    }

    async function combine() {
        setBusy(true); setError(null);
        try {
            await onCombine(wide.services.filter(s => combineWith.includes(s.endpoint_cid)));
        } catch (e) {
            setError(e?.message || t('calc.combine_failed'));
        } finally {
            setBusy(false);
        }
    }

    async function remove(calc_cid) {
        try { await send(COMMANDS.CALC_DELETE, { calc_cid }); }
        catch (e) { setError(e?.message || t('calc.delete_failed')); }
    }

    return (
        <>
        <CollapseCard
            title={t('calc.title')}
            defaultExpanded={true}
            persistKey="calc-readings"
            help={
                <HelpButton title={t('calc.title')}>
                    <HelpBody lead={t('help.calc.lead')} />
                </HelpButton>
            }
            headerRight={offerAdd && (
                <button className="btn btn-icon btn-icon--small ml-auto" title={t('calc.add')}
                        onClick={e => { e.stopPropagation(); cancel(); setStep(STEP.KIND); }}>
                    <AddIcon />
                </button>
            )}
        >
            <div className="px-md">
                {!readings?.length && !offerCombine && <p className="detail-empty">{t('calc.empty')}</p>}

                {offerCombine && (
                    <div className="col gap-sm py-sm">
                        <p className="font-md">
                            {t('calc.combine_lead', { kinds: combineKinds.map(kindLabel).join(', ') })}
                        </p>
                        <button className="btn btn-secondary" disabled={busy} onClick={combine}>
                            {busy ? t('common.loading') : t('calc.combine_button')}
                        </button>
                    </div>
                )}

                {(readings || []).map(r => (
                    <SwipeRow key={r.calc_cid} className="item-row item-row--compact"
                              onDelete={canDelete ? () => remove(r.calc_cid) : undefined}>
                        <div className={`item-header${canRename ? ' pointer' : ''}`}
                             onClick={canRename ? () => { setError(null); setName(r.name); setRenaming(r); } : undefined}>
                            <span className="font-md flex-1">{r.name}</span>
                            <span className="font-md">
                                {formatAttributeValue(r.value, r.type, settings, 1) ?? t('calc.no_reading')}
                            </span>
                            {/* What this kind of reading means — the number alone
                                does not say whether small is good or bad. */}
                            <HelpButton title={kindLabel(r.kind)}>
                                <HelpBody lead={t(`calc.info_${r.kind}`)} />
                            </HelpButton>
                        </div>
                        {/* The kind, only when the name does not already say it
                            — the default name IS the kind's words. */}
                        {r.name !== kindLabel(r.kind) && <div className="font-sm dim">{kindLabel(r.kind)}</div>}
                    </SwipeRow>
                ))}

                {error && step === STEP.NONE && !renaming && <p className="detail-empty">{error}</p>}
            </div>
        </CollapseCard>

            {/* ⚠ Every sheet in the walk dismisses through onCancel and leaves
                onClose a no-op: BottomSheet calls onSelect and then onClose in
                the same click, so a step advanced in onSelect and cleared in
                onClose would end the walk on the tap meant to continue it. */}

            {/* 1 — what kind of reading */}
            <BottomSheet
                open={step === STEP.KIND} title={t('calc.pick_kind')}
                options={kinds.map(k => ({ value: k, label: kindLabel(k) }))}
                onSelect={k => advance(k, 0, {})}
                onClose={() => {}}
                onCancel={cancel} />

            {/* 2 — each input, in the order the kind asks for them */}
            <BottomSheet
                open={step === STEP.INPUT && !!Role_}
                title={Role_ ? t(`calc.pick_${Role_.role}`) : ''}
                options={inputOptions} searchable
                value={Role_ ? inputs[Role_.role] : undefined}
                onSelect={cid => advance(kind, role + 1, { ...inputs, [Role_.role]: cid })}
                onClose={() => {}}
                onCancel={cancel} />

            {/* 3 — its name. The kind's own words are the default. */}
            <BottomSheet open={step === STEP.NAME} title={t('calc.name_title')} onClose={cancel}>
                <div className="col gap-md pt-sm px-lg pb-md">
                    <input type="text" value={name} placeholder={t('common.name_placeholder')}
                           onChange={e => setName(e.target.value)} />
                    <p className="font-sm dim">{t('calc.backfill_note')}</p>
                    {error && <p className="detail-empty">{error}</p>}
                    <button className="btn btn-primary" disabled={busy || !name.trim()} onClick={create}>
                        {busy ? t('common.loading') : t('common.save')}
                    </button>
                </div>
            </BottomSheet>

            {/* Rename */}
            <BottomSheet open={!!renaming} title={t('calc.rename_title')}
                         onClose={() => { setRenaming(null); setName(''); setError(null); }}>
                <div className="col gap-md pt-sm px-lg pb-md">
                    <input type="text" value={name} placeholder={t('common.name_placeholder')}
                           onChange={e => setName(e.target.value)} />
                    {error && <p className="detail-empty">{error}</p>}
                    <button className="btn btn-primary" disabled={busy || !name.trim()} onClick={rename}>
                        {busy ? t('common.loading') : t('common.save')}
                    </button>
                </div>
            </BottomSheet>
        </>
    );
}
