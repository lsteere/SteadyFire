// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetScope.jsx — which times of a repeating reminder a change is for
// ============================================================================
// "Only this one", "This and later ones", "Every one" (design §24.3): asked by
// the reminder and due-date sheets on Save, and by the Calendar on a delete.
// Which of them apply is the caller's (utils/organizer.js changeScopes).
// ============================================================================

import { useT } from '../context/I18nContext.jsx';
import Sheet    from './sheet.jsx';

/**
 * @param {string}        props.title
 * @param {string[]|null} props.scopes   SCOPE values to offer; null = closed
 * @param {Function}      props.onPick(scope)
 * @param {Function}      props.onClose
 */
export default function ScopeSheet({ title, scopes, onPick, onClose }) {
    const { t } = useT();
    return (
        <Sheet open={scopes != null} title={title}
               options={(scopes ?? []).map(s => ({ value: s, label: t(`dates.scope_${s}`) }))}
               onSelect={onPick} onClose={onClose} />
    );
}
