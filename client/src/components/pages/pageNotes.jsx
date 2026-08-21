// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageNotes.jsx
// ============================================================================
// Local-first notes & to-do lists. On-device storage is the source of truth;
// the server is a sync + per-card share backend (see utils/notes.js).
//
//   • Add a text note or a to-do checklist
//   • Long-press a card title to rename it
//   • Card header → Share (owner only); text notes also get Flag for AI
//   • To-do items: tap the box to check, flag for AI, swipe left to remove
//
// AI loop: `flagged` is user-owned and syncs to the server so the notes agent can
// read flagged cards/items (note.getFlagged). The conversation with the agent
// lives in the chat window at the top of the page (NotesChat) — a server-backed
// append-only thread. Posting a message wakes the agent.

import { useState, useEffect, useRef } from 'react';
import { useLongPress }       from '../../hooks/useLongPress.js';
import { useSwipeRow }  from '../../hooks/useSwipeRow.js';
import { useDragReorder }     from '../../hooks/useDragReorder.js';
import { useDragReorder2D }   from '../../hooks/useDragReorder2D.js';
import { useFilterFlash }     from '../../hooks/useFilterFlash.js';
import { COMMANDS, userCan, CAP }  from '../../../../shared/Shared.js';
import {
    loadCards, saveCards, syncNotes, visibleCards, filterCards, flaggedCount, makeCard, makeItem, now,
    NOTE_FILTERS, archiveCard, unarchiveCard, fetchArchived, hydrateCards,
} from '../../utils/notes.js';
import { loadCollapsed, saveCollapsed, loadFilters, saveFilters } from '../../utils/localPrefs.js';
import Page          from '../_page.jsx';
import BottomSheet, { CLEAR_FILTERS_VALUE, clearFiltersOption, newItemOption } from '../_bottomSheet.jsx';
import FilterButton  from '../_filterButton.jsx';
import NotesChat     from '../_notesChat.jsx';
import { useSubscribeNotesEvents } from '../../context/NotesEventsContext.js';
import { CollapseChevron } from '../_collapseCard.jsx';
import ModalConfirm from '../_modalConfirm.jsx';
import UndoBar      from '../_undoBar.jsx';
import {
    ShareIcon, DeleteIcon, AddIcon, CircleIcon, CircleCheckIcon,
    UnsyncedIcon, FlagIcon, FlagFilledIcon, StarIcon, StarFilledIcon,
    DragIcon, ArchiveIcon, UnarchiveIcon, MoveIcon, SortIcon,
} from '../../utils/Icons.jsx';
import styles from './pageNotes.module.css';
import { useUser }       from '../../context/UserContext.js';
import { formatDate } from '../../utils/display.js';
import { cardActivate } from '../../utils/helpers.js';
import { useT }          from '../../context/I18nContext.jsx';

// localStorage keys for the notes view preferences (see utils/localPrefs.js).
const _NOTES_COLLAPSED_KEY = 'auto_notes_collapsed';
const _NOTES_FILTERS_KEY   = 'auto_notes_filters';

// Recovery affordance shown over a row/card during the post-swipe undo window.
// `dir` is the pending swipe direction from useSwipeRow ('left' = delete,
// 'right' = archive). Tapping Cancel aborts before the action fires.
function UndoOverlay({ dir, durationMs, onCancel }) {
    const { t } = useT();
    const archive = dir === 'right';
    return (
        <UndoBar
            label={archive ? t('notes.archiving') : t('notes.deleting')}
            background={archive ? 'var(--accent)' : 'var(--danger)'}
            durationMs={durationMs}
            onCancel={onCancel}
        />
    );
}

// ── TodoItem ─────────────────────────────────────────────────────────────────
// One checklist row: checkbox + editable text, swipe-left to remove.

// contentEditable text helpers. The editable holds ONLY the typed text — the
// icon cluster lives outside it (see below) so no non-editable node ever sits
// in the caret's path. These read/write the editable's text content.
const _ceText = el => (el ? el.innerText : '');
function _ceSetText(el, text) {
    if (!el) return;
    for (const n of [...el.childNodes]) if (n.nodeType === 3) n.remove();
    if (text) el.appendChild(document.createTextNode(text));
}

