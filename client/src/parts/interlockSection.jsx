// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _interlockSection.jsx
// ============================================================================
// The "Safety Interlocks" rows of the Service Settings card (pageDeviceDetail) —
// the rules that REFUSE. Never lock a door that is not closed; never open the
// valve while the leak sensor is wet.
//
// ★ ROWS, NOT A CARD, and it sits directly under the User Override rows — see
// [[overrideSection]] for why both left the behaviors lens. They stay adjacent
// because both are arbiters rather than participants, but they are not the same
// kind of thing and the card must not suggest they are:
//
//   • an override says DON'T FIGHT THE USER — it suppresses watches, routines
//     and modes, and deliberately exempts the person standing there.
//   • an interlock says THE HOUSE CANNOT DO THAT YET — and exempts nobody. A
//     card tap, a routine, a mode and an AI command are all refused alike,
//     because "I tapped it" is not evidence that the door is shut.
//
// That is why it is its own card and not a fourth override mode.
//
// ⚠ IT IS NOT DOOR-SPECIFIC. Both sides of a rule are plain cids, so the
// sensor need not share a node, a protocol or a room with what it guards.
// The examples that shaped it — lock/contact, valve/leak, charger/panel draw —
// are all one rule shape.
//
// The condition vocabulary is deliberately the WATCH's: the same attribute
// picker, the same value rows, the same operators. Someone who has learned what
// a watch source means must not meet a second, subtly different comparison
// language here.
//
// Writes are not optimistic — the server reloads its whole rule map before
// answering (DeviceService.saveInterlock), so a row appearing here means the
// guard is live, not that a request was sent.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun, formatPascalCase } from '../../../shared/Shared.js';
import { invalidInterlockReason } from '../../../shared/Interlock.js';
import { COMPARISON_OPERATORS } from '../../../shared/Severity.js';
import { compareLabels } from '../utils/labels.js';
import BottomSheet  from './bottomSheet.jsx';
import SwipeRow     from './swipeRow.jsx';
import { AddIcon } from '../utils/Icons.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useUser }  from '../context/UserContext.js';

// Which sheet of the add-a-rule walk is open. One at a time, in the order a
// person says the rule out loud: don't DO THIS unless THAT reads THIS.
//
// A discrete attribute ends at VALUE — its rows carry the value, so one tap
// says "Closed" and the operator is `eq` and never asked. A numeric one needs
// the comparison spelled out first, which is why OPERATOR and NUMBER are two
// steps and not one sheet: BottomSheet renders `children` INSTEAD of `options`
// (`{children ?? visibleOptions.map(…)}`), so a sheet trying to be both shows
// only the children — and children gated on an operator the hidden options
// were supposed to set is a dead end that renders as an empty sheet.
const STEP = { NONE: 0, GUARD: 1, DEVICE: 2, ATTR: 3, VALUE: 4, OPERATOR: 5, NUMBER: 6 };

// Operators offered for a numeric condition, in the order a picklist reads
// best. Sourced from the shared set so this cannot drift from what the server
// accepts — the set is the authority, this is only the ordering.
const NUMERIC_OPS = ['lt', 'lte', 'gt', 'gte', 'eq', 'ne', 'between', 'outside']
    .filter(op => COMPARISON_OPERATORS.has(op));

