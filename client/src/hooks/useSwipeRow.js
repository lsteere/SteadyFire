// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useSwipeRow.js
// ============================================================================
// Returns pointer handlers + a transform style for a row that can be swiped
// horizontally. A left swipe past `threshold` fires onDismiss(); an optional
// right swipe past `threshold` fires onSwipeRight() (e.g. slide-left = delete,
// slide-right = archive). Each direction is only enabled when its handler is
// supplied — a falsy handler clamps that direction, so existing left-only
// callers are unaffected. Locks to the horizontal axis so vertical list
// scrolling is unaffected.
//
// Optional `onBlockedLeft` / `onBlockedRight`: when there's no real handler for
// that direction (onDismiss / onSwipeRight) but a blocked callback is set, the
// drag still tracks and a completed swipe fires the blocked callback then snaps
// back — no dismiss/action, no undo. Lets a caller explain why the action is
// unavailable (e.g. a toast) instead of the swipe silently doing nothing.
//
// Optional `undo`: a completed left/right swipe does NOT fire immediately.
// Instead it enters a `pending` state and arms a timer that fires the action
// after the server's cancel window (config.swipe_cancel_seconds, read from
// settings — no caller supplies a number); callers render an UndoBar and call
// cancel() to abort. Callers that omit `undo` keep firing instantly.
//   ★ The timer fires the handler of the LATEST render, not the one captured
//     when the swipe ended. A list edited during the window (a second row
//     deleted) has moved on, and the old closure's copy of it would put the
//     first row back.
//   ★ A pending action is COMMITTED, never dropped, when the row unmounts
//     (the user left the page) or on any tap outside an UndoBar — the user has
//     moved on. The tap case is what makes Save honest: an editor's Save reads
//     the draft, and a delete still counting down would otherwise be saved as a
//     row that was never deleted. Cancel is the only way to undo. The click a
//     swipe itself ends with is not a tap, so a second swipe leaves the first
//     one pending.
//
// Rest-open detent (opt-in via `restOpenPx > 0`) — used by slide-to-disable.
// The row can *rest* slid open to the right by `restOpenPx` px, exposing a
// gutter behind it. It is a stateful toggle, not a transient action:
//   • `open` (controlled) says whether the row currently rests open.
//   • From CLOSED, sliding right past HALF the gutter commits onOpen(); sliding
//     left past `threshold` still commits onDismiss() (delete). With no onOpen
//     but an onBlockedRight, that same slide fires the blocked callback and
//     springs back — a gutter is there to be answered, not to be inert.
//   • From OPEN, sliding left past `threshold` commits onClose(); sliding
//     right is clamped at the detent. With no onClose but an onBlockedClose,
//     that slide fires the blocked callback and springs back OPEN — the flag
//     holding the row open is one this row cannot put back.
//   • onOpen/onClose fire at once even with `undo` — a disable is its own
//     undo (slide it back), so a cancel window there would only be a delay.
// When `restOpenPx` is 0 (the default) none of this engages and the hook
// behaves exactly as the transient left/right swipe above.
//
// Hold to arm (ON by default). A row does not slide the moment a finger
// touches it: the press must sit still for the server's swipe hold first
// (config.swipe_hold_ms, System Settings › User Interface), at which point
// the row ARMS — it ticks the haptic, rings itself with `.swipe-armed`, and only
// then does dragging move it. This is what keeps a thumb travelling down a list
// from peeling rows open by accident: movement in ANY direction before the arm
// forfeits the whole gesture for that touch, so the list scrolls exactly as if
// the row had no swipe on it at all, and a finger swept across the card during
// the hold does not arm it either. Arming claims the press, so releasing without
// sliding does nothing rather than reading as a tap; and the slide is measured
// from where the finger sits AT the arm, not where it first landed.
// Pass `holdMs` to override the server's delay; `holdMs: 0` opts out and gets
// the old touch-and-slide behaviour. Nothing does now — Notes did, until it
// took the hold like everywhere else (2026-10-29).
//
// `onUnheld` hears of a press that set off before its hold landed — the touch is
// forfeit, and the person has the right idea but not the hold. The practice page
// (pagePractice.jsx) answers it.
//
// A row that also MOVES (`reorder`, from useDragReorder's reorderFor). One hold,
// two answers: once armed, sideways slides the row and up or down lifts it to be
// put somewhere else in its list. This hook owns the hold and the choice; the
// moving itself is useDragReorder's, handed over whole. Two timers on one press
// is what this avoids. A list whose hold is set to 0 still slides on touch, but
// lifting always takes a hold, or the list could not be scrolled. A row with
// nothing to slide (a note card on Home, an attribute in its sheet) is lifted whichever way it is dragged.
//
// Grab HERE, move ALL OF IT (`handleSelector`). By default the element you press
// is the element that slides, which is right for a plain row. A card that
// contains its own swipeable rows needs the two separated: the press must start
// on the card's own identity region (its header), but what slides is the whole
// card, header and rows together — a header that slid out from over its own
// content would read as the header being the thing disabled.
//
// So `handleSelector` says WHERE a gesture may start; the moving element is the
// one carrying the handlers, as always. A pointerdown outside the handle is
// ignored outright, which is also what arbitrates the nesting: the outer card
// simply never arms on a press that landed in a service row, and the inner row
// never sees one that landed on the header. No stopPropagation, no capture
// fight, no _CONTROL_SELECTOR surgery — the two gestures are reading disjoint
// regions of the same card.
//
// Rows that slide AS ONE (`onSlide` / `follow`, with useSlideGroups below). A
// slide can act on more rows than the one touched — a routine's If with its Else
// and End — and a batch that commits as one but
// moves one row reads as a single-row action. The touched row reports its live
// state through `onSlide`; a row handed that state as `follow` WEARS it: the
// leader's offset while it drags, and the leader's countdown (with the leader's
// Cancel) while it waits. The follower's own gesture is untouched — whichever
// row the finger lands on leads.

