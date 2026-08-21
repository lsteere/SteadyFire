// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _overrideCard.jsx
// ============================================================================
// The "User Override" card on a service's behaviors lens (pageServiceBehaviors)
// — don't-fight-the-user. When someone sets an on/off service by hand, watch /
// routine / mode control of it is suppressed for a while, so the system doesn't
// immediately undo what they just did.
//
// It lives on the behaviors page, ABOVE Controls, because it is a rule about
// the drivers listed there: an engaged hold silently swallows every watch,
// schedule, mode and curve on that page, so a lens claiming to explain why a
// service does what it does can't leave it out. It is deliberately its OWN card
// rather than another row in Controls — every row there is one participating
// EDGE, composable with the rest, while this is the arbiter sitting above all
// of them. Same reason it is not a link row: there is no shared entity behind
// it, just a per-service setting.
//
// Three things stack here, most-live first:
//
//   • the LIVE hold, if one is engaged — a toggle latch counting up with a
//     Release, or a timed window counting down with a Cancel. Same rows the
//     home / device Active Timers card shows (this is a third view of them, not
//     a move), because "held since 3:42pm" is the actual answer to "why is this
//     ignoring its schedule?".
//   • what a manual change DOES (the mode): use the global default, off, an
//     indefinite latch until they switch it back, or a timed window.
//   • the hold indicator — another on/off service switched on for as long as
//     the hold lasts (a night light, say), so the pause is visible in the room.
//     Shown only when the mode actually engages a hold, gated on the
//     server-projected override_engages_hold so "Use default" tracks the real
//     global default.
//
// Writes are NOT optimistic: DEVICE_UPDATE broadcasts DEVICE_UPDATED, App
// patches the service in `devices`, and this card renders from that — one
// source of truth, and a rejected save simply leaves the row as it was (the
// same stance as the curve row on this page).
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { formatElapsedSince } from '../utils/display.js';
import { compareLabels } from '../utils/labels.js';
import CollapseCard from './_collapseCard.jsx';
import BottomSheet  from './_bottomSheet.jsx';
import HelpButton, { HelpBody, HelpItem } from './_helpBody.jsx';
import { ServiceOptionIcon } from './_deviceComponents.jsx';
import { formatCountdown }   from './_activeTimerCard.jsx';
import { ForwardIcon, serviceImageKey } from '../utils/Icons.jsx';
import { useSubscribeTimerEvents } from '../context/TimerEventsContext.js';
import { useT }     from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useUser }  from '../context/UserContext.js';

// User-override presets carried on user_override_seconds. null = use global
// default, 0 = off, -1 = toggle (indefinite latch), > 0 = timer window seconds.
const OVERRIDE_PRESETS = [
    { value: null, key: 'detail.override_use_default' },
    { value: 0,    key: 'detail.override_off' },
    { value: -1,   key: 'detail.override_toggle' },
    { value: 300,  key: 'detail.override_5min' },
    { value: 900,  key: 'detail.override_15min' },
    { value: 1800, key: 'detail.override_30min' },
    { value: 3600, key: 'detail.override_1hr' },
    { value: 7200, key: 'detail.override_2hr' },
];

const USE_DEFAULT = '__default__';

