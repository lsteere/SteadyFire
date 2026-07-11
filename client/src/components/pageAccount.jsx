// ============================================================================
// pageAccount.jsx
// ============================================================================
// Full-screen "My Account" page for the signed-in user — the self-service twin
// of pageUserAdmin (which manages *everyone*). Holds what used to be the small
// Account card in Settings, plus self-service Change Password and a read-only
// view of the account's security posture (email, privileges, timestamps).
//
// Sections:
//   Identity  — display name, email, privileges (read-only chips), timestamps
//   Security  — Change Password (verifies current pw), Developer Mode, Sign Out
//
// Change Password calls USER_CHANGE_PASSWORD, which re-verifies the CURRENT
// password server-side before setting the new one — a hijacked session cannot
// silently change it.
//
// Props:
//   open     — whether the page is visible
//   send     — server comms function
//   onClose  — dismiss (pop the nav stack)

import { useState } from 'react';
import { useUser }        from '../context/UserContext.js';
import { useT }           from '../context/I18nContext.jsx';
import { formatDateTime } from '../utils/helpers.js';
import { COMMANDS, userCan, CAP } from '../../../shared/Shared.js';
import Page          from './_page.jsx';
import CollapseCard  from './_collapseCard.jsx';
import PasswordInput from './_passwordInput.jsx';

function parseRole(roleStr) { return (roleStr || '').split('&').filter(Boolean); }

