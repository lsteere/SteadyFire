// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageHelperInstall.jsx
// ============================================================================
// How to install the Android helper app, and where to download it. Reached from
// About's Help card, its Getting Started card, and the Add Device sheet
// (parts/sheetHelper.jsx).
//
// ★ A page of the app, not a file of its own beside the download (user,
// 2027-01-02): it has the person's theme and a way back, and the helper's
// disclaimer and privacy text are the ones Terms of Use and Privacy show.
//
// Props:
//   open        — whether the page is visible
//   helperState — pairing.getAll's `helper`: is there a newer one
//   onClose     — called when the page is dismissed

import Page         from '../parts/page.jsx';
import TextSections from '../parts/sectionText.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { HELPER_DOWNLOAD } from '../utils/helperApp.js';

export default function HelperInstallPage({ open, helperState = null, onClose }) {
    const { t } = useT();
    const newer = helperState?.update && helperState.available;

    return (
        <Page open={open} title={t('helperinstall.title')} onClose={onClose}>
            <main className="card-grid">
                <div className="card">
                    <TextSections keys={['helperinstall.what']} />
                    {newer && <div className="font-md">{t('helper_app.old', helperState)}</div>}
                </div>

                {/* The disclaimer stands over the button, so it is met first. */}
                <div className="card">
                    <TextSections keys={['disclaimer.section_helper']} />
                    <div className="font-md dim">{t('helperinstall.shown_again')}</div>
                    <div className="row my-md mx-0">
                        <a className="btn btn-primary" href={HELPER_DOWNLOAD}>{t('helperinstall.download')}</a>
                    </div>
                </div>

                <div className="card">
                    <TextSections keys={[
                        'helperinstall.steps',
                        'helperinstall.samsung',
                        'helperinstall.after',
                        'helperinstall.updating',
                    ]} />
                </div>

                <div className="card">
                    <TextSections keys={['helperinstall.license', 'privacy.helper']} />
                </div>
            </main>
        </Page>
    );
}
