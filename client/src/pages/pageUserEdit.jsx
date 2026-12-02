// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageUserEdit.jsx
// ============================================================================
// Full-screen user editor page. Pushed onto the nav stack to invite a new user
// or edit an existing one; replaces the old inline card drawer + AddUserForm in
// pageUserAdmin.jsx (now a pure manager). Mirrors pageAlertEdit / pageRoutineEdit:
// inline name + Save, a navGuardRef dirty guard, self-contained editor state.
//
// Nothing saves until Save:
//   - New user  → USER_CREATE (emails a tokenized invite link).
//   - Existing  → USER_UPDATE (profile) + USER_UPDATE_ROLE (privileges).
// Existing users also get a "Send password reset" button (USER_FORCE_RESET).
//
// Guards (mirrored on the server):
//   - An admin cannot remove their own 'admin' privilege.
//
// Props:
//   open             — whether the page is visible
//   initialAccount   — user to edit (user_id null = new invite draft)
//   send             — server comms function
//   onSaved(user)    — persist callback; the manager also reloads on return
//   showToast(msg)   — App-level transient toast (invite/reset confirmations)
//   onClose()        — dismiss the page (pop the nav stack)
//   navGuardRef      — ref the page populates while dirty so back-nav prompts

import { useState, useRef, useEffect } from 'react';
import { useUser }       from '../context/UserContext.js';
import { formatDateTime } from '../utils/display.js';
import { COMMANDS, ERRORS } from '../../../shared/Shared.js';
import SaveButton from '../parts/buttonSave.jsx';
import Page         from '../parts/page.jsx';
import NameInput    from '../parts/inputName.jsx';
import PasswordInput from '../parts/inputPassword.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }     from '../context/I18nContext.jsx';

// Shared chip button for the role picker (single-select).
function RoleChip({ label, active, disabled, onClick, title }) {
    return (
        <button
            onClick={() => !disabled && onClick()}
            title={title}
            style={{
                padding:      'var(--space-xs) var(--space-md)',
                fontSize:     'var(--font-size-md)',
                borderRadius: 'var(--radius-sm)',
                border:       '1px solid var(--border)',
                cursor:       disabled ? 'default' : 'pointer',
                opacity:      disabled ? 0.5 : 1,
                background:   active ? 'var(--accent)' : 'var(--surface)',
                color:        active ? 'var(--text-on-accent)' : 'var(--text-muted)',
                fontWeight:   active ? 'var(--font-weight-semibold)' : 'var(--font-weight-normal)',
                transition:   'background 0.15s, color 0.15s',
            }}
        >
            {label}
        </button>
    );
}

