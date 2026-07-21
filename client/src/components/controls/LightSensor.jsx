// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controls/LightSensor.jsx
// ============================================================================
// Custom control for light sensor services on pageServiceDetail.jsx.
// Props: service, online, iconHeight
//
// SVG viewBox: 260 × 260. Default rendered height: 150px.
// Overlay position expressed as percentage of the SVG viewBox.

import { getServiceIcon } from '../../utils/Icons.jsx';

const SVG_W = 150;
const SVG_H = 150;

const OVERLAY = { system_name: 'MeasuredValue', x: 75, y: 75, color: 'var(--palette-gray-500)' };

export default function LightSensorControl({ service, online, iconHeight = 95 }) {

    const attrs  = service.primary_attrs ?? [];
    const height = iconHeight;
    const width  = Math.round(height * (SVG_W / SVG_H));

    const attr    = attrs.find(a => a.system_name === OVERLAY.system_name);
    const display = attr?.value != null ? String(attr.value) : null;

    // Scale font size down based on number of digits so it fits in the disc
    function getFontSize() {
        const len     = display ? String(display).replace(/[^\d]/g, '').length : 1;
        const isCard  = iconHeight <= 45;
        if (len <= 2) return isCard ? '0.8rem'  : 'calc(2rem * 1.0)';
        if (len <= 3) return isCard ? '0.7rem' : 'calc(1.6rem * 1.0)';
        if (len <= 4) return isCard ? '0.6rem'  : 'calc(1.2rem * 1.0)';
        return               isCard ? '0.5rem' : 'calc(0.9rem * 1.0)';
    }

    return (
        <div style={{ display: 'flex', justifyContent: 'center', padding: iconHeight >= 100 ? '12px 0 16px' : 0 }}>
            <div style={{ position: 'relative', width, height }}>
                <img
                    src={getServiceIcon(service, online ? 1 : 0)}
                    alt=""
                    style={{ width, height, objectFit: 'contain' }}
                />
                {display != null && (
                    <span
                        style={{
                            position:      'absolute',
                            left:          `${(OVERLAY.x / SVG_W) * 100}%`,
                            top:           `${(OVERLAY.y / SVG_H) * 100}%`,
                            transform:     'translate(-50%, -50%)',
                            color:         OVERLAY.color,
                            fontSize:      getFontSize(),
                            fontWeight:    'var(--font-weight-semibold)',
                            pointerEvents: 'none',
                        }}
                    >
                        {display}
                    </span>
                )}
            </div>
        </div>
    );
}
