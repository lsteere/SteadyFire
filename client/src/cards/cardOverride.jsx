// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardOverride.jsx
// ============================================================================
// The "User Override" card on a service's behaviors page — don't-fight-the-user.
// When someone sets an on/off service by hand, watch / routine / mode control of
// it is suppressed for a while, so the system doesn't immediately undo what they
// just did.
//
// ★ ON THE BEHAVIORS PAGE, ABOVE "CONTROL THIS SERVICE". It suppresses the very
// watches, routines and modes that card lists, and the device page holds only
// what belongs to the device or is live on the selected service. It was here
// once before and moved to the device page's settings card (cb05966) on the
// argument that the behaviors page homes nothing; it came back because every
// row below the service tabs must be about that one service, and a per-service
// SETTING belongs on that service's own page.
//
// ★ SETTINGS ONLY — NO LIVE HOLD. An engaged hold (a latch counting up, a window
// counting down) is shown, with its Release / Cancel, on the device page's
// Active Timers card and nowhere else. This used to draw a second copy of those
// rows, which needed the timer lists and their subscription passed in; a
// settings card needs neither.
//
// Shown only when something drives the service (a curve, or a routine that
// reaches it — "turn IT off" under a watch it fires included), or when it is
// already set: with nothing to suppress, an override can never take effect.
//
// Two rows:
//
//   • what a manual change DOES (the mode): off, an indefinite latch until they
//     switch it back, or a timed window. Off unless chosen — there is no
//     house-wide default to inherit (it was removed: it sat on System Settings's
//     Advanced card, took minutes only, and was 0 on every install).
//   • the hold indicator — another on/off service switched on for as long as
//     the hold lasts (a night light, say), so the pause is visible in the room.
//     Shown only when the mode actually engages a hold, gated on the
//     server-projected override_engages_hold.
//
// Writes are NOT optimistic: `service` is read live out of App's `devices`, and
// the DEVICE_UPDATED broadcast (followed by App's authoritative re-read of the
// device) is what moves it — so the rows show what the server actually holds,
// and a refused save simply leaves them as they were.
// ============================================================================

import { useState } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { compareLabels } from '../utils/labels.js';
import BottomSheet  from '../parts/bottomSheet.jsx';
import CollapseCard from '../parts/collapseCard.jsx';
import HelpButton, { HelpBody, HelpItem } from '../parts/helpBody.jsx';
import { ServiceOptionIcon } from '../parts/deviceComponents.jsx';
import { ForwardIcon, serviceImageKey } from '../utils/Icons.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { useLabel } from '../context/LabelContext.jsx';
import { useUser }  from '../context/UserContext.js';
import { useFeature } from '../hooks/useFeature.js';

// User-override presets carried on user_override_seconds. null (never set) and
// 0 = off, -1 = toggle (indefinite latch), > 0 = timer window seconds.
const OVERRIDE_PRESETS = [
    { value: 0,    key: 'detail.override_off' },
    { value: -1,   key: 'detail.override_toggle' },
    { value: 300,  key: 'detail.override_5min' },
    { value: 900,  key: 'detail.override_15min' },
    { value: 1800, key: 'detail.override_30min' },
    { value: 3600, key: 'detail.override_1hr' },
    { value: 7200, key: 'detail.override_2hr' },
];

