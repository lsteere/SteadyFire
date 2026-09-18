// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _editorFooter.jsx — pinned record-lifecycle footer for full-screen editors
// ============================================================================
// The actions that act on the RECORD rather than on its contents, pinned to the
// bottom of an editor's content (Watch, Routine, Curve, Schedule, Alert):
// "Delete" and "Disable".
//
// Delete runs the shared round-trip in `useDeleteConfirm` below — probe, confirm
// with the impacts listed, commit — and this component is the BUTTON form of it.
// The list surfaces drive the same hook from a swipe.
//
// The two sit on ONE ROW, Delete leading. Both act on the record rather than on
// its contents, and stacked full-width they read as two unrelated offers.
//
// Disable is deliberately ONE-WAY here. Re-enabling lives on <DisabledBanner>
// at the top of the editor, which is where the eye lands and where the "this
// won't run" message already is — so exactly one enable/disable control is on
// screen at a time and nobody scrolls to the bottom hunting for it. An editor
// whose record has no enabled concept (Schedule, Curve) simply omits onDisable
// and gets the delete-only footer, unchanged.
//
// Props:
//   send          — WS command sender
//   command       — COMMANDS.*_DELETE to run; null/omitted hides the Delete
//                   button, for records that may be disabled but never deleted
//                   (a system alert)
//   idParams      — { <id_key>: value } identifying the record (e.g. { watch_cid })
//   itemName      — record name, shown in the default confirm question
//   question      — JSX replacing that default question outright, for a record
//                   whose deletion needs a sentence of its own (a device is
//                   unpaired FROM THE FABRIC, which the generic line can't say)
//   title         — ModalConfirm heading
//   deleteLabel   — Delete button text. Defaults to a bare "Delete" and every
//                   record editor takes that default: the button used to be
//                   given "Delete Watch"/"Delete Routine"/"Delete Curve"/…, which
//                   said the noun a third time — the page IS the watch, and the
//                   confirm dialog names it twice more. Override it only where
//                   the app's own word for the act is a different word (a device
//                   is REMOVED from the fabric, not deleted).
//   probe         — run a force:false impact probe first (default true)
//   renderImpacts — (probeResult) => JSX | null, describes what the delete breaks
//   enabled       — the record's current enabled state; the Disable button shows
//                   only while true (when false the banner owns re-enabling)
//   onDisable     — async () => void; omit entirely for records with no enabled
//                   concept, which hides the button
//   disableLabel  — Disable button text (defaults to "Disable")
//   navGuardRef   — the editor's dirty-nav guard; cleared before navigating so a
//                   confirmed delete never trips a stray "discard changes?" prompt
//   onDeleted()   — called after a successful delete
//   onError(msg)  — the app's showToast. A delete the server refuses has to say
//                   so: without this the button reports nothing and reads as
//                   broken. See the warning above useDeleteConfirm.
//
// `ImpactList` is a companion export: the standard styled "these will break"
// block, so each editor's renderImpacts stays a one-liner. `WatchImpacts` is the
// two-bucket version for anything watches GATE on — see the note above it, and
// `DeviceImpacts` the four-bucket version for deleting a device.
//
// `useDeleteConfirm` is the flow itself, hoisted out of this component so the
// surfaces that delete by GESTURE rather than by button share it — see the note
// above the hook.
// ============================================================================

