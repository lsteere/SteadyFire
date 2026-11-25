// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageTerms.jsx
// ============================================================================
// Terms of Use: the disclaimer a new user accepted, to read again. Reached from
// "Terms of Use ›" on the About page, and open to every signed-in user, like
// About.
//
// The sections are sectionDisclaimer.jsx's, the same list the acceptance
// screen shows, so the text a person accepted is the text they come back to.
//
// Props:
//   open    — whether the page is visible
//   repoUrl — the repository About resolved (the server's source_repo), so the
//             full-disclaimer link names the same repository as About's
//             Source code link without asking the server a second time
//   onClose — called when the page is dismissed

import Page               from '../parts/page.jsx';
import DisclaimerSections from '../parts/sectionDisclaimer.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function TermsPage({ open, repoUrl, onClose }) {
    const { t } = useT();

    return (
        <Page open={open} title={t('terms.title')} onClose={onClose}>
            <main className="card-grid">
                <div className="card">
                    <div className="drawer-section-title font-lg dim">{t('terms.disclaimer_title')}</div>
                    <div>
                        <DisclaimerSections />
                    </div>
                    {/* HEAD is GitHub's name for the default branch, so the link
                        holds for a fork whose default is not `main`. */}
                    <span className="font-md">
                        <a
                            href={`${repoUrl}/blob/HEAD/DISCLAIMER.md`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-accent"
                        >
                            {t('terms.disclaimer_link')}
                        </a>
                    </span>
                </div>
            </main>
        </Page>
    );
}
