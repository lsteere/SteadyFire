// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _subsystemStatusStrip.jsx
// ============================================================================
// The System Monitor, shown on the Server Config page and — per-user, opt-in —
// on Home. THREE CARDS, from one response:
//
//   • SUBSYSTEM STATUS — one icon per HOST resource (Network, Bluetooth,
//     Database, Speakers, Voice, Email), each with a corner status pip, plus a
//     line of words under any pip that is not green.
//   • PROTOCOL STATUS — the same rendering for the protocols (Matter, Thread
//     border router, YoLink).
//   • SERVICE STATUS — an expandable card summarised by three readings
//     ("Offline 3  Broken 2  Disabled 7") over three sections, each row linking
//     to the record's page.
//
// ⚠ WHICH ICON GOES ON WHICH OF THE FIRST TWO IS THE SERVER'S CALL, not a list
// kept here: `group` on HealthMonitor.SUBSYSTEMS, the same registry whose ORDER
// is already the display order. We render what arrives, unsorted and ungrouped.
// A subsystem arriving without a group is drawn as host, which is what keeps an
// older server rendering as it always did instead of dropping icons.
//
// They ship together because they arrive in one poll, and they are read apart:
// the first two answer "is the plumbing up" and "can we still reach the
// devices" — a distinction that was carried by nothing but the reader knowing
// which logos were brand marks — and the third "is anything wrong with what I
// own". One card made the later ones look like footnotes to the first.
//
// The three sections are the three standing conditions nobody is being alarmed
// about: what is dark, what cannot do what it says, and what was deliberately
// switched off. They read together and are sized against each other, which is
// why they share one line and one expander rather than each owning a row —
// "2 broken, 7 switched off" is the sentence, and it only exists if the numbers
// sit side by side. All three show even at zero: a summary that changes shape as
// counts cross zero gives the eye nothing to anchor on, and three zeros are
// themselves worth stating.
//
// The whole is the "System Monitor"; the individual items in the icon row are
// still subsystems, which is why only the monitor was renamed and the states
// (situation.subsystem.*) were not — those keys are a persisted data contract.
//
// Identity vs state are split across two channels so neither depends on the
// other:
//   • the ICON says WHICH subsystem (brand logo for Matter/YoLink/Thread, a
//     monochrome glyph for the rest) — never recolored by state, so brand marks
//     stay intact.
//   • the PIP says its STATE — a fixed color PLUS a distinct glyph (✓/✕/!/–).
//
// Accessibility: the owner is red/green color impaired, so state is never
// carried by hue alone — the pip's glyph disambiguates Degraded (amber !) from
// Down (red ✕), the pair color vision can't separate. The pip ring is the page
// background, so each disc reads as a cutout over its icon on either theme.
//
// Data source: SYSTEM_STATUS → { subsystems: [{ key, state }] }, computed by the
// server-side HealthMonitor (single source of truth — the same debounce that
// fires offline alerts). We poll while the page is open; states change on a
// ~30s server cadence, so a light client poll is plenty live.
//
// Deep links: a subsystem is tappable exactly when utils/subsystemRoutes.js has
// somewhere for it to go, and tapping calls onOpenSubsystem(key). The strip only
// says WHICH subsystem was tapped — where that lands is the host page's call,
// since Server Config configures several of these itself and pushes the rest.
// ⚠ The tappable list is DERIVED, never a flag kept here: a hand-kept flag and
// the route table disagreed twice, and both times the icon looked fine and did
// nothing. See that file.
//
// Props:
//   open            — whether the parent page is visible (gates polling)
//   mode            — MONITOR_ON_HOME.*, the user's "System Monitor on Home"
//                     setting. Only WHEN_NEEDED does anything: each card then
//                     renders only if it is surfacing something, and the whole
//                     block (header included) disappears when none are. Home
//                     passes the setting; Server Config passes nothing and gets
//                     ALWAYS, because the monitor's own page is not a place it
//                     can hide. The FILTERING IS HERE, not in the caller — see
//                     the note above the flags.
//   send            — WebSocket send function
//   onOpenSubsystem — (key) => void; omit to render the icons inert
//   subsystems      — optional pre-fetched rows. Home already polls SYSTEM_STATUS
//                     to fold infrastructure into its severity rollup (a dead
//                     border router must not leave the home badge reading
//                     nominal), so it hands the result down rather than making
//                     this component poll for the same thing a second time.
//                     Omitted elsewhere (Server Config), where we self-poll.
//   inventory       — { offline: {count}, broken: {count}, disabled: {count} }
//                     from the same response, handed down for the same reason.
//                     Omitted where we self-poll.
//   onOpenCid       — (cid) => void; the app's navigateToCid. Every inventory row
//                     links to its record's OWNER page (a switched-off routine
//                     step opens the routine), so no sub-row needs its own page.
//                     Disabled rows may carry CHILDREN — what that one switch
//                     silenced — rendered one indent below it. The indent is the
//                     explanation: a bridge's bridged devices are quiet because
//                     the bridge is, and nothing writes that fact down anywhere.
//                     ★ EXCEPT a broken row carrying `fix`: nothing inside that
//                     record is wrong, so its editor is the one page that cannot
//                     repair it. Those go to the named Server Config card
//                     instead, via NavContext (see openFix below).

