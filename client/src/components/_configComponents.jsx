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

import { useT } from '../context/I18nContext.jsx';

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