import { useState, useRef } from 'react';
import ModalConfirm from './modalConfirm.jsx';
import { DeleteIcon, PauseIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';
import { deviceLabel } from '../utils/labels.js';
import { KIND_LABEL_KEY } from '../utils/behavior.js';
import { LOST_AS, labelled } from '../utils/remapLabels.js';

export function ImpactList({ heading, items, keyOf, nameOf }) {
    if (!items || items.length === 0) return null;
    return (
        <div className="font-md dim mt-md">
            <p><strong>{heading}</strong></p>
            <ul>{items.map((it, i) => <li key={keyOf ? keyOf(it) : i}>{nameOf ? nameOf(it) : it.name}</li>)}</ul>
        </div>
    );
}

// Deleting something records GATE on — a Mode, a Schedule — has two possible
// outcomes per record, and they are not the same news:
//
//   sole   — its only entry of that kind. Nothing is left for it to pass, so it
//            goes silent for good.
//   shared — it lists others too. It loses this one and keeps running.
//
// Announcing both as "permanently suppressed" is what made the Mode delete
// dialog read as nonsense: a record gating on four modes was listed as doomed
// by losing one of them.
//
// Each row also carries `kind`, because a watch whose sources are all clock
// edges is a Do SCHEDULE everywhere the user can see it — calling it a watch in
// a dialog names something that appears nowhere in the UI. So the headings name
// no type at all and each row says what it is. The words come from
// behavior.js's KIND_LABEL_KEY, which is where every list that mixes record
// kinds reads them (the routine editor's "Run by" is the other).
//
// ⚠ THE PROP IS `records`, NOT `watches`, BECAUSE A ROUTINE GATES ON AN ALLOW
// SCHEDULE TOO (migration 2079). The rows come from Watch.watchesReferencingMod
// and Routine.routinesReferencingMod, and a caller holding both simply hands
// over the concatenation — the two shapes agree on `name`, `sole` and `kind`,
// which is the entire contract this renders. Splitting them into two blocks
// would ask the sole/shared question twice and answer it under four headings.
export function WatchImpacts({ records, soleHeading, sharedHeading }) {
    const { t } = useT();
    const list  = records ?? [];

    const label = record =>
        `${record.name} (${t(KIND_LABEL_KEY[record.kind] ?? KIND_LABEL_KEY.watch)})`;
    const keyOf = record => record.watch_cid ?? record.routine_cid;

    return (
        <>
            <ImpactList heading={soleHeading}   items={list.filter(r =>  r.sole)}
                        keyOf={keyOf} nameOf={label} />
            <ImpactList heading={sharedHeading} items={list.filter(r => !r.sole)}
                        keyOf={keyOf} nameOf={label} />
        </>
    );
}

// What deleting a DEVICE costs, in the four buckets its probe reports
// (NODE_REMOVE / GROUP_DELETE / KIT_DELETE all answer in this shape).
//
// Here, beside the other two impact renderers, because TWO dialogs ask the
// question — the slide gesture on the devices list and the Delete button on the
// device page — and a second copy is how the two drift apart. It was the list's
// own inline block until the device page needed the same answer.
//
// ★ Watches and routines are only FLAGGED and can be re-pointed; everything
// under `discards` is gone for good. The dialog used to be silent about all of
// it. Columns with no name of their own stay out — a line reading
// "watch_source.target_cid: 2" tells nobody anything.
//
// ⭐⭐ THE WORDS COME FROM remapLabels.js, WHICH THE RE-PAIR DIALOG ALSO READS,
// and they are keyed by table AND column. This file kept its own copy keyed by
// TABLE, and that copy could not tell a device's own settings row from another
// service pointing at this one as its override indicator — so deleting an
// override indicator listed "Service names, images and settings" twice (with a
// duplicate React key) and never named the thing actually being broken.
export function DeviceImpacts({ impacts }) {
    const { t } = useT();
    if (!impacts) return null;
    return (
        <>
            <ImpactList heading={t('devices.watches_break')}
                        items={impacts.watches}  keyOf={x => x.watch_cid} />
            <ImpactList heading={t('devices.routines_break')}
                        items={impacts.routines} keyOf={x => x.routine_cid} />
            <ImpactList heading={t('devices.remove_discards')}
                        items={labelled(impacts.discards, LOST_AS)}
                        keyOf={d => `${d.table}.${d.column}`}
                        nameOf={d => t(LOST_AS[`${d.table}.${d.column}`])} />
            {/* The alternative, offered where the loss is described: if this
                device's identity is already on a live node, Delete is almost
                certainly the wrong button. */}
            {impacts.superseded_by && (
                <p className="font-md dim mt-md">
                    {t('devices.remove_superseded', { name: impacts.superseded_by.name || '' })}
                </p>
            )}
        </>
    );
}

// A device, a group and a kit are deleted by three different commands and ask
// three different questions — and BOTH the devices list and the device page put
// that question on screen. These two are the single copy of it.
//
// The heading key and the question, split because ModalConfirm takes the first
// as a string and the second as a node.
export function deviceDeleteTitleKey(device) {
    if (device?.is_group) return 'devices.delete_group_title';
    if (device?.is_kit)   return 'devices.delete_kit_title';
    return 'devices.remove_device_title';
}

export function DeviceDeleteQuestion({ device }) {
    const { t } = useT();
    if (!device) return null;

    if (device.is_group) {
        // A group's member count is part of the question — deleting one with
        // fifteen members in it is a different decision from deleting an empty one.
        const memberCount = device.services?.length ?? 0;
        return (
            <p>
                {t('devices.delete_group_q1')}<strong>{device.name}</strong>
                {memberCount > 0 ? ' ' + t('devices.group_members', { count: memberCount }) : ''}
                {t('devices.delete_group_q2')}
            </p>
        );
    }
    if (device.is_kit) {
        return (
            <p>
                {t('devices.delete_kit_q1')}<strong>{deviceLabel(device)}</strong>
                {t('devices.delete_kit_q2')}
            </p>
        );
    }
    // A real device names where it goes FROM. Deleting it unpairs it from the
    // fabric; the unit itself survives and can be commissioned again.
    return (
        <p>
            {t('devices.remove_device_q1')}<strong>{deviceLabel(device)}</strong>{t('devices.remove_device_q2')}
        </p>
    );
}

// ============================================================================
// useDeleteConfirm — the probe → confirm → delete round trip, once
// ============================================================================
// Every surface that deletes a record runs the same three steps: probe with
// `force: false` to learn what breaks, put those impacts in front of the user,
// then commit with `force: true`. The footer below drives it from a button; the
// routines, watches, schedules and devices lists drive it from a swipe, and the
// mode bar from a ⊖ badge. Six copies, and they had six different answers to the
// one question that matters:
//
//   ⚠ A REFUSED PROBE MUST NOT OPEN THE CONFIRM, AND A REFUSED DELETE MUST SAY
//   SO. Five of the six swallowed both. The probe caught the refusal and opened
//   an ordinary "Delete this?" dialog with an empty impact list, and the
//   confirmed delete caught the SAME refusal and said nothing — so a system
//   routine could be swiped, confirmed, and left exactly where it was with no
//   message anywhere. The gesture looked like it worked. That is what this hook
//   exists to make unrepeatable: the probe is what learns whether the delete is
//   possible, so a probe that fails is an ANSWER, never a reason to ask the
//   question anyway.
//
// A caller supplies where to send and what to say; the hook owns the state
// machine, the error policy and the dialog.
//
//   send          — WS command sender
//   resolve       — (record, context) => { command, idParams }; a function
//                   because three of the callers pick the command per record (a
//                   device, a group and a kit are three different commands) and
//                   one picks it per tab
//   title         — heading: a string, or (record, context) => string
//   question      — optional (record, context) => JSX replacing the default
//                   "Delete <name>?" line, for a record whose deletion needs a
//                   sentence of its own
//   renderImpacts — optional (probeResult, record, context) => JSX
//   probe         — run the force:false probe first (default true)
//   onDeleted     — (record, context) => void, after a successful delete
//   onError       — (message) => void; the app's toast. Omitted means the
//                   refusal goes unreported, which is the bug above — pass it.
//   confirmLabel  — confirm button text (defaults to "Delete")
//
// Returns { requestDelete(record, context), confirmModal, busy }. `context` is
// whatever the caller needs handed back to its own callbacks and cannot derive
// from the record — the schedules page's active tab is the only one, since a Do
// schedule IS a watch and nothing on the row says which list it was swiped in.
export function useDeleteConfirm({
    send, resolve, title, question, renderImpacts,
    probe = true, onDeleted, onError, confirmLabel,
}) {
    const { t, tError } = useT();
    const [open,    setOpen]    = useState(false);
    const [target,  setTarget]  = useState(null);
    const [context, setContext] = useState(null);
    const [impacts, setImpacts] = useState(null);
    const [busy,    setBusy]    = useState(false);
    // A ref as well as state: two taps on a swipe backdrop land in the same
    // frame, and the second must not fire a second probe before the first
    // render commits.
    const busyRef = useRef(false);

    function report(err) {
        onError?.(err?.code ? tError(err) : t('common.error', { error: err?.message ?? '' }));
    }

    function close() {
        setOpen(false);
        setTarget(null);
        setContext(null);
        setImpacts(null);
    }

    async function requestDelete(record, ctx = null) {
        if (busyRef.current) return;
        const spec = resolve(record, ctx);
        if (!spec?.command) return;

        if (!probe) {
            setTarget(record); setContext(ctx); setImpacts(null); setOpen(true);
            return;
        }

        busyRef.current = true;
        setBusy(true);
        try {
            const result = await send(spec.command, { ...spec.idParams, force: false });
            setTarget(record);
            setContext(ctx);
            setImpacts(result);
            setOpen(true);
        } catch (err) {
            report(err);                        // and the dialog never opens
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    }

    async function confirmDelete() {
        const record = target;
        const ctx    = context;
        if (!record) return;
        const spec = resolve(record, ctx);

        setOpen(false);                         // dismiss on the tap, not on the reply
        busyRef.current = true;
        setBusy(true);

        let failure = null;
        try {
            await send(spec.command, { ...spec.idParams, force: true });
        } catch (err) {
            failure = err;
        }

        busyRef.current = false;
        setBusy(false);
        close();

        // Reset first: onDeleted pops the page on an editor, so anything after
        // it would be setting state on a component that is going away.
        if (failure) report(failure);
        else         onDeleted?.(record, ctx);
    }

    // ★ A CALLER'S CALLBACKS ONLY EVER SEE A RECORD. This modal is built on every
    // render, open or not (ModalConfirm stays mounted while closed), so asking
    // title/question with nothing targeted handed every caller a null record and
    // a null context. The schedules page indexes DELETE_SPEC by that context and
    // crashed on first render; the other callers survived only by null-guarding.
    let heading = null;
    let body    = null;
    if (target != null) {
        heading = typeof title === 'function' ? title(target, context) : title;
        body = (
            <>
                {question
                    ? question(target, context)
                    : <p>{t('common.delete_q1')}<strong>{target.name}</strong>{t('common.delete_q2')}</p>}
                {impacts && renderImpacts?.(impacts, target, context)}
            </>
        );
    }

    const confirmModal = (
        <ModalConfirm
            open={open}
            title={heading}
            body={body}
            confirmLabel={confirmLabel ?? t('common.delete')}
            danger
            onConfirm={confirmDelete}
            onCancel={close}
        />
    );

    return { requestDelete, confirmModal, busy };
}

export default function EditorFooter({
    send, command, idParams, itemName, title, question = null,
    probe = true, renderImpacts, navGuardRef, onDeleted, onError,
    enabled = true, onDisable = null, deleteLabel, disableLabel,
}) {
    const { t } = useT();
    const [toggling, setToggling] = useState(false);

    const { requestDelete, confirmModal, busy } = useDeleteConfirm({
        send,
        resolve: () => ({ command, idParams }),
        title,
        question: question ? () => question : undefined,
        renderImpacts,
        probe,
        onError,
        onDeleted: () => {
            if (navGuardRef) navGuardRef.current = null;   // record is gone — bypass the dirty guard
            onDeleted?.();
        },
    });

    async function handleDisable() {
        if (toggling) return;
        setToggling(true);
        try { await onDisable?.(); }
        finally { setToggling(false); }
    }

    return (
        <>
            <div className="editor-footer">
                {command && (
                    <button
                        className="btn btn-danger"
                        onClick={() => requestDelete({ name: itemName })}
                        disabled={busy}
                    >
                        <DeleteIcon />{deleteLabel ?? t('common.delete')}
                    </button>
                )}
                {onDisable && enabled && (
                    <button className="btn btn-secondary" onClick={handleDisable} disabled={toggling}>
                        <PauseIcon />{disableLabel ?? t('editcard.disable')}
                    </button>
                )}
            </div>

            {confirmModal}
        </>
    );
}
