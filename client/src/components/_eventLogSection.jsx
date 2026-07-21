// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _eventLogSection.jsx
// ============================================================================
// Reusable on-demand event log for a SUBJECT — a service or a group. One TAB
// per member/service; the list is filtered to the selected service (a single-
// service subject shows no tab bar). Collapsed to a "Show events" button until
// the user expands it (no auto-fetch, no polling); loads 30 at a time.
//
//   <EventLogSection send services={[...]} resetKey={device_cid} />
//
//   services — the subject's services. Each becomes a tab; the event log queries
//              the selected service's endpoint. Defaults to the first service.
//   resetKey — identifies the subject; when it changes the log collapses back to
//              the on-demand button (mirrors switching devices).

import { useState, useEffect } from 'react';
import { COMMANDS, formatPascalCase } from '../../../shared/Shared.js';
import { parseId } from '../../../shared/cid.js';
import { formatAttributeValue, serviceLabel, locationPathFull } from '../utils/helpers.js';
import { useUser } from '../context/UserContext.js';
import { useT } from '../context/I18nContext.jsx';
import { PowerIcon, ForwardIcon, ChevyRightIcon, UserActionIcon, TimerIcon, WatchIcon, ScheduleIcon, ModeIcon, ActionIcon, CurveIcon, SliderIcon, HandIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import styles from './pageServiceDetail.module.css';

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
// The initiated_by column on an event row. Shows the origin actor as an icon;
// origins that act *through* a routine (watch, mode) render as an
// origin→routine chain. Autonomous device reports show nothing (kept blank so
// the common case stays uncluttered).

const ORIGIN_META = {
    physical: { Icon: UserActionIcon, labelKey: 'detail.origin_physical' },
    ui:       { Icon: PowerIcon,      labelKey: 'detail.origin_ui' },
    timer:    { Icon: TimerIcon,      labelKey: 'detail.origin_timer' },
    routine:  { Icon: ActionIcon,     labelKey: 'detail.origin_routine' },
    curve:    { Icon: CurveIcon,      labelKey: 'detail.origin_curve' },
    'curve-follow': { Icon: CurveIcon, labelKey: 'detail.origin_curve' },
    watch:  { Icon: WatchIcon,    labelKey: 'detail.origin_watch', viaRoutine: true },
    schedule: { Icon: ScheduleIcon,   labelKey: 'detail.origin_schedule', viaRoutine: true },
    mode:     { Icon: ModeIcon,       labelKey: 'detail.origin_mode',    viaRoutine: true },
    device:   { Icon: null,           labelKey: 'detail.origin_device' },
};

function EventOrigin({ initiated_by, is_level, t }) {
    const meta = ORIGIN_META[initiated_by] ?? ORIGIN_META.device;
    if (!meta.Icon) return <span className={styles.eventSource} />;
    // An in-app brightness change is a slider gesture, not a toggle — swap the
    // power glyph for a slider on level rows. Physical dims keep the user icon.
    const Icon = (initiated_by === 'ui' && is_level) ? SliderIcon : meta.Icon;
    const title = meta.viaRoutine
        ? `${t(meta.labelKey)} → ${t('detail.origin_routine')}`
        : t(meta.labelKey);
    return (
        <span className={styles.eventSource} title={title}>
            <Icon size={ICON_SIZE_SM} />
            {meta.viaRoutine && (
                <>
                    <ForwardIcon size={ICON_SIZE_SM} />
                    <ActionIcon size={ICON_SIZE_SM} />
                </>
            )}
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

export default function EventLogSection({ send, resetKey, services = [], locations = [] }) {
    const { settings } = useUser();
    const { t } = useT();

    // One tab per service/member; the event list is filtered to the selected
    // service. A single-service subject has one tab (so no tab bar is shown); a
    // group / multi-service subject shows the bar.
    const tabs       = (services || []).filter(s => s.endpoint_cid);
    const serviceKey = tabs.map(s => s.endpoint_cid).join(',');

    const [events,    setEvents]    = useState([]);
    const [total,     setTotal]     = useState(0);
    const [loading,   setLoading]   = useState(false);
    const [loaded,    setLoaded]    = useState(false);
    const [activeTab, setActiveTab] = useState(null);

    // Default the active tab to the first service; repair it if the service set
    // changes (or arrives after an async load).
    useEffect(() => {
        if (tabs.length === 0) { setActiveTab(null); return; }
        setActiveTab(prev => (prev && tabs.some(s => s.endpoint_cid === prev)) ? prev : tabs[0].endpoint_cid);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [serviceKey]);

    // Subject changed → collapse back to the on-demand button.
    useEffect(() => {
        setEvents([]); setTotal(0); setLoaded(false);
    }, [resetKey]);

    // Selected service changed while already expanded → refetch the first page.
    useEffect(() => {
        if (loaded) fetchPage(0, true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab]);

    async function fetchPage(offset, replace) {
        const cids = activeTab ? [activeTab] : [];
        // No selected service (memberless group / no endpoints) → nothing to query.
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

    return (
        <div className={styles.eventLog}>
            <div className="card">
                {/* Chevron header — toggles the on-demand event list. */}
                <div className="card-header--sticky"
                     style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', cursor: 'pointer' }}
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
                            className="btn btn-secondary"
                            style={{ marginLeft: 'auto', fontSize: 'var(--font-size-sm)', padding: 'var(--space-2) var(--space-8)' }}
                            onClick={e => { e.stopPropagation(); loadEvents(); }}
                            disabled={loading}
                        >
                            {loading ? '…' : t('common.refresh')}
                        </button>
                    )}
                </div>

                {/* Event list — directly on the card when expanded. */}
                {loaded && (
                    <div style={{ marginTop: 'var(--space-8)' }}>
                        {/* One tab per service; the list filters to the selected one. */}
                        {tabs.length > 1 && (
                            <div className={styles.tabBar}>
                                {tabs.map(svc => {
                                    const loc = locationPathFull(svc.location_id, locations);
                                    return (
                                    <button
                                        key={svc.endpoint_cid}
                                        className={`${styles.tab} ${svc.endpoint_cid === activeTab ? styles.tabActive : ''}`}
                                        onClick={() => setActiveTab(svc.endpoint_cid)}
                                    >
                                        <span className={styles.tabName}>{serviceLabel(svc)}</span>
                                        {loc && <span className={styles.tabLoc}>{loc}</span>}
                                    </button>
                                    );
                                })}
                            </div>
                        )}
                        {eventGroups.length === 0 ? (
                            <div className={styles.emptyEvents}>{t('detail.no_events')}</div>
                        ) : (
                            <>
                                {eventGroups.map(([dateLabel, dateEvents]) => (
                                    <div key={dateLabel}>
                                        <div className={styles.dateHeader}>{dateLabel}</div>
                                        {dateEvents.map(ev => {
                                            const timeStr  = formatEventTime(ev.timestamp, settings);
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
                                                    <div key={ev.event_id} className={styles.eventRow}>
                                                        <span className={styles.eventTime}>{timeStr}</span>
                                                        <span className={styles.eventAttr}>
                                                            {label}{suffix ? ` — ${suffix}` : ''}
                                                        </span>
                                                        <span className={styles.eventSource} title={label}>
                                                            <HandIcon size={ICON_SIZE_SM} />
                                                        </span>
                                                    </div>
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
                                                <div key={ev.event_id} className={styles.eventRow}>
                                                    <span className={styles.eventTime}>{timeStr}</span>
                                                    <span className={styles.eventAttr}>
                                                        {formatPascalCase(attrName)}
                                                        {dispVal != null && (
                                                            <>{' : '}
                                                                {showRange && <span className="dim">{dispOld} → </span>}
                                                                <span className={styles.eventValue}>{dispVal}</span>
                                                            </>
                                                        )}
                                                    </span>
                                                    {/* Origin icon is the last element so its right edge
                                                        pins to the row's fixed right padding (rigid column). */}
                                                    <EventOrigin initiated_by={ev.initiated_by} is_level={ev.attr_name === 'CurrentLevel'} t={t} />
                                                </div>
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
