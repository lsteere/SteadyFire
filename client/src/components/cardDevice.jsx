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

import { deviceLabel, serviceLabel, serviceOnline, pickPrimaryAttr, pickToggleAttr, pickLevelAttr, locationPathFull, cardActivate } from '../utils/helpers.js';
import { useSeverity } from '../context/SeverityContext.jsx';
import { COMMANDS } from '../../../shared/Shared.js';
import { PowerIcon, FavoriteButton, GroupIcon, KitIcon } from '../utils/Icons.jsx';
import { EndpointIcon, DeviceBadges, ServiceArtwork } from './_deviceComponents.jsx';
import { CONTROL_REGISTRY }        from './controls/index.js';
import ServiceCard                 from './_serviceCard.jsx';
import SwipeRow                    from './_swipeRow.jsx';
import OfflineLabel                from './_offlineLabel.jsx';
import { useT } from '../context/I18nContext.jsx';

// ============================================================================
// Slide gestures — WHICH REGION MEANS WHICH LEVEL
// ============================================================================
// Out of service exists at two independent levels (migration 2009), so a card
// needs two places to express them. The rule is that a slide means THE WHOLE
// THING THE REGION REPRESENTS:
//
//   single-service device   the card IS the device        → device
//   multi-service header    the device's own identity row → device
//   multi-service row       one service leaf              → that service
//   bridged child           a service on a node it does
//                           NOT own — its "device" is the
//                           bridge, shared with siblings  → that service
//   bridge itself           the node                      → device (+ children)
//   group / kit             a VIEW over other cards'
//                           services, not a thing that
//                           can be out of service         → no gesture
//
// The bridged-child line is the one that looks like an exception and isn't:
// same rule, different referent. Sliding it at device level would take the
// bridge and every sibling down with it.
//
// ★ GRAB THE HEADER, MOVE THE WHOLE CARD. On a multi-service card the device
// gesture is scoped to the header by `handle`, but the SwipeRow wraps the
// entire container — so dragging the header slides the card, services and all.
// It has to: what is going out of service is the device, and a header that slid
// out from over its own service rows would read as the header being the thing
// disabled.
//
// That same `handle` is what arbitrates the nesting, which is why nesting is
// safe here. The outer gesture only ever arms on a press that landed in the
// header; each service row's gesture only on presses in its own row. Two
// SwipeRows sit inside one another but read DISJOINT regions, so no press is
// ever ambiguous and neither needs to stopPropagation (which useSwipeRow
// forbids anyway — it would kill the gesture over the empty space a child
// spans). Remove the handle and they fight: one drag arms both.
// ============================================================================

