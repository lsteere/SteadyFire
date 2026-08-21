// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _discoverySection.jsx
// ============================================================================
// The "Newly Discovered Devices" section — devices advertising themselves as commissionable
// ("waiting to be added"). ONE reusable component consumed by BOTH pageHome and
// pageDevices, so the two surfaces can never drift; both render the same
// seen-set from the single discovery.list fetch held in App.jsx. Returns null
// when empty, so it costs nothing in the normal case (design/Discovery_Design.md
// §4.1). It is its own section, NOT a member of Current Issues — a device
// waiting to be paired is neither owned nor broken.

import CardDiscovered from '../cards/cardDiscovered.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function DiscoverySection({ devices, onAdd, onDismiss }) {
    const { t } = useT();
    if (!devices || devices.length === 0) return null;

    return (
        <>
            <div className="grid-section-header font-lg row">
                <span>{t('discovery.section_title')}</span>
                <span className="font-md dim">({devices.length})</span>
            </div>
            <div className="card">
                {devices.map(d => (
                    <CardDiscovered
                        key={d.discovery_id}
                        device={d}
                        onAdd={onAdd}
                        onDismiss={onDismiss}
                    />
                ))}
            </div>
        </>
    );
}
