// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardDiscovered.jsx
// ============================================================================
// One "waiting to be added" device row, rendered inside the New Devices card by
// _discoverySection.jsx. Informational, not a fault — a neutral row with NO
// data-status tint; the meaning is carried by the section header and, for a
// device shared from another ecosystem, the amber SHARED tag (per
// design/Discovery_Design.md §4.2). Mirrors the Current Issues / Notifications
// row layout, reusing existing classes only.

import { useT } from '../context/I18nContext.jsx';

export default function CardDiscovered({ device, onAdd, onDismiss }) {
    const { t } = useT();

    // "Eve Systems · Occupancy Sensor" — either half may be absent (BLE gives
    // thinner metadata; vendor may be unknown), so filter before joining.
    const subline = [device.vendor_name, device.type_name].filter(Boolean).join(' · ');

    return (
        <div className="drawer-item drawer-item--spread">
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                <span className="font-md">
                    {device.is_open_window && (
                        <span className="font-xs text-amber mr-sm">{t('discovery.shared_tag')}</span>
                    )}
                    {device.display_name}
                </span>
                {subline && <span className="font-sm dim">{subline}</span>}
                {device.pairing_instruction && (
                    <span className="font-xs dim">{device.pairing_instruction}</span>
                )}
            </div>
            <div className="row gap-sm">
                {onDismiss && (
                    <button
                        className="btn btn-secondary font-sm py-xs px-md"
                        onClick={() => onDismiss(device.discovery_id)}
                    >
                        {t('discovery.dismiss')}
                    </button>
                )}
                {onAdd && (
                    <button
                        className="btn btn-primary font-sm py-xs px-md"
                        onClick={() => onAdd(device)}
                    >
                        {device.is_open_window ? t('discovery.accept_share') : t('discovery.add')}
                    </button>
                )}
            </div>
        </div>
    );
}
