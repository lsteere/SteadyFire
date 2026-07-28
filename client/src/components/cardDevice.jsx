// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardDevice.jsx
// ============================================================================
// Formats and displays one device inside a card. The card shell (wrapper,
// online/offline class) is owned by the caller.
//
// Input shape (from DEVICE_GET_ALL):
//   device  = { device_cid, name, serial_number, location_id, node_cid, bridge_cid,
//               status, protocol, is_bridge, wifi_rssi, services: [...] }
//   service = { endpoint_cid, endpoint_type_id, endpoint_type_name, icon_name,
//               name, sort, primary_attrs: [...] }

import { deviceLabel, serviceLabel, pickPrimaryAttr, pickToggleAttr, pickLevelAttr, formatElapsedSince, locationPathFull, cardActivate } from '../utils/helpers.js';
import { useSeverity } from '../context/SeverityContext.jsx';
import { COMMANDS } from '../../../shared/Shared.js';
import { PowerIcon, FavoriteButton, GroupIcon, KitIcon } from '../utils/Icons.jsx';
import { EndpointIcon, DeviceBadges } from './_deviceComponents.jsx';
import { CONTROL_REGISTRY }        from './controls/index.js';
import ServiceCard                 from './_serviceCard.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function DeviceSummary({ device, send, locations, onControl, onProperties, favorites, onToggleFavorite, onOpenService = null, dragHandle = null, serviceCid = null }) {

    const { t } = useT();
    const { forDevice } = useSeverity();
    const online = device.status === 1;
    // One rule for the whole product: level 1 or above is worth a glance, so it
    // earns the ⚠ badge. Replaces the old per-tier `warns` flag, which was a
    // second opinion that could disagree with the tint beside it.
    const warns = forDevice(device).level > 0;

    const locationName = locationPathFull(device.location_id, locations) || null;

    const services = (device.services || [])
        .filter(svc => svc.endpoint_type_name)
        .map(svc => {
            const primaryAttr = pickPrimaryAttr(svc.primary_attrs);
            const onOffAttr   = pickToggleAttr(svc.primary_attrs);
            const levelAttr   = pickLevelAttr(svc.primary_attrs);
            return { svc, primaryAttr, onOffAttr, levelAttr };
        });

    // A group or kit is a member-container: members are foreign service leaves
    // rendered standalone with their own per-device chrome (status / location /
    // badges), and the container shows no per-service stars and no aggregate
    // power button. Groups have no collective on/off yet (deferred); kits never
    // have one by design (a kit is a viewport, not a controllable unit).
    const isMemberContainer = device.is_group || device.is_kit;
    const primaryOnOff    = isMemberContainer ? null : (services.find(s => s.onOffAttr)?.onOffAttr ?? null);
    const isOn            = primaryOnOff?.is_active === true;
    const bridgeStatus = device.is_bridge ? (online ? t('status.online') : t('status.offline')) : null;
    const serviceEpCids = services.map(s => s.svc.endpoint_cid);

    // serviceCid → render ONE service of this (multi-service) device as a
    // STANDALONE card: the service shown outside its native device container
    // (a per-service favorite on Home, a SET member, …). It adopts the
    // single-service-device-card format — the service's own label + the parent
    // device's location/badges — and its star is keyed to the service, mutually
    // exclusive with the whole-device favorite.
    if (serviceCid) {
        const entry = services.find(s => s.svc.endpoint_cid === serviceCid);
        if (!entry) return null;
        const { svc, primaryAttr, onOffAttr, levelAttr } = entry;
        return (
            <ServiceCard
                svc={svc}
                primaryAttr={primaryAttr}
                onOffAttr={onOffAttr}
                levelAttr={levelAttr}
                online={online}
                send={send}
                onOpen={onOpenService ? () => onOpenService(svc) : null}
                favorite={onToggleFavorite ? { cid: svc.endpoint_cid, favorites, onToggle: onToggleFavorite, exclusiveWith: [device.device_cid] } : null}
                standalone={{
                    label: serviceLabel(svc),
                    locationName,
                    protocol: device.protocol,
                    isThread: device.is_thread,
                    repeaterRole: device.repeater_role,
                    wifiRssi: device.wifi_rssi,
                    battery: device.battery,
                    offlineSince: device.offline_since,
                    tier: device.importance,
                    dragHandle,
                }}
            />
        );
    }

    // A multi-service device (or a group) is a CONTAINER: a compact device
    // header + one tappable ServiceCard per service. Single-service devices and
    // bridges fall through to the bare single-card layout below.
    const isContainer = !device.is_bridge && (isMemberContainer || services.length > 1);
    if (isContainer) {
        // Every container's services get the same breathing room above/below —
        // a multi-service device reads exactly like a kit's member list.
        const servicePad = { padding: 'var(--space-sm) 0' };
        return (
            <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>

                {/* Container header — the physical device / group identity.
                    Mirrors the settings (CollapseCard) header: dim title text and
                    breathing room below before the member list. */}
                <div className="card-header--sticky"
                     style={{ display: 'flex', flexDirection: 'row', gap: 'var(--space-sm)', alignItems: 'flex-start', paddingBottom: 'var(--space-sm)', cursor: onControl ? 'pointer' : 'default' }}
                     onClick={cardActivate(onControl ? e => { e.stopPropagation(); onControl(); } : null)}>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                        <div className="name font-lg dim">
                            {!online && warns && <span className="broken-badge" title={t('status.offline')}>⚠</span>}
                            {device.is_group && <GroupIcon style={{ verticalAlign: 'middle', marginRight: 'var(--space-xs)' }} />}
                            {device.is_kit && <KitIcon style={{ verticalAlign: 'middle', marginRight: 'var(--space-xs)' }} />}
                            {deviceLabel(device)}
                        </div>
                        {locationName && <div className="dim font-md text-left">{locationName}</div>}
                        {!online && (
                            <span className="primary-value font-md">
                                Offline{device.offline_since && <span> · {formatElapsedSince(device.offline_since)}</span>}
                            </span>
                        )}
                    </div>
                    {/* Badges sit on the header's top row, inline with the favorite,
                        so a wrapping device title can't drag them onto a second line. */}
                    {(onToggleFavorite || dragHandle || device.protocol || device.is_thread || (online && device.wifi_rssi != null) || (online && device.battery != null)) && (
                        <div className="row-actions shrink-0">
                            <DeviceBadges protocol={device.protocol} isThread={device.is_thread} repeaterRole={device.repeater_role} wifiRssi={device.wifi_rssi} battery={device.battery} online={online} />
                            {onToggleFavorite && (
                                <span style={{ width: 30, display: 'flex', justifyContent: 'center', flexShrink: 0 }}>
                                    {/* Whole-device favorite — mutually exclusive with its
                                        services' favorites. Groups/kits have no per-service
                                        stars, so nothing to exclude. */}
                                    <FavoriteButton cid={device.device_cid} favorites={favorites} onToggle={() => onToggleFavorite(device.device_cid, { exclusiveWith: isMemberContainer ? [] : serviceEpCids })} />
                                </span>
                            )}
                            {dragHandle && (
                                <span style={{ width: 30, display: 'flex', justifyContent: 'center', flexShrink: 0 }}>{dragHandle}</span>
                            )}
                        </div>
                    )}
                </div>

                {/* One ServiceCard per service — the leaf the user taps into.

                    A GROUP is not a member's native device card, so members
                    render in STANDALONE single-service format with their OWN
                    parent-device chrome (per-member label / location / badges /
                    online). A multi-service DEVICE is native to its services, so
                    those stay embedded leaves (and carry per-service stars). */}
                <div className="mt-xs">
                    {services.map(({ svc, primaryAttr, onOffAttr, levelAttr }, i) => (
                        <div key={svc.endpoint_cid}>
                            {/* Divider sits OUTSIDE the padded wrapper so the per-service
                                padding falls symmetrically on both sides — the line stays
                                centered between the two service cards. */}
                            {i > 0 && <div className="drawer-divider" />}
                            <div style={servicePad}>
                            <ServiceCard
                                svc={svc}
                                primaryAttr={primaryAttr}
                                onOffAttr={onOffAttr}
                                levelAttr={levelAttr}
                                online={isMemberContainer ? (svc.status != null ? svc.status === 1 : online) : online}
                                send={send}
                                onOpen={onOpenService ? () => onOpenService(svc) : null}
                                favorite={(!isMemberContainer && onToggleFavorite) ? { cid: svc.endpoint_cid, favorites, onToggle: onToggleFavorite, exclusiveWith: [device.device_cid] } : null}
                                standalone={isMemberContainer ? {
                                    label:        serviceLabel(svc),
                                    locationName: locationPathFull(svc.location_id, locations) || null,
                                    protocol:     svc.protocol,
                                    isThread:     svc.is_thread,
                                    repeaterRole: svc.repeater_role,
                                    wifiRssi:     svc.wifi_rssi,
                                    battery:      svc.battery,
                                    offlineSince: svc.offline_since,
                                    tier:         svc.importance,
                                    // Container member → paints its own severity edge, because
                                    // this card shows a rollup of several different devices.
                                    member:       true,
                                } : null}
                            />
                            </div>
                        </div>
                    ))}
                </div>

            </div>
        );
    }

    // Single-service device → the unified service card in STANDALONE mode: the
    // service IS the card, dressed with its parent device's chrome (location,
    // badges, favorite, drag, power). This is the single-service-device-card
    // format, now sourced from the one reusable ServiceCard.
    if (!device.is_bridge && services.length === 1) {
        const { svc, primaryAttr, onOffAttr, levelAttr } = services[0];
        return (
            <ServiceCard
                svc={svc}
                primaryAttr={primaryAttr}
                onOffAttr={onOffAttr}
                levelAttr={levelAttr}
                online={online}
                send={send}
                onOpen={
                    onOpenService ? () => onOpenService(svc)
                        : onControl ? () => onControl()
                        : onProperties ? () => onProperties()
                        : null
                }
                favorite={onToggleFavorite ? { cid: device.device_cid, favorites, onToggle: onToggleFavorite, exclusiveWith: serviceEpCids } : null}
                standalone={{
                    label: deviceLabel(device),
                    locationName,
                    protocol: device.protocol,
                    isThread: device.is_thread,
                    repeaterRole: device.repeater_role,
                    wifiRssi: device.wifi_rssi,
                    battery: device.battery,
                    offlineSince: device.offline_since,
                    tier: device.importance,
                    dragHandle,
                }}
            />
        );
    }

    // Bridge (or the rare device with no resolved services) — a device-level
    // summary card: identity + online/offline status. Not a service, so it
    // keeps its own bare layout rather than the ServiceCard.
    return (
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>

            {/* Primary row — icon column left, name/location/status right. The
                whole row opens the device (cardActivate lets the power button,
                favorite and drag handle keep their own clicks). */}
            <div className="card-layout"
                 style={(onControl || onProperties) ? { cursor: 'pointer' } : undefined}
                 onClick={cardActivate(
                     onControl ? e => { e.stopPropagation(); onControl(); }
                         : (onProperties ? e => { e.stopPropagation(); onProperties(); } : null)
                 )}>

                <div
                    className="card-right"
                    style={{ position: 'relative', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', width: 60 }}
                >
                    {services
                        .filter(({ svc }) => !device.is_bridge || svc.icon_name === 'Aggregator')
                        .slice(0, 1)
                        .map(({ svc, primaryAttr }) => {
                            const CustomControl = CONTROL_REGISTRY[svc.icon_name] ?? null;
                            // A plain icon is artwork and opens the device with the
                            // rest of the row; a live control owns its own touches.
                            return CustomControl
                                ? <span key={svc.endpoint_cid} data-no-activate="" style={{ display: 'inline-flex' }}>
                                      <CustomControl service={svc} online={online} iconHeight={45} />
                                  </span>
                                : <EndpointIcon key={svc.endpoint_cid} svc={svc} primaryAttr={primaryAttr} online={online} />;
                        })}
                </div>

                <div className="card-left" style={{ flexDirection: 'row', gap: 'var(--space-sm)', alignItems: 'stretch' }}>

                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                        <div className="name font-lg">
                            {!online && warns && <span className="broken-badge" title={t('status.offline')}>⚠</span>}
                            {deviceLabel(device)}
                        </div>

                        {locationName && (
                            <div className="dim font-md text-left">{locationName}</div>
                        )}

                        {(bridgeStatus || !online) && (
                            <div className="device-values-group mt-0">
                                {!online
                                    ? <span className="primary-value font-lg">
                                          Offline
                                          {device.offline_since && (
                                              <span> · {formatElapsedSince(device.offline_since)}</span>
                                          )}
                                      </span>
                                    : <span className="primary-value font-md">{bridgeStatus}</span>
                                }
                            </div>
                        )}
                    </div>

                    {/* Right column: favorite/drag pinned TOP, power button pinned BOTTOM */}
                    <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', alignItems: 'flex-end', flexShrink: 0 }}>
                        <div className="row-actions">
                            {/* Badges inline with the favorite on the top row (out of the
                                wrapping title). 30px box (= PowerIcon width) centers the
                                icon over the power button below; the icon button itself is
                                only 25px, so right-aligning alone leaves it skewed right. */}
                            <DeviceBadges protocol={device.protocol} isThread={device.is_thread} repeaterRole={device.repeater_role} wifiRssi={device.wifi_rssi} battery={device.battery} online={online} />
                            {onToggleFavorite && (
                                <span style={{ width: 30, display: 'flex', justifyContent: 'center', flexShrink: 0 }}>
                                    <FavoriteButton cid={device.device_cid} favorites={favorites} onToggle={onToggleFavorite} />
                                </span>
                            )}
                            {dragHandle && (
                                <span style={{ width: 30, display: 'flex', justifyContent: 'center', flexShrink: 0 }}>
                                    {dragHandle}
                                </span>
                            )}
                        </div>
                        {online && primaryOnOff && (
                            <button
                                style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center' }}
                                title={isOn ? t('device.turn_off') : t('device.turn_on')}
                                onClick={e => { e.stopPropagation(); send(COMMANDS.CLUSTER_TOGGLE, { cluster_cid: primaryOnOff.cluster_cid, command: 'Toggle' }).catch(() => {}); }}
                            >
                            <PowerIcon tone={isOn ? 'accent-amber' : 'muted'} />
                            </button>
                        )}
                    </div>

                </div>

            </div>

        </div>
    );
}