// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useMinuteTick
// ============================================================================
// Re-renders the caller every minute while `active`, so a counter computed
// from a timestamp at render time ("Open · 23m") keeps counting. Nothing runs
// while inactive — most chips count nothing.
//
//   useMinuteTick(items.some(it => it.kind === 'time'));

import { useState, useEffect } from 'react';

const _TICK_MS = 60_000;

export function useMinuteTick(active) {
    const [, setTick] = useState(0);
    useEffect(() => {
        if (!active) return;
        const id = setInterval(() => setTick(n => n + 1), _TICK_MS);
        return () => clearInterval(id);
    }, [active]);
}
