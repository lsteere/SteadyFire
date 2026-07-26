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
    indexPolicy,
    severityOf,
    situationsForNode,
    conditionSituations,
    indexConditionRules,
    resolveImportance,
    rollup as rollupLevels,
    LEVEL,
} from '../../../shared/Severity.js';
import { recordSituations } from '../utils/helpers.js';

const SeverityContext = createContext(null);

const NOMINAL = Object.freeze({ level: LEVEL.NOMINAL, kind: null, situation_key: null });

export function SeverityProvider({ policy = [], conditionRules = [], children }) {
    // Re-index only when the rows actually change. The signature is cheap
    // because the matrix is small (one row per situation × importance) and
    // changes only when somebody edits it in dev tools.
    const sig = policy.map(r => `${r.situation_key}~${r.importance}~${r.level}~${r.kind}`).join('|');
    const ruleSig = conditionRules.map(r =>
        `${r.endpoint_type_id}~${r.cluster_id}~${r.attribute_id}~${r.internal_value}~${r.situation_key}`).join('|');

    const value = useMemo(() => {
        const index = indexPolicy(policy);
        const rules = indexConditionRules(conditionRules);

        function of(situations, importance) {
            return severityOf(situations, importance, index);
        }

        return {
            policy: index,
            of,
            rollup: rollupLevels,

            // A device: situations derive from `status`, importance rides on the
            // payload. Both go through the shared resolvers so the client cannot
            // drift from what the server would compute for the same device.
            forDevice(device) {
                if (!device) return NOMINAL;
                return of(
                    situationsForNode(device),
                    // mode_cid / overrides are null until per-mode importance lands
                    resolveImportance(device, null, null),
                );
            },

            // A watch or routine. reasonKey rides along so the card can explain
            // itself in words as well as colour — the payoff of deriving severity
            // from two named operands instead of hardcoding a tint.
            forRecord(record, devices, routines) {
                if (!record) return { ...NOMINAL, reasonKey: null };
                const { situations, importance, reasonKey } = recordSituations(record, devices, routines);
                return { ...of(situations, importance), reasonKey };
            },

            // A SERVICE (endpoint): health from its node, plus any CONDITION its
            // current attribute values satisfy. Conditions are the only way to
            // reach level 3, and they resolve here — from state the client
            // already holds — for the same reason everything else does: the wire
            // carries facts, and a rule edit becomes a re-render.
            //
            // `readValue(cluster_id, attribute_id)` is supplied by the caller
            // because only it knows how its slice of cluster state is shaped.
            forService(endpoint, node, readValue, mode_cid = null) {
                if (!endpoint) return NOMINAL;
                const situations = [
                    ...situationsForNode(node),
                    ...conditionSituations(rules, endpoint, readValue, mode_cid),
                ];
                return of(situations, resolveImportance(node, mode_cid, null));
            },
        };
    }, [sig, ruleSig]); // eslint-disable-line react-hooks/exhaustive-deps

    return <SeverityContext.Provider value={value}>{children}</SeverityContext.Provider>;
}

export function useSeverity() {
    const ctx = useContext(SeverityContext);
    if (!ctx) throw new Error('useSeverity must be used within SeverityProvider');
    return ctx;
}
