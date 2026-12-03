// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pagePrivacy.jsx
// ============================================================================
// Privacy Policy: what this server keeps, what the browser keeps, and what
// leaves the server. Reached from "Privacy Policy ›" on the About page, and open
// to every signed-in user, like About.
//
// ★ FIXED TEXT, NOT A LIVE READ OF WHAT IS SWITCHED ON. Each outside service
// says "only if …" itself, so the page stays true on every server without
// reaching into the settings of six features. When a feature starts sending
// something new out of the server, its item here changes in the same commit —
// this page is the only place that claim is made.
//
// ★ THE PAGE IS THE POLICY. There is deliberately no PRIVACY.md beside
// DISCLAIMER.md, so there is one copy to keep true.
//
// Props:
//   open    — whether the page is visible
//   onClose — called when the page is dismissed

import Page         from '../parts/page.jsx';
import TextSections from '../parts/sectionText.jsx';
import { useT } from '../context/I18nContext.jsx';

// What stays: on the server, in the browser, and in the Android helper app.
const KEPT = [
    'privacy.server',
    'privacy.browser',
    'privacy.helper',
];

// What leaves the server, one item per outside service — and last, what the
// browser and the devices send on their own, which nothing here can see or stop.
const OUTSIDE = [
    'privacy.out_yolink',
    'privacy.out_matter',
    'privacy.out_email',
    'privacy.out_location',
    'privacy.out_updates',
    'privacy.out_remote',
    'privacy.out_ai',
    'privacy.out_speech',
    'privacy.out_browser',
    'privacy.out_devices',
];

export default function PrivacyPage({ open, onClose }) {
    const { t } = useT();

    return (
        <Page open={open} title={t('privacy.title')} onClose={onClose}>
            <main className="card-grid">

                {/* ── What stays ───────────────────────────────────────────── */}
                <div className="card">
                    <span className="font-md">{t('privacy.intro')}</span>
                    <div>
                        <TextSections keys={KEPT} />
                    </div>
                </div>

                {/* ── What leaves ──────────────────────────────────────────── */}
                <div className="card">
                    <div className="drawer-section-title font-lg dim">{t('privacy.outside_title')}</div>
                    <span className="font-md dim">{t('privacy.outside_intro')}</span>
                    <div>
                        <TextSections keys={OUTSIDE} />
                    </div>
                    <span className="font-md dim">{t('privacy.outside_policies')}</span>
                </div>

            </main>
        </Page>
    );
}
