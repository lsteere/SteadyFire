// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _deviceComponents.jsx
// ============================================================================
// Shared device-related components used across multiple pages.

import { useState } from 'react';
import { getServiceIcon, getEndpointIcon, serviceImageKey, ProtoBadge, ThreadBadge, WifiIcon, BatteryIndicator, DeviceIcon, GroupIcon, ScheduleDoIcon, KIND_ICONS, ICON_SIZE_XS } from '../utils/Icons.jsx';
import { formatPascalCase } from '../../../shared/Shared.js';
import { parseId, baseCid } from '../../../shared/cid.js';
import { pickImageState } from '../../../shared/ImageStates.js';
import { readingValueText } from '../utils/display.js';
import { deviceLabel, qualifyLabel, compareLabels } from '../utils/labels.js';
import { readingCid, readingLabel, serviceWorstBand } from '../utils/attributes.js';
import { placements } from '../utils/placements.js';
import { useUser } from '../context/UserContext.js';
import { useT } from '../context/I18nContext.jsx';

// ----------------------------------------------------------------------------
// deviceOrGroupOption — single source of truth for "Device or Group" picklist
// option shape used by the watch and routine editors.
// Input entry (normalised, single shape):
//   { name, type?, location?, image_key?, is_group?, cluster_group_cid?, node_cid?, endpoint_cid? }
// image_key is the RESOLVED service image name from Icons.serviceImageKey — never
// a bare icon_name, or a service that overrides its image loses the override here.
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
export const byDeviceName = (a, b) => compareLabels(a.name, b.name);

// Which of the three kinds a device POJO IS, drawn as its glyph — the one place
// the is_kit / is_group test is turned into a picture. The two flags are
// mutually exclusive (Device.js builds a kit with is_kit alone) and a device
// carries neither, so the chain is a plain three-way answer.
export function DeviceKindIcon({ device, ...props }) {
    const Icon = device?.is_kit ? KIND_ICONS.kit
               : device?.is_group ? KIND_ICONS.group
               : KIND_ICONS.device;
    return <Icon {...props} />;
}

export function deviceOrGroupOption(entry) {
    if (entry.is_group) {
        return {
            value: entry.cluster_group_cid,
            label: entry.name,
            icon:  <ServiceOptionIcon
                       image_key={entry.image_key}
                       fallback={<GroupIcon />}
                       badge={<GroupIcon size={ICON_SIZE_XS} />}
                   />,
        };
    }
    return {
        value: entry.endpoint_cid ?? entry.node_cid,
        label: qualifyLabel(entry.name, entry.location),
        icon:  <ServiceOptionIcon image_key={entry.image_key} />,
    };
}

// Module-level set so it survives remounts — once an image 404s its URL is
// remembered and future mounts skip straight to the text fallback. Keyed by the
// fully-resolved image URL (NOT the bare image key): a service type has separate
// -hot.svg / -cold.svg variants, so keying by image key let one missing variant
// poison the other state too (a motion sensor lost its image entirely after a
// single hot-state 404). Per-URL keying confines the fallback to the variant
// that's actually missing.
const _missingIcons = new Set();

// Rendered height of service artwork in a card's icon column. ONE constant for
// the generic EndpointIcon and every custom control alike, so the compact size
// cannot be 45 in one path and something else in the other.
//
// It lives here rather than in controls/index.js because the controls already
// import from this file, and importing it back out of the registry they are
// registered IN would be a module cycle.
export const CARD_ICON_HEIGHT = 45;

