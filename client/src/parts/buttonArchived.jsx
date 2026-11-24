// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// buttonArchived.jsx
// ============================================================================
// "Archived ›" — the left end of each Organizer tab's toolbar line (user,
// 2026-11-23), opening that tab's kind on its own page
// (pageOrganizerArchived.jsx). Plain text with the archive glyph, like the
// Archived page's own sort control: somewhere you go now and then, not a tab.
// ============================================================================

import { useT }        from '../context/I18nContext.jsx';
import { ArchiveIcon } from '../utils/Icons.jsx';

export default function ArchivedButton({ onClick }) {
    const { t } = useT();
    return (
        <button type="button" className="drawer-toggle" onClick={onClick}>
            <ArchiveIcon />{t('notes.archived_link')} ›
        </button>
    );
}