import { useState, useEffect, useRef, Fragment } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { SITUATIONS, severityOf, levelOfResponse } from '../../../shared/Severity.js';
import { isBleGap } from '../../../shared/CommissionReadiness.js';
import { brokenRowPresentation } from './_inventoryRow.js';
import { MONITOR_ON_HOME, subsystemsNeedAttention, inventoryNeedsAttention, firmwareNeedsAttention } from './monitorVisibility.js';
import { hasSubsystemRoute } from '../utils/subsystemRoutes.js';
import FirmwareCard from './firmwareCard.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { useNav }   from '../context/NavContext.js';
import { useSeverity } from '../context/SeverityContext.jsx';
import {
    ProtoBadge, ThreadBadge, WifiIcon, PauseIcon,
    BluetoothIcon, DatabaseIcon, NetworkIcon, MailIcon, VolumeIcon, SpeechIcon,
    ICON_SIZE, ICON_SIZE_SM, ICON_SIZE_XS,
} from '../utils/Icons.jsx';
import SectionHeader from './sectionHeader.jsx';
import CollapseCard  from './collapseCard.jsx';

const POLL_MS = 12000;

// Disableable.LEVEL.RECORD, on the wire. Not imported: that registry is server
// code, and the level is already a plain string in the payload the client reads.
const LEVEL_RECORD = 'record';

// Fixed, theme-independent palette + redundant glyph per state, from the shared
// --status-* tokens in index.css (same hues as the Thread badge). Colors are the
// owner's locked scheme: Sage green=Up, Red=Down, Amber=Degraded, Dark gray=Not
// configured. The ✓/✕ glyphs carry Up/Down redundantly so the green pip never
// depends on hue (owner is red/green color impaired). `ink` is the glyph color
// drawn on the colored pip.
const STATES = {
    up:             { color: 'var(--status-up)',       ink: 'var(--status-ink-dark)', glyph: '✓' },
    down:           { color: 'var(--status-down)',     ink: 'var(--text-on-accent)',  glyph: '✕' },
    degraded:       { color: 'var(--status-degraded)', ink: 'var(--status-ink-dark)', glyph: '!' },
    not_configured: { color: 'var(--status-off)',      ink: 'var(--status-ink-mut)',  glyph: '–' },
};

// Subsystem icons render at the DEFAULT token — one step down from the large
// one they used to carry. Off the shared scale, never a number: an icon size
// invented here is one the rest of the app cannot match.
const ICON_PX = ICON_SIZE;

// Subsystem identity icon. Every one is a line-art glyph sized to the large
// token and colored through currentColor (--icon-color), so the protocol badges
// sit uniformly beside the generic ones.
//
// Network is the one subsystem whose icon depends on live detail. The probe is a
// gateway ping, which passes over either medium, so a fixed icon would imply a
// link type nobody verified. On WiFi it shows the actual signal — reusing the
// same banded WifiIcon the device rows use, so one RSSI scale covers the app —
// and on wired (or when the medium/RSSI can't be read) it falls back to the
// neutral network glyph. Its title is suppressed because the row labels itself.
function SubsystemIcon({ subKey, detail }) {
    switch (subKey) {
        case 'network':
            return detail?.link === 'wifi' && detail.rssi != null
                ? <WifiIcon rssi={detail.rssi} size={ICON_PX} title={null} />
                : <NetworkIcon size={ICON_PX} />;
        case 'database':      return <DatabaseIcon  size={ICON_PX} />;
        case 'bluetooth':     return <BluetoothIcon size={ICON_PX} />;
        case 'matter':        return <ProtoBadge protocol="Matter" size={ICON_PX} />;
        case 'border_router': return <ThreadBadge isThread size={ICON_PX} />;
        case 'yolink':        return <ProtoBadge protocol="YoLink" size={ICON_PX} />;
        case 'local_audio':   return <VolumeIcon     size={ICON_PX} />;
        case 'tts':           return <SpeechIcon     size={ICON_PX} />;
        case 'email':         return <MailIcon     size={ICON_PX} />;
        default:              return null;
    }
}

