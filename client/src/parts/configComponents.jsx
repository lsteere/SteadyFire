// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// configComponents.jsx
// ============================================================================
// The furniture every configuration page draws around its sections: the badge
// saying a restart is owed, the line naming what one section refused, and the
// heading that opens a section inside a card.
// (A section's own Save row is gone: a settings page has one header Save —
// SaveButton — design/Save_Rules_Design.md.)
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

/**
 * The heading that opens one section inside a settings card, under the card's
 * own drawer-divider (user, 2026-11-23). In line with the rows under it and in
 * the text colour, so it reads as their heading — it was dim and indented past
 * the rows, the look of the card's description, in ten places on System
 * Settings. Anything beside the words (an add button) goes in `children` too.
 */
export function SectionHeading({ children }) {
    return <div className="drawer-section-title font-sm row gap-sm px-md pt-sm mb-0">{children}</div>;
}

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
// `quiet`: the command sets up something optional rather than fixing a fault,
// so its message is not drawn as an error.
export function CommandFixBox({ msg, commands, quiet = false }) {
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
            <span className={quiet ? 'dim' : 'text-danger'}>{msg}</span>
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
