// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardAlert.jsx
// ============================================================================
// Alert summary card for the alerts list. Tapping it opens the full-screen
// editor (pageAlertEdit.jsx) via onOpenEdit; the card itself only renders the
// summary plus the enable / test / duplicate affordances.
//
// Built on <EditableCard>, which owns swipe-to-delete + status indicator +
// card menu + duplicate-confirm modal; this card supplies the summary content
// (priority/system badges, action count), the Test button, and the async
// toggle/duplicate bodies.
//
// Props:
//   alert        — alert summary (alert_id, name, enabled, is_emergency, …)
//
// A SYSTEM alert passes no onToggle and no swipe: it can be neither disabled
// nor deleted, only edited. Those are stated as two separate props on purpose —
// this card used to withhold `swipe` alone and get the disable rule for free,
// because canToggle happened to be derived from it. That made a rule about
// DISABLING depend on a prop about the DELETE gesture, so re-enabling swipe for
// any unrelated reason would have silently handed back a control the server
// refuses. The server is the authority (ALERT_UPDATE rejects `enabled` on a
// system alert); this just stops offering a button that cannot work.
//   send         — server comms function
//   onOpenEdit(alert) — open the editor page for this alert
//   onDelete(alert_id)  — request delete confirm in the parent
//   onUpdate(alert)     — patch the alert in the parent list (enable toggle)
//   onDuplicate(alert)  — append a duplicated alert to the parent list

import { useState } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { RunIcon, LockIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { PRIORITY_STYLE } from '../utils/priority.js';
import EditableCard from './_editableCard.jsx';
import { useT } from '../context/I18nContext.jsx';

function PriorityBadge({ priority }) {
    const { t } = useT();
    const s = PRIORITY_STYLE[priority] || PRIORITY_STYLE.normal;
    return (
        <span style={{ ...s, fontSize: 'var(--font-size-sm)', fontWeight: 'var(--font-weight-semibold)', padding: 'var(--space-xs) var(--space-sm)', borderRadius: 'var(--radius)' }}>
            {t('priority.' + priority)}
        </span>
    );
}

export default function CardAlert({ alert, send, onOpenEdit, onDelete, onUpdate, onDuplicate }) {
    const { t } = useT();
    const [testing, setTesting] = useState(false);

    const actionCount = alert.actions?.length ?? 0;

    async function handleToggle() {
        const next = alert.enabled ? 0 : 1;
        onUpdate?.({ ...alert, enabled: next });
        try { await send(COMMANDS.ALERT_UPDATE, { alert_id: alert.alert_id, enabled: next }); }
        catch { onUpdate?.({ ...alert, enabled: alert.enabled }); }
    }

    async function handleTest() {
        if (testing) return;
        setTesting(true);
        try { await send(COMMANDS.ALERT_TEST, { alert_id: alert.alert_id }); }
        finally { setTesting(false); }
    }

    async function duplicate() {
        const result = await send(COMMANDS.ALERT_CREATE, {
            name: t('common.copy_of', { name: alert.name }),
            description:      alert.description      ?? null,
            priority:         alert.is_emergency ? 'urgent' : (alert.priority ?? 'normal'),
            is_emergency:     alert.is_emergency     ?? 0,
            message_template: alert.message_template ?? null,
        });
        for (const action of (alert.actions ?? [])) {
            const { action_id, alert_id, ...rest } = action;
            await send(COMMANDS.ALERT_ACTION_UPSERT, { alert_id: result.alert_id, ...rest });
        }
        const { actions } = await send(COMMANDS.ALERT_GET, { alert_id: result.alert_id });
        onDuplicate?.({
            alert_id: result.alert_id, _local_key: `dup-${result.alert_id}`,
            name: t('common.copy_of', { name: alert.name }), description: alert.description ?? null,
            priority: alert.priority ?? 'normal', is_emergency: alert.is_emergency ?? 0,
            enabled: 1, is_system: 0, actions,
        });
    }

    return (
        <EditableCard
            saved={!!alert.alert_id}
            enabled={!!alert.enabled}
            name={alert.name}
            nameAccessories={<>
                {!!alert.is_system && <LockIcon size={ICON_SIZE_SM} />}
                {!!alert.is_emergency && <PriorityBadge priority="emergency" />}
                {!!alert.is_system && (
                    <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: 'var(--font-weight-semibold)', padding: 'var(--space-xs) var(--space-sm)', borderRadius: 'var(--radius)', background: 'var(--surface2)', color: 'var(--text-muted)' }}>{t('cardalert.system')}</span>
                )}
            </>}
            onOpen={() => { if (alert.alert_id) onOpenEdit(alert); }}
            onDelete={() => onDelete(alert.alert_id)}
            onToggle={alert.is_system ? undefined : handleToggle}
            onDuplicate={duplicate}
            duplicateTitle={t('cardalert.duplicate_title')}
            duplicateBody={t('watch.duplicate_body', { name: alert.name })}
            swipe={!alert.is_system}
            rightActions={alert.alert_id && (
                <button className="btn btn-icon" title={testing ? t('cardalert.testing') : t('serverconfig.test')}
                        onClick={handleTest} disabled={testing}><RunIcon /></button>
            )}
        >
            <div className="font-sm dim">
                {`(${t('cardroutine.action_count', { count: actionCount })})`}
            </div>
            {alert.description && (
                <div className="item-desc">
                    <span className="font-sm dim">{alert.description}</span>
                </div>
            )}
        </EditableCard>
    );
}
