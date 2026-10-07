// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _configComponents.jsx
// ============================================================================
// The furniture every configuration page draws around its sections: the badge
// saying a restart is owed, the line naming what one section refused, and the
// row offering to save.
//
// ⚠ THESE WERE EIGHT COPIES ACROSS THREE PAGES, character for character —
// RestartBadge and SectionError in all three, SaveRow in two. They had not
// drifted yet, which is the only reason the copies could be collapsed rather
// than reconciled: a settings page that says "restart required" in one wording
// on the Matter tab and another on the YoLink tab is telling the user those are
// different states.
// ============================================================================

import { useState } from 'react';
import { useT } from '../context/I18nContext.jsx';
import { copyText } from '../utils/clipboard.js';
import { SUDOERS_FILE } from '../../../shared/Brand.js';

export function RestartBadge() {
    const { t } = useT();
    return (
        <span className="badge-warning ml-sm">
            {t('matter.restart_required')}
        </span>
    );
}

export function SectionError({ msg }) {
    if (!msg) return null;
    return (
        <div className="font-md text-danger py-xs px-0">
            {msg}
        </div>
    );
}

export function SaveRow({ dirty, saving, onSave, restarting }) {
    const { t } = useT();
    if (!dirty && !restarting) return null;
    return (
        <div className="row gap-md mt-xs">
            {dirty && (
                <button
                    className="btn btn-primary font-md py-xs px-lg"
                    onClick={onSave}
                    disabled={saving}
                >
                    {saving ? t('common.saving') : t('common.save')}
                </button>
            )}
            {restarting && (
                <span className="text-warning font-md">
                    {t('matter.restarting')}
                </span>
            )}
        </div>
    );
}

// The repair line for any PERMISSION_DENIED. The RULE is composed server-side
// from the commands the code actually runs (SYSTEM_CONFIG_GET.sudoers_rule);
// only the shell wrapper that installs it is built here. Hand-writing the rule
// client-side is how a hint ends up authorising something other than what sudo
// is refusing — the Thread dataset hint once named /usr/bin/ot-ctl, which does
// not exist. SUDOERS_FILE, not a literal: a drift from the path deploy/_lib.sh
// installs would only surface as a second, ignored sudoers file.
export function sudoersSetupCmd(sudoers_rule, os_user) {
    const rule = sudoers_rule || `${os_user || '<your-user>'} ALL=(root) NOPASSWD: …`;
    return `echo "${rule}" | sudo tee ${SUDOERS_FILE} && sudo chmod 0440 ${SUDOERS_FILE}`;
}

// A permission/setup failure the user fixes by pasting shell commands. Several
// places need this exact box — Bluetooth apply (denied), Bluetooth apply (unit
// not wired), the power actions, and the Thread dataset fetch — and they had
// grown separate copies of the same markup and inline styles.
export function CommandFixBox({ msg, commands }) {
    const { t } = useT();
    // Per command: null, 'copied', or 'failed' (then the person selects it).
    const [copied, setCopied] = useState({});
    async function copy(i, cmd) {
        const ok = await copyText(cmd);
        setCopied(prev => ({ ...prev, [i]: ok ? 'copied' : 'failed' }));
    }
    const size = commands.length > 1 ? 'var(--font-size-sm)' : 'var(--font-size-md)';
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)',
            background: 'var(--bg)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius-md)', padding: 'var(--space-md) var(--space-md)', fontSize: 'var(--font-size-md)' }}>
            <span className="text-danger">{msg}</span>
            {commands.map((cmd, i) => (
                <div key={i} className="row">
                    <code className="mono flex-1 dim" style={{ fontSize: size, wordBreak: 'break-all' }}>
                        {cmd}
                    </code>
                    <button
                        className="btn btn-secondary shrink-0 py-xs px-md"
                        style={{ fontSize: size }}
                        onClick={() => copy(i, cmd)}
                    >
                        {copied[i] === 'copied' ? t('common.copied') : t('common.copy')}
                    </button>
                </div>
            ))}
            {Object.values(copied).includes('failed') && (
                <span className="dim">{t('common.copy_failed')}</span>
            )}
        </div>
    );
}
