// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// kitSections.jsx — the parts of a kit's page that only a kit has
// ============================================================================
// A kit is services combined into ONE virtual service (design/Ranges_Design.md
// §5.5) of a TYPE we define (design/Kit_Types_Design.md). Its page
// (pageContainerDetail) shares the member editor with groups; these are the
// two things a group has no use for:
//
//   KitSummary       — the kit as one service: its picture, its chips (its
//                      placements, as on any service — utils/placements.js),
//                      when its headline last changed, and its toggle, laid
//                      out as a single-service device page's hero, not on a card
//   KitSettingsCard  — what belongs to the kit itself: its TYPE, chosen once
//                      when it is made (its members were fitted to it), its
//                      MEMBERS role by role — added (＋ per role), opened and
//                      slid away right here, so a kit has no separate members
//                      card (2026-10-20) — and its attributes. What it shows under its picture is a
//                      placement, like any service's. (Where it is sits on
//                      the page's location row, as a device's does —
//                      useLocationPicker.) A member has no name in the kit
//                      other than its own (migration 3042).
//
// The settings are BUFFERED with the rest of the page's edits (the header Save
// writes them); `value` is the working copy and `onChange` patches it.
// ============================================================================

import { useState } from 'react';
import { formatPascalCase, COMMANDS, canRun } from '../../../shared/Shared.js';
import { kitProblem, roleOf } from '../../../shared/KitTypes.js';
import { useT } from '../context/I18nContext.jsx';
import { pickPrimaryAttr } from '../utils/attributes.js';
import { kitRoleLabel } from '../utils/kitTypes.js';
import { placements, pictureSubjectItem } from '../utils/placements.js';
import { locationPathFull, serviceLabel } from '../utils/labels.js';
import { stripAutoName } from '../../../shared/Utils.js';
import { ForwardIcon, AddIcon } from '../utils/Icons.jsx';
import SwipeRow from './swipeRow.jsx';
import { ServiceArtwork, EndpointIcon, ReadingTags } from './deviceComponents.jsx';
import { controlFor, hasPictureSlot } from '../controls/index.js';
import { FallbackBoundary } from './errorBoundary.jsx';
import { useUser } from '../context/UserContext.js';
import { serviceTimestampLabel } from '../utils/display.js';
// The device page's hero layout — the same classes, so a kit's page and a
// one-service device's page cannot drift apart.
import heroStyles from '../pages/pageDeviceDetail.module.css';
import BottomSheet from './bottomSheet.jsx';
import CollapseCard from './collapseCard.jsx';
import { ReadingsRow, UnderPictureRow } from './readingsSheet.jsx';
import ToggleButton from './toggleButton.jsx';


/** The kit as one service: picture, chips and last change, as a page hero. */
export function KitSummary({ kit, send }) {
    const { t }        = useT();
    const { settings } = useUser();
    const svc = kit?.services?.[0];
    if (!svc) return null;
    const online        = kit.status === 1;
    const primaryAttr   = pickPrimaryAttr(svc.primary_attrs);
    const CustomControl = controlFor(svc);
    const lastChanged   = serviceTimestampLabel(primaryAttr, svc.date_commissioned, settings, t);
    return (
        <>
        <div className={heroStyles.servicesSection}>
            <div className={heroStyles.serviceColumn}>
                <ServiceArtwork online={online}>
                    {CustomControl ? (
                        <FallbackBoundary
                            label={svc.endpoint_cid}
                            fallback={<EndpointIcon svc={svc} online={online} iconHeight={80} showValue />}>
                            <CustomControl service={svc} online={online} variant="detail" send={send} />
                        </FallbackBoundary>
                    ) : (
                        <EndpointIcon svc={svc} online={online} iconHeight={80} showValue />
                    )}
                </ServiceArtwork>
                <ReadingTags items={placements(svc, { pictureSlot: hasPictureSlot(svc) }).chips} />
                {lastChanged && <span className="font-md dim">{lastChanged}</span>}
            </div>
        </div>
        {/* The kit's one toggle — a garage door's open/close, a lock's
                lock/unlock, its one switchable member's power — where a device
                page has it: the action row under the picture, at the right
                (ToggleButton). */}
        <div className="row px-md pt-sm">
            <ToggleButton svc={svc} send={send} online={online} className="btn btn-icon ml-auto" />
        </div>
        </>
    );
}

/**
 * @param {object}   kit       - the saved kit device (App list), for its readings
 * @param {object[]} members   - the working member list: [{ endpoint_cid }]
 * @param {Function} resolve   - endpoint_cid → { svc, dev } | null (live)
 * @param {object}   value     - { endpoint_type_id }
 * @param {Function} onChange  - (patch) → void
 * @param {object[]} types     - the kit types (useKitTypes)
 * @param {boolean}  isNew     - not saved yet: the type can still be chosen
 * @param {object[]} locations - for each member's location
 * @param {Function} onAddMember    - (role) → opens the picker for that role
 * @param {Function} onRemoveMember - (endpoint_cid) → buffered, like the rest
 * @param {Function} [onOpenMember] - (svc) → that service's page
 * @param {Function} onOpenReadings - opens the Readings sheet. It and the
 *                   "Under the picture" switch apply at once, like everywhere
 *                   else, so they are not part of the buffered edit the rest
 *                   of this card is.
 * @param {Function} send
 * @param {Function} [showToast]
 */
