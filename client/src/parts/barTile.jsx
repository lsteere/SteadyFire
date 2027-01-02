// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// barTile.jsx
// ============================================================================
// The home-screen tile bar: a row (or wrapped grid) of icon-over-name buttons
// with an inline edit mode. Two callers — the mode bar (barMode.jsx) and the
// favourited routines on the Home page — and one set of gestures between them,
// which is the point of it being one component:
//
//   Normal:  long-press a tile = do the thing (activate a mode / run a routine)
//            pencil = enter edit mode
//   Edit:    tap a tile = open its editor · drag = reorder · ⊖ badge = the
//            caller's destructive verb · Done = exit
//
// ★ LONG-PRESS IS THE WHOLE REASON THIS IS SHARED. Two tiles that look
// identical must not answer to different gestures — a favourited routine used
// to run on double-tap while a mode activated on hold, so the same square meant
// two things depending on which row it sat in. The tile owns the gesture; the
// caller owns only what it does.
//
// What the bar does NOT own: what the badge means, what a tile's press does,
// and any extra trailing buttons (the mode bar's Add and History). Those are
// props, so neither caller has to carry the other's features.
//
// Props:
//   label          vertical strip label to the left ("Mode"); null = none
//   layout         'strip' (one horizontal scroller) | 'grid' (wraps)
//   selectable     one tile on this bar can be THE selected one (a mode), so the
//                  rest dim to say they are not it. Off for bars whose tiles are
//                  momentary — a dim icon there would just read as broken.
//   items          [{ key, label, iconUrl, glyph, active, changing, off }]
//   dragKey        data-attribute name for useDragReorder (unique per bar)
//   onReorder      (nextItems) => void — fired with the whole reordered array
//   onPress        (item) => void — long-press, normal mode only
//   onOpenEditor   (item) => void — tap, edit mode only
//   badge          { title(item), onClick(item), glyph } — omit for no badge.
//                  `glyph` is what the pip DRAWS, which is how it says what it
//                  does: a minus deletes, a heart un-favourites.
//   editGate       COMMANDS.* the pencil is gated on
//   editTitle      tooltip for the pencil
//   trailing       (editMode) => JSX — extra buttons above the pencil
//   namesSetting   which person's setting says how a name fits (utils/nameFit.js):
//                  'mode_names' or 'routine_names'

import { useState, useEffect } from 'react';
import { useDragReorder } from '../hooks/useDragReorder.js';
import { useHoldToFire }    from '../hooks/useHoldToFire.js';
import { EditIcon, CheckIcon } from '../utils/Icons.jsx';
import Gate     from './gate.jsx';
import styles   from './barTile.module.css';
import { useT } from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { NAME_FIT, nameFit, nameFitProps } from '../utils/nameFit.js';

// ── Tile ─────────────────────────────────────────────────────────────────────
// One button. Normal mode: long-press fires onPress (the fill-bar across the
// top of the tile bar shows the hold building — .hold-btn in index.css).
// Edit mode: a single tap opens the editor.
//
// `iconUrl` is a chosen icon from the curated set, masked so it inherits the
// button's currentColor; `glyph` is the fallback element when nothing is chosen.
// ★ HOW A NAME FITS IS THE PERSON'S CHOICE (user, 2026-12-14), one setting per
// bar since 2026-12-17 — My Settings › Mode Names and Favorite Routine Names
// (utils/nameFit.js holds the choices and defaults):
//   No limit  the whole name, on as many lines as it needs (the default — the
//             only choice that always shows all of it)
//   1–4 lines cut with "…" after the last
//   Hide      icons only; the name stays the button's accessible name and
//             tooltip, and comes back in edit mode, where you arrange tiles
//             and need to tell them apart. A tile with no icon of its own
//             keeps its name: every one of them draws the same fallback
//             glyph, and these buttons FIRE on a hold.
// ⚠ The looping scroll (2026-12-06) is RETIRED by the user, not lost — do not
// bring it back as a fourth choice.
export function Tile({ label, iconUrl, glyph = null, active, changing, off, names, editMode, onPress, onOpenEditor }) {
    // Called unconditionally — the props are only spread when the tile is
    // pressable, but the hook itself can't sit behind a branch.
    const longPress = useHoldToFire(() => onPress?.());

    const cls = 'tile-btn hold-btn'
        + (active   ? ' active'   : '')
        + (changing ? ' changing' : '')
        + (off      ? ' off'      : '');
    const showName = names !== NAME_FIT.HIDE || editMode || !iconUrl;

    const inner = (
        <>
            {iconUrl
                ? <span className="tile-btn-icon" style={{ '--tile-icon-url': `url("${iconUrl}")` }} aria-hidden="true" />
                : glyph}
            {showName && <span className="tile-btn-name">{label}</span>}
        </>
    );
    // A hidden name still names the button, for a screen reader and a hover.
    const named = showName ? {} : { 'aria-label': label, title: label };

    if (editMode) return <button className={cls} {...named} onClick={onOpenEditor}>{inner}</button>;
    return <button className={cls} {...named} {...(onPress ? longPress : {})}>{inner}</button>;
}

