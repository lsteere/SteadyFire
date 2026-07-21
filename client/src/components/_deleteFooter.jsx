// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _deleteFooter.jsx — pinned "Delete …" footer for full-screen editors
// ============================================================================
// A destructive-action footer that sits at the bottom of an editor's content
// (Watch, Routine, Curve, Schedule, Alert). It owns the whole delete round-trip
// so every editor shares one flow:
//   1. optional impact probe (send with force:false) to learn what breaks,
//   2. a ModalConfirm listing those impacts,
//   3. the forced delete, then onDeleted() to pop the page + prune the list.
//
// Props:
//   send          — WS command sender
//   command       — COMMANDS.*_DELETE to run
//   idParams      — { <id_key>: value } identifying the record (e.g. { watch_cid })
//   itemName      — record name, shown in the confirm question
//   label         — button text (e.g. "Delete Watch")
//   title         — ModalConfirm heading
//   probe         — run a force:false impact probe first (default true)
//   renderImpacts — (probeResult) => JSX | null, describes what the delete breaks
//   navGuardRef   — the editor's dirty-nav guard; cleared before navigating so a
//                   confirmed delete never trips a stray "discard changes?" prompt
//   onDeleted()   — called after a successful delete
//
// `ImpactList` is a companion export: the standard styled "these will break"
// block, so each editor's renderImpacts stays a one-liner.
// ============================================================================

import { useState } from 'react';
import ModalConfirm from './_modalConfirm.jsx';
import { useT } from '../context/I18nContext.jsx';

export function ImpactList({ heading, items, keyOf, nameOf }) {
    if (!items || items.length === 0) return null;
    return (
        <div style={{ marginTop: 'var(--space-12)', fontSize: 'var(--font-size-md)', color: 'var(--text-muted)' }}>
            <p><strong>{heading}</strong></p>
            <ul>{items.map((it, i) => <li key={keyOf ? keyOf(it) : i}>{nameOf ? nameOf(it) : it.name}</li>)}</ul>
        </div>
    );
}

export default function DeleteFooter({
    send, command, idParams, itemName, label, title,
    probe = true, renderImpacts, navGuardRef, onDeleted,
}) {
    const { t } = useT();
    const [busy,        setBusy]    = useState(false);
    const [confirmOpen, setOpen]    = useState(false);
    const [impacts,     setImpacts] = useState(null);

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

    return (
        <>
            <div className="editor-delete-footer">
                <button className="btn btn-danger" onClick={handlePress} disabled={busy}>
                    {label}
                </button>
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
