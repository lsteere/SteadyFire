// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _disabledBanner.jsx — "this record is disabled" strip for full-screen editors
// ============================================================================
// Renders nothing while the record is enabled; when it isn't, it sits at the
// very top of the editor content and says so — in words, not just a colour,
// and paired with the pause glyph the cards already use for the same state.
// The message states the CONSEQUENCE ("will not fire") rather than restating
// the flag, because that is the part a user can act on.
//
// It also owns re-enabling: the Enable button lives here, where the eye already
// is, while <EditorFooter> owns the one-way Disable. Exactly one enable/disable
// control is on screen at a time, and neither direction needs a scroll hunt.
//
// Props:
//   disabled  — when false/undefined the whole component renders nothing
//   message   — the consequence line (e.g. "Disabled — this watch will not fire")
//   onEnable  — async () => void; omit to render an indicator with no control
// ============================================================================

import { useState } from 'react';
import { PauseIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function DisabledBanner({ disabled, message, onEnable = null }) {
    const { t } = useT();
    const [busy, setBusy] = useState(false);

    if (!disabled) return null;

    async function handleEnable() {
        if (busy) return;
        setBusy(true);
        try { await onEnable?.(); }
        finally { setBusy(false); }
    }

    return (
        <div className="disabled-banner">
            <PauseIcon />
            <span className="grow">{message}</span>
            {onEnable && (
                <button className="btn btn-secondary shrink-0" onClick={handleEnable} disabled={busy}>
                    {t('editcard.enable')}
                </button>
            )}
        </div>
    );
}
