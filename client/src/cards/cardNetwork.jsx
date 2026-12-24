// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardNetwork.jsx — the System Monitor's Network card
// ============================================================================
// The way in to the network map (pages/pageNetwork.jsx). It never opens in
// place: expanding it pushes the map's own page, because a map wants the whole
// screen and a card in one column of the grid cannot give it that (user
// decision). Kept a card, with the chevron every card has, so it sits among the
// Monitor's other cards and reads as one of them.
// ============================================================================

import { useNav } from '../context/NavContext.js';
import CollapseCard from '../parts/cardCollapse.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';

// What the map shows and how to read it — the card's ⓘ and the page's, one text.
export function NetworkHelp({ t }) {
    return (
        <HelpButton title={t('network.title')}>
            <HelpBody lead={t('help.network.lead')}>
                <HelpItem term={t('mesh.legend_lines')}      desc={t('help.network.lines')} />
                <HelpItem term={t('network.not_measured')}   desc={t('help.network.not_measured')} />
                <HelpItem term={t('network.role_cloud_any')} desc={t('help.network.cloud')} />
                <HelpItem term={t('mesh.unknown_border_router')} desc={t('help.mesh.border_router')} />
                <HelpItem term={t('mesh.role_router')}       desc={t('help.mesh.repeater')} />
                <HelpItem term={t('mesh.unknown_end_device_plural')} desc={t('help.mesh.unknown')} />
                <HelpItem term={t('mesh.weaker_end')}        desc={t('help.mesh.weaker_end')} />
                <HelpItem term={t('network.filters')}        desc={t('help.network.filters')} />
            </HelpBody>
        </HelpButton>
    );
}

export default function NetworkCard({ t }) {
    const nav = useNav();
    return (
        <CollapseCard
            title={t('network.title')}
            expanded={false}
            onToggle={() => nav?.onNetwork?.()}
            summaryBelow
            summary={<span className="dim font-sm">{t('network.summary')}</span>}
            help={<NetworkHelp t={t} />}
        />
    );
}
