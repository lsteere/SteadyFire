// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// routineList.jsx
// ============================================================================
// Reusable controlled list of linked routines — the ordered "Run" list a watch,
// a Do time-frame or a mode owns.
//
// ★ IT USED TO MIX TWO KINDS. An `alerts` list could be supplied and the picker
// would offer alerts alongside routines, so one list held two sorts of thing
// with two code paths behind them. Phase 5 removed alerts; every row is a
// routine, and the `kind` field survives in the shape only because the wire
// contract carries it.
//
// This file is the CONTROL. What a link IS — its shape, its wire translation,
// its dirty signature and its name — lives in routineLink.js, so the three
// editors that build run lists can be tested without a DOM. Import the rule
// from there, never from here.
//
// Props:
//   routines — full routine list (for the picker)
//   linked   — current ordered linked items
//   label    — section heading (e.g. "Run", "On Select")
//   onChange — called with the full updated linked array on every change

import { useState, useRef, useEffect } from 'react';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import Sheet, { newItemOption } from './sheet.jsx';
import SwipeRow        from './rowSwipe.jsx';
import { DragIcon, AddIcon, ActionIcon } from '../utils/Icons.jsx';
import RoutineValueField    from './routineValue.jsx';
// routineDisplayName is used directly for the PICKER label, which names a
// routine rather than a link: there is no caller yet, so no value to show.
import { routineDisplayName } from '../../../shared/RoutineParam.js';
import { pickableRoutines } from '../utils/behavior.js';
import { newKey } from '../utils/helpers.js';
import { itemKind, itemId, encodeItem, linkedName } from './routineLink.js';
import { useT }             from '../context/I18nContext.jsx';
import { useLabel }         from '../context/LabelContext.jsx';
import { brokenRefsText }   from '../utils/labels.js';
import { useUser }          from '../context/UserContext.js';
import { enabledFlag, isEnabled } from '../../../shared/Utils.js';

// Sentinel option values for the "create a new …" rows in the add sheet.
const ADD_ROUTINE = '__add_routine__';
// Quick-action rows encode their index into `quickActions` ("q:0", "q:1", …).
const QUICK_PREFIX = 'q:';