// useServiceImage — THE resolution of "which image file does this service wear
// right now", plus the onError that retires a variant that 404s.
//
// ★ ONE PLACE, because there are two kinds of caller and they must not diverge:
// the generic EndpointIcon below, and every custom control in controls/. The
// controls used to call getServiceIcon(svc, online ? 1 : 0) themselves — the
// legacy numeric-flag path — which quietly skipped BOTH halves of this:
//   • the variant decision (now pickImageState: the type's image-state rules
//     and the offline-reads-cold rule).
//   • the _missingIcons 404 cache, which is module-private to this file and so
//     was literally unreachable from a control — a missing SVG rendered as the
//     browser's broken-image glyph, with no text fallback and no memory of it.
// Neither omission showed on the two controls that had it, because thermostat
// artwork is always-hot and its files exist. It would have shown on the third
// one written by copying them.
//
// ★ The type's IMAGE STATES (migrations 3024/3025) are the whole decision —
// see pickImageState. A rule naming a variant with no file falls back to the
// hot file, so a missing drawing never costs the service its picture.
//
// Returns { src, onError }. A null src means every variant is missing; the
// caller decides what to show instead, because that answer differs (EndpointIcon
// prints the value as text, a control declines and lets its caller fall back).
export function useServiceImage(svc, online) {
    const [, bumpMissing] = useState(0);   // re-render when an image URL is marked missing

    const state    = pickImageState(svc?.image_states, svc?.primary_attrs, online, serviceWorstBand(svc)?.level ?? null);
    const suffixes = state === 'hot' || state === 'cold' ? [state] : [state, 'hot'];

    // Resolve EXACT image URLs per variant and key the missing-image cache by
    // URL, so a missing variant only falls back for its own state (see the
    // _missingIcons note above). The first candidate not known to 404 wins.
    const candidates = serviceImageKey(svc) ? suffixes.map(sfx => getServiceIcon(svc, sfx)) : [];
    const src        = candidates.find(u => !_missingIcons.has(u)) ?? null;

    return {
        src,
        onError() {
            if (src) _missingIcons.add(src);
            bumpMissing(n => n + 1);
        },
    };
}

// ServiceImage — the service's type artwork as a plain sized <img>, resolved and
// 404-guarded by useServiceImage. This is what a custom control in controls/
// renders when it overlays live values on the type image; a control must never
// build its own <img src> from getServiceIcon.
//
// Renders `fallback` (null by default) when every image variant is missing, so
// the control can decline rather than show a broken image under its overlays.
export function ServiceImage({ svc, online = true, width, height, fallback = null, style }) {
    const { src, onError } = useServiceImage(svc, online);
    if (!src) return fallback;
    return (
        <img
            src={src}
            alt=""
            style={{ width, height, objectFit: 'contain', ...style }}
            onError={onError}
        />
    );
}

// ServiceOptionIcon — small picklist image of a service, mirroring the device
// card's icon. `image_key` is the resolved image name (Icons.serviceImageKey),
// so an overridden service wears its override here too. Falls back to
// `fallback` when there's no image or it 404s (remembered in _missingIcons so
// future mounts skip the broken fetch). An optional `badge` is overlaid in the
// bottom-right corner (used to mark groups).
export function ServiceOptionIcon({ image_key, fallback = <DeviceIcon />, badge }) {
    const src = image_key ? getEndpointIcon(image_key, 0) : null;
    const [failed, setFailed] = useState(() => !!src && _missingIcons.has(src));
    if (!src || failed) return fallback;
    return (
        <span className="option-icon">
            <img
                src={src}
                alt=""
                style={{ width: 30, height: 30, objectFit: 'contain' }}
                onError={() => { _missingIcons.add(src); setFailed(true); }}
            />
            {/* Corner marker — the shared .status-pip disc, so it matches every
                other pip in the app instead of being a second, larger idea of
                one. Its glyph must come in at ICON_SIZE_XS to fit the disc. */}
            {badge && <span className="status-pip">{badge}</span>}
        </span>
    );
}

// ServiceOptionLabel — the collapsed-row counterpart to a service picklist
// option: the same cold service image (with a GroupIcon corner badge for
// groups) to the left of the selected label. Drop it inside a `sheet-trigger`
// so the closed picker mirrors the open list. Callers keep their own
// placeholder branch for the empty state.
export function ServiceOptionLabel({ image_key, label, isGroup = false }) {
    return (
        <span className="row-inline">
            <ServiceOptionIcon
                image_key={image_key}
                fallback={isGroup ? <GroupIcon /> : <DeviceIcon />}
                badge={isGroup ? <GroupIcon size={ICON_SIZE_XS} /> : undefined}
            />
            {label}
        </span>
    );
}

