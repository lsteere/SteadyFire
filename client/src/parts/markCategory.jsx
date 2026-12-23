// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// markCategory.jsx — a category's colour, always beside its name
// ============================================================================
// The dot that ties a reminder's row, the key under the month and the pickers
// to the bar the category fills. ★ Never drawn alone: the colour is not the
// only way to tell one category from another, its name is.
// ============================================================================

import { useT }         from '../context/I18nContext.jsx';
import { categoryName } from '../utils/dates.js';

export function CategoryDot({ color }) {
    return <span className="category-dot" data-category={color} aria-hidden="true" />;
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
