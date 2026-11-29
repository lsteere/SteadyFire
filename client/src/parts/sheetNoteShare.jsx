// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetNoteShare.jsx — who a note or to-do list is shared with
// ============================================================================
// The one share picker, for the Organizer page's cards and the note editor
// (pageNoteEdit.jsx). Multi-select over the house's other people; the choice is
// a draft until ✓/Save keeps it (doneSaves), ✕ leaves it as it was.
//
//   <SheetNoteShare card={shareCard} onClose={() => setShareCard(null)} />
//
// `card` null is closed. The draft starts from the card's own sharing each time
// the sheet opens on it.
// ============================================================================

import { useState }      from 'react';
import Sheet             from './sheet.jsx';
import { useOrganizer }  from '../context/OrganizerContext.jsx';
import { useT }          from '../context/I18nContext.jsx';
import { shareValuesOf, toggleShareValue, sharedWithOf, shareOptionsFor } from '../utils/organizer.js';

export default function SheetNoteShare({ card, onClose }) {
    const { t } = useT();
    const organizer = useOrganizer();
    // The draft, tagged with the card it belongs to, so opening on another card
    // (or on this one again after a close) starts from that card's sharing.
    const [draft, setDraft] = useState(null);   // { entry_id, values } | null
    const values = card && draft?.entry_id === card.entry_id
        ? draft.values
        : shareValuesOf(card?.shared_with);

    function close() {
        setDraft(null);
        onClose();
    }

    return (
        <Sheet
            open={card != null}
            title={t('notes.share_with')}
            multiSelect
            doneSaves
            options={shareOptionsFor(organizer.users, organizer.user_id, t)}
            values={values}
            onSelect={v => setDraft({ entry_id: card.entry_id, values: toggleShareValue(values, v) })}
            onClose={() => { organizer.patchEntry(card.entry_id, { shared_with: sharedWithOf(values) }); close(); }}
            onCancel={close}
        />
    );
}
