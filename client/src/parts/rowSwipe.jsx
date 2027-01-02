// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// rowSwipe.jsx
// ============================================================================
// Wraps a single list row with horizontal swipe gestures: swipe left to delete
// (revealing a red trash background), and — when disable/enable are wired up —
// swipe right to disable and back left to re-enable. Reuses the shared
// useSwipeRow hook so the gesture behaves identically everywhere it's used.
// ★ Every slide in the app is drawn here — the Notes cards and to-do rows too.
// They once called the hook themselves and rebuilt the bands, the countdown and
// the triangles by hand; what they needed that this lacked is now a prop.
//
// Slide-to-disable (opt-in): when `onDisable`/`onEnable` are supplied the row
// gains a right-side rest-open detent — slide right past half the pause gutter
// to disable (the row then RESTS slid-open showing the pause icon); slide it
// back left to re-enable. Rows without these props keep the plain
// swipe-left-to-delete behaviour, unchanged.
//
// `onBlockedDisable` opens the same gutter for a row that has no out-of-service
// flag to set — the slide tracks, the commit spends itself on an explanation,
// and the row springs back. Withholding the gesture instead made the row read as
// broken rather than as an answer, which is the same reason a bridged child
// still slides left (removeBlockReason).
//
// A delete waits out the server's cancel window under an UndoBar before it fires
// (see `undo` in useSwipeRow.js). Pass `undo={false}` when onDelete does not
// delete on the spot — it opens a confirm dialog (already the chance to back
// out) or explains why it cannot — where a timer would only delay the answer.
//
// A right slide that ACTS (`onSwipeRight` — Notes' archive and restore) waits
// out the same window, under its own word (`rightLabel`) and band
// (`rightIcon`). It is the other meaning a right slide can have, so a row
// takes it or slide-to-disable, never both.
//
// Edge triangles say a row slides at all: one for each way it can go, on that
// side and pointing that way. LEFT: it slides left — delete, or remove. RIGHT:
// it slides right — out of service, or its action (archive, restore). TOP and
// BOTTOM: the held row can be moved up or down its list (`reorder`). The side
// carries the meaning, not a colour. Invisible at rest; while a press counts
// down the hold it fills in, solid exactly as the row arms — the only cue there
// is that a row must be HELD before it moves.
// See SwipeHints below.
//
// Props beyond the ones below are spread onto the moving row element, so a
// caller can pass `className`/`style` to keep the row's existing look.

import { useEffect }         from 'react';
import { useSwipeRow } from '../hooks/useSwipeRow.js';
import { useT }              from '../context/I18nContext.jsx';
import UndoBar               from './barUndo.jsx';
import { DeleteIcon, PauseIcon, SwipeHintIcon } from '../utils/Icons.jsx';
import styles                from './rowSwipe.module.css';

// Width of the slide-to-disable reveal gutter (px) — the row rests open by this
// much when disabled, and a right-slide must fully expose it to commit. Sized to
// the pause icon plus a little breathing room, so a disabled card gives up as
// little content width as possible.
const GUTTER = 44;
// Extra gap between the reveal gutter and the content so text isn't flush against
// the pause band when a card rests disabled.
const CONTENT_PAD = 10;
// How long a press must last before the edge triangles start to fill (ms), so a
// plain tap changes nothing on screen. The fill then spends the rest of the hold
// coming in, so it is still solid exactly as the row arms.
const HINT_DELAY_MS = 100;

// The edge triangles for one sliding row. Rendered AFTER the moving element, inside
// the same positioned wrap, so they paint above it without the row having to be
// positioned itself. Nothing shows while the row slides or counts down a delete:
// the reveal gutter is saying it then.
//   slidesLeft / slidesRight — a way the row goes; its triangle sits on that
//                  side, pointing that way
//   movesUp / movesDown — the same, for a row that can be moved in its list
//   restsOpen    — out of service: the pause band already says which way it
//                  slides, so only up and down show
//   atTop        — the gesture starts only in the row's header (`handle`), so
//                  the triangles sit beside that, not centred on what it carries
//   swipe        — the useSwipeRow result
function SwipeHints({ slidesLeft, slidesRight, movesUp = false, movesDown = false, restsOpen = false, atTop = false, swipe }) {
    if (!(slidesLeft || slidesRight || movesUp || movesDown) || swipe.dragging || swipe.pending) return null;
    const sides = !restsOpen && swipe.dx === 0;
    const held = swipe.holding || swipe.armed;
    const edge = `${styles.hint}${held ? ` ${styles.hintHeld}` : ''}`;   // up and down: the row's own edges
    const cls  = `${edge}${atTop ? ` ${styles.hintTop}` : ''}`;
    // Waits out a tap, then fills over the rest of the hold: solid as the row arms.
    const delay = Math.min(HINT_DELAY_MS, swipe.holdMs);
    const style = held ? {
        '--swipe-hint-delay': `${delay}ms`,
        '--swipe-hold-ms':    `${swipe.holdMs - delay}ms`,
    } : undefined;
    return (<>
        {sides && slidesLeft  && <span aria-hidden="true" className={`${cls} ${styles.hintLeft}`}  style={style}><SwipeHintIcon /></span>}
        {sides && slidesRight && <span aria-hidden="true" className={`${cls} ${styles.hintRight}`} style={style}><SwipeHintIcon /></span>}
        {movesUp     && <span aria-hidden="true" className={`${edge} ${styles.hintUp}`}    style={style}><SwipeHintIcon /></span>}
        {movesDown   && <span aria-hidden="true" className={`${edge} ${styles.hintDown}`}  style={style}><SwipeHintIcon /></span>}
    </>);
}

