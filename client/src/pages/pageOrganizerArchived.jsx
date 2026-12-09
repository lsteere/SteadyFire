// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageOrganizerArchived.jsx
// ============================================================================
// The Organizer's archive, as a page of its own (user, 2026-11-23) — it was a
// tab beside the others, but it is somewhere you go now and then, not a peer
// of them. Each tab opens it from "Archived ›" on its toolbar line, for its
// own kind (To-Dos and Notes are two tabs since 2026-12-09):
//   kind 'todo'  — archived to-do lists, and archived to-do items
//   kind 'text'  — archived notes
//   kind 'dates' — archived reminders (the Calendar tab)
// A page rather than a view, so the phone's Back returns to the tab it was
// opened from instead of closing the Organizer.
//
// The archive lives on the server (pulled fresh each time the page opens), a
// page at a time — this person's newest of this kind; "Show more" fetches the
// next page of whichever source has more (archived entries 50 at a time,
// archived to-do items 100). Deletes and restores commit directly, no confirm
// — the slide's cancel window (SwipeRow) already gives a recovery chance.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS }       from '../../../shared/Shared.js';
import { fetchArchived }  from '../utils/organizer.js';
import Page               from '../parts/page.jsx';
import Sheet              from '../parts/sheet.jsx';
import { useOrganizer }   from '../context/OrganizerContext.jsx';
import { ArchivedCard, ArchivedItemCard } from '../cards/cardArchived.jsx';
import { SortIcon }       from '../utils/Icons.jsx';
import { useT }           from '../context/I18nContext.jsx';

// Page sizes, the server's defaults.
const _CARDS_PAGE = 50;
const _ITEMS_PAGE = 100;

// `more` appended to `have`, without repeats. A page is fetched from where the
// list now ends, and an entry restored a moment ago is still archived on the
// server until the next sync, so the next page can repeat one already here.
function _append(have, more, idOf) {
    const seen = new Set(have.map(idOf));
    return [...have, ...more.filter(X_ => !seen.has(idOf(X_)))];
}

// Merge archived whole-cards and archived to-do items into one list, tagged by
// kind, and order it by the chosen key: 'date' → most-recently-archived first
// (the default); 'name' → by card title (item cards use their source card's
// title). Cards and items interleave so the sort applies across both.
function _sorted(cards, items, sortBy) {
    const entries = [
        ...cards.map(card => ({ kind: 'card', card })),
        ...items.map(item => ({ kind: 'item', item })),
    ];
    const nameOf = e => (e.kind === 'card' ? e.card.title : e.item.entry_title) || '';
    const dateOf = e => (e.kind === 'card' ? e.card.archived_at : e.item.archived_at) || 0;
    return entries.sort((a, b) => sortBy === 'name'
        ? nameOf(a).localeCompare(nameOf(b))
        : dateOf(b) - dateOf(a));
}

// Each kind's page title and empty-page hint.
const _WORDS = {
    todo:  { title: 'notes.archived_todos_title', hint: 'notes.nothing_archived_hint' },
    text:  { title: 'notes.archived_title',       hint: 'notes.nothing_archived_hint_text' },
    dates: { title: 'dates.archived_title',       hint: 'dates.nothing_archived_hint' },
};

