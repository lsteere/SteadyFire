// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardBehaviors.jsx
// ============================================================================
// Device-page "Behaviors" section (SLICE 2C). The device is just a container;
// the SERVICE is the atomic subject of all behaviors (decision #10), so this
// section lists the device's services and taps through to each service's two
// lenses (pageServiceBehaviors) rather than stacking every lens inline
// (decision #11, tap-to-open). A single-service device reads as one row.
//
// Each row shows a count of the behaviors touching that service in either
// direction — watches where it is a SOURCE ("when it changes") plus watches
// whose routines act on it ("control"). Tapping opens its behaviors pane.
//
// A group is itself the atomic subject (its sources are group-shaped): pass
// isGroup + onOpenGroupBehaviors to render a single launcher into the same
// two-lens page. Otherwise this lists a real device's services.
//
// Behavior data (watches / routines / groups) comes from App's live state as
// props, so a watch or routine created in the editor reflects here immediately
// (App keeps that state fresh via upsertWatch/upsertRoutine and its own
// timer-event refresh) — no local loading or reload-on-return needed.
//
// ⚠ ONE THING IS FETCHED: what else POINTS AT these services (an override
// indicator, a safety interlock — the cid registry read backwards). It is a
// reverse index deliberately not projected onto the device POJO, so the counts
// cannot come from props; the pane already reads it per service and the card
// had no way to. One call covers every service on the page — see
// referencesTo — and it is re-read on every activation, because assigning an
// indicator happens on the OTHER service's page.
//
// Props:
//   device                — the device POJO
//   send / active         — for the used-by read; `active` is renderPage's
//                           pane-active flag, so returning re-reads it
//   watches/routines/groups/modes — App's live behavior state (modes run
//                           routines like any other invoker, so a control they
//                           drive is only counted when they are passed)
//   onOpenServiceBehaviors — (service) → push the service's behaviors pane
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { subjectBehaviorCounts, serviceReadCids } from '../utils/behavior.js';
import { serviceLabel } from '../utils/labels.js';
import CollapseCard from '../parts/cardCollapse.jsx';
import { ChevyRightIcon, WatchIcon, ScheduleDoIcon, CurveIcon, ActionIcon, HandIcon, LockIcon, usedByIcon, ICON_SIZE } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

// The lens counts as icon + corner count pip, each icon naming the KIND of thing
// counted: WatchIcon = "when this changes" sources, then the three ways
// something CONTROLS it — ScheduleDoIcon = what a Do schedule drives, CurveIcon
// = the time-curves it follows, ActionIcon = the rest. The control counts are
// RUNS, not routines, so one parameterized routine run at two values reads 2
// here exactly as it lists as two rows in the lens (subjectBehaviorCounts). A
// category is shown only when non-zero; all zero renders nothing. Icons carry a
// title tooltip in lieu of a text label.
//
// ★ AND ONE PILL PER USED-BY KIND, drawn last and driven by whatever the server
// sent rather than by a list written here: an override indicator, a safety
// interlock, and whatever the cid registry declares next. Those rows are on the
// lens already, bright and counted, so a kind this card had never heard of
// showing as a bare number the user can tap through to beats the alternative
// this card was doing — saying nothing at all. Its glyph is the lens's own
// (usedByIcon), so the count and the row it opens onto wear one picture.
//
// ★ AND A BARE HAND, FIRST, WHEN A MANUAL CHANGE WOULD HOLD THIS SERVICE —
// override_engages_hold, which the server resolves from this service's own
// setting and gates on the service being able to hold at all. No count: it is a yes/no
// setting, not a tally. It is the same glyph as the override-indicator pill on
// purpose — both ends of one hold — and the count is what tells them apart.
//
// ★ AND A BARE LOCK, NEXT, WHEN A SAFETY INTERLOCK GUARDS THIS SERVICE
// (has_interlock). Same reasoning: a yes/no, and the same glyph as the
// interlock_target pill a sensor shows, because it is the other end of one rule.
function CountPills({ counts, held = false, interlocked = false, t }) {
    const { watches, schedules, curves, routines, used_by = {} } = counts || {};
    const used = Object.entries(used_by).filter(([, n]) => n > 0).sort();
    if (!held && !interlocked && !watches && !schedules && !curves && !routines && used.length === 0) return null;
    const pill = (icon, count, key) => count > 0 && (
        // The count rides the icon as a corner pip — the same .status-pip disc
        // the System Monitor's subsystem icons wear — in the count pill's
        // colors, ringed in the card surface so it reads as a cutout.
        <span key={key} title={t(key)} style={{ position: 'relative', display: 'inline-flex' }}>
            {icon}
            <span
                className="status-pip"
                style={{ '--pip-bg': 'var(--count-badge-bg)', '--pip-ring': 'var(--card-bg, var(--surface))', color: 'var(--count-badge-ink)' }}
            >
                {count}
            </span>
        </span>
    );
    // WRAPS rather than holding one line: six kinds can be earned at once (four
    // lens counts plus an indicator and an interlock), and a fixed row of them
    // beside a service name is how a card runs off the right edge on a phone.
    return (
        <span className="row-inline gap-md wrap">
            {held && (
                <span className="row-inline" title={t('detail.user_override')}>
                    <HandIcon size={ICON_SIZE} />
                </span>
            )}
            {interlocked && (
                <span className="row-inline" title={t('behaviors.interlocks')}>
                    <LockIcon size={ICON_SIZE} />
                </span>
            )}
            {pill(<WatchIcon    size={ICON_SIZE} />, watches,   'behaviors.count_watches')}
            {pill(<ScheduleDoIcon size={ICON_SIZE} />, schedules, 'behaviors.count_schedules')}
            {pill(<CurveIcon    size={ICON_SIZE} />, curves,    'behaviors.count_curves')}
            {pill(<ActionIcon   size={ICON_SIZE} />, routines,  'behaviors.count_routines')}
            {used.map(([kind, count]) => {
                const Icon = usedByIcon(kind);
                return pill(<Icon size={ICON_SIZE} />, count, `behaviors.count_${kind}`);
            })}
        </span>
    );
}

