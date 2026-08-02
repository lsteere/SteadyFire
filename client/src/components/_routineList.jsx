// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _routineList.jsx
// ============================================================================
// Reusable controlled list of linked "actions". By default it manages routines
// (used by the mode editor). When an `alerts` list is supplied (the watch
// editor), the picker also offers alerts, so one ordered list can mix routines
// and alerts.
//
// Linked item shape:
//   routine → { kind:'routine', routine_cid, name, execution_order, _key }
//   alert   → { kind:'alert',   alert_id,    name, execution_order, _key }
//   (legacy items with no `kind` are treated as routines — mode editor.)
//
// Props:
//   routines — full routine list (for the picker)
//   alerts   — full alert list (optional; enables mixing alerts in)
//   linked   — current ordered linked items
//   label    — section heading (e.g. "Run", "On Select")
//   onChange — called with the full updated linked array on every change

import { useState, useRef, useEffect } from 'react';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import BottomSheet, { newItemOption } from './_bottomSheet.jsx';
import SwipeRow        from './_swipeRow.jsx';
import { DragIcon, AddIcon, AlertIcon, ActionIcon } from '../utils/Icons.jsx';
import RoutineValueField    from './_routineValue.jsx';
import { routineDisplayName, referenceValue, referenceParams } from '../../../shared/RoutineParam.js';
import { paramValueLabel, newKey }  from '../utils/helpers.js';
import { useT }             from '../context/I18nContext.jsx';

const itemKind = (item) => item.kind ?? 'routine';
const itemId   = (item) => (itemKind(item) === 'alert' ? item.alert_id : item.routine_cid);
// Encode a linked item to its picker option value ("r:<cid>" | "a:<id>"), so the
// sheet can seed its checkmarks from the current selection and buildItem() can
// round-trip a picked value back to an item.
const encodeItem = (item) => (itemKind(item) === 'alert' ? `a:${itemId(item)}` : `r:${itemId(item)}`);

// ── Linked item ⇄ server `actions` shape ────────────────────────────────────
// This list owns the linked-item shape documented above, so the translation to
// and from the server's `actions` payload lives here too — anything that edits a
// run list (watch, Do row, mode) converts through these rather than
// open-coding the mapping and drifting from the shape.
// `params` is this link's answer to a parameterized routine's "?" — it belongs
// to the LINK, not the routine, which is the whole point: one "Cool To ?" run
// at 72 by one time-frame and at 73 by the next.
//
// `kind` is passed when the payload doesn't carry one — a watch returns its
// routines and alerts in two lists, a mode returns one list whose kind is in the
// cid prefix. Every caller lands here either way, so a field added to the shape
// is added once.
//
// `_key` is part of the shape, so it is minted HERE rather than bolted on by
// each caller afterwards. Two of the three callers did bolt it on and the Do
// grid did not, leaving its run rows keyed by array index — and the two that did
// used their own per-mount counters, the pattern documented on newKey().
//
// ⚠ Not safe as a bare `.map(linkedFromAction)`: map passes the INDEX as the
// second argument, which lands in `kind` and silently makes every alert read as
// a routine. Call it as `.map(a => linkedFromAction(a))`.
export function linkedFromAction(a, kind = itemKind(a)) {
    return kind === 'alert'
        ? { kind: 'alert',   alert_id:    a.action_cid ?? a.alert_id,    name: a.name, execution_order: a.execution_order, enabled: a.enabled, _key: newKey('al') }
        : { kind: 'routine', routine_cid: a.action_cid ?? a.routine_cid, name: a.name, execution_order: a.execution_order, enabled: a.enabled, params: a.params ?? null, _key: newKey('al') };
}
export function actionsFromLinked(linked) {
    return (linked || []).map(it => ({
        kind:    itemKind(it),
        id:      itemId(it),
        enabled: it.enabled === 0 ? 0 : 1,
        params:  itemKind(it) === 'alert' ? null : (it.params ?? null),
    }));
}

