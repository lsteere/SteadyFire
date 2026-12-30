// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardService.jsx
// ============================================================================
// The reusable service card — status + control for ONE service (endpoint).
// It renders in two modes:
//
//   • EMBEDDED (default) — a compact leaf inside a device / group / set
//     container or the device page's service list. No device-level chrome
//     (no battery / thread / wifi / protocol badges, no location), because the
//     surrounding container already supplies the device identity.
//
//   • STANDALONE — pass the `standalone` prop when this service appears on its
//     OWN, outside its native device container (a single-service device card,
//     a per-service favorite, a SET member …). It then adopts the full
//     single-service-device-card format: ⚠/label + badges, location line,
//     offline treatment, and a favorite/drag-top + power-bottom right column.
//     The chrome (label, location, badges, drag) belongs to the parent device
//     and is supplied by the caller via `standalone`.
//
//   ★ `standalone.kind` ('kit' | 'service') is set only on a TOP-LEVEL card —
//     a kit, or a service on its own — and puts that kind's glyph before the
//     name, where a device or group header wears its own. The glyph belongs to
//     the card's title, not to a header strip. Members and embedded rows leave
//     it unset: their container's title already says what they are.
//
//   ★ `standalone.member` marks a leaf that belongs to a GROUP or KIT, and it
//     is what earns the card its own severity edge. A standalone service
//     normally does NOT paint one: it sits inside a .card carrying the same
//     tint (its own device's), and two concentric rings read as a box in a box.
//     A container is different — it shows a ROLLUP of several unrelated
//     devices, so the member is the only thing that can say WHICH one is down.
//
//   The favorite star is a first-class `favorite` prop ({cid, favorites,
//   onToggle}) that works in BOTH modes — favoriting is per-service, and since
//   migration 2081 it is the ONLY granularity a real device offers, so every
//   embedded leaf gets its own star keyed by its endpoint_cid.
//
//   <ServiceCard svc primaryAttr onOffAttr levelAttr online send onOpen favorite />
//
//   `online` is THIS SERVICE's reachability; `deviceOnline` is its device's, and
//   an embedded leaf needs both to know whether the header above it has already
//   reported the outage. See announceOffline.
//   <ServiceCard … standalone={{ label, kind, locationName, note, protocol, isThread,
//       wifiRssi, meshRssi, radio, battery, signalTitle, batteryTitle,
//       offlineSince, offlineWhy, dragHandle }} />

import { serviceTimestampLabel } from '../utils/display.js';
import { serviceLabel } from '../utils/labels.js';
import { cardActivate, announceOffline } from '../utils/helpers.js';
import { useSeverity } from '../context/SeverityContext.jsx';
import { useUser } from '../context/UserContext.js';
import { FavoriteButton, KIND_ICONS } from '../utils/Icons.jsx';
import ToggleButton from '../parts/buttonToggle.jsx';
import { EndpointIcon, DeviceBadges, ServiceArtwork, CurveValue } from '../parts/deviceComponents.jsx';
import { controlFor } from '../controls/index.js';
import { FallbackBoundary } from '../parts/errorBoundary.jsx';
import { useT } from '../context/I18nContext.jsx';
import OfflineLabel from '../parts/offlineLabel.jsx';

