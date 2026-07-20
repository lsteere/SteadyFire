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
//   watches/routines/groups — App's live behavior state
//   onOpenServiceBehaviors — (service) → push the service's behaviors pane
// ============================================================================

import { useState } from 'react';
import { serviceLabel, subjectBehaviorCounts } from '../utils/helpers.js';
import CollapseCard from './_collapseCard.jsx';
import { ChevyRightIcon, WatchIcon, ActionIcon, ICON_SIZE } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

// The two lens counts as icon + amber pill: WatchIcon (watch) = "when this
// changes" sources, ActionIcon (routine) = routines that control it. A category
// is shown only when non-zero; both zero renders nothing. Icons carry a title
// tooltip in lieu of a text label.
function CountPills({ watches, routines, t }) {
    if (!watches && !routines) return null;
    return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-10)', flexShrink: 0 }}>
            {watches > 0 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-4)' }} title={t('behaviors.count_watches')}>
                    <WatchIcon size={ICON_SIZE} /><span className="dim">=</span><span className="count-badge">{watches}</span>
                </span>
            )}
            {routines > 0 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-4)' }} title={t('behaviors.count_routines')}>
                    <ActionIcon size={ICON_SIZE} /><span className="dim">=</span><span className="count-badge">{routines}</span>
                </span>
            )}
        </span>
    );
}

export default function BehaviorsSection({ device, watches = [], routines = [], groups = [], onOpenServiceBehaviors, onOpenGroupBehaviors, isGroup = false, ep_filter = null }) {
    const { t } = useT();
    const [open, setOpen] = useState(false);

    // A GROUP is itself the atomic subject — one launcher straight into the
    // group's two lenses (the same pageServiceBehaviors, group-shaped).
    if (isGroup) {
        const counts = subjectBehaviorCounts({ cluster_group_cid: device?.device_cid }, { watches, routines, groups });
        return (
            <div className="card">
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', cursor: 'pointer' }}
                     onClick={() => onOpenGroupBehaviors?.(device)}>
                    <span className="font-lg dim" style={{ flex: 1, minWidth: 0 }}>{t('behaviors.section_title')}</span>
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
    const svcCounts = (svc) => subjectBehaviorCounts({ endpoint_cid: svc.endpoint_cid }, { watches, routines, groups });

    if (services.length === 0) return null;

    // Single-service device: the expand-to-one-row step is pure redundancy, so
    // the Behaviors card is a direct launcher straight into that service's two
    // lenses (no collapse, no intermediate list).
    if (services.length === 1) {
        const svc = services[0];
        return (
            <div className="card">
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', cursor: 'pointer' }}
                     onClick={() => onOpenServiceBehaviors(svc)}>
                    <span className="font-lg dim" style={{ flex: 1, minWidth: 0 }}>{t('behaviors.section_title')}</span>
                    <CountPills {...svcCounts(svc)} t={t} />
                    <ChevyRightIcon />
                </div>
            </div>
        );
    }

    const summaryCounts = subjectBehaviorCounts(
        { endpoint_cids: services.map(s => s.endpoint_cid) },
        { watches, routines, groups });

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
                    style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', width: '100%', textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer' }}
                    onClick={() => onOpenServiceBehaviors(svc)}
                >
                    <span className="font-md" style={{ flex: 1, minWidth: 0 }}>{serviceLabel(svc)}</span>
                    <CountPills {...svcCounts(svc)} t={t} />
                    <ChevyRightIcon />
                </button>
            ))}
        </CollapseCard>
    );
}