// `member` — on a kit's page, the member this card is about, named beside the
// title (design/Kit_Types_Design.md §11); absent on a service's own page.
export default function OverrideSection({ service, driven, device_cid, devices, send, member = null }) {
    const { t }       = useT();
    const { user }    = useUser();
    const { fromCid } = useLabel();
    const [modeSheetOpen,      setModeSheetOpen]      = useState(false);
    const [indicatorSheetOpen, setIndicatorSheetOpen] = useState(false);

    const onOffCid = service?.on_off_cluster_cid ?? null;

    // No re-read needed afterwards: the broadcast moves `devices`, and with it
    // the server's own consequences (a mode change moves override_engages_hold,
    // which decides whether the indicator row exists at all).
    function update(patch) {
        send(COMMANDS.DEVICE_UPDATE, { device_cid, endpoint_cid: service?.endpoint_cid, ...patch })
            .catch(() => { /* broadcast never lands; the rows keep what the server holds */ });
    }

    // ---- Display values -----------------------------------------------------
    // NULL is a service nobody has set, which is Off — read as 0 so the picker
    // marks Off rather than nothing.
    const overrideSecs  = service?.user_override_seconds ?? 0;
    // A value outside the presets (set before they changed) still reads.
    const presetLabel = (secs) => {
        const p = OVERRIDE_PRESETS.find(x => x.value === secs);
        return p ? t(p.key) : t('detail.override_minutes', { n: Math.round(secs / 60) });
    };
    const overrideLabel = presetLabel(overrideSecs);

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
                    label: fromCid(s.on_off_cluster_cid).qualified,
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

    // Only an on/off service can be overridden, and configuring it is a
    // DEVICE_UPDATE (admin). Releasing a hold is not, which is why the live hold
    // lives on Active Timers — shown to anyone, whatever this card decides.
    const canConfigure = canRun(user, COMMANDS.DEVICE_UPDATE);

    // Type-level gate (endpoint_type_dict.is_overridable, migration 2032). An
    // override protects a durable state a person chose; a speaker has none — its
    // "on" is transient and ends by itself — so offering the setting there would
    // be offering something the server refuses to honour.
    //
    // ⚠ `!== false`, not truthiness: an older server that ships no such field
    // must keep showing the rows rather than silently losing them everywhere. The
    // enforcement is server-side either way.
    const typeAllows = service?.is_overridable !== false;

    // Offered only where there is something to override — `driven`: a curve, or
    // a routine reaching this service (the page's Controls lens, the same
    // question DeviceService._serviceHasRoutineTarget asks before arming). With
    // nothing driving it the setting cannot take effect. The feature switch
    // hides it likewise. Either way a service already CONFIGURED keeps its rows:
    // removing the last routine must not hide a live setting along with the only
    // way to turn it off.
    // ⚠ The MODE alone says configured. An indicator outlives a mode set back to
    // Off and is inert there (its row is hidden), so counting it kept a card on
    // services with nothing to override.
    const featureOn  = useFeature('user_override');
    const configured = overrideSecs !== 0;
    const offered    = configured || (featureOn && !!driven);

    if (!onOffCid || !canConfigure || !typeAllows || !offered) return null;

    return (
        <CollapseCard
            title={t('detail.user_override')}
            summary={member} summaryOpen
            defaultExpanded={true}
            persistKey="svc-override"
            help={
                <HelpButton title={t('detail.user_override')}>
                    <HelpBody>
                        <HelpItem term={t('behaviors.override_when_manual')} desc={t('help.settings.override')} />
                        <HelpItem term={t('detail.hold_indicator')}         desc={t('help.settings.indicator')} />
                    </HelpBody>
                </HelpButton>
            }
        >
            {/* What a manual change does. The card carries the name, so the row
                is the question it answers. */}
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
                <>
                <div className="drawer-divider" />
                <div className="drawer-item drawer-item--spread" onClick={() => setIndicatorSheetOpen(true)}>
                    <span className="dim shrink-0">{t('detail.hold_indicator')}</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)', minWidth: 0, flex: 1, justifyContent: 'flex-end' }}>
                        <span className="font-md" style={{ textAlign: 'right', wordBreak: 'break-word', minWidth: 0 }}>{indicatorLabel}</span>
                        <span style={{ flexShrink: 0, display: 'inline-flex' }}><ForwardIcon /></span>
                    </span>
                </div>
                </>
            )}

            <BottomSheet
                open={modeSheetOpen}
                title={t('behaviors.override_when_manual')}
                options={OVERRIDE_PRESETS.map(p => ({ value: p.value, label: t(p.key) }))}
                value={overrideSecs}
                onSelect={v => {
                    setModeSheetOpen(false);
                    if (v !== overrideSecs) update({ user_override_seconds: v });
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
        </CollapseCard>
    );
}
