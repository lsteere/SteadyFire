// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageDisclaimer.jsx
// ============================================================================
// Full-screen page shown to a logged-in user who hasn't yet accepted the
// liability/suitability disclaimer at the current DISCLAIMER_VERSION. Stands
// alone until accepted — no drawer, no back navigation, no dismiss.
// Keep this copy in sync with /DISCLAIMER.md at the repo root.

import { useState } from 'react';
import { COMMANDS, DISCLAIMER_VERSION } from '../../../shared/Shared.js';
import { useT } from '../context/I18nContext.jsx';

const SECTIONS = [
    'section_warranty',
    'section_safety',
    'section_availability',
    'section_alpha',
    'section_liability',
    'section_responsibility',
];

export default function DisclaimerPage({ send, onComplete, onDecline }) {
    const { t, tError } = useT();
    const [checked, setChecked] = useState(false);
    const [error,   setError]   = useState('');
    const [loading, setLoading] = useState(false);

    async function handleAccept() {
        setError('');
        setLoading(true);
        try {
            const result = await send(COMMANDS.USER_ACCEPT_DISCLAIMER, {
                disclaimer_version: DISCLAIMER_VERSION,
            });
            onComplete(result.user);
        } catch (err) {
            setError(err.code ? tError(err) : (err.message || t('disclaimer.failed')));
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
            <div className="card" style={{ width: '100%', maxWidth: 480 }}>
                <div style={{ textAlign: 'center', marginBottom: 'var(--space-16)' }}>
                    <div style={{ fontSize: 'var(--font-size-2xl)', fontWeight: 'var(--font-weight-bold)', color: 'var(--text-bright)' }}>
                        {t('disclaimer.title')}
                    </div>
                </div>

                <p style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', marginTop: 0 }}>
                    {t('disclaimer.intro')}
                </p>

                <div style={{
                    maxHeight: '40vh', overflowY: 'auto', margin: 'var(--space-12) 0',
                    padding: 'var(--space-4) var(--space-12)', border: '1px solid var(--border)',
                    borderRadius: 'var(--radius)', background: 'var(--surface)',
                }}>
                    {SECTIONS.map(section => (
                        <div key={section} style={{ margin: 'var(--space-12) 0' }}>
                            <div style={{ fontWeight: 'var(--font-weight-semibold)', color: 'var(--text-bright)', fontSize: 'var(--font-size-md)' }}>
                                {t(`disclaimer.${section}_title`)}
                            </div>
                            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', marginTop: 'var(--space-2)' }}>
                                {t(`disclaimer.${section}_body`)}
                            </div>
                        </div>
                    ))}
                    <div style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', marginTop: 'var(--space-16)', fontStyle: 'italic' }}>
                        {t('disclaimer.full_text_note')}
                    </div>
                </div>

                <label style={{
                    display: 'flex', alignItems: 'flex-start', gap: 'var(--space-8)',
                    fontSize: 'var(--font-size-md)', color: 'var(--text-bright)', cursor: 'pointer',
                }}>
                    <input
                        type="checkbox"
                        checked={checked}
                        onChange={e => setChecked(e.target.checked)}
                        disabled={loading}
                        style={{ marginTop: 'var(--space-2)' }}
                    />
                    {t('disclaimer.checkbox_label')}
                </label>

                {error && (
                    <div style={{ color: 'var(--danger)', fontSize: 'var(--font-size-md)', marginTop: 'var(--space-8)' }}>{error}</div>
                )}

                <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!checked || loading}
                    onClick={handleAccept}
                    style={{ marginTop: 'var(--space-16)', width: '100%' }}
                >
                    {loading ? t('disclaimer.accepting') : t('disclaimer.accept')}
                </button>
                <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={loading}
                    onClick={onDecline}
                    style={{ marginTop: 'var(--space-8)', width: '100%' }}
                >
                    {t('disclaimer.decline')}
                </button>
            </div>
        </div>
    );
}
