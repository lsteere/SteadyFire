// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// numericCondition.jsx — the watch editor's "compare a number" control
// ============================================================================
// Condition (is / above / between …) plus the value, and the upper bound when
// the condition is a range. One control for every number a watch can compare:
// a service's numeric attribute, a group's, and a numeric FIELD of a device
// event (a button's TotalNumberOfPressesCounted). It was written out twice in
// the watch editor before event fields needed it a third time.
//
// The words and their order are the shared COMPARISONS table, so this reads
// the same as every other comparison in the app. Owns its own condition sheet.
//
// Props:
//   op, lo, hi  — operator ('' = none chosen yet), value, upper bound (strings)
//   onChange    — fn({ op, lo, hi }); a non-range operator clears `hi`
//   label       — the condition row's label (defaults to "Condition")
// ============================================================================

import { useState } from 'react';
import { COMPARISONS, isRangeOperator } from '../../../shared/Severity.js';
import { comparisonWords } from '../utils/labels.js';
import { useT } from '../context/I18nContext.jsx';
import BottomSheet from './bottomSheet.jsx';

export default function NumericCondition({ op, lo, hi, onChange, label }) {
    const { t } = useT();
    const [sheetOpen, setSheetOpen] = useState(false);
    const words   = comparisonWords(t);
    const needsHi = isRangeOperator(op);

    return (
        <>
            <div className="field">
                <label className="dim">{label ?? t('watchedit.condition')}</label>
                <button className="sheet-trigger" onClick={() => setSheetOpen(true)}>
                    <span className={op ? undefined : 'sheet-trigger-placeholder'}>
                        {op ? words(op) : t('watchedit.select_condition')}
                    </span>
                    <span className="sheet-trigger-arrow">▾</span>
                </button>
            </div>
            {op && (
                <div className="field">
                    <label className="dim">{needsHi ? t('watchedit.from') : t('common.value')}</label>
                    <input type="number" className="name-edit" value={lo ?? ''}
                        onChange={e => onChange({ op, lo: e.target.value, hi })}
                        placeholder={t('watchedit.enter_value')} />
                </div>
            )}
            {op && needsHi && (
                <div className="field">
                    <label className="dim">{t('watchedit.to')}</label>
                    <input type="number" className="name-edit" value={hi ?? ''}
                        onChange={e => onChange({ op, lo, hi: e.target.value })}
                        placeholder={t('watchedit.enter_upper')} />
                </div>
            )}
            <BottomSheet open={sheetOpen} title={label ?? t('watchedit.condition')}
                options={COMPARISONS.map(c => ({ value: c.op, label: words(c.op) }))} value={op}
                onSelect={v => { onChange({ op: v, lo, hi: isRangeOperator(v) ? hi : '' }); setSheetOpen(false); }}
                onClose={() => setSheetOpen(false)} />
        </>
    );
}
