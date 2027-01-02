// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardHighPriority.jsx
// ============================================================================
// The starred to-do items from every list, gathered into one card at the top of
// the page. It draws TodoItem rows like the note card does, but they are
// borrowed rows: reordering is meaningless across lists, so the drag adapter is
// stubbed out rather than wired up.
// ============================================================================

import { useT }            from '../context/I18nContext.jsx';
import { CollapseChevron } from '../parts/cardCollapse.jsx';
import { TodoItem }        from './cardNote.jsx';
import { FavoriteButton }  from '../utils/Icons.jsx';
import styles              from './cardNote.module.css';

const _NO_DND = { getRowStyle: () => ({}) };

// Reserved key for the derived High Priority card's collapse state. Shares the
// `collapsed` map with real cards; the reserved string can't collide with a
// real entry_id, so its collapsed state persists like any other card.
export const HP_COLLAPSE_KEY = '__high_priority__';

// ── HighPriorityCard ─────────────────────────────────────────────────────────
// A derived (non-stored) card aggregating every starred-but-unfinished to-do
// item across the user's visible to-do cards. Each row reuses TodoItem with
// swipe + drag disabled (null handlers make the swipe hook inert) so the rows
// behave like their native cards — editable text, high priority, due date,
// complete. No Move: a row here does not say which list it is in. An
// item leaves the list the instant it's completed or un-starred (the source
// list filters done/!high_priority), routed back to its own card by entry_id.
//
// The heart puts it on Home. It is a SETTING (`home_high_priority`), not a
// favourite: this card is derived, so there is no record — and no cid — to
// favourite. Home draws it only while it has items. No onToggleHome, no heart.
export default function HighPriorityCard({ items, onItem, onToggleItem, onItemStar, onItemDue, onHome, onToggleHome, collapsed, onToggleCollapsed, focusId, clearFocus }) {
    const { t } = useT();
    return (
        <div className={`card ${styles.noteCard}`}>
            {/* Laid out like the to-do card header: the collapse chevron, then
                the name with its silver count pill after it. */}
            <div className={`card-header--sticky row pointer ${styles.noteHeader}`}
                 onClick={onToggleCollapsed}>
                <CollapseChevron open={!collapsed} onToggle={onToggleCollapsed} />
                <span className="font-lg dim row flex-1">
                    {t('notes.high_priority')}
                    <span className="count-badge">{items.length}</span>
                </span>
                <div className="row-actions">
                    <FavoriteButton on={!!onHome} onToggle={onToggleHome} />
                </div>
            </div>
            {!collapsed && (
                <div className="card-body">
                    <div className="field">
                        {items.map(({ entry, item }, i) => (
                            <TodoItem
                                key={item.item_id}
                                item={item}
                                index={i}
                                dataAttr="hp-item"
                                dnd={_NO_DND}
                                canReorder={false}
                                onToggle={() => onToggleItem(entry.entry_id, item)}
                                onText={text => onItem(entry.entry_id, item.item_id, { text })}
                                onRemove={null}
                                onArchive={null}
                                onStar={() => onItemStar(entry.entry_id, item.item_id)}
                                onDue={() => onItemDue(entry.entry_id, item.item_id)}
                                focusId={focusId}
                                clearFocus={clearFocus}
                            />
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