// getWatchIcon — resolve the device-type image for a watch in a row or picker.
// Returns: the type image of the watch's first device source (group badge for
// group sources), or the Do glyph for time-only watches — a watch with no
// device source IS a Do schedule, which is narrower than "a schedule". Builds through the
// shared deviceOrGroupOption so row and picker never diverge. Accepts optional
// serviceImageByEp (endpoint_cid → resolved image key) to avoid re-deriving from
// devices; both maps hold serviceImageKey values, not bare type keys.
export function getWatchIcon(watch, groupImageByCid, serviceImageByEp) {
    const src = (watch?.sources || []).find(s => s.target_cid);
    if (!src) return <ScheduleDoIcon />;
    if (src.target_type === 'group') {
        const group_cid = baseCid(src.target_cid);
        return deviceOrGroupOption({ is_group: true, cluster_group_cid: group_cid, name: '',
            image_key: groupImageByCid.get(group_cid) ?? null }).icon;
    }
    // target_cid is attribute-level — trim to the endpoint to find the service.
    const { endpoint_cid } = parseId(src.target_cid);
    const image_key = serviceImageByEp ? serviceImageByEp.get(endpoint_cid) : null;
    return deviceOrGroupOption({ endpoint_cid, name: '',
        image_key }).icon;
}

// ServiceArtwork — the wrapper every piece of service artwork sits in, whether
// that artwork is an EndpointIcon image or a live control from CONTROL_REGISTRY.
// Its one job is the OFFLINE treatment: a cold image (pickImageState forces
// that) banded diagonally "State Unknown", because a stored reading from a
// device we can no longer reach says nothing about the state it is in now.
// Every artwork call site wraps in this, so the band can never be present on one
// surface and missing on another.
//
// `onTap` (a page only) makes the picture open the Readings sheet.
export function ServiceArtwork({ online = true, onTap = null, children }) {
    const { t } = useT();
    return (
        <span className={`artwork${onTap ? ' pointer' : ''}`}
              role={onTap ? 'button' : undefined}
              onClick={onTap ? () => onTap() : undefined}>
            {children}
            {!online && <span className="artwork-band font-xs">{t('status.state_unknown')}</span>}
        </span>
    );
}

export function EndpointIcon({ svc, onToggle, overlayText, iconHeight = CARD_ICON_HEIGHT, online, showValue = false }) {
    // Variant resolution and the 404 cache live in useServiceImage, shared with
    // every custom control. When all variants are missing we fall through to
    // the text rendering.
    const { src, onError } = useServiceImage(svc, online);
    const showText         = !src;

    const toggleable = !!onToggle && !showText;
    const custom     = iconHeight !== CARD_ICON_HEIGHT;

    // What sits under the picture is the service's PLACEMENT (utils/placements.js),
    // drawn as a chip (PictureChip) — one slot, the card and the page alike.
    // `showValue` opts the caller into it. With no image, that chip stands in
    // the picture's place; the type's name only when there is nothing to show.
    const picture = showValue ? placements(svc).picture : null;
    const stacked = !showText && !!picture;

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
                ...(stacked ? { flexDirection: 'column', height: 'auto', gap: 'var(--space-xs)' } : {}),
            }}
        >
            {showText
                ? (picture
                    ? <PictureChip svc={svc} online={online} />
                    : <span className="font-sm dim text-right">{formatPascalCase(svc.endpoint_type_name)}</span>)
                : <img
                    src={src}
                    className="endpoint-icon"
                    style={custom ? { height: iconHeight } : undefined}
                    alt=""
                    onError={onError}
                  />
            }
            {!showText && overlayText &&
                <span className="endpoint-icon-overlay primary-value font-lg">{overlayText}</span>
            }
            {stacked && <PictureChip svc={svc} online={online} />}
        </div>
    );
}

// PictureChip — what sits under a service's picture, as a chip one size larger
// than the chips below it, so it still reads as the main value: the placed
// reading's value in its band's shade, or the worst level in the system's own
// words (Good … Extremely poor) — never a band's own name, never the reading
// behind it. Nothing when nothing is placed there, or it has nothing to say.
// Shared by EndpointIcon and any custom control that draws only the picture
// (the thermometer), so every slot under a picture is the same chip.
export function PictureChip({ svc, online = true }) {
    const { settings } = useUser();
    const { t } = useT();
    const picture = placements(svc).picture;
    if (!picture) return null;
    if (picture.kind === 'level') {
        if (!online || picture.level == null) return null;
        return <span className="reading-tag font-md" data-level={picture.level}>{t(`range.level_${picture.level}`)}</span>;
    }
    const r    = picture.reading;
    const text = readingValueText(r, settings);
    if (!text) return null;
    return (
        <span className="reading-tag font-md" data-level={r.band?.band_id != null ? r.band.level : undefined}
              title={r.band?.name ?? undefined}>{text}</span>
    );
}

