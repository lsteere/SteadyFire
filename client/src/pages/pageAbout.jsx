// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageAbout.jsx
// ============================================================================
// What this software is, where to get help with it, and whose it is. Three
// cards:
//   the software  the name, what it does, this server's name and version, and
//                 that version's release notes
//   Help          "Words and icons" (pageGlossary.jsx), the guides, then where
//                 to ask or report, which needs a GitHub account
//   Legal         the licence in plain words, the source code link, the
//                 third-party notices, "Terms of Use ›" (the disclaimer to
//                 read again, pageTerms.jsx), "Privacy Policy ›" (pagePrivacy.jsx)
//
// ★ OPEN TO EVERY SIGNED-IN USER (absent from pageAccess's PAGE_COMMAND). The
// AGPL s13 source offer is owed to every remote user, which is why it lives
// here rather than on the System Monitor, a page some accounts cannot open.
// The repository comes from the server (`source_repo`), because a fork running
// modified code points update_check.repo at its own; the bundle's REPO stands
// in only until that answer arrives.
//
// Upkeep facts — schema version, the update notice — stay on the System
// Monitor's System card. This page is about the software, not the box.
//
// Props:
//   open        — whether the page is visible
//   send        — WebSocket send function
//   onOpenTerms   — opens Terms of Use, handed the repository URL resolved here
//   onOpenPrivacy — opens the Privacy Policy
//   onOpenGlossary — opens Words and icons
//   onOpenPractice — opens Practice the gestures
//   onOpenHelperInstall — opens how to install the Android helper app
//   helperOffered — can this server pair through the Android helper app
//   helperState   — pairing.getAll's `helper`: is there a newer one
//   onClose     — called when the page is dismissed

import { useState, useEffect } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { NAME as BRAND, REPO } from '../../../shared/Brand.js';
import Page from '../parts/page.jsx';
import SectionHeader from '../parts/sectionHeader.jsx';
import { useUser } from '../context/UserContext.js';
import { useT }    from '../context/I18nContext.jsx';

// Under the repository. The bug form is the one CONTRIBUTING.md names, and a
// security problem has a private form of its own so it is not posted in public.
const GUIDE_LINKS = [
    { key: 'troubleshooting', path: 'blob/HEAD/TROUBLESHOOTING.md' },
    { key: 'optional',        path: 'blob/HEAD/OPTIONAL-FEATURES.md' },
];
// Asking and reporting need a GitHub account; the guides do not.
const ACCOUNT_LINKS = [
    { key: 'ask',             path: 'discussions' },
    { key: 'report',          path: 'issues/new?template=bug_report.md' },
    { key: 'security',        path: 'security/advisories/new' },
];

function ExternalLink({ href, children }) {
    return (
        <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent">
            {children}
        </a>
    );
}

export default function AboutPage({ open, send, onOpenTerms, onOpenPrivacy, onOpenGlossary, onOpenPractice, onOpenHelperInstall, helperOffered = false, helperState = null, onClose }) {
    const { t } = useT();
    const { user, settings } = useUser();
    const named = settings?.server_name;

    // Once per open, as the System Monitor does: system.info carries the
    // version and the source repository. Null until it answers, and the page
    // shows everything else meanwhile — none of it needs the server.
    const [info, setInfo] = useState(null);
    useEffect(() => {
        if (!open) return;
        let alive = true;
        send(COMMANDS.SYSTEM_INFO)
            .then(res => { if (alive) setInfo(res); })
            .catch(() => {});
        return () => { alive = false; };
    }, [send, open]);

    // HEAD is GitHub's name for the default branch, so the links hold for a
    // fork whose default is not `main`.
    const repoUrl = `https://github.com/${info?.source_repo ?? REPO}`;

    const helpLink = ({ key, path }) => (
        <div key={key} className="font-md">
            <ExternalLink href={`${repoUrl}/${path}`}>{t(`about.help_${key}`)}</ExternalLink>
        </div>
    );

    return (
        <Page open={open} title={t('about.title')} onClose={onClose}>
            <main className="card-grid">

                {/* ── The software ─────────────────────────────────────────── */}
                <div className="card">
                    <div className="col">
                        {/* The flame beside the name, as on Home. Decorative
                            (alt=""): the name beside it says what it is. */}
                        <h1 className="font-xl row"><img src="/icons/flame.svg" alt="" />{BRAND}</h1>
                        <span className="font-md">{t('about.what')}</span>
                        {(named || info?.app_version) && (
                            <div>
                                {named && (
                                    <div className="font-md">{t('about.server_line', { name: named })}</div>
                                )}
                                {info?.app_version && (
                                    <div className="font-md">{t('matter.version_line', { app: info.app_version })}</div>
                                )}
                            </div>
                        )}
                        {info?.app_version && (
                            <div className="font-md">
                                <ExternalLink href={`${repoUrl}/releases/tag/v${info.app_version}`}>{t('about.whats_new')}</ExternalLink>
                            </div>
                        )}
                        <span className="font-md dim">{t('about.beta')}</span>
                    </div>
                </div>

                {/* ── Help ─────────────────────────────────────────────────── */}
                <div className="card">
                    <SectionHeader title={t('about.help_title')} />
                    <div className="col">
                        <div className="font-md">
                            <a href="#" className="text-accent"
                               onClick={e => { e.preventDefault(); onOpenPractice(); }}>{t('practice.title')}</a>
                        </div>
                        <div className="font-md">
                            <a href="#" className="text-accent"
                               onClick={e => { e.preventDefault(); onOpenGlossary(); }}>{t('icons.title')}</a>
                        </div>
                        {GUIDE_LINKS.map(helpLink)}
                        {/* The Android helper app, for whoever may add a
                            device. On any device: the page says how to install
                            it on a phone. */}
                        {helperOffered && canRun(user, COMMANDS.BLUETOOTH_HELPER_PASS) && (
                            <div className="font-md">
                                <a href="#" className="text-accent"
                                   onClick={e => { e.preventDefault(); onOpenHelperInstall(); }}>{t('about.help_helper')}</a>
                                {helperState?.update && helperState.available && (
                                    <div className="dim">{t('helper_app.old', helperState)}</div>
                                )}
                            </div>
                        )}
                        <span className="font-md dim">{t('about.account_note')}</span>
                        {ACCOUNT_LINKS.map(helpLink)}
                    </div>
                </div>

                {/* ── Legal ────────────────────────────────────────────────── */}
                <div className="card">
                    <SectionHeader title={t('about.legal_title')} />
                    <div className="col">
                        <span className="font-md">{t('about.license')}</span>
                        <span className="font-md dim">{t('about.copyright')}</span>
                        <div className="font-md row wrap">
                            <ExternalLink href={repoUrl}>{t('about.source_link')}</ExternalLink>
                            <ExternalLink href={`${repoUrl}/blob/HEAD/THIRD_PARTY_LICENSES.md`}>{t('about.notices_link')}</ExternalLink>
                        </div>
                    </div>
                    <div
                        className="drawer-item drawer-item--spread"
                        onClick={() => onOpenTerms(repoUrl)}
                    >
                        <span>{t('terms.title')}</span>
                        <span className="font-lg dim">›</span>
                    </div>
                    <div
                        className="drawer-item drawer-item--spread"
                        onClick={onOpenPrivacy}
                    >
                        <span>{t('privacy.title')}</span>
                        <span className="font-lg dim">›</span>
                    </div>
                </div>

            </main>
        </Page>
    );
}
