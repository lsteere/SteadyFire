// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardInterlocks.jsx
// ============================================================================
// The "Safety Interlocks" card on the service's behaviors page, directly under
// User Override — the rules that REFUSE. Never lock a door that is not closed;
// never open the valve while the leak sensor is wet.
//
// ★ ITS OWN CARD, BESIDE OVERRIDE. It moved here from the device page's Service
// Settings card so the two arbiters sit together, and so a sensor's "used by"
// interlock row (which opens THIS page for the guarded service) lands on the
// rule. Both are arbiters rather than participants, but they are not the same
// kind of thing:
//
//   • an override says DON'T FIGHT THE USER — it suppresses watches, routines
//     and modes, and deliberately exempts the person standing there.
//   • an interlock says THE SERVER CANNOT DO THAT YET — and exempts nobody. A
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
// answering (Interlocks.save), so a row appearing here means the
// guard is live, not that a request was sent.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun, formatPascalCase } from '../../../shared/Shared.js';
import { invalidInterlockReason, readsOwnChange } from '../../../shared/Interlock.js';
import { COMPARISONS } from '../../../shared/Severity.js';
import { splitAttrSuffix } from '../../../shared/cid.js';
import { commandLabel } from '../utils/args.js';
import { compareLabels, serviceRows, comparisonWords } from '../utils/labels.js';
import Sheet  from '../parts/sheet.jsx';
import ConditionSheets, { ValueSheets } from '../parts/sheetConditions.jsx';
import SwipeRow     from '../parts/rowSwipe.jsx';
import CollapseCard from '../parts/cardCollapse.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import { AddIcon, serviceImageKey } from '../utils/Icons.jsx';
import { deviceOrGroupOption, byDeviceName } from '../parts/deviceComponents.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useUser }  from '../context/UserContext.js';
import { useFeature } from '../hooks/useFeature.js';

// Which part of the add-a-rule walk is open. GUARD is this card's own
// question (what to block); GUARD_VALUE asks, of a SETTING, which values it
// blocks (migration 5027 — "mode, when set to anything but Off"); CONDITION
// hands over to the shared ConditionSheets walk, which asks the same device /
// reading / value questions a routine's If step asks.
const STEP = { NONE: 0, GUARD: 1, GUARD_VALUE: 2, CONDITION: 3 };

// The comparisons a setting's value is guarded by: a named value is "is" or
// "is not"; a number is any comparison.
const NAMED_OPERATORS = ['eq', 'ne'];
const ALL_OPERATORS   = COMPARISONS.map(({ op }) => op);

// What a guard option is keyed by — the same triple the server keys a rule on
// (kind, cluster, operation). One spelling, so a saved rule finds the option it
// was made from and the sheet can mark it when the rule is edited.
const guardKey = (kind, cluster_cid, operation) => `${kind}|${cluster_cid}|${operation}`;

