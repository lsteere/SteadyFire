// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _serviceCard.jsx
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
//   ★ `standalone.member` marks a leaf that belongs to a GROUP or KIT, and it
//     is what earns the card its own severity edge. A standalone service
//     normally does NOT paint one: it sits inside a .card carrying the same
//     tint (its own device's), and two concentric rings read as a box in a box.
//     A container is different — it shows a ROLLUP of several unrelated
//     devices, so the member is the only thing that can say WHICH one is down.
//
//   The favorite star is a first-class `favorite` prop ({cid, favorites,
//   onToggle, exclusiveWith}) that works in BOTH modes — favoriting is
//   per-service, so an embedded leaf in a multi-service device gets its own
//   star keyed by its endpoint_cid.
//
//   <ServiceCard svc primaryAttr onOffAttr levelAttr online send onOpen favorite />
//   <ServiceCard … standalone={{ label, locationName, protocol, isThread,
//       wifiRssi, battery, offlineSince, dragHandle }} />

import { formatElapsedSince, serviceLabel, serviceTimestampLabel, cardActivate } from '../utils/helpers.js';
import { useSeverity } from '../context/SeverityContext.jsx';
import { useUser } from '../context/UserContext.js';
import { COMMANDS } from '../../../shared/Shared.js';
import { PowerIcon, FavoriteButton } from '../utils/Icons.jsx';
import { EndpointIcon, DeviceBadges } from './_deviceComponents.jsx';
import { CONTROL_REGISTRY } from './controls/index.js';
import { useT } from '../context/I18nContext.jsx';

