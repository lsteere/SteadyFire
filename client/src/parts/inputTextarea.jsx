// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// inputTextarea.jsx
// ============================================================================
// A <textarea> that grows and shrinks vertically to fit its content — no inner
// scrollbar and no manual drag-resize handle. The height is recomputed whenever
// the value changes (typing OR a programmatic set, e.g. loading a saved value)
// and on viewport resize (a width change rewraps the text, changing the line
// count). `minRows` is the floor so an empty field isn't a cramped sliver.
//
// Otherwise a drop-in for a plain <textarea>: value/onChange/placeholder and any
// other textarea props pass straight through, a ref reaches the element (to
// focus it), and it inherits the base textarea styling from index.css.

import { useRef, useLayoutEffect, useImperativeHandle, forwardRef } from 'react';

// The component measures through its own ref and hands the same node out, so a
// caller's ref never displaces the one the sizing depends on.
const AutoTextarea = forwardRef(function AutoTextarea({ value, minRows = 2, style, ...rest }, callerRef) {
    const ref = useRef(null);
    useImperativeHandle(callerRef, () => ref.current);

    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const fit = () => {
            el.style.height = 'auto';                              // shrink first so it can also get smaller
            // scrollHeight excludes the border; the base textarea is box-sizing:
            // border-box with a 1px border, so add the border back or the last
            // line gets clipped. (offsetHeight - clientHeight) = the borders.
            const borders = el.offsetHeight - el.clientHeight;
            el.style.height = `${el.scrollHeight + borders}px`;   // grow to exactly fit the content
        };
        fit();
        window.addEventListener('resize', fit);
        return () => window.removeEventListener('resize', fit);
        // A caller's font size rewraps the text just as a width change does
        // (the note editor's text size buttons).
    }, [value, style?.fontSize]);

    return (
        <textarea
            ref={ref}
            rows={minRows}
            value={value}
            // min-height keeps the floor at minRows; overflow:hidden + resize:none
            // remove the scrollbar and the drag handle since sizing is automatic.
            style={{ resize: 'none', overflow: 'hidden', minHeight: `${minRows * 1.6}em`, ...style }}
            {...rest}
        />
    );
});

export default AutoTextarea;
