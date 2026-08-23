// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _eventLogSection.jsx
// ============================================================================
// Reusable on-demand event log for a SUBJECT — a service, a group or a kit.
// ONE COMBINED LIST over every service of the subject, newest first, each row
// naming the service it came from. Collapsed to a "Show events" button until
// the user expands it; loads 30 at a time.
//
//   <EventLogSection send services={[...]} resetKey={device_cid} />
//
//   services — the subject's services. ALL of them are queried together.
//   resetKey — identifies the subject; when it changes the log collapses back to
//              the on-demand button (mirrors switching devices).
//
// ★ ONE LIST, NOT A TAB PER SERVICE. A container exists because someone
// declared these services belong together, and tabs re-separated exactly what
// it unified. The chronology is the point: a door/lock kit's story is "lock
// unlocked 3:01, door opened 3:02", and that relationship is invisible when the
// two halves live in different tabs. DEVICE_GET_EVENTS already took an array of
// endpoints and ordered the union by time, so this removes a client-side
// narrowing rather than adding a server feature.
//
// The row label comes from useLabel().fromCid — THE cid resolver, which walks
// any depth (attribute, cluster, or the bare node_cid that node_status rows
// carry) and returns the minimally disambiguating form, so two same-named
// members in different rooms are told apart and a unique one stays short.
//
// The whole card hides when the subject has no events at all: a probe (limit 1)
// asks the same query the list uses, so "is there anything to show" can never
// disagree with what would be shown. An empty log is a device that never
// reports, and an empty card teaches the user their app is broken.