function TodoItem({ item, index, dataAttr, dnd, canReorder, canFlag, onToggle, onText, onRemove, onArchive, onBlockedArchive, onFlag, onStar, onMove, focusId, clearFocus }) {
    const { t } = useT();
    // Slide-left removes the item; slide-right archives it (retire to history).
    // A 3s undo window lets the user recover from an accidental swipe. An item
    // can only be archived once complete — when it isn't, the right swipe still
    // tracks and explains why via a toast (onBlockedArchive) instead of doing
    // nothing silently.
    // holdMs: 0 — notes keep the plain touch-and-slide. Everywhere else a slide
    // must be armed by a hold first, but here sliding IS the primary way to work
    // a list (remove / archive, item after item), and these rows already spend
    // the hold gesture on rename.
    const swipe = useSwipeRow(onRemove, {
        onSwipeRight: onArchive,
        onBlockedRight: onArchive ? null : onBlockedArchive,
        undoMs: 3000,
        holdMs: 0,
    });
    const taRef = useRef(null);

    // contentEditable is uncontrolled: the browser owns the typed text nodes so
    // the text can flow around the floated icons (a textarea can't wrap around a
    // float). Only sync DOM ← props when the field isn't focused, so typing
    // never loses the caret.
    useEffect(() => {
        const el = taRef.current;
        if (!el || document.activeElement === el) return;
        if (_ceText(el) !== (item.text || '')) _ceSetText(el, item.text || '');
    }, [item.text]);

    // A freshly added item grabs focus so the user can type immediately. The
    // editable is empty (icons live outside it), so a plain focus lands the
    // caret at the text start in every browser — no caret juggling needed.
    useEffect(() => {
        if (focusId === item.item_id) {
            taRef.current?.focus();
            clearFocus();
        }
    }, [focusId]); // eslint-disable-line react-hooks/exhaustive-deps

    return (
        <div className={styles.todoRowWrap} {...{ [`data-${dataAttr}`]: index }} style={dnd.getRowStyle(index)}>
            {swipe.pending && <UndoOverlay dir={swipe.pending} durationMs={swipe.undoMs} onCancel={swipe.cancel} />}
            {swipe.swiping && swipe.dx < 0 && <div className="swipe-action-bg swipe-action-bg--delete"><DeleteIcon /></div>}
            {swipe.swiping && swipe.dx > 0 && onArchive && <div className="swipe-action-bg swipe-action-bg--archive"><ArchiveIcon /></div>}
            <div
                className={styles.todoRow}
                style={swipe.style}
                // Stop the gesture bubbling to the card's own swipe-to-delete.
                onPointerDown={e => { e.stopPropagation(); swipe.onPointerDown(e); }}
                onPointerMove={swipe.onPointerMove}
                onPointerUp={swipe.onPointerUp}
                onPointerCancel={swipe.onPointerCancel}
            >
                <button className={styles.todoCheck} onClick={onToggle} title={item.done ? 'Mark undone' : 'Mark done'}>
                    {item.done ? <CircleCheckIcon /> : <CircleIcon />}
                </button>
                <div className={styles.todoBody}>
                    {!item.text && <span className={styles.todoPlaceholder} aria-hidden="true">List item…</span>}
                    {/* Flag · star · drag, floated to the top-right so the editable text
                        below wraps around them (drag sits rightmost). These live OUTSIDE
                        the contentEditable: with no non-editable node inside the editable,
                        the caret model only ever sees the text, so new rows place the caret
                        correctly in Chrome/Samsung/Firefox. */}
                    <span className={styles.todoIconFloat}>
                        {canFlag && (
                            <button
                                className={styles.todoCheck}
                                onClick={onFlag}
                                onPointerDown={e => e.stopPropagation()}
                                disabled={item.done}
                                title={item.done ? t('notes.done_cant_flag') : (item.flagged ? t('notes.unflag') : t('notes.flag'))}
                                style={item.done ? { color: 'var(--text-muted)', opacity: 0.4 }
                                    : item.flagged ? { color: 'var(--palette-amber)' } : { color: 'var(--text-muted)' }}
                            >
                                {item.flagged ? <FlagFilledIcon /> : <FlagIcon />}
                            </button>
                        )}
                        {onMove && (
                            <button
                                className={styles.todoCheck}
                                onClick={onMove}
                                onPointerDown={e => e.stopPropagation()}
                                title={t('notes.move')}
                            >
                                <MoveIcon />
                            </button>
                        )}
                        {onStar && (
                            <button
                                className={styles.todoCheck}
                                onClick={onStar}
                                onPointerDown={e => e.stopPropagation()}
                                title={item.high_priority ? t('notes.remove_priority') : t('notes.mark_priority')}
                            >
                                {item.high_priority ? <StarFilledIcon tone="accent-amber" /> : <StarIcon tone="muted" />}
                            </button>
                        )}
                        {canReorder && (
                            <span
                                className={`${styles.todoCheck} drag-handle`}
                                title={t('common.drag_reorder')}
                                onPointerDown={e => { e.stopPropagation(); dnd.onPointerDown(e, index); }}
                                onPointerMove={dnd.onPointerMove}
                                onPointerUp={dnd.onPointerUp}
                                onPointerCancel={dnd.onPointerCancel}
                            ><DragIcon /></span>
                        )}
                    </span>
                    <div
                        ref={taRef}
                        className={`${styles.todoInput}${item.done ? ' ' + styles.todoInputDone : ''}`}
                        contentEditable
                        suppressContentEditableWarning
                        role="textbox"
                        onInput={e => onText(_ceText(e.currentTarget))}
                    />
                </div>
            </div>
            {item.conflict ? (
                <div className={styles.itemConflict}>
                    ⚠ Conflict{item.conflict_group ? ` #${item.conflict_group}` : ''} — this copy {item.editor_name ? `by ${item.editor_name}` : 'edited by someone'}. Keep one, delete the other.
                </div>
            ) : null}
        </div>
    );
}

// ── NoteCard ─────────────────────────────────────────────────────────────────