// ReadingTags — readings as chips: a short name and the value, filled by the
// LEVEL of the band its Range puts it in (data-level → --band-N-bg/-ink). No
// band word on the tag (design/Ranges_Design.md §1.4): the shade says it.
// A descriptor that is not a measurement ("AC") is its value alone — its name
// would add nothing. Which chips a service shows is its placements' question
// (utils/placements.js); `items` is that answer's chips. The worst level is a
// chip too when placed as one ("Overall · Poor").
// A reading with no Range, or in no band right now, is the neutral chip. One
// that cannot be read says so rather than dropping out, so the card does not
// change shape when a sensor goes dark.
//
// `onTap(item)` (a page only — never a card) makes each chip open the Readings
// sheet at that item (readingsSheet.jsx), which is where its Range is
// chosen (rangePicker.jsx).
export function ReadingTags({ items, onTap = null }) {
    const { settings } = useUser();
    const { t } = useT();
    if (!items?.length) return null;
    return (
        <div className="row wrap gap-xs mt-xs">
            {items.map(it => {
                if (it.kind === 'level') {
                    if (it.level == null) return null;
                    return (
                        <span key={it.key} className={`reading-tag font-sm${onTap ? ' pointer' : ''}`} data-level={it.level}
                              role={onTap ? 'button' : undefined}
                              onClick={onTap ? e => { e.stopPropagation(); onTap(it); } : undefined}>
                            {t('range.overall')} · {t(`range.level_${it.level}`)}
                        </span>
                    );
                }
                const r = it.reading;
                const value = readingValueText(r, settings);
                // Named when it is a measurement, or the catalog gives it a
                // reading name ("Device rating"); a bare descriptor ("AC") is not.
                const named = !!r.calc_cid || !!r.is_telemetry || !!r.band
                    || t(`reading.${r.cluster_system_name}`) !== `reading.${r.cluster_system_name}`;
                const level = r.band?.band_id != null ? r.band.level : undefined;
                return (
                    <span key={readingCid(r)} className={`reading-tag font-sm${onTap ? ' pointer' : ''}`} data-level={level}
                          title={r.band?.name ?? undefined}
                          role={onTap ? 'button' : undefined}
                          onClick={onTap ? e => { e.stopPropagation(); onTap(it); } : undefined}>
                        {/* On a kit, a reading two members share is named by
                            its member (`member_name`) — two temperatures are told
                            apart by which service each is. */}
                        {named && `${r.member_name ?? readingLabel(r, t)} `}{value || t('calc.no_reading')}
                    </span>
                );
            })}
        </div>
    );
}

// DeviceBadges — the device identity badge cluster (protocol · Thread · signal ·
// battery). Kept as ONE component and placed on the card/header top row next to
// the favorite/actions (not inside the title), so a long title that wraps can't
// drag the badges onto a second line away from the favorite. Renders nothing
// when there's nothing to show.
// onWifiClick makes the Wi-Fi glyph a button (the device page opens its signal
// history from it); cards leave it unset and the glyph stays a plain badge.
// The signal shown is the device's own radio: Wi-Fi RSSI, or for a mesh device
// the weakest hop on its path to the border router (meshRssi). A device has
// one or the other, never both.
export function DeviceBadges({ protocol, isThread = false, repeaterRole = null, wifiRssi = null, meshRssi = null, battery = null, online = true, onWifiClick = null }) {
    const { t } = useT();
    const showWifi    = online && wifiRssi != null;
    const showMesh    = online && !showWifi && meshRssi != null;
    const showBattery = online && battery != null;
    if (!protocol && !isThread && !showWifi && !showMesh && !showBattery) return null;
    const signal = showWifi ? <WifiIcon rssi={wifiRssi} protocol={protocol} />
                 : showMesh ? <WifiIcon rssi={meshRssi} radio="Thread" title={t('detail.mesh_signal_title', { rssi: meshRssi })} />
                 : null;
    return (
        <span className="row-inline gap-xs shrink-0">
            {protocol && !isThread && <ProtoBadge protocol={protocol} />}
            <ThreadBadge isThread={isThread} repeaterRole={repeaterRole} />
            {signal && (onWifiClick
                ? <button className="btn-bare" onClick={onWifiClick}>{signal}</button>
                : signal)}
            {showBattery && <BatteryIndicator percent={battery} />}
        </span>
    );
}

// Re-exported so existing importers (cardDevice, pageDevice) don't need to change.
export { ProtoBadge, ThreadBadge };
