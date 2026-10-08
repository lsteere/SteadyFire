// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// kitSections.jsx — the parts of a kit's page that only a kit has
// ============================================================================
// A kit is services combined into ONE virtual service (design/Ranges_Design.md
// §5.5). Its page (pageContainerDetail) shares the member editor with groups;
// these are the two things a group has no use for:
//
//   KitSummary       — the kit as one service: its picture, its chips (the
//                      same tags its readings wear anywhere — tagReadings) and
//                      when its headline last changed, laid out as a
//                      single-service device page's hero, not on a card
//   KitSettingsCard  — what belongs to the kit itself: what it looks like and
//                      which reading is its headline. (Where it is sits on the
//                      page's location row, as a device's does —
//                      useLocationPicker.) A member has no name in the kit
//                      other than its own (migration 3042).
//
// Every setting has a default choice, which is what NULL means on the server:
// the headline member's type, the first member's headline. A row shows what is
// in force either way; choosing the default again resets the setting rather
// than pinning today's answer.
//
// The settings are BUFFERED with the rest of the page's edits (the header Save
// writes them); `value` is the working copy and `onChange` patches it.
// ============================================================================

import { useState } from 'react';
import { formatPascalCase } from '../../../shared/Shared.js';
import { useT } from '../context/I18nContext.jsx';
import { tagReadings, pickPrimaryAttr, telemetryChartLabel } from '../utils/attributes.js';
import { serviceLabel } from '../utils/labels.js';
import { serviceImageKey, ForwardIcon } from '../utils/Icons.jsx';
import { ServiceArtwork, EndpointIcon, ReadingTags, ServiceOptionIcon } from './deviceComponents.jsx';
import { controlFor } from '../controls/index.js';
import { FallbackBoundary } from './errorBoundary.jsx';
import { useUser } from '../context/UserContext.js';
import { serviceTimestampLabel } from '../utils/display.js';
// The device page's hero layout — the same classes, so a kit's page and a
// one-service device's page cannot drift apart.
import heroStyles from '../pages/pageDeviceDetail.module.css';
import BottomSheet from './bottomSheet.jsx';
import CollapseCard from './collapseCard.jsx';

const AUTO = '__auto';

/** The kit as one service: picture, chips and last change, as a page hero. */
export function KitSummary({ kit, send, onTapReading = null }) {
    const { t }        = useT();
    const { settings } = useUser();
    const svc = kit?.services?.[0];
    if (!svc) return null;
    const online        = kit.status === 1;
    const primaryAttr   = pickPrimaryAttr(svc.primary_attrs);
    const CustomControl = controlFor(svc);
    const lastChanged   = serviceTimestampLabel(primaryAttr, svc.date_commissioned, settings, t);
    return (
        <div className={heroStyles.servicesSection}>
            <div className={heroStyles.serviceColumn}>
                <ServiceArtwork online={online}>
                    {CustomControl ? (
                        <FallbackBoundary
                            label={svc.endpoint_cid}
                            fallback={<EndpointIcon svc={svc} primaryAttr={primaryAttr} online={online} iconHeight={80} showValue />}>
                            <CustomControl service={svc} online={online} variant="detail" send={send} />
                        </FallbackBoundary>
                    ) : (
                        <EndpointIcon svc={svc} primaryAttr={primaryAttr} online={online} iconHeight={80} showValue />
                    )}
                </ServiceArtwork>
                <ReadingTags readings={tagReadings(svc)} onTap={onTapReading} />
                {lastChanged && <span className="font-md dim">{lastChanged}</span>}
            </div>
        </div>
    );
}

/**
 * @param {object}   kit       - the saved kit device (App list), for its readings
 * @param {object[]} members   - the working member list: [{ endpoint_cid }]
 * @param {Function} resolve   - endpoint_cid → { svc, dev } | null (live)
 * @param {object}   value     - { look_like, headline_cid }
 * @param {Function} onChange  - (patch) → void
 */
