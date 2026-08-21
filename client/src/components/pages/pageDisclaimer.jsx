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
import { COMMANDS, DISCLAIMER_VERSION } from '../../../../shared/Shared.js';
import { useT } from '../../context/I18nContext.jsx';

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
            justifyContent: 'center', minHeight: '100dvh', padding: 'var(--space-xl)',
            background: 'var(--bg)',
        }}>
            <div className="card" style={{ width: '100%', maxWidth: 480 }}>
                <div className="text-center mb-lg">
                    <div style={{ fontSize: 'var(--font-size-2xl)', fontWeight: 'var(--font-weight-bold)', color: 'var(--text-bright)' }}>
                        {t('disclaimer.title')}
                    </div>
                </div>

                <p className="font-md dim mt-0">
                    {t('disclaimer.intro')}
                </p>

                <div style={{
                    maxHeight: '40vh', overflowY: 'auto', margin: 'var(--space-md) 0',
                    padding: 'var(--space-xs) var(--space-md)', border: '1px solid var(--border)',
                    borderRadius: 'var(--radius)', background: 'var(--surface)',
                }}>
                    {SECTIONS.map(section => (
                        <div key={section} className="my-md mx-0">
                            <div className="font-md bright fw-semibold">
                                {t(`disclaimer.${section}_title`)}
                            </div>
                            <div className="font-md dim mt-xs">
                                {t(`disclaimer.${section}_body`)}
                            </div>
                        </div>
                    ))}
                    <div style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', marginTop: 'var(--space-lg)', fontStyle: 'italic' }}>
                        {t('disclaimer.full_text_note')}
                    </div>
                </div>

                <label className="font-md row items-start pointer bright">
                    <input
                        type="checkbox"
                        checked={checked}
                        onChange={e => setChecked(e.target.checked)}
                        disabled={loading}
                        className="mt-xs"
                    />
                    {t('disclaimer.checkbox_label')}
                </label>

                {error && (
                    <div className="font-md text-danger mt-sm">{error}</div>
                )}

                <button
                    type="button"
                    className="btn btn-primary w-full mt-lg"
                    disabled={!checked || loading}
                    onClick={handleAccept}
                >
                    {loading ? t('disclaimer.accepting') : t('disclaimer.accept')}
                </button>
                <button
                    type="button"
                    className="btn btn-secondary w-full mt-sm"
                    disabled={loading}
                    onClick={onDecline}
                >
                    {t('disclaimer.decline')}
                </button>
            </div>
        </div>
    );
}
