// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// listRemapLosses.jsx — what a re-pair clears on the device just paired
// ============================================================================
// ⚠ ALWAYS SHOWN WHEN THERE IS ANY. These are the minor attachments the re-pair
// clears to make room — small enough not to refuse the operation, far too big
// to delete without saying so.
//
//   discards — the probe's or the offer's list of { table, column }
//   name     — the device's name
// ============================================================================

import { useT } from '../context/I18nContext.jsx';
import { LOST_AS, labelled } from '../utils/remapLabels.js';

export default function RemapLosses({ discards, name }) {
    const { t } = useT();
    const clearing = labelled(discards, LOST_AS);
    if (clearing.length === 0) return null;
    return (<>
        <p><strong>{t('repair.clearing', { name: name || '' })}</strong></p>
        <ul>
            {clearing.map(d => (
                <li key={`${d.table}.${d.column}`}>
                    {t(LOST_AS[`${d.table}.${d.column}`])}
                </li>
            ))}
        </ul>
    </>);
}
