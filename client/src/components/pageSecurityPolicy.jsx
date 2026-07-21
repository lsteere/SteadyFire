// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSecurityPolicy.jsx
// ============================================================================
// Developer editor for the authorization policy (authz_role / authz_role_grant
// / authz_command). Pushed from Server Config; the route guard keys it to
// authz.get (dev.tools).
//
// Fully BUFFERED: every edit lands in local state and nothing is sent until
// the header Save, which replaces the whole policy transactionally via
// authz.update (save-and-stay — the server's response re-baselines the
// buffers). The server re-validates everything (extends cycles, self-lockout,
// last-user-admin, roles still held by accounts), so client checks are
// conveniences, not enforcement.
//
// The Commands section merges the policy with the server's registered-handler
// list, so drift shows in both directions: a handler with no policy row reads
// "Not listed" (fail-closed to admin), and a policy row whose command no
// longer exists is flagged.
//
// Props:
//   open        — whether the page is visible
//   send        — server comms function
//   onClose()   — pop the nav stack
//   navGuardRef — dirty-editor back-navigation guard (shared pattern)
//   active      — pane-active flag (guard is released while covered)
//   showToast   — toast feedback for save/load results

import { useState, useRef, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { SaveIcon, AddIcon } from '../utils/Icons.jsx';
import Page         from './_page.jsx';
import CollapseCard from './_collapseCard.jsx';
import BottomSheet  from './_bottomSheet.jsx';
import ModalConfirm from './_modalConfirm.jsx';
import NameInput    from './_nameInput.jsx';
import { useT }     from '../context/I18nContext.jsx';

const _ROLE_NAME_RE = /^[a-z][a-z0-9_]*$/;
const _UNLISTED     = '__unlisted__';   // sheet sentinel: remove the policy row
const _EXTENDS_NONE = '__none__';       // sheet sentinel: extends nothing

export default function SecurityPolicyPage({ open, send, onClose, navGuardRef, active, showToast }) {
    const { t } = useT();

    // ── Buffered policy state ─────────────────────────────────────────────────
    const [roles,        setRoles]        = useState([]);   // [{role_name, extends_role, is_assignable, tier, _new?}]
    const [grants,       setGrants]       = useState({});   // { role_name: [capability, …] }
    const [cmds,         setCmds]         = useState({});   // { command: capability | null (null = not listed) }
    const [capabilities, setCapabilities] = useState([]);
    const [knownSet,     setKnownSet]     = useState(new Set());
    const [rolesInUse,   setRolesInUse]   = useState(new Set());
    const [loaded,       setLoaded]       = useState(false);
    const [loadError,    setLoadError]    = useState(false);
    const [saving,       setSaving]       = useState(false);

    // Dirty signature over every editable field, diffed against the as-loaded
    // (or as-saved) snapshot.
    const sigOf = (r, g, c) => JSON.stringify({
        roles: r.map(x => [x.role_name, x.extends_role ?? null, x.is_assignable ? 1 : 0, x.tier]),
        grants: Object.entries(g).map(([k, v]) => [k, [...v].sort()]).sort(),
        cmds:   Object.entries(c).sort(),
    });
    const loadedSig = useRef('');

    // Apply a policy payload (authz.get result or authz.update response) to
    // the buffers and re-baseline the dirty signature.
    function ingest(policy, known_commands) {
        const r = (policy.roles || []).map(x => ({ ...x }));
        const g = {};
        for (const row of r) g[row.role_name] = [];
        for (const row of (policy.grants || [])) (g[row.role_name] ??= []).push(row.capability);
        const known = known_commands ?? [...knownSet];
        const c = {};
        for (const cmd of known) c[cmd] = null;
        for (const row of (policy.commands || [])) c[row.command] = row.capability;
        setRoles(r); setGrants(g); setCmds(c);
        if (known_commands) setKnownSet(new Set(known_commands));
        if (policy.capabilities) setCapabilities(policy.capabilities);
        if (policy.roles_in_use) setRolesInUse(new Set(policy.roles_in_use));
        loadedSig.current = sigOf(r, g, c);
    }

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        (async () => {
            try {
                const result = await send(COMMANDS.AUTHZ_GET, {});
                if (cancelled) return;
                ingest(result, result.known_commands || []);
                setLoaded(true);
            } catch {
                if (!cancelled) setLoadError(true);
            }
        })();
        return () => { cancelled = true; };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Save (whole-policy replace, save-and-stay) ────────────────────────────
    async function saveEditor() {
        for (const r of roles) {
            if (!_ROLE_NAME_RE.test(r.role_name || '')) {
                showToast?.(t('securitypolicy.bad_role_name', { name: r.role_name || '(empty)' }));
                return;
            }
        }
        setSaving(true);
        try {
            const result = await send(COMMANDS.AUTHZ_UPDATE, {
                roles: roles.map(r => ({
                    role_name:     r.role_name,
                    extends_role:  r.extends_role ?? null,
                    is_assignable: r.is_assignable ? 1 : 0,
                    tier:          Number(r.tier),
                })),
                grants: Object.entries(grants).flatMap(([role_name, caps]) =>
                    caps.map(capability => ({ role_name, capability }))),
                commands: Object.entries(cmds)
                    .filter(([, capability]) => capability != null)
                    .map(([command, capability]) => ({ command, capability })),
            });
            ingest(result);
            showToast?.(t('securitypolicy.saved'));
        } catch (e) {
            showToast?.(e.message || t('securitypolicy.save_failed'));
        } finally { setSaving(false); }
    }

    // ── Dirty tracking + unsaved-changes guard (shared editor pattern) ────────
    const isDirty = open && loaded && sigOf(roles, grants, cmds) !== loadedSig.current;
    const isDirtyRef = useRef(false);
    useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);

    const [discardOpen, setDiscardOpen] = useState(false);
    const pendingNavRef = useRef(null);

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
    }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps

    function confirmDiscard() {
        setDiscardOpen(false);
        if (navGuardRef) navGuardRef.current = null;
        const proceed = pendingNavRef.current;
        pendingNavRef.current = null;
        if (proceed) proceed(); else onClose();
    }

    // ── Role edits ────────────────────────────────────────────────────────────
    const patchRole = (name, patch) =>
        setRoles(prev => prev.map(r => r.role_name === name ? { ...r, ...patch } : r));

    function addRole() {
        const tier = Math.max(0, ...roles.map(r => Number(r.tier) || 0)) + 1;
        const base = 'new_role';
        let name = base, n = 1;
        while (roles.some(r => r.role_name === name)) name = `${base}_${++n}`;
        setRoles(prev => [...prev, { role_name: name, extends_role: null, is_assignable: 1, tier, _new: true }]);
        setGrants(prev => ({ ...prev, [name]: [] }));
    }

    // Renaming is offered only for unsaved drafts — renaming a live role would
    // orphan the accounts holding it (the server rejects that anyway).
    function renameRole(oldName, newName) {
        setRoles(prev => prev.map(r => r.role_name === oldName ? { ...r, role_name: newName } : r));
        setGrants(prev => {
            const next = { ...prev, [newName]: prev[oldName] ?? [] };
            delete next[oldName];
            return next;
        });
    }

    const [deleteRoleName, setDeleteRoleName] = useState(null);
    function confirmDeleteRole() {
        const name = deleteRoleName;
        setDeleteRoleName(null);
        setRoles(prev => prev
            .filter(r => r.role_name !== name)
            // Anything that extended the deleted role drops its inheritance.
            .map(r => r.extends_role === name ? { ...r, extends_role: null } : r));
        setGrants(prev => { const next = { ...prev }; delete next[name]; return next; });
    }

    // ── Sheets ────────────────────────────────────────────────────────────────
    const [grantsSheetRole,  setGrantsSheetRole]  = useState(null);
    const [extendsSheetRole, setExtendsSheetRole] = useState(null);
    const [capSheetCommand,  setCapSheetCommand]  = useState(null);

    const capOptions = capabilities.map(c => ({ value: c, label: c }));

    function toggleGrant(role, cap) {
        setGrants(prev => {
            const cur = prev[role] ?? [];
            return { ...prev, [role]: cur.includes(cap) ? cur.filter(c => c !== cap) : [...cur, cap] };
        });
    }

    // ── Command grouping (domain = prefix before the first dot) ──────────────
    const domains = {};
    for (const command of Object.keys(cmds)) {
        const domain = command.split('.')[0];
        (domains[domain] ??= []).push(command);
    }
    const domainNames = Object.keys(domains).sort();
    for (const d of domainNames) domains[d].sort();

    if (!open) return null;

    return (
        <Page open={open} title={t('securitypolicy.title')} onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={saveEditor} disabled={saving || !isDirty}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }>
            <main className="card-grid">
                {loadError && <p className="status-error">{t('securitypolicy.load_failed')}</p>}
                {!loaded && !loadError && <p className="status-loading">Loading…</p>}

                {loaded && <>
                    {/* ── Roles ── */}
                    <CollapseCard title={t('securitypolicy.roles')} defaultExpanded persistKey="secpolicy.roles">
                        {roles.map((r, i) => (
                            <div key={r._new ? `new-${i}` : r.role_name}>
                                {i > 0 && <div className="drawer-divider" />}
                                <div className="drawer-item drawer-item--spread">
                                    {r._new
                                        ? <NameInput value={r.role_name} onChange={v => renameRole(r.role_name, v)} placeholder={t('securitypolicy.role_name')} />
                                        : <span className="name font-lg">{r.role_name}</span>}
                                    {!rolesInUse.has(r.role_name) && (
                                        <button className="btn btn-secondary" style={{ fontSize: 'var(--font-size-sm)', padding: 'var(--space-2) var(--space-10)', flexShrink: 0 }}
                                            onClick={() => setDeleteRoleName(r.role_name)}>
                                            {t('common.delete')}
                                        </button>
                                    )}
                                </div>
                                <div className="drawer-item drawer-item--spread" style={{ cursor: 'pointer' }}
                                    onClick={() => setExtendsSheetRole(r.role_name)}>
                                    <span className="dim">{t('securitypolicy.extends')}</span>
                                    <span>{r.extends_role ?? t('securitypolicy.extends_none')}</span>
                                </div>
                                <div className="drawer-item drawer-item--spread">
                                    <span className="dim">{t('securitypolicy.tier')} <span className="font-sm">({t('securitypolicy.tier_hint')})</span></span>
                                    <input type="number" min="1" style={{ width: '5rem', textAlign: 'right' }}
                                        value={r.tier}
                                        onChange={e => patchRole(r.role_name, { tier: Number(e.target.value) })} />
                                </div>
                                <label className="drawer-item drawer-item--spread">
                                    <span className="dim">{t('securitypolicy.assignable')}</span>
                                    <span className="toggle-switch">
                                        <input type="checkbox" checked={!!r.is_assignable}
                                            onChange={e => patchRole(r.role_name, { is_assignable: e.target.checked ? 1 : 0 })} />
                                        <span className="toggle-slider" />
                                    </span>
                                </label>
                                <div className="drawer-item" style={{ cursor: 'pointer', flexDirection: 'column', alignItems: 'flex-start', gap: 'var(--space-4)' }}
                                    onClick={() => setGrantsSheetRole(r.role_name)}>
                                    <span className="dim">{t('securitypolicy.grants')}</span>
                                    {/* .drawer-item is nowrap by default — this list is
                                        arbitrarily long, so let it wrap. */}
                                    <span className="font-sm" style={{ whiteSpace: 'normal', overflowWrap: 'break-word', minWidth: 0, width: '100%' }}>
                                        {(grants[r.role_name] ?? []).length
                                            ? [...(grants[r.role_name] ?? [])].sort().join(', ')
                                            : t('securitypolicy.no_grants')}
                                    </span>
                                </div>
                            </div>
                        ))}
                        <div className="drawer-divider" />
                        <div className="drawer-item" style={{ cursor: 'pointer' }} onClick={addRole}>
                            <AddIcon />{t('securitypolicy.add_role')}
                        </div>
                    </CollapseCard>

                    {/* ── Commands, grouped by domain ── */}
                    <div className="grid-section-header font-lg">{t('securitypolicy.commands')}</div>
                    {domainNames.map(domain => (
                        <CollapseCard key={domain} title={domain}
                            summary={`(${domains[domain].length})`}
                            persistKey={`secpolicy.cmd.${domain}`}>
                            {domains[domain].map((command, i) => (
                                <div key={command}>
                                    {i > 0 && <div className="drawer-divider" />}
                                    <div className="drawer-item drawer-item--spread" style={{ cursor: 'pointer' }}
                                        onClick={() => setCapSheetCommand(command)}>
                                        <div style={{ minWidth: 0, whiteSpace: 'normal', overflowWrap: 'break-word' }}>
                                            <div className="name">{command}</div>
                                            {!knownSet.has(command) && (
                                                <div className="font-sm" style={{ color: 'var(--warning-fg)' }}>
                                                    ⚠ {t('securitypolicy.no_handler')}
                                                </div>
                                            )}
                                        </div>
                                        <span className={cmds[command] ? 'font-sm' : 'font-sm dim'} style={{ flexShrink: 0 }}>
                                            {cmds[command] ?? t('securitypolicy.not_listed')}
                                        </span>
                                    </div>
                                </div>
                            ))}
                        </CollapseCard>
                    ))}
                </>}
            </main>

            {/* Grants — multi-select over the capability vocabulary */}
            <BottomSheet
                open={!!grantsSheetRole}
                title={t('securitypolicy.pick_grants', { role: grantsSheetRole ?? '' })}
                options={capOptions}
                multiSelect
                values={grants[grantsSheetRole] ?? []}
                onSelect={cap => toggleGrant(grantsSheetRole, cap)}
                onClose={() => setGrantsSheetRole(null)}
                showCancel={false}
            />

            {/* Extends — single-select over the other roles */}
            <BottomSheet
                open={!!extendsSheetRole}
                title={t('securitypolicy.extends')}
                options={[
                    { value: _EXTENDS_NONE, label: t('securitypolicy.extends_none') },
                    ...roles.filter(r => r.role_name !== extendsSheetRole)
                        .map(r => ({ value: r.role_name, label: r.role_name })),
                ]}
                value={roles.find(r => r.role_name === extendsSheetRole)?.extends_role ?? _EXTENDS_NONE}
                onSelect={v => patchRole(extendsSheetRole, { extends_role: v === _EXTENDS_NONE ? null : v })}
                onClose={() => setExtendsSheetRole(null)}
            />

            {/* Command capability — single-select, plus "Not listed" to drop the row */}
            <BottomSheet
                open={!!capSheetCommand}
                title={capSheetCommand ?? ''}
                options={[
                    { value: _UNLISTED, label: t('securitypolicy.not_listed') },
                    ...capOptions,
                ]}
                value={cmds[capSheetCommand] ?? _UNLISTED}
                onSelect={v => setCmds(prev => ({ ...prev, [capSheetCommand]: v === _UNLISTED ? null : v }))}
                onClose={() => setCapSheetCommand(null)}
                searchable scrollToActive
            />

            <ModalConfirm
                open={!!deleteRoleName}
                title={t('securitypolicy.delete_role')}
                body={t('securitypolicy.delete_role_body', { name: deleteRoleName ?? '' })}
                confirmLabel={t('common.delete')}
                danger
                onConfirm={confirmDeleteRole}
                onCancel={() => setDeleteRoleName(null)}
            />

            <ModalConfirm
                open={discardOpen}
                title={t('common.discard_title')}
                body={t('securitypolicy.discard_body')}
                confirmLabel={t('common.discard')}
                danger
                onConfirm={confirmDiscard}
                onCancel={() => { pendingNavRef.current = null; setDiscardOpen(false); }}
            />
        </Page>
    );
}
