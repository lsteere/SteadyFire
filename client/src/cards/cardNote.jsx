// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardNote.jsx
// ============================================================================
// One notes card — a text note or a to-do checklist — and the row inside it.
//
// Entirely prop-driven: every mutation is a callback the page supplies, because
// the source of truth is on-device storage the page owns (utils/notes.js). That
// is what made the card liftable out of pageNotes at all.
//
// TodoItem is exported because the High Priority card draws the same rows,
// gathered from every list rather than from one.
// ============================================================================

import { useState, useEffect, useRef, useCallback } from 'react';
import { useLongPress }     from '../hooks/useLongPress.js';
import { useSwipeRow, swipeStyle } from '../hooks/useSwipeRow.js';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import { cardActivate }     from '../utils/helpers.js';
import { useT }             from '../context/I18nContext.jsx';
import { CollapseChevron }  from '../parts/collapseCard.jsx';
import ModalConfirm         from '../parts/modalConfirm.jsx';
import UndoBar              from '../parts/undoBar.jsx';
import {
    ShareIcon, DeleteIcon, AddIcon, CircleIcon, CircleCheckIcon,
    UnsyncedIcon, FlagIcon, FlagFilledIcon, StarIcon, StarFilledIcon,
    DragIcon, ArchiveIcon, MoveIcon,
} from '../utils/Icons.jsx';
import styles from './cardNote.module.css';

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
// One checklist row: checkbox + editable text, swipe-left to remove. A slide on
// a completed row carries every completed row with it (see slideTargets).

// contentEditable text helpers. The editable holds ONLY the typed text — the
// icon cluster lives outside it (see below) so no non-editable node ever sits
// in the caret's path. These read/write the editable's text content.
const _ceText = el => (el ? el.innerText : '');
function _ceSetText(el, text) {
    if (!el) return;
    for (const n of [...el.childNodes]) if (n.nodeType === 3) n.remove();
    if (text) el.appendChild(document.createTextNode(text));
}

export function TodoItem({ item, index, dataAttr, dnd, canReorder, canFlag, onToggle, onText, onRemove, onArchive, onBlockedArchive, onFlag, onStar, onMove, onSlide, follow, focusId, clearFocus }) {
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

    // ── Batch slide ──────────────────────────────────────────────────────────
    // A slide on a completed row acts on every completed row, so they must MOVE
    // together too — a batch that commits as one block but moves one row reads
    // as a single-row action. The dragged row publishes its live offset through
    // onSlide; `follow` is another row's published offset, which this row wears
    // instead of its own (it has none — nobody is touching it).
    useEffect(() => {
        onSlide?.(item.item_id, swipe.dx, swipe.dragging);
    }, [swipe.dx, swipe.dragging]);   // eslint-disable-line react-hooks/exhaustive-deps
    // A leader that disappears mid-drag (a sync dropped it) would otherwise leave
    // its companions parked off to one side; release them on the way out.
    useEffect(() => () => onSlide?.(item.item_id, 0, false), []);   // eslint-disable-line react-hooks/exhaustive-deps
    const rowStyle   = follow ? swipeStyle(follow.dx, follow.dragging) : swipe.style;
    const shownDx    = follow ? follow.dx       : swipe.dx;
    const shownDrag  = follow ? follow.dragging : swipe.swiping;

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
            {shownDrag && shownDx < 0 && <div className="swipe-action-bg swipe-action-bg--delete"><DeleteIcon /></div>}
            {shownDrag && shownDx > 0 && onArchive && <div className="swipe-action-bg swipe-action-bg--archive"><ArchiveIcon /></div>}
            <div
                className={styles.todoRow}
                style={rowStyle}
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
                    <span className={`row-actions ${styles.todoIconFloat}`}>
                        {canFlag && (
                            <button
                                className={styles.todoCheck}
                                onClick={onFlag}
                                onPointerDown={e => e.stopPropagation()}
                                disabled={item.done}
                                title={item.done ? t('notes.done_cant_flag') : (item.flagged ? t('notes.unflag') : t('notes.flag'))}
                                style={item.done ? { color: 'var(--text-muted)', opacity: 0.4 }
                                    : item.flagged ? { color: 'var(--attention)' } : { color: 'var(--text-muted)' }}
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

export default function NoteCard({ card, index, isOwner, cardDnd, canReorderCards, reorderEnabled, canFlag, onTitle, onBody, onAddItem, onMarkAllComplete, onItem, onRemoveItems, onArchiveItems, onBlockedArchiveItem, onReorderItems, onMoveItem, onShare, onDelete, onArchive, onFlag, onItemFlag, onItemStar, onBlockedDelete, collapsed, onToggleCollapsed, focusId, clearFocus }) {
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
    // Sliding a COMPLETED row acts on every completed row in the list: clearing
    // out what's finished is one intent, not the same gesture repeated N times.
    // Sliding an unfinished row still acts on that row alone.
    const doneItemIds  = todoItems.filter(it => it.done).map(it => it.item_id);
    const slideTargets = item => item.done ? doneItemIds : [item.item_id];
    // Whichever completed row is being dragged publishes its offset here; the
    // other completed rows read it and travel with it. Only one row can own a
    // gesture, so a second row's report is ignored until the first rests.
    const [groupSlide, setGroupSlide] = useState(null);   // { id, dx, dragging } | null
    const publishSlide = useCallback((item_id, dx, dragging) => setGroupSlide(prev => {
        if (!dx && !dragging) return prev && prev.id === item_id ? null : prev;
        if (prev && prev.id !== item_id) return prev;
        return prev && prev.dx === dx && prev.dragging === dragging
            ? prev
            : { id: item_id, dx, dragging };
    }), []);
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
            <div className="card-header--sticky pointer row wrap"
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
                    <span className={`font-lg dim row flex-1 pointer ${styles.noteTitle}`} data-own-tap="" title={t('location.long_press_rename')} {...longPress}>
                        {card.title}
                    </span>
                )}

                <div className="row-actions">
                    {card.type === 'text' && canFlag && (
                        <button
                            className="btn btn-icon"
                            title={flagged ? t('notes.unflag') : t('notes.flag')}
                            onClick={onFlag}
                            onPointerDown={e => e.stopPropagation()}
                            style={{ flexShrink: 0, color: flagged ? 'var(--attention)' : undefined }}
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
                                onRemove={() => onRemoveItems(slideTargets(item))}
                                onArchive={item.done ? () => onArchiveItems(doneItemIds) : null}
                                onBlockedArchive={onBlockedArchiveItem}
                                onFlag={() => onItemFlag(item.item_id)}
                                onStar={() => onItemStar(item.item_id)}
                                onMove={() => onMoveItem(item)}
                                onSlide={item.done ? publishSlide : null}
                                follow={item.done && groupSlide && groupSlide.id !== item.item_id ? groupSlide : null}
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