export default function ServiceCard({ svc, primaryAttr, onOffAttr = null, levelAttr = null, online = true, deviceOnline = false, send, onOpen = null, standalone = null, favorite = null, dragHandle = null }) {
    const { settings } = useUser();
    const { t } = useT();
    const { forDevice } = useSeverity();

    const CustomControl = controlFor(svc);
    const isOn = onOffAttr?.is_active === true;

    // Value line — identical in both modes: brightness % (for dimmables), the
    // time-curve's value when it follows one, and the last-changed time,
    // colored by on/off. (A sensor's reading is shown on its icon via the
    // custom control.)
    const levelPct = (() => {
        // Not when the headline already IS the level's cluster — the % would print twice.
        if (!levelAttr || primaryAttr?.cluster_cid === levelAttr.cluster_cid || levelAttr.value == null) return null;
        const dv = levelAttr.display_value;
        return (dv && String(dv).endsWith('%')) ? dv : null;
    })();
    // Timestamp must belong to the ATTRIBUTE shown (the primary/headline reading
    // the icon represents), not the endpoint's most-recent change across ALL its
    // attributes — otherwise a leak sensor's "no leak" reading borrows the time a
    // sibling attribute (WiFi RSSI, battery) last reported. When that attribute
    // has no recorded history, falls back to the device's first-seen ("Added …").
    const lastChanged = serviceTimestampLabel(primaryAttr, svc.date_commissioned, settings, t, { short: true });

    const hasCurve = svc.level_curve_value != null;

    // Standalone carries the parent device's chrome; embedded shows the bare
    // service name only.
    const sa = standalone;
    const name = sa?.label ?? serviceLabel(svc);
    const KindIcon = sa?.kind ? KIND_ICONS[sa.kind] : null;

    // In STANDALONE mode the card is on its own, so it owns its tint (embedded
    // leaves inherit it from their container instead). Resolved through the same
    // chokepoint a device card uses, from the same two facts.
    const { level: sevLevel } = sa
        ? forDevice({ status: online ? 1 : 2, importance: sa.tier })
        : { level: 0 };
    // One rule for the whole product: anything at level 1 or above is worth a
    // glance, so it earns the badge. Replaces the old per-tier `warns` flag,
    // which could disagree with the tint sitting right next to it.
    const warns = sevLevel > 0;

    // Whether to say "Offline" at all — the rule, and the reasoning behind it,
    // live in helpers.js beside serviceOnline.
    const saysOffline = announceOffline(online, deviceOnline, !!sa);

    // The artwork keeps its own fixed column (nothing prints above or below it),
    // and the corner cluster FLOATS into the top right of the text column — so
    // the name, location and value lines wrap around the badges and continue
    // full width underneath them. The power button is pegged to the card's
    // bottom-right corner, out of the flow entirely. See .card-flow.
    const handle = dragHandle ?? sa?.dragHandle;
    const hasBadges = !!(sa && (sa.protocol || sa.isThread || (online && sa.wifiRssi != null) || (online && sa.meshRssi != null) || (online && sa.battery != null)));
    const hasTop = hasBadges || favorite || handle;

    return (
        <div className={`card-flow card-flow--device${sa?.member ? ' card-flow--member' : ''}`} data-severity={sevLevel || undefined} style={{ cursor: onOpen ? 'pointer' : 'default' }} onClick={cardActivate(onOpen ? () => onOpen(svc) : null)}>

            {/* Icon column. A plain endpoint icon is just artwork, so it opens
                the card like the rest of the row; only a live CustomControl
                owns its own touches and opts out. */}
            <div
                className="card-flow-icon"
                data-no-activate={CustomControl ? '' : undefined}
            >
                <ServiceArtwork online={online}>
                    {/* A control that throws degrades to the generic icon for
                        THIS leaf only. Without the boundary a single bad
                        attribute shape in one of twenty cards takes the whole
                        app to the crash screen. */}
                    {CustomControl
                        ? <FallbackBoundary
                              label={svc.endpoint_cid}
                              fallback={<EndpointIcon svc={svc} online={online} variant="card" />}>
                              <CustomControl service={svc} online={online} variant="card" send={send} />
                          </FallbackBoundary>
                        : <EndpointIcon svc={svc} online={online} variant="card" />}
                </ServiceArtwork>
            </div>

            <div className="card-flow-text clearfix">

                {/* Corner cluster — badges + favorite/drag, floated top-right so
                    the text below wraps around it. Badges live here, inline with
                    the favorite, so a wrapping title can't drag them onto a
                    second line. The drag handle can come in as a top-level prop
                    (embedded member rows) or via standalone. */}
                {hasTop && (
                    <div className="row-actions gap-xs card-flow-actions">
                        {sa && <DeviceBadges protocol={sa.protocol} isThread={sa.isThread} repeaterRole={sa.repeaterRole} meshNetwork={sa.meshNetwork} wifiRssi={sa.wifiRssi} meshRssi={sa.meshRssi} radio={sa.radio} battery={sa.battery} online={online} signalTitle={sa.signalTitle} batteryTitle={sa.batteryTitle} />}
                        {favorite && (
                            <span className="icon-slot">
                                <FavoriteButton cid={favorite.cid} favorites={favorite.favorites} onToggle={() => favorite.onToggle(favorite.cid)} />
                            </span>
                        )}
                        {handle && (
                            <span className="icon-slot">{handle}</span>
                        )}
                    </div>
                )}

                <div className="name font-lg">
                    {sa && !online && warns && <span className="broken-badge" title={t('status.offline')}>⚠</span>}
                    {KindIcon && <KindIcon style={{ verticalAlign: 'middle' }} />}
                    <span>{name}</span>
                </div>

                {sa?.locationName && <div className="dim font-md text-left">{sa.locationName}</div>}
                {/* A fact about the card's parts the header cannot state — a
                    kit with one of its members offline. */}
                {sa?.note && <div className="dim font-md text-left">{sa.note}</div>}

                {saysOffline ? (
                    <OfflineLabel since={sa?.offlineSince} why={sa?.offlineWhy} />
                ) : (levelPct || hasCurve || lastChanged) && (
                    <div className={`${isOn ? 'primary-value' : 'dim'} font-md`}>
                        {levelPct && <span>{levelPct}</span>}
                        {hasCurve && <span className="dim">{levelPct ? ' | ' : ''}<CurveValue svc={svc} /></span>}
                        {lastChanged && <span className="dim">{levelPct || hasCurve ? ' | ' : ''}{lastChanged}</span>}
                    </div>
                )}

                {/* No reading chips on a card (user decision 2026-10-07): they are
                    the service PAGE's. The worst band still shows under the
                    picture (EndpointIcon). */}

                {/* The toggle sits in the SAME fixed .icon-slot as the favorite/drag
                    icons above it, so the two are centered on one vertical line. The
                    glyphs differ in width (the toggle keeps the full rung, the star
                    runs one down), so pegging the button's own edge to the card's
                    left it half a rung off the star it lines up under. */}
                {/* The service's one toggle — on/off, lock/unlock, a garage
                    door, an opener's press — held to fire (ToggleButton). */}
                <ToggleButton svc={svc} send={send} online={online}
                              className="btn-bare icon-slot card-flow-power" idleTone="muted" />

            </div>

        </div>
    );
}