export default function DeviceSummary({ device, send, locations, onControl, onProperties, favorites, onToggleFavorite, onOpenService = null, dragHandle = null, serviceCid = null, swipe = null }) {

    const { t } = useT();
    const { forDevice } = useSeverity();
    const online = device.status === 1;
    // One rule for the whole product: level 1 or above is worth a glance, so it
    // earns the ⚠ badge. Replaces the old per-tier `warns` flag, which was a
    // second opinion that could disagree with the tint beside it.
    //
    // The LEVEL is kept, not just the boolean, because the badge is painted from
    // it too — a ⚠ in a fixed amber beside a red card edge is the same
    // disagreement in a smaller place.
    const { level: sevLevel } = forDevice(device);
    const warns = sevLevel > 0;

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
    const serviceEpCids = services.map(s => s.svc.endpoint_cid);

    // ── Gesture wiring (see the block above the component) ──────────────────
    // A group/kit is a view, so it gets no gesture at any level — its members
    // carry their own on their own cards.
    const gestures     = (swipe && !isMemberContainer) ? swipe : null;
    // A bridged child's node belongs to the bridge, so its card-level slide is
    // service-level. The bridge's own card (is_bridge) is the node and keeps it.
    const isBridgeChild = !!device.bridge_cid && !device.is_bridge;

    // Device level: delete + the node's own out-of-service flag.
    const deviceSwipe = gestures ? {
        onDelete:  gestures.onDelete,
        onDisable: gestures.onToggleDevice && device.enabled !== 0 ? gestures.onToggleDevice : undefined,
        onEnable:  gestures.onToggleDevice && device.enabled === 0 ? gestures.onToggleDevice : undefined,
        open:      device.enabled === 0,
    } : null;

    // Service level: no delete — a service isn't a thing you can remove, only
    // mute. Built per service because `open` reads that service's own flag.
    const serviceSwipe = (svc) => (gestures?.onToggleService && svc?.endpoint_cid) ? {
        onDisable: svc.enabled !== 0 ? () => gestures.onToggleService(svc) : undefined,
        onEnable:  svc.enabled === 0 ? () => gestures.onToggleService(svc) : undefined,
        open:      svc.enabled === 0,
    } : null;

    // The card-level gesture, for the shapes where the card IS one thing. A
    // bridged child slides at SERVICE level (its node is the bridge's, shared
    // with every sibling) but still deletes at card level, where "delete" is
    // already the blocked-with-an-explanation path for exactly this case.
    const cardSwipe = !gestures ? null
        : isBridgeChild
            ? { ...serviceSwipe(services[0]?.svc), onDelete: gestures.onDelete }
            : deviceSwipe;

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
                online={serviceOnline(device, svc)}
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
            // The DEVICE gesture: grabbed by the header, but it is the WHOLE
            // card that slides — header and every service row together, because
            // what is going out of service is the device, not its title strip.
            // `handle` is what keeps this from fighting the per-service gestures
            // inside it: this one only ever arms on a press that landed in the
            // header, and those only on presses in their own rows. Disjoint
            // regions, so nesting them costs nothing.
            <SwipeRow
                style={{ display: 'flex', flexDirection: 'column', width: '100%' }}
                handle="[data-device-handle]"
                disabled={!deviceSwipe}
                onDelete={deviceSwipe?.onDelete}
                onDisable={deviceSwipe?.onDisable}
                onEnable={deviceSwipe?.onEnable}
                open={!!deviceSwipe?.open}
            >

                {/* Container header — the physical device / group identity.
                    Mirrors the settings (CollapseCard) header: dim title text and
                    breathing room below before the member list.

                    The badge cluster FLOATS into the top-right corner (see
                    .card-flow) so a long device name wraps around it and its
                    later lines run the full width of the header, rather than
                    stopping at the badges. A container header has no artwork of
                    its own, so it is a flow card whose icon column is absent. */}
                <div data-device-handle=""
                     className="card-header--sticky card-flow pb-sm"
                     style={{ cursor: onControl ? 'pointer' : 'default' }}
                     onClick={cardActivate(onControl ? e => { e.stopPropagation(); onControl(); } : null)}>
                    <div className="card-flow-text">
                        {/* Badges sit on the header's top row, inline with the favorite,
                            so a wrapping device title can't drag them onto a second line. */}
                        {(onToggleFavorite || dragHandle || device.protocol || device.is_thread || (online && device.wifi_rssi != null) || (online && device.battery != null)) && (
                            <div className="row-actions card-flow-actions">
                                <DeviceBadges protocol={device.protocol} isThread={device.is_thread} repeaterRole={device.repeater_role} wifiRssi={device.wifi_rssi} battery={device.battery} online={online} />
                                {onToggleFavorite && (
                                    <span className="icon-slot">
                                        {/* Whole-device favorite — mutually exclusive with its
                                            services' favorites. Groups/kits have no per-service
                                            stars, so nothing to exclude. */}
                                        <FavoriteButton cid={device.device_cid} favorites={favorites} onToggle={() => onToggleFavorite(device.device_cid, { exclusiveWith: isMemberContainer ? [] : serviceEpCids })} />
                                    </span>
                                )}
                                {dragHandle && (
                                    <span className="icon-slot">{dragHandle}</span>
                                )}
                            </div>
                        )}
                        {/* Inline pieces, spaced by .card-flow-text .name — the row
                            has to be inline content to wrap under the badges. */}
                        <div className="name font-lg dim">
                            {!online && warns && <span className="broken-badge" title={t('status.offline')}>⚠</span>}
                            {device.is_group && <GroupIcon style={{ verticalAlign: 'middle' }} />}
                            {device.is_kit && <KitIcon style={{ verticalAlign: 'middle' }} />}
                            <span>{deviceLabel(device)}</span>
                        </div>
                        {locationName && <div className="dim font-md text-left">{locationName}</div>}
                        {!online && <OfflineLabel since={device.offline_since} />}
                    </div>
                </div>

                {/* One ServiceCard per service — the leaf the user taps into.

                    A GROUP is not a member's native device card, so members
                    render in STANDALONE single-service format with their OWN
                    parent-device chrome (per-member label / location / badges /
                    online). A multi-service DEVICE is native to its services, so
                    those stay embedded leaves (and carry per-service stars). */}
                <div className="mt-xs">
                    {services.map(({ svc, primaryAttr, onOffAttr, levelAttr }, i) => {
                      const rowSwipe = serviceSwipe(svc);
                      return (
                        <div key={svc.endpoint_cid}>
                            {/* Divider sits OUTSIDE the padded wrapper so the per-service
                                padding falls symmetrically on both sides — the line stays
                                centered between the two service cards. */}
                            {i > 0 && <div className="drawer-divider" />}
                            {/* The service leaf's own slide — this service only.
                                Sibling of the header gesture above, never nested
                                inside it. No onDelete: a service can be muted but
                                not removed; removal is the device's to offer. */}
                            <SwipeRow style={servicePad}
                                disabled={!rowSwipe}
                                onDisable={rowSwipe?.onDisable}
                                onEnable={rowSwipe?.onEnable}
                                open={!!rowSwipe?.open}>
                            <ServiceCard
                                svc={svc}
                                primaryAttr={primaryAttr}
                                onOffAttr={onOffAttr}
                                levelAttr={levelAttr}
                                online={serviceOnline(device, svc)}
                                // Lets the leaf tell "my device is dark" (the
                                // header already says so) from "only I am" — an
                                // unplugged speaker on a live host, which nothing
                                // above this row reports.
                                deviceOnline={online}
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
                            </SwipeRow>
                        </div>
                      );
                    })}
                </div>

            </SwipeRow>
        );
    }

    // Single-service device → the unified service card in STANDALONE mode: the
    // service IS the card, dressed with its parent device's chrome (location,
    // badges, favorite, drag, power). This is the single-service-device-card
    // format, now sourced from the one reusable ServiceCard.
    if (!device.is_bridge && services.length === 1) {
        const { svc, primaryAttr, onOffAttr, levelAttr } = services[0];
        return (
            // The card IS the device here, so one gesture covers it — except for
            // a bridged child, whose card is a service on the bridge's node (see
            // cardSwipe). Same wrapper either way; only the level differs.
            <SwipeRow
                disabled={!cardSwipe}
                onDelete={cardSwipe?.onDelete}
                onDisable={cardSwipe?.onDisable}
                onEnable={cardSwipe?.onEnable}
                open={!!cardSwipe?.open}
            >
            <ServiceCard
                svc={svc}
                primaryAttr={primaryAttr}
                onOffAttr={onOffAttr}
                levelAttr={levelAttr}
                online={serviceOnline(device, svc)}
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
            </SwipeRow>
        );
    }

    // Bridge (or the rare device with no resolved services) — a device-level
    // summary card: identity + online/offline status. Not a service, so it keeps
    // its own bare layout rather than the ServiceCard — but the same flow one
    // (see .card-flow): the artwork holds its own column, the badge cluster
    // floats into the text's top-right corner so the name wraps around it, and
    // the power button is pegged to the card's bottom-right. The whole card
    // opens the device (cardActivate lets the power button, favorite and drag
    // handle keep their own clicks).
    return (
        // A bridge slides at NODE level, taking its children with it — that is
        // the correct reading, not a side effect: the children are services on
        // this very node, and the bridge going out of service is exactly what
        // stops them answering.
        <SwipeRow className="card-flow"
             disabled={!deviceSwipe}
             onDelete={deviceSwipe?.onDelete}
             onDisable={deviceSwipe?.onDisable}
             onEnable={deviceSwipe?.onEnable}
             open={!!deviceSwipe?.open}
             style={(onControl || onProperties) ? { cursor: 'pointer' } : undefined}
             onClick={cardActivate(
                 onControl ? e => { e.stopPropagation(); onControl(); }
                     : (onProperties ? e => { e.stopPropagation(); onProperties(); } : null)
             )}>

            <div className="card-flow-icon">
                {services
                    .filter(({ svc }) => !device.is_bridge || svc.icon_name === 'Aggregator')
                    .slice(0, 1)
                    .map(({ svc, primaryAttr }) => {
                        const CustomControl = CONTROL_REGISTRY[svc.icon_name] ?? null;
                        // A plain icon is artwork and opens the device with the
                        // rest of the row; a live control owns its own touches.
                        return (
                            <ServiceArtwork key={svc.endpoint_cid} online={online}>
                                {CustomControl
                                    ? <span data-no-activate="" className="row-inline">
                                          <CustomControl service={svc} online={online} iconHeight={45} />
                                      </span>
                                    : <EndpointIcon svc={svc} primaryAttr={primaryAttr} online={online} />}
                            </ServiceArtwork>
                        );
                    })}
            </div>

            <div className="card-flow-text">

                {/* Corner cluster — badges inline with the favorite and drag
                    handle, out of the wrapping title. */}
                <div className="row-actions card-flow-actions">
                    <DeviceBadges protocol={device.protocol} isThread={device.is_thread} repeaterRole={device.repeater_role} wifiRssi={device.wifi_rssi} battery={device.battery} online={online} />
                    {onToggleFavorite && (
                        <span className="icon-slot">
                            <FavoriteButton cid={device.device_cid} favorites={favorites} onToggle={onToggleFavorite} />
                        </span>
                    )}
                    {dragHandle && (
                        <span className="icon-slot">{dragHandle}</span>
                    )}
                </div>

                <div className="name font-lg">
                    {!online && warns && <span className="broken-badge" title={t('status.offline')}>⚠</span>}
                    <span>{deviceLabel(device)}</span>
                </div>

                {locationName && (
                    <div className="dim font-md text-left">{locationName}</div>
                )}

                {!online && <OfflineLabel since={device.offline_since} />}

                {online && primaryOnOff && (
                    <button
                        className="btn-bare card-flow-power"
                        title={isOn ? t('device.turn_off') : t('device.turn_on')}
                        onClick={e => { e.stopPropagation(); send(COMMANDS.CLUSTER_TOGGLE, { cluster_cid: primaryOnOff.cluster_cid, command: 'Toggle' }).catch(() => {}); }}
                    >
                        <PowerIcon tone={isOn ? 'accent-amber' : 'muted'} />
                    </button>
                )}

            </div>

        </SwipeRow>
    );
}