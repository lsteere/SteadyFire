// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// remapCommit.js — carrying out a re-pair the user agreed to
// ============================================================================
// Offered in two places: once right after pairing (App.jsx), and from then on
// on the old device's own page (sectionRepair.jsx).
//
// The caller PROBES first (force:false), for the same reason NODE_REMOVE does:
// the offer is derived, and may have stopped being true before the tap.
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';

/** Returns true when the new node took over, and says how it went either way. */
export async function commitRemap({ old_node_cid, new_node_cid, name }, { send, showToast, t }) {
    try {
        const result = await send(COMMANDS.NODE_REMAP, { old_node_cid, new_node_cid, force: true });
        // fabric_removed === false means the old entry is still commissioned
        // and the next sync will re-admit it as a stranger. That is the
        // user's ONLY warning, so it is sticky rather than a passing toast.
        if (result.fabric_removed === false) {
            showToast?.(t('repair.done_ghost_warning', { name: name || '' }), { sticky: true });
        } else {
            showToast?.(t('repair.done', { name: name || '' }));
        }
        return true;
    } catch (err) {
        showToast?.(t('repair.failed', { error: err.message }));
        return false;
    }
}
