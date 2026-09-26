// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _overrideSection.jsx
// ============================================================================
// The "User Override" rows of the Service Settings card (pageDeviceDetail) —
// don't-fight-the-user. When someone sets an on/off service by hand, watch /
// routine / mode control of it is suppressed for a while, so the system doesn't
// immediately undo what they just did.
//
// ★ ROWS, NOT A CARD. This was its own card on the behaviors lens, sitting above
// the Controls it suppresses — the adjacency was the argument for it. It lost
// that argument to a simpler one: an override is a per-service SETTING, exactly
// like state verification beside it, and the behaviors lens says of itself that
// it is a reverse index and not the home of any object. It and the interlock
// rows were the only two things homed there. So the rows moved to where the
// service's other settings already live and the lens went back to listing
// nothing but links. It renders a fragment of drawer-items and owns no chrome:
// its parent card supplies the title, the collapse and the ⓘ.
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
// Writes are NOT optimistic: the save lands, then `onSaved` asks the page that
// owns the device to re-read it — so the rows show what the server actually
// holds, and a refused save simply leaves them as they were.
//
// ⚠ THE SERVICE THESE ROWS RENDER IS THE PAGE'S COPY, NOT `devices`. This used
// to say the DEVICE_UPDATED broadcast moved App's `devices` and the card read
// from that, which was true on the behaviors lens it came from. The device page
// holds its OWN device, fetched once by DEVICE_GET, and that is what supplies
// the `service` prop — so the broadcast patched a store these rows never read
// and the picklist kept its old value until the page was reopened. Re-reading
// through the owner is the same answer `onTimersChange` gives below.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { formatElapsedSince } from '../utils/display.js';
import { compareLabels } from '../utils/labels.js';
import BottomSheet  from './bottomSheet.jsx';
import { ServiceOptionIcon } from './deviceComponents.jsx';
import { formatCountdown }   from './activeTimerCard.jsx';
import { ForwardIcon, serviceImageKey } from '../utils/Icons.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useUser }  from '../context/UserContext.js';
import { useFeature } from '../hooks/useFeature.js';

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

/**
 * ⚠ THE LIVE HOLD STATE IS THE PAGE'S, NOT THIS SECTION'S. It used to run its own
 * TIMER_LIST, its own state and its own useSubscribeTimerEvents — which was right
 * on the behaviors page, where nothing else knew about timers. On the device page
 * it is the second copy: that page already loads both lists and already refreshes
 * them on every timer broadcast, to draw its Active Timers card. So the lists
 * arrive as props and `onTimersChange` asks the one owner to re-read after a
 * release. Two subscriptions to one feed is how the two views start disagreeing
 * about whether a hold is still engaged.
 */
export default function OverrideSection({ service, device_cid, devices, send, timers = [], manualHolds = [], onTimersChange, onSaved }) {
    const { t }       = useT();
    const { user }    = useUser();
    const { fromCid } = useLabel();
    const [modeSheetOpen,      setModeSheetOpen]      = useState(false);
    const [indicatorSheetOpen, setIndicatorSheetOpen] = useState(false);

    const endpoint_cid = service?.endpoint_cid ?? null;
    const onOffCid     = service?.on_off_cluster_cid ?? null;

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

    // Both end by asking the owner to re-read, on success and on failure alike:
    // the row must show what the server actually holds, and a release that was
    // refused has to put the row back.
    async function releaseHold() {
        try { await send(COMMANDS.OVERRIDE_HOLD_RELEASE, { cluster_cid: onOffCid }); }
        finally { onTimersChange?.(); }
    }
    async function cancelWindow() {
        try { await send(COMMANDS.TIMER_CANCEL, { timer_cid: overrideTimer?.timer_cid }); }
        finally { onTimersChange?.(); }
    }

    // Same contract as the two above: on success and on failure alike, ask the
    // owner to re-read. The server has an opinion of its own here — a mode
    // change moves override_engages_hold, which decides whether the indicator
    // row exists at all — so the re-read is what the rows are drawn from.
    async function update(patch) {
        try { await send(COMMANDS.DEVICE_UPDATE, { device_cid, endpoint_cid, ...patch }); }
        catch { /* the re-read below puts the row back to what the server holds */ }
        finally { onSaved?.(); }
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
    // still gets the rows whenever something is actually holding this service.
    const canConfigure = canRun(user, COMMANDS.DEVICE_UPDATE);
    const isHeld       = !!manualHold || !!overrideTimer;

    // Type-level gate (endpoint_type_dict.is_overridable, migration 2032). An
    // override protects a durable state a person chose; a speaker has none — its
    // "on" is transient and ends by itself — so offering the setting there would
    // be offering something the server refuses to honour.
    //
    // ⚠ `!== false`, not truthiness: an older server that ships no such field
    // must keep showing the rows rather than silently losing them everywhere. The
    // enforcement is server-side either way.
    const typeAllows = service?.is_overridable !== false;

    // The feature switch hides the setting only where nothing uses it: a service
    // with its own mode or indicator, or one the house default already holds,
    // keeps its rows (see FEATURES).
    const offered = useFeature('user_override')
        || overrideSecs !== null || !!service?.override_engages_hold || !!indicatorCid;

    if (!onOffCid) return null;
    // ★ AN ENGAGED HOLD ALWAYS SHOWS, whatever the type or the permission says.
    // These rows carry the Release that ends it, and a hold you cannot see is a
    // hold you cannot clear. Migration 2032 releases any latch stranded by the
    // flag flip, so this is the belt to that migration's braces.
    if (!isHeld && (!canConfigure || !typeAllows || !offered)) return null;

    return (
        <>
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

        {canConfigure && offered && (
            <>
            {isHeld && <div className="drawer-divider" />}
            {/* What a manual change does. The row is NAMED for the setting —
                "User Override", not "When set by hand" — because it is one row in
                a card of settings now, not the body of a card that carried the
                name in its title. Same shape as the Service Image row below it:
                dim label, value, chevron. */}
            <div className="drawer-item drawer-item--spread" onClick={() => setModeSheetOpen(true)}>
                <span className="dim">{t('detail.user_override')}</span>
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
