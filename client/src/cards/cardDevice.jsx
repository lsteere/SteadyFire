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

import { pickPrimaryAttr, pickToggleAttr, pickLevelAttr } from '../utils/attributes.js';
import { deviceLabel, serviceLabel, locationPathFull, offlineWhy } from '../utils/labels.js';
import { serviceOnline, cardActivate, isContainer } from '../utils/helpers.js';
import { headerSwipeFor, standaloneSwipeFor, memberSwipeFor } from '../utils/deviceGestures.js';
import { kitBadges } from '../utils/kitTypes.js';
import { useSeverity } from '../context/SeverityContext.jsx';
import { FavoriteButton, GroupIcon, KitIcon, DeviceIcon, ForwardIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { DeviceBadges }             from '../parts/deviceComponents.jsx';
import ServiceCard                 from './cardService.jsx';
import SwipeRow                    from '../parts/rowSwipe.jsx';
import OfflineLabel                from '../parts/offlineLabel.jsx';
import { useT } from '../context/I18nContext.jsx';
import { isEnabled } from '../../../shared/Utils.js';

// ============================================================================
// ONE SHAPE, WHATEVER THE SERVICE COUNT
// ============================================================================
// Every card is a device HEADER (name, location, badges) followed by one
// ServiceCard per service. There is no single-service layout and no bridge
// layout — those were three more shapes for the same object, and a card that
// changes structure with its service count teaches the user that the device and
// the service are sometimes the same thing and sometimes not, which is the one
// idea they were never supposed to need.
//
// A device with one service therefore shows a header and one row, and that is
// the point: the header is the hardware ("Eve Energy"), the row is what it does
// ("Light"). Both are real names now, stored separately and derived from
// different rules — see productIdentity in shared/Utils.js.
//
// A bridge and a device whose services have no resolved type render the same
// header with an EMPTY list. Still one shape; the list is just empty.
//
// ============================================================================
// Slide gestures — WHICH REGION MEANS WHICH LEVEL
// ============================================================================
// Out of service exists at two independent levels (migration 2009), so a card
// needs two places to express them. The rule is that a slide means THE WHOLE
// THING THE REGION REPRESENTS:
//
//   header                  the device's own identity row → device
//   service row             one service leaf              → that service
//   bridged child           a service on a node it does
//                           NOT own — its "device" is the
//                           bridge, shared with siblings  → that service
//   bridge itself           the node                      → device (+ children)
//   group / kit header      a VIEW over other cards'
//                           services, not a thing that
//                           can be out of service         → delete only
//   group / kit member row  right: that SERVICE, everywhere
//                           left:  its MEMBERSHIP only    → see memberSwipeFor
//
// ⚠ THE GROUP/KIT HEADER IS ABOUT OUT OF SERVICE, NOT ABOUT DELETE. A container
// has no collective on/off — its members carry their own flags, switched on
// their own rows — but the container itself is still removable,
// and its own header is the ONLY card that can offer it, because deleting a
// member is not deleting the container. Reading this line as "no gesture" is
// what silently disabled slide-to-delete on both tabs; see deviceGestures.js.
//
// The bridged-child line is the one that looks like an exception and isn't:
// same rule, different referent. Sliding it at device level would take the
// bridge and every sibling down with it — so what a bridged child mutes is
// always the SERVICE's flag, never the node's.
//
// ⚠ WHICH FLAG, not which region. Those are two questions and the answer to the
// first does not settle the second: with one service the flag rides up to the
// header like any other sole service's, and the card behaves exactly like an
// ordinary one-service card. See ★★ in deviceGestures.js.
//
// ★ A SOLE SERVICE SHOWS NO ROW-LEVEL STAR OR SLIDE. Both levels exist and both
// are real, but with one service the row-level ones are a choice with no
// consequence: favouriting the device and favouriting its only service produce
// the same Home card, and the two out-of-service flags silence the same single
// thing. Offering both would be asking the user to pick between two identical
// outcomes. The LAYOUT stays uniform; only these two affordances collapse, and
// they are invisible when absent.
//
// ★ GRAB THE HEADER, MOVE THE WHOLE CARD. On a card whose service rows slide,
// the device gesture is scoped to the header by `handle`, but the SwipeRow wraps
// the entire container — so dragging the header slides the card, services and
// all. It has to: what is going out of service is the device, and a header that
// slid out from over its own service rows would read as the header being the
// thing disabled.
//
// ⚠ ONLY WHEN THE ROWS ACTUALLY SLIDE. `handle` is a referee, and a referee with
// nothing to arbitrate just makes the card hard to grab: a sole-service device
// has inert rows, and scoping the gesture to the header there
// left everything below the title dead to the touch. See rowsLive below.
//
// That same `handle` is what arbitrates the nesting, which is why nesting is
// safe here. The outer gesture only ever arms on a press that landed in the
// header; each service row's gesture only on presses in its own row. Two
// SwipeRows sit inside one another but read DISJOINT regions, so no press is
// ever ambiguous and neither needs to stopPropagation (which useSwipeRow
// forbids anyway — it would kill the gesture over the empty space a child
// spans). Remove the handle and they fight: one drag arms both.
//
// `reorder` (Home's favourites) is where the held card can also be moved to, up
// or down: useDragReorder's reorderFor. It starts wherever the card's slide does.
//
// This component draws the .card itself, so a caller adds nothing around it;
// what a caller needs INSIDE the card (Home's Acknowledge) goes in `footer`.
// ============================================================================

export default function DeviceSummary({ device, devices = null, send, locations, onControl, favorites, onToggleFavorite, onOpenService = null, onOpenKit = null, reorder = null, serviceCid = null, swipe = null, footer = null }) {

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

    // A GROUP is a member-container: members are foreign service leaves
    // rendered standalone with their own per-device chrome (status / location /
    // badges), and the container shows no per-service stars. It has no
    // collective on/off, so power lives on the service rows.
    //
    // A KIT is not — it is ONE service (design/Ranges_Design.md §5.5), drawn
    // below as one standalone card, never as a card of its members' cards.
    const isMemberContainer = isContainer(device);

    // ── Gesture wiring (see the block above the component) ──────────────────
    // ⚠ ROWS ONLY — the header reads none of this; headerSwipeFor answers it.
    // A device's rows get serviceSwipe below, a container's get memberSwipeFor,
    // and the two are not the same answer: a member row can also leave its
    // container, which a service row of a device cannot.
    const rowGestures   = swipe;

    // Service level: no delete — a service isn't a thing you can remove, only
    // mute. Built per service because `open` reads that service's own flag.
    //
    // ★ IT STILL SLIDES LEFT, AND SAYS WHY. Withholding the handler made the row
    // refuse to move at all, and a gesture that does nothing is indistinguishable
    // from one that is broken — especially now the row has to be held before it
    // will move, so the user has already been told the row IS live. So the slide
    // tracks, and the commit spends itself on an explanation instead of a
    // deletion. Same shape as a bridged child on the header (removeBlockReason),
    // for the same reason: the answer to "why didn't that work" belongs on the
    // gesture that asked.
    const serviceSwipe = (svc) => (rowGestures?.onToggleService && svc?.endpoint_cid) ? {
        onDelete:  rowGestures.onDeleteServiceBlocked,
        onDisable: isEnabled(svc.enabled) ? () => rowGestures.onToggleService(svc) : undefined,
        onEnable:  !isEnabled(svc.enabled) ? () => rowGestures.onToggleService(svc) : undefined,
        open:      !isEnabled(svc.enabled),
    } : null;

    // With one service, the row-level SLIDE is a choice with no consequence —
    // see the ★ in the block above. (This once covered the row-level star too;
    // it no longer can. The star is per-service and the device has none of its
    // own, so a lone service's star is the only one there is.)
    //
    // ⚠ AND THAT INCLUDES A BRIDGED CHILD, which used to be excepted here on the
    // grounds that the row is the only place its out-of-service flag can live.
    // The flag's home was never the argument — WHICH flag it is was. It is the
    // service's either way, and headerSwipeFor now carries that one up, so a
    // one-service bridged device answers to exactly the gestures a one-service
    // ordinary device does. The old split gave the card two live regions for one
    // physical thing (header deletes, row mutes) and no way to tell them apart
    // by looking, which is the whole complaint.
    //
    // A service already muted on its own stays reachable either way: the detail
    // page shows a per-service banner carrying its own Enable button, which is
    // the path that can name WHICH thing it is putting back.
    const soleService  = services.length === 1 && !isMemberContainer;
    const showRowSwipe = !soleService;
    // The one service, when there is exactly one — handed to headerSwipeFor so a
    // bridged child can carry its flag on the header. See ★★ in deviceGestures.
    const soleSvc      = soleService ? services[0].svc : null;

    // Header level: delete, plus an out-of-service flag when the header is the
    // thing that HAS one — the node's for an ordinary device, the sole service's
    // for a bridged child. A member container gets delete alone; so does a
    // bridged child with more than one service, whose rows carry their own.
    // Declared after soleSvc, which it reads. See deviceGestures.js.
    const headerSwipe = headerSwipeFor(device, swipe, soleSvc);

    // ── Does anything INSIDE this card slide? ───────────────────────────────
    // The header `handle` below exists for exactly one reason: to keep the
    // device gesture from fighting the per-service ones nested in it. When no
    // row is live there is no fight, and the scoping is pure cost — it left the
    // whole body of the card (artwork, name, value line: nearly all of it)
    // inert, with the gesture hiding in a thin title strip. Half the house is a
    // one-service device, so "long-press does nothing" was the ordinary case.
    //
    // Note this asks whether the rows SLIDE, not whether they exist. Children
    // keep their own taps — SwipeRow's capture-phase guard is what stops an
    // armed release from firing them.
    const rowSwipeFor = (svc) => isMemberContainer ? memberSwipeFor(svc, swipe) : serviceSwipe(svc);
    const rowsLive = showRowSwipe && services.some(({ svc }) => !!rowSwipeFor(svc));
    // ★ NOT gated on !soleService any more. It used to be, because a lone
    // service's star and the device's were interchangeable — but the DEVICE
    // star is gone (migration 2081), so gating here would leave a one-service
    // device with no way to be favourited at all.
    const showRowStar  = !isMemberContainer && !!onToggleFavorite;

    // ★ A KIT IS ONE CARD: its one service, standalone, under the kit's own name,
    // location and star. Its slide is the header's (delete; no out-of-service of
    // its own — that lives on each member). A member that is offline is said in
    // words, since the kit stays online while any member answers. Its signal
    // and battery are its weakest member's, read live from `devices`.
    if (device.is_kit) {
        const svc = device.services?.[0];
        if (!svc) return null;
        const kitSwipe = headerSwipeFor(device, swipe);
        // Power only from the ONE member the server named (on_off_cluster_cid is
        // null when two can switch): with two, the card cannot know which was
        // meant, and the kit's page shows each member's own.
        const switchMember = (svc.primary_attrs || []).find(a => a.cluster_cid === svc.on_off_cluster_cid)?.member_endpoint_cid;
        const switchAttrs  = (svc.primary_attrs || []).filter(a => switchMember && a.member_endpoint_cid === switchMember);
        return (
            <SwipeRow
                className="card"
                data-severity={sevLevel || undefined}
                disabled={!kitSwipe && !reorder}
                reorder={reorder}
                onDelete={kitSwipe?.onDelete}
                undo={false}
                onBlockedDisable={kitSwipe?.onBlockedDisable}
            >
                <ServiceCard
                    svc={svc}
                    primaryAttr={pickPrimaryAttr(svc.primary_attrs)}
                    onOffAttr={svc.on_off_cluster_cid ? pickToggleAttr(switchAttrs) : null}
                    levelAttr={svc.on_off_cluster_cid ? pickLevelAttr(switchAttrs) : null}
                    online={online}
                    send={send}
                    onOpen={onControl ? () => onControl() : null}
                    favorite={onToggleFavorite ? { cid: device.device_cid, favorites, onToggle: onToggleFavorite } : null}
                    standalone={{
                        label:        deviceLabel(device),
                        kind:         'kit',
                        locationName,
                        note:         online && device.offline_members > 0
                                      ? t('devices.kit_members_offline', { count: device.offline_members, total: device.members?.length ?? 0 })
                                      : null,
                        ...(devices ? kitBadges(device, devices, t) : {}),
                        tier:         device.importance,
                    }}
                />
                {footer}
            </SwipeRow>
        );
    }

    // serviceCid → render ONE service of this device as a STANDALONE card: the
    // service shown outside its native device container (a per-service favorite
    // on Home, a SET member, …) — the service's own label dressed with the
    // parent device's location/badges, its star keyed to the service — which is
    // the only granularity a real device has (migration 2081).
    //
    // ⚠ NOT THE SINGLE-VS-MULTI FORK. This is a service deliberately pulled OUT
    // of its device by something that asked for it that way, which is a
    // different subject, not a different shape for the same one. It survives the
    // collapse below untouched.
    if (serviceCid) {
        const entry = services.find(s => s.svc.endpoint_cid === serviceCid);
        if (!entry) return null;
        const { svc, primaryAttr, onOffAttr, levelAttr } = entry;
        // The same slide this service answers to on the Devices page, so a
        // favourite shows — and can change — whether it is in service.
        const soloSwipe = standaloneSwipeFor(device, svc, swipe, soleService);
        return (
            <SwipeRow
                className="card"
                data-severity={sevLevel || undefined}
                disabled={!soloSwipe && !reorder}
                reorder={reorder}
                onDelete={soloSwipe?.onDelete}
                undo={false}                     // it only ever explains
                onDisable={soloSwipe?.onDisable}
                onEnable={soloSwipe?.onEnable}
                onBlockedEnable={soloSwipe?.onBlockedEnable}
                open={!!soloSwipe?.open}
            >
                <ServiceCard
                    svc={svc}
                    primaryAttr={primaryAttr}
                    onOffAttr={onOffAttr}
                    levelAttr={levelAttr}
                    online={serviceOnline(device, svc)}
                    send={send}
                    onOpen={onOpenService ? () => onOpenService(svc) : null}
                    favorite={onToggleFavorite ? { cid: svc.endpoint_cid, favorites, onToggle: onToggleFavorite } : null}
                    standalone={{
                        label: serviceLabel(svc),
                        kind:  'service',
                        locationName,
                        protocol: device.protocol,
                        isThread: device.is_thread,
                        repeaterRole: device.repeater_role,
                        meshNetwork: device.mesh_network,
                        wifiRssi: device.wifi_rssi,
                        radio:    device.signal_radio,
                        meshRssi: device.mesh_rssi,
                        battery: device.battery,
                        offlineSince: device.offline_since,
                        offlineWhy:   offlineWhy(device),
                        tier: device.importance,
                    }}
                />
                {footer}
            </SwipeRow>
        );
    }

    // THE ONE SHAPE: a compact device header + one tappable ServiceCard per
    // service. Every device renders this — one service, six, a bridge with none.

    // Service rows carry their spacing in .service-row (index.css), which also
    // owns the rule that the FIRST row's top and the LAST row's bottom are
    // dropped — there is no divider to centre at the card's edges, only the
    // card's own padding.
    // A member container's rows are self-padding full-bleed bands (see
    // .service-row--member), so the wrapper adds no padding of its own. Both
    // kinds still mark their last row: a device's drops its trailing padding,
    // a member's cancels the card's so the band reaches the bottom edge.
    const rowClass = (i) => {
        const last = i === services.length - 1;
        return 'service-row'
            + (isMemberContainer ? ' service-row--member' : '')
            + (last ? ' service-row--last' : '');
    };
    return (
            // The DEVICE gesture: grabbed by the header, but it is the WHOLE
            // card that slides — header and every service row together, because
            // what is going out of service is the device, not its title strip.
            // `handle` is what keeps this from fighting the per-service gestures
            // inside it: this one only ever arms on a press that landed in the
            // header, and those only on presses in their own rows. Disjoint
            // regions, so nesting them costs nothing.
            // The SwipeRow IS the .card (all three shapes here), as a note card's
            // is: the frame slides and the armed ring is drawn on the card's own
            // edge. Wrapped inside a caller's .card, it ringed the contents only.
            <SwipeRow
                className="card"
                data-severity={sevLevel || undefined}
                handle={rowsLive ? '[data-device-handle]' : null}
                disabled={!headerSwipe && !reorder}
                reorder={reorder}
                onDelete={headerSwipe?.onDelete}
                undo={false}                     // removal confirms, or a toast says why not
                onDisable={headerSwipe?.onDisable}
                onEnable={headerSwipe?.onEnable}
                onBlockedDisable={headerSwipe?.onBlockedDisable}
                open={!!headerSwipe?.open}
            >

                {/* Container header — the physical device / group identity.
                    Mirrors the settings (CollapseCard) header: dim title text and
                    breathing room below before the member list.

                    The badge cluster FLOATS into the top-right corner (see
                    .card-flow) so a long device name wraps around it and its
                    later lines run the full width of the header, rather than
                    stopping at the badges. A container header has no artwork of
                    its own, so it is a flow card whose icon column is absent. */}
                {/* No padding-bottom here, and no margin on the list below: the
                    first service row's own top padding is the single gap
                    between the header and the services. Three stacked gaps
                    (pb-sm + mt-xs + the row's own) is what made the card read as
                    a header floating above unrelated content. See .service-row. */}
                <div data-device-handle=""
                     className="card-header--sticky card-flow card-flow--device"
                     style={{ cursor: onControl ? 'pointer' : 'default' }}
                     onClick={cardActivate(onControl ? e => { e.stopPropagation(); onControl(); } : null)}>
                    <div className="card-flow-text clearfix">
                        {/* Badges sit on the header's top row, inline with the favorite,
                            so a wrapping device title can't drag them onto a second line. */}
                        {((isMemberContainer && onToggleFavorite) || device.protocol || device.is_thread || (online && device.wifi_rssi != null) || (online && device.mesh_rssi != null) || (online && device.battery != null)) && (
                            <div className="row-actions gap-xs card-flow-actions">
                                <DeviceBadges protocol={device.protocol} isThread={device.is_thread} repeaterRole={device.repeater_role} meshNetwork={device.mesh_network} wifiRssi={device.wifi_rssi} radio={device.signal_radio} meshRssi={device.mesh_rssi} battery={device.battery} online={online} />
                                {isMemberContainer && onToggleFavorite && (
                                    <span className="icon-slot">
                                        {/* CONTAINER star only — a group or kit is favourited as
                                            a whole, and its rows are foreign members that carry
                                            no stars of their own, so nothing collides.
                                            ★ A REAL DEVICE HAS NO HEADER STAR. Its star lives on
                                            the service row, one per service. Two identical glyphs
                                            on one card cannot answer two questions; see 2081. */}
                                        <FavoriteButton cid={device.device_cid} favorites={favorites} onToggle={() => onToggleFavorite(device.device_cid)} />
                                    </span>
                                )}
                            </div>
                        )}
                        {/* Inline pieces, spaced by .card-flow-text .name — the row
                            has to be inline content to wrap under the badges. */}
                        <div className="name font-lg dim">
                            {!online && warns && <span className="broken-badge" title={t('status.offline')}>⚠</span>}
                            {device.is_group && <GroupIcon style={{ verticalAlign: 'middle' }} />}
                            {device.is_kit && <KitIcon style={{ verticalAlign: 'middle' }} />}
                            {!isMemberContainer && <DeviceIcon style={{ verticalAlign: 'middle' }} />}
                            <span>{deviceLabel(device)}</span>
                        </div>
                        {locationName && <div className="dim font-md text-left">{locationName}</div>}
                        {!online && <OfflineLabel since={device.offline_since} why={offlineWhy(device)} />}
                    </div>
                </div>

                {/* One ServiceCard per service — the leaf the user taps into.

                    A GROUP is not a member's native device card, so members
                    render in STANDALONE format with their OWN parent-device
                    chrome (per-member label / location / badges / online). A
                    DEVICE is native to its services, so those stay embedded
                    leaves — each carrying its OWN star, at every service count.
                    The device header has none to compete with. */}
                <div>
                    {services.map(({ svc, primaryAttr, onOffAttr, levelAttr }, i) => {
                      // ★ ABSORBED INTO A KIT: the service shows through the
                      // kit's card, so here it is one line that goes there. The
                      // device keeps its place — battery, offline and Remove are
                      // the hardware's. A group card is not absorbed: it
                      // commands every member, so each keeps its control.
                      if (svc.kit_cid && !isMemberContainer) return (
                        <div key={svc.endpoint_cid}>
                            {i > 0 && <div className="drawer-divider" />}
                            <div className={rowClass(i) + ' row gap-sm pointer'}
                                 onClick={cardActivate(onOpenKit ? e => { e.stopPropagation(); onOpenKit(svc.kit_cid); } : null)}>
                                <KitIcon size={ICON_SIZE_SM} />
                                <span className="flex-1 font-md">
                                    {serviceLabel(svc)}
                                    <span className="dim"> · {t('devices.part_of_kit', { name: svc.kit_name ?? '' })}</span>
                                </span>
                                {onOpenKit && <ForwardIcon />}
                            </div>
                        </div>
                      );
                      const rowSwipe = showRowSwipe ? rowSwipeFor(svc) : null;
                      return (
                        <div key={svc.endpoint_cid}>
                            {/* Divider sits OUTSIDE the padded wrapper so the per-service
                                padding falls symmetrically on both sides — the line stays
                                centered between the two service cards. */}
                            {i > 0 && <div className="drawer-divider" />}
                            {/* The service leaf's own slide — this service only.
                                Sibling of the header gesture above, never nested
                                inside it. `onDelete` here does NOT delete: a
                                service can be muted but not removed, and the
                                handler exists so the slide can say so. Removal is
                                the device's to offer. See serviceSwipe. */}
                            <SwipeRow className={rowClass(i)}
                                disabled={!rowSwipe}
                                onDelete={rowSwipe?.onDelete}
                                // A member's slide-left really removes (from the
                                // container), so it waits out the cancel window;
                                // a device's service row only ever explains.
                                undo={isMemberContainer}
                                undoLabel="common.removing"
                                onDisable={rowSwipe?.onDisable}
                                onEnable={rowSwipe?.onEnable}
                                onBlockedEnable={rowSwipe?.onBlockedEnable}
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
                                favorite={showRowStar ? { cid: svc.endpoint_cid, favorites, onToggle: onToggleFavorite } : null}
                                standalone={isMemberContainer ? {
                                    label:        serviceLabel(svc),
                                    locationName: locationPathFull(svc.location_id, locations) || null,
                                    protocol:     svc.protocol,
                                    isThread:     svc.is_thread,
                                    repeaterRole: svc.repeater_role,
                                    meshNetwork:  svc.mesh_network,
                                    wifiRssi:     svc.wifi_rssi,
                                    radio:        svc.signal_radio,
                                    meshRssi:     svc.mesh_rssi,
                                    battery:      svc.battery,
                                    offlineSince: svc.offline_since,
                                    offlineWhy:   offlineWhy(svc),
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

                {footer}
            </SwipeRow>
    );
}
