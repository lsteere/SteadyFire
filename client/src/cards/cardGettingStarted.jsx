// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardGettingStarted.jsx
// ============================================================================
// Getting Started — Home's cards for a new account, each one thing worth doing
// and the way there. Which of them show is useGettingStarted's answer; this
// only draws them. Renders nothing when there is nothing left to suggest.
//
// ★ Every card has Dismiss, and the heading has Hide all: an offer that cannot
// be turned down is an instruction, and some people are here for the Organizer
// alone.
//
// ProtocolLinks is also the empty Devices page's way forward (pageDevices.jsx),
// which is where somebody who dismissed the card here finds it again.
// ============================================================================

import { useUser }        from '../context/UserContext.js';
import { useNav }         from '../context/NavContext.js';
import { useT }           from '../context/I18nContext.jsx';
import SectionHeader      from '../parts/sectionHeader.jsx';
import { hasSubsystemRoute } from '../utils/subsystemRoutes.js';
import { protocolsToSetUp }  from '../hooks/useGettingStarted.js';

function LinkButton({ onClick, children }) {
    return <button className="btn btn-primary font-md py-xs px-lg" onClick={onClick}>{children}</button>;
}

/** "Set up Matter" · "Set up YoLink", while no protocol is on. */
export function ProtocolLinks({ onOpenSubsystem }) {
    const { t } = useT();
    const { user, settings } = useUser();
    return protocolsToSetUp(settings, user).map(P => (
        <LinkButton key={P.section} onClick={() => onOpenSubsystem(P.section)}>
            {t('gettingstarted.set_up', { protocol: P.protocol })}
        </LinkButton>
    ));
}

/**
 * @param {object[]|null} subsystems  SYSTEM_STATUS rows: an invite goes out by
 *                                    email, which a new install has not set up
 */
export default function GettingStartedSection({ guide, subsystems, onAddDevice, onOpenSubsystem }) {
    const { t } = useT();
    const { user, settings } = useUser();
    const nav = useNav() ?? {};
    if (guide.cards.length === 0) return null;

    // The protocol "Add Device" pairs for keeps its Wi-Fi details on its page.
    const pairing = (settings?.protocols ?? []).find(P => P.on && P.pairs_with_code);

    const needsEmail = (subsystems ?? []).some(s => s.key === 'email' && s.state === 'not_configured');

    const LINKS = {
        devices:   <ProtocolLinks onOpenSubsystem={onOpenSubsystem} />,
        organizer: <LinkButton onClick={nav.onOrganizer}>{t('menu.organizer')}</LinkButton>,
        add: (
            <>
                <LinkButton onClick={onAddDevice}>{t('devices.add_device')}</LinkButton>
                {pairing && hasSubsystemRoute(pairing.section, user) && (
                    <LinkButton onClick={() => onOpenSubsystem(pairing.section)}>{t('matter.wifi_section')}</LinkButton>
                )}
                {hasSubsystemRoute('border_router', user) && (
                    <LinkButton onClick={() => onOpenSubsystem('border_router')}>{t('matter.thread_section')}</LinkButton>
                )}
            </>
        ),
        location:  <LinkButton onClick={() => nav.onServerConfigSection('location')}>{t('serverconfig.home_location')}</LinkButton>,
        routines: (
            <>
                <LinkButton onClick={nav.onRoutineManager}>{t('menu.routines')}</LinkButton>
                <LinkButton onClick={nav.onWatchesManager}>{t('menu.watches')}</LinkButton>
            </>
        ),
        invite: (
            <>
                {needsEmail && (
                    <LinkButton onClick={() => onOpenSubsystem('email')}>{t('gettingstarted.set_up_email')}</LinkButton>
                )}
                <LinkButton onClick={nav.onUserAdmin}>{t('menu.user_admin')}</LinkButton>
            </>
        ),
    };

    return (
        <>
            <div className="grid-section-header font-lg row">
                <span>{t('gettingstarted.title')}</span>
                <button className="btn btn-secondary font-sm ml-auto py-xs px-sm" onClick={guide.hide}>
                    {t('gettingstarted.hide_all')}
                </button>
            </div>
            {guide.cards.map(key => (
                <div key={key} className="card">
                    <SectionHeader title={t(`gettingstarted.${key}_title`)}>
                        <button className="btn btn-secondary font-sm py-xs px-md shrink-0" onClick={() => guide.dismiss(key)}>
                            {t('discovery.dismiss')}
                        </button>
                    </SectionHeader>
                    <div className="drawer-item drawer-item--stack">
                        <span className="font-md">{t(`gettingstarted.${key}_body`)}</span>
                        {key === 'invite' && needsEmail && (
                            <span className="font-md">{t('gettingstarted.invite_needs_email')}</span>
                        )}
                        <div className="row gap-md wrap">{LINKS[key]}</div>
                    </div>
                </div>
            ))}
        </>
    );
}
