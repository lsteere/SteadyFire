// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardArchived.jsx
// ============================================================================
// The read-only cards on the Archived page — a whole archived list, and a single
// archived item from a list that is still live. Two shapes of the same idea, so
// they share the one line that says when it was archived and by whom, and the
// one slide: left deletes for good, right restores — the live card's archive
// slide, run backwards. The whole card takes it: there is nothing on an
// archived card for a press to mean instead.
//
// ⚠ Borrows cardNote.module.css. An archived card is the same card with its
// controls removed, so its title carries the same rule about not selecting text
// under a finger; the rest of the header is global (row wrap, font-lg dim)
// rather than anything either file owns.
// ============================================================================

import { useT }        from '../context/I18nContext.jsx';
import { useUser }     from '../context/UserContext.js';
import { formatDate, houseToday } from '../utils/display.js';
import { whenText, repeatText } from '../utils/dates.js';
import { isRepeating } from '../../../shared/DateRules.js';
import SwipeRow        from '../parts/rowSwipe.jsx';
import { UnarchiveIcon } from '../utils/Icons.jsx';
import styles from './cardNote.module.css';

// ── ArchivedMeta ───────────────────────────────────────────────────────────────
// The one shared archive provenance line, shown above the archived content:
// "Archived 6/11/2026, 9:44 PM by user@example.com". The only dim text in the
// Archived page — content itself stays at full strength.
function ArchivedMeta({ at, by }) {
    const { settings } = useUser();
    const { t } = useT();
    const when = at ? formatDate(at, settings) : '';
    return (
        <div className={styles.archivedMeta}>
            {t('notes.archived')}{when ? ` ${when}` : ''}{by ? ` ${t('notes.by', { by })}` : ''}
        </div>
    );
}

// The card both shapes slide as. Where the viewer may not delete (a shared card
// they do not own), the left slide explains instead (onBlockedDelete).
function ArchivedSwipe({ onDelete, onBlockedDelete, onUnarchive, children }) {
    return (
        <SwipeRow
            className="card"
            holdOnControls
            onDelete={onDelete}
            onBlockedDelete={onDelete ? null : onBlockedDelete}
            onSwipeRight={onUnarchive}
            rightLabel="notes.restoring"
            rightIcon={<UnarchiveIcon />}
        >
            {children}
        </SwipeRow>
    );
}

// ── ArchivedCard ───────────────────────────────────────────────────────────────
// Read-only history card shown on the Archived page: title, when it was
// archived, a content preview. No editing — the archive is a record; bring a
// card back to the working set to change it.
export function ArchivedCard({ card, onUnarchive, onDelete, onBlockedDelete }) {
    const { settings } = useUser();
    const { t } = useT();
    // A date says when it was, then its details (design/Dates_Design.md).
    const preview = card.type === 'todo'
        ? (card.items || []).map(it => `${it.done ? '☑' : '☐'} ${it.text}`).join('\n')
        : card.type === 'date'
        ? [whenText({ entry: card, occ: null, start_time: card.start_time, end_time: card.end_time },
                    houseToday(settings), settings),
           isRepeating(card) && repeatText(card, card.start_date, houseToday(settings), t), (card.body || '').trim()].filter(Boolean).join('\n')
        : (card.body || '').trim();   // pre-wrap rendering would show leading/trailing blank lines
    return (
        <ArchivedSwipe onDelete={onDelete} onBlockedDelete={onBlockedDelete} onUnarchive={onUnarchive}>
            <div className="card-header--sticky row wrap">
                <span className={`font-lg dim row flex-1 ${styles.noteTitle}`}>{card.title || (card.type === 'date' ? t('dates.untitled') : '')}</span>
            </div>
            <div className="card-body">
                <div className="grow">
                    <ArchivedMeta at={card.archived_at} by={card.archived_by_name} />
                    {preview && <div className={styles.archivedText}>{preview}</div>}
                </div>
            </div>
        </ArchivedSwipe>
    );
}

// ── ArchivedItemCard ────────────────────────────────────────────────────────────
// One archived to-do item as its own card on the Archived page — mirrors
// ArchivedCard's shell: sticky header = the source card's title (dim), body =
// the shared ArchivedMeta line + the item text. Only completed items can be
// archived, so no done/undone styling here.

export function ArchivedItemCard({ item, onUnarchive, onDelete }) {
    const { t } = useT();
    return (
        <ArchivedSwipe onDelete={onDelete} onUnarchive={onUnarchive}>
            <div className="card-header--sticky row wrap">
                <span className={`font-lg dim row flex-1 ${styles.noteTitle}`}>{item.entry_title || t('notes.untitled')}</span>
            </div>
            <div className="card-body">
                <div className="grow">
                    <ArchivedMeta at={item.archived_at} by={item.archived_by_name} />
                    <div className={styles.archivedText}>{item.text}</div>
                </div>
            </div>
        </ArchivedSwipe>
    );
}
