// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardArchived.jsx
// ============================================================================
// The read-only cards on the Archived tab — a whole archived list, and a single
// archived item from a list that is still live. Two shapes of the same idea, so
// they share the one line that says when it was archived and by whom.
//
// ⚠ Borrows cardNote.module.css. An archived card is the same card with its
// controls removed, so its title carries the same rule about not selecting text
// under a finger; the rest of the header is global (row wrap, font-lg dim)
// rather than anything either file owns.
// ============================================================================

import { useT }        from '../context/I18nContext.jsx';
import { useUser }     from '../context/UserContext.js';
import { formatDate }  from '../utils/display.js';
import { UnarchiveIcon, DeleteIcon } from '../utils/Icons.jsx';
import styles from './cardNote.module.css';

// ── ArchivedMeta ───────────────────────────────────────────────────────────────
// The one shared archive provenance line, shown above the archived content:
// "Archived 6/11/2026, 9:44 PM by user@example.com". The only dim text in the
// Archived view — content itself stays at full strength.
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

// Delete, then restore, at the right of an archived card's header. Delete is
// absent where the viewer may not (a shared card they do not own).
function ArchivedActions({ onDelete, onUnarchive }) {
    const { t } = useT();
    return (<>
        {onDelete && (
            <button className="btn btn-icon shrink-0" title={t('common.delete')} onClick={onDelete}>
                <DeleteIcon />
            </button>
        )}
        <button className="btn btn-icon shrink-0" title={t('notes.unarchive')} onClick={onUnarchive}>
            <UnarchiveIcon />
        </button>
    </>);
}

// ── ArchivedCard ───────────────────────────────────────────────────────────────
// Read-only history card shown in the Archived view: title, when it was
// archived, a content preview, and delete / un-archive actions. No editing —
// the archive is a record; bring a card back to the working set to change it.
export function ArchivedCard({ card, onUnarchive, onDelete }) {
    const { t } = useT();
    const preview = card.type === 'todo'
        ? (card.items || []).map(it => `${it.done ? '☑' : '☐'} ${it.text}`).join('\n')
        : (card.body || '').trim();   // pre-wrap rendering would show leading/trailing blank lines
    return (
        <div className="card">
            <div className="card-header--sticky row wrap">
                <span className={`font-lg dim row flex-1 pointer ${styles.noteTitle}`}>{card.title}</span>
                <ArchivedActions onDelete={onDelete} onUnarchive={onUnarchive} />
            </div>
            <div className="card-body">
                <div className="grow">
                    <ArchivedMeta at={card.archived_at} by={card.archived_by_name} />
                    {preview && <div className={styles.archivedText}>{preview}</div>}
                </div>
            </div>
        </div>
    );
}

// ── ArchivedItemCard ────────────────────────────────────────────────────────────
// One archived to-do item as its own card in the Archived view — mirrors
// ArchivedCard's shell: sticky header = the source card's title (dim), body =
// the shared ArchivedMeta line + the item text + delete / un-archive. Only
// completed items can be archived, so no done/undone styling here.

export function ArchivedItemCard({ item, onUnarchive, onDelete }) {
    const { t } = useT();
    return (
        <div className="card">
            <div className="card-header--sticky row wrap">
                <span className={`font-lg dim row flex-1 pointer ${styles.noteTitle}`}>{item.card_title || t('notes.untitled')}</span>
                <ArchivedActions onDelete={onDelete} onUnarchive={onUnarchive} />
            </div>
            <div className="card-body">
                <div className="grow">
                    <ArchivedMeta at={item.archived_at} by={item.archived_by_name} />
                    <div className={styles.archivedText}>{item.text}</div>
                </div>
            </div>
        </div>
    );
}
