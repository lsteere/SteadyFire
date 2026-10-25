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
//   forDevice(device)                  → { level, situation_key }
//   forRecord(watch, devices, routines)→ { level, situation_key, reasonKey, reasonVars }
//
// ★ The provider now holds NO CONFIGURATION AT ALL. It began life owning a
// 24-cell matrix, then a table of per-subsystem responses; both are gone
// (migrations 0021, 0022). A device's response rides on its own payload, and
// every other situation resolves to a constant — so there is nothing to fetch,
// nothing to cache, and no window where a card colors wrongly because the
// policy has not arrived yet.
//
// It stays a context rather than becoming bare imports because the split is
// still worth keeping: detection lives in helpers (pure, framework-free,
// testable), RESOLUTION lives here, and no component ever decides for itself
// what color something is.

import { createContext, useContext, useMemo } from 'react';
import {
    severityOf,
    situationsForNode,
    resolveResponse,
    rollup as rollupLevels,
    LEVEL,
} from '../../../shared/Severity.js';
import { recordSituations } from '../../../shared/Broken.js';
import { useLabel } from './LabelContext.jsx';

const SeverityContext = createContext(null);

const NOMINAL = Object.freeze({ level: LEVEL.NOMINAL, situation_key: null });
const NO_VARS = Object.freeze({});

export function SeverityProvider({ children }) {
    // Reason lines name the devices behind a breakage, so resolution needs the
    // label engine. SeverityProvider is mounted INSIDE LabelProvider (App.jsx)
    // for exactly that reason.
    const label = useLabel();

    const value = useMemo(() => {

        function of(situations, response) {
            return severityOf(situations, response);
        }

        return {
            of,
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
            // itself in words as well as color — the payoff of deriving severity
            // from two named operands instead of hardcoding a tint.
            //
            // reasonVars carries the {devices} the reason line interpolates, and
            // {count} so the message can go plural. Built here rather than in the
            // cards so every surface names the same devices the same way; a card
            // passes it straight to t(reasonKey, reasonVars) and needs to know
            // nothing about which situations have names to give.
            //
            // reasonParts is set when targets are GONE: one clause per way they
            // went (deleted, missing), which ReasonLine joins with "and". Each
            // carries its own count, so each clause goes plural on its own.
            forRecord(record, devices, routines) {
                if (!record) return { ...NOMINAL, reasonKey: null, reasonVars: NO_VARS, reasonParts: null };
                const { situations, response, reasonKey, causeCids, reasonParts } =
                    recordSituations(record, devices, routines, label.removedHow);
                const names = label.fromCids(causeCids);
                return {
                    ...of(situations, response),
                    reasonKey,
                    reasonVars: names.length
                        ? { devices: names.join(', '), count: names.length }
                        : NO_VARS,
                    reasonParts: reasonParts?.map(Part_ => ({
                        key:      Part_.reasonKey,
                        thingKey: Part_.thingKey,
                        count:    Part_.cids.length,
                    })) ?? null,
                };
            },
        };
    }, [label]);

    return <SeverityContext.Provider value={value}>{children}</SeverityContext.Provider>;
}

export function useSeverity() {
    const ctx = useContext(SeverityContext);
    if (!ctx) throw new Error('useSeverity must be used within SeverityProvider');
    return ctx;
}
