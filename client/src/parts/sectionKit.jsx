// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sectionKit.jsx — the parts of a kit's page that only a kit has
// ============================================================================
// A kit is services combined into ONE virtual service (design/Ranges_Design.md
// §5.5) of a TYPE we define (design/Kit_Types_Design.md). Its page
// (pageContainerDetail) is shared with groups; these are the parts a group
// has no use for. Its two cards are cards/cardKitSettings.jsx (type, members
// role by role, state verification, attributes) and cards/cardKitGroups.jsx
// (the groups its members are in, read-only).
//
//   KitSummary       — the kit as one service: its picture, its chips (its
//                      placements, as on any service — utils/placements.js),
//                      when its headline last changed, and its toggle, laid
//                      out as a single-service device page's hero, not on a card
//   KitAccessCodes   — each member's access codes, as cards of the page's grid.
//   KitRoleRows      — the type and the members role by role, with what keeps
//                      them from being a whole kit. The settings card and the
//                      New Kit sheet (sheetNewContainer.jsx) both draw these.
//                      A member has no name in the kit other than its own
//                      (migration 3042).
//   KitMemberSheet   — pick services to fill a role.
//
// ★★ A MEMBER HAS NO SERVICE PAGE OF ITS OWN (design/Kit_Types_Design.md
// §11): what only a member's page used to offer is drawn here, per member,
// from kitMembers — access codes under the picture (KitSummary), state
// verification on cardKitSettings, its groups on cardKitGroups; override and
// interlocks on the kit's Behaviors page.
//
// Everything here saves AS YOU GO (design/Save_Rules_Design.md): a member
// added or slid away is written at once by the page. The New Kit sheet holds
// its picks until Create, because a kit is never made incomplete.
// ============================================================================

import { useState } from 'react';
import { formatPascalCase, COMMANDS, canRun } from '../../../shared/Shared.js';
import { kitProblem, memberProblem, roleOf } from '../../../shared/KitTypes.js';
import { useT } from '../context/I18nContext.jsx';
import { pickPrimaryAttr } from '../utils/attributes.js';
import { kitRoleLabel, kitProblemText, resolveKitMember, kitClusters, kitCandidates, kitMembers, kitMemberLabel } from '../utils/kitTypes.js';
import { useLabel } from '../context/LabelContext.jsx';
import { placements } from '../utils/placements.js';
import { locationPathFull, qualifyLabel } from '../utils/labels.js';
import { ForwardIcon, AddIcon, serviceImageKey } from '../utils/Icons.jsx';
import SwipeRow from './rowSwipe.jsx';
import { ServiceArtwork, EndpointIcon, ReadingTags, ServiceOptionIcon } from './deviceComponents.jsx';
import { controlFor, hasPictureSlot } from '../controls/index.js';
import { FallbackBoundary } from './errorBoundary.jsx';
import { useUser } from '../context/UserContext.js';
import { serviceTimestampLabel } from '../utils/display.js';
// The device page's hero layout — the same classes, so a kit's page and a
// one-service device's page cannot drift apart.
import heroStyles from '../pages/pageDeviceDetail.module.css';
import Sheet from './sheet.jsx';
import ToggleButton from './buttonToggle.jsx';
import AccessCodesSection from '../cards/cardAccessCodes.jsx';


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
                            fallback={<EndpointIcon svc={svc} online={online} iconHeight={80} />}>
                            <CustomControl service={svc} online={online} variant="detail" send={send} />
                        </FallbackBoundary>
                    ) : (
                        <EndpointIcon svc={svc} online={online} iconHeight={80} />
                    )}
                </ServiceArtwork>
                <ReadingTags items={placements(svc, { pictureSlot: hasPictureSlot(svc) }).chips} />
                {lastChanged && <span className="font-md dim mt-sm">{lastChanged}</span>}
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
 * A member's access codes (a lock) as a card of the kit page's card grid —
 * where its other cards are, and sized like them. A device page has them under
 * the picture, inside the service's column; a kit's hero has no column, so
 * there they spanned the whole page. Each section hides itself on a service
 * that cannot hold codes.
 */
export function KitAccessCodes({ kit, devices, send }) {
    const { user } = useUser();
    if (!canRun(user, COMMANDS.CREDENTIAL_LIST)) return null;
    return kitMembers(kit, devices).map(({ svc: m }) => (
        <AccessCodesSection key={m.endpoint_cid} className=""
            cluster_cid={pickPrimaryAttr(m.primary_attrs)?.cluster_cid ?? null}
            send={send} />
    ));
}

/**
 * The type, then each role with the services filling it, then what keeps
 * them from being a whole kit. The type is chosen once, when the kit is made
 * (its members are fitted to it): `onPickType` is passed only then.
 * `onRemoveMember(endpoint_cid, problem)` is told what the kit would lack
 * without that member — null when nothing — so the caller can ask first.
 */
