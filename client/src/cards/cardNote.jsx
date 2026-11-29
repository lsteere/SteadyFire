// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardNote.jsx
// ============================================================================
// One notes card — a text note or a to-do checklist — and the row inside it.
//
// Entirely prop-driven: every mutation is a callback the page supplies (the
// changes themselves are OrganizerContext's). That is what lets Home draw the same
// card as the Organizer page.
//
// Home is for USING a list, not managing it: a card-level handler left null
// (onTitle, onShare, onDelete, onArchive, onMoveItem, onToggleFavorite) takes
// its control with it — no pencil, no share button, no card slide, no move.
//
// TodoItem is exported because the High Priority card draws the same rows,
// gathered from every list rather than from one.
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { useDoubleTap }     from '../hooks/useDoubleTap.js';
import { useSlideGroups, followOf } from '../hooks/useSwipeRow.js';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import { cardActivate }     from '../utils/helpers.js';
import { useT }             from '../context/I18nContext.jsx';
import { CollapseChevron }  from '../parts/cardCollapse.jsx';
import ModalConfirm         from '../parts/modalConfirm.jsx';
import SwipeRow             from '../parts/rowSwipe.jsx';
import AutoTextarea         from '../parts/inputTextarea.jsx';
import {
    ShareIcon, AddIcon, CircleIcon, CircleCheckIcon,
    UnsyncedIcon, StarIcon, StarFilledIcon,
    DragIcon, ArchiveIcon, MoveIcon, EditIcon, FavoriteIcon, FavoriteFilledIcon,
    NotesIcon, TodoListIcon, SaveIcon, ICON_SIZE_SM,
} from '../utils/Icons.jsx';
import CardMenu             from '../parts/cardMenu.jsx';
import styles from './cardNote.module.css';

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
// (touch sends one too) stops the focus. NOT the double tap's word selection:
// that mousedown arrives after editing has begun — useDoubleTap suppresses it.
const _noFocus = (e) => e.preventDefault();

export function TodoItem({ item, index, dataAttr, dnd, canReorder, onToggle, onText, onRemove, onArchive, onBlockedArchive, onStar, onMove, onSlide, follow, focusId, clearFocus }) {
    const { t } = useT();
    const taRef = useRef(null);
    const [editing, setEditing] = useState(false);
    const editTap = useDoubleTap(e => _beginItemEdit(taRef.current, e, setEditing),
                                 { enabled: !editing });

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
            {/* Slide left removes the item; slide right archives it. An item
                archives only once complete — until then the right slide explains
                why (onBlockedArchive). A slide on a completed row carries every
                completed row with it: the touched row reports through onSlide,
                the rest wear it as `follow` (useSlideGroups in useSwipeRow.js).
                Off while the text is edited: a press held still there is
                placing the caret or selecting, and arming would claim it. */}
            <SwipeRow
                className={styles.todoRow}
                background="var(--surface2)"
                disabled={editing || !(onRemove || onArchive || onBlockedArchive)}
                onDelete={onRemove}
                onSwipeRight={onArchive}
                rightLabel="notes.archiving"
                rightIcon={<ArchiveIcon />}
                onBlockedSwipeRight={onArchive ? null : onBlockedArchive}
                onSlide={onSlide}
                follow={follow}
            >
                {/* btn-bare, not btn-icon: .btn's align-self:center would drop the
                    box to the middle of a wrapped item instead of its first line. */}
                <button className="btn-bare shrink-0" onClick={onToggle}
                        title={item.done ? t('notes.todo_mark_undone') : t('notes.todo_mark_done')}>
                    {item.done ? <CircleCheckIcon /> : <CircleIcon />}
                </button>
                <div className="card-flow-text clearfix">
                    {!item.text && <span className={styles.todoPlaceholder} aria-hidden="true">{t('notes.todo_placeholder')}</span>}
                    {/* Edit · move · star · drag, floated to the top-right so the editable text
                        below wraps around them (drag sits rightmost). These live OUTSIDE
                        the contentEditable: with no non-editable node inside the editable,
                        the caret model only ever sees the text, so new rows place the caret
                        correctly in Chrome/Samsung/Firefox. */}
                    {/* Editing: Save is the only icon (its mousedown keeps the
                        text focused, so the click ends the edit rather than the
                        blur unmounting the button first). The text is kept as
                        it is typed; Save is the way out. Otherwise: Edit ·
                        Move · star · drag. */}
                    {editing ? (
                    <span className="row-actions card-flow-actions">
                        <button
                            className="btn btn-icon"
                            onMouseDown={_noFocus}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => taRef.current?.blur()}
                            title={t('common.save')}
                        >
                            <SaveIcon />
                        </button>
                    </span>
                    ) : (
                    <span className="row-actions card-flow-actions">
                        <button
                            className="btn btn-icon"
                            onClick={() => _beginItemEdit(taRef.current, null, setEditing)}
                            onPointerDown={e => e.stopPropagation()}
                            title={t('common.edit')}
                        >
                            <EditIcon />
                        </button>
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
                    )}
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
            </SwipeRow>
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