export default function BehaviorsSection({ device, send, active, watches = [], routines = [], groups = [], modes = [], onOpenServiceBehaviors, onOpenGroupBehaviors, isGroup = false, ep_filter = null }) {
    const { t } = useT();
    const [open, setOpen] = useState(false);
    // What currently points AT these services, from the cid registry read
    // backwards — the relationships with no object of their own.
    const [usedBy, setUsedBy] = useState([]);

    // On a scoped service page (ep_filter set) only that one service's behaviors
    // are relevant; otherwise list all of the device's services. A group has no
    // services of its own to count; it is asked about as itself.
    const services = isGroup ? [] : (device?.services || [])
        .filter(svc => svc.endpoint_type_name)
        .filter(svc => !ep_filter || svc.endpoint_cid === ep_filter);

    // ONE call for every service listed, re-read on each activation: assigning
    // an override indicator or an interlock happens on the OTHER service's page,
    // so coming back here has to show it. The stale answer is kept while the
    // pane is away rather than blanked, so the counts don't flicker to nothing
    // on the way back.
    //
    // ★ The groups those services belong to are asked about too: a routine's If
    // can test a group, and that checks every member. subjectBehaviorCounts
    // folds a member group's rows into each member it covers.
    // `[device]` is the only device a kit's members are found on: a kit page
    // passes the kit itself (behavior.js serviceReadCids).
    const epCids   = services.flatMap(s => serviceReadCids(s, [device]));
    const askCids  = isGroup ? [device?.device_cid].filter(Boolean) : [...epCids,
        ...(groups || [])
            .filter(g => (g.members || []).some(m => epCids.some(ep => m.startsWith(ep + '.'))))
            .map(g => g.cluster_group_cid)];
    const epKey = askCids.join('\u0000');
    useEffect(() => {
        if (!epKey || !send || active === false) return;
        let cancelled = false;
        send(COMMANDS.DEVICE_GET_USED_BY, { endpoint_cid: epKey.split('\u0000') })
            .then(res => { if (!cancelled) setUsedBy(res.used_by || []); })
            .catch(() => { if (!cancelled) setUsedBy([]); });
        return () => { cancelled = true; };
    }, [epKey, active]); // eslint-disable-line react-hooks/exhaustive-deps

    // A GROUP is itself the atomic subject — one launcher straight into the
    // group's two lenses (the same pageServiceBehaviors, group-shaped).
    if (isGroup) {
        const counts = subjectBehaviorCounts({ cluster_group_cid: device?.device_cid }, { watches, routines, groups, modes, used_by: usedBy });
        return (
            <div className="card">
                <div className="row pointer"
                     onClick={() => onOpenGroupBehaviors?.(device)}>
                    <span className="font-lg dim grow">{t('behaviors.section_title')}</span>
                    <CountPills counts={counts} t={t} />
                    <ChevyRightIcon />
                </div>
            </div>
        );
    }

    // Per-service lens counts, and a device-level summary computed over ALL the
    // device's endpoints at once (so a watch/routine touching two services counts
    // once in the summary, not twice).
    const svcCounts = (svc) => subjectBehaviorCounts(
        { endpoint_cids: serviceReadCids(svc, [device]), level_curve_cid: svc.level_curve_cid },
        { watches, routines, groups, modes, used_by: usedBy });

    if (services.length === 0) return null;

    // Single-service device: the expand-to-one-row step is pure redundancy, so
    // the Behaviors card is a direct launcher straight into that service's two
    // lenses (no collapse, no intermediate list).
    if (services.length === 1) {
        const svc = services[0];
        return (
            <div className="card">
                <div className="row pointer"
                     onClick={() => onOpenServiceBehaviors(svc)}>
                    <span className="font-lg dim grow">{t('behaviors.section_title')}</span>
                    <CountPills counts={svcCounts(svc)} held={svc.override_engages_hold === true} interlocked={svc.has_interlock === true} t={t} />
                    <ChevyRightIcon />
                </div>
            </div>
        );
    }

    const summaryCounts = subjectBehaviorCounts(
        { endpoint_cids:      epCids,
          level_curve_cids:   services.map(s => s.level_curve_cid) },
        { watches, routines, groups, modes, used_by: usedBy });

    return (
        <CollapseCard
            title={t('behaviors.section_title')}
            summary={<CountPills counts={summaryCounts}
                                 held={services.some(s => s.override_engages_hold === true)}
                                 interlocked={services.some(s => s.has_interlock === true)} t={t} />}
            expanded={open}
            onToggle={() => setOpen(o => !o)}
        >
            {services.map(svc => (
                <button
                    key={svc.endpoint_cid}
                    className="drawer-item"
                    onClick={() => onOpenServiceBehaviors(svc)}
                >
                    <span className="font-md grow">{serviceLabel(svc)}</span>
                    <CountPills counts={svcCounts(svc)} held={svc.override_engages_hold === true} interlocked={svc.has_interlock === true} t={t} />
                    <ChevyRightIcon />
                </button>
            ))}
        </CollapseCard>
    );
}