export default function OrganizerArchivedPage({ open, send, connected, user, kind, onClose, showToast }) {
    const { t, tError } = useT();
    const user_id   = user?.user_id;
    const organizer = useOrganizer();
    const words     = _WORDS[kind] ?? _WORDS.todo;

    const [cards,   setCards]   = useState([]);
    const [items,   setItems]   = useState([]);
    const [loading, setLoading] = useState(false);
    const [failed,  setFailed]  = useState(false);
    // Is there another page of either? A full page says there may be.
    const [cardsMore, setCardsMore] = useState(false);
    const [itemsMore, setItemsMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    // 'date' (newest archived first, the default) | 'name'.
    const [sortBy,   setSortBy]   = useState('date');
    const [sortOpen, setSortOpen] = useState(false);

    async function load() {
        if (!connected || !user_id) { setFailed(true); return; }
        setLoading(true);
        setFailed(false);
        try {
            // Send pending changes first: an entry archived a moment ago is
            // still only on this phone until the next sync, and would be
            // missing from the archive the server returns.
            await organizer.sync();
            const [found, foundItems] = await Promise.all([_cardsFrom(0), _itemsFrom(0)]);
            setCards(found);
            setItems(foundItems);
        } catch  { setFailed(true); }
        finally  { setLoading(false); }
    }

    // One page of each source from `offset`, noting whether a further page may
    // follow. The server picks the kind, so a page is this person's newest of
    // it. Archived to-do items are the To-Dos tab's alone.
    async function _cardsFrom(offset) {
        const page = await fetchArchived(send, user_id, { kind, limit: _CARDS_PAGE, offset });
        setCardsMore(page.length === _CARDS_PAGE);
        return page;
    }
    async function _itemsFrom(offset) {
        if (kind !== 'todo') { setItemsMore(false); return []; }
        const r = await send(COMMANDS.ORGANIZER_GET_ARCHIVED_ITEMS, { user_id, limit: _ITEMS_PAGE, offset });
        const page = r?.items || [];
        setItemsMore(page.length === _ITEMS_PAGE);
        return page;
    }

    // The next page of whichever source has more, from where its list ends now
    // (a delete or restore here also left the server's list, so the count
    // still lines up).
    async function showMore() {
        setLoadingMore(true);
        try {
            const [moreCards, moreItems] = await Promise.all([
                cardsMore ? _cardsFrom(cards.length) : [],
                itemsMore ? _itemsFrom(items.length) : [],
            ]);
            setCards(prev => _append(prev, moreCards, C_ => C_.entry_id));
            setItems(prev => _append(prev, moreItems, I_ => I_.item_id));
        } catch (err) {
            showToast?.(tError(err));
        } finally {
            setLoadingMore(false);
        }
    }

    useEffect(() => {
        if (open) load();
    }, [open, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    function unarchive(card) {
        organizer.restoreEntry(card);
        setCards(prev => prev.filter(c => c.entry_id !== card.entry_id));
    }

    async function unarchiveItem(item) {
        try {
            await send(COMMANDS.ORGANIZER_UNARCHIVE_ITEM, { item_id: item.item_id });
            setItems(prev => prev.filter(i => i.item_id !== item.item_id));
            organizer.sync();   // pull it back into its active card
        } catch { /* ignore */ }
    }

    // Delete from the archive, for good. The server does it: archived cards and
    // items sit outside the sync window.
    async function deleteCard(card) {
        try {
            await send(COMMANDS.ORGANIZER_DELETE_ARCHIVED, { entry_id: card.entry_id });
            setCards(prev => prev.filter(c => c.entry_id !== card.entry_id));
        } catch (err) {
            showToast?.(tError(err));
        }
    }
    async function deleteItem(item) {
        try {
            await send(COMMANDS.ORGANIZER_DELETE_ARCHIVED_ITEM, { item_id: item.item_id });
            setItems(prev => prev.filter(i => i.item_id !== item.item_id));
        } catch (err) {
            showToast?.(tError(err));
        }
    }

    return (
        <Page open={open} title={t(words.title)} onClose={onClose}>
            <main className="card-grid">
                {loading ? (
                    <div className="empty-state"><p>{t('notes.loading_archive')}</p></div>
                ) : failed ? (
                    <div className="empty-state">
                        <h2>{t('notes.archive_unavailable')}</h2>
                        <p>{t('notes.archive_unavailable_hint')}</p>
                    </div>
                ) : (cards.length === 0 && items.length === 0) ? (
                    <div className="empty-state">
                        <h2>{t('notes.nothing_archived')}</h2>
                        <p>{t(words.hint)}</p>
                    </div>
                ) : (<>
                    <div className="grid-toolbar">
                        <div className="row-actions ml-auto">
                            <button className="drawer-toggle" onClick={() => setSortOpen(true)} title={t('notes.sort')}>
                                <SortIcon />{` = ${t(`notes.sort_${sortBy === 'name' ? 'card_name' : 'archive_date'}`)}`}
                            </button>
                        </div>
                    </div>
                    {_sorted(cards, items, sortBy).map(E_ => (
                        E_.kind === 'card'
                            ? <ArchivedCard key={`c-${E_.card.entry_id}`} card={E_.card}
                                  onUnarchive={() => unarchive(E_.card)}
                                  // Owner only, as a live card's delete is.
                                  onDelete={E_.card.owner_user_id === user_id ? () => deleteCard(E_.card) : null}
                                  onBlockedDelete={() => showToast?.(t('notes.archive_delete_owner_only'))} />
                            : <ArchivedItemCard key={`i-${E_.item.item_id}`} item={E_.item}
                                  onUnarchive={() => unarchiveItem(E_.item)}
                                  onDelete={() => deleteItem(E_.item)} />
                    ))}
                    {(cardsMore || itemsMore) && (
                        <div className="grid-toolbar">
                            <button type="button" className="btn btn-secondary mx-auto"
                                    onClick={showMore} disabled={loadingMore}>
                                {loadingMore ? t('common.loading') : t('notes.show_more')}
                            </button>
                        </div>
                    )}
                </>)}
            </main>
            <Sheet
                open={sortOpen}
                title={t('notes.sort_by')}
                options={[
                    { value: 'name', label: t('notes.sort_card_name') },
                    { value: 'date', label: t('notes.sort_archive_date') },
                ]}
                value={sortBy}
                onSelect={opt => { setSortBy(opt); setSortOpen(false); }}
                onClose={() => setSortOpen(false)}
            />
        </Page>
    );
}
