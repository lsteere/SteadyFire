// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// kitSections.jsx — the parts of a kit's page that only a kit has
// ============================================================================
// A kit is services combined into ONE virtual service (design/Ranges_Design.md
// §5.5). Its page (pageContainerDetail) shares the member editor with groups;
// these are the two things a group has no use for:
//
//   KitSummary       — the kit as one service: its picture and its chips, the
//                      same tags its readings wear anywhere (tagReadings)
//   KitSettingsCard  — what belongs to the kit itself: where it is, what it
//                      looks like, which reading is its headline, and what each
//                      member is called inside it
//
// Every setting has an Automatic choice, which is what NULL means on the
// server: the first member's location, the headline member's type, the first
// member's headline. Choosing it again resets the setting rather than pinning
// today's answer.
//
// The settings are BUFFERED with the rest of the page's edits (the header Save
// writes them); `value` is the working copy and `onChange` patches it.
// ============================================================================

import { useState } from 'react';
import { formatPascalCase } from '../../../shared/Shared.js';
import { useT } from '../context/I18nContext.jsx';
import { tagReadings, pickPrimaryAttr, telemetryChartLabel } from '../utils/attributes.js';
import { serviceLabel, locationPathFull } from '../utils/labels.js';
import { serviceImageKey, ForwardIcon } from '../utils/Icons.jsx';
import { ServiceArtwork, EndpointIcon, ReadingTags, ServiceOptionIcon } from './deviceComponents.jsx';
import { controlFor } from '../controls/index.js';
import { FallbackBoundary } from './errorBoundary.jsx';
import BottomSheet from './bottomSheet.jsx';
import CollapseCard from './collapseCard.jsx';
import NameInput from './nameInput.jsx';

const AUTO = '__auto';

/** The kit as one service: picture and chips. */
export function KitSummary({ kit, send, onTapReading = null }) {
    const svc = kit?.services?.[0];
    if (!svc) return null;
    const online        = kit.status === 1;
    const primaryAttr   = pickPrimaryAttr(svc.primary_attrs);
    const CustomControl = controlFor(svc);
    return (
        <div className="card">
            <div className="col gap-xs py-sm" style={{ alignItems: 'center' }}>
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
            </div>
        </div>
    );
}

/**
 * @param {object}   kit       - the saved kit device (App list), for its readings
 * @param {object[]} members   - the working member list: [{ endpoint_cid, label }]
 * @param {Function} resolve   - endpoint_cid → { svc, dev } | null (live)
 * @param {object}   value     - { location_id, look_like, headline_cid }
 * @param {Function} onChange  - (patch) → void
 * @param {Function} onLabel   - (endpoint_cid, label|null) → void
 */
export function KitSettingsCard({ kit, members, resolve, locations, value, onChange, onLabel }) {
    const { t } = useT();
    const [sheet,    setSheet]    = useState(null);   // 'location' | 'look' | 'headline'
    const [labeling, setLabeling] = useState(null);   // endpoint_cid being labelled
    const [labelText, setLabelText] = useState('');

    const parts = (members || [])
        .map(m => ({ ...m, ...(resolve(m.endpoint_cid) ?? {}) }))
        .filter(p => p.svc);
    const first = parts[0] ?? null;
    const partName = p => p.label || serviceLabel(p.svc);

    // ---- Location -------------------------------------------------------
    const firstLoc = first?.dev?.location_id ?? null;
    const locName  = id => locationPathFull(id, locations) || t('detail.no_location');
    const locationText = value.location_id
        ? locName(value.location_id)
        : t('kit.automatic_value', { value: locName(firstLoc) });
    const locationOptions = [
        { value: AUTO, label: t('kit.location_auto') },
        ...(locations || [])
            .map(l => ({ value: l.location_id, label: locationPathFull(l.location_id, locations) }))
            .sort((a, b) => a.label.localeCompare(b.label)),
    ];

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
        : t('kit.automatic_value', { value: kit?.services?.[0]?.endpoint_type_name
            ? formatPascalCase(kit.services[0].endpoint_type_name) : '—' });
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
        : t('kit.automatic_value', { value: autoReading ? readingName({ ...autoReading, member_endpoint_cid: first.endpoint_cid }) : '—' });
    const headlineOptions = [
        { value: AUTO, label: t('kit.headline_auto') },
        ...readings.map(a => ({ value: readingCid(a), label: readingName(a) })),
    ];

    function pick(kind, v) {
        if (kind === 'location') onChange({ location_id: v === AUTO ? null : v });
        if (kind === 'look') {
            const p = v === AUTO ? null : types.get(v);
            onChange({ look_like: p ? { protocol: p.dev.protocol, type_id: p.svc.endpoint_type_id } : null });
        }
        if (kind === 'headline') onChange({ headline_cid: v === AUTO ? null : v });
        setSheet(null);
    }

    function commitLabel() {
        onLabel(labeling, labelText.trim() || null);
        setLabeling(null);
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
            {row('location', t('kit.location'), locationText, () => setSheet('location'))}
            <div className="drawer-divider" />
            {row('look', t('kit.look_like'), lookText, () => setSheet('look'))}
            <div className="drawer-divider" />
            {row('headline', t('kit.headline'), headlineText, () => setSheet('headline'))}
            {parts.length > 0 && <>
                <div className="drawer-divider" />
                <div className="drawer-item dim font-sm">{t('kit.labels_lead')}</div>
                {parts.map(p => row(p.endpoint_cid, serviceLabel(p.svc), p.label || t('kit.label_none'),
                    () => { setLabelText(p.label ?? ''); setLabeling(p.endpoint_cid); }))}
            </>}
        </CollapseCard>

        <BottomSheet open={sheet === 'location'} title={t('kit.location')}
            options={locationOptions} value={value.location_id ?? AUTO} searchable
            onSelect={v => pick('location', v)} onClose={() => setSheet(null)} />
        <BottomSheet open={sheet === 'look'} title={t('kit.look_like')}
            options={lookOptions}
            value={value.look_like ? typeKey(value.look_like.protocol, value.look_like.type_id) : AUTO}
            onSelect={v => pick('look', v)} onClose={() => setSheet(null)} />
        <BottomSheet open={sheet === 'headline'} title={t('kit.headline')}
            options={headlineOptions} value={value.headline_cid ?? AUTO}
            onSelect={v => pick('headline', v)} onClose={() => setSheet(null)} />

        <BottomSheet open={!!labeling} title={t('kit.label_title')} onClose={() => setLabeling(null)}>
            <div className="col gap-md pt-sm px-lg pb-md">
                <NameInput value={labelText} onChange={setLabelText} size="md" autoFocus
                           placeholder={t('kit.label_placeholder')}
                           onCommit={commitLabel} onCancel={() => setLabeling(null)} />
                <p className="font-sm dim">{t('kit.label_note')}</p>
                <button className="btn btn-primary" onClick={commitLabel}>{t('common.save')}</button>
            </div>
        </BottomSheet>
        </>
    );
}