// ── TileBar ──────────────────────────────────────────────────────────────────

export default function TileBar({
    label = null,
    layout = 'strip',
    selectable = false,
    items,
    dragKey,
    onReorder,
    onPress,
    onOpenEditor,
    badge = null,
    editGate = null,
    editTitle,
    trailing = null,
    namesSetting,
}) {
    const { t } = useT();
    const { settings } = useUser();
    const names = nameFit(settings, namesSetting);
    const [editMode, setEditMode] = useState(false);
    const [ordered,  setOrdered]  = useState(items || []);

    useEffect(() => { setOrdered(items || []); }, [items]);

    // Drag-reorder (edit mode only). Long-press a tile to lift it, then drag; a
    // quick swipe just scrolls the strip so off-screen tiles stay reachable, and
    // a plain tap opens the editor.
    const dnd = useDragReorder(dragKey, (from, to) => {
        setOrdered(prev => {
            const next = [...prev];
            const [moved] = next.splice(from, 1);
            next.splice(to, 0, moved);
            onReorder?.(next);
            return next;
        });
    });

    return (
        <>
            {editMode && (
                <div className="font-sm dim" style={{ gridColumn: '1 / -1', columnSpan: 'all', padding: 'var(--space-xs) 0 0' }}>
                    {t('tilebar.sort_hint')}
                </div>
            )}
            <div className={`tile-bar${selectable ? ' tile-bar--selectable' : ''}`} {...nameFitProps(names)}>
                {label && <span className="tile-bar-label font-md dim">{label}</span>}

                <div className={layout === 'grid' ? 'tile-bar-grid' : 'tile-bar-scroll'}>
                    {ordered.map((item, index) => (
                        <div
                            key={item.key}
                            {...{ [`data-${dragKey}`]: index }}
                            className={styles.tileSlot}
                            style={editMode ? dnd.getRowStyle(index) : undefined}
                            onPointerDown={editMode ? e => dnd.onPointerDown(e, index) : undefined}
                            onPointerMove={editMode ? dnd.onPointerMove : undefined}
                            onPointerUp={editMode ? dnd.onPointerUp : undefined}
                            onPointerCancel={editMode ? dnd.onPointerCancel : undefined}
                        >
                            {editMode && badge && (
                                <button
                                    className={styles.badge}
                                    title={badge.title?.(item)}
                                    onPointerDown={e => e.stopPropagation()}
                                    onClick={e => { e.stopPropagation(); badge.onClick(item); }}
                                >{badge.glyph ?? '−'}</button>
                            )}
                            <Tile
                                label={item.label}
                                iconUrl={item.iconUrl}
                                glyph={item.glyph}
                                active={item.active}
                                changing={item.changing}
                                off={item.off}
                                names={names}
                                editMode={editMode}
                                onPress={item.off ? null : () => onPress?.(item)}
                                onOpenEditor={() => onOpenEditor?.(item)}
                            />
                        </div>
                    ))}
                </div>

                {/* Trailing controls — fixed (never shrink or scroll away). The
                    caller's extras stack directly above the Done/pencil toggle. */}
                <div className="col gap-sm shrink-0">
                    {trailing?.(editMode)}

                    {/* Entering edit mode (reorder/badge/open editor) is a step
                        beyond pressing a tile, so it is gated on the caller's
                        editing command rather than on the one a press runs. */}
                    <Gate run={editGate}>
                        <button
                            className="btn btn-icon"
                            title={editMode ? t('common.done') : editTitle}
                            onClick={() => setEditMode(e => !e)}
                        >
                            {editMode ? <CheckIcon /> : <EditIcon />}
                        </button>
                    </Gate>
                </div>
            </div>
        </>
    );
}
