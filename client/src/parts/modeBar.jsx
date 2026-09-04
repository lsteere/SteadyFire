// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// modeBar.jsx
// ============================================================================
// Home-screen mode bar (replaces the old Modes page).
//
// The tiles, the gestures, the edit mode, the drag-reorder and the ⊖ badge all
// live in tileBar.jsx — this file is what a mode MEANS on that bar: long-press
// activates or deactivates, the badge deletes (after showing what breaks), the
// trailing buttons add a mode and open the switch log. The favourited routines
// on the Home page ride the same component, so a tile in either row answers to
// the same hold.
//
// Create/rename + linked actions live in the pushed Mode editor (pageModeEdit).

import { useMemo, useState, useRef } from 'react';
import { COMMANDS }         from '../../../shared/Shared.js';
import { getIconUrl, AddIcon, LogsIcon } from '../utils/Icons.jsx';
import TileBar      from './tileBar.jsx';
import ModalConfirm from './modalConfirm.jsx';
import BottomSheet  from './bottomSheet.jsx';
import { EventLogList } from './eventLogSection.jsx';
import { WatchImpacts } from './editorFooter.jsx';
import Gate         from './gate.jsx';
import { useT }     from '../context/I18nContext.jsx';

export default function ModeBar({
    modes, activeModeCid, changingModeCid, onModeActivate, onModeDeactivate, onModesChange, send, onOpenModeEdit,
}) {
    const { t } = useT();

    // The switch log covers EVERY mode at once — one chronology, because the
    // question is "when did the house change, and what changed it", which no
    // single mode can answer on its own. The union is just every mode's cid:
    // events.get already orders a multi-subject query by time.
    const [logOpen, setLogOpen] = useState(false);
    const modeCids = (modes || []).map(m => m.mode_cid).filter(Boolean);

    const [deleteTarget,      setDeleteTarget]      = useState(null);
    const [deleteImpacts,     setDeleteImpacts]     = useState({});
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const deleteProbingRef = useRef(false);

    // A mode with no icon of its own falls back to a name match ("Away" →
    // away.svg), then to the generic shield — the resolver's own default.
    //
    // ⚠ MEMOIZED FOR ITS IDENTITY, not for the cost of building it. TileBar
    // re-syncs its working order from `items` whenever that array changes, so a
    // fresh one per render would snap a just-dropped tile back to where it was
    // until the server confirmed the new order.
    const tiles = useMemo(() => (modes || []).map(m => ({
        key:      m.mode_cid,
        label:    m.name,
        iconUrl:  getIconUrl(m.icon || m.name),
        active:   m.mode_cid === activeModeCid,
        // NOT active yet: the mode it is replacing keeps its solid fill until
        // the switch routines finish. Blinking is what separates the two.
        changing: m.mode_cid === changingModeCid,
        mode:     m,
    })), [modes, activeModeCid, changingModeCid]);

    function handleReorder(next) {
        const orders = next.map(tile => tile.mode).filter(m => m.mode_cid)
            .map((m, idx) => ({ mode_cid: m.mode_cid, sort: idx + 1 }));
        send(COMMANDS.MODE_SAVE_ORDER, { orders })
            .then(() => {
                const ordered = orders.slice().sort((a, b) => a.sort - b.sort)
                    .map(o => modes.find(m => m.mode_cid === o.mode_cid)).filter(Boolean);
                onModesChange?.(ordered);
            })
            .catch(() => {});
    }

    // ── Delete ────────────────────────────────────────────────────────────────
    // Probe first (force: false returns what the deletion would break), then
    // confirm with that list in front of the user.

    async function handleDeletePress(mode) {
        if (deleteProbingRef.current) return;
        deleteProbingRef.current = true;
        setDeleteTarget(mode);
        try {
            setDeleteImpacts(await send(COMMANDS.MODE_DELETE, { mode_cid: mode.mode_cid, force: false }));
        } catch {
            setDeleteImpacts({ watches: [] });
        } finally {
            deleteProbingRef.current = false;
            setDeleteConfirmOpen(true);
        }
    }

    async function handleDeleteConfirm() {
        setDeleteConfirmOpen(false);
        try {
            await send(COMMANDS.MODE_DELETE, { mode_cid: deleteTarget.mode_cid, force: true });
            onModesChange?.(modes.filter(m => m.mode_cid !== deleteTarget.mode_cid));
        } catch {}
        setDeleteTarget(null);
    }

    // ── Render ────────────────────────────────────────────────────────────────

    return (
        <>
            <TileBar
                label={t('modebar.label')}
                layout="strip"
                selectable
                items={tiles}
                dragKey="mode-edit-row"
                onReorder={handleReorder}
                onPress={tile => tile.active ? onModeDeactivate?.() : onModeActivate?.(tile.key)}
                onOpenEditor={tile => onOpenModeEdit(tile.mode)}
                badge={{
                    title:   tile => t('modebar.delete_one', { name: tile.label }),
                    onClick: tile => handleDeletePress(tile.mode),
                }}
                editGate={COMMANDS.MODE_UPDATE}
                editTitle={t('modebar.edit_modes')}
                trailing={editMode => (
                    <>
                        {editMode && (
                            <button
                                className="btn btn-icon"
                                title={t('modebar.add_mode')}
                                onClick={() => onOpenModeEdit(null)}
                            ><AddIcon /></button>
                        )}

                        {/* The switch log. Reading history is a `read`, not an
                            edit, so it is gated on the command that fetches it
                            rather than on the one that changes a mode. Hidden
                            while editing: edit mode is for arranging the bar,
                            and a read-only button there is noise. */}
                        {!editMode && (
                            <Gate run={COMMANDS.EVENTS_GET}>
                                <button
                                    className="btn btn-icon"
                                    title={t('modebar.mode_log')}
                                    onClick={() => setLogOpen(true)}
                                ><LogsIcon /></button>
                            </Gate>
                        )}
                    </>
                )}
            />

            {/* Content-mode sheet: the same list the device card renders, with
                no card frame — opening it IS the expand.
                ⚠ THE SHEET BODY HAS NO SIDE PADDING, deliberately: a picklist row
                carries its own so its tap highlight can span the full width. Content
                brings its own instead — the same --space-lg the help sheet uses, so
                the two content sheets sit on one margin rather than each picking a
                number. Without it the rows run to the screen edge. */}
            <BottomSheet open={logOpen} title={t('modebar.mode_log')} onClose={() => setLogOpen(false)}>
                <div className="px-lg pb-lg">
                    <EventLogList send={send} cids={modeCids} />
                </div>
            </BottomSheet>

            <ModalConfirm
                open={deleteConfirmOpen}
                title={t('modebar.delete_title')}
                body={
                    <>
                        <p>{t('modebar.delete_q1')}<strong>{deleteTarget?.name}</strong>{t('modebar.delete_q2')}</p>
                        <WatchImpacts
                            records={deleteImpacts.watches}
                            soleHeading={t('modebar.impact_sole')}
                            sharedHeading={t('modebar.impact_shared')}
                        />
                    </>
                }
                confirmLabel={t('common.delete')}
                danger
                onConfirm={handleDeleteConfirm}
                onCancel={() => { setDeleteConfirmOpen(false); setDeleteTarget(null); }}
            />
        </>
    );
}