export default function AccountPage({ open, send, onClose }) {
    const { t, tError }  = useT();
    const { user, settings, updateSetting, onSignOut } = useUser();

    // ── Change-password inline form ───────────────────────────────────────────
    const [pwOpen,   setPwOpen]   = useState(false);
    const [current,  setCurrent]  = useState('');
    const [next,     setNext]     = useState('');
    const [confirm,  setConfirm]  = useState('');
    const [pwError,  setPwError]  = useState('');
    const [pwDone,   setPwDone]   = useState(false);
    const [saving,   setSaving]   = useState(false);

    if (!open) return null;

    const s          = settings ?? {};
    const roles      = parseRole(user?.role);
    const created    = formatDateTime(user?.created_at,    s) ?? '—';
    const lastActive = formatDateTime(user?.last_seen_at,  s) ?? '—';
    const lastLogin  = user?.last_login_at
        ? formatDateTime(user.last_login_at, s)
        : t('user.never');

    function resetPwForm() {
        setCurrent(''); setNext(''); setConfirm(''); setPwError('');
    }

    function closePwForm() {
        setPwOpen(false);
        resetPwForm();
    }

    async function submitPassword(e) {
        e.preventDefault();
        setPwDone(false);
        if (next.length < 8)   { setPwError(t('setpw.too_short')); return; }
        if (next !== confirm)  { setPwError(t('setpw.mismatch'));  return; }
        setPwError('');
        setSaving(true);
        try {
            await send(COMMANDS.USER_CHANGE_PASSWORD, {
                current_password: current,
                new_password:     next,
            });
            resetPwForm();
            setPwOpen(false);
            setPwDone(true);
        } catch (err) {
            setPwError(err.code ? tError(err) : (err.message || t('account.change_failed')));
        } finally {
            setSaving(false);
        }
    }

    return (
        <Page open={open} title={t('account.title')} onClose={onClose}>
            <main className="card-grid">

                {/* ── Identity ─────────────────────────────────────────────── */}
                <CollapseCard title={t('account.identity')} persistKey="account-identity" defaultExpanded>
                    <div className="drawer-item drawer-item--spread">
                        <span>{t('useredit.display_name')}</span>
                        <span className="dim">{user?.display_name || t('account.not_set')}</span>
                    </div>

                    <div className="drawer-divider" />

                    <div className="drawer-item drawer-item--spread">
                        <span>{t('useredit.email')}</span>
                        <span className="dim">{user?.email || '—'}</span>
                    </div>

                    <div className="drawer-divider" />

                    <div className="drawer-item drawer-item--spread">
                        <span>{t('account.privileges')}</span>
                        <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            {roles.length
                                ? roles.map(r => (
                                    <span key={r} style={{
                                        padding: '2px 10px', fontSize: '0.75rem', borderRadius: 4,
                                        border: '1px solid var(--border)', color: 'var(--text-muted)',
                                    }}>{r}</span>
                                  ))
                                : <span className="dim">—</span>}
                        </span>
                    </div>

                    <div className="drawer-divider" />

                    <div className="font-sm dim" style={{ lineHeight: 1.7, padding: '4px 0' }}>
                        <div>{t('useredit.created',    { time: created })}</div>
                        <div>{t('useredit.last_active', { time: lastActive })}</div>
                        <div>{t('user.last_login',     { time: lastLogin })}</div>
                    </div>
                </CollapseCard>

                {/* ── Security ─────────────────────────────────────────────── */}
                <CollapseCard title={t('account.security')} persistKey="account-security" defaultExpanded>

                    {/* Change password */}
                    {!pwOpen ? (
                        <div className="drawer-item drawer-item--spread">
                            <span>{t('account.password')}</span>
                            <button className="btn btn-secondary" style={{ padding: '4px 14px', fontSize: '0.85rem' }}
                                onClick={() => { setPwDone(false); setPwOpen(true); }}>
                                {t('account.change_password')}
                            </button>
                        </div>
                    ) : (
                        <form onSubmit={submitPassword} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '4px 0' }}>
                            <PasswordInput
                                placeholder={t('account.current_password')}
                                value={current}
                                onChange={e => setCurrent(e.target.value)}
                                autoComplete="current-password"
                                autoFocus
                                disabled={saving}
                            />
                            <PasswordInput
                                placeholder={t('account.new_password')}
                                value={next}
                                onChange={e => setNext(e.target.value)}
                                autoComplete="new-password"
                                disabled={saving}
                            />
                            <PasswordInput
                                placeholder={t('setpw.confirm_placeholder')}
                                value={confirm}
                                onChange={e => setConfirm(e.target.value)}
                                autoComplete="new-password"
                                disabled={saving}
                            />
                            {pwError && <div className="status-error">{pwError}</div>}
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button type="submit" className="btn btn-primary" style={{ flex: 1 }}
                                    disabled={saving || !current || !next || !confirm}>
                                    {saving ? t('common.saving') : t('common.save')}
                                </button>
                                <button type="button" className="btn btn-secondary" style={{ flex: 1 }}
                                    onClick={closePwForm} disabled={saving}>
                                    {t('common.cancel')}
                                </button>
                            </div>
                        </form>
                    )}

                    {pwDone && !pwOpen && (
                        <div className="font-sm" style={{ color: 'var(--success, var(--accent))', padding: '2px 0' }}>
                            {t('account.password_changed')}
                        </div>
                    )}

                    {/* Developer Mode — dev role only. Personal sub-switch that
                        controls the Developer card on each device page. Lives here
                        (not in Settings) because it is unlocked by a capability. */}
                    {userCan(user, CAP.DEV_TOOLS) && <>
                        <div className="drawer-divider" />
                        <label className="drawer-item drawer-item--spread">
                            <span>{t('settings.developer_mode')}</span>
                            <span className="toggle-switch">
                                <input
                                    type="checkbox"
                                    checked={s.developer_mode === 1}
                                    onChange={e => updateSetting('developer_mode', e.target.checked ? 1 : 0)}
                                />
                                <span className="toggle-slider" />
                            </span>
                        </label>
                    </>}

                    <div className="drawer-divider" />

                    <div className="drawer-item drawer-item--spread">
                        <span>{t('settings.sign_out')}</span>
                        <button className="btn btn-secondary" style={{ padding: '4px 14px', fontSize: '0.85rem' }}
                            onClick={() => onSignOut()}>
                            {t('settings.sign_out')}
                        </button>
                    </div>
                </CollapseCard>

            </main>
        </Page>
    );
}
