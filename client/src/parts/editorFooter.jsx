// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _editorFooter.jsx — pinned record-lifecycle footer for full-screen editors
// ============================================================================
// The actions that act on the RECORD rather than on its contents, pinned to the
// bottom of an editor's content (Watch, Routine, Curve, Schedule, Alert):
// "Delete" and "Disable".
//
// Delete owns the whole round-trip so every editor shares one flow:
//   1. optional impact probe (send with force:false) to learn what breaks,
//   2. a ModalConfirm listing those impacts,
//   3. the forced delete, then onDeleted() to pop the page + prune the list.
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
//
// `ImpactList` is a companion export: the standard styled "these will break"
// block, so each editor's renderImpacts stays a one-liner. `WatchImpacts` is the
// two-bucket version for anything watches GATE on — see the note above it, and
// `DeviceImpacts` the four-bucket version for deleting a device.
// ============================================================================

import { useState } from 'react';
import ModalConfirm from './modalConfirm.jsx';
import { DeleteIcon, PauseIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';
import { deviceLabel } from '../utils/labels.js';
import { KIND_LABEL_KEY } from '../utils/behavior.js';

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

// Registry table → the words the user knows those rows by. A table absent here
// is not listed: this exists to tell the user what they are about to lose, and
// a raw table name does not do that.
const _DISCARD_LABELS = {
    cluster_group_member: 'discard.cluster_group_member',
    kit_member:           'discard.kit_member',
    user_favorites:       'discard.user_favorites',
    timer:                'discard.timer',
    service_settings:     'discard.service_settings',
    service_interlock:    'discard.service_interlock',
};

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
// it. Tables with no name of their own stay out — a line reading
// "watch_source: 2" tells nobody anything.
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
                        items={(impacts.discards ?? []).filter(d => _DISCARD_LABELS[d.table])}
                        keyOf={d => d.table} nameOf={d => t(_DISCARD_LABELS[d.table])} />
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

export default function EditorFooter({
    send, command, idParams, itemName, title, question = null,
    probe = true, renderImpacts, navGuardRef, onDeleted,
    enabled = true, onDisable = null, deleteLabel, disableLabel,
}) {
    const { t } = useT();
    const [busy,        setBusy]     = useState(false);
    const [toggling,    setToggling] = useState(false);
    const [confirmOpen, setOpen]     = useState(false);
    const [impacts,     setImpacts]  = useState(null);

    async function handlePress() {
        if (busy) return;
        if (!probe) { setImpacts(null); setOpen(true); return; }
        setBusy(true);
        try {
            setImpacts(await send(command, { ...idParams, force: false }));
        } catch {
            setImpacts(null);
        } finally {
            setBusy(false);
            setOpen(true);
        }
    }

    async function handleConfirm() {
        setOpen(false);
        setBusy(true);
        try {
            await send(command, { ...idParams, force: true });
            if (navGuardRef) navGuardRef.current = null;   // record is gone — bypass the dirty guard
            onDeleted?.();
        } catch {
            setBusy(false);
        }
    }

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
                    <button className="btn btn-danger" onClick={handlePress} disabled={busy}>
                        <DeleteIcon />{deleteLabel ?? t('common.delete')}
                    </button>
                )}
                {onDisable && enabled && (
                    <button className="btn btn-secondary" onClick={handleDisable} disabled={toggling}>
                        <PauseIcon />{disableLabel ?? t('editcard.disable')}
                    </button>
                )}
            </div>

            <ModalConfirm
                open={confirmOpen}
                title={title}
                body={
                    <>
                        {question ?? (
                            <p>{t('common.delete_q1')}<strong>{itemName}</strong>{t('common.delete_q2')}</p>
                        )}
                        {impacts && renderImpacts?.(impacts)}
                    </>
                }
                confirmLabel={t('common.delete')}
                danger={true}
                onConfirm={handleConfirm}
                onCancel={() => setOpen(false)}
            />
        </>
    );
}
