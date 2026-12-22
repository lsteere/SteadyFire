// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// configComponents.jsx
// ============================================================================
// The furniture every configuration page draws around its sections: the badge
// saying a restart is owed, the line naming what one section refused, the
// heading that opens a section inside a card, and a setting's label with its ⓘ
// (FieldInfo), alone or beside a switch (ToggleRow).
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

import { useState, useId } from 'react';
import { useT } from '../context/I18nContext.jsx';
import { copyText } from '../utils/clipboard.js';
import { SUDOERS_FILE } from '../../../shared/Brand.js';
import HelpButton, { HelpBody } from './helpBody.jsx';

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

// A field label paired with an ⓘ info affordance. Tapping the ⓘ opens the shared
// help bottom-sheet with a concise, plain-English description of the setting.
// Used for every element on System Settings' Advanced card, and for Don't wait in the
// routine editor. `className` defaults to the dim small-caps label style; pass "" for a
// plain toggle-row label.
export function FieldInfo({ labelKey, descKey, labelVars = undefined, className = 'dim font-sm' }) {
    const { t } = useT();
    return (
        <span className={className} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-sm)' }}>
            {t(labelKey, labelVars)}
            <HelpButton title={t(labelKey, labelVars)}>
                <HelpBody lead={t(descKey)} />
            </HelpButton>
        </span>
    );
}

// A label + switch row. The association is EXPLICIT (htmlFor/id) and has to
// stay that way: a <label> forwards a click to its FIRST labelable descendant,
// and FieldInfo's ⓘ is a <button> — labelable, and earlier in the row than the
// checkbox. Implicit wrapping made every tap on the switch open the help sheet
// instead of toggling it. `checking` shows the switch busy while a protocol's
// switch-off is asked about (useProtocolSwitchOff).
export function ToggleRow({ labelKey, descKey, checked, onChange, disabled = false, checking = false }) {
    const id = useId();
    return (
        <label className="drawer-item drawer-item--spread" htmlFor={id}>
            <FieldInfo labelKey={labelKey} descKey={descKey} className="" />
            <span className={`toggle-switch${checking ? ' checking' : ''}`}>
                <input id={id} type="checkbox" checked={checked} onChange={onChange} disabled={disabled} />
                <span className="toggle-slider" />
            </span>
        </label>
    );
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
