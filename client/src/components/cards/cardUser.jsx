// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardUser.jsx
// ============================================================================
// User summary card for the User Admin list. Tapping it opens the full-screen
// editor (pageUserEdit.jsx) via onOpenEdit; the card itself only renders the
// summary (name / email / last login) plus swipe-to-delete.
//
// Built on <EditableCard> for the shared row layout + swipe-to-delete. Users
// have no enable/disable or duplicate concept, so the card menu and status
// indicator are suppressed (showMenu={false}, no onToggle/onDuplicate).
//
// Props:
//   account           — user summary (user_id, display_name, email, role, …)
//   onOpenEdit(account) — open the editor page for this user
//   onDelete(account)   — request delete confirm in the parent (swipe)

import { useUser }       from '../../context/UserContext.js';
import { formatDateTime } from '../../utils/display.js';
import EditableCard      from '../_editableCard.jsx';
import { useT }          from '../../context/I18nContext.jsx';

export default function CardUser({ account, onOpenEdit, onDelete }) {
    const { user } = useUser();
    const { t }    = useT();
    const isSelf   = account.user_id === user?.user_id;
    const label    = account.display_name || account.email || account.user_id;

    const lastLogin = account.last_login_at
        ? formatDateTime(account.last_login_at, user?.settings)
        : t('user.never');

    return (
        <EditableCard
            name={label}
            nameAccessories={<>
                {account.display_name && account.email && (
                    <span className="font-lg">({account.email})</span>
                )}
                {isSelf && <span className="dim font-sm">{t('user.you')}</span>}
            </>}
            showMenu={false}
            swipe={!isSelf}
            onOpen={() => onOpenEdit(account)}
            onDelete={() => onDelete(account)}
        >
            <div className="font-sm dim">{t('user.last_login', { time: lastLogin })}</div>
        </EditableCard>
    );
}
