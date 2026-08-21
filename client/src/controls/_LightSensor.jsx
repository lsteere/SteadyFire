// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controls/LightSensor.jsx
// ============================================================================
// Custom control for light sensor services, on the card leaf and the service page.
// Props: service, online, variant ('card' | 'detail'), iconHeight?
//
// SVG viewBox: 150 × 150. Default rendered height: 150px.
// Overlay position expressed as percentage of the SVG viewBox.

import { ServiceImage, CARD_ICON_HEIGHT } from '../parts/deviceComponents.jsx';

// ⚠ THESE COORDINATES ARE PINNED TO THE TYPE'S ARTWORK. The picture comes from
// endpoint_type_dict.service_image for this endpoint type (via ServiceImage →
// Icons.serviceImageKey), but the overlay positions below are literals measured
// against that one drawing. Point the catalog row at a differently-proportioned
// image and the overlays land in the wrong places — a picture with numbers on
// it, no error. Changing the image for a type with a custom control means
// re-measuring here. Per-SERVICE overrides can't do this: pageServiceDetail
// withholds that setting for types a control renders (canPickServiceImage).

const SVG_W = 150;
const SVG_H = 150;

const OVERLAY = { system_name: 'MeasuredValue', x: 75, y: 75, color: 'var(--palette-artwork-ink)' };

export default function LightSensorControl({ service, online, variant = 'detail', iconHeight }) {

    const isDetail = variant !== 'card';
    const attrs    = service.primary_attrs ?? [];
    const height   = iconHeight ?? (isDetail ? 95 : CARD_ICON_HEIGHT);
    const width    = Math.round(height * (SVG_W / SVG_H));

    const attr    = attrs.find(a => a.system_name === OVERLAY.system_name);
    const display = attr?.value != null ? String(attr.value) : null;

    // Scale font size down based on number of digits so it fits in the disc
    function getFontSize() {
        const len    = display ? String(display).replace(/[^\d]/g, '').length : 1;
        const isCard = !isDetail;
        if (len <= 2) return isCard ? '0.8rem'  : 'calc(2rem * 1.0)';
        if (len <= 3) return isCard ? '0.7rem' : 'calc(1.6rem * 1.0)';
        if (len <= 4) return isCard ? '0.6rem'  : 'calc(1.2rem * 1.0)';
        return               isCard ? '0.5rem' : 'calc(0.9rem * 1.0)';
    }

    return (
        <div style={{ display: 'flex', justifyContent: 'center', padding: isDetail ? '12px 0 16px' : 0 }}>
            <div style={{ position: 'relative', width, height }}>
                <ServiceImage svc={service} online={online} width={width} height={height} />
                {display != null && (
                    <span
                        style={{
                            position:      'absolute',
                            left:          `${(OVERLAY.x / SVG_W) * 100}%`,
                            top:           `${(OVERLAY.y / SVG_H) * 100}%`,
                            transform:     'translate(-50%, -50%)',
                            color:         OVERLAY.color,
                            fontSize:      getFontSize(),
                            fontWeight:    600,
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