export default function OverrideCard({ service, device_cid, devices, send, active }) {
    const { t }       = useT();
    const { user }    = useUser();
    const { fromCid } = useLabel();
    const [timers,      setTimers]      = useState([]);
    const [manualHolds, setManualHolds] = useState([]);
    const [modeSheetOpen,      setModeSheetOpen]      = useState(false);
    const [indicatorSheetOpen, setIndicatorSheetOpen] = useState(false);

    const endpoint_cid = service?.endpoint_cid ?? null;
    const onOffCid     = service?.on_off_cluster_cid ?? null;

    // Live hold state. Loaded on mount / on return to the top, and refreshed on
    // every timer + hold broadcast, so engaging or releasing a hold anywhere
    // (this page, the home card, a physical switch) lands here immediately.
    async function refreshTimers() {
        try {
            const res = await send(COMMANDS.TIMER_LIST, {});
            setTimers(res.timers || []);
            setManualHolds(res.manual_holds || []);
        } catch { /* leave the live rows as they were */ }
    }
    useEffect(() => { if (active !== false && onOffCid) refreshTimers(); }, [active, onOffCid]); // eslint-disable-line
    useSubscribeTimerEvents(refreshTimers);

    // This service's live rows. The toggle latch is keyed on the on/off cluster;
    // an override WINDOW is a timer against the same cluster (timer_type
    // 'override' — a pause, not a pending action).
    const manualHold    = onOffCid ? manualHolds.find(mh => mh.cluster_cid === onOffCid) : null;
    const overrideTimer = endpoint_cid
        ? timers.find(tm => tm.timer_type === 'override'
            && (tm.target_cid === endpoint_cid || tm.target_cid?.startsWith(endpoint_cid + '.')))
        : null;

    // Countdown/elapsed text is only live while a hold is — tick once a second,
    // and not at all the rest of the time.
    const [, setTick] = useState(0);
    useEffect(() => {
        if (!manualHold && !overrideTimer) return;
        const id = setInterval(() => setTick(n => n + 1), 1000);
        return () => clearInterval(id);
    }, [!!manualHold, !!overrideTimer]);

    async function releaseHold() {
        setManualHolds(prev => prev.filter(mh => mh.cluster_cid !== onOffCid));
        try { await send(COMMANDS.OVERRIDE_HOLD_RELEASE, { cluster_cid: onOffCid }); }
        catch { refreshTimers(); }
    }
    async function cancelWindow() {
        const timer_cid = overrideTimer?.timer_cid;
        setTimers(prev => prev.filter(tm => tm.timer_cid !== timer_cid));
        try { await send(COMMANDS.TIMER_CANCEL, { timer_cid }); }
        catch { refreshTimers(); }
    }

    function update(patch) {
        send(COMMANDS.DEVICE_UPDATE, { device_cid, endpoint_cid, ...patch })
            .catch(() => { /* broadcast never lands; the row keeps its value */ });
    }

    // ---- Display values -----------------------------------------------------
    const overrideSecs  = service?.user_override_seconds ?? null;
    // Preset label for a concrete seconds value (never null — the "Use default"
    // preset is handled separately so its resolved value can be shown in parens).
    const presetLabel = (secs) => {
        const p = OVERRIDE_PRESETS.find(x => x.value === secs);
        return p ? t(p.key) : t('detail.override_minutes', { n: Math.round(secs / 60) });
    };
    // "Use default (30 min)" / "Use default (Off)" — the resolved global default
    // rides along on the service as override_default_seconds (server-projected),
    // named with the same preset labels so the two can never disagree.
    const defaultSecs      = service?.override_default_seconds ?? 0;
    const useDefaultLabel  = `${t('detail.override_use_default')} (${presetLabel(defaultSecs)})`;
    const overrideLabel    = overrideSecs === null ? useDefaultLabel : presetLabel(overrideSecs);

    // Candidate hold indicators: every on/off service in the system. Labels come
    // from the centralized location-aware resolver so a service with no user-set
    // name reads "Type (Location)", never a raw cid. Dedup by cluster cid — the
    // same service can surface under more than one entry in `devices`.
    const indicatorByCid = new Map();
    for (const d of devices || []) {
        for (const s of d.services || []) {
            if (s.on_off_cluster_cid && !indicatorByCid.has(s.on_off_cluster_cid)) {
                indicatorByCid.set(s.on_off_cluster_cid, {
                    value: s.on_off_cluster_cid,
                    label: fromCid(s.on_off_cluster_cid, { fullPath: true }).qualified,
                    icon:  <ServiceOptionIcon image_key={serviceImageKey(s)} />,
                });
            }
        }
    }
    const indicatorOptions = [
        { value: '', label: t('detail.indicator_none') },
        ...[...indicatorByCid.values()]
            .sort((a, b) => compareLabels(a.label, b.label)),
    ];
    const indicatorCid   = service?.override_indicator_cid ?? null;
    const indicatorLabel = indicatorCid
        ? (indicatorOptions.find(o => o.value === indicatorCid)?.label ?? indicatorCid)
        : t('detail.indicator_none');

    // Only an on/off service can be overridden. Configuring it is a DEVICE_UPDATE
    // (admin), but releasing your OWN hold is not — so a user without that gate
    // still gets the card whenever something is actually holding this service.
    const canConfigure = canRun(user, COMMANDS.DEVICE_UPDATE);
    const isHeld       = !!manualHold || !!overrideTimer;

    // Type-level gate (endpoint_type_dict.is_overridable, migration 2032). An
    // override protects a durable state a person chose; a speaker has none — its
    // "on" is transient and ends by itself — so offering the setting there would
    // be offering something the server refuses to honour.
    //
    // ⚠ `!== false`, not truthiness: an older server that ships no such field
    // must keep showing the card rather than silently losing it everywhere. The
    // enforcement is server-side either way.
    const typeAllows = service?.is_overridable !== false;

    if (!onOffCid) return null;
    // ★ AN ENGAGED HOLD ALWAYS SHOWS, whatever the type or the permission says.
    // This card carries the Release that ends it, and a hold you cannot see is a
    // hold you cannot clear. Migration 2032 releases any latch stranded by the
    // flag flip, so this is the belt to that migration's braces.
    if (!isHeld && (!canConfigure || !typeAllows)) return null;

    return (
        <>
            <CollapseCard
                title={t('detail.user_override')}
                defaultExpanded={true}
                persistKey="svc-override"
                headerRight={(
                    <span className="ml-auto">
                        <HelpButton title={t('help.override.title')}>
                            <HelpBody lead={t('help.override.lead')}>
                                <HelpItem term={t('behaviors.override_when_manual')} desc={t('help.settings.override')} />
                                <HelpItem term={t('detail.hold_indicator')}          desc={t('help.settings.indicator')} />
                            </HelpBody>
                        </HelpButton>
                    </span>
                )}
            >
                {/* Live: what is holding this service right now, and how to end
                    it. A latch counts up and is released; a window counts down
                    and is cancelled. */}
                {manualHold && (
                    <div className="drawer-item drawer-item--spread">
                        <span className="font-md">{t('home.manual_hold', {
                            state: manualHold.held_state,
                            time:  formatElapsedSince(manualHold.held_since),
                        })}</span>
                        {canRun(user, COMMANDS.OVERRIDE_HOLD_RELEASE) && (
                            <button className="btn btn-secondary font-sm shrink-0 py-xs px-md" onClick={releaseHold}>
                                {t('home.release')}
                            </button>
                        )}
                    </div>
                )}
                {overrideTimer && (
                    <div className="drawer-item drawer-item--spread">
                        <span className="font-md">{t('home.override_holding', {
                            action: overrideTimer.action,
                            time:   formatCountdown(overrideTimer.fire_at, t),
                        })}</span>
                        {canRun(user, COMMANDS.TIMER_CANCEL) && (
                            <button className="btn btn-secondary font-sm shrink-0 py-xs px-md" onClick={cancelWindow}>
                                {t('common.cancel')}
                            </button>
                        )}
                    </div>
                )}

                {canConfigure && (
                    <>
                    {isHeld && <div className="drawer-divider" />}
                    {/* What a manual change does. */}
                    <div className="drawer-item drawer-item--spread" onClick={() => setModeSheetOpen(true)}>
                        <span className="dim">{t('behaviors.override_when_manual')}</span>
                        <span className="row">
                            <span className="font-md">{overrideLabel}</span>
                            <ForwardIcon />
                        </span>
                    </div>

                    {/* The service lit for the duration of the hold. Hidden when
                        the mode engages no hold at all. */}
                    {service?.override_engages_hold && (
                        <div className="drawer-item drawer-item--spread" onClick={() => setIndicatorSheetOpen(true)}>
                            <span className="dim shrink-0">{t('detail.hold_indicator')}</span>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)', minWidth: 0, flex: 1, justifyContent: 'flex-end' }}>
                                <span className="font-md" style={{ textAlign: 'right', wordBreak: 'break-word', minWidth: 0 }}>{indicatorLabel}</span>
                                <span style={{ flexShrink: 0, display: 'inline-flex' }}><ForwardIcon /></span>
                            </span>
                        </div>
                    )}
                    </>
                )}
            </CollapseCard>

            <BottomSheet
                open={modeSheetOpen}
                title={t('behaviors.override_when_manual')}
                options={OVERRIDE_PRESETS.map(p => ({
                    value: p.value === null ? USE_DEFAULT : p.value,
                    label: p.value === null ? useDefaultLabel : t(p.key),
                }))}
                value={overrideSecs === null ? USE_DEFAULT : overrideSecs}
                onSelect={v => {
                    setModeSheetOpen(false);
                    const secs = v === USE_DEFAULT ? null : v;
                    if (secs !== overrideSecs) update({ user_override_seconds: secs });
                }}
                onClose={() => setModeSheetOpen(false)}
            />

            <BottomSheet
                open={indicatorSheetOpen}
                title={t('detail.hold_indicator')}
                options={indicatorOptions}
                value={indicatorCid ?? ''}
                onSelect={v => {
                    setIndicatorSheetOpen(false);
                    const next = v || null;
                    if (next !== indicatorCid) update({
                        override_indicator_cid:  next,
                        override_indicator_type: 'cluster',
                    });
                }}
                onClose={() => setIndicatorSheetOpen(false)}
            />
        </>
    );
}
