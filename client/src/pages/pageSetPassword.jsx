// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSetPassword.jsx
// ============================================================================
// Full-screen page shown to users who have no password set yet.
// Stands alone until a password is created — no drawer or back navigation.

import { useState } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useT } from '../context/I18nContext.jsx';
import PasswordInput from '../parts/inputPassword.jsx';
import { NAME as BRAND } from '../../../shared/Brand.js';
import { MIN_PASSWORD_LENGTH } from '../../../shared/Password.js';

export default function SetPasswordPage({ userId, setupCode, inviteToken, send, onComplete }) {
    const { t, tError } = useT();
    const [password,     setPassword]     = useState('');
    const [confirm,      setConfirm]      = useState('');
    const [error,        setError]        = useState('');
    const [loading,      setLoading]      = useState(false);

    async function handleSubmit(e) {
        e.preventDefault();
        if (password.length < MIN_PASSWORD_LENGTH) {
            setError(t('setpw.too_short', { min: MIN_PASSWORD_LENGTH }));
            return;
        }
        if (password !== confirm) {
            setError(t('setpw.mismatch'));
            return;
        }
        setError('');
        setLoading(true);
        try {
            // Invite/reset link: the token identifies the account. Otherwise
            // fall back to the user_id-based first-login flow, which the server
            // accepts only with the setup code the login page was given.
            const params = inviteToken
                ? { invite_token: inviteToken, new_password: password }
                : { user_id: userId, setup_code: setupCode, new_password: password };
            const result = await send(COMMANDS.USER_SET_PASSWORD, params);
            onComplete(result.user, result.token, result.site);
        } catch (err) {
            setError(err.code ? tError(err) : (err.message || t('setpw.failed')));
        } finally {
            setLoading(false);
        }
    }

    return (
        <div style={{
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            justifyContent: 'center', minHeight: '100dvh', padding: 'var(--space-xl)',
            background: 'var(--bg)',
        }}>
            <div className="card" style={{ width: '100%', maxWidth: 360 }}>
                <div className="text-center mb-xl">
                    <div style={{ fontSize: 'var(--font-size-2xl)', fontWeight: 'var(--font-weight-bold)', color: 'var(--text-bright)' }}>
                        {BRAND}
                    </div>
                    <div className="font-md dim mt-xs">
                        {t('setpw.tagline')}
                    </div>
                </div>

                <form onSubmit={handleSubmit} className="col gap-md">
                    <PasswordInput
                        placeholder={t('login.password_placeholder')}
                        value={password}
                        onChange={e => setPassword(e.target.value)}
                        autoFocus
                        autoComplete="new-password"
                        disabled={loading}
                    />
                    <PasswordInput
                        placeholder={t('setpw.confirm_placeholder')}
                        value={confirm}
                        onChange={e => setConfirm(e.target.value)}
                        autoComplete="new-password"
                        disabled={loading}
                    />
                    {error && (
                        <div className="font-md text-danger">{error}</div>
                    )}
                    <button
                        type="submit"
                        className="btn btn-primary mt-xs"
                        disabled={loading || !password || !confirm}
                    >
                        {loading ? t('setpw.submitting') : t('setpw.submit')}
                    </button>
                    {inviteToken && (
                        <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => { window.location.href = window.location.pathname; }}
                            disabled={loading}
                        >
                            {t('setpw.back_to_signin')}
                        </button>
                    )}
                </form>
            </div>
        </div>
    );
}