export function KitRoleRows({ Type_, types = [], onPickType = null, memberCids, devices, locations = [],
                              onAddMember, onRemoveMember, onOpenMember }) {
    const { t } = useT();
    const [typeSheet, setTypeSheet] = useState(false);
    const typeName = T_ => formatPascalCase(T_?.name ?? '');
    const problem  = Type_ ? kitProblem(Type_, kitClusters(devices, memberCids)) : null;
    const without  = cid => Type_ ? kitProblem(Type_, kitClusters(devices, memberCids.filter(c => c !== cid))) : null;

    // The services filling each role: "Door Sensor (Garage)" (kitMemberLabel).
    const filling = R_ => memberCids.map(cid => resolveKitMember(devices, cid)).filter(Boolean)
        .filter(({ svc }) => roleOf(Type_, svc.headline_cluster_id)?.role === R_.role)
        .map(({ svc, dev }) => {
            const name = kitMemberLabel(svc);
            const loc  = locationPathFull(svc.location_id ?? dev.location_id ?? null, locations);
            return { key: svc.endpoint_cid, svc, text: qualifyLabel(name, loc) };
        });

    // ONE block, tight: the type and the parts it needs are one thing, so the
    // card's gap stays outside it and its one-line rows take half the padding.
    return (
        <>
        <div style={{ '--drawer-item-py': 'var(--space-xs)' }}>
        <div className={`drawer-item drawer-item--spread${onPickType ? ' pointer' : ''}`}
             onClick={onPickType ? () => setTypeSheet(true) : undefined}>
            <span className="dim">{t('kit.type_label')}</span>
            <span className="row gap-xs">
                <span className="font-md text-right">{Type_ ? typeName(Type_) : t('kit.type_pick')}</span>
                {onPickType && <ForwardIcon />}
            </span>
        </div>
        {Type_?.roles.map(R_ => {
            const filled = filling(R_);
            const room   = R_.max_count == null || filled.length < R_.max_count;
            // No divider between roles: the type and every role it needs are
            // one block, the parts of one kit.
            return (
                <div key={R_.role}>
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
                    {/* Each member: open it, or slide it out. One the kit
                        needs asks first, so it skips the undo wait. */}
                    {filled.map(f => {
                        const lack = without(f.key);
                        return (
                            <SwipeRow key={f.key} onDelete={() => onRemoveMember?.(f.key, lack)}
                                      undo={!lack} undoLabel="common.removing">
                                <div className={`drawer-item drawer-item--spread${onOpenMember ? ' pointer' : ''}`}
                                     onClick={onOpenMember ? () => onOpenMember(f.svc) : undefined}>
                                    <span className="font-md">{f.text}</span>
                                    {onOpenMember && <ForwardIcon />}
                                </div>
                            </SwipeRow>
                        );
                    })}
                </div>
            );
        })}
        {problem && (
            <div className="drawer-item"><span className="font-sm status-error">{kitProblemText(problem, t)}</span></div>
        )}
        </div>
        {onPickType && (
            <Sheet open={typeSheet} title={t('kit.type_label')}
                options={types.map(T_ => ({ value: T_.endpoint_type_id, label: typeName(T_) }))}
                value={Type_?.endpoint_type_id ?? null}
                onSelect={v => onPickType(v)}
                onClose={() => setTypeSheet(false)} />
        )}
        </>
    );
}

/**
 * Pick services to fill `role` of a kit of Type_ (any role when null).
 * Done hands back the picks the type has room for, in order — two
 * temperatures picked together are one too many — and, when one was turned
 * away, why. `doneSaves`: the caller writes them at once (the kit's own page),
 * not into a new kit's draft.
 */
export function KitMemberSheet({ open, Type_, memberCids, role = null, kit_cid = null, devices, locations = [],
                                 doneSaves = false, onDone, onCancel }) {
    const { t } = useT();
    const { service: labelService } = useLabel();
    const [picked, setPicked] = useState([]);

    const options = kitCandidates(devices, Type_, memberCids, { role, kit_cid }).map(({ svc, dev }) => {
        const name = labelService(svc, dev).label;
        const loc  = locationPathFull(svc.location_id ?? dev.location_id ?? null, locations);
        return { value: svc.endpoint_cid, label: qualifyLabel(name, loc),
                 icon: <ServiceOptionIcon image_key={serviceImageKey(svc)} /> };
    });

    function done() {
        const have = kitClusters(devices, memberCids);
        const ids  = [];
        let why    = null;
        for (const cid of picked) {
            const c = resolveKitMember(devices, cid)?.svc?.headline_cluster_id;
            const problem = memberProblem(Type_, have, c);
            if (problem) { why = kitProblemText(problem, t); continue; }
            have.push(c);
            ids.push(cid);
        }
        setPicked([]);
        onDone(ids, why);
    }

    return (
        <Sheet open={open} title={t('detail.add_member')} options={options}
            multiSelect values={picked} doneSaves={doneSaves}
            onSelect={cid => setPicked(prev => prev.includes(cid) ? prev.filter(c => c !== cid) : [...prev, cid])}
            onClose={done} onCancel={() => { setPicked([]); onCancel(); }} />
    );
}