export default function SubsystemStatusStrip({
    open, send, onOpenSubsystem, subsystems: provided = null,
    inventory: providedInventory = null, onOpenCid = null,
    firmware: providedFirmware = null,
    mode = MONITOR_ON_HOME.ALWAYS,
}) {
    const { t } = useT();
    // Where a row goes when its repair is a SERVER SETTING rather than an edit to
    // the record itself. Taken from NavContext, not a prop: the reason line on
    // the card reaches the same destination the same way, and routing them
    // through one handler is what stops the card and the Monitor sending the user
    // to two different places for one fault.
    const openFix = useNav()?.onServerConfigSection ?? null;
    // Severity comes from the SHARED resolver, given the importance the server
    // shipped — never stamped server-side — so an offline device reads the same
    // level in this list as on its own card.
    const { forDevice: severityOfDevice } = useSeverity();
    const [fetched, setFetched] = useState(null); // null = not loaded yet
    const [fetchedInv, setFetchedInv] = useState(null);
    const [fetchedFw,  setFetchedFw]  = useState(null);
    const subsystems = provided ?? fetched;
    const inventory  = providedInventory ?? fetchedInv;
    const firmware   = providedFirmware  ?? fetchedFw;

    // The inventory is ONE expander over three sections, so there is one open
    // flag and one payload rather than a request per group — opening the line
    // needs all three sections at once, and N round trips behind one tap is the
    // shape the single call replaced.
    const [expanded, setExpanded] = useState(false);
    const [detail,   setDetail]   = useState(null);   // null = not fetched yet

    // Alive flag so a late poll response after unmount/close can't setState.
    const aliveRef = useRef(false);

    useEffect(() => {
        if (!open || provided) return;   // caller supplied the rows — don't double-poll
        aliveRef.current = true;

        const fetchStatus = () => {
            send(COMMANDS.SYSTEM_STATUS)
                .then(res => {
                    if (!aliveRef.current) return;
                    setFetched(res.subsystems || []);
                    // Counts ride the same response the pips do — one poll, two
                    // readings of system health.
                    setFetchedInv(res.inventory || null);
                    setFetchedFw(res.firmware || null);
                })
                .catch(() => { /* keep last-known states on a transient failure */ });
        };

        fetchStatus();
        const id = setInterval(fetchStatus, POLL_MS);
        return () => { aliveRef.current = false; clearInterval(id); };
    }, [open, send, provided]);

    // Collapse when the strip closes, so re-opening the page doesn't show a list
    // fetched from a state the system has since left.
    useEffect(() => { if (!open) { setExpanded(false); setDetail(null); } }, [open]);

    // Expand: fetch all three sections on demand. Deliberately NOT part of the
    // 12s poll — a list of every dark, broken and switched-off thing has no
    // business on that loop, and it only matters while somebody is looking at it.
    async function toggleInventory() {
        if (expanded) { setExpanded(false); setDetail(null); return; }
        setExpanded(true);
        setDetail(null);
        try {
            const res = await send(COMMANDS.SYSTEM_INVENTORY_LIST);
            setDetail({
                offline:  res.offline  || [],
                broken:   res.broken   || [],
                disabled: res.disabled || [],
            });
        } catch { setDetail({ offline: [], broken: [], disabled: [] }); }
    }

    // Screen-reader name per subsystem key. Matter/YoLink are brand names (not
    // translated); the rest use i18n.
    //
    // ⚠ NAMES ONLY. Whether an icon deep-links is NOT a property anyone sets
    // here — it is hasSubsystemRoute(key), so a subsystem is tappable if and
    // only if there is a page to tap through to. See subsystemRoutes.js for the
    // two icons that were wrong while this map owned that flag.
    const META = {
        network:       { name: t('serverconfig.sub_network')      },
        database:      { name: t('serverconfig.sub_database')     },
        bluetooth:     { name: 'Bluetooth'                        },
        matter:        { name: 'Matter'                           },
        border_router: { name: t('serverconfig.sub_thread')       },
        yolink:        { name: 'YoLink'                           },
        local_audio:   { name: t('serverconfig.sub_local_audio')  },
        tts:           { name: t('serverconfig.sub_tts')          },
        email:         { name: t('serverconfig.sub_email')        },
    };

    // Network names the medium it actually measured, and its strength on WiFi,
    // so the label answers "what is this checking?" rather than leaving it to
    // the icon. Everything else is a fixed name. Falls back to the generic
    // "Network" until the first probe reports, or if the medium is unreadable.
    const nameOf = (key, detail) => {
        if (key !== 'network') return META[key]?.name ?? key;
        if (detail?.link === 'wired') return t('serverconfig.sub_wired');
        if (detail?.link === 'wifi') {
            const wifi = t('serverconfig.sub_wifi');
            return detail.rssi == null ? wifi : `${wifi} ${detail.rssi} dBm`;
        }
        return META.network.name;
    };

    // The reasons behind any non-green pip, one per subsystem. The server sends
    // gaps in fix order, so [0] is the thing to do first — and the only one worth
    // putting on a strip whose job is to be read at a glance.
    //
    // ★ `to` is where tapping the reason goes, and it follows the GAP, not the
    // icon. Matter reports its Bluetooth gaps (by owner) but their repairs live
    // on the Bluetooth card, so a BLE gap under Matter must open Bluetooth.
    const gapRowsFor = Rows_ => Rows_
        .filter(Row => Row.detail?.gaps?.length)
        .map(Row => {
            const gap = Row.detail.gaps[0];
            return { key: Row.key, gap, to: isBleGap(gap) ? 'bluetooth' : Row.key, name: nameOf(Row.key, Row.detail) };
        });

    // ⚠ `group` COMES FROM THE SERVER, and an absent one means host. The
    // registry that orders these icons is the same one that says which card
    // each belongs on (HealthMonitor.SUBSYSTEMS), so a protocol added there
    // lands on the right card with no client edit. The fallback is what keeps
    // an older server rendering exactly as it did — everything on one card —
    // rather than dropping subsystems it never labelled.
    const inGroup = g => (subsystems ?? []).filter(Row => (Row.group ?? 'host') === g);
    const Host_     = inGroup('host');
    const Protocol_ = inGroup('protocol');

    // One card of icons, rendered once per group. Everything a group needs to
    // draw itself is here, so the two cards cannot drift into two different
    // renderings of the same pip.
    const iconCard = (title, Rows_, { loading = false } = {}) => (
        <div className="card">
            <SectionHeader title={title} />

            <div className="subsystem-icons" aria-label={title}>
                {loading && <span className="dim font-sm">{t('common.loading')}</span>}
                {Rows_.map(Row => <SubsystemPip
                    key={Row.key}
                    Row_={Row}
                    name={nameOf(Row.key, Row.detail)}
                    onOpenSubsystem={onOpenSubsystem}
                    t={t}
                />)}
            </div>

            {/* ── Why ────────────────────────────────────────────────────────
                A pip that is not green has to say what is wrong, in words, on
                the screen. This is the whole point of the change that added it:
                Bluetooth and Matter both showed green ticks on a server that
                could not commission a single device, and when they finally went
                red a bare red dot would only have moved the mystery.

                ONE line per affected subsystem — the FIRST gap, which is the
                most fundamental one because the server sends them in fix order.
                The rest live on the subsystem's own page, with the commands that
                fix them. A monitor that dumps five simultaneous complaints is
                read as one blob and actioned as none.

                ★ The reasons stay with THEIR OWN card. A Matter gap explained
                under a heading that says Subsystem Status names the wrong owner,
                which is the same confusion the Bluetooth/Matter split was made
                to end.

                Each line is the same button the inventory rows are, so tapping
                the reason goes to the place that fixes it. Nothing renders when
                every subsystem is clean, so a healthy system stays silent. */}
            {gapRowsFor(Rows_).length > 0 && (
                <div className="col gap-xs pt-sm">
                    {gapRowsFor(Rows_).map(({ key, gap, to, name }) => (
                        <button
                            key={`${key}-${gap}`}
                            type="button"
                            className="monitor-inventory-item text-warning font-sm"
                            onClick={hasSubsystemRoute(to) && onOpenSubsystem ? () => onOpenSubsystem(to) : undefined}
                            disabled={!hasSubsystemRoute(to) || !onOpenSubsystem}
                        >
                            {`⚠ ${name} — ${t(`monitor.gap_${gap}`)}`}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );

    // ── Which cards render ──────────────────────────────────────────────────
    // Only "Only When Needed" filters, and it asks each card the question the
    // card is there to answer — the rule itself lives in _monitorVisibility.js,
    // which is also where the two decisions that look like oversights (a
    // not-configured pip does NOT surface a card, a switched-off record DOES)
    // are written down.
    //
    // ★ A card that filters ITSELF is the whole reason the mode arrives here
    // rather than on Home. The header below belongs to the set, the Server
    // Config copy renders the same three cards from the same file, and a caller
    // that picked cards for us would own half of a composition it cannot see.
    //
    // While `subsystems` is still null the arrays are empty, so nothing needs
    // attention and nothing renders — which is what keeps a when-needed Home
    // from flashing an empty card on every load before the first poll answers.
    const needed     = mode === MONITOR_ON_HOME.WHEN_NEEDED;
    const showHost   = !needed || subsystemsNeedAttention(Host_);
    const showProto  = Protocol_.length > 0 && (!needed || subsystemsNeedAttention(Protocol_));
    const showInv    = !!inventory && (!needed || inventoryNeedsAttention(inventory));
    const showFw     = !!firmware  && (!needed || firmwareNeedsAttention(firmware));

    // Nothing to show means nothing at all — the section header included. A
    // heading standing alone over empty space reads as a card that failed to
    // load, which is the opposite of the reassurance a quiet Home is for.
    if (!showHost && !showProto && !showInv && !showFw) return null;

    return (
        <>
            {/* The System Monitor's own name, over both of its cards. It is the
                word the product uses for the pair — the cards below are its two
                halves, not two unrelated things that happen to be adjacent — and
                dropping it left them looking like exactly that. */}
            <div className="grid-section-header font-lg">
                {t('monitor.title')}
            </div>

            {/* ── Subsystem Status ───────────────────────────────────────────
                This box's own resources — its radios, its disk, its speakers,
                its mail. It answers a different question from either card below:
                "is the plumbing up" rather than "can we still talk to the
                devices" or "is anything wrong with what I own". */}
            {showHost && iconCard(t('monitor.subsystem_status'), Host_, { loading: subsystems === null })}

            {/* ── Protocol Status ────────────────────────────────────────────
                ★ The protocols on their own card, because a protocol being down
                means something categorically different from a host resource
                being down: the box is fine and a whole population of devices has
                just gone unreachable. Mixed into one row of eight icons that
                distinction was carried by nothing but the reader knowing which
                logos were brand marks.

                Rendered only when the server labelled some — an older server
                sends no `group` at all, and an empty card under a heading is
                worse than no card. */}
            {showProto && iconCard(t('monitor.protocol_status'), Protocol_)}

            {/* ── Service Status ─────────────────────────────────────────────
                The three standing conditions nobody is being alarmed about, on
                their own expandable card. See the file header for why the three
                share one summary line rather than owning a row each.

                CollapseCard, not a hand-rolled caret: it already owns the header,
                the chevron, the collapse affordance and the summary-while-closed
                slot, and a second implementation of "card that opens" is a second
                thing to keep in step with the rest of the page. CONTROLLED, so
                the open state stays where the fetch is — expanding is what loads
                the detail, which is not a thing the card can know.

                Nothing here is ack-filtered. Home's Current Issues is the ALARM
                and goes quiet when acknowledged; this is the INVENTORY and stays
                until the thing is actually fixed. Ack-filter it and it becomes a
                second ack, and the two will drift. */}
            {showInv && (
                <CollapseCard
                    title={t('monitor.service_status')}
                    expanded={expanded}
                    onToggle={toggleInventory}
                    summaryBelow
                    /* ONE line, all three readings — this is the summary, and a
                       summary that wraps into a list is just the list. They are
                       separated by the LARGE gap rather than by stacking: at
                       gap-md the three ran together into a single string of words
                       and numbers on a wide screen. Each number stays glued to its
                       own label and is never pushed to a far right edge — the
                       number belongs next to the thing it counts.

                       The pip is the same .count-badge the location cards use for
                       their device counts — one visual grammar for "how many are
                       in here" across the app. Never colored by state: a count of
                       switched-off things is not good or bad, it is just true.

                       `wrap` is the narrow-phone escape hatch only. inline-flex
                       defaults to nowrap, which would push the third reading off
                       the edge rather than folding it under — and the page body
                       must never scroll sideways. */
                    summary={
                        <span className="row-inline gap-lg wrap">
                            <SummaryPart label={t('monitor.section_offline')}  count={inventory.offline?.count} />
                            <SummaryPart label={t('monitor.section_broken')}   count={inventory.broken?.count} />
                            <SummaryPart label={t('monitor.section_disabled')} count={inventory.disabled?.count} />
                        </span>
                    }
                >
                    <div className="monitor-inventory-detail">
                        {detail === null
                            ? <span className="dim font-sm">{t('common.loading')}</span>
                            : <InventoryDetail
                                  detail={detail}
                                  severityOfDevice={severityOfDevice}
                                  onOpenCid={onOpenCid}
                                  onOpenFix={openFix}
                                  t={t}
                              />}
                    </div>
                </CollapseCard>
            )}

            {/* ── Firmware ───────────────────────────────────────────────────
                ★ ITS OWN CARD, NOT A FOURTH SECTION OF SERVICE STATUS. That
                card's three readings — offline, broken, disabled — are all
                FAULTS. An available firmware update is not a fault; it is a
                thing the vendor published, and filing it under the same heading
                would make routine maintenance read as breakage on a screen whose
                entire job is telling those apart.

                Rows carry their own Update button because there is nowhere else
                left to put it: firmware has no per-device card any more, which
                is the point — nobody opens a working lock's page to discover its
                maker shipped a fix. */}
            {showFw && (
                <FirmwareCard
                    firmware={firmware}
                    send={send}
                    onOpenCid={onOpenCid}
                    t={t}
                />
            )}
        </>
    );
}

// One subsystem: its identity icon, its state pip, and the tap that goes to
// whatever configures it. Lifted out of the card so both cards draw a pip the
// same way — two copies of this markup is two places for the accessibility
// rules below to be half-applied.
function SubsystemPip({ Row_, name, onOpenSubsystem, t }) {
    const { key, state, detail } = Row_;
    const s = STATES[state] ?? STATES.not_configured;
    const clickable = hasSubsystemRoute(key) && typeof onOpenSubsystem === 'function';
    const openIt = () => onOpenSubsystem(key);
    // Matter carries the BLE gaps now — see CommissionReadiness.
    const bleTrouble = key === 'matter' && (detail?.gaps ?? []).some(isBleGap);

    return (
        <span
            role={clickable ? 'button' : undefined}
            tabIndex={clickable ? 0 : undefined}
            onClick={clickable ? openIt : undefined}
            onKeyDown={clickable ? (e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openIt(); } }) : undefined}
            aria-label={`${name}: ${t(`serverconfig.state_${state}`)}`}
            title={`${name} — ${t(`serverconfig.state_${state}`)}`}
            style={{
                position: 'relative',
                display: 'inline-flex',
                width: ICON_PX + 4, height: ICON_PX + 4,
                alignItems: 'center', justifyContent: 'center',
                cursor: clickable ? 'pointer' : 'default',
            }}
        >
            <SubsystemIcon subKey={key} detail={detail} />

            {/* ★ Matter's use of Bluetooth is a DIFFERENT THING from the Pi
                having a working radio, and it used to be reported as the same
                thing — so a healthy controller showed a fault under a heading
                that named the wrong owner. The Bluetooth icon now answers only
                for the host; this pip answers for Matter's ability to pair over
                it. (That split is also why the two now sit on different cards.)

                Shown only when there is something to say: a clean system stays
                silent, the same rule the gap rows follow. Identity is the
                BLUETOOTH GLYPH and the corner it sits in, never hue — the owner
                is red/green color impaired, and this disc would otherwise be
                one more amber dot. */}
            {bleTrouble && (
                <span
                    className="status-pip status-pip--secondary"
                    title={`${name} — Bluetooth: ${t('serverconfig.state_degraded')}`}
                    aria-label={`${name} Bluetooth: ${t('serverconfig.state_degraded')}`}
                    style={{ '--pip-bg': STATES.degraded.color, '--icon-color': STATES.degraded.ink }}
                >
                    <BluetoothIcon size={ICON_SIZE_XS} strokeWidth={2.5} />
                </span>
            )}

            <span
                aria-hidden="true"
                className="status-pip"
                // Geometry lives in .status-pip (shared with the Thread repeater
                // badge); only the per-state colors are set here. The ring
                // defaults to the page background, so the pip reads as a cutout
                // over the icon on any theme.
                style={{ '--pip-bg': s.color, color: s.ink }}
            >
                {s.glyph}
            </span>
        </span>
    );
}

// One labelled number on the summary line. Rendered even at zero — see the file
// header on why the line keeps its shape.
function SummaryPart({ label, count }) {
    return (
        <span className="row-inline gap-xs">
            <span>{label}</span>
            <span className="count-badge">{count ?? 0}</span>
        </span>
    );
}

// Situation → the sub-heading that says what is wrong with a broken record. The
// three are kept apart because they need three different fixes: re-point the
// record, wait for a device to come back, or finish building it. Collapsing them
// into one "broken" would hide exactly the part that tells the user what to do.
const SITUATION_KEY = {
    [SITUATIONS.RECORD_DANGLING]:       'monitor.why_dangling',
    [SITUATIONS.TARGET_UNAVAILABLE]:    'monitor.why_unavailable',
    [SITUATIONS.RECORD_NOT_CONFIGURED]: 'monitor.why_not_configured',
};

// The three sections behind the summary line.
//
// Broken and Disabled share ONE sub-heading grammar — "Watch · Missing device",
// "Watch · When" — because they are the same question asked twice: which KIND of
// record, and what about it. Both halves are named in the PRODUCT's words (never
// `watch_source`), because whoever reads this list is the person who then has to
// go and find the thing.
function InventoryDetail({ detail, severityOfDevice, onOpenCid, onOpenFix, t }) {
    const sections = [
        {
            // Offline rows are all one kind of thing, so they carry no
            // sub-heading. Names come from the SERVER (cidName): a node cid is
            // depth 3 and the client's deviceFromCid only resolves from depth 4
            // up, so every client-side attempt printed the raw cid. A cid must
            // never reach the screen as a name.
            key:   'offline',
            title: t('monitor.section_offline'),
            rows:  detail.offline.map(row => ({
                ...row,
                group: null,
                // Resolved through the shared resolver from the importance the
                // server shipped as a FACT, so a device reads the same level here
                // as it does on its own card.
                severity: severityOfDevice({ status: 2, importance: row.importance }).level,
            })),
        },
        {
            key:   'broken',
            title: t('monitor.section_broken'),
            rows:  detail.broken.map(row => ({
                ...row,
                // Grouping AND destination together — see _inventoryRow.js.
                // They are one decision: a heading must never promise a fix the
                // click does not deliver.
                ...brokenRowPresentation(row, t, SITUATION_KEY),
                // Resolved through the SHARED resolver from the two facts the
                // server shipped — the situation and the response the record
                // inherited from whatever broke it. Deliberately not
                // levelOfResponse() directly: that happened to give the same
                // answer, but it re-implemented the last step of severityOf() and
                // would have silently disagreed with the cards the next time the
                // model moved. It already had, once — see CONFIGURABLE_SITUATIONS.
                severity: severityOf([row.situation], row.importance).level,
            })),
        },
        {
            key:   'disabled',
            title: t('monitor.section_disabled'),
            rows:  detail.disabled.map(row => ({
                ...row,
                // The function, and the level ONLY where it says something the
                // heading above does not. A record-level row IS the thing that
                // was switched off, so "Watch · Switched off" under a heading
                // that already reads "Disabled" states it twice; the sub-row
                // levels ("Watch · When") are the ones that carry information,
                // because a When row can sit here while its watch runs on.
                group: row.level === LEVEL_RECORD
                    ? t(`monitor.fn_${row.function}`)
                    : `${t(`monitor.fn_${row.function}`)} · ${t(`monitor.lvl_${row.level}`)}`,
                // ★ Read from the RESPONSE the server shipped, on the same ramp as
                // the two sections above — a switched-off freezer must not look
                // like a switched-off porch lamp in a list where every row is the
                // same kind of true.
                //
                // levelOfResponse and not severityOf, and this is the one place
                // that distinction is deliberate rather than the shortcut the
                // Broken rows warn against: severityOf answers "how bad is what is
                // WRONG here", and nothing is wrong here. A switched-off device
                // reports no situation at all — by design, so that switching one
                // off to stop it alarming cannot produce the alarm — which makes
                // severityOf structurally incapable of levelling this list. The
                // question these rows ask is how much it matters that this is off,
                // and a response IS that answer.
                severity: levelOfResponse(row.importance),
                // What this one switch silenced, indented beneath it — a device's
                // services, a watch's own When and Run rows. The indent IS the
                // explanation, so nothing here restates "off because the device
                // is"; only the exception needs words, and it gets them below.
                //
                // Named after itself, never after the cid it links to: a child
                // with nothing to name falls back to the level word ("When"),
                // because a raw cid on screen is not a name.
                children: (row.children ?? []).map(child => ({
                    ...child,
                    label:    child.label || t(`monitor.lvl_${child.level}`),
                    severity: levelOfResponse(child.importance),
                })),
            })),
        },
    ].filter(section => section.rows.length > 0);

    // Expanding onto an empty box says nothing. The zeros on the line above are
    // the answer; this states it in words.
    if (sections.length === 0) {
        return <span className="dim font-sm">{t('monitor.all_clear')}</span>;
    }

    return sections.map(section => (
        <InventorySection
            key={section.key}
            title={section.title}
            rows={section.rows}
            onOpenCid={onOpenCid}
            onOpenFix={onOpenFix}
            t={t}
        />
    ));
}

// The pause glyph marking a row the user switched off THEMSELVES, as opposed to
// one that is merely inheriting its parent's switch.
//
// ★ It is the ONLY thing that says so. A child carrying this pip will still be
// off after its parent comes back; a child without one will not — and that
// sentence was spelled out beside every such row until this glyph replaced it.
// Do not put the words back alongside it: two statements of one fact is how the
// pip becomes decoration.
//
// Trailing the name, not leading it, so the names stay flush in one column and
// stay scannable — a leading glyph indents every marked row out of line with its
// neighbours, which reads as a second level of nesting that isn't there.
//
// Only the Disabled section's rows carry `own_switch` at all, so offline and
// broken rows render nothing here without needing to be told.
//
// The same glyph the cards, the swipe gutter and the editor banner already use
// for this state — a second symbol for one meaning is how a vocabulary rots.
//
// It reads in the COUNT PILLS' color (.icon--count-badge), not the row's severity.
// The row's color already says how much this one matters; the pip says
// something categorically different — that the switch was thrown here — and a
// glyph painted in the severity ramp reads as a second opinion about the level
// rather than a fact about the switch.
function DirectPip({ own_switch, t }) {
    if (!own_switch) return null;
    const label = t('monitor.directly_disabled');
    // Title on a WRAPPING SPAN, never on the <svg>: an SVG element takes a title
    // CHILD, not a title attribute, so the attribute form is silently no tooltip
    // at all. Same wrapper WifiIcon uses, for the same reason.
    return (
        <span title={label} aria-label={label} className="row-inline shrink-0">
            <PauseIcon size={ICON_SIZE_SM} className="icon--count-badge" />
        </span>
    );
}

// One section of the expansion, its rows gathered under sub-headings where they
// have one. Each row links to the record's OWNER page — sub-rows have no page of
// their own (a switched-off routine step lives in the routine editor), which is
// why nothing in the inventory needed a cid of its own.
//
// ★ ONE EXCEPTION, and it is deliberate: a row carrying `fix` is not broken by
// anything inside itself, so its owner's editor is the one place that CANNOT
// repair it. Those go to the setting instead. Opening a schedule editor to fix a
// missing home location would be a wrong instruction, not just a longer route.
function InventorySection({ title, rows, onOpenCid, onOpenFix, t }) {
    const groups = new Map();
    for (const row of rows) {
        const key = row.group ?? '';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    }
    // Sorted so the sub-headings hold their order between polls rather than
    // reshuffling as rows come and go.
    const keys = [...groups.keys()].sort();

    return (
        <div className="monitor-inventory-section">
            <div className="monitor-inventory-head row-inline gap-xs">
                <span>{title}</span>
                <span className="count-badge">{rows.length}</span>
            </div>

            {keys.map(key => (
                <div key={key || '_'} className="monitor-inventory-block">
                    {key && <div className="monitor-inventory-subhead">{key}</div>}
                    {/* A column, because .monitor-inventory-item is a <button> and
                        therefore inline-block: left to flow, several names sit
                        side by side on a wide screen and read as one run-on line.
                        Each row is its own line here, indented under its heading. */}
                    <div className="monitor-inventory-group">
                        {groups.get(key).map((row, i) => (
                            <Fragment key={`${row.id}-${i}`}>
                                <button
                                    type="button"
                                    className="monitor-inventory-item row-inline gap-xs"
                                    // Level 0 is "Ignore", whose pip token is literally
                                    // `transparent` — setting it here would paint the
                                    // name invisible. Absent attribute = the ordinary
                                    // link color, which is what "no level applies"
                                    // should look like anyway.
                                    data-severity={row.severity ? row.severity : undefined}
                                    onClick={
                                        row.fix && onOpenFix ? () => onOpenFix(row.fix)
                                      : onOpenCid            ? () => onOpenCid(row.owner)
                                      : undefined
                                    }
                                    disabled={row.fix ? !onOpenFix : !onOpenCid}
                                >
                                    {row.label || row.owner}
                                    <DirectPip own_switch={row.own_switch} t={t} />
                                </button>
                                {row.children?.length > 0 && (
                                    // The same group class one level down, so a child
                                    // indents from its parent exactly as the parent
                                    // indents from its heading — one rule, and the
                                    // depth is the only thing that changes.
                                    <div className="monitor-inventory-group">
                                        {row.children.map((child, c) => (
                                            <button
                                                key={`${child.id}-${c}`}
                                                type="button"
                                                className="monitor-inventory-item row-inline gap-xs"
                                                data-severity={child.severity ? child.severity : undefined}
                                                onClick={onOpenCid ? () => onOpenCid(child.owner) : undefined}
                                                disabled={!onOpenCid}
                                            >
                                                {child.label}
                                                <DirectPip own_switch={child.own_switch} t={t} />
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </Fragment>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}
