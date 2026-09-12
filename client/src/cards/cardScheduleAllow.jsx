// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardScheduleAllow.jsx
// ============================================================================
// Schedule summary card for the schedules list. Tapping it opens the full-screen
// editor (pageScheduleAllowEdit.jsx) via onOpenEdit; the card itself only renders the
// summary plus the duplicate affordance.
//
// Built on <EditableCard> (same as cardRoutine), which owns swipe-to-delete +
// card menu + duplicate-confirm modal. A schedule has no enable/disable state
// and nothing to "run", so onToggle / a Run button are intentionally omitted.
//
// Props:
//   schedule     — schedule summary (schedule_allow_cid, name, description, segments)
//   send         — server comms function
//   onOpenEdit(schedule)  — open the editor page for this schedule
//   onDelete(cid)         — request delete confirm in the parent
//   onDuplicate(schedule) — append a duplicated schedule to the parent list
//   showMenu     — show the counts + card menu (false on embedded surfaces)
//   swipe        — allow swipe-to-delete (default true)

import { COMMANDS } from '../../../shared/Shared.js';
import EditableCard from '../parts/editableCard.jsx';
import { useT } from '../context/I18nContext.jsx';
import { enabledFlag, isEnabled } from '../../../shared/Utils.js';

function summarize(schedule, t) {
    // Held segments are left out of the counts: the card says what the schedule
    // does, and a held one does nothing. A schedule with every row held
    // therefore reads "no times", which is exactly what it now matches.
    const segs = (schedule.segments || []).filter(s => isEnabled(s.enabled));
    const weekly  = segs.filter(s => s.recurrence?.type === 'weekly').length;
    const special = segs.filter(s => s.recurrence?.type && s.recurrence.type !== 'weekly').length;
    const parts = [];
    if (weekly)  parts.push(t('schedule.time_frames', { count: weekly }));
    if (special) parts.push(t('schedule.special_dates', { count: special }));
    return parts.join(' · ') || t('schedule.no_times');
}

export default function CardScheduleAllow({ schedule, send, onOpenEdit, onDelete, onDuplicate, showMenu = true, swipe = true }) {
    const { t } = useT();

    async function duplicate() {
        const { schedule_allow: full } = await send(COMMANDS.SCHEDULE_ALLOW_GET, { schedule_allow_cid: schedule.schedule_allow_cid });
        // Carries each segment's switch across — a duplicate should be the same
        // schedule, including which of its times the user had held.
        const segments = (full.segments || []).map(s => ({
            recurrence: s.recurrence,
            start_spec: s.start_spec ?? null,
            end_spec:   s.end_spec   ?? null,
            label:      s.label      ?? null,
            enabled:    enabledFlag(s.enabled),
        }));
        const { schedule_allow: created } = await send(COMMANDS.SCHEDULE_ALLOW_CREATE, {
            name:        t('common.copy_of', { name: full.name }),
            description: full.description ?? null,
            segments,
        });
        onDuplicate?.({ ...created, _local_key: `dup-${created.schedule_allow_cid}` });
    }

    return (
        <EditableCard
            saved={!!schedule.schedule_allow_cid}
            name={schedule.name}
            onOpen={() => { if (schedule.schedule_allow_cid) onOpenEdit(schedule); }}
            onDelete={() => onDelete(schedule.schedule_allow_cid)}
            onDuplicate={duplicate}
            duplicateTitle={t('schedule.duplicate_title')}
            duplicateBody={t('schedule.duplicate_body', { name: schedule.name })}
            showMenu={showMenu}
            swipe={swipe}
        >
            {showMenu && (
                <div className="font-sm dim">{summarize(schedule, t)}</div>
            )}
            {schedule.description && (
                <div className="item-desc">
                    <span className="font-sm dim">{schedule.description}</span>
                </div>
            )}
        </EditableCard>
    );
}
