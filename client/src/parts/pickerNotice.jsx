// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pickerNotice.jsx — the "Show on Coming Up" row and its pick list
// ============================================================================
// One row — the label on the left, the choice in words and › on the right —
// that opens the notice choices (utils/dates.js noticeOptions). The reminder
// sheet and a to-do item's due-date sheet both carry it, so the choice reads
// and picks the same in both. Nothing is kept here: the pick goes to
// `onChange`, and the sheet keeps it on Save.
// ============================================================================

import { useState } from 'react';
import { useT } from '../context/I18nContext.jsx';
import { noticeText, noticeOptions, NOTICE_HIDDEN } from '../utils/dates.js';
import Sheet from './sheet.jsx';

/**
 * @param {string}   props.label     the row's words ("Show on Coming Up", "Show on my Coming Up")
 * @param {*}        props.value     a notice in days, or NOTICE_HIDDEN
 * @param {boolean}  [props.canHide] offer Don't show (a holiday or special date only)
 * @param {Function} props.onChange(value)
 */
export default function NoticePicker({ label, value, canHide = false, onChange }) {
    const { t } = useT();
    const [open, setOpen] = useState(false);
    return (
        <>
            <div className="row pointer" onClick={() => setOpen(true)}>
                <span className="dim font-sm">{label}</span>
                <span className="row gap-sm ml-auto">
                    <span className="dim font-sm">
                        {value === NOTICE_HIDDEN ? t('dates.dont_show') : noticeText(value, t)}
                    </span>
                    <span className="dim">›</span>
                </span>
            </div>
            <Sheet open={open} title={label}
                   options={noticeOptions(t, { canHide })}
                   value={value}
                   onSelect={v => { onChange(v); setOpen(false); }}
                   onClose={() => setOpen(false)} />
        </>
    );
}
