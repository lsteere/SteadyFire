// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useFocusTarget
// ============================================================================
// Deep-link landing: scrolls the element a link jumped to into view and flashes
// an accent ring round it, so the eye finds it on a long page. Pair the returned
// ref and class with the element the link names:
//
//   const [threadRef, threadFocus] = useFocusTarget(loaded ? focus : null);
//   <div ref={threadRef} className={`card ${threadFocus}`}>
//
// `focus` is a token, not a flag: any truthy value arms it, and a DIFFERENT
// truthy value re-arms it, so a caller that can re-issue the same deep link
// (tapping the same subsystem icon twice) appends a counter to the token.
//
// The ref must be attached by the time the token turns truthy — the effect
// fires once per token and does not retry. Pass a falsy token while the section
// is still loading, and gate it on whatever renders the target.

import { useState, useEffect, useRef } from 'react';

const _FLASH_MS = 1600;   // matches the .focus-target animation in index.css

export function useFocusTarget(focus) {
    const ref     = useRef(null);
    const doneRef = useRef(null);   // last token acted on
    const [flashing, setFlashing] = useState(false);

    useEffect(() => {
        if (!focus || !ref.current || doneRef.current === focus) return;
        doneRef.current = focus;
        ref.current.scrollIntoView({ block: 'start', behavior: 'smooth' });
        setFlashing(true);
        const id = setTimeout(() => setFlashing(false), _FLASH_MS);
        return () => clearTimeout(id);
    }, [focus]);

    return [ref, flashing ? 'focus-target' : ''];
}