export default function RoutineList({
    routines, linked, label, onChange,
    // Opt-in: slide a linked row right to HOLD (disable) it — the item stays in
    // the list but the runtime skips it (action.enabled = 0). Only the watch Run
    // list wires this today; callers whose save path doesn't persist `enabled`
    // leave it off so the gesture never half-works.
    holdable = false,
    // Tapping a linked row opens what it points at in its own editor (optional —
    // the row name becomes tappable only when this is supplied). Receives the
    // LINKED ITEM, not an id — kept as the item because that is what the caller
    // already holds; the fork it once served (alert rows vs routine rows) is
    // gone.
    onOpenItem,
    // Unique drag scope. Defaults to `label`; pass an explicit key when several
    // RoutineLists share one label (e.g. one "Run" per Do-grid row) so their
    // drag data-attributes don't collide.
    dragKey,
    // "＋ New …" flow (optional — rows appear only when the callback is given):
    active, onCreateRoutine,
    newRoutineId, onConsumeNewRoutine,
    // One-tap quick actions for a targeted service (optional). Each is
    // { cluster_cid, command, name, label } — something the run can fire without
    // a routine existing first: either ONE "?" standing in for a cluster's
    // askable commands, or a command that can never be an answer. Built by
    // quickCommandRows, which is where that split is explained. Picking one calls
    // onQuickAction to find-or-create the backing routine, then links it. Rows
    // with a materialized routine are already filtered out (it shows as a normal
    // routine row instead), so the list never duplicates one.
    quickActions = [], onQuickAction,
    // Server comms — needed only to ask what a parameterized routine's value
    // input should look like. Without it such a routine still links and still
    // shows its "?"; it just cannot be answered here.
    send,
}) {
    const { t } = useT();
    const labeler = useLabel();
    const { settings } = useUser();
    const [sheetOpen, setSheetOpen] = useState(false);
    // Ids picked in the currently-open sheet, committed together on close — the
    // same buffered multi-select the Kit member picker uses. Reset each open.
    const [pending,   setPending]   = useState([]);

    // Armed while the user is off creating a new routine in its editor;
    // the baseline is the newest id at arm time, so only an id that changed on
    // return (something was actually created) gets auto-appended.
    const [awaiting,  setAwaiting]  = useState(null); // null | 'routine'
    const baselineRef = useRef(null);
    const [scrollKey, setScrollKey] = useState(null); // _key of a freshly added row to scroll to

    const dragAttr = `al-row-${String(dragKey ?? label).replace(/\s+/g, '-').toLowerCase()}`;

    const { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, getRowStyle } = useDragReorder(
        dragAttr,
        (from, to) => {
            const arr = [...linked];
            const [item] = arr.splice(from, 1);
            arr.splice(to, 0, item);
            onChange(arr.map((a, i) => ({ ...a, execution_order: i + 1 })));
        }
    );

    // Append a linked routine to the end and remember its key so
    // the new row scrolls into view. One path for both manual picks and the
    // auto-append after creating a new routine.
    function appendItem(item) {
        const _key = newKey('al');
        onChange([...linked, { ...item, execution_order: linked.length + 1, _key }]);
        setScrollKey(_key);
    }

    // Picker option values stay tagged "r:<routine_cid>". The tag outlived the
    // second kind it was invented to separate; keeping it means the stored
    // values, the sheet and encodeItem still agree without a migration.
    function buildItem(value) {
        const [, ...rest] = value.split(':');
        const id = rest.join(':');
        const routine = (routines || []).find(r => r.routine_cid === id);
        return routine ? { kind: 'routine', routine_cid: id, name: routine.name } : null;
    }

    // Sheet tap router: the "＋ New …" rows arm the create round-trip (and leave
    // the sheet — it portals to <body>, so it would float over the pushed editor);
    // every other row toggles into the pending buffer, committed on close.
    function handlePick(value) {
        if (value === ADD_ROUTINE) { arm('routine', newRoutineId, onCreateRoutine); return; }
        if (value.startsWith(QUICK_PREFIX)) { pickQuick(quickActions[Number(value.slice(QUICK_PREFIX.length))]); return; }
        setPending(prev => prev.includes(value) ? prev.filter(v => v !== value) : [...prev, value]);
    }

    // Quick action: find-or-create the backing routine, then link it. Like the
    // "＋ New …" rows this is a decisive one-tap — it leaves the buffered sheet
    // (setSheetOpen(false) alone doesn't run commitSheet, so any pending toggles
    // are abandoned, same as tapping "New routine…") and appends the result.
    async function pickQuick(qa) {
        if (!qa) return;
        setSheetOpen(false);
        const res = await onQuickAction?.(qa);
        if (!res?.routine_cid) return;
        if (linked.some(it => itemKind(it) === 'routine' && itemId(it) === res.routine_cid)) return;
        appendItem({ kind: 'routine', routine_cid: res.routine_cid, name: res.name });
    }

    // `pending` is the full desired selection (seeded from linked, then toggled).
    // Reconcile it against the current list: keep existing items (with their order
    // and metadata) for values still checked, drop unchecked ones, and append the
    // newly checked. One list update, renumbered, then close.
    function commitSheet() {
        const existingByVal = new Map(linked.map(it => [encodeItem(it), it]));
        const next = pending
            .map(val => existingByVal.get(val) ?? buildItem(val))
            .filter(Boolean)
            .map((it, i) => ({ ...it, execution_order: i + 1, _key: it._key ?? newKey('al') }));
        onChange(next);
        // Scroll to the last freshly-added row, if any were newly checked.
        const added = next.filter(it => !existingByVal.has(encodeItem(it)));
        if (added.length) setScrollKey(added[added.length - 1]._key);
        setPending([]);
        setSheetOpen(false);
    }

    function arm(kind, baselineId, openEditor) {
        baselineRef.current = baselineId ?? null;
        setAwaiting(kind);
        setSheetOpen(false);
        openEditor?.();
    }

    // On return from the editor (this list's page is active again), auto-append
    // the newly created routine if one appeared (id changed vs. the arm-time
    // baseline), then disarm. No sheet reopen — the item is now linked, not in the
    // picker. Backing out without creating leaves the list untouched.
    useEffect(() => {
        if (!awaiting || !active) return;
        if (awaiting === 'routine' && newRoutineId != null && newRoutineId !== baselineRef.current) {
            appendItem({ kind: 'routine', routine_cid: newRoutineId,
                         name: (routines || []).find(r => r.routine_cid === newRoutineId)?.name });
            onConsumeNewRoutine?.();
        }
        setAwaiting(null);
    }, [awaiting, active, newRoutineId]); // eslint-disable-line react-hooks/exhaustive-deps

    // By identity, not position: a swipe-delete fires after a cancel window,
    // by which time an earlier row may already be gone.
    function removeItem(item) {
        onChange(
            linked.filter(a => encodeItem(a) !== encodeItem(item))
                  .map((a, i) => ({ ...a, execution_order: i + 1 }))
        );
    }

    // Hold (disable) / resume (enable) a linked item — buffered like the rest of
    // the list; the flag persists on the caller's Save and the runtime skips it.
    function setItemEnabled(index, on) {
        onChange(linked.map((a, i) => i === index ? { ...a, enabled: enabledFlag(on) } : a));
    }

    // This link's answer to a parameterized routine. Buffered like everything
    // else here and written by the caller's Save.
    function setItemValue(index, value) {
        onChange(linked.map((a, i) => i === index ? { ...a, answer: value ?? undefined } : a));
    }

    /** Does this linked routine ask for a value? */
    function isParameterized(item) {
        return itemKind(item) === 'routine'
            && !!routineByCid.get(itemId(item))?.is_parameterized;
    }

    // What a row is called — the shared rule (linkedName), so this list and the
    // Do grid's collapsed time-frames cannot come to name one link two ways.
    const rowName = (item) => linkedName(item, routineByCid.get(itemId(item)), t, settings);

    // Full routine lookup so a linked routine that is broken can be flagged
    // inline — the same way the routine editor flags a broken action.
    const routineByCid = new Map((routines || []).map(r => [r.routine_cid, r]));
    function brokenRefs(item) {
        if (itemKind(item) !== 'routine') return null;
        const full = routineByCid.get(itemId(item));
        if (!full) return null;
        const refs = (full.actions || []).filter(a => a.is_dangling && a.dangling_cid).map(a => a.dangling_cid);
        if (full.is_dangling !== 1 && refs.length === 0) return null;
        return refs;
    }

    // What this list already points at. Read from `linked` rather than from the
    // picker's own state so it is true before the sheet has ever been opened —
    // pickableRoutines uses it to keep an existing link offerable.
    const linkedRoutineCids = linked.filter(it => itemKind(it) === 'routine').map(itemId);

    // A parameterized routine wears its "?" in the picker too — you can see
    // it will ask for something before you choose it.
    //
    // System routines are not offered (see pickableRoutines) — except any
    // this list ALREADY holds, so an existing link keeps its checkmark and
    // can still be unchecked here.
    const routineOptions = pickableRoutines(routines, linkedRoutineCids)
        .map(r => ({
            value: `r:${r.routine_cid}`,
            label: routineDisplayName(r.name || t('common.unnamed'), !!r.is_parameterized),
            icon:  <ActionIcon />,
        }));
    // Hoisted to the top: create a brand-new routine, then return
    // here with it linked (action rows don't close the sheet themselves).
    const newOption = newItemOption(ADD_ROUTINE, t('noun.routine'), !!onCreateRoutine);

    // ★ A quick row CREATES a routine, and is named what that routine will be
    // called — so with the routine's own icon it read as one that already
    // existed. It wears the ＋ instead, and the sheet splits into "Create a
    // routine" and "Existing routines". Only where quick rows exist: every
    // other picker keeps its plain list.
    // action:true so a tap fires immediately (find-or-create + link) instead
    // of toggling into the buffered multi-select.
    const options = quickActions.length === 0
        ? [...routineOptions, ...newOption]
        : [
            { header: true, label: t('routinelist.create_header'), atTop: true },
            ...newOption,
            ...quickActions.map((qa, i) => ({
                value: `${QUICK_PREFIX}${i}`, label: qa.label, icon: <AddIcon />, action: true, atTop: true,
            })),
            ...(routineOptions.length ? [{ header: true, label: t('routinelist.existing_header') }] : []),
            ...routineOptions,
        ];

    return (
        <div className="separator-line">
            <div className="section-header">
                <div className="name font-lg dim">
                    {label}
                    {options.length > 0 && (
                        <button className="btn btn-icon btn-icon--small" title={t('common.add')}
                            onClick={() => { setPending(linked.map(encodeItem)); setSheetOpen(true); }}><AddIcon/></button>
                    )}
                </div>
            </div>

            {linked.length === 0 && (
                <p className="detail-empty">{t('routinelist.nothing_linked')}</p>
            )}

            {linked.map((item, index) => {
                const missing = brokenRefs(item);
                const canOpen = !!onOpenItem;
                return (
                <div key={item._key ?? encodeItem(item)}
                    ref={el => {
                        if (el && scrollKey && item._key === scrollKey) {
                            el.scrollIntoView({ block: 'nearest' });
                            setScrollKey(null);
                        }
                    }}
                    data-placeholder={`${dragAttr}-${index}`}
                    {...{ [`data-${dragAttr}`]: index }}
                    style={{ ...getRowStyle(index), ...(missing ? { background: 'var(--attention-wash)', borderRadius: 'var(--radius-sm)' } : {}) }}>
                    <SwipeRow className="item-row" onDelete={() => removeItem(item)} undoLabel="common.removing"
                        onDisable={holdable && isEnabled(item.enabled) ? () => setItemEnabled(index, false) : undefined}
                        onEnable={holdable && !isEnabled(item.enabled) ? () => setItemEnabled(index, true)  : undefined}
                        open={holdable && !isEnabled(item.enabled)}>
                        <div className="item-header">
                            <span className={`font-md row-inline gap-sm${canOpen ? ' pointer' : ''}`}
                                onClick={canOpen ? () => onOpenItem(item) : undefined}>
                                {item.execution_order}: <ActionIcon />{rowName(item)}
                            </span>
                            <div className="row-actions">
                                {linked.length > 1 && (
                                    <span className="btn btn-icon drag-handle" title={t('common.drag_reorder')}
                                        onPointerDown={e => onPointerDown(e, index)}
                                        onPointerMove={onPointerMove}
                                        onPointerUp={onPointerUp}
                                        onPointerCancel={onPointerCancel}><DragIcon /></span>
                                )}
                            </div>
                        </div>
                        {missing && (
                            <div className="pl-xs">
                                <span className="font-sm text-attention">{brokenRefsText(missing, labeler, t)}</span>
                            </div>
                        )}
                        {/* The routine's question, asked here because here is
                            where it was linked. Answering is not optional: a
                            marked action with no value is skipped at run time,
                            so an unanswered row says so rather than looking
                            finished. */}
                        {isParameterized(item) && (
                            <div className="pl-xs">
                                {send
                                    ? <RoutineValueField
                                        send={send}
                                        routine_cid={itemId(item)}
                                        value={item.answer}
                                        onChange={v => setItemValue(index, v)}
                                      />
                                    : null}
                                {item.answer === undefined && (
                                    <span className="font-sm text-attention">{t('routinelist.needs_value')}</span>
                                )}
                            </div>
                        )}
                    </SwipeRow>
                </div>
                );
            })}

            <Sheet
                open={sheetOpen}
                title={t('routinelist.add_sheet_title', { label })}
                options={options}
                multiSelect
                values={pending}
                onSelect={handlePick}
                onClose={commitSheet}
                onCancel={() => { setPending([]); setSheetOpen(false); }}
            />
        </div>
    );
}
