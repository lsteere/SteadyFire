// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useDoubleTap.js
// ============================================================================
// Returns an onClick handler that fires a callback only on a double-click or
// double-tap (two taps within THRESHOLD ms).
//
// Usage — single element:
//   const handleDouble = useDoubleTap(() => doSomething());
//   <div onClick={handleDouble}>…</div>
//
// Usage — multiple independent targets (e.g. cards in a list):
//   const handleDouble = useDoubleTap((id) => runRoutine(id));
//   <div onClick={e => handleDouble(e, item.id)}>…</div>
//
// The optional key argument lets one hook instance track any number of
// independent targets. Without a key, all calls share a single last-tap time.

import { useRef, useCallback } from 'react';

const THRESHOLD = 350; // ms

export function useDoubleTap(callback) {
    const lastTapRef  = useRef({});   // keyed by key argument (or '__default__')
    const callbackRef = useRef(callback);
    callbackRef.current = callback;   // always capture latest value

    return useCallback((e, key = '__default__') => {
        const now  = Date.now();
        const last = lastTapRef.current[key] ?? 0;
        lastTapRef.current[key] = now;
        if (now - last < THRESHOLD) {
            lastTapRef.current[key] = 0;
            callbackRef.current(key, e);
        }
    }, []);
}
