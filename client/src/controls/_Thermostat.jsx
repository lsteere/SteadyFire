// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controls/Thermostat.jsx
// ============================================================================
// Custom control for thermostat services, on the card leaf and the service page.
// Props: service, online, send, variant ('card' | 'detail'), iconHeight?
//
// The setpoint arrows are DETAIL-ONLY: a 45px card leaf has no room to hit them,
// and the card is a summary. That gate reads `variant`, never a pixel height.
//
// SVG viewBox: 260 × 200. Default rendered height: 150px (width: 195px).
// Overlay positions are expressed as percentages of the SVG viewBox.

import { useUser }                          from '../context/UserContext.js';
import { useT }                             from '../context/I18nContext.jsx';
import { formatAttributeValue } from '../utils/display.js';
import { ServiceImage, CARD_ICON_HEIGHT }   from '../parts/deviceComponents.jsx';
import { SetpointArrowIcon }                from '../utils/Icons.jsx';
import { COMMANDS }                         from '../../../shared/Shared.js';

// ⚠ THESE COORDINATES ARE PINNED TO THE TYPE'S ARTWORK. The picture comes from
// endpoint_type_dict.service_image for this endpoint type (via ServiceImage →
// Icons.serviceImageKey), but the overlay positions below are literals measured
// against that one drawing. Point the catalog row at a differently-proportioned
// image and the overlays land in the wrong places — a picture with numbers on
// it, no error. Changing the image for a type with a custom control means
// re-measuring here. Per-SERVICE overrides can't do this: pageDeviceDetail
// withholds that setting for types a control renders (canPickServiceImage).

const SVG_W = 260;
const SVG_H = 200;

// Attribute value overlays — x/y are SVG coordinates (viewBox 260×200)
const OVERLAYS = [
    // label_key, not a label: this list is module-level, where t() cannot be
    // called. The component resolves it at render.
    { system_name: 'LocalTemperature',        x: 135, y: 129, fontSize: '2.5rem',  color: 'var(--palette-artwork-ink)',   label_key: 'thermostat.current_temp' },
    { system_name: 'OccupiedHeatingSetpoint', x: 92,  y: 48,  fontSize: '1.50rem', color: 'var(--setpoint-heat)',  label_key: 'thermostat.heat_to'      },
    { system_name: 'OccupiedCoolingSetpoint', x: 174, y: 48,  fontSize: '1.50rem', color: 'var(--setpoint-cool)', label_key: 'thermostat.cool_to'      },
];

// Up/down arrow button pairs — x/y are the centre point between the two arrows
const SETPOINT_CONTROLS = [
    { system_name: 'OccupiedHeatingSetpoint', x: 23,  y: 52, color: 'var(--setpoint-heat)', label_key: 'thermostat.heat_to' },
    { system_name: 'OccupiedCoolingSetpoint', x: 235, y: 52, color: 'var(--setpoint-cool)', label_key: 'thermostat.cool_to' },
];

