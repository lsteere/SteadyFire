// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _deviceComponents.jsx
// ============================================================================
// Shared device-related components used across multiple pages.

import { useState } from 'react';
import { getServiceIcon, getEndpointIcon, iconVariantSuffixes, ProtoBadge, ThreadBadge, WifiIcon, BatteryIndicator, DeviceIcon, GroupIcon, ScheduleIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { formatPascalCase } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { deviceLabel, primaryAttrText, isHotValue, qualifyLabel, pickIdentityAttr } from '../utils/helpers.js';
import { useUser } from '../context/UserContext.js';

// ----------------------------------------------------------------------------
// deviceOrGroupOption — single source of truth for "Device or Group" picklist
// option shape used by the watch and routine editors.
// Input entry (normalised, single shape):
//   { name, type?, location?, icon_name?, is_group?, cluster_group_cid?, node_cid?, endpoint_cid? }
// Output: { value, label, icon } consumable by BottomSheet.
//   • Group  → service image with a GroupIcon corner badge (falls back to plain
//              GroupIcon), label = name
//   • Device → service image (falls back to DeviceIcon), label = name [(location)]
//     (name is the deviceLabel — for a single-service device that IS the service
//     name, so appending the endpoint type as well just repeats it.) The
//     qualified form goes through helpers.qualifyLabel for a consistent punctuation.
// ----------------------------------------------------------------------------
// Shared comparator so every "Device or Group" picklist lists entries by
// name in ascending order (case-insensitive), with groups and devices
// interleaved alphabetically.
export const byDeviceName = (a, b) =>
    (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });

export function deviceOrGroupOption(entry) {
    if (entry.is_group) {
        return {
            value: entry.cluster_group_cid,
            label: entry.name,
            icon:  <ServiceOptionIcon
                       icon_name={entry.icon_name}
                       fallback={<GroupIcon />}
                       badge={<GroupIcon size={ICON_SIZE_SM} />}
                   />,
        };
    }
    return {
        value: entry.endpoint_cid ?? entry.node_cid,
        label: qualifyLabel(entry.name, entry.location),
        icon:  <ServiceOptionIcon icon_name={entry.icon_name} />,
    };
}

// Module-level set so it survives remounts — once an image 404s its URL is
// remembered and future mounts skip straight to the text fallback. Keyed by the
// fully-resolved image URL (NOT the bare icon_name): a service type has separate
// -hot.svg / -cold.svg variants, so keying by icon_name let one missing variant
// poison the other state too (a motion sensor lost its image entirely after a
// single hot-state 404). Per-URL keying confines the fallback to the variant
// that's actually missing.
const _missingIcons = new Set();

// ServiceOptionIcon — small picklist image of a service, mirroring the device
// card's icon. Falls back to `fallback` when there's no image or it 404s
// (remembered in _missingIcons so future mounts skip the broken fetch). An
// optional `badge` is overlaid in the bottom-right corner (used to mark groups).
export function ServiceOptionIcon({ icon_name, fallback = <DeviceIcon />, badge }) {
    const src = icon_name ? getEndpointIcon(icon_name, 0) : null;
    const [failed, setFailed] = useState(() => !!src && _missingIcons.has(src));
    if (!src || failed) return fallback;
    return (
        <span style={{ position: 'relative', display: 'inline-flex' }}>
            <img
                src={src}
                alt=""
                style={{ width: 30, height: 30, objectFit: 'contain' }}
                onError={() => { _missingIcons.add(src); setFailed(true); }}
            />
            {badge &&
                <span style={{
                    position: 'absolute', right: -3, bottom: -3,
                    display: 'inline-flex', borderRadius: 'var(--radius-round)',
                    background: 'var(--surface)', padding: 'var(--space-xs)',
                }}>{badge}</span>
            }
        </span>
    );
}

// ServiceOptionLabel — the collapsed-row counterpart to a service picklist
// option: the same cold service image (with a GroupIcon corner badge for
// groups) to the left of the selected label. Drop it inside a `sheet-trigger`
// so the closed picker mirrors the open list. Callers keep their own
// placeholder branch for the empty state.
export function ServiceOptionLabel({ icon_name, label, isGroup = false }) {
    return (
        <span className="row-inline">
            <ServiceOptionIcon
                icon_name={icon_name}
                fallback={isGroup ? <GroupIcon /> : <DeviceIcon />}
                badge={isGroup ? <GroupIcon size={ICON_SIZE_SM} /> : undefined}
            />
            {label}
        </span>
    );
}

// getWatchIcon — resolve the device-type image for a watch in a row or picker.
// Returns: the type image of the watch's first device source (group badge for
// group sources), or a schedule glyph for time-only watches. Builds through the
// shared deviceOrGroupOption so row and picker never diverge. Accepts optional
// serviceIconMap (endpoint_cid → icon_name) to avoid re-deriving from devices.
export function getWatchIcon(watch, groupIconByCid, serviceIconMap) {
    const src = (watch?.sources || []).find(s => s.target_cid);
    if (!src) return <ScheduleIcon />;
    if (src.target_type === 'group') {
        const colon     = src.target_cid.indexOf(':');
        const group_cid = colon >= 0 ? src.target_cid.slice(0, colon) : src.target_cid;
        return deviceOrGroupOption({ is_group: true, cluster_group_cid: group_cid, name: '',
            icon_name: groupIconByCid.get(group_cid) ?? null }).icon;
    }
    // target_cid is attribute-level — trim to the endpoint to find the service.
    const { endpoint_cid } = parseId(src.target_cid);
    const icon_name = serviceIconMap ? serviceIconMap.get(endpoint_cid) : null;
    return deviceOrGroupOption({ endpoint_cid, name: '',
        icon_name }).icon;
}

