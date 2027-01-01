// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// markCategory.jsx — a category's colour, and its name
// ============================================================================
// The dot that ties a reminder's row, the key under the month and the pickers
// to the bar the category fills. ★ The colour is never the only way to tell one
// category from another: its name is beside the dot, or, on a Calendar row
// (rowDate.jsx, user 2027-01-01), is the dot's tooltip (`name`).
// ============================================================================

import { useT }         from '../context/I18nContext.jsx';
import { categoryName } from '../utils/dates.js';

export function CategoryDot({ color, name }) {
    const label = name ? { role: 'img', title: name, 'aria-label': name } : { 'aria-hidden': true };
    return <span className="category-dot" data-category={color} {...label} />;
}

export default function CategoryMark({ category }) {
    const { t } = useT();
    return (
        <span className="row-inline items-center gap-xs">
            <CategoryDot color={category.color} />
            <span>{categoryName(category, t)}</span>
        </span>
    );
}
