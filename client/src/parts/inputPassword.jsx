// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// inputPassword.jsx
// ============================================================================
// A password <input> with an eyeball toggle button pinned to its trailing edge
// to reveal/hide the value. Owns its own show/hide state. Forwards every other
// input prop (value, onChange, onKeyDown, placeholder, autoFocus, …) straight
// through, so it drops in anywhere a plain password input was used.
//
// Spell check is off: once revealed it is an ordinary text field, and a browser
// with cloud spell check sends what is typed in one to the browser's maker.
//
// `style` styles the wrapper (e.g. flex:1 inside a row); `inputStyle` styles
// the inner input.

import { useState } from 'react';
import { useT } from '../context/I18nContext.jsx';
import { EyeIcon, EyeOffIcon } from '../utils/Icons.jsx';

export default function PasswordInput({ style, inputStyle, ...inputProps }) {
    const { t } = useT();
    const [show, setShow] = useState(false);

    return (
        <div style={{ position: 'relative', display: 'flex', flex: 1, ...style }}>
            <input
                {...inputProps}
                type={show ? 'text' : 'password'}
                spellCheck={false}
                style={{ flex: 1, width: '100%', paddingRight: 'var(--space-3xl)', ...inputStyle }}
            />
            <button
                type="button"
                onClick={() => setShow(s => !s)}
                tabIndex={-1}
                aria-label={show ? t('login.hide_password') : t('login.show_password')}
                title={show ? t('login.hide_password') : t('login.show_password')}
                style={{
                    position: 'absolute', right: 0, top: 0, bottom: 0,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    width: 38, padding: 0,
                    background: 'none', border: 'none', cursor: 'pointer',
                    color: 'var(--text-muted)',
                }}
            >
                {show ? <EyeOffIcon /> : <EyeIcon />}
            </button>
        </div>
    );
}
