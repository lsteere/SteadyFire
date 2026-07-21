// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _filterButton.jsx
// ============================================================================
// Shared filter-toggle button — single source of truth for how an active
// filter is signalled: amber tint, "(N)" selected-filter count after the
// icon, and the open-flash from useFilterFlash. Used by the Devices and
// Notes pages; any future filterable page should use this too.
//
// Props:
//   count     — number of selected filters (0 = inactive)
//   flashing  — from useFilterFlash; pulses the button for 2s on page open
//   onClick   — opens the page's filter sheet
//   className — base button class (default 'btn btn-icon'; the Devices page
//               passes its toolbar 'drawer-toggle' styling)
//   title     — tooltip (default 'Filter')
// ============================================================================

import { FilterIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function FilterButton({ count = 0, flashing = false, onClick, className = 'btn btn-icon', title }) {
    const { t } = useT();
    return (
        <button
            className={`${className}${flashing ? ' filter-flash' : ''}`}
            title={title ?? t('common.filter')}
            onClick={onClick}
            style={count > 0 ? { color: 'var(--palette-amber)', '--icon-color': 'var(--palette-amber)' } : undefined}
        >
            <FilterIcon />
            {count > 0 && (
                // Explicit size — base classes differ (.btn-icon is 1.4rem),
                // the count always matches the Devices toolbar text.
                <span style={{ fontSize: 'var(--font-size-md)', fontWeight: 'var(--font-weight-medium)', marginLeft: 'var(--space-4)' }}>({count})</span>
            )}
        </button>
    );
}