export function KitSettingsCard({ kit, members, resolve, value, onChange, types = [], isNew = false, locations = [],
                                 onAddMember, onRemoveMember, onOpenMember, onOpenReadings, send, showToast }) {
    const { t }    = useT();
    const { user } = useUser();
    const [sheet, setSheet] = useState(null);   // 'type'

    const Type_    = types.find(T_ => T_.endpoint_type_id === value.endpoint_type_id) ?? null;
    const typeName = T_ => formatPascalCase(T_?.name ?? '');
    // What keeps it from being a whole kit of its type — said before Save.
    const clusters = (members || []).map(m => resolve(m.endpoint_cid)?.svc?.headline_cluster_id)
        .filter(c => c != null);
    const problem  = Type_ ? kitProblem(Type_, clusters) : null;

    // The services filling each role: "Door Sensor · Garage". The service's
    // own name — not the label resolver's "Garage Door → Door Sensor", which
    // names a member through its kit, and inside the kit says nothing.
    const filling = R_ => (members || []).map(m => resolve(m.endpoint_cid)).filter(Boolean)
        .filter(({ svc }) => roleOf(Type_, svc.headline_cluster_id)?.role === R_.role)
        .map(({ svc, dev }) => {
            const name = stripAutoName(serviceLabel(svc));
            const loc  = locationPathFull(svc.location_id ?? dev.location_id ?? null, locations);
            return { key: svc.endpoint_cid, svc, text: loc ? `${name} · ${loc}` : name };
        });

    const row = (key, label, text, onClick) => (
        <div key={key} className={`drawer-item drawer-item--spread${onClick ? ' pointer' : ''}`} onClick={onClick}>
            <span className="dim">{label}</span>
            <span className="row gap-xs">
                <span className="font-md text-right">{text}</span>
                {onClick && <ForwardIcon />}
            </span>
        </div>
    );

    return (
        <>
        <CollapseCard title={t('kit.settings_title')} defaultExpanded={true} persistKey="kit-settings">
            {row('type', t('kit.type_label'), Type_ ? typeName(Type_) : t('kit.type_pick'),
                 isNew ? () => setSheet('type') : null)}
            {Type_?.roles.map(R_ => {
                const filled = filling(R_);
                const room   = R_.max_count == null || filled.length < R_.max_count;
                return (
                    <div key={R_.role}>
                        <div className="drawer-divider" />
                        <div className="drawer-item drawer-item--spread">
                            <span className="font-sm dim">{kitRoleLabel(R_, t)}</span>
                            {room && onAddMember && (
                                <button className="btn btn-icon btn-icon--small" title={t('detail.add_member')}
                                        onClick={() => onAddMember(R_.role)}>
                                    <AddIcon />
                                </button>
                            )}
                        </div>
                        {filled.length === 0 && (
                            <div className="drawer-item"><span className="font-md dim">{t('kit.role_empty')}</span></div>
                        )}
                        {/* Each member: open it, or slide it out (buffered — Save). */}
                        {filled.map(f => (
                            <SwipeRow key={f.key} onDelete={() => onRemoveMember?.(f.key)} undoLabel="common.removing">
                                <div className={`drawer-item drawer-item--spread${onOpenMember ? ' pointer' : ''}`}
                                     onClick={onOpenMember ? () => onOpenMember(f.svc) : undefined}>
                                    <span className="font-md">{f.text}</span>
                                    {onOpenMember && <ForwardIcon />}
                                </div>
                            </SwipeRow>
                        ))}
                    </div>
                );
            })}
            {problem && (
                <div className="drawer-item"><span className="font-sm status-error">
                    {t(problem.key, { role: problem.role ? t(`kit.role_${problem.role}`) : '' })}
                </span></div>
            )}
            {kit?.services?.[0] && canRun(user, COMMANDS.READING_SET_PLACEMENT)
                && pictureSubjectItem(kit.services[0], { pictureSlot: hasPictureSlot(kit.services[0]) }) && (
                <>
                <div className="drawer-divider" />
                <UnderPictureRow svc={kit.services[0]} pictureSlot={hasPictureSlot(kit.services[0])}
                                 send={send} showToast={showToast} />
                </>
            )}
            {kit?.services?.[0] && (
                <>
                <div className="drawer-divider" />
                <ReadingsRow svc={kit.services[0]} pictureSlot={hasPictureSlot(kit.services[0])}
                             onOpen={onOpenReadings} />
                </>
            )}
        </CollapseCard>

        <BottomSheet open={sheet === 'type'} title={t('kit.type_label')}
            options={types.map(T_ => ({ value: T_.endpoint_type_id, label: typeName(T_) }))}
            value={value.endpoint_type_id ?? null}
            onSelect={v => { onChange({ endpoint_type_id: v }); setSheet(null); }}
            onClose={() => setSheet(null)} />
        </>
    );
}