/**
 * A run list as its owner's dirty signature sees it.
 *
 * Third field of the same tuple, in the third editor, was where this broke: the
 * watch, the Do row and the mode each hand-listed the fields that count as an
 * edit, so `params` reached one of the three and changing a routine's value left
 * the other two calling themselves clean with Save greyed out. The list owns
 * what a link IS, so it owns what a changed link looks like too — a field added
 * to the shape above is now covered here by construction.
 *
 * Position carries execution_order (this list renumbers on every add, remove and
 * reorder), so it is the array order and not a field.
 */
export function linkedSig(linked) {
    return (linked || []).map(it => [
        itemKind(it), itemId(it),
        it.enabled === 0 ? 0 : 1,
        it.params ?? '',
    ]);
}

/**
 * What ONE linked row is called.
 *
 * A parameterized routine's name carries the "?" it asks about, and the link
 * carries the answer, so a row reads "Cool To ?=73" — the "?" saying a value is
 * passed in, the "=73" saying which one THIS link passes. Neither half is
 * knowable from the routine alone or from the link alone, which is why the rule
 * lives with the link shape rather than in whichever surface is drawing it: the
 * Do grid's collapsed time-frame printed `item.name` raw and showed five
 * identical "Cool To ?" rows for five different temperatures.
 *
 * The routine record is passed in rather than looked up here — callers already
 * hold a map or a list for their own reasons, and the RULE is what needs one
 * home, not the lookup.
 *
 * @param {object}   item    - a linked item (see the shape above)
 * @param {object}   routine - the routine record it points at, when known
 * @param {Function} t       - i18n lookup, for naming a command-valued answer
 * @returns {string}
 */
export function linkedName(item, routine, t) {
    const base = item.name || itemId(item);
    if (itemKind(item) !== 'routine' || !routine?.is_parameterized) return base;
    return routineDisplayName(base, true, paramValueLabel(referenceValue(item.params), t));
}

// Sentinel option values for the "create a new …" rows in the add sheet.
const ADD_ROUTINE = '__add_routine__';
const ADD_ALERT   = '__add_alert__';
// Quick-action rows encode their index into `quickActions` ("q:0", "q:1", …).
const QUICK_PREFIX = 'q:';