export default function UserEditPage({ open, initialAccount, roleOptions = [], send, onSaved, showToast, onClose, navGuardRef, active }) {
    const { t, tError } = useT();
    const { user }      = useUser();
    const currentUserId = user?.user_id;
    const settings      = user?.settings;

    const isNew  = !initialAccount?.user_id;
    const isSelf = initialAccount?.user_id === currentUserId;

    // Role picker options are policy-driven (authz_role.is_assignable), passed
    // down from the admin page's USER_GET_ALL fetch. An account's current role
    // is kept visible even if unlisted, so it is never silently dropped.
    const privileges = [...new Set([...roleOptions,
        ...(initialAccount?.role ? [initialAccount.role] : [])])];

    // ── Editor state — buffered until Save ─────────────────────────────────────
    const [nameValue,  setNameValue]  = useState('');
    const [emailValue, setEmailValue] = useState('');
    const [editRole,   setEditRole]   = useState('user');
    const [password,   setPassword]   = useState('');   // your own, to change your own email
    const [saving,     setSaving]     = useState(false);
    const [error,      setError]      = useState(null);
    const [resetOpen,  setResetOpen]  = useState(false);
    const loadedSig = useRef('');

    // ── (Re)load state from the account on open ────────────────────────────────
    useEffect(() => {
        if (!open) return;
        const role = isNew ? 'user' : (initialAccount?.role || 'user');
        setNameValue(initialAccount?.display_name ?? '');
        setEmailValue(initialAccount?.email ?? '');
        setEditRole(role);
        setPassword('');
        setError(null);
        loadedSig.current = `${(initialAccount?.display_name ?? '').trim()}|${(initialAccount?.email ?? '').trim()}|${role}`;
    }, [open, initialAccount?.user_id]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Save ───────────────────────────────────────────────────────────────────
    async function saveEditor() {
        const email = emailValue.trim().toLowerCase();
        if (!email.includes('@')) { setError(t('useredit.invalid_email')); return; }
        const name = nameValue.trim() || null;
        const role = editRole || 'user';

        setSaving(true);
        setError(null);
        try {
            if (isNew) {
                const result = await send(COMMANDS.USER_CREATE, { email, role, display_name: name });
                onSaved?.(result.user);
            } else {
                let updated = initialAccount;
                if (name !== (initialAccount.display_name ?? null) || email !== (initialAccount.email ?? '')) {
                    const result = await send(COMMANDS.USER_UPDATE, {
                        user_id: initialAccount.user_id, display_name: name, email,
                        ...(needsPassword ? { current_password: password } : {}),
                    });
                    updated = { ...updated, ...result.user };
                }
                if (role !== (initialAccount.role || '')) {
                    const result = await send(COMMANDS.USER_UPDATE_ROLE, {
                        target_user_id: initialAccount.user_id, role,
                    });
                    updated = { ...updated, role: result.user.role };
                }
                onSaved?.(updated);
            }
        } catch (err) {
            setError(err.code === ERRORS.PASSWORD_INCORRECT ? tError(err) : (err.message || t('common.save_failed')));
            setSaving(false);
            return;
        }
        setSaving(false);
        // A new account's Save also mailed an invite, which says more than "Saved".
        saved(isNew ? t('useredit.invite_sent', { email }) : null);
    }

    // ── Password reset ─────────────────────────────────────────────────────────
    async function confirmReset() {
        setResetOpen(false);
        try {
            await send(COMMANDS.USER_FORCE_RESET, { target_user_id: initialAccount.user_id });
            showToast?.(t('useredit.reset_sent', { email: initialAccount.email }));
        } catch (err) {
            setError(err.message || t('useredit.reset_failed'));
        }
    }

    // ── Dirty tracking + unsaved-changes guard ─────────────────────────────────
    const currentSig = `${nameValue.trim()}|${emailValue.trim().toLowerCase() === (initialAccount?.email ?? '').toLowerCase() ? (initialAccount?.email ?? '').trim() : emailValue.trim()}|${editRole}`;
    const isDirty    = open && currentSig !== loadedSig.current;

    // Your own email is how you sign in, so the server asks for your password
    // with it (USER_UPDATE).
    const needsPassword = isSelf
        && emailValue.trim().toLowerCase() !== (initialAccount?.email ?? '').toLowerCase();

    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal, saved } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        showToast, closeOnSave: true,
        bodyKey: 'useredit.discard_body',
    });


    if (!open) return null;

    const created   = formatDateTime(initialAccount?.created_at,   settings) ?? '—';
    const lastSeen  = formatDateTime(initialAccount?.last_seen_at, settings) ?? '—';
    const lastLogin = initialAccount?.last_login_at
        ? formatDateTime(initialAccount.last_login_at, settings)
        : t('user.never');

    const emailValid = emailValue.trim().includes('@');

    return (
        <Page open={open} title={isNew ? t('useredit.title_new') : t('useredit.title_edit')} onClose={onClose}
            actions={
                <SaveButton onSave={saveEditor} ready={isDirty && emailValid && (!needsPassword || !!password)} saving={saving}
                            title={isNew ? t('useredit.invite') : undefined} />
            }>
            <main className="card-grid">
                <div className="editor-content">

                    {/* Name + email */}
                    <div className="separator-line">
                        <div className="field">
                            <label className="font-sm dim">{t('useredit.display_name')} {isNew && t('common.optional')}</label>
                            <NameInput value={nameValue} onChange={setNameValue}
                                placeholder={t('useredit.display_name')} autoFocus={isNew} />
                        </div>
                        <div className="field">
                            <label className="dim">{t('useredit.email')}</label>
                            <input type="email" value={emailValue}
                                onChange={e => setEmailValue(e.target.value)}
                                placeholder={t('useredit.email_placeholder')} />
                        </div>
                        {needsPassword && (
                            <div className="field">
                                <label className="dim">{t('useredit.email_password')}</label>
                                <PasswordInput
                                    placeholder={t('account.current_password')}
                                    value={password}
                                    onChange={e => setPassword(e.target.value)}
                                    autoComplete="current-password"
                                    disabled={saving}
                                />
                            </div>
                        )}
                    </div>

                    {/* Account timestamps (existing users only) */}
                    {!isNew && (
                        <div className="separator-line">
                            <div className="font-sm dim" style={{ lineHeight: 1.6 }}>
                                <div>{t('useredit.created', { time: created })}</div>
                                <div>{t('useredit.last_active', { time: lastSeen })}</div>
                                <div>{t('user.last_login', { time: lastLogin })}</div>
                            </div>
                        </div>
                    )}

                    {/* Privileges */}
                    <div className="separator-line">
                        <div className="field">
                            <label className="dim">{t('useredit.privileges')}</label>
                            <div style={{ display: 'flex', gap: 'var(--space-sm)', flexWrap: 'wrap' }}>
                                {privileges.map(p => {
                                    // Single-select ladder tier. Self-lockout guard:
                                    // you can never change your own role (the server
                                    // additionally protects the last user-admin).
                                    const active   = editRole === p;
                                    const disabled = saving || isSelf;
                                    return (
                                        <RoleChip
                                            key={p}
                                            label={p}
                                            active={active}
                                            disabled={disabled}
                                            onClick={() => setEditRole(p)}
                                            title={isSelf
                                                ? t('useredit.cannot_change_own_role')
                                                : t('useredit.select', { name: p })}
                                        />
                                    );
                                })}
                            </div>
                        </div>
                    </div>

                    {error && <p className="status-error">{error}</p>}

                    {/* Password reset (existing users with an email). Never your
                        own: the server refuses it — see USER_FORCE_RESET. */}
                    {!isNew && !isSelf && initialAccount?.email && (
                        <div className="separator-line">
                            <button className="btn btn-secondary font-md"
                                onClick={() => setResetOpen(true)}>
                                {t('useredit.send_reset')}
                            </button>
                        </div>
                    )}
                </div>
            </main>

            {/* Discard unsaved changes */}
            {dirtyModal}

            {/* Password reset confirm */}
            <ModalConfirm
                open={resetOpen}
                title={t('useredit.reset_title')}
                danger={false}
                body={t('useredit.reset_body', { email: initialAccount?.email })}
                confirmLabel={t('useredit.send_reset_confirm')}
                onConfirm={confirmReset}
                onCancel={() => setResetOpen(false)}
            />
        </Page>
    );
}