import { useRef, useState, useCallback, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { isControlTarget, isOwnPressTarget } from '../utils/helpers.js';
import { useUser } from '../context/UserContext.js';
import { SWIPE_CANCEL_SECONDS_DEFAULT, SWIPE_HOLD_MS_DEFAULT } from '../../../shared/Shared.js';
import { MOVE_SLOP as _ARM_SLOP } from './useLongPress.js';

// _ARM_SLOP — straight-line movement (px) tolerated between touch-down and the
// arm; past it the finger is travelling, not holding, and the touch is forfeit.
// Comes from useLongPress because it is the same question that hook asks, and
// two answers to it is what made this gesture feel unreliable: a finger resting
// on a phone drifts several px over 350ms, and the old local 10px limit
// forfeited on a tremor with no cue and no way back short of lifting off.
// Horizontal travel (px) after the arm that commits the gesture to a slide.
// Deliberately small: by this point the press has already been held and claimed,
// so the only question left is "has the finger started moving sideways yet",
// not "which of two gestures is this".
const _AXIS_LOCK = 4;
// The same travel for a row that can also be lifted: there IS a second gesture
// to choose between, so wait until the direction is past a finger's wobble (six
// pixels was not), then the larger axis wins. Well short of any commit distance.
const _DIRECTION_LOCK = 10;
// Marks the armed row so CSS can show it lifted; also suppresses the text
// selection / callout a long press would otherwise raise (same job as .pressing).
const _ARM_CLASS = 'swipe-armed';
// Haptic tick at the moment of arming. Short — a confirmation, not a buzz.
const _ARM_HAPTIC_MS = 10;

// ★ THE BROWSER'S OWN LONG-PRESS. A finger held on text gets the browser's
// selection and its Copy / Select all bar after its own delay (~500ms on
// Android), which a swipe hold of 350ms does not outrun once the finger rests
// a moment before sliding. So for the whole of a TOUCH press on a row, from
// touch-down, the row takes `.pressing` (no selection, no callout — the class
// useLongPress already sets for the same reason), and the long-press menu is
// cancelled while any such press is live. A mouse is left alone: it has no
// long-press menu, and selecting a row's text with one still works. Text on a
// sliding row is copied from wherever it is edited — a Notes item's slide is
// off while it is open for editing.
// Window-level and registered on first use, before any touch, as
// useDragReorder's blocker is: a listener added mid-press is too late.
const _PRESS_CLASS = 'pressing';
let _livePresses = 0;
let _menuBlocked = false;
function _blockMenu() {
    if (_menuBlocked) return;
    _menuBlocked = true;
    window.addEventListener('contextmenu', (e) => { if (_livePresses > 0) e.preventDefault(); }, { capture: true });
}

// Every swipe waiting out its cancel window, as a function that commits it now.
const _PENDING = new Set();
let _listening = false;
// Set by end() for the one click a held or slid press produces on release (see
// swipedRef). That click is the gesture, not a tap.
let _gestureClick = false;

// A tap is the user moving on, and whatever it does may read the list a pending
// swipe is about to change (Save most of all) — so commit first. flushSync
// re-renders before React dispatches this same click, so its handler sees the
// list with the row gone. An UndoBar's own Cancel is exempt.
function _commitPendingOnTap(e) {
    if (_gestureClick) { _gestureClick = false; return; }
    if (_PENDING.size === 0) return;
    if (e.target instanceof Element && e.target.closest('[data-undo-bar]')) return;
    flushSync(() => { for (const commitNow of [..._PENDING]) commitNow(); });
}

function _listen() {
    if (_listening) return;
    _listening = true;
    document.addEventListener('click', _commitPendingOnTap, true);
    document.addEventListener('pointerdown', () => { _gestureClick = false; }, true);
}

// The style a row wears at horizontal offset `dx`. Exported because a row can be
// carried by ANOTHER row's drag (a routine's If carries its Else and End), and a follower must wear the leader's exact style — same
// transform, same transition — rather than a second copy of this rule.
export function swipeStyle(dx, dragging) {
    return {
        // Only emit a transform while actually offset. A non-`none` transform at
        // rest creates a stacking context that would trap descendants' z-index
        // (e.g. a card's dropdown menu paints behind the next card).
        transform:  dx ? `translateX(${dx}px)` : 'none',
        transition: dragging ? 'none' : 'transform 0.18s ease',
        touchAction: 'pan-y',
    };
}

// The live slide of every group of rows that move as one, keyed by group. An
// entry exists only while its leader is dragging or counting down; `id` is the
// leader, and a second row's report is ignored until the first rests — only one
// row can own a gesture.
export function useSlideGroups() {
    const [groups, setGroups] = useState({});
    const report = useCallback((group, id, s) => setGroups(prev => {
        const cur = prev[group];
        if (!s.dragging && !s.pending) {
            if (!cur || cur.id !== id) return prev;
            const { [group]: _gone, ...rest } = prev;
            return rest;
        }
        if (cur && cur.id !== id) return prev;
        if (cur && cur.dx === s.dx && cur.dragging === s.dragging && cur.pending === s.pending) return prev;
        return { ...prev, [group]: { id, ...s } };
    }), []);
    return { groups, report };
}

// A group's entry as row `id` should follow it — never its own report.
export function followOf(entry, id) {
    return entry && entry.id !== id ? entry : null;
}

export function useSwipeRow(
    onDismiss,
    {
        threshold = 80,
        onSwipeRight = null,
        onBlockedLeft = null,
        onBlockedRight = null,
        undo = false,
        restOpenPx = 0,
        open = false,
        onOpen = null,
        onClose = null,
        onBlockedClose = null,
        holdMs: holdMsOverride = null,
        handleSelector = null,
        // A hold that starts on a button arms the slide too (Notes): only a
        // field keeps its press (isOwnPressTarget).
        holdOnControls = false,
        onSlide = null,
        follow = null,
        // Lets the held row be moved up and down its list — see `reorder` above.
        reorder = null,
        // A press dragged off before its hold landed — see `onUnheld` above.
        onUnheld = null,
    } = {},
) {
    const { settings } = useUser() ?? {};
    const undoMs = undo ? (settings?.swipe_cancel_seconds ?? SWIPE_CANCEL_SECONDS_DEFAULT) * 1000 : 0;
    const holdMs = holdMsOverride ?? settings?.swipe_hold_ms ?? SWIPE_HOLD_MS_DEFAULT;
    const detent = restOpenPx > 0;
    const restAt = detent && open ? restOpenPx : 0;   // resting offset for current state

    const [dx, setDx]           = useState(restAt);   // total translate (px)
    const [dragging, setDragging] = useState(false);  // horizontal drag in progress
    const [pending, setPending] = useState(null);     // null | 'left' | 'right' | 'open' | 'close'
    const [armed, setArmed]     = useState(false);    // hold completed — the row will slide
    const [holding, setHolding] = useState(false);    // pressed and still, counting toward the arm
    const dxRef         = useRef(restAt);
    const startRef      = useRef(null);   // { x, y } the slide is measured from, or null while idle
    const lastPosRef    = useRef(null);   // { x, y } of the most recent move, for re-basing at the arm
    const axisRef       = useRef(null);   // 'x' sliding | 'y' lifted (reorder) | null until locked
    const liftableRef   = useRef(false);  // held long enough to lift (reorder rows only)
    const reorderRef    = useRef(reorder);  // the latest render's: a list can renumber mid-press
    reorderRef.current  = reorder;
    const baseRef       = useRef(restAt); // resting offset captured at gesture start
    const draggingRef   = useRef(false);
    const timerRef      = useRef(null);   // pending-undo timeout handle
    const commitNowRef  = useRef(null);   // commits the pending swipe now (also in _PENDING)
    const holdTimerRef  = useRef(null);   // arm-on-hold timeout handle
    const armedRef      = useRef(false);  // same as `armed`, readable inside handlers
    const elRef         = useRef(null);   // row element, for the armed class
    const pressElRef    = useRef(null);   // row element wearing .pressing (touch press only)
    // The pointer this gesture belongs to. A second finger landing mid-drag (a
    // palm, the other thumb) fires its own pointerdown/move/up on the same
    // element; without this it would re-home the gesture to the new contact
    // point and the row would jump or forfeit under a finger that never moved.
    const pointerRef    = useRef(null);
    // True once the current gesture locked to a horizontal swipe. The pointer
    // capture taken below retargets pointerup to the row, so the browser fires a
    // click ON THE ROW when the swipe ends — a row-level onClick would treat the
    // swipe as a tap. Stays set until the next pointerdown, which is exactly the
    // window that stray click lands in.
    const swipedRef     = useRef(false);

    const allowLeft  = !!onDismiss || !!onBlockedLeft;
    const allowRight = !!onSwipeRight || !!onBlockedRight;
    const slides     = allowLeft || allowRight || detent;   // false: the row only moves (`reorder`)

    const set = (v) => { dxRef.current = v; setDx(v); };

    // Drop the arm — cancels a hold still counting down, and clears the armed
    // state and its class if the hold already landed. Safe to call at any point.
    const disarm = useCallback(() => {
        if (holdTimerRef.current) { clearTimeout(holdTimerRef.current); holdTimerRef.current = null; }
        armedRef.current = false;
        liftableRef.current = false;
        reorderRef.current?.claim(false);
        setArmed(false);
        setHolding(false);
        if (elRef.current) { elRef.current.classList.remove(_ARM_CLASS); elRef.current = null; }
        if (pressElRef.current) {
            pressElRef.current.classList.remove(_PRESS_CLASS);
            pressElRef.current = null;
            _livePresses--;
        }
    }, []);

    // Keep the resting position in sync when the controlled `open` state flips
    // (e.g. onOpen committed and the entity became disabled) — but never yank the
    // row mid-drag or while an undo window is open.
    useEffect(() => {
        if (!draggingRef.current && !pending) set(restAt);
    }, [restAt, pending]);

    const fire = useCallback((dir) => {
        if      (dir === 'left')  onDismiss?.();
        else if (dir === 'right') onSwipeRight?.();
        else if (dir === 'open')  onOpen?.();
        else if (dir === 'close') onClose?.();
    }, [onDismiss, onSwipeRight, onOpen, onClose]);
    // The pending timer calls THIS, so it reaches the latest render's handlers.
    const fireRef = useRef(fire);
    fireRef.current = fire;

    // Abort a pending swipe (the undo affordance).
    const cancel = useCallback(() => {
        if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
        _PENDING.delete(commitNowRef.current);
        commitNowRef.current = null;
        setPending(null);
        set(restAt);
    }, [restAt]);

    // Snap the row back to its resting position and forget any in-flight gesture.
    // Used when the row is taken out of the gesture (e.g. it becomes disabled
    // mid-swipe) so a leftover offset doesn't reappear when it returns.
    const reset = useCallback(() => {
        pointerRef.current = null;
        startRef.current = null;
        lastPosRef.current = null;
        if (axisRef.current === 'y') reorderRef.current?.cancel();
        axisRef.current  = null;
        draggingRef.current = false;
        setDragging(false);
        disarm();
        set(restAt);
    }, [restAt, disarm]);

    // A row unmounting mid-hold drops the hold; one unmounting mid-undo COMMITS
    // — leaving the page is not asking for the row back.
    useEffect(() => () => {
        if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
        if (pressElRef.current) { pressElRef.current = null; _livePresses--; }
        // Unreleased, the claim would keep the page from scrolling for good.
        if (liftableRef.current) {
            reorderRef.current?.claim(false);
            if (axisRef.current === 'y') reorderRef.current?.cancel();
        }
        commitNowRef.current?.();
    }, []);

    // Report this row's live slide to the rows that move with it. Through a ref,
    // so a caller may pass a fresh closure every render.
    const onSlideRef = useRef(onSlide);
    onSlideRef.current = onSlide;
    useEffect(() => {
        onSlideRef.current?.({ dx, dragging, pending, undoMs, cancel });
    }, [dx, dragging, pending]);   // eslint-disable-line react-hooks/exhaustive-deps
    // A leader that disappears mid-slide must release its followers.
    useEffect(() => () => onSlideRef.current?.({ dx: 0, dragging: false, pending: null }), []);

    const onPointerDown = useCallback((e) => {
        // A SECOND finger is not this gesture's. It lands with isPrimary false,
        // and without this it would re-home an in-flight drag to its own contact
        // point — the row jumping or forfeiting under a finger that never moved.
        // Checked first, so a stray contact can't even clear the state the
        // primary one is using. A fresh primary press is always allowed to take
        // over, so a lost pointerup can never leave the row permanently deaf.
        if (e.isPrimary === false) return;
        // Any new press ends the last gesture's claim on its release click —
        // including a press this row then declines (a control, outside the
        // handle). Cleared further down instead, a header slide left the flag
        // set and SwipeRow's click guard ate the next tap anywhere on the card.
        swipedRef.current = false;
        // A sheet opened from inside the row (its help, a picker) is drawn
        // elsewhere on the page, but React still bubbles its presses to here.
        // They are not on the row.
        if (!e.currentTarget.contains(e.target)) { startRef.current = null; return; }
        // A press that starts ON A CONTROL (button, input, a live
        // service control …) is that control's, not the row's — arm nothing, so
        // the touch reaches it untouched. This is the ONLY place the swipe opts
        // out: a child must never blanket-stopPropagation pointerdown, because
        // that also kills the gesture over the empty space it happens to span
        // (the right-hand badge/power column is a full-height strip).
        // With holdOnControls a button is not in that list: its tap stays its
        // own (a hold's release click is eaten by SwipeRow's guard).
        if (holdOnControls ? isOwnPressTarget(e) : isControlTarget(e)) { startRef.current = null; return; }
        // Scoped to a handle: a press anywhere else on the moving element is not
        // this gesture's to claim. Checked AFTER isControlTarget so a control
        // sitting inside the handle (the favorite star on a card header) still
        // wins its own press.
        if (handleSelector && !e.target?.closest?.(handleSelector)) {
            startRef.current = null;
            return;
        }
        pointerRef.current = e.pointerId;
        startRef.current = { x: e.clientX, y: e.clientY };
        lastPosRef.current = startRef.current;
        axisRef.current  = null;
        baseRef.current  = restAt;
        // No pointer capture here — let a plain tap focus the row's input.

        // A touch press is this row's from the start: see THE BROWSER'S OWN
        // LONG-PRESS above. Released by disarm, which every ending runs.
        if (e.pointerType !== 'mouse' && !pressElRef.current) {
            _blockMenu();
            pressElRef.current = e.currentTarget;
            pressElRef.current.classList.add(_PRESS_CLASS);
            _livePresses++;
        }

        // Arm immediately when no hold is configured; otherwise start counting.
        // A row that can be lifted counts a hold even then: see `reorder` above.
        armedRef.current = !holdMs;
        const armMs = holdMs || (reorderRef.current ? SWIPE_HOLD_MS_DEFAULT : 0);
        if (!armMs) return;
        elRef.current = e.currentTarget;
        setHolding(!!holdMs);
        holdTimerRef.current = setTimeout(() => {
            holdTimerRef.current = null;
            // THE SLIDE IS MEASURED FROM HERE, not from where the finger landed.
            // A finger resting for the hold settles a few px, and every one of them
            // used to count against the slide: the row jumped that far the
            // instant it armed, and worse, the drift was still in ddx/ddy when
            // the axis was decided — so a press that had crept downward could
            // elect a vertical gesture before the user had moved at all. The
            // hold's job is finished at this instant; the slide starts here.
            if (lastPosRef.current) startRef.current = lastPosRef.current;
            armedRef.current = true;
            // From here up and down are the row's too, so the browser must not
            // start a scroll with them.
            if (reorderRef.current) {
                liftableRef.current = true;
                reorderRef.current.claim(true);
            }
            setArmed(true);
            setHolding(false);
            elRef.current?.classList.add(_ARM_CLASS);
            navigator.vibrate?.(_ARM_HAPTIC_MS);
            // Arming claims the press: whatever happens next belongs to the
            // gesture, so a release without a slide must not read as a tap and
            // open the row. (Same flag the swipe-end uses — see wasSwipe.)
            swipedRef.current = true;
        }, armMs);
    }, [restAt, holdMs, handleSelector, holdOnControls]);

    const onPointerMove = useCallback((e) => {
        if (pointerRef.current !== e.pointerId) return;
        if (!startRef.current) return;
        if (axisRef.current === 'y') { reorderRef.current?.move(e); return; }
        const ddx = e.clientX - startRef.current.x;
        const ddy = e.clientY - startRef.current.y;

        // Not armed yet: the finger is meant to be holding still.
        //
        // ★ TRAVEL IN EITHER AXIS FORFEITS, measured the way useLongPress
        // measures it. Sideways drift was once exempt so an early start would
        // not kill the touch — but then a finger swept across the whole card
        // during the hold still armed it, and the hold meant nothing on that
        // axis. Starting early now forfeits; the missing ring is the cue to lift
        // and press again. Drift inside the slop is absorbed by the re-base.
        if (!armedRef.current) {
            lastPosRef.current = { x: e.clientX, y: e.clientY };
            if (Math.hypot(ddx, ddy) > _ARM_SLOP) { startRef.current = null; disarm(); onUnheld?.(); }
            return;
        }

        // ★ ARMED, ON A ROW THAT CAN BE LIFTED — choose, once, by the larger
        // axis. Either answer does something, so a misread wobble moves the row
        // rather than leaving it ringed and dead.
        if (!axisRef.current && liftableRef.current) {
            if (Math.hypot(ddx, ddy) <= _DIRECTION_LOCK) return;
            if ((!slides || Math.abs(ddy) > Math.abs(ddx)) && reorderRef.current) {
                axisRef.current = 'y';
                reorderRef.current.lift(e, startRef.current);
                return;
            }
        }

        // Slides on touch, still waiting to be liftable: travel is not a hold.
        if (holdTimerRef.current && Math.hypot(ddx, ddy) > _ARM_SLOP) {
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = null;
        }

        // ★ ARMED — THE ONLY AXIS LEFT IS X. There is no vertical verdict to
        // reach: the hold already claimed the press, and if the user does pan
        // vertically the BROWSER decides that (touch-action: pan-y), takes the
        // touch, and fires pointercancel, which ends the gesture cleanly. Voting
        // on it ourselves off six pixels of travel was the fickleness — a 3px/4px
        // wobble leaving the hold read as "vertical" and killed the slide for the
        // rest of the touch, with the row sitting there ringed and unresponsive.
        if (!axisRef.current && slides && Math.abs(ddx) > _AXIS_LOCK) {
            axisRef.current = 'x';
            if (holdTimerRef.current) { clearTimeout(holdTimerRef.current); holdTimerRef.current = null; }
            // Now that it IS a horizontal swipe, capture the pointer so the
            // gesture keeps tracking even if it leaves the row.
            e.currentTarget.setPointerCapture?.(e.pointerId);
            draggingRef.current = true;
            swipedRef.current   = true;
            setDragging(true);
        }
        if (axisRef.current !== 'x') return;

        let v = baseRef.current + ddx;
        if (detent) {
            // Never past the detent on the right; never past flush on the left.
            v = Math.min(restOpenPx, v);
            v = Math.max(baseRef.current > 0 ? 0 : (allowLeft ? v : 0), v);
        } else {
            // Transient swipe: clamp to whichever directions have a handler.
            if (!allowLeft)  v = Math.max(0, v);
            if (!allowRight) v = Math.min(0, v);
        }
        set(v);
    }, [allowLeft, allowRight, slides, detent, restOpenPx, disarm, onUnheld]);

    const commit = useCallback((dir) => {
        if (undoMs > 0 && (dir === 'left' || dir === 'right')) {
            // Defer the action and expose `pending` so the caller can offer undo.
            // Snap the row back to its current resting position; the caller's
            // status bar covers it during the grace window.
            set(restAt);
            setPending(dir);
            const commitNow = () => {
                clearTimeout(timerRef.current);
                timerRef.current = null;
                _PENDING.delete(commitNow);
                commitNowRef.current = null;
                setPending(null);
                fireRef.current(dir);
            };
            commitNowRef.current = commitNow;
            _PENDING.add(commitNow);
            _listen();
            timerRef.current = setTimeout(commitNow, undoMs);
        } else {
            fire(dir);
        }
    }, [fire, undoMs, restAt]);

    const end = useCallback((e) => {
        // Only the pointer that started the gesture can end it — see pointerRef.
        // A synthetic call (reset paths) passes no event and always counts.
        if (e && pointerRef.current !== e.pointerId) return;
        pointerRef.current = null;
        const wasArmed = armedRef.current;
        disarm();
        // Mark the release click as the gesture's own, for _commitPendingOnTap.
        // If none comes (a pointercancel sends none), the next press clears it.
        if (swipedRef.current) _gestureClick = true;
        // Lifted: the drop is useDragReorder's. The row itself never slid.
        if (axisRef.current === 'y') {
            axisRef.current  = null;
            startRef.current = null;
            if (e?.type === 'pointerup') reorderRef.current?.drop(e);
            else                         reorderRef.current?.cancel();
            return;
        }
        if (!startRef.current) return;
        // The browser took an unheld press to scroll with. On a row that moves up
        // and down, that is how setting off too soon looks on a touch screen.
        if (e?.type === 'pointercancel' && !wasArmed && reorderRef.current) onUnheld?.();
        startRef.current = null;
        draggingRef.current = false;
        setDragging(false);
        // Released before the hold landed — a tap, or a press too brief. Nothing
        // moved, so there is nothing to commit; leave the row where it rests.
        if (!wasArmed) return set(restAt);
        const d = dxRef.current;

        if (detent) {
            if (baseRef.current > 0) {
                // Resting open: slide left past the halfway point to close (enable).
                // d is clamped to [0, restOpenPx] while open, so measure against it.
                // Snap flush shut first so the row doesn't sit open during a (possibly
                // slow) enable round-trip before the `open` prop flips — mirrors the
                // delete branch below.
                if (d <= restOpenPx / 2) {
                    if (onClose) { set(0); return commit('close'); }
                    onBlockedClose?.();
                }
                return set(restOpenPx);            // not far enough, or blocked — stay open
            }
            // Resting closed: a right slide past the halfway point disables; left
            // past threshold deletes. Halfway, NOT the full gutter: `d` is
            // clamped to restOpenPx, so asking for the whole 44px meant asking
            // the user to land exactly on the ceiling — a 40px slide sprang back
            // and did nothing, which reads as the gesture ignoring you. Snap the
            // row open first so it completes visually, rather than sitting
            // half-slid until the `open` prop round-trips (mirrors 'close').
            //
            // A row with a BLOCKED right — a gutter to slide but nothing to open,
            // because a group has no collective on/off — explains itself and
            // springs back. Exactly the pair the left side already carries two
            // lines down. It shares the real gesture's gutter AND its halfway
            // commit deliberately: the answer has to be reachable at the distance
            // the user already learned, or "nothing happened" is what they get
            // instead of the reason.
            if (d >= restOpenPx / 2) {
                if (onOpen)         { set(restOpenPx); return commit('open'); }
                if (onBlockedRight) { onBlockedRight(); return set(0); }
            }
            // Delete is transient (unlike disable/enable it fires no `open` prop
            // change to reset us), so snap the row back to rest before firing — else a
            // cancelled delete-confirm leaves the row stuck offset.
            if (onDismiss && d <= -threshold)  { set(0); return commit('left'); }
            if (!onDismiss && onBlockedLeft && d <= -threshold) { onBlockedLeft(); return set(0); }
            return set(0);                          // not far enough — stay closed
        }

        // Transient left/right swipe (no detent).
        set(0);
        const dir = (allowLeft  && d <= -threshold) ? 'left'
                  : (allowRight && d >=  threshold) ? 'right' : null;
        if (!dir) return;
        // A swipe with no real handler for its direction is "blocked" — explain
        // why (onBlockedLeft/onBlockedRight) and snap back; nothing happens, no
        // undo window.
        if (dir === 'left'  && !onDismiss)    { onBlockedLeft?.();  return; }
        if (dir === 'right' && !onSwipeRight) { onBlockedRight?.(); return; }
        commit(dir);
    }, [commit, onDismiss, onSwipeRight, onOpen, onClose, onBlockedClose, onBlockedLeft, onBlockedRight, allowLeft, allowRight, threshold, detent, restOpenPx, disarm, restAt, onUnheld]);

    // What the row SHOWS: the leader's slide while it drags, the leader's
    // countdown while it waits, otherwise its own.
    const led     = follow?.dragging ? follow : null;
    const waiting = !pending && follow?.pending ? follow : null;
    const shownDx       = led ? led.dx : dx;
    const shownDragging = led ? true   : dragging;

    return {
        style:   swipeStyle(shownDx, shownDragging),
        swiping: shownDragging,   // true only while a horizontal drag is in progress
        dragging: shownDragging,
        armed,                    // hold landed — the row is live and will slide
        holding,                  // pressed and counting toward the arm
        holdMs,                   // the hold this row asks for (0: slides on touch)
        dx:      shownDx,         // total translate (px); sign tells direction (− left, + right)
        pending: waiting ? waiting.pending : pending,   // null | 'left' | 'right' | 'open' | 'close' while awaiting undo
        undoMs:  waiting ? waiting.undoMs  : undoMs,    // the cancel window in ms (for rendering a countdown)
        cancel:  waiting ? waiting.cancel  : cancel,    // abort a pending swipe
        reset,                    // snap back to rest and drop any in-flight gesture
        wasSwipe: () => swipedRef.current,   // "the click you just got was a swipe ending"
        onPointerDown,
        onPointerMove,
        onPointerUp:     end,
        onPointerCancel: end,
    };
}
