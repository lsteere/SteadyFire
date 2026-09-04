// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _behaviorsSection.jsx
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
// Props:
//   device                — the device POJO
//   watches/routines/groups/modes — App's live behavior state (modes run
//                           routines like any other invoker, so a control they
//                           drive is only counted when they are passed)
//   onOpenServiceBehaviors — (service) → push the service's behaviors pane
// ============================================================================

import { useState } from 'react';
import { subjectBehaviorCounts } from '../utils/behavior.js';
import { serviceLabel } from '../utils/labels.js';
import CollapseCard from './collapseCard.jsx';
import { ChevyRightIcon, WatchIcon, ScheduleDoIcon, CurveIcon, ActionIcon, ICON_SIZE } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

// The lens counts as icon + amber pill, each icon naming the KIND of thing
// counted: WatchIcon = "when this changes" sources, then the three ways
// something CONTROLS it — ScheduleDoIcon = what a Do schedule drives, CurveIcon
// = the time-curves it follows, ActionIcon = the rest. The control counts are
// RUNS, not routines, so one parameterized routine run at two values reads 2
// here exactly as it lists as two rows in the lens (subjectBehaviorCounts). A
// category is shown only when non-zero; all zero renders nothing. Icons carry a
// title tooltip in lieu of a text label.
function CountPills({ watches, schedules, curves, routines, t }) {
    if (!watches && !schedules && !curves && !routines) return null;
    const pill = (icon, count, key) => count > 0 && (
        <span className="row-inline gap-xs" title={t(key)}>
            {icon}<span className="dim">=</span><span className="count-badge">{count}</span>
        </span>
    );
    return (
        <span className="row-inline gap-md shrink-0">
            {pill(<WatchIcon    size={ICON_SIZE} />, watches,   'behaviors.count_watches')}
            {pill(<ScheduleDoIcon size={ICON_SIZE} />, schedules, 'behaviors.count_schedules')}
            {pill(<CurveIcon    size={ICON_SIZE} />, curves,    'behaviors.count_curves')}
            {pill(<ActionIcon   size={ICON_SIZE} />, routines,  'behaviors.count_routines')}
        </span>
    );
}

export default function BehaviorsSection({ device, watches = [], routines = [], groups = [], modes = [], onOpenServiceBehaviors, onOpenGroupBehaviors, isGroup = false, ep_filter = null }) {
    const { t } = useT();
    const [open, setOpen] = useState(false);

    // A GROUP is itself the atomic subject — one launcher straight into the
    // group's two lenses (the same pageServiceBehaviors, group-shaped).
    if (isGroup) {
        const counts = subjectBehaviorCounts({ cluster_group_cid: device?.device_cid }, { watches, routines, groups, modes });
        return (
            <div className="card">
                <div className="row pointer"
                     onClick={() => onOpenGroupBehaviors?.(device)}>
                    <span className="font-lg dim grow">{t('behaviors.section_title')}</span>
                    <CountPills {...counts} t={t} />
                    <ChevyRightIcon />
                </div>
            </div>
        );
    }
    // On a scoped service page (ep_filter set) only that one service's behaviors
    // are relevant; otherwise list all of the device's services.
    const services   = (device?.services || [])
        .filter(svc => svc.endpoint_type_name)
        .filter(svc => !ep_filter || svc.endpoint_cid === ep_filter);

    // Per-service lens counts, and a device-level summary computed over ALL the
    // device's endpoints at once (so a watch/routine touching two services counts
    // once in the summary, not twice).
    const svcCounts = (svc) => subjectBehaviorCounts(
        { endpoint_cid: svc.endpoint_cid, level_curve_cid: svc.level_curve_cid },
        { watches, routines, groups, modes });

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
                    <CountPills {...svcCounts(svc)} t={t} />
                    <ChevyRightIcon />
                </div>
            </div>
        );
    }

    const summaryCounts = subjectBehaviorCounts(
        { endpoint_cids:      services.map(s => s.endpoint_cid),
          level_curve_cids:   services.map(s => s.level_curve_cid) },
        { watches, routines, groups, modes });

    return (
        <CollapseCard
            title={t('behaviors.section_title')}
            summary={<CountPills {...summaryCounts} t={t} />}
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
                    <CountPills {...svcCounts(svc)} t={t} />
                    <ChevyRightIcon />
                </button>
            ))}
        </CollapseCard>
    );
}