export default function NoteCard({ card, index, isOwner, cardDnd, canReorderCards, reorderEnabled, onTitle, onBody, onAddItem, onMarkAllComplete, onItem, onRemoveItems, onArchiveItems, onBlockedArchiveItem, onReorderItems, onMoveItem, onShare, onDelete, onArchive, onItemStar, onBlockedDelete, favorites, onToggleFavorite, collapsed, onToggleCollapsed, focusId, clearFocus }) {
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
    const itemDataAttr   = `note-item-${card.entry_id.replace(/[^a-z0-9]/gi, '')}`;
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
    const mayDelete  = isOwner && !!onDelete;
    const canDelete  = mayDelete && (card.type !== 'todo' || todoItems.every(it => it.done));
    const canArchive = isOwner && !!onArchive && (card.type === 'text'
        || (todoItems.length > 0 && todoItems.every(it => it.done)));
    // A to-do card the owner can't delete (it still has incomplete items): let
    // the left swipe track and explain why via a toast instead of doing nothing.
    const blockedDelete = mayDelete && card.type === 'todo' && !canDelete;
    // Sliding a COMPLETED row acts on every completed row in the list: clearing
    // out what's finished is one intent, not the same gesture repeated N times.
    // Sliding an unfinished row still acts on that row alone.
    const doneItemIds  = todoItems.filter(it => it.done).map(it => it.item_id);
    const slideTargets = item => item.done ? doneItemIds : [item.item_id];
    // Whichever completed row is being slid leads; the others travel with it.
    const { groups: slideGroups, report: reportSlide } = useSlideGroups();

    // A freshly added card grabs focus: a text note focuses its body; a new
    // to-do card (no items yet) opens its title in rename mode so it can be named.
    useEffect(() => {
        if (focusId !== card.entry_id) return;
        if (card.type === 'text') _beginBodyEdit(bodyRef.current, null, setBodyEditing);
        else startEdit();
        clearFocus();
    }, [focusId]); // eslint-disable-line react-hooks/exhaustive-deps

    const shared  = card.shared_with != null;
    const synced  = !card.dirty;
    const isFavorite = !!favorites?.has(card.entry_id);
    // The pips' tooltip names them in words — the glyphs are aria-hidden.
    const pipLabel = [
        shared     && t(isOwner ? 'notes.sharing' : 'notes.shared_with_you'),
        isFavorite && t('notes.favorite'),
    ].filter(Boolean).join(' · ');

    // The ⋮ menu, in this order; each row exists only while its action does.
    const menuItems = [
        onTitle && { key: 'rename', run: startEdit,
            icon: <EditIcon />, label: t('notes.rename') },
        onToggleFavorite && { key: 'favorite', run: () => onToggleFavorite(card.entry_id),
            icon: isFavorite ? <FavoriteFilledIcon tone="accent-amber" /> : <FavoriteIcon />,
            label: t(isFavorite ? 'common.remove_favorite' : 'common.add_favorite') },
        card.type === 'todo' && todoItems.length > 0 && onMarkAllComplete && { key: 'all',
            run: () => setConfirmAllOpen(true),
            icon: <CircleCheckIcon />, label: t('notes.mark_all_complete') },
        isOwner && onShare && { key: 'share', run: onShare,
            icon: <ShareIcon tone={shared ? 'accent-amber' : undefined} />,
            label: t(shared ? 'notes.sharing' : 'notes.share') },
    ].filter(Boolean);

    // Recipients of a shared card just view it — no swipe. Attach the gesture
    // whenever either direction is enabled for this owned card.
    const swipeActive = canDelete || canArchive || blockedDelete;

    return (
        <div className={styles.cardSwipeWrap} data-note-card={index} style={cardDnd.getRowStyle(index)}>
            {/* Slide left deletes, slide right archives. Grabbed by the HEADER,
                moves the whole card — the rule every card with its own sliding
                rows follows (cardDevice.jsx). The body is for reading, and each
                to-do row slides on its own. */}
            <SwipeRow
                className={`card ${styles.noteCard}`}
                disabled={!swipeActive}
                handle="[data-note-handle]"
                onDelete={canDelete ? onDelete : null}
                onBlockedDelete={blockedDelete ? onBlockedDelete : null}
                onSwipeRight={canArchive ? onArchive : null}
                rightLabel="notes.archiving"
                rightIcon={<ArchiveIcon />}
            >
            {/* The whole header collapses the card — the chevron is the visible
                affordance, not the only target. cardActivate keeps the buttons,
                the drag handle and the rename editor on
                their own clicks. */}
            <div data-note-handle="" className={`card-header--sticky pointer row wrap ${styles.noteHeader}`}
                 onClick={cardActivate(editing ? null : onToggleCollapsed)}>
                {/* Standalone collapse chevron (ICON_SIZE) leads every header. */}
                <CollapseChevron open={!collapsed} onToggle={onToggleCollapsed} />
                {/* The card's KIND, readable collapsed — the same glyph the quick
                    capture menu and the New Note chooser use for each type. */}
                <span className="row-inline shrink-0"
                      title={t(card.type === 'todo' ? 'notes.type_todo' : 'notes.type_text')}>
                    {card.type === 'todo' ? <TodoListIcon size={ICON_SIZE_SM} /> : <NotesIcon size={ICON_SIZE_SM} />}
                </span>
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
                        {/* A to-do's silver count pill follows its name, as on every
                            other card with a count. */}
                        {card.type === 'todo' && (
                            <span className="count-badge">{todoItems.length}</span>
                        )}
                        {/* The card's STATE, never an action (those are in the ⋮
                            menu): shared then favourite, side by side after the
                            count pill — or the name, on a text note. */}
                        {pipLabel && (
                            <span className={`row-inline shrink-0 ${styles.notePips}`} title={pipLabel} aria-label={pipLabel} role="img">
                                {shared && (
                                    <span className="status-pip" aria-hidden="true">
                                        <ShareIcon size={ICON_SIZE_SM} tone={isOwner ? 'accent-amber' : 'accent'} />
                                    </span>
                                )}
                                {isFavorite && (
                                    <span className="status-pip" aria-hidden="true">
                                        <FavoriteFilledIcon size={ICON_SIZE_SM} tone="accent-amber" />
                                    </span>
                                )}
                            </span>
                        )}
                    </span>
                )}

                {/* Renaming: the name's own Save is the only thing beside it
                    (a floppy — this press keeps the name). Its mousedown keeps
                    the input focused, so the click commits rather than the
                    blur unmounting the button first. Enter still keeps it,
                    Escape still leaves it. */}
                {editing ? (
                <div className="row-actions">
                    <button className="btn btn-icon" title={t('common.save')}
                            onMouseDown={_noFocus} onClick={commitTitle}><SaveIcon /></button>
                </div>
                ) : (
                <div className="row-actions">
                    {card.type === 'todo' && onAddItem && (
                        <button className="btn btn-icon" title={t('fab.add_item')} onClick={onAddItem}><AddIcon /></button>
                    )}

                    {/* The card's actions. A handler left null (Home) takes its
                        row with it, and an empty menu takes the ⋮ with it. */}
                    {menuItems.length > 0 && (
                        <CardMenu>
                            {close => menuItems.map(m => (
                                <div key={m.key} className="drawer-item" onClick={() => { close(); m.run(); }}>
                                    {m.icon}{m.label}
                                </div>
                            ))}
                        </CardMenu>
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
                )}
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
                                onMove={onMoveItem ? () => onMoveItem(item) : null}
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
            </SwipeRow>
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
