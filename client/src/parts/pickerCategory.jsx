// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pickerCategory.jsx — a reminder's Category row and its pick list
// ============================================================================
// Laid out like Show on Coming Up (pickerNotice.jsx). Nothing is kept here: the
// pick goes to `onChange` and the reminder sheet keeps it on Save — except a
// NEW category, which is made at once and then picked.
// ============================================================================

import { useState } from 'react';
import { useT }          from '../context/I18nContext.jsx';
import { useOrganizer }  from '../context/OrganizerContext.jsx';
import { categoryName, sortCategories } from '../utils/dates.js';
import CategoryMark, { CategoryDot } from './markCategory.jsx';
import CategorySheet     from './sheetCategory.jsx';
import Sheet, { newItemOption } from './sheet.jsx';

const NEW_CATEGORY = '__new_category__';

/**
 * @param {string|null} props.value               the category's cid
 * @param {Function}    props.onChange(category_cid|null)
 */
export default function CategoryPicker({ value, onChange }) {
    const { t } = useT();
    const { categories } = useOrganizer();
    const [open,   setOpen]   = useState(false);
    const [adding, setAdding] = useState(false);
    const own    = sortCategories(categories.filter(C_ => !C_.kind), t);
    const chosen = own.find(C_ => C_.category_cid === value) ?? null;
    return (
        <>
            <div className="row pointer" onClick={() => setOpen(true)}>
                <span className="dim font-sm">{t('dates.category')}</span>
                <span className="row gap-sm ml-auto">
                    <span className="dim font-sm">
                        {chosen ? <CategoryMark category={chosen} /> : t('dates.cat_none')}
                    </span>
                    <span className="dim">›</span>
                </span>
            </div>
            <Sheet open={open} title={t('dates.category')}
                   options={[
                       ...newItemOption(NEW_CATEGORY, t('noun.category')),
                       { value: null, label: t('dates.cat_none') },
                       ...own.map(C_ => ({ value: C_.category_cid, label: categoryName(C_, t),
                                           icon: <CategoryDot color={C_.color} /> })),
                   ]}
                   value={chosen?.category_cid ?? null}
                   onSelect={v => {
                       if (v === NEW_CATEGORY) { setOpen(false); setAdding(true); }
                       else onChange(v);
                   }}
                   onClose={() => setOpen(false)} />
            <CategorySheet open={adding} onSaved={onChange} onClose={() => setAdding(false)} />
        </>
    );
}