export default function ServiceCard({ svc, primaryAttr, onOffAttr = null, levelAttr = null, online = true, send, onOpen = null, standalone = null, favorite = null, dragHandle = null }) {
    const { settings } = useUser();
    const { t } = useT();
    const { forDevice } = useSeverity();

    const CustomControl = CONTROL_REGISTRY[svc.icon_name] ?? null;
    const isOn = onOffAttr?.is_active === true;

    // Value line — identical in both modes: brightness % (for dimmables) +
    // last-changed time, coloured by on/off. (A sensor's reading is shown on
    // its icon via the custom control.)
    const levelPct = (() => {
        if (!levelAttr || primaryAttr?.cluster_system_name === 'LevelControl' || levelAttr.value == null) return null;
        const dv = levelAttr.display_value;
        return (dv && String(dv).endsWith('%')) ? dv : null;
    })();
    // Timestamp must belong to the ATTRIBUTE shown (the primary/headline reading
    // the icon represents), not the endpoint's most-recent change across ALL its
    // attributes — otherwise a leak sensor's "no leak" reading borrows the time a
    // sibling attribute (WiFi RSSI, battery) last reported. When that attribute
    // has no recorded history, falls back to the device's first-seen ("Added …").
    const lastChanged = serviceTimestampLabel(primaryAttr, svc.date_commissioned, settings, t);

    // Standalone carries the parent device's chrome; embedded shows the bare
    // service name only.
    const sa = standalone;
    const name = sa?.label ?? serviceLabel(svc);

    // In STANDALONE mode the card is on its own, so it owns its tint (embedded
    // leaves inherit it from their container instead). Resolved through the same
    // matrix a device card uses, from the same two facts.
    const { level: sevLevel, kind: sevKind } = sa
        ? forDevice({ status: online ? 1 : 2, importance: sa.tier })
        : { level: 0, kind: null };
    // One rule for the whole product: anything at level 1 or above is worth a
    // glance, so it earns the badge. Replaces the old per-tier `warns` flag,
    // which could disagree with the tint sitting right next to it.
    const warns = sevLevel > 0;

    return (
        <div className={`card-layout${sa?.member ? ' card-layout--member' : ''}`} data-severity={sevLevel || undefined} data-kind={sevLevel ? sevKind : undefined} style={{ cursor: onOpen ? 'pointer' : 'default' }} onClick={cardActivate(onOpen ? () => onOpen(svc) : null)}>

            {/* Icon column. A plain endpoint icon is just artwork, so it opens
                the card like the rest of the row; only a live CustomControl
                owns its own touches and opts out. */}
            <div
                className="card-right"
                style={{ position: 'relative', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', width: 60 }}
                data-no-activate={CustomControl ? '' : undefined}
            >
                {CustomControl
                    ? <CustomControl service={svc} online={online} iconHeight={45} send={send} />
                    : <EndpointIcon svc={svc} primaryAttr={primaryAttr} online={online} showValue />}
            </div>

            <div className="card-left" style={{ flexDirection: 'row', gap: 'var(--space-sm)', alignItems: 'stretch' }}>

                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                    <div className="name font-lg">
                        {sa && !online && warns && <span className="broken-badge" title={t('status.offline')}>⚠</span>}
                        {name}
                    </div>

                    {sa?.locationName && <div className="dim font-md text-left">{sa.locationName}</div>}

                    {sa && !online ? (
                        <div className="device-values-group mt-0">
                            {/* Offline that carries no severity is normal — style it
                                like the muted timestamp line. Only level 1+ stands out. */}
                            <span className={warns ? 'primary-value font-lg' : 'dim font-md'}>
                                Offline{sa.offlineSince && <span> · {formatElapsedSince(sa.offlineSince)}</span>}
                            </span>
                        </div>
                    ) : (levelPct || lastChanged) && (
                        <div className="device-values-group mt-0">
                            <span className={`${isOn ? 'primary-value' : 'dim'} font-md`}>
                                {levelPct && <span>{levelPct}</span>}
                                {lastChanged && <span className="dim">{levelPct ? ' | ' : ''}{lastChanged}</span>}
                            </span>
                        </div>
                    )}
                </div>

                {/* Right column: badges + favorite/drag pinned top, power pinned
                    bottom (whichever are present). Badges live here — on the top
                    row inline with the favorite — so a wrapping title can't drag
                    them onto a second line. The drag handle can come in as a
                    top-level prop (embedded member rows) or via standalone. */}
                {(() => {
                    const handle = dragHandle ?? sa?.dragHandle;
                    const hasBadges = !!(sa && (sa.protocol || sa.isThread || (online && sa.wifiRssi != null) || (online && sa.battery != null)));
                    const hasTop = hasBadges || favorite || handle;
                    return (
                    <div
                        style={{ display: 'flex', flexDirection: 'column', justifyContent: hasTop ? 'space-between' : 'flex-end', alignItems: 'flex-end', flexShrink: 0 }}
                    >
                    {hasTop && (
                        <div className="row-actions">
                            {sa && <DeviceBadges protocol={sa.protocol} isThread={sa.isThread} repeaterRole={sa.repeaterRole} wifiRssi={sa.wifiRssi} battery={sa.battery} online={online} />}
                            {favorite && (
                                <span style={{ width: 30, display: 'flex', justifyContent: 'center', flexShrink: 0 }}>
                                    <FavoriteButton cid={favorite.cid} favorites={favorite.favorites} onToggle={() => favorite.onToggle(favorite.cid, { exclusiveWith: favorite.exclusiveWith })} />
                                </span>
                            )}
                            {handle && (
                                <span style={{ width: 30, display: 'flex', justifyContent: 'center', flexShrink: 0 }}>{handle}</span>
                            )}
                        </div>
                    )}
                    {online && onOffAttr && (
                        <button
                            style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center' }}
                            title={isOn ? t('device.turn_off') : t('device.turn_on')}
                            onClick={e => { e.stopPropagation(); send(COMMANDS.CLUSTER_TOGGLE, { cluster_cid: onOffAttr.cluster_cid, command: 'Toggle' }).catch(() => {}); }}
                        >
                            <PowerIcon tone={isOn ? 'accent-amber' : 'muted'} />
                        </button>
                    )}
                </div>
                ); })()}

            </div>

        </div>
    );
}
