// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _messageInput.jsx
// ============================================================================
// A text field with a token-picker button for message template authoring.
//
// Props:
//   value         — current string value
//   onChange(val) — called with the new string when the value changes
//   placeholder   — placeholder text shown while empty
//   rows          — minimum visible rows (default 3); the field grows past this
//   className     — optional extra CSS class for the field box
//
// The field is a contentEditable div inside a bordered box, NOT a textarea, for
// two reasons that a textarea can't cover:
//   • it grows to fit its content, so a long template is never hidden behind an
//     inner scrollbar (same behaviour as _autoTextarea.jsx, which the other
//     editors use for their plain description fields);
//   • the token button is floated into the top-right corner and the text wraps
//     around it instead of running underneath it — the same arrangement as the
//     to-do rows on the Notes page (pageNotes.jsx TodoItem), which is also why
//     that field is contentEditable.
//
// The Braces button opens a BottomSheet listing all TEMPLATE_TOKENS. Selecting
// a token splices it in at the caret (or at the end if the caret is unknown).
// ============================================================================

import { useRef, useState, useEffect, useContext } from 'react';
import { TokenIcon }         from '../utils/Icons.jsx';
import BottomSheet           from './bottomSheet.jsx';
import { TEMPLATE_TOKENS }   from '../../../shared/Shared.js';
import { useT }              from '../context/I18nContext.jsx';
import { TokenScopeContext } from '../context/TokenScopeContext.js';

// Built once per scope — BottomSheet expects { value, label }. The If tokens
// are offered only where they resolve: on a step inside an If block.
const _option = t => ({ value: t.token, label: `${t.label} — ${t.description}` });
const TOKEN_OPTIONS       = TEMPLATE_TOKENS.filter(t => !t.in_if_block).map(_option);
const TOKEN_OPTIONS_IN_IF   = TEMPLATE_TOKENS.map(_option);

// contentEditable text helpers. The editable holds ONLY the typed text — the
// token button lives outside it, so no non-editable node ever sits in the
// caret's path. innerText reads the browser's line breaks back as newlines;
// textContent writes them back out (the editable is white-space: pre-wrap).
const _ceText = el => (el ? el.innerText : '');

// A collapsed range at the very end of the editable — where a token lands when
// the caret position isn't known (never focused, or the saved caret went stale).
function _rangeAtEnd(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    return range;
}

export default function MessageInput({ value = '', onChange, placeholder, rows = 3, className }) {
    const { t } = useT();
    const editRef    = useRef(null);
    const caretRef   = useRef(null);   // last caret position inside the editable
    const [sheetOpen, setSheetOpen] = useState(false);
    const { inIfBlock } = useContext(TokenScopeContext);

    // contentEditable is uncontrolled: the browser owns the typed text nodes so
    // the text can flow around the floated button. Only sync DOM ← props when
    // the field isn't focused, so typing never loses the caret.
    useEffect(() => {
        const el = editRef.current;
        if (!el || document.activeElement === el) return;
        if (_ceText(el) !== (value || '')) el.textContent = value || '';
    }, [value]);

    // Remember where the caret is, because opening the sheet takes focus away
    // and a blurred editable reports no selection.
    function rememberCaret() {
        const el  = editRef.current;
        const sel = window.getSelection();
        if (!el || !sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        if (el.contains(range.commonAncestorContainer)) caretRef.current = range.cloneRange();
    }

    function handleInsertToken(token) {
        setSheetOpen(false);

        const el = editRef.current;
        if (!el) {
            // No editable reference — just append.
            onChange(value + token);
            return;
        }

        // Let the sheet finish closing before taking focus back, then splice the
        // token in at the remembered caret and leave the caret after it.
        requestAnimationFrame(() => {
            el.focus();
            const saved = caretRef.current;
            const range = (saved && el.contains(saved.commonAncestorContainer)) ? saved : _rangeAtEnd(el);

            range.deleteContents();                       // replaces the selection, if any
            const node = document.createTextNode(token);
            range.insertNode(node);
            range.setStartAfter(node);
            range.collapse(true);

            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            caretRef.current = range.cloneRange();

            onChange(_ceText(el));
        });
    }

    return (
        <div className={`message-input clearfix${className ? ' ' + className : ''}`}>
            {!value && <span className="message-input-placeholder" aria-hidden="true">{placeholder}</span>}
            {/* Floated ahead of the editable so the text below wraps around it. */}
            <button
                type="button"
                className="message-input-token"
                title={t('msginput.insert_token')}
                onClick={() => setSheetOpen(true)}
            >
                <TokenIcon tone="muted" />
            </button>
            <div
                ref={editRef}
                className="editable-text"
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                // min-height keeps the floor at `rows`; the box grows from there.
                // Same line-height factor _autoTextarea.jsx uses for its floor.
                style={{ minHeight: `${rows * 1.6}em` }}
                onInput={e => onChange(_ceText(e.currentTarget))}
                onKeyUp={rememberCaret}
                onPointerUp={rememberCaret}
                onBlur={rememberCaret}
            />

            <BottomSheet
                open={sheetOpen}
                title={t('msginput.insert_token')}
                options={inIfBlock ? TOKEN_OPTIONS_IN_IF : TOKEN_OPTIONS}
                onSelect={handleInsertToken}
                onClose={() => setSheetOpen(false)}
            />
        </div>
    );
}