export default function RoutineList({
    routines, alerts = [], linked, label, onChange,
    // Opt-in: slide a linked row right to HOLD (disable) it — the item stays in
    // the list but the runtime skips it (action.enabled = 0). Only the watch Run
    // list wires this today; callers whose save path doesn't persist `enabled`
    // leave it off so the gesture never half-works.
    holdable = false,
    // Tapping a linked routine row opens that routine in its editor (optional —
    // the row name becomes tappable only when this is supplied). Receives the
    // routine_cid. Alerts are not affected.
    onOpenRoutine,
    // Unique drag scope. Defaults to `label`; pass an explicit key when several
    // RoutineLists share one label (e.g. one "Run" per Do-grid row) so their
    // drag data-attributes don't collide.
    dragKey,
    // "＋ New …" flow (optional — rows appear only when the callback is given):
    active, onCreateRoutine, onCreateAlert,
    newRoutineId, newAlertId, onConsumeNewRoutine, onConsumeNewAlert,
    // One-tap quick actions for a targeted service (optional). Each is
    // { cluster_cid, command, name, label } — a parameterless command the run can
    // fire (On/Off/Toggle). Picking one calls onQuickAction to find-or-create the
    // backing routine, then links it. Only commands with NO materialized routine
    // yet appear here (once created they show as a normal routine row), so the
    // list never duplicates an existing routine.
    quickActions = [], onQuickAction,
    // Server comms — needed only to ask what a parameterized routine's value
    // input should look like. Without it such a routine still links and still
    // shows its "?"; it just cannot be answered here.
    send,
}) {
    const { t } = useT();
    const [sheetOpen, setSheetOpen] = useState(false);
    // Ids picked in the currently-open sheet, committed together on close — the
    // same buffered multi-select the Kit member picker uses. Reset each open.
    const [pending,   setPending]   = useState([]);

    // Armed while the user is off creating a new routine/alert in its editor;
    // the baseline is the newest id at arm time, so only an id that changed on
    // return (something was actually created) gets auto-appended.
    const [awaiting,  setAwaiting]  = useState(null); // null | 'routine' | 'alert'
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

    // Append a linked item (routine or alert) to the end and remember its key so
    // the new row scrolls into view. One path for both manual picks and the
    // auto-append after creating a new routine/alert.
    function appendItem(item) {
        const _key = newKey('al');
        onChange([...linked, { ...item, execution_order: linked.length + 1, _key }]);
        setScrollKey(_key);
    }

    // Picker option values encode kind so routines and alerts never collide:
    //   "r:<routine_cid>" | "a:<alert_id>". Resolve one to a bare linked item.
    function buildItem(value) {
        const [tag, ...rest] = value.split(':');
        const id = rest.join(':');
        if (tag === 'a') {
            const alert = (alerts || []).find(a => a.alert_id === id);
            return alert ? { kind: 'alert', alert_id: id, name: alert.name } : null;
        }
        const routine = (routines || []).find(r => r.routine_cid === id);
        return routine ? { kind: 'routine', routine_cid: id, name: routine.name } : null;
    }

    // Sheet tap router: the "＋ New …" rows arm the create round-trip (and leave
    // the sheet — it portals to <body>, so it would float over the pushed editor);
    // every other row toggles into the pending buffer, committed on close.
    function handlePick(value) {
        if (value === ADD_ROUTINE) { arm('routine', newRoutineId, onCreateRoutine); return; }
        if (value === ADD_ALERT)   { arm('alert',   newAlertId,   onCreateAlert);   return; }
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
    // the newly created routine/alert if one appeared (id changed vs. the arm-time
    // baseline), then disarm. No sheet reopen — the item is now linked, not in the
    // picker. Backing out without creating leaves the list untouched.
    useEffect(() => {
        if (!awaiting || !active) return;
        if (awaiting === 'routine' && newRoutineId != null && newRoutineId !== baselineRef.current) {
            appendItem({ kind: 'routine', routine_cid: newRoutineId,
                         name: (routines || []).find(r => r.routine_cid === newRoutineId)?.name });
            onConsumeNewRoutine?.();
        } else if (awaiting === 'alert' && newAlertId != null && newAlertId !== baselineRef.current) {
            appendItem({ kind: 'alert', alert_id: newAlertId,
                         name: (alerts || []).find(a => a.alert_id === newAlertId)?.name });
            onConsumeNewAlert?.();
        }
        setAwaiting(null);
    }, [awaiting, active, newRoutineId, newAlertId]); // eslint-disable-line react-hooks/exhaustive-deps

    function removeItem(index) {
        onChange(
            linked.filter((_, i) => i !== index)
                  .map((a, i) => ({ ...a, execution_order: i + 1 }))
        );
    }

    // Hold (disable) / resume (enable) a linked item — buffered like the rest of
    // the list; the flag persists on the caller's Save and the runtime skips it.
    function setItemEnabled(index, on) {
        onChange(linked.map((a, i) => i === index ? { ...a, enabled: on ? 1 : 0 } : a));
    }

    // This link's answer to a parameterized routine. Buffered like everything
    // else here and written by the caller's Save.
    function setItemValue(index, value) {
        onChange(linked.map((a, i) => i === index ? { ...a, params: referenceParams(value) } : a));
    }

    /** Does this linked routine ask for a value? */
    function isParameterized(item) {
        return itemKind(item) === 'routine'
            && !!routineByCid.get(itemId(item))?.is_parameterized;
    }

    // What a row is called — the shared rule (linkedName), so this list and the
    // Do grid's collapsed time-frames cannot come to name one link two ways.
    const rowName = (item) => linkedName(item, routineByCid.get(itemId(item)), t);

    // Full routine lookup so a linked routine that is broken can be flagged
    // inline — the same way the routine editor flags a broken action.
    const routineByCid = new Map((routines || []).map(r => [r.routine_cid, r]));
    function brokenMissing(item) {
        if (itemKind(item) !== 'routine') return null;
        const full = routineByCid.get(itemId(item));
        if (!full) return null;
        const refs = (full.actions || []).filter(a => a.is_dangling && a.dangling_cid).map(a => a.dangling_cid);
        if (full.is_dangling !== 1 && refs.length === 0) return null;
        return refs.length > 0 ? refs.join(', ') : t('common.unknown_ref');
    }

    const options = [
        // One-tap quick actions first (hoisted): "Lamp — On" / "Lamp — Off".
        // action:true so a tap fires immediately (find-or-create + link) instead
        // of toggling into the buffered multi-select.
        ...quickActions.map((qa, i) => ({
            value: `${QUICK_PREFIX}${i}`, label: qa.label, icon: <ActionIcon />, action: true, atTop: true,
        })),
        // A parameterized routine wears its "?" in the picker too — you can see
        // it will ask for something before you choose it.
        ...(routines || [])
            .map(r => ({
                value: `r:${r.routine_cid}`,
                label: routineDisplayName(r.name || r.routine_cid, !!r.is_parameterized),
                icon:  <ActionIcon />,
            })),
        ...(alerts || [])
            .filter(a => !a.is_system)
            .map(a => ({ value: `a:${a.alert_id}`, label: a.name || a.alert_id, icon: <AlertIcon /> })),
        // Hoisted to the top: create a brand-new routine/alert, then return
        // here with it linked (action rows don't close the sheet themselves).
        ...newItemOption(ADD_ROUTINE, t('noun.routine'), !!onCreateRoutine),
        ...newItemOption(ADD_ALERT,   t('noun.alert'),   !!onCreateAlert),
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
                const missing = brokenMissing(item);
                const canOpen = itemKind(item) === 'routine' && !!onOpenRoutine;
                return (
                <div key={item._key ?? index}
                    ref={el => {
                        if (el && scrollKey && item._key === scrollKey) {
                            el.scrollIntoView({ block: 'nearest' });
                            setScrollKey(null);
                        }
                    }}
                    data-placeholder={`${dragAttr}-${index}`}
                    {...{ [`data-${dragAttr}`]: index }}
                    style={{ ...getRowStyle(index), ...(missing ? { background: 'var(--palette-amber-wash)', borderRadius: 'var(--radius-sm)' } : {}) }}>
                    <SwipeRow className="item-row" onDelete={() => removeItem(index)}
                        onDisable={holdable && item.enabled !== 0 ? () => setItemEnabled(index, false) : undefined}
                        onEnable={holdable && item.enabled === 0 ? () => setItemEnabled(index, true)  : undefined}
                        open={holdable && item.enabled === 0}>
                        <div className="item-header">
                            <span className={`font-md row-inline gap-sm${canOpen ? ' pointer' : ''}`}
                                onClick={canOpen ? () => onOpenRoutine(itemId(item)) : undefined}>
                                {item.execution_order}: {itemKind(item) === 'alert' ? <AlertIcon /> : <ActionIcon />}{rowName(item)}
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
                                <span className="font-sm text-amber">{t('common.broken_missing', { refs: missing })}</span>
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
                                        value={referenceValue(item.params)}
                                        onChange={v => setItemValue(index, v)}
                                      />
                                    : null}
                                {referenceValue(item.params) === undefined && (
                                    <span className="font-sm text-amber">{t('routinelist.needs_value')}</span>
                                )}
                            </div>
                        )}
                    </SwipeRow>
                </div>
                );
            })}

            <BottomSheet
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
