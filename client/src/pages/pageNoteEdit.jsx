// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageNoteEdit.jsx — the text note editor
// ============================================================================
// A text note, full page. Opened by a single tap on a note card's text, from
// the Organizer page or Home, and straight away for a note just created. Its
// own layout rather than the card drawn large, so it can grow features the
// card does not have. To-do lists have no editor page; they are worked in
// their card.
//
// ★ SAVED AS YOU GO — no header Save (Save rules). Every keystroke is the same
//   OrganizerContext patch the card used to make, so it is kept on this phone
//   at once, syncs when it can, and meets a shared note's other editor the way
//   it always has. A draft would hide their changes until Save, then clash.
//
// The ⋮ menu: Rename · Favorite · Share (owner only) — and it is the only
// menu here: the app's hamburger is left off (user, 2026-11-29). Archive and
// delete stay the card's slides. Renaming swaps the header's name for its
// input, with Save the only icon beside it — the card header's rule.
//
// A note that stops being here while it is open (deleted, archived, unshared
// — on this phone or by sync) returns to where it was opened from, with a
// toast, rather than leaving an editor of nothing.
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import Page               from '../parts/page.jsx';
import CardMenu           from '../parts/cardMenu.jsx';
import AutoTextarea       from '../parts/inputTextarea.jsx';
import SheetNoteShare     from '../parts/sheetNoteShare.jsx';
import { useOrganizer }   from '../context/OrganizerContext.jsx';
import { useT }           from '../context/I18nContext.jsx';
import {
    NotesIcon, EditIcon, ShareIcon, SaveIcon, FavoriteIcon, FavoriteFilledIcon, ICON_SIZE_SM,
} from '../utils/Icons.jsx';

// Keep the input focused through the Save press, so the click commits the name
// rather than the blur unmounting the button first.
const _noFocus = (e) => e.preventDefault();

export default function NoteEditPage({ open, entry_id, focus = false, onClose, showToast, favorites, onToggleFavorite }) {
    const { t } = useT();
    const organizer = useOrganizer();
    const card = organizer.visible.find(c => c.entry_id === entry_id) ?? null;

    const [renaming,   setRenaming]   = useState(false);
    const [titleDraft, setTitleDraft] = useState('');
    const [sharing,    setSharing]    = useState(false);
    const bodyRef = useRef(null);

    // A note just created opens ready to type.
    useEffect(() => {
        if (open && focus) bodyRef.current?.focus();
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    // Gone while open: say so once, and go back.
    const goneRef = useRef(false);
    useEffect(() => {
        // Not before the device store is read and the person is known: until
        // then every note is "not in the list".
        if (!open || card || goneRef.current || !organizer.hydrated || !organizer.user_id) return;
        goneRef.current = true;
        showToast?.(t('notes.gone'));
        onClose();
    }, [open, card, organizer.hydrated, organizer.user_id]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!card) return null;

    const isOwner    = card.owner_user_id === organizer.user_id;
    const shared     = card.shared_with != null;
    const isFavorite = !!favorites?.has(card.entry_id);

    function startRename() {
        setTitleDraft(card.title || '');
        setRenaming(true);
    }
    function commitRename() {
        const trimmed = titleDraft.trim();
        if (trimmed && trimmed !== card.title) organizer.patchEntry(card.entry_id, { title: trimmed });
        setRenaming(false);
    }

    // In this order; each row exists only while its action does.
    const menuItems = [
        { key: 'rename', run: startRename, icon: <EditIcon />, label: t('notes.rename') },
        onToggleFavorite && { key: 'favorite', run: () => onToggleFavorite(card.entry_id),
            icon: isFavorite ? <FavoriteFilledIcon tone="accent-amber" /> : <FavoriteIcon />,
            label: t(isFavorite ? 'common.remove_favorite' : 'common.add_favorite') },
        isOwner && { key: 'share', run: () => setSharing(true),
            icon: <ShareIcon tone={shared ? 'accent-amber' : undefined} />,
            label: t(shared ? 'notes.sharing' : 'notes.share') },
    ].filter(Boolean);

    const title = renaming ? (
        <input
            className="row-name-input flex-1 mt-0"
            autoFocus
            value={titleDraft}
            onChange={e => setTitleDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={e => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setRenaming(false);
            }}
        />
    ) : (card.title || t('notes.untitled'));

    const actions = renaming ? (
        <button className="btn btn-icon" title={t('common.save')}
                onMouseDown={_noFocus} onClick={commitRename}><SaveIcon /></button>
    ) : (
        <CardMenu>
            {close => menuItems.map(m => (
                <div key={m.key} className="drawer-item" onClick={() => { close(); m.run(); }}>
                    {m.icon}{m.label}
                </div>
            ))}
        </CardMenu>
    );

    return (
        <Page open={open} title={title} titleIcon={<NotesIcon size={ICON_SIZE_SM} />} onClose={onClose} actions={actions} menu={false}>
            <main className="card-grid">
                <div className="editor-content">
                    <AutoTextarea
                        ref={bodyRef}
                        minRows={12}
                        value={card.body || ''}
                        placeholder={t('fab.body_placeholder')}
                        // No field box: the page IS the note, so the text sits
                        // on it directly (user, 2026-11-29). .editable-text is
                        // the borderless text the to-do rows already use.
                        className="editable-text"
                        onChange={e => organizer.patchEntry(card.entry_id, { body: e.target.value })}
                    />
                </div>
            </main>
            <SheetNoteShare card={sharing ? card : null} onClose={() => setSharing(false)} />
        </Page>
    );
}
