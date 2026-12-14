// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useTextUndo.js
// ============================================================================
// Undo / redo for one controlled text box. Phones have no undo key, so a page
// that wants it puts buttons on undo() / redo(); on a computer the same history
// answers Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y (and the browser's own Edit menu
// undo), so the buttons and the keys can never disagree about what comes back.
//
// Wire the returned onChange and onKeyDown onto the text box in place of its
// own; `setValue` is what the box's onChange used to do with the new text.
//
// ★ A STEP IS A BURST, not a keystroke: typing joins the step it is part of
//   until a pause of _BURST_MS. A paste, a cut or a drop is always a step of its
//   own, and so is whatever is typed after one.
// ★ THE CURSOR GOES TO THE CHANGE: after an undo or redo it sits at the end of
//   the text that came back, found by comparing the two versions.
// ★★ A CHANGE THAT IS NOT OURS CLEARS THE HISTORY. When `value` arrives
//   different from what this box last wrote (a shared note's other editor,
//   merged in by sync), every step is dropped: undoing back past their change
//   would write our old text as an ordinary edit and the sync would keep it,
//   quietly erasing theirs. Not being able to undo past it is the lesser loss.
// ★ `resetKey` changing (another record, the page closing) clears it too. The
//   history is memory only and never saved.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const _BURST_MS  = 1000;
const _MAX_STEPS = 200;
// Input types that are a step of their own (InputEvent.inputType).
const _SOLO_TYPES = new Set(['insertFromPaste', 'insertFromDrop', 'deleteByCut', 'deleteByDrag', 'insertFromYank']);

// Where the cursor goes when `to` replaces `from`: the end of the part that
// differs, measured in `to`.
function _caretAt(from, to) {
    let start = 0;
    const max = Math.min(from.length, to.length);
    while (start < max && from[start] === to[start]) start++;
    let end = 0;
    while (end < max - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
    return to.length - end;
}

export function useTextUndo({ value, setValue, inputRef, resetKey }) {
    const pastRef    = useRef([]);       // older texts, newest last
    const futureRef  = useRef([]);       // undone texts, next redo last
    const ownRef     = useRef(value);    // the text this box last wrote
    const valueRef   = useRef(value);    // the latest text, for handlers
    const lastAtRef  = useRef(0);        // when the open burst last grew
    const soloRef    = useRef(false);    // the last step was a paste/cut/drop
    const caretRef   = useRef(null);     // where to put the cursor after apply
    const [counts, setCounts] = useState({ past: 0, future: 0 });

    valueRef.current = value;

    const _publish = () => setCounts({ past: pastRef.current.length, future: futureRef.current.length });

    function _clear() {
        pastRef.current   = [];
        futureRef.current = [];
        ownRef.current    = valueRef.current;
        lastAtRef.current = 0;
        soloRef.current   = false;
        _publish();
    }

    // Another record, or the page closed and opened again: a fresh history.
    useEffect(_clear, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

    // Not ours — see the header.
    useEffect(() => {
        if (value !== ownRef.current) _clear();
    }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

    // Put the cursor at the change once the text it belongs to is on screen.
    useLayoutEffect(() => {
        const el = inputRef.current;
        if (caretRef.current == null || !el || el.value !== ownRef.current) return;
        el.setSelectionRange(caretRef.current, caretRef.current);
        caretRef.current = null;
    });

    function _apply(next) {
        caretRef.current  = _caretAt(valueRef.current, next);
        ownRef.current    = next;
        lastAtRef.current = 0;              // what is typed next is a new step
        soloRef.current   = false;
        setValue(next);
        _publish();
    }

    function undo() {
        if (!pastRef.current.length) return;
        futureRef.current.push(valueRef.current);
        _apply(pastRef.current.pop());
    }

    function redo() {
        if (!futureRef.current.length) return;
        pastRef.current.push(valueRef.current);
        _apply(futureRef.current.pop());
    }

    function onChange(e) {
        const type = e.nativeEvent?.inputType ?? '';
        // The browser's own undo (Edit menu, shake to undo) means ours.
        if (type === 'historyUndo') { undo(); return; }
        if (type === 'historyRedo') { redo(); return; }

        const next = e.target.value;
        const now  = Date.now();
        const solo = _SOLO_TYPES.has(type);
        const hadFuture = futureRef.current.length > 0;
        if (solo || soloRef.current || now - lastAtRef.current > _BURST_MS) {
            pastRef.current.push(valueRef.current);
            if (pastRef.current.length > _MAX_STEPS) pastRef.current.shift();
            _publish();
        }
        if (hadFuture) { futureRef.current = []; _publish(); }
        lastAtRef.current = now;
        soloRef.current   = solo;
        ownRef.current    = next;
        setValue(next);
    }

    function onKeyDown(e) {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
        const key = e.key.toLowerCase();
        if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
        else if ((key === 'z' && e.shiftKey) || key === 'y') { e.preventDefault(); redo(); }
    }

    return { onChange, onKeyDown, undo, redo, canUndo: counts.past > 0, canRedo: counts.future > 0 };
}
