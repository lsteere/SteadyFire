// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// buttonSave.jsx — an editor's header Save
// ============================================================================
// design/Save_Rules_Design.md: a page with Save in its header is an EDITOR —
// nothing on it is kept until Save is pressed. Every editor's header draws this
// one button. The icon is the one every press that keeps something wears
// (rule 5); what makes a page an editor is rendering THIS button.
//
// Props:
//   onSave   — the editor's save
//   ready    — there is something to save, and it may be saved
//   saving   — a save is in flight
//   title    — tooltip; defaults to "Save" (a new account's reads "Invite")
// ============================================================================

import { useT } from '../context/I18nContext.jsx';
import { SaveIcon } from '../utils/Icons.jsx';
import { useConnection } from '../context/ConnectionContext.js';

export default function SaveButton({ onSave, ready, saving = false, title }) {
    const { t } = useT();
    // Nothing can be kept while the server can't be reached; the draft stays,
    // and Save comes back with the connection (bannerConnection.jsx).
    const { stale } = useConnection() ?? {};
    return (
        <button className="btn btn-icon" title={title ?? t('common.save')}
                onClick={() => onSave()} disabled={saving || !ready || !!stale}>
            {saving ? '…' : <SaveIcon />}
        </button>
    );
}
