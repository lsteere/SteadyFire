// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageLogin.jsx
// ============================================================================
// Shown when no valid session token is stored.
// Asks the user for email + password, calls USER_LOGIN, then hands off to App.

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useT } from '../context/I18nContext.jsx';
import PasswordInput from './_passwordInput.jsx';

export default function LoginPage({ send, onLogin, onNeedsPasswordSetup }) {
    const { t, tError, lang, changeLang, LANGUAGES } = useT();
    const [email,        setEmail]        = useState(() => localStorage.getItem('auto_email') ?? '');
    const [password,     setPassword]     = useState('');
    const [error,        setError]        = useState('');
    const [loading,      setLoading]      = useState(false);

    // First-run bootstrap (no account anywhere has a password yet): the very
    // first email submitted claims the owner account and is routed straight
    // to password setup, so asking for a password here would be meaningless —
    // hide the box until we know it's actually needed. null = not known yet.
    const [bootstrap, setBootstrap] = useState(null);
    useEffect(() => {
        send(COMMANDS.SYSTEM_BOOTSTRAP_STATUS)
            .then(r => setBootstrap(!!r.bootstrap))
            .catch(() => setBootstrap(false));
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    async function handleSubmit(e) {
        e.preventDefault();
        const trimmedEmail = email.trim();
        if (!trimmedEmail.includes('@') || !trimmedEmail.includes('.')) {
            setError(t('login.invalid_email'));
            return;
        }
        if (!bootstrap && !password) {
            setError(t('login.missing_password'));
            return;
        }
        setError('');
        setLoading(true);
        try {
            const result = await send(COMMANDS.USER_LOGIN, { email: trimmedEmail, password });
            if (result.needs_password_setup) {
                onNeedsPasswordSetup(result.user_id);
            } else {
                localStorage.setItem('auto_email', trimmedEmail);
                onLogin(result.user, result.token);
            }
        } catch (err) {
            // tError renders the server's error CODE in the active language,
            // falling back to the server message, then a generic string.
            setError(err.code ? tError(err) : t('login.failed'));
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
                        {t('app.tagline')}
                    </div>
                </div>

                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-12)' }}>
                    <input
                        type="email"
                        placeholder={t('login.email_placeholder')}
                        value={email}
                        onChange={e => setEmail(e.target.value)}
                        autoFocus
                        autoComplete="email"
                        disabled={loading}
                    />
                    {!bootstrap && (
                        <PasswordInput
                            placeholder={t('login.password_placeholder')}
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            autoComplete="current-password"
                            disabled={loading}
                        />
                    )}
                    {error && (
                        <div style={{ color: 'var(--danger)', fontSize: 'var(--font-size-md)' }}>{error}</div>
                    )}
                    <button
                        type="submit"
                        className="btn btn-primary"
                        disabled={loading || !email.trim() || (!bootstrap && !password)}
                        style={{ marginTop: 'var(--space-4)' }}
                    >
                        {loading ? t('login.submitting') : t('login.submit')}
                    </button>
                </form>

                {/* Language picker — proves the full switch loop end to end.
                    Persists via changeLang → localStorage. */}
                <div style={{
                    marginTop: 'var(--space-16)', display: 'flex', alignItems: 'center',
                    justifyContent: 'center', gap: 'var(--space-8)',
                    color: 'var(--text-muted)', fontSize: 'var(--font-size-md)',
                }}>
                    <label htmlFor="login-lang">{t('lang.label')}</label>
                    <select
                        id="login-lang"
                        value={lang}
                        onChange={e => changeLang(e.target.value)}
                    >
                        {LANGUAGES.map(l => (
                            <option key={l.code} value={l.code}>{l.label}</option>
                        ))}
                    </select>
                </div>
            </div>
        </div>
    );
}
