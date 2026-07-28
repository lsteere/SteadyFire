// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SeverityContext.jsx
// ============================================================================
// Resolves severity for every surface that shows how bad something is. The
// server sends FACTS (a device's status + importance, a record's composition);
// this turns them into a level through the shared matrix.
//
//   const { forDevice, forRecord, of, rollup } = useSeverity();
//   forDevice(device)                  → { level, kind, situation_key }
//   forRecord(watch, devices, routines)→ { level, kind, situation_key, reasonKey }
//
// Why a context rather than a module-level singleton: the matrix is editable at
// runtime (dev tools), and a plain module variable would change without React
// noticing. Holding it in state means a policy edit re-renders every card that
// depends on it — which is the entire reason severity is resolved client-side
// instead of stamped on payloads server-side.
//
// Detection lives in helpers (pure, framework-free, testable); RESOLUTION lives
// here (needs the loaded policy). Keeping the split means no component ever
// decides for itself what colour something is.
//
// Before the policy arrives everything resolves to level 0 — nothing coloured,
// rather than everything wrong. A boot flash of false alarms would be worse
// than a boot flash of calm.

import { createContext, useContext, useMemo } from 'react';
import {
    severityOf,
    situationsForNode,
    resolveResponse,
    rollup as rollupLevels,
    LEVEL,
} from '../../../shared/Severity.js';
import { recordSituations } from '../utils/helpers.js';

const SeverityContext = createContext(null);

const NOMINAL = Object.freeze({ level: LEVEL.NOMINAL, situation_key: null });

export function SeverityProvider({ system = [], children }) {
    // ★ Since migration 0021 the provider holds only the SYSTEM responses (one
    // row per subsystem). A device's response rides on its own payload, so
    // forDevice needs nothing from here — which is why a device card colours
    // correctly even before this arrives.
    const sig = system.map(r => `${r.system_key}~${r.level}`).join('|');

    const value = useMemo(() => {
        const systemLevel = {};
        for (const r of system || []) systemLevel[r.system_key] = Number(r.level);

        function of(situations, response) {
            return severityOf(situations, response);
        }

        return {
            of,
            // The configured level for a subsystem key, for the status strip.
            forSystem(system_key) {
                return systemLevel[system_key] ?? LEVEL.NOMINAL;
            },
            rollup: rollupLevels,

            // A device: situations derive from `status`, importance rides on the
            // payload. Both go through the shared resolvers so the client cannot
            // drift from what the server would compute for the same device.
            forDevice(device) {
                if (!device) return NOMINAL;
                return of(
                    situationsForNode(device),
                    // mode_cid / overrides are null until per-mode response lands
                    resolveResponse(device, null, null),
                );
            },

            // A watch or routine. reasonKey rides along so the card can explain
            // itself in words as well as colour — the payoff of deriving severity
            // from two named operands instead of hardcoding a tint.
            forRecord(record, devices, routines) {
                if (!record) return { ...NOMINAL, reasonKey: null };
                const { situations, response, reasonKey } = recordSituations(record, devices, routines);
                return { ...of(situations, response), reasonKey };
            },
        };
    }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps

    return <SeverityContext.Provider value={value}>{children}</SeverityContext.Provider>;
}

export function useSeverity() {
    const ctx = useContext(SeverityContext);
    if (!ctx) throw new Error('useSeverity must be used within SeverityProvider');
    return ctx;
}
