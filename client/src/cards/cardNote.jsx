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
// A card-level handler left null takes its control with it — Home leaves
// onDelete, onArchive and onMoveItem null (no card slide, no move); its ⋮ menu
// is the Organizer page's.
//
// A text note's body is READ in the card and WRITTEN in its editor page
// (pageNoteEdit.jsx): one tap on the text opens it (onOpen). A to-do list is
// worked in the card itself.
//
// TodoItem is exported because the High Priority card draws the same rows,
// gathered from every list rather than from one.
//
// ★ A DUE DATE (user, 2026-12-09) is set from the calendar button that sits
//   beside Save while an item is edited — the row at rest keeps its two
//   icons. Once set, a line under the item says it ("Due Fri, Dec 12 ·
//   3:00 PM", "Overdue · …" once past and not done), and tapping that line
//   opens the same sheet (onDue). The item is then on the Calendar tab.
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { useDragReorder }   from '../hooks/useDragReorder.js';
import { cardActivate, isControlTarget } from '../utils/helpers.js';
import { itemDue }          from '../utils/dates.js';
import { houseNow }         from '../utils/display.js';
import { useUser }          from '../context/UserContext.js';
import { useT }             from '../context/I18nContext.jsx';
import { CollapseChevron }  from '../parts/cardCollapse.jsx';
import ModalConfirm         from '../parts/modalConfirm.jsx';
import SwipeRow             from '../parts/rowSwipe.jsx';
import {
    ShareIcon, AddIcon, DeleteIcon, CircleIcon, CircleCheckIcon,
    UnsyncedIcon, StarIcon, StarFilledIcon,
    ArchiveIcon, MoveIcon, EditIcon, FavoriteIcon, FavoriteFilledIcon,
    SaveIcon, DueIcon, ICON_SIZE_SM,
} from '../utils/Icons.jsx';
import CardMenu             from '../parts/cardMenu.jsx';
import styles from './cardNote.module.css';

// ── TodoItem ─────────────────────────────────────────────────────────────────
// One checklist row: checkbox + editable text, swipe-left to remove. Every row
// slides alone, a completed one too (user, 2027-01-01): "Archive completed" and
// "Delete completed" in the card's ⋮ menu are what clear them together.

// contentEditable text helpers. The editable holds ONLY the typed text — the
// icon cluster lives outside it (see below) so no non-editable node ever sits
// in the caret's path. These read/write the editable's text content.
const _ceText = el => (el ? el.innerText : '');
function _ceSetText(el, text) {
    if (!el) return;
    for (const n of [...el.childNodes]) if (n.nodeType === 3) n.remove();
    if (text) el.appendChild(document.createTextNode(text));
}

// ── Read until tapped ────────────────────────────────────────────────────────
// A to-do item is READ-ONLY until it is tapped (user, 2026-12-31; there is no
// Edit button), as a text note opens on a tap. Read-only until then because a
// thumb working the list must never drop a caret in: a scroll sends no tap, and
// SwipeRow eats the one a hold ends with. The editable state is switched on the
// DOM element itself, synchronously, before focus — iOS raises a keyboard only
// for a focus made inside the user's own gesture, and waiting for React's render
// would put it outside. React's prop then agrees on the next render.

// The caret place nearest a tap, or null when the tap was not on the text.
function _caretAt(el, x, y) {
    const P_ = document.caretPositionFromPoint?.(x, y);
    const range = P_ ? document.createRange() : document.caretRangeFromPoint?.(x, y) ?? null;
    if (P_) range.setStart(P_.offsetNode, P_.offset);
    if (!range || !el.contains(range.startContainer)) return null;
    range.collapse(true);
    return range;
}

// Begin editing a to-do item's contentEditable: caret where it was tapped
// (`tap`, a click event), else at the end of its text.
function _beginItemEdit(el, setEditing, tap = null) {
    if (!el) return;
    el.contentEditable = 'true';
    el.focus();
    let range = tap ? _caretAt(el, tap.clientX, tap.clientY) : null;
    if (!range) {
        range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
    }
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    setEditing(true);
}