export default function SwipeRow({
    onDelete,
    undo       = true,               // false: onDelete confirms or explains — see above
    // The countdown's word. A row that only takes something OUT of a list —
    // a member from its group, a routine from a watch's Run — passes
    // 'common.removing', because the thing itself survives.
    undoLabel  = 'common.deleting',
    // A left slide on a row that cannot be deleted: it tracks, explains, and
    // springs back. No band — nothing is about to go.
    onBlockedDelete = null,
    // The right slide as an action — see above. `rightLabel` is the
    // countdown's word (an i18n key), `rightIcon` what its band shows.
    onSwipeRight = null,
    rightLabel = null,
    rightIcon  = null,
    // Its blocked answer, as onBlockedDelete is the left's.
    onBlockedSwipeRight = null,
    onDisable  = null,
    onEnable   = null,
    // A right-slide that CANNOT disable, but must say why rather than refuse to
    // move. Gets the same pause gutter and the same halfway commit as the real
    // thing — an explanation reachable only at some other distance is no better
    // than no explanation. See the group/kit header in deviceGestures.js.
    onBlockedDisable = null,
    // Its mirror: a row resting open on a flag it cannot put back (a service
    // whose whole DEVICE is disabled). The slide back tracks, explains, and the
    // row springs back open. See standaloneSwipeFor in deviceGestures.js.
    onBlockedEnable = null,
    open       = false,              // currently disabled → the row rests slid-open
    disabled   = false,
    // Restrict where the gesture may START, without changing what MOVES. A card
    // that holds its own swipeable rows grabs by its header and slides whole;
    // see the note in useSwipeRow.js.
    handle     = null,
    // A hold on a button arms the slide too — for rows whose hold has one
    // meaning (Notes). A field still keeps its press.
    holdOnControls = false,
    // Rows that slide as one — see `onSlide` / `follow` in useSwipeRow.js.
    onSlide    = null,
    follow     = null,
    // The held row also moves up and down its list: useDragReorder's
    // reorderFor(index, count). Null where it slides only.
    reorder    = null,
    // A press dragged off before its hold landed (the practice page).
    onUnheld   = null,
    background = 'var(--card-bg, var(--surface))',   // opaque color that covers the reveal gutter
    className  = '',
    style,
    children,
    ...rowProps
}) {
    const { t }  = useT();
    const detent = !!(onDisable || onEnable || onBlockedDisable || onBlockedEnable);
    const acts   = !detent && !!onSwipeRight;   // the right slide is an action
    const swipe  = useSwipeRow(onDelete, {
        undo,
        onSwipeRight:   acts ? onSwipeRight : null,
        onBlockedLeft:  onBlockedDelete,
        restOpenPx: detent ? GUTTER : 0,
        open,
        onOpen:     onDisable,
        onClose:    onEnable,
        onBlockedRight: detent ? onBlockedDisable : onBlockedSwipeRight,
        onBlockedClose: onBlockedEnable,
        handleSelector: handle,
        holdOnControls,
        onSlide,
        follow,
        reorder,
        onUnheld,
    });

    // A row that is tappable as a whole (onClick passed through rowProps) must
    // not fire that tap when the user was swiping: the gesture's pointer capture
    // makes the browser aim the closing click at this very row.
    const onClick = rowProps.onClick
        ? (e) => { if (!swipe.wasSwipe()) rowProps.onClick(e); }
        : undefined;

    // ★ AND THE SAME GUARD FOR CHILDREN THAT OWN THEIR OWN CLICK.
    // The line above only protects a caller that hands its tap TO this row.
    // Plenty don't — a device card's header and each ServiceCard carry their own
    // onClick, one level down — and for those the arm was doing nothing: hold
    // until the row unlatches, think better of it, lift, and the click that
    // follows opened the page. `swipedRef` is set at the ARM precisely so that
    // release means nothing, but nobody was reading it on the way past.
    //
    // Capture phase on the moving element, so it runs before any descendant's
    // handler and can stop the whole thing — one guard covering every child,
    // rather than each card re-plumbing wasSwipe() through its own tree.
    const onClickCapture = (e) => {
        if (!swipe.wasSwipe()) return;
        e.stopPropagation();
        e.preventDefault();
    };

    // If the row is disabled mid-gesture — e.g. a long-press opens the inline
    // editor while a small offset already exists — the pointerup that would snap
    // it back never reaches us. Reset so it doesn't return offset once re-enabled.
    useEffect(() => { if (disabled) swipe.reset(); }, [disabled]);

    // No gesture when disabled (unsaved draft etc.) — but the SAME tree. A row
    // that switches between the two (a to-do item while its text is edited)
    // must not remount what it holds, or the editor it just opened loses focus.
    const live = !disabled;

    // Truly "resting open" only when the row is actually parked at the open
    // detent — not merely `open && !dragging`. After a re-enable swipe the row
    // snaps to dx=0 immediately, but the controlled `open` prop stays true until
    // the enable round-trips; gating on the detent position keeps that lag from
    // yanking the row back to the fully-open layout mid-close.
    const restingOpen = live && detent && open && !swipe.dragging && swipe.dx >= GUTTER;
    // A card already holds its text off its edge with its own padding; only a
    // bare row needs CONTENT_PAD to keep it off the pause band.
    const isCard      = className.split(' ').includes('card');
    const active      = live && swipe.dragging;
    const gesture     = live ? {
        onPointerDown:   swipe.onPointerDown,
        onPointerMove:   swipe.onPointerMove,
        onPointerUp:     swipe.onPointerUp,
        onPointerCancel: swipe.onPointerCancel,
    } : null;

    return (
        // Clip only while the row is being dragged so its own overflow (menus,
        // etc.) isn't trapped at rest. `is-swiping` (while dragging) lets any
        // sticky header inside fall back to normal flow so the overflow:hidden
        // clip below can't shove it down onto the first row.
        // `is-slid-open` marks the resting-disabled state for the same reason
        // `is-swiping` marks the drag: the row is narrowed by GUTTER here, so a
        // child that bleeds outside its box (a sticky card header's negative
        // side margins) would hang over the pause gutter it just exposed. It is
        // a resting state, not a transient one, so it needs its own class —
        // nothing else on the page is in it long enough to notice otherwise.
        <div className={`${styles.wrap}${active ? ' is-swiping' : ''}${restingOpen ? ' is-slid-open' : ''}`} style={{ overflow: active ? 'hidden' : 'visible' }}>
            {/* Left reveal — slide-to-disable pause gutter (sliding right or resting open).
                Fixed to the gutter width so the icon sits centred in it, not adrift. */}
            {live && detent && swipe.dx > 0 && (
                <div className={styles.disableBg} style={{ width: GUTTER }}><PauseIcon /></div>
            )}
            {/* Left reveal — the right slide's action band (sliding right). */}
            {live && acts && swipe.dx > 0 && (
                <div className={`${styles.actionBg} ${styles.actionBgRight}`}>{rightIcon}</div>
            )}
            {swipe.pending === 'left' && (
                <UndoBar label={t(undoLabel)} background="var(--danger)"
                    durationMs={swipe.undoMs} onCancel={swipe.cancel} />
            )}
            {swipe.pending === 'right' && (
                <UndoBar label={t(rightLabel)} background="var(--accent)"
                    durationMs={swipe.undoMs} onCancel={swipe.cancel} />
            )}
            {/* Right reveal — swipe-to-delete trash gutter (sliding left). */}
            {live && onDelete && swipe.dx < 0 && (
                <div className={`${styles.actionBg} ${styles.actionBgDelete}`}><DeleteIcon /></div>
            )}
            <div
                className={className}
                style={live ? {
                    ...style,
                    ...swipe.style,
                    // At rest-open, hold the row open with margin (not transform):
                    // narrowing + a left margin lands the right edge flush (no
                    // horizontal overflow, menu button in view) WITHOUT a transform,
                    // whose containing-block would misplace the fixed card menu.
                    ...(restingOpen
                        // position:relative (not transform) so the content paints ABOVE
                        // the absolutely-positioned reveal gutter, without creating a
                        // containing block that would misplace the fixed card menu.
                        // paddingLeft keeps the text off the pause band; border-box so it
                        // stays inside the narrowed width and doesn't overflow.
                        ? {
                            position:  'relative',
                            transform: 'none',
                            marginLeft: GUTTER,
                            ...(isCard ? null : { paddingLeft: CONTENT_PAD }),
                            width:     `calc(100% - ${GUTTER}px)`,
                            boxSizing: 'border-box',
                          }
                        : null),
                    // Cover the row with an opaque background whenever it's offset, so
                    // the reveal gutter shows only in the exposed area — not behind the
                    // content (the card-layout row is itself transparent).
                    ...((active || restingOpen) ? { background } : null),
                } : style}
                {...gesture}
                {...rowProps}
                onClick={onClick}
                onClickCapture={onClickCapture}
            >
                {children}
            </div>
            {live && (
                <SwipeHints swipe={swipe} atTop={!!handle} restsOpen={detent && open}
                    movesUp={!!reorder?.up} movesDown={!!reorder?.down}
                    slidesLeft={!!(onDelete || onBlockedDelete)}
                    slidesRight={!!(onDisable || onBlockedDisable || acts || onBlockedSwipeRight)} />
            )}
        </div>
    );
}
