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
import PasswordInput from '../parts/inputPassword.jsx';
import { NAME as BRAND } from '../../../shared/Brand.js';
import { loadString, saveString } from '../utils/localPrefs.js';

// notice — why this screen is showing, when it is not simply "signed out"
//          (a handoff link that had expired); shown until the next attempt.
export default function LoginPage({ send, notice = '', onLogin, onNeedsPasswordSetup }) {
    const { t, tError, lang, changeLang, LANGUAGES } = useT();
    const [email,        setEmail]        = useState(() => loadString('auto_email'));
    const [password,     setPassword]     = useState('');
    const [setupCode,    setSetupCode]    = useState('');
    const [error,        setError]        = useState(notice);
    const [loading,      setLoading]      = useState(false);

    // First-run bootstrap (no account anywhere has a password yet): the very
    // first email submitted claims the owner account and is routed straight
    // to password setup, so asking for a password here would be meaningless —
    // hide the box until we know it's actually needed. It asks instead for the
    // setup code the installer printed, so the owner account goes to whoever
    // can read the server, not whoever opens the page first. null = not known yet.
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
        if (bootstrap && !setupCode.trim()) {
            setError(t('login.missing_setup_code'));
            return;
        }
        setError('');
        setLoading(true);
        try {
            const params = bootstrap
                ? { email: trimmedEmail, setup_code: setupCode.trim() }
                : { email: trimmedEmail, password };
            const result = await send(COMMANDS.USER_LOGIN, params);
            if (result.needs_password_setup) {
                onNeedsPasswordSetup(result.user_id, setupCode.trim());
            } else {
                saveString('auto_email', trimmedEmail);
                onLogin(result.user, result.token, result.site);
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
            justifyContent: 'center', minHeight: '100dvh', padding: 'var(--space-xl)',
            background: 'var(--bg)',
        }}>
            <div className="card" style={{ width: '100%', maxWidth: 360 }}>
                <div className="text-center mb-xl">
                    <div style={{ fontSize: 'var(--font-size-2xl)', fontWeight: 'var(--font-weight-bold)', color: 'var(--text-bright)' }}>
                        {BRAND}
                    </div>
                    <div className="font-md dim mt-xs">
                        {t('app.tagline')}
                    </div>
                </div>

                <form onSubmit={handleSubmit} className="col gap-md">
                    <input
                        type="email"
                        placeholder={t('login.email_placeholder')}
                        value={email}
                        onChange={e => setEmail(e.target.value)}
                        autoFocus
                        autoComplete="email"
                        disabled={loading}
                    />
                    {bootstrap && (
                        <>
                            <input
                                type="text"
                                placeholder={t('login.setup_code_placeholder')}
                                value={setupCode}
                                onChange={e => setSetupCode(e.target.value)}
                                autoComplete="off"
                                autoCapitalize="characters"
                                spellCheck={false}
                                disabled={loading}
                            />
                            <div className="font-md dim">{t('login.setup_code_hint')}</div>
                        </>
                    )}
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
                        <div className="font-md text-danger">{error}</div>
                    )}
                    <button
                        type="submit"
                        className="btn btn-primary mt-xs"
                        disabled={loading || !email.trim() || (bootstrap ? !setupCode.trim() : !password)}
                    >
                        {loading ? t('login.submitting') : t('login.submit')}
                    </button>
                </form>

                {/* Language picker — proves the full switch loop end to end.
                    Persists via changeLang → localStorage. */}
                <div className="font-md row center-x dim mt-lg">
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