import { useState, useEffect, Fragment } from 'react';
import { COMMANDS, formatPascalCase, ORIGIN } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { formatAttributeValue } from '../utils/display.js';
import { useUser } from '../context/UserContext.js';
import { useLabel } from '../context/LabelContext.jsx';
import { useT } from '../context/I18nContext.jsx';
import { PowerIcon, ForwardIcon, ChevyRightIcon, UserActionIcon, TimerIcon, WatchIcon, ScheduleIcon, ModeIcon, ActionIcon, CurveIcon, SliderIcon, HandIcon, EnabledIcon, IssueIcon, FingerprintIcon, KeypadIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import styles from '../pages/pageDeviceDetail.module.css';

// How the door was opened, as a glyph. The server sends a neutral method token
// (the lock's own OperationSource, lowercased) and the picture is chosen here —
// artwork is the client's business.
//
// ⚠ ONLY THE METHODS THAT MEAN SOMETHING VISUALLY GET ONE. `manual` (thumbturn
// or the lock's outside button) and `remote` (us) are left to read as words:
// a glyph for every source would be decoration, and the two that earn one are
// the two a person recognises at a glance.
//
// ⚠ `button` is deliberately absent. On THIS lock it means a code entered on
// the keypad from the vendor's own store, but the Matter spec means a button
// mounted on the lock — and picturing a keypad for what may be a physical
// button would be guessing on every other lock.
const _METHOD_ICON = {
    biometric: { Icon: FingerprintIcon, labelKey: 'detail.method_biometric' },
    keypad:    { Icon: KeypadIcon,      labelKey: 'detail.method_keypad' },
};

function formatEventTime(timestamp, settings) {
    const d    = new Date(timestamp);
    const opts = {
        hour:   '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: settings?.time_format !== '24h',
    };
    if (settings?.timezone) opts.timeZone = settings.timezone;
    return d.toLocaleTimeString(undefined, opts);
}

// ---- EventOrigin ------------------------------------------------------------
// The cause chain on an event row: one icon per actor that led to the change,
// joined by arrows and read left to right — watch → routine, mode → routine, or
// a single actor where nobody stood behind it. Autonomous device reports show
// nothing (kept blank so the common case stays uncluttered).
//
// The chain is DATA (ev.cause, resolved by EventLog.resolveCauseChains from the
// parent_event_id ancestry), never a rule. It used to be a rule: a watch was
// declared to always act through a routine, so the second icon was drawn
// whether or not a routine had run, and it named no routine because it knew of
// none. A row whose chain the server could not resolve falls back to its bare
// origin — one icon, claiming only what the row itself says.
//
// Keyed by ORIGIN (shared/Shared.js) — the server's own registry, not a private
// copy of it. This column used to hold its own spelling of each origin, and a
// server-side rename ('schedule' → 'schedule_do') left every schedule-fired row
// matching nothing and rendering BLANK, indistinguishable from the deliberately
// blank device rows. An origin missing from ORIGIN_META now falls to the loud
// fallback below instead: a wrong icon gets noticed, a missing one does not.

const ORIGIN_META = {
    [ORIGIN.PHYSICAL]:     { Icon: UserActionIcon, labelKey: 'detail.origin_physical' },
    [ORIGIN.UI]:           { Icon: PowerIcon,      labelKey: 'detail.origin_ui' },
    [ORIGIN.TIMER]:        { Icon: TimerIcon,      labelKey: 'detail.origin_timer' },
    [ORIGIN.ROUTINE]:      { Icon: ActionIcon,     labelKey: 'detail.origin_routine' },
    [ORIGIN.CURVE]:        { Icon: CurveIcon,      labelKey: 'detail.origin_curve' },
    [ORIGIN.CURVE_FOLLOW]: { Icon: CurveIcon,      labelKey: 'detail.origin_curve_follow' },
    [ORIGIN.INDICATOR]:    { Icon: EnabledIcon,    labelKey: 'detail.origin_indicator' },
    [ORIGIN.WATCH]:        { Icon: WatchIcon,      labelKey: 'detail.origin_watch' },
    [ORIGIN.SCHEDULE_DO]:  { Icon: ScheduleIcon,   labelKey: 'detail.origin_schedule_do' },
    [ORIGIN.MODE]:         { Icon: ModeIcon,       labelKey: 'detail.origin_mode' },
    [ORIGIN.DEVICE]:       { Icon: null,           labelKey: 'detail.origin_device' },
};

// An origin with no entry above. Carries the raw value in its tooltip so the
// spelling that drifted is readable straight off the timeline.
const UNKNOWN_ORIGIN_META = { Icon: IssueIcon, labelKey: 'detail.origin_unknown' };

function EventOrigin({ cause, initiated_by, is_level, t }) {
    // A row with no resolved chain still has its own origin to show.
    const chain = cause?.length ? cause : [{ origin: initiated_by ?? ORIGIN.DEVICE, name: null }];

    const links = [];
    chain.forEach((link, i) => {
        const meta = ORIGIN_META[link.origin];
        if (!meta) {
            links.push({
                Icon:  UNKNOWN_ORIGIN_META.Icon,
                tone:  'accent-amber',
                label: `${t(UNKNOWN_ORIGIN_META.labelKey)}: ${link.origin ?? '—'}`,
            });
            return;
        }
        if (!meta.Icon) return;                       // device — deliberately silent
        // An in-app brightness change is a slider gesture, not a toggle — swap
        // the power glyph for a slider on level rows (only where the app is the
        // one acting, which is the head of the chain). Physical dims keep the
        // user icon.
        const Icon  = (i === 0 && link.origin === ORIGIN.UI && is_level) ? SliderIcon : meta.Icon;
        // The tooltip names the actor the chain actually recorded, so "Watch →
        // Routine" reads as which watch and which routine. One link per LINE:
        // an auto-derived watch name is itself "Sensor (Kitchen) → Motion", so
        // an arrow between links would be indistinguishable from one inside a
        // name.
        const label = link.name ? `${t(meta.labelKey)}: ${link.name}` : t(meta.labelKey);
        links.push({ Icon, label });
    });

    if (links.length === 0) return <span className={styles.eventSource} />;

    return (
        <span className={styles.eventSource} title={links.map(l => l.label).join('\n')}>
            {links.map(({ Icon, tone }, i) => (
                <Fragment key={i}>
                    {i > 0 && <ForwardIcon size={ICON_SIZE_SM} />}
                    <Icon size={ICON_SIZE_SM} tone={tone} />
                </Fragment>
            ))}
        </span>
    );
}

function groupEventsByDate(events, t) {
    const now      = new Date();
    const todayStr = now.toDateString();
    const yestStr  = new Date(now - 86400000).toDateString();
    const groups   = new Map();
    for (const ev of events) {
        const d     = new Date(ev.timestamp);
        const ds    = d.toDateString();
        const label = ds === todayStr ? t('common.today')
                    : ds === yestStr  ? t('common.yesterday')
                    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
        if (!groups.has(label)) groups.set(label, []);
        groups.get(label).push(ev);
    }
    return [...groups.entries()];
}

// ---- EventRow ---------------------------------------------------------------
// The row frame, so the two row kinds (attribute change, override hold) can
// never lay themselves out differently.
//
// With no service to name it stays one line — [time][body] — which is what a
// single-service subject has always looked like. With one, the service name
// sits beside the timestamp and the body drops beneath, because the body is the
// variable-width part: attribute, old → new value and the cause chain together
// leave no room for a name on a phone, and text running off the right edge is
// the failure this layout exists to avoid.

function EventRow({ timeStr, service, children }) {
    if (!service) {
        return (
            <div className={styles.eventRow}>
                <span className={styles.eventTime}>{timeStr}</span>
                {children}
            </div>
        );
    }
    return (
        <div className={`${styles.eventRow} ${styles.eventRowStacked}`}>
            <div className={styles.eventHead}>
                <span className={styles.eventTime}>{timeStr}</span>
                <span className={styles.eventService}>{service}</span>
            </div>
            <div className={styles.eventBody}>{children}</div>
        </div>
    );
}

export default function EventLogSection({ send, resetKey, services = [] }) {
    const { settings } = useUser();
    const { fromCid } = useLabel();
    const { t } = useT();

    // Every service of the subject, queried as one union. serviceKey is the
    // identity of that set — the effects below rerun when the membership
    // changes, not when a member's live state ticks.
    const cids       = (services || []).filter(s => s.endpoint_cid).map(s => s.endpoint_cid);
    const serviceKey = cids.join(',');
    // A single-service subject needs no per-row label — every row is that one
    // service, and repeating its name down the page is noise. This is the same
    // condition the tab bar used to render on.
    const showService = cids.length > 1;

    const [events,  setEvents]  = useState([]);
    const [total,   setTotal]   = useState(0);
    const [loading, setLoading] = useState(false);
    const [loaded,  setLoaded]  = useState(false);
    // null = not yet probed. The card renders nothing until the answer is known,
    // so a subject with no events never flashes a card that then disappears.
    const [hasAny,  setHasAny]  = useState(null);

    // Subject changed → collapse back to the on-demand button and re-probe.
    useEffect(() => {
        setEvents([]); setTotal(0); setLoaded(false); setHasAny(null);
    }, [resetKey]);

    // Emptiness probe. Deliberately the SAME command the list uses, with
    // limit 1 — the handler returns the full count alongside, so one cheap
    // round trip answers "is there anything here" without a second query that
    // could drift from the first.
    useEffect(() => {
        let cancelled = false;
        if (cids.length === 0) { setHasAny(false); return; }
        send(COMMANDS.DEVICE_GET_EVENTS, { endpoint_cids: cids, limit: 1, offset: 0 })
            .then(r => { if (!cancelled) setHasAny((r?.total ?? 0) > 0); })
            // A failed probe must not hide a log that may well have content —
            // show the card and let the expand report the real error.
            .catch(() => { if (!cancelled) setHasAny(true); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [serviceKey, resetKey]);

    async function fetchPage(offset, replace) {
        // No endpoints (memberless group) → nothing to query.
        if (cids.length === 0) { setEvents([]); setTotal(0); setLoaded(true); return; }
        setLoading(true);
        try {
            const result = await send(COMMANDS.DEVICE_GET_EVENTS, { endpoint_cids: cids, limit: 30, offset });
            setTotal(result.total || 0);
            if (replace) {
                setEvents(result.events || []);
            } else {
                setEvents(prev => {
                    const ids = new Set(prev.map(e => e.event_id));
                    return [...prev, ...(result.events || []).filter(e => !ids.has(e.event_id))];
                });
            }
            setLoaded(true);
        } catch { /* leave as-is */ }
        finally { setLoading(false); }
    }

    // loadEvents doubles as Refresh — always re-fetches the first page.
    function loadEvents() { if (!loading) fetchPage(0, true); }
    function loadMore()   { if (!loading) fetchPage(events.length, false); }
    function hideEvents() { setEvents([]); setTotal(0); setLoaded(false); }

    const eventGroups = groupEventsByDate(events, t);
    const hasMore     = events.length < total;

    // Probed empty (or still probing) → no card at all. An electrical sensor
    // whose only cluster is Identify can never produce a row this list shows,
    // and an empty "View Events" reads as a broken app rather than a quiet
    // device.
    if (!hasAny) return null;

    return (
        <div className={styles.eventLog}>
            <div className="card">
                {/* Chevron header — toggles the on-demand event list. */}
                <div className="card-header--sticky row pointer"
                     onClick={loaded ? hideEvents : (!loading ? loadEvents : undefined)}>
                    <button
                        className="btn btn-icon"
                        title={loaded ? t('common.collapse') : t('common.expand')}
                        onClick={e => { e.stopPropagation(); loaded ? hideEvents() : loadEvents(); }}
                        style={{ flexShrink: 0, transition: 'transform var(--t)', transform: loaded ? 'rotate(90deg)' : 'none' }}
                    ><ChevyRightIcon /></button>
                    <span className="font-lg dim">{t('detail.events')}</span>
                    {loaded && (
                        <button
                            className="btn btn-secondary font-sm ml-auto py-xs px-sm"
                            onClick={e => { e.stopPropagation(); loadEvents(); }}
                            disabled={loading}
                        >
                            {loading ? '…' : t('common.refresh')}
                        </button>
                    )}
                </div>

                {/* Event list — directly on the card when expanded. */}
                {loaded && (
                    <div className="mt-sm">
                        {eventGroups.length === 0 ? (
                            <div className={styles.emptyEvents}>{t('detail.no_events')}</div>
                        ) : (
                            <>
                                {eventGroups.map(([dateLabel, dateEvents]) => (
                                    <div key={dateLabel}>
                                        <div className={styles.dateHeader}>{dateLabel}</div>
                                        {dateEvents.map(ev => {
                                            const timeStr  = formatEventTime(ev.timestamp, settings);
                                            // Which member this row came from. `qualified` is the
                                            // minimally disambiguating form, so two same-named
                                            // members in different rooms are told apart while a
                                            // unique one stays short. Resolved from the row's own
                                            // target_cid rather than a passed-in service, so the
                                            // node-level rows (online/offline) name their device
                                            // instead of coming out blank.
                                            const svcName = showService
                                                ? (fromCid(ev.target_cid)?.qualified || null)
                                                : null;
                                            // Override-hold rows read as their own line ("Hold engaged
                                            // — held On" / "Hold released — timer expired"), not an
                                            // attribute:value pair. Text carries the state (glyph is
                                            // supporting only — the app never signals by colour alone).
                                            if (ev.event_type === 'override_hold') {
                                                const engaged = ev.new_value === 'engaged';
                                                const label   = engaged ? t('detail.hold_engaged') : t('detail.hold_released');
                                                const suffix  = engaged
                                                    ? (ev.held_state ? t(`detail.hold_held_${ev.held_state}`) : null)
                                                    : ((ev.hold_reason === 'expired' || ev.hold_reason === 'cancelled')
                                                        ? t(`detail.hold_reason_${ev.hold_reason}`) : null);
                                                return (
                                                    <EventRow key={ev.event_id} timeStr={timeStr} service={svcName}>
                                                        <span className={styles.eventAttr}>
                                                            {label}{suffix ? ` — ${suffix}` : ''}
                                                        </span>
                                                        <span className={styles.eventSource} title={label}>
                                                            <HandIcon size={ICON_SIZE_SM} />
                                                        </span>
                                                    </EventRow>
                                                );
                                            }
                                            const cidParts = ev.target_cid ? parseId(ev.target_cid) : null;
                                            const attrName = ev.attr_name
                                                ?? (cidParts ? [cidParts.cluster_id, cidParts.attribute_id].filter(x => x != null).join('.') : '');
                                            const rawVal   = ev.new_value != null ? String(ev.new_value) : null;
                                            const dispVal  = ev.display_value
                                                ?? (ev.attr_type ? (formatAttributeValue(ev.new_value, ev.attr_type, settings) ?? rawVal) : rawVal);
                                            // Range prefix: a coalesced ramp (or any change with a
                                            // distinct prior value) reads "old → new" so the whole
                                            // transition is visible, not just where it landed.
                                            const rawOld   = ev.old_value != null ? String(ev.old_value) : null;
                                            const dispOld  = rawOld == null ? null
                                                : (ev.attr_type ? (formatAttributeValue(ev.old_value, ev.attr_type, settings) ?? rawOld) : rawOld);
                                            const showRange = dispOld != null && dispVal != null && dispOld !== dispVal;
                                            return (
                                                <EventRow key={ev.event_id} timeStr={timeStr} service={svcName}>
                                                    <span className={styles.eventAttr}>
                                                        {formatPascalCase(attrName)}
                                                        {dispVal != null && (
                                                            <>{' : '}
                                                                {showRange && <span className="dim">{dispOld} → </span>}
                                                                <span className={styles.eventValue}>{dispVal}</span>
                                                                {(() => {
                                                                    // Beside the value, because it qualifies the
                                                                    // actor: "Cynthia 🔑" says who AND how, which
                                                                    // the name alone cannot.
                                                                    const M = _METHOD_ICON[ev.event_method];
                                                                    if (!M) return null;
                                                                    return (
                                                                        <span className={styles.eventSource} title={t(M.labelKey)}>
                                                                            <M.Icon size={ICON_SIZE_SM} />
                                                                        </span>
                                                                    );
                                                                })()}
                                                            </>
                                                        )}
                                                    </span>
                                                    {/* Cause chain is the last element so its right edge
                                                        pins to the row's fixed right padding (rigid column). */}
                                                    <EventOrigin cause={ev.cause} initiated_by={ev.initiated_by} is_level={ev.attr_name === 'CurrentLevel'} t={t} />
                                                </EventRow>
                                            );
                                        })}
                                    </div>
                                ))}
                                {hasMore && (
                                    <button
                                        className={styles.loadMoreBtn}
                                        onClick={loadMore}
                                        disabled={loading}
                                    >
                                        {loading ? t('common.loading') : t('detail.load_more')}
                                    </button>
                                )}
                            </>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
