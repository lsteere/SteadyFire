// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// bannerRestored.jsx — Home: "this server is running from its backup disk"
// ============================================================================
// design/Backup_Design.md §9. Shown to EVERYONE who can see Home, not only
// admins: anything anyone changed after the copy was made is missing, and the
// person who notices a routine they edited yesterday is gone is rarely the
// admin. Only "Make this the main system" is admin-gated.
//
// Props:
//   notice — system.status `backup_restored`: { disk_id, copied_at } | null
//   send   — WebSocket send
// ============================================================================

import { useState } from 'react';
import { COMMANDS }  from '../../../shared/Shared.js';
import { useUser }   from '../context/UserContext.js';
import { useT }      from '../context/I18nContext.jsx';
import Gate          from './gate.jsx';
import ModalConfirm  from './modalConfirm.jsx';
import SectionHeader from './sectionHeader.jsx';
import { SectionError } from './configComponents.jsx';
import { formatDateTime } from '../utils/display.js';

export default function RestoredBanner({ notice, send }) {
    const { t }        = useT();
    const { settings } = useUser();
    const [confirming, setConfirming] = useState(false);
    const [done,  setDone]  = useState(false);
    const [error, setError] = useState('');

    if (!notice || done) return null;

    async function makeMain() {
        setConfirming(false); setError('');
        try {
            await send(COMMANDS.SYSTEM_BACKUP_FORGET, { id: notice.disk_id });
            setDone(true);
        } catch (e) { setError(e?.message || t('serverconfig.backup_failed')); }
    }

    return (
        <div className="card">
            <SectionHeader title={`⚠ ${t('home.backup_restored_title')}`} />
            <div className="drawer-item drawer-item--stack">
                <span className="font-md">
                    {notice.copied_at
                        ? t('home.backup_restored_body', { when: formatDateTime(notice.copied_at, settings) })
                        : t('home.backup_restored_body_undated')}
                </span>
                <span className="font-md">{t('home.backup_restored_warning')}</span>
                <Gate run={COMMANDS.SYSTEM_BACKUP_FORGET}>
                    <button className="btn btn-secondary font-md py-xs px-lg" onClick={() => setConfirming(true)}>
                        {t('home.backup_restored_make_main')}
                    </button>
                </Gate>
                <SectionError msg={error} />
            </div>

            <ModalConfirm
                open={confirming}
                title={t('home.backup_restored_make_main')}
                body={t('home.backup_restored_make_main_body')}
                confirmLabel={t('home.backup_restored_make_main')}
                danger={false}
                onConfirm={makeMain}
                onCancel={() => setConfirming(false)}
            />
        </div>
    );
}
