// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useConfigSave — the header Save of a settings page that writes config.json
// ============================================================================
// Server Config, Matter Config and YoLink Config each send their changed
// settings as ONE system.config.set patch (design/Save_Rules_Design.md §4.2):
// the server refuses before it writes anything, writes once, and restarts at
// most once. What they share is the order around that call, decided here:
//
//   • a save that restarts the server ASKS FIRST — on a long page the card's
//     "Restart required" badge may be far off screen when Save is pressed, and
//     a restart takes every app in the house offline for a few seconds;
//   • then the write; a refusal stays on the page with its reason;
//   • then "Saved" — or "Saved. Server is restarting…", which is the only
//     notice of the restart anyone gets.
//
// Which saves restart is shared/ConfigRestart.js, the rule the server uses.
//
// Usage:
//     const { save, saving, restartModal } = useConfigSave({ saved, showToast });
//     save({ restarts: patchRestarts(patch, tz), write: async () => { … } });
//     …{restartModal}
// `warning` replaces what the restart question says, for a save that does more
// than restart (a new port: useServerMove.jsx).
// ============================================================================

import { useState } from 'react';
import ModalConfirm from '../parts/modalConfirm.jsx';
import { useT } from '../context/I18nContext.jsx';

export function useConfigSave({ saved, showToast }) {
    const { t } = useT();
    const [saving,  setSaving]  = useState(false);
    const [pending, setPending] = useState(null);   // the save waiting on the restart confirm

    async function run(write, restarts) {
        setSaving(true);
        try {
            await write();
            saved(restarts ? t('matter.restarting') : null);
        } catch (e) {
            showToast?.(e?.message || t('common.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    function save({ restarts, write, warning = null }) {
        if (restarts) setPending({ write, warning });
        else run(write, false);
    }

    const restartModal = (
        <ModalConfirm
            open={!!pending}
            title={t('serverconfig.restart_title')}
            body={pending?.warning ?? t('serverconfig.restart_body')}
            confirmLabel={t('serverconfig.restart_confirm')}
            onConfirm={() => { const { write } = pending; setPending(null); run(write, true); }}
            onCancel={() => setPending(null)}
        />
    );

    return { save, saving, restartModal };
}
