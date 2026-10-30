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

import { useState, useEffect, useRef } from 'react';
import { useDoubleTap }     from '../hooks/useDoubleTap.js';
import { useSwipeRow, useSlideGroups, followOf } from '../hooks/useSwipeRow.js';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import { cardActivate }     from '../utils/helpers.js';
import { useT }             from '../context/I18nContext.jsx';
import { CollapseChevron }  from '../parts/cardCollapse.jsx';
import ModalConfirm         from '../parts/modalConfirm.jsx';
import UndoBar              from '../parts/barUndo.jsx';
import { SwipeHints }       from '../parts/rowSwipe.jsx';
import AutoTextarea         from '../parts/inputTextarea.jsx';
import {
    ShareIcon, DeleteIcon, AddIcon, CircleIcon, CircleCheckIcon,
    UnsyncedIcon, StarIcon, StarFilledIcon,
    DragIcon, ArchiveIcon, MoveIcon, EditIcon,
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

// ── Read until asked ─────────────────────────────────────────────────────────
// A to-do item and a text note's body are READ-ONLY until a double tap, so a
// thumb working the list (scrolling, sliding, stopping a fling) never drops a
// caret in and raises the keyboard. The editable state is switched on the DOM
// element itself, synchronously, before focus — iOS raises a keyboard only for
// a focus made inside the user's own gesture, and waiting for React's render
// would put it outside. React's prop then agrees on the next render.

// Caret where the second tap landed; the end of the text when that point is not
// inside the editable (a tap in its padding) or the browser cannot say.
function _caretAt(el, x, y) {
    let range = null;
    if (x != null && document.caretPositionFromPoint) {
        const p = document.caretPositionFromPoint(x, y);
        if (p && el.contains(p.offsetNode)) {
            range = document.createRange();
            range.setStart(p.offsetNode, p.offset);
        }
    } else if (x != null && document.caretRangeFromPoint) {
        const r = document.caretRangeFromPoint(x, y);
        if (r && el.contains(r.startContainer)) range = r;
    }
    if (range) range.collapse(true);
    else {
        range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
    }
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
}

// Begin editing a to-do item's contentEditable. `e` is the double tap, or null
// when the row opens editable on its own (a freshly added item).
function _beginItemEdit(el, e, setEditing) {
    if (!el) return;
    el.contentEditable = 'true';
    el.focus();
    _caretAt(el, e?.clientX, e?.clientY);
    setEditing(true);
}

// Begin editing a text note's body, caret where the second tap landed. For a
// textarea, caretPositionFromPoint answers with the textarea itself and an
// offset into its value; anywhere it cannot say, the caret goes to the end.
function _beginBodyEdit(el, e, setEditing) {
    if (!el) return;
    el.readOnly = false;
    el.focus();
    let at = el.value.length;
    if (e && document.caretPositionFromPoint) {
        const p = document.caretPositionFromPoint(e.clientX, e.clientY);
        if (p?.offsetNode === el) at = p.offset;
    }
    el.setSelectionRange(at, at);
    setEditing(true);
}

// While read-only, a press must not focus the text: focus is what drops a
// blinking caret in, which looks exactly like editing. Stopping the mousedown
// (touch sends one too) stops the focus, and a double tap's word selection.
const _noFocus = (e) => e.preventDefault();

export function TodoItem({ item, index, dataAttr, dnd, canReorder, onToggle, onText, onRemove, onArchive, onBlockedArchive, onStar, onMove, onSlide, follow, focusId, clearFocus }) {
    const { t } = useT();
    // Slide-left removes the item; slide-right archives it (retire to history).
    // A 3s undo window lets the user recover from an accidental swipe. An item
    // can only be archived once complete — when it isn't, the right swipe still
    // tracks and explains why via a toast (onBlockedArchive) instead of doing
    // nothing silently.
    // Armed by the house's hold, like every other slide. Not while the item is
    // being edited: a press held still in the text is selecting or placing the
    // caret, and arming would claim it.
    const swipe = useSwipeRow(onRemove, {
        onSwipeRight: onArchive,
        onBlockedRight: onArchive ? null : onBlockedArchive,
        undo: true,
        onSlide,
        follow,
    });
    const taRef = useRef(null);
    const [editing, setEditing] = useState(false);
    const editTap = useDoubleTap(e => _beginItemEdit(taRef.current, e, setEditing),
                                 { enabled: !editing });

    // ── Batch slide ──────────────────────────────────────────────────────────
    // A slide on a completed row acts on every completed row, so they must MOVE
    // together too — and every one of them wears the countdown. The touched row
    // reports through onSlide; `follow` is that report, worn by the rest (see
    // useSlideGroups in useSwipeRow.js).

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
            _beginItemEdit(taRef.current, null, setEditing);
            clearFocus();
        }
    }, [focusId]); // eslint-disable-line react-hooks/exhaustive-deps

    return (
        <div className={styles.todoRowWrap} {...{ [`data-${dataAttr}`]: index }} style={dnd.getRowStyle(index)}>
            <div className={styles.todoRowClip}>
            {swipe.pending && <UndoOverlay dir={swipe.pending} durationMs={swipe.undoMs} onCancel={swipe.cancel} />}
            {swipe.swiping && swipe.dx < 0 && <div className="swipe-action-bg swipe-action-bg--delete"><DeleteIcon /></div>}
            {swipe.swiping && swipe.dx > 0 && onArchive && <div className="swipe-action-bg swipe-action-bg--archive"><ArchiveIcon /></div>}
            <div
                className={styles.todoRow}
                style={swipe.style}
                // Stop the gesture bubbling to the card's own swipe-to-delete.
                onPointerDown={e => { e.stopPropagation(); if (!editing) swipe.onPointerDown(e); }}
                onPointerMove={swipe.onPointerMove}
                onPointerUp={swipe.onPointerUp}
                onPointerCancel={swipe.onPointerCancel}
            >
                {/* btn-bare, not btn-icon: .btn's align-self:center would drop the
                    box to the middle of a wrapped item instead of its first line. */}
                <button className="btn-bare shrink-0" onClick={onToggle}
                        title={item.done ? t('notes.todo_mark_undone') : t('notes.todo_mark_done')}>
                    {item.done ? <CircleCheckIcon /> : <CircleIcon />}
                </button>
                <div className="card-flow-text clearfix">
                    {!item.text && <span className={styles.todoPlaceholder} aria-hidden="true">{t('notes.todo_placeholder')}</span>}
                    {/* Move · star · drag, floated to the top-right so the editable text
                        below wraps around them (drag sits rightmost). These live OUTSIDE
                        the contentEditable: with no non-editable node inside the editable,
                        the caret model only ever sees the text, so new rows place the caret
                        correctly in Chrome/Samsung/Firefox. */}
                    <span className="row-actions card-flow-actions">
                        {onMove && (
                            <button
                                className="btn btn-icon"
                                onClick={onMove}
                                onPointerDown={e => e.stopPropagation()}
                                title={t('notes.move')}
                            >
                                <MoveIcon />
                            </button>
                        )}
                        {onStar && (
                            <button
                                className="btn btn-icon"
                                onClick={onStar}
                                onPointerDown={e => e.stopPropagation()}
                                title={item.high_priority ? t('notes.remove_priority') : t('notes.mark_priority')}
                            >
                                {item.high_priority ? <StarFilledIcon tone="accent-amber" /> : <StarIcon tone="muted" />}
                            </button>
                        )}
                        {canReorder && (
                            <span
                                className="btn btn-icon drag-handle"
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
                        className={`editable-text ${styles.todoInput} ${styles.readText}${item.done ? ` dim ${styles.todoInputDone}` : ''}`}
                        contentEditable={editing}
                        suppressContentEditableWarning
                        role="textbox"
                        aria-readonly={!editing}
                        {...editTap}
                        onMouseDown={editing ? undefined : _noFocus}
                        onBlur={() => setEditing(false)}
                        onInput={e => onText(_ceText(e.currentTarget))}
                    />
                </div>
            </div>
            </div>
            {/* Outside the clip, in the note card's gutter beside the row. */}
            {!editing && <SwipeHints swipe={swipe} slidesLeft={!!onRemove} slidesRight={!!(onArchive || onBlockedArchive)} />}
            {item.conflict ? (
                <div className={styles.itemConflict}>
                    {t('notes.conflict', {
                        group: item.conflict_group ? ` #${item.conflict_group}` : '',
                        who:   item.editor_name
                            ? t('notes.conflict_by', { name: item.editor_name })
                            : t('notes.conflict_anon'),
                    })}
                </div>
            ) : null}
        </div>
    );
}

// ── NoteCard ─────────────────────────────────────────────────────────────────

export default function NoteCard({ card, index, isOwner, cardDnd, canReorderCards, reorderEnabled, onTitle, onBody, onAddItem, onMarkAllComplete, onItem, onRemoveItems, onArchiveItems, onBlockedArchiveItem, onReorderItems, onMoveItem, onShare, onDelete, onArchive, onItemStar, onBlockedDelete, collapsed, onToggleCollapsed, focusId, clearFocus }) {
    const { t } = useT();
    const [editing,   setEditing]   = useState(false);
    const [titleDraft, setTitleDraft] = useState(card.title);
    const [confirmAllOpen, setConfirmAllOpen] = useState(false);
    const bodyRef = useRef(null);
    const [bodyEditing, setBodyEditing] = useState(false);
    const bodyTap = useDoubleTap(e => _beginBodyEdit(bodyRef.current, e, setBodyEditing),
                                 { enabled: !bodyEditing });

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
    // The title is plain header content: its tap collapses/expands the card with
    // the rest of the header. Renaming is the pencil beside it — a long-press here
    // fought the card's own slide, which starts on the same touch.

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
    // Whichever completed row is being slid leads; the others travel with it.
    const { groups: slideGroups, report: reportSlide } = useSlideGroups();
    const swipe = useSwipeRow(canDelete ? onDelete : null, {
        onSwipeRight: canArchive ? onArchive : null,
        onBlockedLeft: blockedDelete ? onBlockedDelete : null,
        undo: true,
        // Grabbed by the HEADER, moves the whole card — the rule every card with
        // its own sliding rows follows (cardDevice.jsx). The body is for reading,
        // and each to-do row slides on its own.
        handleSelector: '[data-note-handle]',
    });

    // A freshly added card grabs focus: a text note focuses its body; a new
    // to-do card (no items yet) opens its title in rename mode so it can be named.
    useEffect(() => {
        if (focusId !== card.card_id) return;
        if (card.type === 'text') _beginBodyEdit(bodyRef.current, null, setBodyEditing);
        else startEdit();
        clearFocus();
    }, [focusId]); // eslint-disable-line react-hooks/exhaustive-deps

    const shared  = card.shared_with != null;
    const synced  = !card.dirty;

    // Recipients of a shared card just view it — no swipe. Attach the gesture
    // whenever either direction is enabled for this owned card.
    const swipeActive = canDelete || canArchive || blockedDelete;
    // The reveal and the countdown are clipped to the card's rounded box.
    const clipped = swipe.swiping || !!swipe.pending;
    const swipeProps = swipeActive ? {
        style:           swipe.style,
        onPointerDown:   swipe.onPointerDown,
        onPointerMove:   swipe.onPointerMove,
        onPointerUp:     swipe.onPointerUp,
        onPointerCancel: swipe.onPointerCancel,
    } : {};

    return (
        // `is-swiping` whenever the clip is on: overflow:hidden makes this wrap the
        // sticky header's scroll container, which shoves the header down by its
        // `top` onto the first item. The class is what un-sticks it (index.css,
        // `.is-swiping .card-header--sticky`) — SwipeRow sets it; this wrap is its
        // own, so it must too.
        <div
            className={`${styles.cardSwipeWrap}${clipped ? ' is-swiping' : ''}`}
            data-note-card={index}
            style={{ overflow: clipped ? 'hidden' : 'visible', ...cardDnd.getRowStyle(index) }}
        >
            {swipe.pending && <UndoOverlay dir={swipe.pending} durationMs={swipe.undoMs} onCancel={swipe.cancel} />}
            {swipe.swiping && swipe.dx < 0 && canDelete  && <div className="swipe-action-bg swipe-action-bg--delete"><DeleteIcon /></div>}
            {swipe.swiping && swipe.dx > 0 && canArchive && <div className="swipe-action-bg swipe-action-bg--archive"><ArchiveIcon /></div>}
            <div className={`card ${styles.noteCard}`} {...swipeProps}>
            {/* The whole header collapses the card — the chevron is the visible
                affordance, not the only target. cardActivate keeps the add /
                share buttons, the drag handle and the rename editor on
                their own clicks. */}
            <div data-note-handle="" className={`card-header--sticky pointer row wrap ${styles.noteHeader}`}
                 onClick={cardActivate(editing ? null : onToggleCollapsed)}>
                {/* Standalone collapse chevron (ICON_SIZE) leads every header. To-do
                    cards also show the silver count pill beside it. */}
                <CollapseChevron open={!collapsed} onToggle={onToggleCollapsed} />
                {card.type === 'todo' && (
                    <span className="count-badge">{todoItems.length}</span>
                )}
                {/* Sync indicator is only meaningful while a save is pending — hide it
                    once synced. */}
                {!synced && (
                    <span
                        className="row-inline shrink-0"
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
                    <span className={`font-lg dim row flex-1 pointer ${styles.noteTitle}`}>
                        {card.title}
                    </span>
                )}

                <div className="row-actions">
                    {!editing && (
                        <button className="btn btn-icon" title={t('notes.rename')} onClick={startEdit}><EditIcon /></button>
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
                            className="row-inline shrink-0"
                            title={t('notes.shared_with_you')}
                        >
                            <ShareIcon tone="accent" />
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
                    <AutoTextarea
                        ref={bodyRef}
                        minRows={3}
                        value={card.body}
                        placeholder={t('fab.body_placeholder')}
                        readOnly={!bodyEditing}
                        className={`${styles.noteBody} ${styles.readText}`}
                        {...bodyTap}
                        onMouseDown={bodyEditing ? undefined : _noFocus}
                        onPointerDown={e => { e.stopPropagation(); bodyTap.onPointerDown(e); }}
                        onBlur={() => setBodyEditing(false)}
                        onChange={e => onBody(e.target.value)}
                    />
                ) : (
                    <div className="field">
                        {todoItems.length > 0 && (
                            <button
                                className={`btn btn-secondary ${styles.markAll}`}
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
                                onToggle={() => onItem(item.item_id, item.done ? { done: 0 } : { done: 1, high_priority: 0 })}
                                onText={text => onItem(item.item_id, { text })}
                                onRemove={() => onRemoveItems(slideTargets(item))}
                                onArchive={item.done ? () => onArchiveItems(doneItemIds) : null}
                                onBlockedArchive={onBlockedArchiveItem}
                                onStar={() => onItemStar(item.item_id)}
                                onMove={() => onMoveItem(item)}
                                onSlide={item.done ? st => reportSlide('done', item.item_id, st) : null}
                                follow={item.done ? followOf(slideGroups.done, item.item_id) : null}
                                focusId={focusId}
                                clearFocus={clearFocus}
                            />
                        ))}
                    </div>
                )}
            </div>
            )}
            </div>
            {swipeActive && <SwipeHints swipe={swipe} atTop slidesLeft={!!(canDelete || blockedDelete)} slidesRight={!!canArchive} />}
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
