// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _editorFooter.jsx — pinned record-lifecycle footer for full-screen editors
// ============================================================================
// The actions that act on the RECORD rather than on its contents, pinned to the
// bottom of an editor's content (Watch, Routine, Curve, Schedule, Alert):
// "Disable …" and "Delete …".
//
// Delete owns the whole round-trip so every editor shares one flow:
//   1. optional impact probe (send with force:false) to learn what breaks,
//   2. a ModalConfirm listing those impacts,
//   3. the forced delete, then onDeleted() to pop the page + prune the list.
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
//   itemName      — record name, shown in the confirm question
//   label         — delete button text (e.g. "Delete Watch")
//   title         — ModalConfirm heading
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
// two-bucket version for anything watches GATE on — see the note above it.
// ============================================================================

import { useState } from 'react';
import ModalConfirm from './modalConfirm.jsx';
import { PauseIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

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
// no type at all and each row says what it is.
//
// ⚠ THE PROP IS `records`, NOT `watches`, BECAUSE A ROUTINE GATES ON AN ALLOW
// SCHEDULE TOO (migration 2079). The rows come from Watch.watchesReferencingMod
// and Routine.routinesReferencingMod, and a caller holding both simply hands
// over the concatenation — the two shapes agree on `name`, `sole` and `kind`,
// which is the entire contract this renders. Splitting them into two blocks
// would ask the sole/shared question twice and answer it under four headings.
const _KIND_KEY = {
    schedule_do: 'common.kind_schedule',
    routine:     'common.kind_routine',
    watch:       'common.kind_watch',
};

export function WatchImpacts({ records, soleHeading, sharedHeading }) {
    const { t } = useT();
    const list  = records ?? [];

    const label = record =>
        `${record.name} (${t(_KIND_KEY[record.kind] ?? _KIND_KEY.watch)})`;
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

export default function EditorFooter({
    send, command, idParams, itemName, label, title,
    probe = true, renderImpacts, navGuardRef, onDeleted,
    enabled = true, onDisable = null, disableLabel,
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
                {onDisable && enabled && (
                    <button className="btn btn-secondary" onClick={handleDisable} disabled={toggling}>
                        <PauseIcon />{disableLabel ?? t('editcard.disable')}
                    </button>
                )}
                {command && (
                    <button className="btn btn-danger" onClick={handlePress} disabled={busy}>
                        {label}
                    </button>
                )}
            </div>

            <ModalConfirm
                open={confirmOpen}
                title={title}
                body={
                    <>
                        <p>{t('common.delete_q1')}<strong>{itemName}</strong>{t('common.delete_q2')}</p>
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
