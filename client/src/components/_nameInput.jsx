// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _nameInput.jsx — shared name/description text input for card editors
// ============================================================================
// One place for the .name-edit input cluster: autocorrect/autocapitalize/
// autocomplete off, no spellcheck, click doesn't bubble to the card, and
// optional Enter-commit / Escape-cancel key handling.
//
// Props:
//   value, onChange — controlled value; onChange receives the string
//   placeholder
//   size            — font size suffix: 'lg' (default), 'md', 'sm'
//   className       — replaces the default `name-edit font-*` styling
//                     (e.g. the device page header's module class)
//   autoFocus
//   onCommit        — called on Enter (omit when a Save button commits)
//   onCancel        — called on Escape
//
// An auto-named field used to pass readOnly here; it does not any more — typing
// into one takes it back from the server (_autoNameFields.js).

export default function NameInput({ value, onChange, placeholder, size = 'lg', className, autoFocus = false, onCommit, onCancel }) {
    return (
        <input
            className={className ?? `name-edit font-${size}`}
            value={value}
            placeholder={placeholder}
            autoFocus={autoFocus}
            autoCorrect="off" autoCapitalize="off" autoComplete="off" spellCheck={false}
            onChange={e => onChange(e.target.value)}
            onKeyDown={e => {
                if (e.key === 'Enter' && onCommit) { e.preventDefault(); onCommit(); }
                if (e.key === 'Escape' && onCancel) onCancel();
            }}
            onClick={e => e.stopPropagation()}
        />
    );
}