// While read-only, a press must not focus the text: focus is what drops a
// blinking caret in, which looks exactly like editing. Stopping the mousedown
// (touch sends one too) stops the focus. Save presses use it too, so the text
// keeps focus until the click ends the edit.
const _noFocus = (e) => e.preventDefault();

export function TodoItem({ item, index, count = 0, dataAttr, dnd, canReorder, onToggle, onText, onRemove, onArchive, onBlockedArchive, onStar, onMove, onDue, focusId, clearFocus }) {
    const { t } = useT();
    const { settings } = useUser();
    const taRef = useRef(null);
    const [editing, setEditing] = useState(false);
    // Its due date in words, and whether that says Overdue.
    const due = itemDue(item, houseNow(settings), settings, t);

    // contentEditable is uncontrolled: the browser owns the typed text nodes so
    // the text can flow around the floated icons (a textarea can't wrap around a
    // float). Only sync DOM ← props when the field isn't being typed in, so
    // typing never loses the caret.
    useEffect(() => {
        const el = taRef.current;
        if (!el || (el.isContentEditable && document.activeElement === el)) return;
        if (_ceText(el) !== (item.text || '')) _ceSetText(el, item.text || '');
    }, [item.text]);

    // A freshly added item grabs focus so the user can type immediately. The
    // editable is empty (icons live outside it), so a plain focus lands the
    // caret at the text start in every browser — no caret juggling needed.
    useEffect(() => {
        if (focusId === item.item_id) {
            _beginItemEdit(taRef.current, setEditing);
            clearFocus();
        }
    }, [focusId]); // eslint-disable-line react-hooks/exhaustive-deps

    return (
        <div className={`${styles.todoRowWrap}${editing ? ` ${styles.todoEditing}` : ''}`} {...{ [`data-${dataAttr}`]: index }} data-item-id={item.item_id}
             style={dnd.getRowStyle(index)}>
            {/* Slide left removes the item; slide right archives it. An item
                archives only once complete — until then the right slide explains
                why (onBlockedArchive).
                Off while the text is edited: a press held still there is
                placing the caret or selecting, and arming would claim it.
                The same hold, then up or down, moves the item in its list
                (`reorder`). */}
            <SwipeRow
                className={styles.todoRow}
                background="var(--surface2)"
                disabled={editing || !(onRemove || onArchive || onBlockedArchive)}
                holdOnControls
                onDelete={onRemove}
                onSwipeRight={onArchive}
                rightLabel="notes.archiving"
                rightIcon={<ArchiveIcon />}
                onBlockedSwipeRight={onArchive ? null : onBlockedArchive}
                reorder={canReorder ? dnd.reorderFor(index, count) : null}
                // A tap anywhere on the row but its buttons edits the text.
                onClick={editing ? undefined : cardActivate(e => _beginItemEdit(taRef.current, setEditing, e))}
                // While editing, a press on the row's own empty space must not
                // end the edit — the tap would only start it again.
                onMouseDown={editing ? e => {
                    if (!isControlTarget(e) && !taRef.current?.contains(e.target)) e.preventDefault();
                } : undefined}
            >
                {/* btn-bare, not btn-icon: .btn's align-self:center would drop the
                    box to the middle of a wrapped item instead of its first line. */}
                <button className={`btn-bare shrink-0 ${styles.todoCheck}`} onClick={onToggle}
                        title={item.done ? t('notes.todo_mark_undone') : t('notes.todo_mark_done')}>
                    {item.done ? <CircleCheckIcon /> : <CircleIcon />}
                </button>
                <div className="card-flow-text clearfix">
                    {!item.text && <span className={styles.todoPlaceholder} aria-hidden="true">{t('notes.todo_placeholder')}</span>}
                    {/* Move · star, floated to the top-right so the editable text
                        below wraps around them. These live OUTSIDE
                        the contentEditable: with no non-editable node inside the editable,
                        the caret model only ever sees the text, so new rows place the caret
                        correctly in Chrome/Samsung/Firefox. */}
                    {/* Editing: Save is the only icon (its mousedown keeps the
                        text focused, so the click ends the edit rather than the
                        blur unmounting the button first). The text is kept as
                        it is typed; Save is the way out. Otherwise:
                        Move · star. */}
                    {editing ? (
                    <span className="row-actions card-flow-actions">
                        {/* The due date, set from here (see the file header):
                            ends the edit as Save does, then opens its sheet. */}
                        {onDue && (
                            <button
                                className="btn btn-icon"
                                onMouseDown={_noFocus}
                                onClick={() => { taRef.current?.blur(); onDue(); }}
                                title={t('notes.due')}
                            >
                                <DueIcon />
                            </button>
                        )}
                        <button
                            className="btn btn-icon"
                            onMouseDown={_noFocus}
                            onClick={() => taRef.current?.blur()}
                            title={t('common.save')}
                        >
                            <SaveIcon />
                        </button>
                    </span>
                    ) : (
                    <span className="row-actions card-flow-actions">
                        {onMove && (
                            <button
                                className="btn btn-icon"
                                onClick={onMove}
                                title={t('notes.move')}
                            >
                                <MoveIcon />
                            </button>
                        )}
                        {onStar && (
                            <button
                                className="btn btn-icon"
                                onClick={onStar}
                                title={item.high_priority ? t('notes.remove_priority') : t('notes.mark_priority')}
                            >
                                {item.high_priority ? <StarFilledIcon tone="accent-amber" /> : <StarIcon tone="muted" />}
                            </button>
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
                        // From a keyboard: Tab reaches the text, Enter edits it.
                        tabIndex={0}
                        onKeyDown={editing ? undefined : e => {
                            if (e.key !== 'Enter') return;
                            e.preventDefault();
                            _beginItemEdit(taRef.current, setEditing);
                        }}
                        onMouseDown={editing ? undefined : _noFocus}
                        onBlur={() => setEditing(false)}
                        onInput={e => onText(_ceText(e.currentTarget))}
                    />
                </div>
            </SwipeRow>
            {due && (
                <div className={`${styles.itemLine} ${due.overdue ? 'text-attention' : 'dim'}${onDue ? ' pointer' : ''}`}
                     onClick={onDue ?? undefined}>
                    {due.text}
                </div>
            )}
            {item.conflict ? (
                <div className={`${styles.itemLine} text-attention`}>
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

export default function NoteCard({ card, index, isOwner, cardDnd, canReorderCards, cardCount = 0, reorderEnabled, onTitle, onOpen, onAddItem, onMarkAllComplete, onItem, onToggleItem, onDeleteItems, onArchiveItems, onBlockedArchiveItem, onReorderItems, onMoveItem, onItemDue, onShare, onDelete, onArchive, onItemStar, onBlockedDelete, favorites, onToggleFavorite, collapsed, onToggleCollapsed, focusId, clearFocus }) {
    const { t } = useT();
    const [editing,   setEditing]   = useState(false);
    const [titleDraft, setTitleDraft] = useState(card.title);
    // The ⋮ menu action being asked about (CONFIRMS below), or null.
    const [confirming, setConfirming] = useState(null);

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
    // list as a unit.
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
    // What "Archive completed" and "Delete completed" in the ⋮ menu act on: the
    // completed rows the card shows (none while a filter hides them, and then
    // no menu rows either).
    const doneItemIds = todoItems.filter(it => it.done).map(it => it.item_id);
    const doneCount   = doneItemIds.length;
    // The menu actions that reach more than one item each ask first (user,
    // 2027-01-01).
    const CONFIRMS = {
        all: { title: t('notes.mark_all_complete'), body: t('notes.mark_all_complete_confirm'),
            danger: false, run: onMarkAllComplete },
        archive_done: { title: t('notes.archive_completed'), confirmLabel: t('common.archive'),
            body: doneCount === 1 ? t('notes.archive_completed_one') : t('notes.archive_completed_confirm', { n: doneCount }),
            danger: false, run: () => onArchiveItems(doneItemIds) },
        delete_done: { title: t('notes.delete_completed'), confirmLabel: t('common.delete'),
            body: doneCount === 1 ? t('notes.delete_completed_one') : t('notes.delete_completed_confirm', { n: doneCount }),
            danger: true, run: () => onDeleteItems(doneItemIds) },
    };
    const Confirm_ = CONFIRMS[confirming];

    // A freshly added to-do card (no items yet) opens its title in rename mode so
    // it can be named. A new text note opens its editor page instead (the page
    // that adds it does that), so it never asks here.
    useEffect(() => {
        if (focusId !== card.entry_id) return;
        if (card.type === 'todo') startEdit();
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
            run: () => setConfirming('all'),
            icon: <CircleCheckIcon />, label: t('notes.mark_all_complete') },
        doneCount > 0 && onArchiveItems && { key: 'archive_done',
            run: () => setConfirming('archive_done'),
            icon: <ArchiveIcon />, label: t('notes.archive_completed') },
        doneCount > 0 && onDeleteItems && { key: 'delete_done',
            run: () => setConfirming('delete_done'),
            icon: <DeleteIcon />, label: t('notes.delete_completed') },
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
                to-do row slides on its own. The same hold, then up or down,
                moves the card among the others (`reorder`), which a card that
                cannot slide still does — on Home, or one shared with you. */}
            <SwipeRow
                className={`card ${styles.noteCard}`}
                disabled={!(swipeActive || canReorderCards) || editing}
                handle="[data-note-handle]"
                holdOnControls
                onDelete={canDelete ? onDelete : null}
                onBlockedDelete={blockedDelete ? onBlockedDelete : null}
                onSwipeRight={canArchive ? onArchive : null}
                rightLabel="notes.archiving"
                rightIcon={<ArchiveIcon />}
                reorder={canReorderCards ? cardDnd.reorderFor(index, cardCount) : null}
            >
            {/* The whole header collapses the card — the chevron is the visible
                affordance, not the only target. cardActivate keeps the buttons
                and the rename editor on their own clicks. */}
            <div data-note-handle="" className={`card-header--sticky pointer row wrap ${styles.noteHeader}`}
                 onClick={cardActivate(editing ? null : onToggleCollapsed)}>
                {/* Standalone collapse chevron (ICON_SIZE) leads every header. */}
                <CollapseChevron open={!collapsed} onToggle={onToggleCollapsed} />
                {/* No type glyph (user, 2026-12-14): To-Dos and Notes are
                    separate tabs, so a card's kind is said by where it sits —
                    and on Home a to-do still carries its count pill. */}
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
                </div>
                )}
            </div>

            {!collapsed && (
            <div className="card-body">
                {card.type === 'text' ? (
                    // Read here, written in the editor: a single tap opens it
                    // (pageNoteEdit.jsx). Without onOpen it is only read.
                    <div className={`${styles.noteBody}${onOpen ? ' pointer' : ''}${card.body ? '' : ' dim'}`}
                         onClick={onOpen ?? undefined}>
                        {card.body || t('fab.body_placeholder')}
                    </div>
                ) : (
                    <div className="field">
                        {(card.items || []).map((item, i) => (
                            <TodoItem
                                key={item.item_id}
                                item={item}
                                index={i}
                                count={card.items.length}
                                dataAttr={itemDataAttr}
                                dnd={itemDnd}
                                canReorder={canReorderItems}
                                onToggle={() => onToggleItem(item)}
                                onText={text => onItem(item.item_id, { text })}
                                onRemove={() => onDeleteItems([item.item_id])}
                                onArchive={item.done ? () => onArchiveItems([item.item_id]) : null}
                                onBlockedArchive={onBlockedArchiveItem}
                                onStar={() => onItemStar(item.item_id)}
                                onMove={onMoveItem ? () => onMoveItem(item) : null}
                                onDue={onItemDue ? () => onItemDue(item) : null}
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
                open={Confirm_ != null}
                title={Confirm_?.title}
                body={Confirm_?.body}
                confirmLabel={Confirm_?.confirmLabel}
                danger={Confirm_?.danger}
                onConfirm={() => { Confirm_.run(); setConfirming(null); }}
                onCancel={() => setConfirming(null)}
            />
        </div>
    );
}