export function EndpointIcon({ svc, primaryAttr, onToggle, overlayText, iconHeight = 45, online, showValue = false }) {
    const { settings } = useUser();
    const [, bumpMissing] = useState(0);   // re-render when an image URL is marked missing

    // The IMAGE follows the identity attribute (is_identity — defaults to the
    // headline pick for unseeded types), while the value text below keeps
    // following primaryAttr (the headline). iconVariantSuffixes turns the
    // identity value into ordered variant candidates: a mapped symbol first
    // (PowerMode 'AC' → '-ac.svg'), then the classic hot/cold axis (explicit
    // hot_value, or online-hot for stateless / icon_always_hot types).
    const identityAttr = pickIdentityAttr(svc.primary_attrs) ?? primaryAttr;
    const suffixes     = iconVariantSuffixes(identityAttr,
        { iconAlwaysHot: !!svc.icon_always_hot, online });

    // Resolve EXACT image URLs per variant and key the missing-image cache by
    // URL, so a missing variant only falls back for its own state (see
    // _missingIcons note). The first candidate not known to 404 wins; when all
    // variants are missing we fall through to the text rendering.
    const candidates = svc.icon_name ? suffixes.map(sfx => getServiceIcon(svc, sfx)) : [];
    const src        = candidates.find(u => !_missingIcons.has(u)) ?? null;
    const showText   = !src;

    function handleError() {
        _missingIcons.add(src);
        bumpMissing(n => n + 1);
    }

    const toggleable = !!onToggle && !showText;
    const custom     = iconHeight !== 45;

    // No device-type image available → show the service's attribute value(s) in
    // place of the image (e.g. "72°", "45%", "Open"), coloured hot/cold like the
    // rest of the card. Falls back to the endpoint-type label only when there is
    // no value to show yet. primaryAttrText is the shared value-formatting helper.
    const valueText = showText ? primaryAttrText(primaryAttr, settings) : '';

    // When an image IS present, a measured reading (temperature, humidity,
    // illuminance … — attributes with no hot/cold concept, hot_value == null)
    // has nowhere to show. `showValue` opts the caller into a caption line
    // rendered directly BELOW the image, formatted by the same shared helper so
    // the card and the service page read identically. Boolean states (lights,
    // contacts, locks: hot_value 0/1) are excluded — their icon already tells
    // the story.
    const caption = (showValue && !showText && primaryAttr && primaryAttr.hot_value == null && primaryAttr.value != null)
        ? primaryAttrText(primaryAttr, settings)
        : '';

    return (
        <div
            className={showText ? 'endpoint-text-wrap' : 'endpoint-icon-wrap'}
            onClick={toggleable ? onToggle : undefined}
            // An inert icon opens its card with the rest of the row; only a
            // toggleable one owns its click (see cardActivate).
            data-no-activate={toggleable ? '' : undefined}
            style={{
                ...(toggleable ? { cursor: 'pointer' } : {}),
                ...(custom && !showText ? { height: iconHeight + 16 } : {}),
                ...(caption ? { flexDirection: 'column', height: 'auto', gap: 'var(--space-xs)' } : {}),
            }}
        >
            {showText
                ? (valueText
                    ? <span className={`${isHotValue(primaryAttr) ? 'primary-value' : 'dim'} font-md`}
                            style={{ textAlign: 'center', wordBreak: 'break-word' }}>{valueText}</span>
                    : <span className="font-sm dim text-right">{formatPascalCase(svc.endpoint_type_name)}</span>)
                : <img
                    src={src}
                    className="endpoint-icon"
                    style={custom ? { height: iconHeight } : undefined}
                    alt=""
                    onError={handleError}
                  />
            }
            {!showText && overlayText &&
                <span className="endpoint-icon-overlay primary-value font-lg">{overlayText}</span>
            }
            {caption &&
                <span className={`${isHotValue(primaryAttr) ? 'primary-value' : 'dim'} font-md`}
                      style={{ textAlign: 'center' }}>{caption}</span>
            }
        </div>
    );
}

// DeviceBadges — the device identity badge cluster (protocol · Thread · signal ·
// battery). Kept as ONE component and placed on the card/header top row next to
// the favorite/actions (not inside the title), so a long title that wraps can't
// drag the badges onto a second line away from the favorite. Renders nothing
// when there's nothing to show.
export function DeviceBadges({ protocol, isThread = false, repeaterRole = null, wifiRssi = null, battery = null, online = true }) {
    const showWifi    = online && wifiRssi != null;
    const showBattery = online && battery != null;
    if (!protocol && !isThread && !showWifi && !showBattery) return null;
    return (
        <span className="row-inline gap-xs shrink-0">
            {protocol && !isThread && <ProtoBadge protocol={protocol} />}
            <ThreadBadge isThread={isThread} repeaterRole={repeaterRole} />
            {showWifi && <WifiIcon rssi={wifiRssi} protocol={protocol} />}
            {showBattery && <BatteryIndicator percent={battery} />}
        </span>
    );
}

// Re-exported so existing importers (cardDevice, pageDevice) don't need to change.
export { ProtoBadge, ThreadBadge };
