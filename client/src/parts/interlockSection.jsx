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
import { compareLabels, serviceRows, comparisonWords } from '../utils/labels.js';
import BottomSheet  from './bottomSheet.jsx';
import ConditionSheets from './conditionSheets.jsx';
import SwipeRow     from './swipeRow.jsx';
import { AddIcon, serviceImageKey } from '../utils/Icons.jsx';
import { deviceOrGroupOption, byDeviceName } from './deviceComponents.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useUser }  from '../context/UserContext.js';
import { useFeature } from '../hooks/useFeature.js';

// Which part of the add-a-rule walk is open. GUARD is this card's own
// question (what to block); CONDITION hands over to the shared ConditionSheets
// walk, which asks the same device / reading / value questions a routine's If
// step asks.
const STEP = { NONE: 0, GUARD: 1, CONDITION: 2 };

// What a guard option is keyed by — the same triple the server keys a rule on
// (kind, cluster, operation). One spelling, so a saved rule finds the option it
// was made from and the sheet can mark it when the rule is edited.
const guardKey = (kind, cluster_cid, operation) => `${kind}|${cluster_cid}|${operation}`;

export default function InterlockSection({ service, devices, send, active }) {
    const { t }        = useT();
    const { user }     = useUser();
    const { fromCid, service: labelService } = useLabel();

    const endpoint_cid = service?.endpoint_cid ?? null;

    const [rules,   setRules]   = useState([]);
    const [step,    setStep]    = useState(STEP.NONE);
    const [draft,   setDraft]   = useState(null);
    const [error,   setError]   = useState(null);
    // The saved rule being changed, or null while adding one. Editing is the
    // same walk as adding, with this rule's choices marked on every sheet.
    const [editing, setEditing] = useState(null);

    const canConfigure = canRun(user, COMMANDS.INTERLOCK_SET);
    // ADDING one is the feature switch's to offer; a rule that exists is still
    // shown, edited and deleted with canConfigure alone (see FEATURES).
    const offered      = useFeature('interlocks');
    const canAdd       = canConfigure && offered;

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
            setStep(STEP.NONE); setDraft(null); setEditing(null);
            await refresh();
        } catch (e) {
            // Closed on failure too: the reason renders on the rows, and an
            // error painted behind an open sheet is an error nobody reads.
            setStep(STEP.NONE); setEditing(null);
            setError(e?.message ?? String(e));
        }
    }

    function cancel() { setStep(STEP.NONE); setDraft(null); setEditing(null); }

    // ★ The draft starts from the rule's own cid, so the save UPDATES that row
    // (saveInterlock upserts on it) rather than adding a second rule beside it.
    // `enabled` is carried for the same reason: an edit must not quietly switch
    // a rule back on just because the draft never mentioned it.
    function openEdit(rule) {
        setError(null);
        setEditing(rule);
        setDraft({ interlock_cid: rule.interlock_cid, enabled: rule.enabled, evaluation_order: rule.evaluation_order });
        setStep(STEP.GUARD);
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
            value: guardKey(a.kind, a.cluster_cid, a.kind === 'attribute' ? a.attribute_id : a.action_name),
            label: a.cluster_name
                ? `${formatPascalCase(a.action_name)} (${formatPascalCase(a.cluster_name)})`
                : formatPascalCase(a.action_name),
            guarded: a,
        }))
        .sort((a, b) => compareLabels(a.label, b.label));

    // Every service that could supply a condition — the same rows the watch
    // editor's source picker is built from, for the same reason: a condition is
    // read exactly the way a watch source is, and the attribute list below comes
    // from WATCH_GET_ENDPOINT_ATTRS. A service with nothing watchable would open
    // an empty attribute sheet.
    const targetServices = serviceRows(devices, {
        label:    labelService,
        imageKey: serviceImageKey,
        // ★ Its own services are not offered, because a rule read at the moment
        // of the command would be judged against the very state the command is
        // about to change. The server refuses it too.
        include:  s => s.has_watch_attrs && s.endpoint_cid !== endpoint_cid,
    }).sort(byDeviceName).map(deviceOrGroupOption);

    // ---- Rendering a saved rule as a sentence -------------------------------
    // A rule read back as columns is a rule nobody audits. The sentence is the
    // same one the refusal will produce at the door.
    function sentence(rule) {
        const action = formatPascalCase(rule.command_name ?? '');
        const target = fromCid(rule.target_cid)?.qualified ?? rule.target_cid;
        const cmp    = comparisonWords(t)(rule.comparison_operator);
        const value  = rule.threshold_value != null
            ? `${rule.internal_value}–${rule.threshold_value}`
            : rule.internal_value;
        return t('interlock.sentence', { action, target, cmp, value });
    }

    if (!endpoint_cid) return null;
    // Nothing to show and no right to add one. A person who cannot configure
    // interlocks still SEES any that exist — a rule that silently refuses their
    // taps is the one thing they most need explained.
    if (!canAdd && rules.length === 0) return null;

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
                {canAdd && (
                    <button className="btn btn-icon btn-icon--small" title={t('behaviors.add_interlock')}
                            onClick={() => { setError(null); setEditing(null); setDraft({}); setStep(STEP.GUARD); }}>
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
                            {canConfigure
                                ? <span className="font-md flex-1 pointer" onClick={() => openEdit(rule)}>{sentence(rule)}</span>
                                : <span className="font-md">{sentence(rule)}</span>}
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
                value={editing
                    ? guardKey(editing.guard_kind ?? 'command', editing.cluster_cid,
                               editing.guard_kind === 'attribute' ? editing.attribute_id : editing.command_name)
                    : undefined}
                onSelect={v => {
                    const picked = guardOptions.find(o => o.value === v)?.guarded;
                    if (!picked) return;
                    setDraft(d => ({
                        ...d,
                        cluster_cid:  picked.cluster_cid,
                        guard_kind:   picked.kind,
                        command_name: picked.action_name,
                        attribute_id: picked.kind === 'attribute' ? picked.attribute_id : null,
                    }));
                    setStep(STEP.CONDITION);
                }}
                onClose={() => {}}
                onCancel={cancel} />

            {/* 2 — whose state decides, which reading, and what it must be:
                the shared condition walk. A rule reads one service, never a
                group, so the members question is not asked. */}
            <ConditionSheets
                open={step === STEP.CONDITION}
                deviceOptions={targetServices}
                send={send}
                titles={{
                    device: t('interlock.pick_device'),
                    attr:   t('interlock.pick_attr'),
                    value:  t('interlock.pick_value'),
                }}
                initial={editing}
                onDone={condition => save({
                    ...draft,
                    target_cid:          condition.target_cid,
                    comparison_operator: condition.comparison_operator,
                    internal_value:      condition.internal_value,
                    threshold_value:     condition.threshold_value,
                })}
                onCancel={cancel} />

        </>
    );
}
