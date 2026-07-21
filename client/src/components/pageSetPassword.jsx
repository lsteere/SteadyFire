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
import PasswordInput from './_passwordInput.jsx';

export default function SetPasswordPage({ userId, inviteToken, send, onComplete }) {
    const { t, tError } = useT();
    const [password,     setPassword]     = useState('');
    const [confirm,      setConfirm]      = useState('');
    const [error,        setError]        = useState('');
    const [loading,      setLoading]      = useState(false);

    async function handleSubmit(e) {
        e.preventDefault();
        if (password.length < 8) {
            setError(t('setpw.too_short'));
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
            // fall back to the user_id-based first-login flow.
            const params = inviteToken
                ? { invite_token: inviteToken, new_password: password }
                : { user_id: userId,           new_password: password };
            const result = await send(COMMANDS.USER_SET_PASSWORD, params);
            localStorage.setItem('auto_token', result.token);
            onComplete(result.user, result.token);
        } catch (err) {
            setError(err.code ? tError(err) : (err.message || t('setpw.failed')));
        } finally {
            setLoading(false);
        }
    }

    return (
        <div style={{
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            justifyContent: 'center', minHeight: '100dvh', padding: 'var(--space-24)',
            background: 'var(--bg)',
        }}>
            <div className="card" style={{ width: '100%', maxWidth: 360 }}>
                <div style={{ textAlign: 'center', marginBottom: 'var(--space-24)' }}>
                    <div style={{ fontSize: 'var(--font-size-2xl)', fontWeight: 'var(--font-weight-bold)', color: 'var(--text-bright)' }}>
                        RapidFyer
                    </div>
                    <div style={{ color: 'var(--text-muted)', marginTop: 'var(--space-4)', fontSize: 'var(--font-size-md)' }}>
                        {t('setpw.tagline')}
                    </div>
                </div>

                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-12)' }}>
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
                        <div style={{ color: 'var(--danger)', fontSize: 'var(--font-size-md)' }}>{error}</div>
                    )}
                    <button
                        type="submit"
                        className="btn btn-primary"
                        disabled={loading || !password || !confirm}
                        style={{ marginTop: 'var(--space-4)' }}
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
