// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardDiscovered.jsx
// ============================================================================
// One "waiting to be added" device row, rendered inside the New Devices card by
// cardDiscovery.jsx. Informational, not a fault — a neutral row with NO
// data-status tint; the meaning is carried by the section header and, for a
// device shared from another ecosystem, the amber SHARED tag (per
// design/Discovery_Design.md §4.2). Text at full width, buttons on a line below,
// reusing existing classes only.

import { useT } from '../context/I18nContext.jsx';

export default function CardDiscovered({ device, onAdd, onDismiss }) {
    const { t } = useT();

    // "SHARED · Eve Systems · Occupancy Sensor" — any part may be absent (BLE
    // gives thinner metadata; vendor may be unknown), so filter before joining.
    const subline = [device.vendor_name, device.type_name].filter(Boolean).join(' · ');

    // The buttons have a line of their own: beside the text, two of them left a
    // phone too little width for the name.
    return (
        <div className="drawer-item drawer-item--stack">
            <div className="col gap-xs" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <span className="font-md">{device.display_name}</span>
                {(device.is_open_window || subline) && (
                    <span className="font-sm dim">
                        {device.is_open_window && (
                            <span className="text-attention">{t('discovery.shared_tag')}</span>
                        )}
                        {device.is_open_window && subline && ' · '}
                        {subline}
                    </span>
                )}
                {device.pairing_instruction && (
                    <span className="font-xs dim">{device.pairing_instruction}</span>
                )}
            </div>
            <div className="row gap-sm ml-auto">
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
