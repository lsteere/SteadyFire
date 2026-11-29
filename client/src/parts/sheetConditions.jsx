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

const STEP = { NONE: 0, DEVICE: 1, ATTR: 2, VALUES: 3, MEMBERS: 4 };

// A numeric reading offers every comparison, in the shared table's order.
const ALL_OPERATORS = COMPARISONS.map(({ op }) => op);

// The value step's own sheets. OPERATOR is skipped when there is only one
// operator and no "Any value" to choose instead.
const VSTEP = { NONE: 0, OPERATOR: 1, VALUE: 2, NUMBER: 3 };
const ANY   = '__any';

/**
 * THE VALUE STEP — what a reading must be (or what a setting is being set to),
 * as one, two or three sheets: the comparison, then a value from a list or a
 * typed number. One copy for every walk that asks it: the condition walk below
 * (a routine's If, an interlock's condition) and an interlock's "When it's set
 * to…" (migration 5027), which asks the identical question of the guarded side.
 *
 * @param {object}   props
 * @param {boolean}  props.open
 * @param {string}   props.title
 * @param {Array<{value: *, label: string}>|null} props.options
 *                   - the named values to pick from, or null for a typed number
 * @param {string[]} props.operators  - which comparisons to offer (COMPARISONS ops)
 * @param {string}   [props.anyLabel] - offer "Any value" first; choosing it
 *                                      answers onDone(null)
 * @param {object}   [props.initial]  - { comparison_operator, internal_value,
 *                                      threshold_value } being changed, marked on
 *                                      each sheet; comparison_operator null marks
 *                                      "Any value"
 * @param {boolean}  [props.doneSaves] - the number form's button is the floppy
 * @param {Function} props.onDone   - (condition | null) => void
 * @param {Function} props.onCancel
 */
export function ValueSheets({ open, title, options, operators, anyLabel = null, initial = null, doneSaves = false, onDone, onCancel }) {
    const { t } = useT();
    const [step,  setStep]  = useState(VSTEP.NONE);
    const [draft, setDraft] = useState({});

    const askOperator = !!anyLabel || operators.length > 1;
    const afterOperator = options ? VSTEP.VALUE : VSTEP.NUMBER;

    useEffect(() => {
        if (!open) { setStep(VSTEP.NONE); return; }
        if (askOperator) {
            setDraft({});
            setStep(VSTEP.OPERATOR);
        } else {
            // One operator: the values the condition already holds stay typed.
            setDraft({ comparison_operator: operators[0],
                       internal_value:  initial?.internal_value  ?? null,
                       threshold_value: initial?.threshold_value ?? null });
            setStep(afterOperator);
        }
    }, [open]); // eslint-disable-line

    function cancel() { setStep(VSTEP.NONE); onCancel?.(); }
    function done(condition) { setStep(VSTEP.NONE); onDone(condition); }

    const numberReady = draft.internal_value != null && draft.internal_value !== ''
        && (!isRangeOperator(draft.comparison_operator)
            || (draft.threshold_value != null && draft.threshold_value !== ''));

    const sameOp = initial && draft.comparison_operator === initial.comparison_operator;
    const markOperator = initial
        ? (initial.comparison_operator == null ? (anyLabel ? ANY : undefined) : initial.comparison_operator)
        : undefined;

    return (
        <>
            <Sheet
                open={step === VSTEP.OPERATOR} title={title}
                options={[
                    ...(anyLabel ? [{ value: ANY, label: anyLabel }] : []),
                    ...operators.map(op => ({ value: op, label: comparisonWords(t)(op) })),
                ]}
                value={markOperator}
                onSelect={op => {
                    if (op === ANY) { done(null); return; }
                    const keep = initial && op === initial.comparison_operator;
                    setDraft({ comparison_operator: op,
                               internal_value:  keep ? initial.internal_value  : null,
                               threshold_value: keep ? initial.threshold_value : null });
                    setStep(afterOperator);
                }}
                onClose={() => {}} onCancel={cancel} />

            <Sheet
                open={step === VSTEP.VALUE} title={title}
                options={options ?? []}
                value={sameOp ? initial.internal_value : undefined}
                onSelect={v => done({ comparison_operator: draft.comparison_operator, internal_value: v, threshold_value: null })}
                onClose={() => {}} onCancel={cancel} />

            <Sheet
                open={step === VSTEP.NUMBER} title={title}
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
                            onClick={() => done({
                                comparison_operator: draft.comparison_operator,
                                internal_value:      draft.internal_value,
                                threshold_value: isRangeOperator(draft.comparison_operator) ? draft.threshold_value : null,
                            })}>
                        {doneSaves ? <SaveIcon /> : <CheckIcon />}
                    </button>
                </div>
            </Sheet>
        </>
    );
}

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
 * @param {Function} [props.hideAttr]    - attribute cid → true to leave that
 *                                         reading out of the list (an interlock
 *                                         hides what its own action changes)
 */
export default function ConditionSheets({ open, deviceOptions, send, allowMembers = false, titles, onDone, onCancel, doneSaves = false, initial = null, pickedThrough = cid => cid, hideAttr = null }) {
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
        .filter(a => !hideAttr?.(a.attribute_cid))
        .map(a => ({ value: a.attribute_cid, label: watchAttrLabel(a, t) }));

    const valueOptions = attrs
        .filter(a => a.attribute_cid === draft.target_cid && a.internal_value !== null)
        .map(a => ({ value: a.internal_value, label: a.display_name || a.internal_value }));
    // A discrete reading ends at its value — one tap says "Closed", the
    // operator is `eq` and never asked. A numeric one spells the comparison out.
    const discrete = valueOptions.length > 0;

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
                    setStep(STEP.VALUES);
                }}
                onClose={() => {}} onCancel={cancel} />

            <ValueSheets
                open={step === STEP.VALUES} title={titles.value}
                options={discrete ? valueOptions : null}
                operators={discrete ? ['eq'] : ALL_OPERATORS}
                initial={sameReading ? Was_ : null}
                doneSaves={doneSaves}
                onDone={c => finish({ ...draft, ...c })}
                onCancel={cancel} />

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
