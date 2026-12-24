// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useToggleItem — a to-do's circle, wherever it is tapped
// ============================================================================
// The list, High Priority and the Calendar all check an item off through this
// (the change itself is utils/organizer.js toggleDonePatch). A repeating item
// does not stay checked: its line moves to its next due date, which can take it
// out of sight, so the toast says where it went and offers Undo.
//
// @param {Function} showToast
// @returns {(entry_id: string, item: object) => void}
// ============================================================================

import { useT }          from '../context/I18nContext.jsx';
import { useUser }       from '../context/UserContext.js';
import { useOrganizer }  from '../context/OrganizerContext.jsx';
import { toggleDonePatch } from '../utils/organizer.js';
import { formatWallDate, houseToday } from '../utils/display.js';

export function useToggleItem(showToast) {
    const { t } = useT();
    const { settings } = useUser();
    const { patchItem } = useOrganizer();
    return (entry_id, item) => {
        const today = houseToday(settings);
        const patch = toggleDonePatch(item, today);
        patchItem(entry_id, item.item_id, patch);
        if (!patch.due_date) return;
        const before = Object.fromEntries(Object.keys(patch).map(k => [k, item[k] ?? null]));
        showToast?.(t('notes.next_due', { when: formatWallDate(patch.due_date, today) }),
                    { action: { label: t('notes.undo'), onPress: () => {
                        patchItem(entry_id, item.item_id, before);
                        showToast(t('notes.undone'));
                    } } });
    };
}