// `member` — on a kit's page, the member this card is about, named beside the
// title (design/Kit_Types_Design.md §11); absent on a service's own page.
//
// ★ A KIT THAT CAN BE OPERATED has a card of its own, guarding its Open /
// Closed on the kit cid — the same cid and state a routine's kit step stores.
// A press of the opener is checked as the state it will move the kit to
// (DeviceService._kitPressOutcomes), so the opener's raw Toggle is not offered
// on its member card: a rule on it could not tell opening from closing.
export default function InterlockSection({ service, devices, send, active, member = null }) {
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
        if (!endpoint_cid || !canConfigure || service?.has_commands !== true) return;
        send(COMMANDS.ROUTINE_GET_ENDPOINT_ACTIONS, { endpoint_cid })
            .then(res => setActions(res.actions || []))
            .catch(() => setActions([]));
    }, [endpoint_cid, canConfigure, service?.has_commands]); // eslint-disable-line

    // The action row a rule (or draft) guards, found by the key the server keys
    // it on.
    const actionOf = R_ => R_?.cluster_cid ? actions.find(a =>
        guardKey(a.kind, a.cluster_cid, a.kind === 'attribute' ? a.attribute_id : a.action_name)
        === guardKey(R_.guard_kind ?? 'command', R_.cluster_cid,
                     R_.guard_kind === 'attribute' ? R_.attribute_id : R_.command_name)) : null;

    // What the guarded action changes on its cluster — the attribute it writes,
    // or the one a command declares as its result; null when that cannot be
    // told, which readsOwnChange reads as the whole cluster. The server works
    // it out from the dictionary and judges with the same shared rule.
    function changesOf(R_) {
        if (R_?.guard_kind === 'attribute') return [R_.attribute_id];
        const result = actionOf(R_)?.result_attribute_id;
        return result == null ? null : [result];
    }

    // ---- Save / delete ------------------------------------------------------
    async function save(rule) {
        // ⚠ Asked BEFORE the round trip, with the same function the server uses
        // to refuse it. A rule that cannot be saved should say so in the editor
        // where it can still be fixed, not as a failed request afterwards.
        const invalid = invalidInterlockReason(rule, changesOf(rule));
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
    // (Interlocks.save upserts on it) rather than adding a second rule beside it.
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
    // ⚠ THE PAYLOAD IS `guarded`, NOT `action`. `action` is Sheet's OWN
    // reserved field, marking a row as an "＋ New…" affordance rather than a
    // choice — it restyles the row and suppresses the sheet's auto-close.
    // Carrying the picked action under that name made every row here render as
    // an action row, and masked the chaining bug below by accidentally
    // suppressing the onClose that would otherwise have cancelled the walk.
    //
    // The value is the same triple the server keys a rule on (kind, cluster,
    // operation), so what the user tapped is recoverable without a lookup by
    // identity — two clusters on one service can offer the same command name.
    //
    // Only this subject's OWN actions — its clusters, or the kit cid itself.
    // A kit's list also carries every member's actions, which each member's
    // own card guards; and an operated kit's opener press is the kit's.
    const kitOfSvc   = service?.kit_cid ? (devices || []).find(d => d.device_cid === service.kit_cid) : null;
    const pressByKit = kitOfSvc?.services?.[0]?.kit_operable ? service.press_cluster_cid : null;
    // A command wears its WORD (commandLabel — a kit's Closed is "Close", an
    // annunciator's On is "Start"), the same word the routine editor shows;
    // what is stored stays the name.
    const word = (kind, name, type_name) => kind === 'attribute'
        ? formatPascalCase(name ?? '')
        : commandLabel(name, t, type_name ?? service?.endpoint_type_name);
    const guardOptions = actions
        .filter(a => (a.cluster_cid === endpoint_cid || a.cluster_cid?.startsWith(`${endpoint_cid}.`))
                  && a.cluster_cid !== pressByKit)
        .map(a => ({
            value: guardKey(a.kind, a.cluster_cid, a.kind === 'attribute' ? a.attribute_id : a.action_name),
            label: a.cluster_name
                ? `${word(a.kind, a.action_name, a.endpoint_type_name)} (${formatPascalCase(a.cluster_name)})`
                : word(a.kind, a.action_name, a.endpoint_type_name),
            guarded: a,
        }))
        .sort((a, b) => compareLabels(a.label, b.label));

    // ★ has_commands is built from the same list the Block What sheet shows
    // (ROUTINE_GET_ENDPOINT_ACTIONS), so a sensor — nothing it can be told to
    // do — is offered no ＋ that opens an empty sheet. ⚠ The filtered list
    // must hold something too: an operated kit's opener offers nothing here.
    const canAdd = canConfigure && offered && service?.has_commands === true && guardOptions.length > 0;

    // Every service that could supply a condition — the same rows the watch
    // editor's source picker is built from, for the same reason: a condition is
    // read exactly the way a watch source is, and the attribute list below comes
    // from WATCH_GET_ENDPOINT_ATTRS. A service with nothing watchable would open
    // an empty attribute sheet.
    const targetServices = serviceRows(devices, {
        label:    labelService,
        imageKey: serviceImageKey,
        // ★ Its own service IS offered (migration 5027): a lock with its own
        // door sensor may be guarded by it. What a rule may not read is the
        // reading its own action changes — hidden from the attribute list
        // below (hideAttr) and refused by the server, by one shared rule
        // (readsOwnChange). A kit's own parts stay out — the kit already
        // presses only toward the other state of its door.
        include:  s => s.has_watch_attrs && s.kit_cid !== endpoint_cid,
    });
    // ★ A GROUP is a condition too (migration 5027): EVERY member must pass,
    // and a member that is not reporting refuses — so the every/any question
    // is never asked. Members added later are read without anyone touching
    // the rule, which is the point.
    const targetGroups = (devices || []).filter(d => d.is_group).map(d => ({
        is_group: true, cluster_group_cid: d.device_cid, name: d.name,
        image_key: serviceImageKey(d.services?.[0]),
    }));
    const targetOptions = [...targetServices, ...targetGroups].sort(byDeviceName).map(deviceOrGroupOption);

    // ---- Rendering a saved rule as a sentence -------------------------------
    // A rule read back as columns is a rule nobody audits. The sentence is the
    // same one the refusal will produce at the door.
    function sentence(rule) {
        const words  = comparisonWords(t);
        const range  = (lo, hi) => hi != null ? `${lo}–${hi}` : lo;
        const guard  = word(rule.guard_kind, rule.command_name);
        const action = rule.guard_operator == null ? guard
            : t('interlock.action_value', { action: guard, cmp: words(rule.guard_operator),
                                            value: range(rule.guard_value, rule.guard_threshold) });
        const group  = rule.target_type === 'group';
        const target = fromCid(group ? splitAttrSuffix(rule.target_cid).cid : rule.target_cid).qualified;
        const cmp    = words(rule.comparison_operator);
        const value  = range(rule.internal_value, rule.threshold_value);
        return t(group ? 'interlock.sentence_group' : 'interlock.sentence', { action, target, cmp, value });
    }

    // The guarded setting's named values (a thermostat's modes), or null for a
    // number. The same values the service page offers (allowedAttrValues).
    const guardAction       = draft?.guard_kind === 'attribute' ? actionOf(draft) : null;
    const guardValueOptions = guardAction?.value_options?.length
        ? guardAction.value_options.map(o => ({ value: o.internal_value, label: o.display_name || o.internal_value }))
        : null;
    // Editing the rule's own guard: its value condition is marked and kept.
    const sameGuard = !!editing && !!draft?.cluster_cid
        && actionOf(editing) != null && actionOf(editing) === actionOf(draft);

    if (!endpoint_cid) return null;
    // Nothing to show and no right to add one. A person who cannot configure
    // interlocks still SEES any that exist — a rule that silently refuses their
    // taps is the one thing they most need explained.
    if (!canAdd && rules.length === 0) return null;

    return (
        <>
        <CollapseCard
            title={t('behaviors.interlocks')}
            summary={member} summaryOpen
            defaultExpanded={true}
            persistKey="svc-interlock"
            help={
                <HelpButton title={t('behaviors.interlocks')}>
                    <HelpBody lead={t('help.interlock.lead')} />
                </HelpButton>
            }
            headerRight={canAdd && (
                <button className="btn btn-icon btn-icon--small ml-auto" title={t('behaviors.add_interlock')}
                        onClick={e => { e.stopPropagation(); setError(null); setEditing(null); setDraft({}); setStep(STEP.GUARD); }}>
                    <AddIcon />
                </button>
            )}
        >
            {/* px-md: .item-row pads vertically and NOT horizontally (it was
                written for full-width lists), so without it the rules would
                start a step left of the card's other rows. */}
            <div className="px-md">
                {rules.length === 0 && <p className="detail-empty">{t('interlock.empty')}</p>}

                {rules.map((rule, i) => rule.built_in ? (
                    // ★ A KIT TYPE'S OWN RULE (migration 5027): not a row, so
                    // nothing here can delete, edit or switch it off. It goes
                    // when the kit does.
                    <div key={`built-in-${rule.kit_cid}-${i}`} className="item-row item-row--compact">
                        <div className="item-header">
                            <span className="font-md">
                                {sentence(rule)} · {t('interlock.built_in', { kit: rule.kit_name })}
                            </span>
                        </div>
                    </div>
                ) : (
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
        </CollapseCard>

            {/* ⚠ EVERY SHEET IN THIS WALK DISMISSES THROUGH onCancel, NOT
                onClose, and that is load-bearing. Sheet calls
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
            <Sheet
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
                        guard_operator: null, guard_value: null, guard_threshold: null,
                    }));
                    // Only a setting is one value; a command's value is several
                    // arguments, and a rule cannot say which it means.
                    setStep(picked.kind === 'attribute' ? STEP.GUARD_VALUE : STEP.CONDITION);
                }}
                onClose={() => {}}
                onCancel={cancel} />

            {/* 1b — a setting: which of its values are blocked. "Any value"
                first, which is what every rule meant before migration 5027. */}
            <ValueSheets
                open={step === STEP.GUARD_VALUE} title={t('interlock.pick_guard_value')}
                options={guardValueOptions}
                operators={guardValueOptions ? NAMED_OPERATORS : ALL_OPERATORS}
                anyLabel={t('interlock.any_value')}
                initial={sameGuard
                    ? { comparison_operator: editing.guard_operator ?? null,
                        internal_value: editing.guard_value, threshold_value: editing.guard_threshold }
                    : null}
                onDone={c => {
                    setDraft(d => ({ ...d,
                        guard_operator:  c?.comparison_operator ?? null,
                        guard_value:     c?.internal_value      ?? null,
                        guard_threshold: c?.threshold_value     ?? null }));
                    setStep(STEP.CONDITION);
                }}
                onCancel={cancel} />

            {/* 2 — whose state decides, which reading, and what it must be:
                the shared condition walk. A group is EVERY member, always, so
                the members question is not asked. */}
            <ConditionSheets
                open={step === STEP.CONDITION}
                deviceOptions={targetOptions}
                send={send}
                hideAttr={cid => readsOwnChange(draft?.cluster_cid, changesOf(draft), cid)}
                titles={{
                    device: t('interlock.pick_device'),
                    attr:   t('interlock.pick_attr'),
                    value:  t('interlock.pick_value'),
                }}
                initial={editing}
                doneSaves
                onDone={condition => save({
                    ...draft,
                    target_cid:          condition.target_cid,
                    target_type:         condition.target_type ?? 'cluster',
                    comparison_operator: condition.comparison_operator,
                    internal_value:      condition.internal_value,
                    threshold_value:     condition.threshold_value,
                })}
                onCancel={cancel} />

        </>
    );
}
