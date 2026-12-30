// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// deviceComponents.jsx
// ============================================================================
// Shared device-related components used across multiple pages.

import { useState } from 'react';
import { getServiceIcon, getEndpointIcon, serviceImageKey, ProtoBadge, ThreadBadge, WifiIcon, BatteryIndicator, signalOf, DeviceIcon, GroupIcon, ScheduleDoIcon, CurveIcon, KIND_ICONS, ICON_SIZE_SM, ICON_SIZE_XS } from '../utils/Icons.jsx';
import { formatPascalCase } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { pickImageState } from '../../../shared/ImageStates.js';
import { readingValueText } from '../utils/display.js';
import { levelText } from '../utils/level.js';
import { qualifyLabel, compareLabels } from '../utils/labels.js';
import { readingCid, readingLabel, serviceWorstBand, wearsRange } from '../utils/attributes.js';
import { placements } from '../utils/placements.js';
import { sourceGroupCid } from '../utils/behavior.js';
import { useUser } from '../context/UserContext.js';
import { useT } from '../context/I18nContext.jsx';
import { useRangeView } from './sheetRange.jsx';

// ----------------------------------------------------------------------------
// deviceOrGroupOption — single source of truth for "Device or Group" picklist
// option shape used by the watch and routine editors.
// Input entry (normalised, single shape):
//   { name, type?, location?, image_key?, is_group?, cluster_group_cid?, node_cid?, endpoint_cid? }
// image_key is the RESOLVED service image name from Icons.serviceImageKey — never
// a bare icon_name, or a service that overrides its image loses the override here.
// Output: { value, label, icon } consumable by Sheet.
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

    const state    = pickImageState(svc?.image_states, svc?.primary_attrs, online,
                                    serviceWorstBand(svc)?.level ?? null, wearsRange(svc));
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
// Renders nothing when every image variant is missing, so the control can decline
// rather than show a broken image under its overlays.
export function ServiceImage({ svc, online = true, width, height }) {
    const { src, onError } = useServiceImage(svc, online);
    if (!src) return null;
    return (
        <img
            src={src}
            alt=""
            style={{ width, height, objectFit: 'contain' }}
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
// The two maps getWatchIcon reads, from the device list: each group's
// representative service image (read off the synthetic is_group device
// DEVICE_GET_ALL emits) and each service's resolved image.
export function watchImageMaps(devices) {
    return {
        groupImageByCid:  new Map((devices || []).filter(d => d.is_group).map(d => [d.device_cid, serviceImageKey(d.services?.[0])])),
        serviceImageByEp: new Map((devices || []).flatMap(d => (d.services || []).map(s => [s.endpoint_cid, serviceImageKey(s)]))),
    };
}

export function getWatchIcon(watch, groupImageByCid, serviceImageByEp) {
    const src = (watch?.sources || []).find(s => s.target_cid);
    if (!src) return <ScheduleDoIcon />;
    const group_cid = sourceGroupCid(src);
    if (group_cid) {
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
export function ServiceArtwork({ online = true, children }) {
    const { t } = useT();
    return (
        <span className="artwork">
            {children}
            {!online && <span className="artwork-band font-xs">{t('status.state_unknown')}</span>}
        </span>
    );
}

export function EndpointIcon({ svc, iconHeight = CARD_ICON_HEIGHT, online, variant = 'detail' }) {
    // Variant resolution and the 404 cache live in useServiceImage, shared with
    // every custom control. When all variants are missing we fall through to
    // the text rendering.
    const { src, onError } = useServiceImage(svc, online);
    const showText         = !src;

    const custom = iconHeight !== CARD_ICON_HEIGHT;

    // What sits under the picture is the service's PLACEMENT (utils/placements.js),
    // drawn as a chip (PictureChip) — one slot, the card and the page alike,
    // except that a person may leave it off cards (`variant` 'card'). With no
    // image, that chip stands in the picture's place; the type's name only
    // when there is nothing to show.
    const picture = placements(svc, { onCard: variant === 'card' }).picture;
    const stacked = !showText && !!picture;

    return (
        <div
            className={showText ? 'endpoint-text-wrap' : 'endpoint-icon-wrap'}
            style={{
                ...(custom && !showText ? { height: iconHeight + 16 } : {}),
                ...(stacked ? { flexDirection: 'column', height: 'auto', gap: 'var(--space-xs)' } : {}),
            }}
        >
            {showText
                ? (picture
                    ? <PictureChip svc={svc} online={online} variant={variant} />
                    : <span className="font-sm dim text-right">{formatPascalCase(svc.endpoint_type_name)}</span>)
                : <img
                    src={src}
                    className="endpoint-icon"
                    style={custom ? { height: iconHeight } : undefined}
                    alt=""
                    onError={onError}
                  />
            }
            {stacked && <PictureChip svc={svc} online={online} variant={variant} />}
        </div>
    );
}

// CurveValue — the brightness the service's time-curve holds right now, beside
// the curve's icon: what an automatic on would come up at, whether or not the
// light is on. Not a chip: chips are attributes, with a Range and a placement.
// `named` adds the curve's name (the device page has room; a card's is the
// tooltip). Nothing when no curve is followed, or it cannot be worked out (sun
// times with no home location).
export function CurveValue({ svc, named = false }) {
    const { t } = useT();
    if (svc?.level_curve_value == null) return null;
    const name  = svc.level_curve_name;
    const value = levelText(svc.level_curve_value);
    return (
        // bottom: in a line of text, an inline-flex box takes its baseline from
        // the icon, which lifts the value off the words beside it.
        // No gap on a card: the number tucks in against the glyph, whose own
        // blank edge is space enough, so the pair reads as one value.
        <span className="row-inline gap-xs dim" style={{ verticalAlign: 'bottom', ...(named ? {} : { gap: 0 }) }}
              title={name ? `${t('curvepicker.title')}: ${name}` : t('curvepicker.title')}>
            <CurveIcon size={ICON_SIZE_SM} className="shrink-0" />
            <span>{named && name ? `${name} · ${value}` : value}</span>
        </span>
    );
}

// PictureChip — what sits under a service's picture, as a chip one size larger
// than the chips below it on a page, so it still reads as the main value (on a
// card, which has no chips below, it runs a rung down — .card-flow-icon
// .reading-tag). Centred, so a value that wraps stays under the picture. The placed
// reading's value in its band's shade, followed by that band's name when it
// has one, or the worst band — by its own name, in
// its level's shade (a level is a number and says nothing on its own). Nothing when nothing is placed there, or it has nothing to say.
// Shared by EndpointIcon and any custom control that draws only the picture
// (the thermometer), so every slot under a picture is the same chip. `variant`
// is the caller's, 'card' or 'detail': a card leaves out a chip placed on the
// page only. On a page it opens its Range (TagChip); the worst level opens
// the Range of the value that is worst right now.
export function PictureChip({ svc, online = true, variant = 'detail' }) {
    const { settings } = useUser();
    const opener  = useRangeView();
    const open    = variant === 'card' ? null : opener;
    const picture = placements(svc, { onCard: variant === 'card' }).picture;
    if (!picture) return null;
    if (picture.kind === 'level') {
        if (!online || picture.level == null) return null;
        return (
            <TagChip reading={serviceWorstBand(svc)?.readings[0]} open={open}
                     className="reading-tag font-md text-center" data-level={picture.level}>{picture.band_name}</TagChip>
        );
    }
    const r    = picture.reading;
    const text = readingValueText(r, settings);
    if (!text) return null;
    // With no Range attached it is a caption, in the card's own shade
    // (index.css [data-caption]); a Range makes it a graded chip like any other.
    // ★ A Range on it also NAMES the band in force here — "1 lux · Dim"
    // (2026-11-29, user decision). The chips below stay word-free (the shade
    // says it), but this is the one line the picture owns, as the worst
    // level's word is on a level picture; and a Range that only sorts —
    // every band level 0, one white shade — says nothing by shade at all.
    // PAGE ONLY (same day, user): on a card the word is too much.
    const word = variant !== 'card' && r.band?.band_id != null ? r.band.name : null;
    return (
        <TagChip reading={r} open={open}
                 className="reading-tag font-md text-center" data-level={r.band?.band_id != null ? r.band.level : undefined}
                 data-caption={r.band ? undefined : ''}>{word ? `${text} · ${word}` : text}</TagChip>
    );
}

// A chip as a button that opens its reading's Range, where the page offers
// that (sheetRange.jsx RangeViewProvider), or as a plain label everywhere
// else. The tap is the chip's own: it must not also toggle the picture it
// sits under, or open the card it sits on.
function TagChip({ reading, open, children, ...rest }) {
    if (!open || !reading) return <span {...rest}>{children}</span>;
    return (
        <button type="button" {...rest} data-no-activate=""
                onClick={e => { e.stopPropagation(); open(reading); }}>{children}</button>
    );
}

// ReadingTags — readings as chips: a short name and the value, filled by the
// LEVEL of the band its Range puts it in (index.css .reading-tag[data-level]). No
// band word on the tag (design/Ranges_Design.md §1.4): the shade says it.
// A descriptor that is not a measurement ("AC") is its value alone — its name
// would add nothing. Which chips a service shows is its placements' question
// (utils/placements.js); `items` is that answer's chips — never the worst
// level, which sits under the picture or nowhere. A reading with no Range, or in no band right now, is the neutral chip. One
// that cannot be read says so rather than dropping out, so the card does not
// change shape when a sensor goes dark.
//
// On a page, a chip opens its Range to LOOK at (sheetRange.jsx) — every chip,
// a Range or not. Where it shows and its Range are still SET only in the
// Readings sheet, from Service Settings (sheetReadings.jsx).
export function ReadingTags({ items }) {
    const { settings } = useUser();
    const { t } = useT();
    const open = useRangeView();
    if (!items?.length) return null;
    return (
        <div className="reading-tags">
            {items.map(it => {
                const r = it.reading;
                const value = readingValueText(r, settings);
                // Named when it is a measurement, or the catalog gives it a
                // reading name ("Device rating"); a bare descriptor ("AC") is not.
                const named = !!r.calc_cid || !!r.is_telemetry || !!r.band
                    || t(`reading.${r.cluster_system_name}`) !== `reading.${r.cluster_system_name}`;
                const level = r.band?.band_id != null ? r.band.level : undefined;
                return (
                    <TagChip key={readingCid(r)} reading={r} open={open} className="reading-tag font-sm" data-level={level}
                             title={r.band?.name ?? undefined}>
                        {/* On a kit, a reading two members share is named by
                            its member (`member_name`) — two temperatures are told
                            apart by which service each is. */}
                        {named && <span className="reading-tag-name">{r.member_name ?? readingLabel(r, t)}</span>}
                        <span>{value || t('calc.no_reading')}</span>
                    </TagChip>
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
// onWifiClick / onBatteryClick make those glyphs buttons (a device or kit page
// opens their history from them); cards leave them unset and the glyphs stay
// plain badges. onThreadClick does the same for the Thread badge, but only while
// it shows "!" (on another network): there is something to do then, the move,
// and the "!" is what stays after the Home notice is acknowledged.
// The signal shown is the device's own radio: Wi-Fi RSSI, or for a mesh device
// the weakest hop on its path to the border router (meshRssi) — signalOf.
// `radio` is the band table the device's own RSSI reads on (its signal_radio).
// A KIT has no radio of its own and shows its weakest member's signal, so it
// passes that member's radio and says whose it is in the titles.
export function DeviceBadges({ protocol, isThread = false, repeaterRole = null, meshNetwork = null, wifiRssi = null, meshRssi = null, radio = null, battery = null, online = true, onWifiClick = null, onBatteryClick = null, onThreadClick = null, signalTitle, batteryTitle }) {
    const { t } = useT();
    const reading     = online ? signalOf(radio, wifiRssi, meshRssi) : null;
    const showBattery = online && battery != null;
    if (!protocol && !isThread && !reading && !showBattery) return null;
    const signal = reading && (
        <WifiIcon rssi={reading.rssi} radio={reading.radio}
                  title={signalTitle ?? (reading.mesh ? t('detail.mesh_signal_title', { rssi: reading.rssi }) : undefined)} />
    );
    const batteryIcon = showBattery && <BatteryIndicator percent={battery} title={batteryTitle} />;
    const elsewhere = meshNetwork?.selected === false ? t('detail.thread_elsewhere', { network: meshNetwork.name }) : null;
    const thread = <ThreadBadge isThread={isThread} repeaterRole={repeaterRole} elsewhere={elsewhere} />;
    return (
        <span className="row-inline gap-xs shrink-0">
            {protocol && !isThread && <ProtoBadge protocol={protocol} />}
            {isThread && onThreadClick && elsewhere
                ? <button className="btn-bare" onClick={onThreadClick}>{thread}</button>
                : thread}
            {signal && (onWifiClick
                ? <button className="btn-bare" onClick={onWifiClick}>{signal}</button>
                : signal)}
            {batteryIcon && (onBatteryClick
                ? <button className="btn-bare" onClick={onBatteryClick}>{batteryIcon}</button>
                : batteryIcon)}
        </span>
    );
}

// Re-exported so existing importers (cardDevice, pageDevice) don't need to change.
export { ProtoBadge, ThreadBadge };
