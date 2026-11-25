// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetConditions.jsx
// ============================================================================
// The walk that builds ONE sensor condition — which device, which reading,
// what it must be — as a chain of bottom sheets. Shared by the safety
// interlock rows and a routine's If step, which ask the identical question of
// the identical columns (target_cid, comparison_operator, internal_value,
// threshold_value) and are judged by the same matchesCondition on the server.
// Two copies of this walk were two chances to disagree about what a condition
// is; the watch editor's source form is the one copy left, because a source is
// edited in place with fire modes and holds this walk does not have.
//
// A discrete reading ends at VALUE — its rows carry the value, so one tap says
// "Closed" and the operator is `eq` and never asked. A numeric one needs the
// comparison spelled out first, which is why OPERATOR and NUMBER are two steps:
// Sheet renders `children` INSTEAD of `options`, so a sheet trying to be
// both shows only the children.
//
// A GROUP picked as the device adds one question — must EVERY member read this,
// or is ANY one enough — asked only when the caller allows groups at all.
//
// Handed the condition being CHANGED (`initial`), the walk is the same walk
// with that condition's choices marked on each sheet it reaches — and its
// numbers already typed, while the same reading and comparison are kept.
//
// ⚠ EVERY SHEET DISMISSES THROUGH onCancel, NOT onClose. Sheet calls
// onSelect and then onClose in the SAME click, so a walk that advances in
// onSelect and clears in onClose batches both and the clear wins — the next
// sheet never opens. onCancel is called INSTEAD of onClose for Cancel and
// overlay taps, so advancing and abandoning never share a callback.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { COMPARISONS, isRangeOperator } from '../../../shared/Severity.js';
import { isGroupCid, baseCid, parseId } from '../../../shared/cid.js';
import Sheet from './sheet.jsx';
import { CheckIcon, SaveIcon } from '../utils/Icons.jsx';
import { useT }    from '../context/I18nContext.jsx';
import { comparisonWords } from '../utils/labels.js';
import { watchAttrLabel } from '../utils/attributes.js';

const STEP = { NONE: 0, DEVICE: 1, ATTR: 2, VALUE: 3, OPERATOR: 4, NUMBER: 5, MEMBERS: 6 };

// A numeric reading offers every comparison, in the shared table's order.

/**
 * @param {object}   props
 * @param {boolean}  props.open          - start the walk (at the device sheet)
 * @param {object[]} props.deviceOptions - Sheet options; a group's value is its cid
 * @param {Function} props.send
 * @param {boolean}  [props.allowMembers] - ask every/any when a group is picked
 * @param {object}   props.titles        - { device, attr, value } sheet titles
 * @param {Function} props.onDone        - ({ target_cid, target_type, attribute_name,
 *                                          comparison_operator, internal_value,
 *                                          threshold_value, member_match }) => void
 * @param {Function} props.onCancel
 * @param {boolean}  [props.doneSaves]   - onDone WRITES the condition (the
 *                                         interlock card), so the number form's
 *                                         button is the floppy, not ✓
 * @param {object}   [props.initial]     - the condition being changed, or null
 *                                         when adding one
 * @param {Function} [props.pickedThrough] - endpoint cid → the option it is picked
 *                                         through (a kit member's kit), so the
 *                                         walk reopens on it; identity by default
 */
