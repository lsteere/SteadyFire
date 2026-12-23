// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetCategories.jsx — every category, to change one or add one
// ============================================================================
// Opened from the tag in the Organizer's header. Tapping one opens it over this
// sheet (sheetCategory.jsx), so this one stays open underneath: it is dismissed
// by `onCancel`, and a pick's own onClose does nothing (sheet.jsx calls it after
// every pick).
// ============================================================================

import { useState } from 'react';
import { useT }          from '../context/I18nContext.jsx';
import { useOrganizer }  from '../context/OrganizerContext.jsx';
import { categoryName, sortCategories } from '../utils/dates.js';
import { CategoryDot }   from './markCategory.jsx';
import CategorySheet     from './sheetCategory.jsx';
import Sheet, { newItemOption } from './sheet.jsx';

const NEW_CATEGORY = '__new_category__';

export default function CategoriesSheet({ open, showToast, onClose }) {
    const { t } = useT();
    const { categories, create } = useOrganizer();
    // { category } while one is open over this sheet; category null = a new one.
    const [editing, setEditing] = useState(null);
    const row = C_ => ({ value: C_.category_cid, label: categoryName(C_, t), icon: <CategoryDot color={C_.color} /> });
    const sorted = sortCategories(categories, t);
    const own    = sorted.filter(C_ => !C_.kind);
    return (
        <>
        <Sheet open={open} title={t('dates.categories')}
               options={[
                   ...newItemOption(NEW_CATEGORY, t('noun.category'), create),
                   ...own.map(row),
                   { header: true, label: t('dates.cat_always') },
                   ...sorted.filter(C_ => C_.kind).map(row),
               ]}
               onSelect={v => setEditing({ category: categories.find(C_ => C_.category_cid === v) ?? null })}
               onClose={() => {}}
               onCancel={onClose} />
        <CategorySheet open={editing != null} category={editing?.category} showToast={showToast}
                       onDelete={() => { setEditing(null); onClose(); }}
                       onClose={() => setEditing(null)} />
        </>
    );
}
