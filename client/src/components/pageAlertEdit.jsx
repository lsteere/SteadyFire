// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageAlertEdit.jsx
// ============================================================================
// Full-screen alert editor page. Pushed onto the nav stack to add a new alert
// or edit an existing one; replaces the old inline card drawer in cardAlert.jsx
// (now a summary card). Mirrors pageRoutineEdit / pageWatchEdit: inline name +
// Save, a navGuardRef dirty guard, and self-loaded editor context.
//
// Self-loads the users / sounds / audio-device context the action sub-editor
// needs, and the alert's actions (by id) on open.
//
// Props:
//   open            — whether the page is visible
//   initialAlert    — alert summary to edit (alert_id null = new draft)
//   send            — server comms function
//   onSaved(alert)  — optional persist callback (the manager also reloads on return)
//   onClose()       — dismiss the page (pop the nav stack)
//   navGuardRef     — ref the page populates while dirty so back-navigation prompts
//   active          — pane-active flag from renderPage; guard registers only on top

import { useState, useRef, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { CancelIcon, SaveIcon, AddIcon } from '../utils/Icons.jsx';
import { PRIORITY_OPTIONS, priorityToDb, priorityFromAlert } from '../utils/priority.js';
import { newKey }   from '../utils/helpers.js';
import Page         from './_page.jsx';
import NameInput    from './_nameInput.jsx';
import BottomSheet  from './_bottomSheet.jsx';
import ModalConfirm from './_modalConfirm.jsx';
import EditorFooter from './_editorFooter.jsx';
import DisabledBanner from './_disabledBanner.jsx';
import MessageInput from './_messageInput.jsx';
import AutoTextarea from './_autoTextarea.jsx';
import SwipeRow from './_swipeRow.jsx';
import { stripUnusableFields } from '../utils/alertAction.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT } from '../context/I18nContext.jsx';

// ── Constants ─────────────────────────────────────────────────────────────────

const ROLES = ['admin', 'dev', 'user'];

// ── Helpers ───────────────────────────────────────────────────────────────────

function actionSummary(action, users, audioDevices, t, annunciators) {
    if (action.action_type === 'email') {
        if (action.target_users === 'all')  return t('alertedit.summary_email_everyone');
        if (action.target_users === 'role') return t('alertedit.summary_email_role', { role: action.target_role || t('alertedit.role_fallback') });
        const u = users.find(u => u.user_id === action.user_id);
        return t('alertedit.summary_email_user', { user: u?.display_name || u?.email || t('alertedit.user_fallback') });
    }
    if (action.action_type === 'audio') {
        // A file action names its sound, so say which one — "Audio (file)" told
        // the user nothing they could not already see from the action type.
        const type   = action.sound_type === 'file'
            ? (action.sound_id || t('alertedit.sound_file'))
            : (action.sound_type || 'file');
        // A named annunciator is the most specific answer to "where does this
        // come out", so it wins the summary line over the output the alert
        // would otherwise have been derived onto.
        const named  = action.target_cid
            ? (annunciators?.find(a => a.cid === action.target_cid)?.label ?? action.target_cid)
            : null;
        const device = named ?? (action.audio_device_id
            ? (audioDevices?.find(d => d.alsa_device === action.audio_device_id)?.user_name
               ?? audioDevices?.find(d => d.alsa_device === action.audio_device_id)?.name
               ?? action.audio_device_id)
            : t('alertedit.all_devices'));
        return t('alertedit.summary_audio', { type, device });
    }
    if (action.action_type === 'app_notification') {
        return t('alertedit.summary_app');
    }
    return action.action_type ?? t('devices.unknown');
}

function actionsSig(list) {
    return JSON.stringify((list || []).map(a => [
        a.action_type, a.target_users ?? null, a.target_role ?? null, a.user_id ?? null,
        a.audio_device_id ?? null, a.sound_type ?? null, a.subject_template ?? null,
        a.sound_id ?? null, a.volume ?? null, a.target_cid ?? null,
        // Switching an action off is an edit like any other — leave it out and
        // the Save button never lights up for the one change the user made.
        a.enabled === 0 ? 0 : 1,
    ]));
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function AlertEditPage({ open, initialAlert, send, onSaved, onClose, onDeleted, navGuardRef, active }) {
    const { t } = useT();
    const isNew = !initialAlert?.alert_id;

    // Localized picker option lists (label text only; values are stable).
    const TARGET_LABELS  = { all: t('alertedit.target_all'), role: t('alertedit.target_role'), specific: t('alertedit.target_specific') };
    const TARGET_OPTIONS = [
        { value: 'all',      label: TARGET_LABELS.all },
        { value: 'role',     label: TARGET_LABELS.role },
        { value: 'specific', label: TARGET_LABELS.specific },
    ];
    // 'chime' and 'alarm' are gone: they named sound_library rows whose ids were
    // the same two words, so they were a second spelling of a sound the file
    // picker already offers. Migration 2020 rewrote the stored rows to the
    // filenames they stood for; leaving the options here would let the editor
    // write a value the server can no longer resolve.
    const SOUND_TYPE_OPTIONS = [
        { value: 'file',  label: t('alertedit.sound_file') },
        { value: 'tts',   label: t('alertedit.sound_tts') },
    ];
    const ACTION_TYPE_OPTIONS = [
        { value: 'app_notification', label: t('alertedit.type_app') },
        { value: 'email', label: t('alertedit.type_email') },
        { value: 'audio', label: t('alertedit.type_audio') },
    ];

    // ── Self-loaded editor context ───────────────────────────────────────────
    const [users,        setUsers]        = useState([]);
    const [sounds,       setSounds]       = useState([]);
    const [audioDevices, setAudioDevices] = useState([]);
    // Services and groups that can be told to Play. The SERVER decides which
    // those are — see notification.annunciator.list — so this page never has to
    // know what makes something a speaker.
    const [annunciators, setAnnunciators] = useState([]);

    // ── Editor state ─────────────────────────────────────────────────────────
    const [nameValue,       setNameValue]       = useState(initialAlert?.name ?? '');
    const [descValue,       setDescValue]       = useState(initialAlert?.description ?? '');
    const [messageTemplate, setMessageTemplate] = useState(initialAlert?.message_template ?? '');
    const [priority,        setPriority]        = useState(initialAlert ? priorityFromAlert(initialAlert) : 'normal');
    const [editActions,     setEditActions]     = useState([...(initialAlert?.actions ?? [])]);
    const [saving,          setSaving]          = useState(false);
    // Held locally because the in-editor toggle writes through immediately, so
    // the prop goes stale straight after.
    const [isEnabled,       setIsEnabled]       = useState(initialAlert?.enabled !== 0);

    // ── Action sub-form state ──────────────────────────────────────────────────
    const [actionForm,           setActionForm]           = useState(null);
    const [closingActionIndex,   setClosingActionIndex]   = useState(null);
    const [pendingDeleteIdx,     setPendingDeleteIdx]     = useState(null);
    const [actionTypeSheetOpen,  setActionTypeSheetOpen]  = useState(false);
    const [prioritySheetOpen,    setPrioritySheetOpen]    = useState(false);
    const [targetSheetOpen,      setTargetSheetOpen]      = useState(false);
    const [audioDeviceSheetOpen, setAudioDeviceSheetOpen] = useState(false);
    const [annunciatorSheetOpen, setAnnunciatorSheetOpen] = useState(false);
    const [soundTypeSheetOpen,   setSoundTypeSheetOpen]   = useState(false);

    const loadedSig = useRef('');

    // ── Load context + the alert's actions on open ─────────────────────────────
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        send(COMMANDS.USER_GET_ALL).then(r => !cancelled && setUsers(r.users || [])).catch(() => {});
        send(COMMANDS.NOTIFICATION_SOUND_LIST).then(r => !cancelled && setSounds(r.sounds || [])).catch(() => {});
        send(COMMANDS.SYSTEM_CONFIG_GET).then(r => !cancelled && setAudioDevices(r.config?.audio_devices || [])).catch(() => {});
        send(COMMANDS.NOTIFICATION_ANNUNCIATOR_LIST).then(r => !cancelled && setAnnunciators(r.targets || [])).catch(() => {});

        (async () => {
            let actions = initialAlert?.actions ?? [];
            let on      = initialAlert?.enabled !== 0;
            if (!isNew) {
                try {
                    const result = await send(COMMANDS.ALERT_GET, { alert_id: initialAlert.alert_id });
                    actions = result.actions ?? actions;
                    if (result.alert) on = result.alert.enabled !== 0;
                } catch {}
            }
            if (cancelled) return;
            setIsEnabled(on);
            const keyed = actions.map(a => ({ ...a, _key: a._key ?? newKey('ak') }));
            setNameValue(initialAlert?.name ?? '');
            setDescValue(initialAlert?.description ?? '');
            setMessageTemplate(initialAlert?.message_template ?? '');
            setPriority(initialAlert ? priorityFromAlert(initialAlert) : 'normal');
            setEditActions(keyed);
            setActionForm(null);
            loadedSig.current = `${(initialAlert?.name ?? '').trim()}|${(initialAlert?.description ?? '').trim()}|${(initialAlert?.message_template ?? '').trim()}|${priorityFromAlert(initialAlert ?? {})}|${actionsSig(keyed)}`;
        })();
        return () => { cancelled = true; };
    }, [open, initialAlert?.alert_id]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Enable / disable ──────────────────────────────────────────────────────
    // An alert has no dedicated toggle command — `enabled` rides ALERT_UPDATE,
    // the same field the card's slide/menu writes. Written through immediately
    // rather than riding the dirty draft, so it stays a record-level flag.
    //
    // Never offered for a SYSTEM alert (see canDisable below), and the server
    // refuses it there regardless.
    async function toggleEnabled() {
        if (isNew || !initialAlert?.alert_id) return;
        const next = isEnabled ? 0 : 1;
        try {
            await send(COMMANDS.ALERT_UPDATE, { alert_id: initialAlert.alert_id, enabled: next });
        } catch { return; }
        setIsEnabled(next === 1);
        onSaved?.({ ...initialAlert, enabled: next });
    }

    // A system alert can be edited but never switched off — the system must keep
    // noticing that its border router is down. What the user CAN switch off is
    // any of its actions, which is where all the noise actually comes from, so
    // nothing about this takes away control over being paged.
    const canDisable = !initialAlert?.is_system;

    // Hold (disable) / resume (enable) one ACTION. Unlike the record-level flag
    // above this is BUFFERED — it saves with the rest of the row and a Cancel
    // discards it. Writing an action's flag through immediately while its other
    // fields wait for Save would let Cancel leave the action switched off with
    // its edits thrown away. Matches every other sub-row disable in the app
    // (watch sources, routine actions, run lists).
    //
    // Offered on system alerts too: a switched-off action on a live system alert
    // is the state the System Monitor most needs to be able to report, because
    // nothing else in the UI shows it.
    function setActionEnabled(index, on) {
        setEditActions(prev => prev.map((a, i) => i === index ? { ...a, enabled: on ? 1 : 0 } : a));
    }

    // ── Save ────────────────────────────────────────────────────────────────
    async function saveEditor() {
        const name = nameValue.trim();
        if (!name) { onClose(); return; }
        setSaving(true);
        try {
            const msg = messageTemplate.trim() || null;
            const { priority: db_priority, is_emergency } = priorityToDb(priority);
            let saved;
            if (isNew) {
                const result = await send(COMMANDS.ALERT_CREATE, {
                    name, description: descValue.trim() || null,
                    priority: db_priority, is_emergency, message_template: msg,
                });
                for (const action of editActions) {
                    await send(COMMANDS.ALERT_ACTION_UPSERT, { alert_id: result.alert_id, ...action });
                }
                const { actions } = await send(COMMANDS.ALERT_GET, { alert_id: result.alert_id });
                saved = { ...initialAlert, alert_id: result.alert_id, name, description: descValue.trim() || null, priority: db_priority, is_emergency, message_template: msg, enabled: 1, is_system: 0, actions };
            } else {
                await send(COMMANDS.ALERT_UPDATE, {
                    alert_id: initialAlert.alert_id, name,
                    description: descValue.trim() || null, priority: db_priority, is_emergency, message_template: msg,
                });
                // Delete actions removed during editing
                const origIds = new Set((initialAlert.actions ?? []).map(a => a.action_id).filter(Boolean));
                const editIds = new Set(editActions.map(a => a.action_id).filter(Boolean));
                for (const id of origIds) {
                    if (!editIds.has(id)) await send(COMMANDS.ALERT_ACTION_DELETE, { action_id: id });
                }
                const savedActions = [];
                for (const action of editActions) {
                    const result = await send(COMMANDS.ALERT_ACTION_UPSERT, { alert_id: initialAlert.alert_id, ...action });
                    savedActions.push(result.action);
                }
                saved = { ...initialAlert, name, description: descValue.trim() || null, priority: db_priority, is_emergency, message_template: msg, enabled: isEnabled ? 1 : 0, actions: savedActions };
            }
            onSaved?.(saved);
        } catch {}
        finally { setSaving(false); }
        if (navGuardRef) navGuardRef.current = null;   // saved — bypass the dirty guard
        onClose();
    }

    // ── Action sub-form helpers ─────────────────────────────────────────────────

    function openAddActionForm() {
        setActionForm({ mode: 'add', draft: { action_type: null, target_users: 'all', target_role: null, user_id: null, audio_device_id: null, target_cid: null, sound_type: 'file', subject_template: '', sound_id: null, volume: 80 } });
    }

    function openEditActionForm(index) {
        setClosingActionIndex(null);
        const action = editActions[index];
        setActionForm({ mode: 'edit', index, draft: { ...action } });
    }

    function updateDraft(key, val) {
        setActionForm(prev => prev ? { ...prev, draft: { ...prev.draft, [key]: val } } : prev);
    }

    function cancelActionForm() {
        if (actionForm?.mode === 'add') { setActionForm(null); }
        else { setClosingActionIndex(actionForm?.index ?? null); }
    }

    function saveActionForm() {
        if (!actionForm) return;
        const { draft, mode, index } = actionForm;
        if (!draft.action_type) { setActionForm(null); return; }
        const Saved_ = stripUnusableFields(draft);
        if (mode === 'add') {
            setEditActions(prev => [...prev, { ...Saved_, _key: newKey('ak') }]);
        } else {
            setEditActions(prev => prev.map((a, i) => i === index ? { ...a, ...Saved_ } : a));
        }
        setActionForm(null);
    }

    function deleteActionAtIndex(index) {
        setEditActions(prev => prev.filter((_, i) => i !== index));
        setClosingActionIndex(null);
        setActionForm(null);
    }

    // ── Render: action form ───────────────────────────────────────────────────

    function renderActionForm() {
        if (!actionForm) return null;
        const { draft, mode } = actionForm;
        const isNewAction = mode === 'add';
        const canSave = !!draft.action_type;

        return (
            <div className="editor-form">
                <h4 className="mb-sm">{isNewAction ? t('alertedit.add_action') : t('alertedit.edit_action')}</h4>

                <div className="field">
                    <label className="dim">{t('alertedit.action_type')}</label>
                    <button className="sheet-trigger" onClick={() => setActionTypeSheetOpen(true)}>
                        {draft.action_type
                            ? <span>{ACTION_TYPE_OPTIONS.find(o => o.value === draft.action_type)?.label ?? draft.action_type}</span>
                            : <span className="sheet-trigger-placeholder">{t('alertedit.select_type')}</span>}
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                </div>

                {draft.action_type === 'app_notification' && (
                    <p className="dim font-sm my-xs mx-xs">
                        {t('alertedit.app_hint')}
                    </p>
                )}

                {draft.action_type === 'email' && (
                    <>
                        <div className="field">
                            <label className="dim">{t('alertedit.target')}</label>
                            <button className="sheet-trigger" onClick={() => setTargetSheetOpen(true)}>
                                <span>{TARGET_LABELS[draft.target_users] ?? draft.target_users}</span>
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                        {draft.target_users === 'role' && (
                            <div className="field">
                                <label className="dim">{t('alertedit.role')}</label>
                                <select value={draft.target_role ?? ''} onChange={e => updateDraft('target_role', e.target.value)}>
                                    <option value="">{t('alertedit.select_role')}</option>
                                    {ROLES.map(r => <option key={r} value={r}>{r}</option>)}
                                </select>
                            </div>
                        )}
                        {draft.target_users === 'specific' && (
                            <div className="field">
                                <label className="dim">{t('alertedit.user')}</label>
                                <select value={draft.user_id ?? ''} onChange={e => updateDraft('user_id', e.target.value || null)}>
                                    <option value="">{t('alertedit.select_user')}</option>
                                    {users.map(u => <option key={u.user_id} value={u.user_id}>{u.display_name || u.email}</option>)}
                                </select>
                            </div>
                        )}
                        <div className="field">
                            <label className="dim">{t('alertedit.subject')}</label>
                            <MessageInput
                                value={draft.subject_template ?? ''}
                                onChange={val => updateDraft('subject_template', val)}
                                placeholder={t('alertedit.subject_placeholder')}
                                rows={1}
                            />
                        </div>
                    </>
                )}

                {draft.action_type === 'audio' && (
                    <>
                        <div className="field">
                            <label className="dim">{t('alertedit.sound_type')}</label>
                            <button className="sheet-trigger" onClick={() => setSoundTypeSheetOpen(true)}>
                                <span style={{ textTransform: 'capitalize' }}>{draft.sound_type || 'file'}</span>
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                        <div className="field">
                            <label className="dim">{t('alertedit.annunciator')}</label>
                            <button className="sheet-trigger" onClick={() => setAnnunciatorSheetOpen(true)}>
                                {draft.target_cid
                                    ? <span>{annunciators.find(a => a.cid === draft.target_cid)?.label ?? draft.target_cid}</span>
                                    : <span className="sheet-trigger-placeholder">{t('alertedit.annunciator_default')}</span>
                                }
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                        {/* Only meaningful while nothing is named: once an alert
                            says WHICH speaker, the Pi-output choice it would
                            otherwise be derived from no longer decides anything,
                            and leaving both on screen invites setting one and
                            reading the other. */}
                        {!draft.target_cid && (
                        <div className="field">
                            <label className="dim">{t('alertedit.audio_device')}</label>
                            <button className="sheet-trigger" onClick={() => setAudioDeviceSheetOpen(true)}>
                                {draft.audio_device_id
                                    ? <span>{audioDevices.find(d => d.alsa_device === draft.audio_device_id)?.user_name ?? audioDevices.find(d => d.alsa_device === draft.audio_device_id)?.name ?? draft.audio_device_id}</span>
                                    : <span className="sheet-trigger-placeholder">{t('alertedit.all_devices_cap')}</span>
                                }
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                        )}
                        {draft.sound_type === 'file' && (
                            <div className="field">
                                <label className="dim">{t('alertedit.sound_file')}</label>
                                <select value={draft.sound_id ?? ''} onChange={e => updateDraft('sound_id', e.target.value || null)}>
                                    <option value="">{t('alertedit.select_sound')}</option>
                                    {sounds.map(s => <option key={s.sound_id} value={s.sound_id}>{s.name}</option>)}
                                </select>
                            </div>
                        )}
                        <div className="field">
                            <label className="dim">{t('alertedit.volume')} — {draft.volume ?? 80}</label>
                            <input type="range" min={0} max={100} step={1} value={draft.volume ?? 80}
                                onChange={e => updateDraft('volume', Number(e.target.value))} />
                        </div>
                    </>
                )}

                <div className="form-actions">
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={cancelActionForm}><CancelIcon /></button>
                    <button className="btn btn-icon" title={t('common.save')} onClick={saveActionForm} disabled={!canSave}><SaveIcon /></button>
                </div>
            </div>
        );
    }

    // ── Dirty tracking + unsaved-changes guard ────────────────────────────────
    const currentSig = `${nameValue.trim()}|${descValue.trim()}|${messageTemplate.trim()}|${priority}|${actionsSig(editActions)}`;
    const isDirty = open && (currentSig !== loadedSig.current || !!actionForm);

    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        bodyKey: 'alertedit.discard_body',
    });


    // ── Render ────────────────────────────────────────────────────────────────
    if (!open) return null;

    return (
        <Page open={open} title={isNew ? t('alertedit.title_new') : t('alertedit.title_edit')} onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={saveEditor} disabled={!isDirty || saving || !nameValue.trim()}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }>
            <main className="card-grid">
                <div className="editor-content">
                    {/* Disabled state — indicator + the Enable control, above
                        everything else so it can't be missed. */}
                    <DisabledBanner
                        disabled={!isNew && !isEnabled}
                        message={t('disabled.alert')}
                        onEnable={toggleEnabled}
                    />

                    {/* Name + description */}
                    <div className="separator-line">
                        <div className="field">
                            <label className="font-sm dim">{t('common.name')}</label>
                            <NameInput value={nameValue} onChange={setNameValue} placeholder={t('alertedit.name_placeholder')} autoFocus={isNew} />
                        </div>
                        <div className="field">
                            {/* Plain prose, not a template — no token picker, so it uses
                                the same AutoTextarea the watch/routine editors do. */}
                            <label className="font-sm dim">{t('alertedit.description')}</label>
                            <AutoTextarea value={descValue}
                                onChange={e => setDescValue(e.target.value)}
                                placeholder={t('alertedit.desc_placeholder')} minRows={1} />
                        </div>
                    </div>

                    {/* Priority */}
                    <div className="separator-line">
                        <div className="field">
                            <label className="dim">{t('alertedit.priority')}</label>
                            <button className="sheet-trigger" onClick={() => setPrioritySheetOpen(true)}>
                                <span>{t('priority.' + priority)}</span>
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                    </div>

                    {/* Shared message template */}
                    <div className="separator-line">
                        <div className="field">
                            <label className="dim">{t('alertedit.message')}</label>
                            <MessageInput
                                value={messageTemplate}
                                onChange={setMessageTemplate}
                                placeholder={t('alertedit.message_placeholder', { token: '{source_device_name}' })}
                                rows={2}
                            />
                        </div>
                    </div>

                    {/* Actions section */}
                    <div className="separator-line">
                        <div className="section-header">
                            <div className="name font-lg dim">
                                {t('alertedit.actions')}
                                {!actionForm && (
                                    <button className="btn btn-icon btn-icon--small" onClick={openAddActionForm} title={t('alertedit.add_action')}>
                                        <AddIcon />
                                    </button>
                                )}
                            </div>
                        </div>

                        {editActions.length === 0 && !actionForm && (
                            <p className="detail-empty">{t('alertedit.no_actions')}</p>
                        )}

                        {editActions.map((action, index) => {
                            const isEditing  = actionForm?.mode === 'edit' && actionForm.index === index;
                            const isClosingA = closingActionIndex === index;
                            const drawerOpen = isEditing && !isClosingA;
                            const showForm   = isEditing || isClosingA;

                            return (
                                <div key={action._key ?? action.action_id ?? index}>
                                    <SwipeRow className="item-row"
                                        disabled={!!actionForm}
                                        onDelete={() => setPendingDeleteIdx(index)}
                                        onDisable={action.enabled !== 0 ? () => setActionEnabled(index, false) : undefined}
                                        onEnable={action.enabled === 0 ? () => setActionEnabled(index, true)  : undefined}
                                        open={action.enabled === 0}>
                                        <div className="item-header">
                                            <span className="font-md flex-1 pointer"
                                                onClick={() => {
                                                    if (isEditing) { setClosingActionIndex(index); }
                                                    else if (!actionForm) { setClosingActionIndex(null); openEditActionForm(index); }
                                                }}>
                                                {(ACTION_TYPE_OPTIONS.find(o => o.value === action.action_type)?.label ?? action.action_type ?? 'unknown').toUpperCase()}
                                            </span>
                                        </div>
                                        <div className="pl-xs">
                                            <span className="font-sm dim">{actionSummary(action, users, audioDevices, t, annunciators)}</span>
                                        </div>
                                    </SwipeRow>
                                    <div
                                        className={`drawer--inline${drawerOpen ? ' open' : ''}`}
                                        onTransitionEnd={() => {
                                            if (isClosingA) { setActionForm(null); setClosingActionIndex(null); }
                                        }}
                                    >
                                        <div className="drawer-body">
                                            {showForm && renderActionForm()}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}

                        {actionForm?.mode === 'add' && (
                            <div className="drawer--inline open">
                                <div className="drawer-body">{renderActionForm()}</div>
                            </div>
                        )}
                    </div>

                    {/* A system alert can be neither deleted nor disabled, so it
                        gets no footer at all — both of the footer's controls are
                        things it must refuse. It was previously rendered here
                        WITH the Disable button (only Delete was withheld), which
                        is how a system alert could be switched off from the one
                        screen that never showed the card's guard. */}
                    {!isNew && canDisable && (
                        <EditorFooter
                            send={send}
                            command={COMMANDS.ALERT_DELETE}
                            idParams={{ alert_id: initialAlert.alert_id }}
                            itemName={nameValue || initialAlert?.name}
                            label={t('alertedit.delete')}
                            title={t('alerts.delete_title')}
                            probe={false}
                            enabled={isEnabled}
                            onDisable={toggleEnabled}
                            navGuardRef={navGuardRef}
                            onDeleted={() => onDeleted?.(initialAlert.alert_id)}
                        />
                    )}
                </div>
            </main>

            {/* Discard unsaved changes */}
            {dirtyModal}

            {/* Action delete confirm */}
            <ModalConfirm
                open={pendingDeleteIdx != null}
                title={t('alertedit.delete_action_title')}
                body={pendingDeleteIdx != null
                    ? t('alertedit.delete_action_body', { summary: actionSummary(editActions[pendingDeleteIdx] ?? {}, users, audioDevices, t, annunciators) })
                    : ''}
                confirmLabel={t('common.delete')}
                danger={true}
                onConfirm={() => { deleteActionAtIndex(pendingDeleteIdx); setPendingDeleteIdx(null); }}
                onCancel={() => setPendingDeleteIdx(null)}
            />

            {/* Bottom sheets */}
            <BottomSheet
                open={prioritySheetOpen}
                title={t('alertedit.priority')}
                options={PRIORITY_OPTIONS}
                value={priority}
                onSelect={v => { setPriority(v); setPrioritySheetOpen(false); }}
                onClose={() => setPrioritySheetOpen(false)}
                showCancel
            />
            <BottomSheet
                open={actionTypeSheetOpen}
                title={t('alertedit.action_type')}
                options={ACTION_TYPE_OPTIONS}
                value={actionForm?.draft?.action_type ?? null}
                onSelect={v => { updateDraft('action_type', v); setActionTypeSheetOpen(false); }}
                onClose={() => setActionTypeSheetOpen(false)}
                showCancel
            />
            <BottomSheet
                open={targetSheetOpen}
                title={t('alertedit.target')}
                options={TARGET_OPTIONS}
                value={actionForm?.draft?.target_users ?? 'all'}
                onSelect={v => { updateDraft('target_users', v); updateDraft('target_role', null); updateDraft('user_id', null); setTargetSheetOpen(false); }}
                onClose={() => setTargetSheetOpen(false)}
                showCancel
            />
            <BottomSheet
                open={audioDeviceSheetOpen}
                title={t('alertedit.audio_device')}
                options={[
                    { value: '', label: t('alertedit.all_devices_cap') },
                    ...audioDevices.map(d => ({ value: d.alsa_device, label: d.user_name || d.name })),
                ]}
                value={actionForm?.draft?.audio_device_id ?? ''}
                onSelect={v => { updateDraft('audio_device_id', v || null); setAudioDeviceSheetOpen(false); }}
                onClose={() => setAudioDeviceSheetOpen(false)}
                showCancel
            />
            <BottomSheet
                open={annunciatorSheetOpen}
                title={t('alertedit.annunciator')}
                options={[
                    { value: '', label: t('alertedit.annunciator_default') },
                    ...annunciators.map(a => ({ value: a.cid, label: a.label })),
                ]}
                value={actionForm?.draft?.target_cid ?? ''}
                // Naming a speaker retires the derived one: clearing
                // audio_device_id at the same moment keeps the row saying one
                // thing, so nothing later has to work out which of the two won.
                onSelect={v => {
                    updateDraft('target_cid', v || null);
                    if (v) updateDraft('audio_device_id', null);
                    setAnnunciatorSheetOpen(false);
                }}
                onClose={() => setAnnunciatorSheetOpen(false)}
                showCancel
            />
            <BottomSheet
                open={soundTypeSheetOpen}
                title={t('alertedit.sound_type')}
                options={SOUND_TYPE_OPTIONS}
                value={actionForm?.draft?.sound_type ?? 'file'}
                onSelect={v => { updateDraft('sound_type', v); setSoundTypeSheetOpen(false); }}
                onClose={() => setSoundTypeSheetOpen(false)}
                showCancel
            />
        </Page>
    );
}
