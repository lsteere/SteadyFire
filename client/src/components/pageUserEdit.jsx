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
import { formatDateTime } from '../utils/helpers.js';
import { COMMANDS }      from '../../../shared/Shared.js';
import { SaveIcon }      from '../utils/Icons.jsx';
import Page         from './_page.jsx';
import NameInput    from './_nameInput.jsx';
import ModalConfirm from './_modalConfirm.jsx';
import { useT }     from '../context/I18nContext.jsx';

function parseRole(roleStr)  { return new Set((roleStr || '').split('&').filter(Boolean)); }
function serializeRole(set)  { return [...set].join('&'); }

// Shared chip-toggle button for privileges.
function RoleChip({ label, active, disabled, onClick, title }) {
    return (
        <button
            onClick={() => !disabled && onClick()}
            title={title}
            style={{
                padding:      '4px 12px',
                fontSize:     '0.8rem',
                borderRadius: 4,
                border:       '1px solid var(--border)',
                cursor:       disabled ? 'default' : 'pointer',
                opacity:      disabled ? 0.5 : 1,
                background:   active ? 'var(--accent)' : 'var(--surface)',
                color:        active ? 'var(--on-accent, #fff)' : 'var(--text-muted)',
                fontWeight:   active ? 600 : 400,
                transition:   'background 0.15s, color 0.15s',
            }}
        >
            {label}
        </button>
    );
}

export default function UserEditPage({ open, initialAccount, roleOptions = [], send, onSaved, showToast, onClose, navGuardRef, active }) {
    const { t }         = useT();
    const { user }      = useUser();
    const currentUserId = user?.user_id;
    const settings      = user?.settings;

    const isNew  = !initialAccount?.user_id;
    const isSelf = initialAccount?.user_id === currentUserId;

    // Role picker options are policy-driven (authz_role.is_assignable), passed
    // down from the admin page's USER_GET_ALL fetch. Any token already on the
    // account is kept visible so an unlisted role is never silently dropped.
    const privileges = [...new Set([...roleOptions, ...parseRole(initialAccount?.role)])];

    // ── Editor state — buffered until Save ─────────────────────────────────────
    const [nameValue,  setNameValue]  = useState('');
    const [emailValue, setEmailValue] = useState('');
    const [editRoles,  setEditRoles]  = useState(() => new Set(['user']));
    const [saving,     setSaving]     = useState(false);
    const [error,      setError]      = useState(null);
    const [resetOpen,  setResetOpen]  = useState(false);
    const [discardOpen, setDiscardOpen] = useState(false);
    const loadedSig = useRef('');

    // ── (Re)load state from the account on open ────────────────────────────────
    useEffect(() => {
        if (!open) return;
        const roles = isNew ? new Set(['user']) : parseRole(initialAccount?.role);
        setNameValue(initialAccount?.display_name ?? '');
        setEmailValue(initialAccount?.email ?? '');
        setEditRoles(roles);
        setError(null);
        loadedSig.current = `${(initialAccount?.display_name ?? '').trim()}|${(initialAccount?.email ?? '').trim()}|${serializeRole(roles)}`;
    }, [open, initialAccount?.user_id]); // eslint-disable-line react-hooks/exhaustive-deps

    function toggleEditRole(priv) {
        // Self-lockout guard — admin cannot remove their own admin flag.
        if (isSelf && priv === 'admin' && editRoles.has('admin')) return;
        setEditRoles(prev => {
            const next = new Set(prev);
            if (next.has(priv)) next.delete(priv);
            else                next.add(priv);
            return next;
        });
    }

    // ── Save ───────────────────────────────────────────────────────────────────
    async function saveEditor() {
        const email = emailValue.trim().toLowerCase();
        if (!email.includes('@')) { setError(t('useredit.invalid_email')); return; }
        const name = nameValue.trim() || null;
        const role = serializeRole(editRoles) || 'user';

        setSaving(true);
        setError(null);
        try {
            if (isNew) {
                const result = await send(COMMANDS.USER_CREATE, { email, role, display_name: name });
                onSaved?.(result.user);
                showToast?.(t('useredit.invite_sent', { email }));
            } else {
                let updated = initialAccount;
                if (name !== (initialAccount.display_name ?? null) || email !== (initialAccount.email ?? '')) {
                    const result = await send(COMMANDS.USER_UPDATE, {
                        user_id: initialAccount.user_id, display_name: name, email,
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
            setError(err.message || t('common.save_failed'));
            setSaving(false);
            return;
        }
        setSaving(false);
        if (navGuardRef) navGuardRef.current = null;   // saved — bypass the dirty guard
        onClose();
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
    const currentSig = `${nameValue.trim()}|${emailValue.trim().toLowerCase() === (initialAccount?.email ?? '').toLowerCase() ? (initialAccount?.email ?? '').trim() : emailValue.trim()}|${serializeRole(editRoles)}`;
    const isDirty    = open && currentSig !== loadedSig.current;
    const isDirtyRef = useRef(false);
    useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);

    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.
    const pendingNavRef = useRef(null);

    // While this is the ACTIVE (top) page, register a nav guard so the back arrow
    // / browser-back / Home logo / hamburger prompt before discarding unsaved
    // edits. Returning false blocks the navigation; the stashed `proceed` runs it
    // after confirm.
    useEffect(() => {
        if (!open || !active || !navGuardRef) return;
        navGuardRef.current = (proceed) => {
            if (!isDirtyRef.current) return true;
            pendingNavRef.current = proceed ?? null;
            setDiscardOpen(true);
            return false;
        };
        const onBeforeUnload = (e) => { if (isDirtyRef.current) { e.preventDefault(); e.returnValue = ''; } };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => { navGuardRef.current = null; window.removeEventListener('beforeunload', onBeforeUnload); };
    }, [open, active, navGuardRef]);

    function confirmDiscard() {
        setDiscardOpen(false);
        if (navGuardRef) navGuardRef.current = null;
        const proceed = pendingNavRef.current;
        pendingNavRef.current = null;
        if (proceed) proceed(); else onClose();
    }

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
                <button className="btn btn-icon" title={isNew ? t('useredit.invite') : t('common.save')}
                    onClick={saveEditor} disabled={!isDirty || saving || !emailValid}>
                    {saving ? '…' : <SaveIcon />}
                </button>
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
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                {privileges.map(p => {
                                    const active   = editRoles.has(p);
                                    const disabled = saving || (isSelf && p === 'admin' && active);
                                    return (
                                        <RoleChip
                                            key={p}
                                            label={p}
                                            active={active}
                                            disabled={disabled}
                                            onClick={() => toggleEditRole(p)}
                                            title={disabled && isSelf && p === 'admin'
                                                ? t('useredit.cannot_remove_admin')
                                                : t('useredit.toggle', { name: p })}
                                        />
                                    );
                                })}
                            </div>
                        </div>
                    </div>

                    {error && <p className="status-error">{error}</p>}

                    {/* Password reset (existing users with an email) */}
                    {!isNew && initialAccount?.email && (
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
            <ModalConfirm
                open={discardOpen}
                title={t('common.discard_title')}
                body={t('useredit.discard_body')}
                confirmLabel={t('common.discard')}
                danger={true}
                onConfirm={confirmDiscard}
                onCancel={() => { pendingNavRef.current = null; setDiscardOpen(false); }}
            />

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