export default function InterlockSection({ service, devices, send, active }) {
    const { t }        = useT();
    const { user }     = useUser();
    const { fromCid, service: labelService } = useLabel();

    const endpoint_cid = service?.endpoint_cid ?? null;

    const [rules,   setRules]   = useState([]);
    const [step,    setStep]    = useState(STEP.NONE);
    const [draft,   setDraft]   = useState(null);
    const [attrs,   setAttrs]   = useState([]);
    const [error,   setError]   = useState(null);

    const canConfigure = canRun(user, COMMANDS.INTERLOCK_SET);

    // ---- Load ---------------------------------------------------------------
    async function refresh() {
        if (!endpoint_cid) return;
        try {
            const res = await send(COMMANDS.INTERLOCK_GET_ALL, { endpoint_cid });
            setRules(res.interlocks || []);
        } catch { /* leave the list as it was — a stale list is better than an empty one */ }
    }
    useEffect(() => { if (active !== false) refresh(); }, [active, endpoint_cid]); // eslint-disable-line

    // What this service can be asked to do — the SAME list the routine editor
    // offers, commands and writable attributes together, each tagged with its
    // kind. Reusing it is what let a rule guard a write at all: the kind the
    // user picks here is the kind stored on the row.
    const [actions, setActions] = useState([]);
    useEffect(() => {
        if (!endpoint_cid || !canConfigure) return;
        send(COMMANDS.ROUTINE_GET_ENDPOINT_ACTIONS, { endpoint_cid })
            .then(res => setActions(res.actions || []))
            .catch(() => setActions([]));
    }, [endpoint_cid, canConfigure]); // eslint-disable-line

    async function loadAttrs(target_endpoint_cid) {
        try {
            const res = await send(COMMANDS.WATCH_GET_ENDPOINT_ATTRS,
                { endpoint_cid: target_endpoint_cid });
            setAttrs(res.attrs || []);
        } catch { setAttrs([]); }
    }

    // ---- Save / delete ------------------------------------------------------
    async function save(rule) {
        // ⚠ Asked BEFORE the round trip, with the same function the server uses
        // to refuse it. A rule that cannot be saved should say so in the editor
        // where it can still be fixed, not as a failed request afterwards.
        const invalid = invalidInterlockReason(rule);
        if (invalid) { setError(invalid); return; }

        setError(null);
        try {
            await send(COMMANDS.INTERLOCK_SET, rule);
            setStep(STEP.NONE); setDraft(null);
            await refresh();
        } catch (e) {
            // Closed on failure too: the reason renders on the rows, and an
            // error painted behind an open sheet is an error nobody reads.
            setStep(STEP.NONE);
            setError(e?.message ?? String(e));
        }
    }

    async function remove(interlock_cid) {
        try { await send(COMMANDS.INTERLOCK_DELETE, { interlock_cid }); }
        finally { await refresh(); }
    }

    // ---- Picklist options ---------------------------------------------------
    // ⚠ THE PAYLOAD IS `guarded`, NOT `action`. `action` is BottomSheet's OWN
    // reserved field, marking a row as an "＋ New…" affordance rather than a
    // choice — it restyles the row and suppresses the sheet's auto-close.
    // Carrying the picked action under that name made every row here render as
    // an action row, and masked the chaining bug below by accidentally
    // suppressing the onClose that would otherwise have cancelled the walk.
    //
    // The value is the same triple the server keys a rule on (kind, cluster,
    // operation), so what the user tapped is recoverable without a lookup by
    // identity — two clusters on one service can offer the same command name.
    const guardOptions = actions
        .map(a => ({
            value: `${a.kind}|${a.cluster_cid}|${a.kind === 'attribute' ? a.attribute_id : a.action_name}`,
            label: a.cluster_name
                ? `${formatPascalCase(a.action_name)} (${formatPascalCase(a.cluster_name)})`
                : formatPascalCase(a.action_name),
            guarded: a,
        }))
        .sort((a, b) => compareLabels(a.label, b.label));

    // Every service that could supply a condition. A bridge, a group and a kit
    // are excluded for the same reason the watch editor excludes them: none is
    // a thing that reports a state of its own.
    const targetServices = (devices || [])
        .filter(d => !d.is_bridge && !d.is_group && !d.is_kit)
        .flatMap(d => (d.services || [])
            // ★ Its own services are not offered, because a rule read at the
            // moment of the command would be judged against the very state the
            // command is about to change. The server refuses it too.
            .filter(s => s.endpoint_cid !== endpoint_cid)
            .map(s => {
                const { label, location } = labelService(s, d, { fullPath: true });
                return {
                    value: s.endpoint_cid,
                    label: location ? `${label} (${location})` : label,
                };
            }))
        .sort((a, b) => compareLabels(a.label, b.label));

    const seen = new Set();
    const attrOptions = attrs
        .filter(a => { if (seen.has(a.attribute_cid)) return false; seen.add(a.attribute_cid); return true; })
        .map(a => ({
            value: a.attribute_cid,
            label: a.cluster_name
                ? `${formatPascalCase(a.cluster_name)} — ${formatPascalCase(a.attribute_name)}`
                : formatPascalCase(a.attribute_name),
        }));

    const valueOptions = attrs
        .filter(a => a.attribute_cid === draft?.target_cid && a.internal_value !== null)
        .map(a => ({ value: a.internal_value, label: a.display_name || a.internal_value }));


    // ---- Rendering a saved rule as a sentence -------------------------------
    // A rule read back as columns is a rule nobody audits. The sentence is the
    // same one the refusal will produce at the door.
    function sentence(rule) {
        const action = formatPascalCase(rule.command_name ?? '');
        const target = fromCid(rule.target_cid)?.qualified ?? rule.target_cid;
        const cmp    = t(`interlock.op_${rule.comparison_operator}`);
        const value  = rule.threshold_value != null
            ? `${rule.internal_value}–${rule.threshold_value}`
            : rule.internal_value;
        return t('interlock.sentence', { action, target, cmp, value });
    }

    if (!endpoint_cid) return null;
    // Nothing to show and no right to add one. A person who cannot configure
    // interlocks still SEES any that exist — a rule that silently refuses their
    // taps is the one thing they most need explained.
    if (!canConfigure && rules.length === 0) return null;

    return (
        <>
        {/* ONE card child, heading and rules together, and both halves of that
            matter. The card is a flex column with a space-sm gap between its
            children, so rules emitted as siblings of their own heading were
            pushed a full row-gap away from it — a lake between a label and the
            thing it labels. Inside this wrapper the gap does not apply at all,
            and the heading's own padding is the whole separation.

            px-md is the other half: .item-row pads vertically and NOT
            horizontally (it was written for full-width lists), while every
            settings row here is a .drawer-item inset by space-md. Without this
            the rules started a step to the left of the name above them. */}
        <div>
            {/* The heading, in the SAME row shape as every other setting in this
                card — .drawer-item--spread with a dim label — so the interlock
                name sits on the type and the left edge the Service Image and User
                Override rows use. The ＋ takes the right-hand slot the toggle and
                the chevrons take on those rows; space-between pins it there. */}
            <div className="drawer-item drawer-item--spread">
                <span className="dim">{t('behaviors.interlocks')}</span>
                {canConfigure && (
                    <button className="btn btn-icon btn-icon--small" title={t('behaviors.add_interlock')}
                            onClick={() => { setError(null); setDraft({}); setStep(STEP.GUARD); }}>
                        <AddIcon />
                    </button>
                )}
            </div>

            <div className="px-md">
                {rules.length === 0 && <p className="detail-empty">{t('interlock.empty')}</p>}

                {rules.map(rule => (
                    <SwipeRow key={rule.interlock_cid} className="item-row item-row--compact"
                              onDelete={canConfigure ? () => remove(rule.interlock_cid) : undefined}>
                        <div className="item-header">
                            <span className="font-md">{sentence(rule)}</span>
                        </div>
                    </SwipeRow>
                ))}

                {error && <p className="detail-empty">{error}</p>}
            </div>
        </div>

            {/* ⚠ EVERY SHEET IN THIS WALK DISMISSES THROUGH onCancel, NOT
                onClose, and that is load-bearing. BottomSheet calls
                `onSelect(value)` and then `onClose()` in the SAME click handler
                (see its option button), so a chained flow that advances the step
                in onSelect and clears it in onClose batches both and the clear
                wins — the next sheet never opens and the walk dies silently on
                the tap that should have moved it forward. onCancel exists for
                exactly this: it is called INSTEAD of onClose for Cancel and
                overlay dismissals, so advancing and abandoning stop sharing a
                callback. onClose stays a no-op because advancing is onSelect's
                job; it cannot be omitted, as the sheet calls it unconditionally.

                Only the device step was accidentally immune, because its
                handler awaits and so lands its setStep after onClose has
                already run — a race that looked like working code. */}

            {/* 1 — what to block */}
            <BottomSheet
                open={step === STEP.GUARD} title={t('interlock.pick_guard')}
                options={guardOptions} searchable
                onSelect={v => {
                    const picked = guardOptions.find(o => o.value === v)?.guarded;
                    if (!picked) return;
                    setDraft({
                        cluster_cid:  picked.cluster_cid,
                        guard_kind:   picked.kind,
                        command_name: picked.action_name,
                        attribute_id: picked.kind === 'attribute' ? picked.attribute_id : null,
                    });
                    setStep(STEP.DEVICE);
                }}
                onClose={() => {}}
                onCancel={() => setStep(STEP.NONE)} />

            {/* 2 — whose state decides */}
            <BottomSheet
                open={step === STEP.DEVICE} title={t('interlock.pick_device')}
                options={targetServices} searchable
                onSelect={async v => { await loadAttrs(v); setStep(STEP.ATTR); }}
                onClose={() => {}}
                onCancel={() => setStep(STEP.NONE)} />

            {/* 3 — which reading. The fork is decided HERE, from the attribute
                just picked, rather than in the render of a single value sheet:
                the category has to be read off the row that was chosen, and
                choosing the next step is what that answer is for. */}
            <BottomSheet
                open={step === STEP.ATTR} title={t('interlock.pick_attr')}
                options={attrOptions} searchable
                onSelect={v => {
                    setDraft(d => ({ ...d, target_cid: v }));
                    const discrete = attrs.some(a => a.attribute_cid === v && a.internal_value !== null);
                    setStep(discrete ? STEP.VALUE : STEP.OPERATOR);
                }}
                onClose={() => {}}
                onCancel={() => setStep(STEP.NONE)} />

            {/* 4a — a discrete attribute is one tap. The row carries the value,
                so the operator is `eq` and is never asked. */}
            <BottomSheet
                open={step === STEP.VALUE} title={t('interlock.pick_value')}
                options={valueOptions}
                onSelect={v => save({ ...draft, comparison_operator: 'eq', internal_value: v })}
                onClose={() => {}}
                onCancel={() => setStep(STEP.NONE)} />

            {/* 4b — a numeric attribute: the comparison, then the number. */}
            <BottomSheet
                open={step === STEP.OPERATOR} title={t('interlock.pick_operator')}
                options={NUMERIC_OPS.map(op => ({ value: op, label: t(`interlock.op_${op}`) }))}
                onSelect={op => { setDraft(d => ({ ...d, comparison_operator: op })); setStep(STEP.NUMBER); }}
                onClose={() => {}}
                onCancel={() => setStep(STEP.NONE)} />

            <BottomSheet
                open={step === STEP.NUMBER} title={t('interlock.pick_value')}
                onClose={() => {}}
                onCancel={() => setStep(STEP.NONE)}>
                <div className="drawer-item drawer-item--spread">
                    <input className="input" type="number" inputMode="decimal"
                           placeholder={t('interlock.value_placeholder')}
                           value={draft?.internal_value ?? ''}
                           onChange={e => setDraft(d => ({ ...d, internal_value: e.target.value }))} />
                    {(draft?.comparison_operator === 'between' || draft?.comparison_operator === 'outside') && (
                        <input className="input" type="number" inputMode="decimal"
                               placeholder={t('interlock.value_placeholder_upper')}
                               value={draft?.threshold_value ?? ''}
                               onChange={e => setDraft(d => ({ ...d, threshold_value: e.target.value }))} />
                    )}
                    <button className="btn btn-secondary font-sm shrink-0 py-xs px-md"
                            disabled={!draft?.internal_value
                                || ((draft.comparison_operator === 'between'
                                  || draft.comparison_operator === 'outside') && !draft.threshold_value)}
                            onClick={() => save(draft)}>
                        {t('common.save')}
                    </button>
                </div>
            </BottomSheet>

        </>
    );
}
