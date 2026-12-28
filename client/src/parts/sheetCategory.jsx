// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetCategory.jsx — add or change one category
// ============================================================================
// A name and one of the colours offered (shared/Categories.js), each colour
// with its own name beside it. Header ✕ and Save: nothing is kept until Save.
// Opened from the Categories sheet and from "New category…" in a reminder's
// Category picker. The three that are always there — holidays, special dates,
// to-dos — change colour only.
//
// ★ The colour is each person's own (user, 2026-12-27); a new one's is where
//   everyone starts. The line under the colours says which part is whose.
// ★ One list for the whole server, so this needs a connection, and deleting one
//   says how many reminders are in it: they stay, in no category.
// ★ A sheet draws above a dialog, so Delete's question would open behind this
//   one. `onDelete` closes every sheet first; this part stays mounted to ask.
// ============================================================================

import { useState, useEffect } from 'react';
import { useT }         from '../context/I18nContext.jsx';
import { useOrganizer } from '../context/OrganizerContext.jsx';
import { COMMANDS }     from '../../../shared/Shared.js';
import { CATEGORY_COLORS, MAX_CATEGORY_NAME } from '../../../shared/Categories.js';
import { categoryName } from '../utils/dates.js';
import { CategoryDot }  from './markCategory.jsx';
import { useDeleteConfirm } from './editorFooter.jsx';
import Sheet from './sheet.jsx';
import { CancelIcon, SaveIcon } from '../utils/Icons.jsx';

/**
 * @param {boolean}  props.open
 * @param {object}   [props.category]      the one being changed; absent = a new one
 * @param {Function} [props.onSaved(category_cid)]
 * @param {Function} [props.onDelete]      Delete pressed: close the sheets over the page
 * @param {Function} [props.showToast]     says why a delete was refused
 * @param {Function} props.onClose
 */
export default function CategorySheet({ open, category, onSaved, onDelete, showToast, onClose }) {
    const { t, tError } = useT();
    const { send, categories, saveCategory } = useOrganizer();
    const [name,  setName]  = useState('');
    const [color, setColor] = useState(CATEGORY_COLORS[0]);
    const [error, setError] = useState(null);
    const [busy,  setBusy]  = useState(false);
    // A new one starts on the first colour none of yours is using yet.
    useEffect(() => {
        if (!open) return;
        const used = new Set(categories.map(C_ => C_.color));
        setName(category?.name ?? '');
        setColor(category?.color ?? CATEGORY_COLORS.find(c => !used.has(c)) ?? CATEGORY_COLORS[0]);
        setError(null);
    }, [open, category?.category_cid]); // eslint-disable-line react-hooks/exhaustive-deps

    const fixed = !!category?.kind;
    const ready = fixed || name.trim() !== '';
    const dirty = !category || color !== category.color || (!fixed && name.trim() !== category.name);

    async function save() {
        setBusy(true);
        try {
            const category_cid = await saveCategory({ category_cid: category?.category_cid, name: name.trim(), color });
            onSaved?.(category_cid);
            onClose();
        } catch (err) {
            setError(tError(err));
        } finally {
            setBusy(false);
        }
    }

    const { requestDelete, confirmModal } = useDeleteConfirm({
        send,
        resolve:       C_ => ({ command: COMMANDS.ORGANIZER_DELETE_CATEGORY, idParams: { category_cid: C_.category_cid } }),
        title:         t('dates.cat_delete'),
        renderImpacts: r => (r?.reminders > 0
            ? <p>{r.reminders === 1 ? t('dates.cat_used_one') : t('dates.cat_used', { n: r.reminders })}</p> : null),
        onError:       showToast,
    });

    return (
        <>
        <Sheet open={open} onClose={onClose} showCancel={false}
               title={category ? categoryName(category, t) : t('dates.cat_new')}
               headerActions={<>
                   <button className="btn btn-icon" title={t('common.cancel')} onClick={onClose}><CancelIcon /></button>
                   <button className="btn btn-icon" title={t('common.save')} onClick={save}
                           disabled={!ready || !dirty || busy}><SaveIcon /></button>
               </>}>
            <div className="col gap-md pt-sm px-lg pb-md">
                {!fixed && (
                    <input type="text" value={name} maxLength={MAX_CATEGORY_NAME} autoFocus={!category}
                           placeholder={t('dates.cat_name')} onChange={e => setName(e.target.value)} />
                )}
                <div className="category-choices" role="radiogroup" aria-label={t('dates.cat_color')}>
                    {CATEGORY_COLORS.map(c => (
                        <button key={c} type="button" role="radio" aria-checked={c === color}
                                className="category-choice" data-category={c} onClick={() => setColor(c)}>
                            {c === color ? '✓ ' : ''}{t(`dates.color_${c}`)}
                        </button>
                    ))}
                </div>
                <span className="dim font-sm">{t(!category ? 'dates.cat_new_hint' : fixed ? 'dates.cat_fixed_hint' : 'dates.cat_edit_hint')}</span>
                {error && <p className="status-error">{error}</p>}
                {category && !fixed && onDelete && (
                    <button type="button" className="btn" onClick={() => { requestDelete(category); onDelete(); }}>
                        {t('dates.cat_delete')}
                    </button>
                )}
            </div>
        </Sheet>
        {confirmModal}
        </>
    );
}