function NoteCard({ card, index, isOwner, cardDnd, canReorderCards, reorderEnabled, canFlag, onTitle, onBody, onAddItem, onMarkAllComplete, onItem, onRemoveItem, onArchiveItem, onBlockedArchiveItem, onReorderItems, onMoveItem, onShare, onDelete, onArchive, onFlag, onItemFlag, onItemStar, onBlockedDelete, collapsed, onToggleCollapsed, focusId, clearFocus }) {
    const { t } = useT();
    const [editing,   setEditing]   = useState(false);
    const [titleDraft, setTitleDraft] = useState(card.title);
    const [confirmAllOpen, setConfirmAllOpen] = useState(false);
    const bodyRef = useRef(null);

    // To-do item drag-reorder (1D vertical list). The data attribute is scoped to
    // this card so dragging never crosses into another card's list.
    const itemDataAttr   = `note-item-${card.card_id.replace(/[^a-z0-9]/gi, '')}`;
    const itemDnd        = useDragReorder(itemDataAttr, onReorderItems);
    const canReorderItems = reorderEnabled && (card.items || []).length > 1;

    function startEdit() {
        setTitleDraft(card.title);
        setEditing(true);
    }
    function commitTitle() {
        const trimmed = titleDraft.trim();
        if (trimmed && trimmed !== card.title) onTitle(trimmed);
        setEditing(false);
    }
    // Title fills the header (flex:1): a short tap collapses/expands the card,
    // a long-press renames it. The chevron still toggles too.
    const longPress = useLongPress(startEdit, { onTap: onToggleCollapsed });

    // One horizontal gesture, two directions: slide-left = delete, slide-right =
    // archive. Delete keeps its guard (a to-do can only be deleted once empty).
    // Archive means "done": a text note archives anytime; a to-do list archives
    // only once it has items and they're all complete — retiring the finished
    // list as a unit. (Per-item archive of done items arrives in Phase 2.)
    const todoItems  = card.items || [];
    // A to-do deletes once it's empty OR every item is complete; every() is true
    // on an empty list, so empty cards still delete too.
    const canDelete  = isOwner && (card.type !== 'todo' || todoItems.every(it => it.done));
    const canArchive = isOwner && (card.type === 'text'
        || (todoItems.length > 0 && todoItems.every(it => it.done)));
    // A to-do card the owner can't delete (it still has incomplete items): let
    // the left swipe track and explain why via a toast instead of doing nothing.
    const blockedDelete = isOwner && card.type === 'todo' && !canDelete;
    const swipe = useSwipeRow(canDelete ? onDelete : null, {
        onSwipeRight: canArchive ? onArchive : null,
        onBlockedLeft: blockedDelete ? onBlockedDelete : null,
        undoMs: 3000,
        holdMs: 0,   // see TodoItem — notes opt out of hold-to-arm
    });

    // A freshly added card grabs focus: a text note focuses its body; a new
    // to-do card (no items yet) opens its title in rename mode so it can be named.
    useEffect(() => {
        if (focusId !== card.card_id) return;
        if (card.type === 'text') bodyRef.current?.focus();
        else startEdit();
        clearFocus();
    }, [focusId]); // eslint-disable-line react-hooks/exhaustive-deps

    // Grow the text-note body to fit its content — like the to-do item rows.
    // Re-runs when the body changes or the card expands (the textarea only exists
    // while expanded).
    function autosizeBody() {
        const el = bodyRef.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight}px`;
    }
    useEffect(autosizeBody, [card.body, collapsed]);

    const shared  = card.shared_with != null;
    const synced  = !card.dirty;
    const flagged = !!card.flagged;

    // Recipients of a shared card just view it — no swipe. Attach the gesture
    // whenever either direction is enabled for this owned card.
    const swipeActive = canDelete || canArchive || blockedDelete;
    const swipeProps = swipeActive ? {
        style:           swipe.style,
        onPointerDown:   swipe.onPointerDown,
        onPointerMove:   swipe.onPointerMove,
        onPointerUp:     swipe.onPointerUp,
        onPointerCancel: swipe.onPointerCancel,
    } : {};

    return (
        <div
            className={styles.cardSwipeWrap}
            data-note-card={index}
            style={{ overflow: swipe.swiping || swipe.pending ? 'hidden' : 'visible', ...cardDnd.getRowStyle(index) }}
        >
            {swipe.pending && <UndoOverlay dir={swipe.pending} durationMs={swipe.undoMs} onCancel={swipe.cancel} />}
            {swipe.swiping && swipe.dx < 0 && canDelete  && <div className="swipe-action-bg swipe-action-bg--delete"><DeleteIcon /></div>}
            {swipe.swiping && swipe.dx > 0 && canArchive && <div className="swipe-action-bg swipe-action-bg--archive"><ArchiveIcon /></div>}
            <div className="card" {...swipeProps}>
            {/* The whole header collapses the card — the chevron is the visible
                affordance, not the only target. cardActivate keeps the flag /
                add / share buttons, the drag handle and the rename editor on
                their own clicks. */}
            <div className={`card-header--sticky pointer ${styles.noteHeader}`}
                 onClick={cardActivate(editing ? null : onToggleCollapsed)}>
                {/* Standalone collapse chevron (ICON_SIZE) leads every header. To-do
                    cards also show the silver count pill beside it. */}
                <CollapseChevron open={!collapsed} onToggle={onToggleCollapsed} />
                {card.type === 'todo' && (
                    <span className="count-badge">{todoItems.length}</span>
                )}
                {/* Sync indicator is only meaningful while a save is pending — hide it
                    once synced, and show it in the neutral icon color (not amber). */}
                {!synced && (
                    <span
                        className={styles.syncBadge}
                        title={t('notes.pending')}
                    >
                        <UnsyncedIcon />
                    </span>
                )}
                {editing ? (
                    <input
                        className="row-name-input flex-1 mt-0"
                        autoFocus
                        value={titleDraft}
                        onChange={e => setTitleDraft(e.target.value)}
                        onBlur={commitTitle}
                        onKeyDown={e => {
                            if (e.key === 'Enter') commitTitle();
                            if (e.key === 'Escape') setEditing(false);
                        }}
                    />
                ) : (
                    <span className={`font-lg dim ${styles.noteTitle}`} data-own-tap="" title={t('location.long_press_rename')} {...longPress}>
                        {card.title}
                    </span>
                )}

                {card.type === 'text' && canFlag && (
                    <button
                        className="btn btn-icon"
                        title={flagged ? t('notes.unflag') : t('notes.flag')}
                        onClick={onFlag}
                        onPointerDown={e => e.stopPropagation()}
                        style={{ flexShrink: 0, color: flagged ? 'var(--palette-amber)' : undefined }}
                    >
                        {flagged ? <FlagFilledIcon /> : <FlagIcon />}
                    </button>
                )}

                {card.type === 'todo' && (
                    <button className="btn btn-icon" title={t('fab.add_item')} onClick={onAddItem}><AddIcon /></button>
                )}

                {isOwner ? (
                    <button
                        className="btn btn-icon shrink-0"
                        title={shared ? t('notes.sharing') : t('notes.share')}
                        onClick={onShare}
                        onPointerDown={e => e.stopPropagation()}
                    >
                        <ShareIcon tone={shared ? 'accent-amber' : undefined} />
                    </button>
                ) : shared && (
                    <span
                        className={styles.syncBadge}
                        title={t('notes.shared_with_you')}
                        style={{ flexShrink: 0, color: 'var(--accent)' }}
                    >
                        <ShareIcon />
                    </span>
                )}

                {canReorderCards && (
                    <span
                        className="btn btn-icon drag-handle shrink-0"
                        title={t('common.drag_reorder')}
                        onPointerDown={e => { e.stopPropagation(); cardDnd.onPointerDown(e, index); }}
                        onPointerMove={cardDnd.onPointerMove}
                        onPointerUp={cardDnd.onPointerUp}
                        onPointerCancel={cardDnd.onPointerCancel}
                    ><DragIcon /></span>
                )}
            </div>

            {!collapsed && (
            <div className="card-body">
                {card.type === 'text' ? (
                    <textarea
                        ref={bodyRef}
                        className={styles.textBody}
                        value={card.body}
                        placeholder={t('fab.body_placeholder')}
                        onPointerDown={e => e.stopPropagation()}
                        onInput={autosizeBody}
                        onChange={e => onBody(e.target.value)}
                    />
                ) : (
                    <div className="field">
                        {todoItems.length > 0 && (
                            <button
                                className="btn btn-secondary"
                                title={t('notes.mark_all_complete')}
                                onClick={() => setConfirmAllOpen(true)}
                                onPointerDown={e => e.stopPropagation()}
                                style={{ alignSelf: 'flex-start', gap: 'var(--space-sm)', marginBottom: 'var(--space-xs)' }}
                            ><CircleCheckIcon /> {t('notes.mark_all_complete')}</button>
                        )}
                        {(card.items || []).map((item, i) => (
                            <TodoItem
                                key={item.item_id}
                                item={item}
                                index={i}
                                dataAttr={itemDataAttr}
                                dnd={itemDnd}
                                canReorder={canReorderItems}
                                canFlag={canFlag}
                                onToggle={() => onItem(item.item_id, item.done ? { done: 0 } : { done: 1, flagged: 0, high_priority: 0 })}
                                onText={text => onItem(item.item_id, { text })}
                                onRemove={() => onRemoveItem(item)}
                                onArchive={item.done ? () => onArchiveItem(item) : null}
                                onBlockedArchive={onBlockedArchiveItem}
                                onFlag={() => onItemFlag(item.item_id)}
                                onStar={() => onItemStar(item.item_id)}
                                onMove={() => onMoveItem(item)}
                                focusId={focusId}
                                clearFocus={clearFocus}
                            />
                        ))}
                    </div>
                )}
            </div>
            )}
            </div>
            <ModalConfirm
                open={confirmAllOpen}
                title={t('notes.mark_all_complete')}
                body={t('notes.mark_all_complete_confirm')}
                danger={false}
                onConfirm={() => { onMarkAllComplete(); setConfirmAllOpen(false); }}
                onCancel={() => setConfirmAllOpen(false)}
            />
        </div>
    );
}

// ── HighPriorityCard ─────────────────────────────────────────────────────────
// A derived (non-stored) card aggregating every starred-but-unfinished to-do
// item across the user's visible to-do cards. Each row reuses TodoItem with
// swipe + drag disabled (null handlers make the swipe hook inert) so the rows
// behave exactly like their native cards — editable text, flag, complete. An
// item leaves the list the instant it's completed or un-starred (the source
// list filters done/!high_priority), routed back to its own card by card_id.

const _NO_DND = { getRowStyle: () => ({}) };

// Reserved key for the derived High Priority card's collapse state. Shares the
// `collapsed` map with real cards; the reserved string can't collide with a
// real card_id, so its collapsed state persists like any other card.
const HP_COLLAPSE_KEY = '__high_priority__';

function HighPriorityCard({ entries, canFlag, onItem, onItemFlag, onItemStar, collapsed, onToggleCollapsed, focusId, clearFocus }) {
    const { t } = useT();
    return (
        <div className="card">
            {/* Standalone collapse chevron + silver count pill, matching the
                to-do card header. No star icon. */}
            <div className="card-header--sticky row pointer"
                 onClick={onToggleCollapsed}>
                <CollapseChevron open={!collapsed} onToggle={onToggleCollapsed} />
                <span className="count-badge">{entries.length}</span>
                <span className="font-lg dim">{t('notes.high_priority')}</span>
            </div>
            {!collapsed && (
                <div className="card-body">
                    <div className="field">
                        {entries.map(({ card, item }, i) => (
                            <TodoItem
                                key={item.item_id}
                                item={item}
                                index={i}
                                dataAttr="hp-item"
                                dnd={_NO_DND}
                                canReorder={false}
                                canFlag={canFlag}
                                onToggle={() => onItem(card.card_id, item.item_id, item.done ? { done: 0 } : { done: 1, flagged: 0, high_priority: 0 })}
                                onText={text => onItem(card.card_id, item.item_id, { text })}
                                onRemove={null}
                                onArchive={null}
                                onFlag={() => onItemFlag(card.card_id, item.item_id)}
                                onStar={() => onItemStar(card.card_id, item.item_id)}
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

// ── sortArchived ────────────────────────────────────────────────────────────────
// Merge archived whole-cards and archived to-do items into one list, tagged by
// kind, and order it by the chosen key: 'date' → most-recently-archived first
// (the default); 'name' → by card title (item cards use their source card's
// title). Cards and items interleave so the sort applies across both.

function sortArchived(cards, items, sortBy) {
    const entries = [
        ...cards.map(card => ({ kind: 'card', card })),
        ...items.map(item => ({ kind: 'item', item })),
    ];
    const nameOf = e => (e.kind === 'card' ? e.card.title : e.item.card_title) || '';
    const dateOf = e => (e.kind === 'card' ? e.card.archived_at : e.item.archived_at) || 0;
    return entries.sort((a, b) => sortBy === 'name'
        ? nameOf(a).localeCompare(nameOf(b))
        : dateOf(b) - dateOf(a));
}

// ── ArchivedCard ───────────────────────────────────────────────────────────────
// Read-only history card shown in the Archived view: title, when it was
// archived, a content preview, and an un-archive action. No editing — the
// archive is a record; bring a card back to the working set to change it.

function ArchivedCard({ card, onUnarchive }) {
    const { t } = useT();
    const preview = card.type === 'todo'
        ? (card.items || []).map(it => `${it.done ? '☑' : '☐'} ${it.text}`).join('\n')
        : (card.body || '').trim();   // pre-wrap rendering would show leading/trailing blank lines
    return (
        <div className="card">
            <div className={`card-header--sticky ${styles.noteHeader}`}>
                <span className={`font-lg dim ${styles.noteTitle}`}>{card.title}</span>
                <button className="btn btn-icon shrink-0" title={t('notes.unarchive')} onClick={onUnarchive}>
                    <UnarchiveIcon />
                </button>
            </div>
            <div className="card-body">
                <div className="grow">
                    <ArchivedMeta at={card.archived_at} by={card.archived_by_name} />
                    {preview && <div className={styles.archivedPreview}>{preview}</div>}
                </div>
            </div>
        </div>
    );
}

// ── ArchivedItemCard ────────────────────────────────────────────────────────────
// One archived to-do item as its own card in the Archived view — mirrors
// ArchivedCard's shell: sticky header = the source card's title (dim), body =
// the shared ArchivedMeta line + the item text + an un-archive action. Only
// completed items can be archived, so no done/undone styling here.

function ArchivedItemCard({ item, onUnarchive }) {
    const { t } = useT();
    return (
        <div className="card">
            <div className={`card-header--sticky ${styles.noteHeader}`}>
                <span className={`font-lg dim ${styles.noteTitle}`}>{item.card_title || t('notes.untitled')}</span>
                <button className="btn btn-icon shrink-0" title={t('notes.unarchive')} onClick={onUnarchive}>
                    <UnarchiveIcon />
                </button>
            </div>
            <div className="card-body">
                <div className="grow">
                    <ArchivedMeta at={item.archived_at} by={item.archived_by_name} />
                    <div className={styles.archivedItemText}>{item.text}</div>
                </div>
            </div>
        </div>
    );
}

// ── NotesPage ─────────────────────────────────────────────────────────────────

// Sentinel target for the "move item" picker: create a fresh to-do list and drop
// the item into it (routed in handleMoveSelect, distinct from a real card_id).
const MOVE_TO_NEW_LIST = '__new_list__';

export default function NotesPage({ open, send, connected, user, aiAgent = false, onClose, showToast }) {
    const { t } = useT();
    const user_id = user?.user_id;
    // The AI surface — the chat card, the per-note flag icons, the "Flagged for
    // AI only" filter — needs BOTH permission and a reason to exist.
    //
    //   dev.tools  who is allowed to talk to an agent
    //   aiAgent    whether there is an agent to talk to (an 'ai' account holding
    //              a live session token — see UserService.hasActiveAiAgent)
    //
    // ★ The second half is the one that was missing. Every install shipped a
    // seeded 'Claude Code' account and every first account was made `dev`, so a
    // brand-new user opened Notes to a chat window wired to nothing and flag
    // icons that fed an agent that would never read them. Permission alone was
    // never the right question: flagging a note FOR an agent is meaningless
    // without the agent, and that is true of a developer's box too.
    const showAi = userCan(user, CAP.DEV_TOOLS) && aiAgent;

    const [cards, setCards] = useState(() => loadCards());
    const [users, setUsers] = useState([]);
    // Current working set vs. the server-paged archive history (a distinct view,
    // not a filter — different data source).
    const [view, setView] = useState('current');          // 'current' | 'archived'
    const [archived,        setArchived]        = useState([]);
    const [archivedItems,   setArchivedItems]   = useState([]);
    const [archivedLoading, setArchivedLoading] = useState(false);
    const [archivedError,   setArchivedError]   = useState(false);
    // Archived view sort: 'date' (newest archived first, the default) | 'name'.
    const [archiveSort,     setArchiveSort]     = useState('date');
    const [archiveSortOpen, setArchiveSortOpen] = useState(false);
    // Local-only UI preference: which cards are collapsed (body hidden).
    const [collapsed, setCollapsed] = useState(() => loadCollapsed(_NOTES_COLLAPSED_KEY));
    // Local-only UI preference: active header filters (persisted, see localPrefs).
    const [filters, setFilters] = useState(() => loadFilters(_NOTES_FILTERS_KEY));

    // Flash the filter icon on open when persisted filters are already active.
    const filterFlashing = useFilterFlash(open, filters.length > 0);

    const [typeSheetOpen,   setTypeSheetOpen]   = useState(false);
    const [filterSheetOpen, setFilterSheetOpen] = useState(false);
    const [shareCardId,    setShareCardId]    = useState(null);
    const [shareValues,    setShareValues]    = useState([]);
    // The to-do item awaiting a move: { card_id, item }. Opens the target picker.
    const [moveTarget,     setMoveTarget]     = useState(null);
    // id (card_id or item_id) of a just-created note/item that should grab focus.
    const [focusId,        setFocusId]        = useState(null);

    const syncTimer = useRef(null);

    // Whole-card drag-reorder across the 2D card grid. Reorders the visible list
    // and renumbers `sort` (the field visibleCards orders by, which syncs).
    const cardDnd = useDragReorder2D('note-card', (from, to) => reorderCards(from, to));

    // ── Sync ────────────────────────────────────────────────────────────────
    // Debounced after edits; immediate on open / reconnect. Degrades to pure
    // localStorage if the server is unreachable (or doesn't yet support notes).

    async function runSync() {
        if (!connected || !user_id) return;
        try {
            setCards(await syncNotes(send, user_id));
        } catch { /* stay local */ }
    }
    function scheduleSync() {
        if (!connected || !user_id) return;
        clearTimeout(syncTimer.current);
        syncTimer.current = setTimeout(runSync, 1200);
    }

    // Archived history lives on the server (pulled on demand for the toggle).
    async function loadArchived() {
        if (!connected || !user_id) { setArchivedError(true); return; }
        setArchivedLoading(true);
        setArchivedError(false);
        try {
            const [cards, itemsRes] = await Promise.all([
                fetchArchived(send, user_id),
                send(COMMANDS.NOTE_GET_ARCHIVED_ITEMS, { user_id }),
            ]);
            setArchived(cards);
            setArchivedItems(itemsRes?.items || []);
        } catch  { setArchivedError(true); }
        finally  { setArchivedLoading(false); }
    }

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        // Hydrate the on-device cache first (works offline); then sync if online.
        hydrateCards().then(loaded => {
            if (cancelled) return;
            setCards(loaded);
            if (connected) {
                runSync();
                send(COMMANDS.USER_GET_ALL).then(r => setUsers(r.users || [])).catch(() => {});
            }
        });
        return () => { cancelled = true; };
    }, [open, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    // Pull the archive whenever the Archived view is shown (fresh each switch).
    useEffect(() => {
        if (open && view === 'archived') loadArchived();
    }, [open, view, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => () => clearTimeout(syncTimer.current), []);

    // Live re-sync when the server reports a card changed (e.g. the AI created
    // one). Reuses the notes event channel; ignores chat-message payloads.
    useSubscribeNotesEvents((data) => {
        if (!data?.notes_changed || !open) return;
        if (data.owner_user_id && user_id && data.owner_user_id !== user_id) return;
        runSync();
    });

    // ── Mutations (localStorage is source of truth) ───────────────────────────

    function commit(updater) {
        setCards(prev => {
            const next = updater(prev);
            saveCards(next);
            return next;
        });
        scheduleSync();
    }

    function patchCard(card_id, patch) {
        commit(prev => prev.map(c =>
            c.card_id === card_id ? { ...c, ...patch, updated_at: now(), dirty: 1 } : c
        ));
    }

    function patchItems(card_id, itemUpdater) {
        commit(prev => prev.map(c =>
            c.card_id === card_id
                ? { ...c, items: itemUpdater(c.items || []), updated_at: now(), dirty: 1 }
                : c
        ));
    }

    // Single-item helpers, shared by a to-do card and the High Priority card so
    // both routes mutate items the same way (no duplicated map/spread logic).
    function patchItem(card_id, item_id, patch) {
        patchItems(card_id, items => items.map(it => it.item_id === item_id ? { ...it, ...patch } : it));
    }
    function toggleItemField(card_id, item_id, field) {
        patchItems(card_id, items => items.map(it => it.item_id === item_id ? { ...it, [field]: it[field] ? 0 : 1 } : it));
    }

    function addCard(type) {
        const maxSort = cards.reduce((m, c) => Math.max(m, c.sort ?? 0), 0);
        const card = makeCard(type, user_id, maxSort + 1);
        commit(prev => [...prev, card]);
        setFocusId(card.card_id);
    }

    // Drag-reorder whole cards: move the dragged card within the visible order,
    // then renumber every visible card's `sort` 1..N (bumping only those whose
    // position actually changed so unrelated cards aren't needlessly re-synced).
    function reorderCards(from, to) {
        const ordered = [...visible];
        const [moved] = ordered.splice(from, 1);
        ordered.splice(to, 0, moved);
        const sortById = new Map(ordered.map((c, i) => [c.card_id, i + 1]));
        commit(prev => prev.map(c => {
            const next = sortById.get(c.card_id);
            return next == null || next === c.sort
                ? c
                : { ...c, sort: next, updated_at: now(), dirty: 1 };
        }));
    }

    // Drag-reorder to-do items within one card (array order is the item order).
    function reorderItems(card_id, from, to) {
        patchItems(card_id, items => {
            const arr = [...items];
            const [moved] = arr.splice(from, 1);
            arr.splice(to, 0, moved);
            return arr;
        });
    }

    // Move a to-do item to another card: splice it out of the source and append
    // to the target, marking both dirty so the change syncs (each card is its own
    // sync unit). The item — with its done/flagged/priority state — is looked up
    // fresh from `prev` so a concurrent text edit isn't clobbered. `to_card_id`
    // may be MOVE_TO_NEW_LIST, which drops the item into a brand-new to-do list.
    function moveItem(from_card_id, item_id, to_card_id) {
        if (to_card_id === from_card_id) return;
        const newCard = to_card_id === MOVE_TO_NEW_LIST
            ? makeCard('todo', user_id, cards.reduce((m, c) => Math.max(m, c.sort ?? 0), 0) + 1)
            : null;
        commit(prev => {
            const src = prev.find(c => c.card_id === from_card_id);
            const moving = (src?.items || []).find(it => it.item_id === item_id);
            if (!moving) return prev;
            const dropped = prev.map(c => c.card_id === from_card_id
                ? { ...c, items: (c.items || []).filter(it => it.item_id !== item_id), updated_at: now(), dirty: 1 }
                : c);
            if (newCard) return [...dropped, { ...newCard, items: [moving] }];
            return dropped.map(c => c.card_id === to_card_id
                ? { ...c, items: [...(c.items || []), moving], updated_at: now(), dirty: 1 }
                : c);
        });
        // Focus a freshly created list so the user can name it right away.
        if (newCard) setFocusId(newCard.card_id);
    }

    // Route a target pick from the move sheet, then dismiss it.
    function handleMoveSelect(value) {
        if (moveTarget) moveItem(moveTarget.card_id, moveTarget.item.item_id, value);
        setMoveTarget(null);
    }

    // Collapse/expand a whole card's body (text note or to-do list). Local UI
    // preference only — card content is untouched. Map stores only collapsed cards.
    function toggleCollapsed(card_id) {
        setCollapsed(prev => {
            const next = { ...prev };
            if (next[card_id]) delete next[card_id]; else next[card_id] = true;
            saveCollapsed(_NOTES_COLLAPSED_KEY, next);
            return next;
        });
    }

    // Toggle a header filter on/off (multi-select). Persisted like collapse state.
    function toggleFilter(value) {
        setFilters(prev => {
            let next = prev.includes(value) ? prev.filter(v => v !== value) : [...prev, value];
            // Hide-completed and Show-completed are contradictory — selecting one clears the other.
            if (value === 'hideDone')     next = next.filter(v => v !== 'showDoneOnly');
            if (value === 'showDoneOnly') next = next.filter(v => v !== 'hideDone');
            saveFilters(_NOTES_FILTERS_KEY, next);
            return next;
        });
    }

    // Clear all active header filters (shown as an action row when any are set).
    function clearFilters() {
        setFilters([]);
        saveFilters(_NOTES_FILTERS_KEY, []);
        setFilterSheetOpen(false);
    }

    // ── Delete (card or item) ─────────────────────────────────────────────────
    // No confirm dialog: the swipe-to-delete grace window (UndoOverlay) already
    // gives a recovery chance, so deletes commit directly.

    function deleteCard(card_id) {
        patchCard(card_id, { deleted: 1 });
    }
    function deleteItem(card_id, item_id) {
        patchItems(card_id, items => items.filter(it => it.item_id !== item_id));
    }

    // ── Archive (card) — non-destructive; reversible via un-archive ───────────
    // Archiving stamps archived/_at/_by and bumps updated_at; the card leaves the
    // working set on the next sync and lives in the server archive. Un-archiving
    // brings it back into the working set through the normal sync.

    function archiveCardById(card_id) {
        commit(prev => prev.map(c => c.card_id === card_id ? archiveCard(c, user_id) : c));
    }

    function unarchive(card) {
        const restored = unarchiveCard(card);
        commit(prev => [...prev.filter(c => c.card_id !== restored.card_id), restored]);
        setArchived(prev => prev.filter(c => c.card_id !== card.card_id));
    }

    // Archive a single to-do item — works offline. Drop it from the active list
    // and tag its id in `archive_item_ids`, which rides the next sync; the server
    // archives those ids (keeping them in history) before pruning removed rows.
    function archiveItem(card_id, item) {
        commit(prev => prev.map(c =>
            c.card_id === card_id
                ? {
                    ...c,
                    items:            (c.items || []).filter(it => it.item_id !== item.item_id),
                    archive_item_ids: [...(c.archive_item_ids || []), item.item_id],
                    updated_at:       now(),
                    dirty:            1,
                }
                : c
        ));
    }

    async function unarchiveItem(item) {
        try {
            await send(COMMANDS.NOTE_UNARCHIVE_ITEM, { item_id: item.item_id });
            setArchivedItems(prev => prev.filter(i => i.item_id !== item.item_id));
            runSync();   // pull it back into its active card
        } catch { /* ignore */ }
    }

    // ── Share picker ──────────────────────────────────────────────────────────

    function openShare(card) {
        setShareCardId(card.card_id);
        setShareValues(
            card.shared_with === 'all' ? ['all']
            : Array.isArray(card.shared_with) ? [...card.shared_with]
            : []
        );
    }
    function toggleShareValue(value) {
        setShareValues(prev => {
            if (value === 'all') return prev.includes('all') ? [] : ['all'];
            const base = prev.filter(v => v !== 'all');
            return base.includes(value) ? base.filter(v => v !== value) : [...base, value];
        });
    }
    function commitShare() {
        const shared_with = shareValues.includes('all') ? 'all'
            : shareValues.length ? shareValues
            : null;
        patchCard(shareCardId, { shared_with });
        setShareCardId(null);
    }

    const shareOptions = [
        { value: 'all', label: t('notes.everyone') },
        { header: true, label: t('notes.users') },
        ...users
            .filter(u => u.user_id !== user_id)
            .map(u => ({ value: u.user_id, label: u.display_name || u.email })),
    ];

    // ── Render ────────────────────────────────────────────────────────────────

    const visible = visibleCards(cards, user_id);
    const shown = filterCards(cards, user_id, filters);
    const flagCount = flaggedCount(cards, user_id);
    // High-priority pickup list: every starred, not-yet-done item across the
    // user's visible to-do cards (independent of the header filters). Each entry
    // remembers its source card so edits route back to it.
    const highPriority = visible
        .filter(c => c.type === 'todo')
        .flatMap(c => (c.items || [])
            .filter(it => it.high_priority && !it.done)
            .map(item => ({ card: c, item })));
    // Eligible move targets: every visible to-do list except the item's own card
    // (owned or shared — recipients can already edit shared to-do lists' items).
    const moveTargets = moveTarget
        ? visible.filter(c => c.type === 'todo' && c.card_id !== moveTarget.card_id)
        : [];
    // Drag-reorder maps rendered indices onto the stored arrays, which only holds
    // when the rendered list mirrors the unfiltered order — so disable it filtered.
    const filtersActive = filters.length > 0;

    return (
        <Page
            open={open}
            title={t('nav.notes')}
            onClose={onClose}
            onAdd={view === 'current' ? () => setTypeSheetOpen(true) : undefined}
        >
            {showAi && <NotesChat send={send} connected={connected} user={user} flagCount={flagCount} />}

            <div className={styles.viewTabs}>
                <button
                    className={`${styles.tab}${view === 'current' ? ' tab-active' : ''}`}
                    onClick={() => setView('current')}
                >{t('notes.tab_current')}</button>
                <button
                    className={`${styles.tab}${view === 'archived' ? ' tab-active' : ''}`}
                    onClick={() => setView('archived')}
                >{t('notes.tab_archived')}</button>
                <div className={styles.tabActions}>
                    {view === 'current' ? (
                        <FilterButton
                            count={filters.length}
                            flashing={filterFlashing}
                            title={t('notes.filter')}
                            onClick={() => setFilterSheetOpen(true)}
                        />
                    ) : (
                        <button
                            className="drawer-toggle"
                            onClick={() => setArchiveSortOpen(true)}
                            title={t('notes.sort')}
                        >
                            <SortIcon />{` = ${t(`notes.sort_${archiveSort === 'name' ? 'card_name' : 'archive_date'}`)}`}
                        </button>
                    )}
                </div>
            </div>

            {view === 'archived' ? (
                <main className="card-grid">
                    {archivedLoading ? (
                        <div className="empty-state"><p>{t('notes.loading_archive')}</p></div>
                    ) : archivedError ? (
                        <div className="empty-state">
                            <h2>{t('notes.archive_unavailable')}</h2>
                            <p>{t('notes.archive_unavailable_hint')}</p>
                        </div>
                    ) : (archived.length === 0 && archivedItems.length === 0) ? (
                        <div className="empty-state">
                            <h2>{t('notes.nothing_archived')}</h2>
                            <p>{t('notes.nothing_archived_hint')}</p>
                        </div>
                    ) : (<>
                        {sortArchived(archived, archivedItems, archiveSort).map(entry => (
                            entry.kind === 'card'
                                ? <ArchivedCard key={`c-${entry.card.card_id}`} card={entry.card} onUnarchive={() => unarchive(entry.card)} />
                                : <ArchivedItemCard key={`i-${entry.item.item_id}`} item={entry.item} onUnarchive={() => unarchiveItem(entry.item)} />
                        ))}
                        <BottomSheet
                            open={archiveSortOpen}
                            title={t('notes.sort_by')}
                            options={[
                                { value: 'name', label: t('notes.sort_card_name') },
                                { value: 'date', label: t('notes.sort_archive_date') },
                            ]}
                            value={archiveSort}
                            onSelect={opt => { setArchiveSort(opt); setArchiveSortOpen(false); }}
                            onClose={() => setArchiveSortOpen(false)}
                        />
                    </>)}
                </main>
            ) : (<>
            {filtersActive && (
                <div className={styles.filterNotice}>{t('notes.sort_disabled')}</div>
            )}

            <main className="card-grid">
                {highPriority.length > 0 && (
                    <HighPriorityCard
                        entries={highPriority}
                        canFlag={showAi}
                        onItem={patchItem}
                        onItemFlag={(card_id, item_id) => toggleItemField(card_id, item_id, 'flagged')}
                        onItemStar={(card_id, item_id) => toggleItemField(card_id, item_id, 'high_priority')}
                        collapsed={!!collapsed[HP_COLLAPSE_KEY]}
                        onToggleCollapsed={() => toggleCollapsed(HP_COLLAPSE_KEY)}
                        focusId={focusId}
                        clearFocus={() => setFocusId(null)}
                    />
                )}
                {shown.length === 0 ? (
                    <div className="empty-state">
                        <h2>{visible.length === 0 ? t('notes.no_notes') : t('notes.no_matches')}</h2>
                        <p>{visible.length === 0
                            ? <>{t('notes.empty_hint_1')}<AddIcon />{t('notes.empty_hint_2')}</>
                            : t('notes.no_match_filters')}</p>
                    </div>
                ) : shown.map((card, index) => (
                    <NoteCard
                        key={card.card_id}
                        card={card}
                        index={index}
                        cardDnd={cardDnd}
                        canReorderCards={!filtersActive && shown.length > 1}
                        reorderEnabled={!filtersActive}
                        canFlag={showAi}
                        isOwner={card.owner_user_id === user_id}
                        onTitle={title => patchCard(card.card_id, { title })}
                        onBody={body => patchCard(card.card_id, { body })}
                        onAddItem={() => {
                            // A collapsed card hides its body, so the new item would never
                            // mount to receive focus — expand it first, then add + focus.
                            if (collapsed[card.card_id]) toggleCollapsed(card.card_id);
                            const item = makeItem();
                            patchItems(card.card_id, items => [...items, item]);
                            setFocusId(item.item_id);
                        }}
                        onMarkAllComplete={() => patchItems(card.card_id, items =>
                            items.map(it => ({ ...it, done: 1, flagged: 0, high_priority: 0 })))}
                        onItem={(item_id, patch) => patchItem(card.card_id, item_id, patch)}
                        onRemoveItem={item => deleteItem(card.card_id, item.item_id)}
                        onArchiveItem={item => archiveItem(card.card_id, item)}
                        onBlockedArchiveItem={() => showToast?.(t('notes.item_archive_blocked'))}
                        onReorderItems={(from, to) => reorderItems(card.card_id, from, to)}
                        onMoveItem={item => setMoveTarget({ card_id: card.card_id, item })}
                        onShare={() => openShare(card)}
                        onDelete={() => deleteCard(card.card_id)}
                        onArchive={() => archiveCardById(card.card_id)}
                        onFlag={() => patchCard(card.card_id, { flagged: card.flagged ? 0 : 1 })}
                        onItemFlag={item_id => toggleItemField(card.card_id, item_id, 'flagged')}
                        onItemStar={item_id => toggleItemField(card.card_id, item_id, 'high_priority')}
                        onBlockedDelete={() => showToast?.(t('notes.card_delete_blocked'))}
                        collapsed={!!collapsed[card.card_id]}
                        onToggleCollapsed={() => toggleCollapsed(card.card_id)}
                        focusId={focusId}
                        clearFocus={() => setFocusId(null)}
                    />
                ))}
            </main>
            </>)}

            {/* New-note type chooser */}
            <BottomSheet
                open={typeSheetOpen}
                title={t('fab.new_note')}
                options={[
                    { value: 'text', label: t('notes.type_text'), action: true },
                    { value: 'todo', label: t('notes.type_todo'), action: true },
                ]}
                onSelect={type => { addCard(type); setTypeSheetOpen(false); }}
                onClose={() => setTypeSheetOpen(false)}
            />

            {/* Header filter pick-list (persisted, multi-select) */}
            <BottomSheet
                open={filterSheetOpen}
                title={t('notes.filter')}
                multiSelect
                showCancel={false}
                options={[
                    ...clearFiltersOption(filters.length),
                    ...(showAi ? NOTE_FILTERS : NOTE_FILTERS.filter(o => o.value !== 'flaggedOnly')),
                ]}
                values={filters}
                onSelect={v => v === CLEAR_FILTERS_VALUE ? clearFilters() : toggleFilter(v)}
                onClose={() => setFilterSheetOpen(false)}
            />

            {/* Per-card share picker */}
            <BottomSheet
                open={shareCardId != null}
                title={t('notes.share_with')}
                multiSelect
                options={shareOptions}
                values={shareValues}
                onSelect={toggleShareValue}
                onClose={commitShare}
                onCancel={() => setShareCardId(null)}
            />

            {/* Move-item target picker: pick another to-do list, or spin up a new one */}
            <BottomSheet
                open={moveTarget != null}
                title={t('notes.move_to')}
                options={[
                    ...newItemOption(MOVE_TO_NEW_LIST, t('noun.list'), true),
                    ...moveTargets.map(c => ({ value: c.card_id, label: c.title || t('notes.untitled') })),
                ]}
                onSelect={handleMoveSelect}
                onClose={() => setMoveTarget(null)}
            />
        </Page>
    );
}