export function KitSettingsCard({ kit, members, resolve, value, onChange }) {
    const { t } = useT();
    const [sheet, setSheet] = useState(null);   // 'look' | 'headline'

    const parts = (members || [])
        .map(m => ({ ...m, ...(resolve(m.endpoint_cid) ?? {}) }))
        .filter(p => p.svc);
    const first = parts[0] ?? null;
    const partName = p => serviceLabel(p.svc);

    // ---- Looks like: the members' own types ------------------------------
    const typeKey = (protocol, type_id) => `${protocol}:${type_id}`;
    const types = new Map();
    for (const p of parts) {
        const k = typeKey(p.dev.protocol, p.svc.endpoint_type_id);
        if (p.svc.endpoint_type_id != null && !types.has(k)) types.set(k, p);
    }
    const typeLabel = p => formatPascalCase(p.svc.endpoint_type_name ?? '') || serviceLabel(p.svc);
    const chosenType = value.look_like ? types.get(typeKey(value.look_like.protocol, value.look_like.type_id)) : null;
    const lookText = chosenType
        ? typeLabel(chosenType)
        : (kit?.services?.[0]?.endpoint_type_name ? formatPascalCase(kit.services[0].endpoint_type_name) : '—');
    const lookOptions = [
        { value: AUTO, label: t('kit.look_auto') },
        ...[...types.entries()].map(([k, p]) => ({
            value: k, label: typeLabel(p),
            icon:  <ServiceOptionIcon image_key={serviceImageKey(p.svc)} />,
        })),
    ];

    // ---- Headline: any reading the kit shows -----------------------------
    const readings = (kit?.services?.[0]?.primary_attrs || []).filter(a => !a.is_utility && a.cluster_cid);
    const readingCid = a => `${a.cluster_cid}.${a.attribute_id}`;
    const readingName = a => {
        const part = parts.find(p => p.endpoint_cid === a.member_endpoint_cid);
        const what = telemetryChartLabel(a, t('detail.sensor_fallback'));
        return part ? `${partName(part)} · ${what}` : what;
    };
    const chosenReading = value.headline_cid ? readings.find(a => readingCid(a) === value.headline_cid) : null;
    const autoReading   = first ? pickPrimaryAttr(first.svc.primary_attrs) : null;
    const headlineText  = chosenReading
        ? readingName(chosenReading)
        : (autoReading ? readingName({ ...autoReading, member_endpoint_cid: first.endpoint_cid }) : '—');
    const headlineOptions = [
        { value: AUTO, label: t('kit.headline_auto') },
        ...readings.map(a => ({ value: readingCid(a), label: readingName(a) })),
    ];

    function pick(kind, v) {
        if (kind === 'look') {
            const p = v === AUTO ? null : types.get(v);
            onChange({ look_like: p ? { protocol: p.dev.protocol, type_id: p.svc.endpoint_type_id } : null });
        }
        if (kind === 'headline') onChange({ headline_cid: v === AUTO ? null : v });
        setSheet(null);
    }

    const row = (key, label, text, onClick) => (
        <div key={key} className="drawer-item drawer-item--spread" onClick={onClick}>
            <span className="dim">{label}</span>
            <span className="row gap-xs">
                <span className="font-md text-right">{text}</span>
                <ForwardIcon />
            </span>
        </div>
    );

    return (
        <>
        <CollapseCard title={t('kit.settings_title')} defaultExpanded={false} persistKey="kit-settings">
            {row('look', t('kit.look_like'), lookText, () => setSheet('look'))}
            <div className="drawer-divider" />
            {row('headline', t('kit.headline'), headlineText, () => setSheet('headline'))}
        </CollapseCard>

        <BottomSheet open={sheet === 'look'} title={t('kit.look_like')}
            options={lookOptions}
            value={value.look_like ? typeKey(value.look_like.protocol, value.look_like.type_id) : AUTO}
            onSelect={v => pick('look', v)} onClose={() => setSheet(null)} />
        <BottomSheet open={sheet === 'headline'} title={t('kit.headline')}
            options={headlineOptions} value={value.headline_cid ?? AUTO}
            onSelect={v => pick('headline', v)} onClose={() => setSheet(null)} />

        </>
    );
}
