// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _messageInput.jsx
// ============================================================================
// A textarea with a token-picker button for message template authoring.
//
// Props:
//   value         — current string value
//   onChange(val) — called with the new string when the value changes
//   placeholder   — textarea placeholder text
//   rows          — number of visible rows (default 3)
//   className     — optional CSS class for the textarea element
//
// The Braces button opens a BottomSheet listing all TEMPLATE_TOKENS.
// Selecting a token inserts it at the current cursor position (or appends
// if there is no selection anchor).
// ============================================================================

import { useRef, useState }  from 'react';
import { TokenIcon }         from '../utils/Icons.jsx';
import BottomSheet           from './_bottomSheet.jsx';
import { TEMPLATE_TOKENS }   from '../../../shared/Shared.js';
import { useT }              from '../context/I18nContext.jsx';

// Build the option list once — BottomSheet expects { value, label }.
const TOKEN_OPTIONS = TEMPLATE_TOKENS.map(t => ({
    value: t.token,
    label: `${t.label} — ${t.description}`,
}));

export default function MessageInput({ value = '', onChange, placeholder, rows = 3, className }) {
    const { t } = useT();
    const textareaRef  = useRef(null);
    const [sheetOpen, setSheetOpen] = useState(false);

    function handleInsertToken(token) {
        setSheetOpen(false);

        const el = textareaRef.current;
        if (!el) {
            // No textarea reference — just append.
            onChange(value + token);
            return;
        }

        const start = el.selectionStart ?? value.length;
        const end   = el.selectionEnd   ?? value.length;

        const newValue = value.slice(0, start) + token + value.slice(end);
        onChange(newValue);

        // Restore focus and place cursor after the inserted token.
        requestAnimationFrame(() => {
            el.focus();
            const cursor = start + token.length;
            el.setSelectionRange(cursor, cursor);
        });
    }

    return (
        <div style={{ position: 'relative' }}>
            <textarea
                ref={textareaRef}
                rows={rows}
                className={className}
                placeholder={placeholder}
                value={value}
                onChange={e => onChange(e.target.value)}
            />
            <button
                type="button"
                title={t('msginput.insert_token')}
                onClick={() => setSheetOpen(true)}
                style={{
                    position:   'absolute',
                    bottom:     '6px',
                    right:      '6px',
                    background: 'none',
                    border:     'none',
                    padding:    '4px',
                    cursor:     'pointer',
                    color:      'var(--color-text-secondary)',
                    lineHeight: 0,
                }}
            >
                <TokenIcon />
            </button>

            <BottomSheet
                open={sheetOpen}
                title={t('msginput.insert_token')}
                options={TOKEN_OPTIONS}
                onSelect={handleInsertToken}
                onClose={() => setSheetOpen(false)}
            />
        </div>
    );
}