export default function ConditionSheets({ open, deviceOptions, send, allowMembers = false, titles, onDone, onCancel, doneSaves = false, initial = null, pickedThrough = cid => cid }) {
    const { t } = useT();
    const [step,  setStep]  = useState(STEP.NONE);
    const [attrs, setAttrs] = useState([]);
    const [draft, setDraft] = useState({});

    useEffect(() => {
        if (open) { setDraft({}); setAttrs([]); setStep(STEP.DEVICE); }
        else setStep(STEP.NONE);
    }, [open]);

    function cancel() { setStep(STEP.NONE); onCancel?.(); }

    // What `initial` chose at each step — only while the walk is still on the
    // path it took, so a different reading shows nothing marked.
    const Was_         = initial ?? {};
    const wasDevice    = Was_.target_cid
        ? (isGroupCid(baseCid(Was_.target_cid)) ? baseCid(Was_.target_cid) : pickedThrough(parseId(Was_.target_cid).endpoint_cid))
        : undefined;
    const sameReading  = !!initial && draft.target_cid === Was_.target_cid;

    // The one exit. A group asks its members question last, so every path
    // through the walk funnels here with the condition otherwise complete.
    function finish(condition) {
        if (allowMembers && condition.target_type === 'group') {
            setDraft(condition);
            setStep(STEP.MEMBERS);
            return;
        }
        setStep(STEP.NONE);
        onDone(condition);
    }

    async function pickDevice(value) {
        const group = isGroupCid(value);
        setDraft({ target_type: group ? 'group' : 'cluster' });
        try {
            const res = group
                ? await send(COMMANDS.WATCH_GET_GROUP_ATTRS,    { cluster_group_cid: value })
                : await send(COMMANDS.WATCH_GET_ENDPOINT_ATTRS, { endpoint_cid: value });
            setAttrs(res.attrs || []);
        } catch { setAttrs([]); }
        setStep(STEP.ATTR);
    }

    const seen = new Set();
    const attrOptions = attrs
        .filter(a => { if (seen.has(a.attribute_cid)) return false; seen.add(a.attribute_cid); return true; })
        .map(a => ({ value: a.attribute_cid, label: watchAttrLabel(a, t) }));

    const valueOptions = attrs
        .filter(a => a.attribute_cid === draft.target_cid && a.internal_value !== null)
        .map(a => ({ value: a.internal_value, label: a.display_name || a.internal_value }));

    const numberReady = draft.internal_value != null && draft.internal_value !== ''
        && (!isRangeOperator(draft.comparison_operator)
            || (draft.threshold_value != null && draft.threshold_value !== ''));

    return (
        <>
            <Sheet
                open={step === STEP.DEVICE} title={titles.device}
                options={deviceOptions} searchable
                value={wasDevice} scrollToActive
                onSelect={pickDevice}
                onClose={() => {}} onCancel={cancel} />

            {/* The fork is decided HERE, from the reading just picked: whether
                it has named values is a fact about that row. */}
            <Sheet
                open={step === STEP.ATTR} title={titles.attr}
                options={attrOptions} searchable
                value={Was_.target_cid}
                onSelect={v => {
                    // The reading's name rides along so a caller can say the
                    // condition as a sentence without a dictionary of its own.
                    const picked = attrs.find(a => a.attribute_cid === v);
                    setDraft(d => ({ ...d, target_cid: v, attribute_name: picked?.attribute_name ?? null }));
                    const discrete = attrs.some(a => a.attribute_cid === v && a.internal_value !== null);
                    setStep(discrete ? STEP.VALUE : STEP.OPERATOR);
                }}
                onClose={() => {}} onCancel={cancel} />

            <Sheet
                open={step === STEP.VALUE} title={titles.value}
                options={valueOptions}
                value={sameReading ? Was_.internal_value : undefined}
                onSelect={v => finish({ ...draft, comparison_operator: 'eq', internal_value: v, threshold_value: null })}
                onClose={() => {}} onCancel={cancel} />

            <Sheet
                open={step === STEP.OPERATOR} title={titles.value}
                options={COMPARISONS.map(({ op }) => ({ value: op, label: comparisonWords(t)(op) }))}
                value={sameReading ? Was_.comparison_operator : undefined}
                onSelect={op => {
                    const keep = sameReading && op === Was_.comparison_operator;
                    setDraft(d => ({ ...d, comparison_operator: op,
                                     internal_value:  keep ? Was_.internal_value  : null,
                                     threshold_value: keep ? Was_.threshold_value : null }));
                    setStep(STEP.NUMBER);
                }}
                onClose={() => {}} onCancel={cancel} />

            <Sheet
                open={step === STEP.NUMBER} title={titles.value}
                onClose={() => {}} onCancel={cancel}>
                <div className="drawer-item drawer-item--spread">
                    <input className="input" type="number" inputMode="decimal"
                           placeholder={t('interlock.value_placeholder')}
                           value={draft.internal_value ?? ''}
                           onChange={e => setDraft(d => ({ ...d, internal_value: e.target.value }))} />
                    {isRangeOperator(draft.comparison_operator) && (
                        <input className="input" type="number" inputMode="decimal"
                               placeholder={t('interlock.value_placeholder_upper')}
                               value={draft.threshold_value ?? ''}
                               onChange={e => setDraft(d => ({ ...d, threshold_value: e.target.value }))} />
                    )}
                    <button className="btn btn-icon shrink-0"
                            title={doneSaves ? t('common.save') : t('common.done')}
                            disabled={!numberReady}
                            onClick={() => finish({
                                ...draft,
                                threshold_value: isRangeOperator(draft.comparison_operator) ? draft.threshold_value : null,
                            })}>
                        {doneSaves ? <SaveIcon /> : <CheckIcon />}
                    </button>
                </div>
            </Sheet>

            <Sheet
                open={step === STEP.MEMBERS} title={t('condition.members_title')}
                options={[
                    { value: 'every', label: t('condition.members_every') },
                    { value: 'any',   label: t('condition.members_any') },
                ]}
                value={Was_.member_match ?? undefined}
                onSelect={v => { setStep(STEP.NONE); onDone({ ...draft, member_match: v }); }}
                onClose={() => {}} onCancel={cancel} />
        </>
    );
}
