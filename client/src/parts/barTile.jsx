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

import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useDragReorder } from '../hooks/useDragReorder.js';
import { useHoldToFire }    from '../hooks/useHoldToFire.js';
import { EditIcon, CheckIcon } from '../utils/Icons.jsx';
import Gate     from './gate.jsx';
import styles   from './barTile.module.css';
import { useT } from '../context/I18nContext.jsx';

// ── Tile ─────────────────────────────────────────────────────────────────────
// One button. Normal mode: long-press fires onPress (the fill-bar across the
// top of the tile bar shows the hold building — .hold-btn in index.css).
// Edit mode: a single tap opens the editor.
//
// `iconUrl` is a chosen icon from the curated set, masked so it inherits the
// button's currentColor; `glyph` is the fallback element when nothing is chosen.
// ★ THE NAME SCROLLS, IT DOES NOT WRAP (user, 2026-12-06). One line, clipped
// to the tile; a name longer than the tile runs past in a continuous loop
// (.tile-btn-name in index.css). A second copy follows the name a gap behind,
// so when the first has slid one name-and-gap to the left the copy sits exactly
// where it started and the loop restarts without a seam. Only an overflowing
// name moves: the distance is measured here and handed to the CSS as
// --tile-name-shift, and a name that fits carries no data-scroll, so it never
// animates and its copy is never shown.
const TILE_NAME_PX_PER_S = 25;      // reading pace of the loop

function useNameScroll() {
    const boxRef  = useRef(null);
    const nameRef = useRef(null);

    useLayoutEffect(() => {
        const box = boxRef.current, name = nameRef.current;
        if (!box || !name) return;
        const [text, copy] = name.children;
        const measure = () => {
            const width = text.offsetWidth;
            if (width - box.clientWidth > 1) {
                const shift = width + parseFloat(getComputedStyle(copy).marginLeft || 0);
                name.style.setProperty('--tile-name-shift', `${-shift}px`);
                name.style.setProperty('--tile-name-cycle', `${(shift / TILE_NAME_PX_PER_S).toFixed(1)}s`);
                name.dataset.scroll = '';
            } else {
                delete name.dataset.scroll;
            }
        };
        measure();
        // Both sides move: the name when a web font lands, the box when the bar
        // reflows. (The inline-block name is observed, not the inline text —
        // ResizeObserver never reports an inline element.)
        const ro = new ResizeObserver(measure);
        ro.observe(box);
        ro.observe(name);
        return () => ro.disconnect();
    }, []);

    return { boxRef, nameRef };
}

export function Tile({ label, iconUrl, glyph = null, active, changing, off, editMode, onPress, onOpenEditor }) {
    // Called unconditionally — the props are only spread when the tile is
    // pressable, but the hook itself can't sit behind a branch.
    const longPress = useHoldToFire(() => onPress?.());
    const { boxRef, nameRef } = useNameScroll();

    const cls = 'tile-btn hold-btn'
        + (active   ? ' active'   : '')
        + (changing ? ' changing' : '')
        + (off      ? ' off'      : '');

    const inner = (
        <>
            {iconUrl
                ? <span className="tile-btn-icon" style={{ '--tile-icon-url': `url("${iconUrl}")` }} aria-hidden="true" />
                : glyph}
            <span ref={boxRef} className="ellipsis">
                <span ref={nameRef} className="tile-btn-name">
                    <span>{label}</span>
                    <span aria-hidden="true">{label}</span>
                </span>
            </span>
        </>
    );

    if (editMode) return <button className={cls} onClick={onOpenEditor}>{inner}</button>;
    return <button className={cls} {...(onPress ? longPress : {})}>{inner}</button>;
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
}) {
    const { t } = useT();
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
            <div className={`tile-bar${selectable ? ' tile-bar--selectable' : ''}`}>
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