export default function ThermostatControl({ service, online, variant = 'detail', iconHeight, send }) {
    const { settings } = useUser();
    const { t } = useT();

    const isDetail = variant !== 'card';
    const attrs    = service.primary_attrs ?? [];
    const height   = iconHeight ?? (isDetail ? 150 : CARD_ICON_HEIGHT);
    const width    = Math.round(height * (SVG_W / SVG_H));

    function getAttrValue(system_name) {
        return attrs.find(a => a.system_name === system_name)?.value ?? null;
    }

    // Setpoints step ONE WHOLE degree in the user's displayed unit per tap (so a
    // °F user sees the number change by exactly 1 each press, never a fractional
    // °F from a 0.5 °C step). Values are stored in °C, so we convert to the shown
    // unit, snap to a whole displayed degree, step, and convert back.
    const isF     = settings?.temperature === 'F';
    const toShown = c => isF ? (c * 9 / 5) + 32 : c;
    const toC     = d => isF ? (d - 32) * 5 / 9 : d;
    const steppedC = (attr, dir) => toC(Math.round(toShown(attr.value ?? 0)) + dir);

    // How far a setpoint may travel, in °C. TWO constraints, both real: the
    // device's absolute limits, and — when the thermostat reports one — the
    // MinSetpointDeadBand it insists on keeping between heat and cool. Only the
    // first was applied before, so heat could be walked straight past cool.
    //
    // The deadband is honoured only when the device actually reports it. That
    // report is what says the AUTO feature exists and the gap is enforced; a
    // heat-only or cool-only thermostat has no second setpoint to collide with.
    //
    // ⚠ MinSetpointDeadBand arrives in whole degrees only because migration
    // 2069 gives it multiplier 0.1 — the Matter attribute is int8s counted in
    // 0.1 °C steps (spec default 20 = 2.0 °C). Read raw it clamps by ten times
    // too much, and both setpoints freeze.
    function setpointBounds(attr) {
        const isHeat = attr.system_name === 'OccupiedHeatingSetpoint';
        let minC = getAttrValue(isHeat ? 'AbsMinHeatSetpointLimit' : 'AbsMinCoolSetpointLimit');
        let maxC = getAttrValue(isHeat ? 'AbsMaxHeatSetpointLimit' : 'AbsMaxCoolSetpointLimit');

        const bandC  = getAttrValue('MinSetpointDeadBand');
        const otherC = getAttrValue(isHeat ? 'OccupiedCoolingSetpoint' : 'OccupiedHeatingSetpoint');
        if (bandC !== null && otherC !== null) {
            const edgeC = isHeat ? otherC - bandC : otherC + bandC;
            if (isHeat) maxC = maxC === null ? edgeC : Math.min(maxC, edgeC);
            else        minC = minC === null ? edgeC : Math.max(minC, edgeC);
        }
        return { minC, maxC };
    }

    function adjustSetpoint(attr, dir) {
        if (!online || !send) return;
        const { minC, maxC } = setpointBounds(attr);
        const nextC = steppedC(attr, dir);
        if (minC !== null && nextC < minC - 1e-6) return;
        if (maxC !== null && nextC > maxC + 1e-6) return;
        // Plain °C. The server scales to the wire (ValueResolver.toWire, which
        // divides by the attribute's multiplier and rounds); doing it here too
        // sent 2100 for 21 °C, which the device rejected as out of range — a
        // dead arrow, no error anywhere.
        send(COMMANDS.CLUSTER_SET_STATE, {
            cluster_cid:  attr.cluster_cid,
            attribute_id: attr.attribute_id,
            value:        nextC,
        }).catch(() => {});
    }

    function isAtLimit(attr, dir) {
        const { minC, maxC } = setpointBounds(attr);
        const nextC = steppedC(attr, dir);
        if (dir > 0 && maxC !== null && nextC > maxC + 1e-6) return true;
        if (dir < 0 && minC !== null && nextC < minC - 1e-6) return true;
        return false;
    }

    // Dimmed whenever a press would do nothing: offline, or at the limit.
    const arrowStyle = (color, disabled) => ({
        background:   'none',
        border:       'none',
        cursor:       disabled ? 'default' : 'pointer',
        color,
        display:      'flex',
        padding:      2,
        opacity:      disabled ? 0.4 : 1,
    });

    return (
        <div style={{ display: 'flex', justifyContent: 'center', padding: isDetail ? '12px 0 16px' : 0 }}>
            <div style={{ position: 'relative', width, height }}>
                <ServiceImage svc={service} online={online} width={width} height={height} />

                {/* ── Attribute value overlays ── */}
                {OVERLAYS.map(({ system_name, x, y, fontSize, color, label_key }) => {
                    const attr = attrs.find(a => a.system_name === system_name);
                    if (!attr || attr.value == null) return null;
                    const display = formatAttributeValue(attr.value, attr.type, settings, attr.precision)
                                 ?? attr.display_value
                                 ?? String(attr.value);
                    return (
                        <div
                            key={system_name}
                            style={{
                                position:      'absolute',
                                left:          `${(x / SVG_W) * 100}%`,
                                top:           `${(y / SVG_H) * 100}%`,
                                transform:     'translate(-50%, -50%)',
                                display:       'flex',
                                flexDirection: 'column',
                                alignItems:    'center',
                                pointerEvents: 'none',
                            }}
                        >
                            <span style={{ color, fontSize: isDetail ? fontSize : `calc(${fontSize} * 0.4)`, fontWeight: 600 }}>
                                {display.replace(/[°℃℉].*/, '')}
                                <span style={{ fontSize: '55%', verticalAlign: 'super' }}>
                                    {display.match(/[°℃℉].*/)?.[0] ?? ''}
                                </span>
                            </span>
                            {isDetail && (
                                <span style={{ color, fontSize: '0.65rem', fontWeight: 400 }}>
                                    {t(label_key)}
                                </span>
                            )}
                        </div>
                    );
                })}

                {/* ── Up/down arrow controls — detail page only, never on the
                    compact card leaf. Gated on `variant`, not just `send`: the
                    card passes send too, for other controls. ── */}
                {send && isDetail && SETPOINT_CONTROLS.map(({ system_name, x, y, color, label_key }) => {
                    const attr = attrs.find(a => a.system_name === system_name);
                    if (!attr) return null;
                    const gap = isDetail ? 11 : 5;
                    const pctX = `${(x / SVG_W) * 100}%`;
                    return (
                        <div
                            key={system_name}
                            style={{
                                position:       'absolute',
                                left:           pctX,
                                top:            `${(y / SVG_H) * 100}%`,
                                transform:      'translate(-50%, -50%)',
                                display:        'flex',
                                flexDirection:  'column',
                                alignItems:     'center',
                                gap:            gap * 2,
                                // Doubled gap splits evenly above & below center; push the
                                // whole control down by gap/2 so the up arrow stays put and
                                // only the down arrow drops.
                                marginTop:      gap / 2,
                            }}
                        >
                            {[1, -1].map(dir => {
                                const disabled = !online || isAtLimit(attr, dir);
                                return (
                                    <button
                                        key={dir}
                                        type="button"
                                        style={arrowStyle(color, disabled)}
                                        disabled={disabled}
                                        aria-label={t(dir > 0 ? 'slider.increase' : 'slider.decrease', { label: t(label_key) })}
                                        onClick={() => adjustSetpoint(attr, dir)}
                                    >
                                        <SetpointArrowIcon down={dir < 0} tone="inherit" />
                                    </button>
                                );
                            })}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
