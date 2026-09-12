// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardWatch.jsx
// ============================================================================
// Watch summary card for the watches list. Tapping it opens the full-screen
// editor (pageWatchEdit.jsx) via onOpenEdit; the card itself only renders the
// summary plus the enable / duplicate affordances. All editing logic lives in
// pageWatchEdit.jsx so the device/group page reuses the exact same editor.
//
// (User-facing term is "Watch"; the code/DB term remains "watch".)
//
// Props:
//   watch      — watch summary (watch_cid, name, enabled, sources, …)
//   send         — server comms function
//   onOpenEdit() — open the editor page for this watch
//   onDelete(cid)        — request delete in the parent
//   onUpdate(watch)    — patch the watch in the parent list (enable toggle)
//   onDuplicate(watch) — append a duplicated watch to the parent list
//   viaGroup   — group name shown as a dim "via <group>" line when this watch is
//                inherited from a group the device belongs to.
//   onNavigate — when set the card is a navigation row (group page → member
//                device): tap navigates instead of opening the editor; swipe-
//                delete and the card menu are disabled since the watch is owned
//                by the device.
//   showMenu   — show the card hamburger menu (default true; false on the
//                embedded device/group page where the editor owns these actions).
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { GroupIcon, ChevyRightIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useUser }      from '../context/UserContext.js';
import { formatDateTime } from '../utils/display.js';
import { watchFireMode } from '../utils/behavior.js';
import { useSeverity } from '../context/SeverityContext.jsx';
import EditableCard from '../parts/editableCard.jsx';
import ReasonLine   from '../parts/reasonLine.jsx';
import { useT } from '../context/I18nContext.jsx';
import { enabledFlag, isEnabled } from '../../../shared/Utils.js';

// Human-readable countdown to a hold watch's next fire time.
function formatHoldCountdown(fireMs, t) {
    const ms = fireMs - Date.now();
    if (ms <= 0) return t('home.firing');
    const s = Math.ceil(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const time = h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${sec}s` : `${sec}s`;
    return t('watch.counting_down', { time });
}

export default function CardWatch({ watch, send, onOpenEdit, viaGroup = null, onNavigate = null, showMenu = true, devices = null, routines = null, onDelete, onUpdate, onDuplicate }) {
    const { settings } = useUser();
    const { t } = useT();
    const severity = useSeverity();
    const isNew = !watch.watch_cid;

    // ── Card actions ─────────────────────────────────────────────────────────
    async function handleToggle() {
        const result = await send(COMMANDS.WATCH_TOGGLE, { watch_cid: watch.watch_cid }).catch(() => null);
        if (result) onUpdate({ ...watch, enabled: result.enabled });
    }

    async function duplicate() {
        const { watch: full } = await send(COMMANDS.WATCH_GET, { watch_cid: watch.watch_cid });
        // Carry each source's full per-source shape — fire_mode, hold/schedule
        // fields, and its own run-list (run → actions) — so the copy behaves
        // identically (Do rows and all).
        const sources = (full.sources || []).map(s => ({
            target_cid:                 s.target_cid,
            target_type:                s.target_type ?? 'cluster',
            internal_value:             s.internal_value,
            // An event source's conditions travel WITH it. Without them the
            // copy would be created stating no conditions — and the server
            // refuses that outright, so the duplicate would silently lose its
            // event sources (it used to widen them, which was worse).
            fields:                     s.target_type === 'event' ? (s.fields ?? []) : undefined,
            comparison_operator:        s.comparison_operator ?? 'eq',
            threshold_value:            s.threshold_value ?? null,
            fire_mode:                  s.fire_mode ?? 'change',
            hold_duration_seconds:      s.hold_duration_seconds ?? null,
            recurring_interval_minutes: s.recurring_interval_minutes ?? null,
            max_repeats:                s.max_repeats ?? null,
            time_spec:                  s.time_spec ?? null,
            actions: (s.run || []).map(r => ({ kind: r.kind, id: r.action_cid })),
        }));
        // The routines, as one ordered watch-default action list.
        const actions = [
            ...(full.routines || []).map(r => ({ order: r.execution_order ?? 0, kind: 'routine', id: r.routine_cid })),
        ].sort((x, y) => x.order - y.order).map(({ kind, id }) => ({ kind, id }));

        const result = await send(COMMANDS.WATCH_CREATE, {
            name:         t('common.copy_of', { name: full.name }),
            description:  full.description ?? null,
            source_logic: full.source_logic ?? 'or',
            // Carries each modifier's switch across, like the sources above — a
            // duplicate should be the same watch, including which parts of it
            // the user had parked.
            mode_cids:    (full.mode_modifier || []).map(m => ({ cid: m.mode_cid, enabled: enabledFlag(m.enabled) })),
            actions,
            sources,
            schedule_allow_cids: (full.schedule_allow_modifier || []).map(a => ({ cid: a.schedule_allow_cid, enabled: enabledFlag(a.enabled) })),
        });
        if (onDuplicate) {
            onDuplicate({
                watch_cid:   result.watch_cid,
                _key:          `dup-${result.watch_cid}`,
                name:          t('common.copy_of', { name: full.name }),
                description:   full.description ?? null,
                source_logic:  full.source_logic ?? 'or',
                enabled:       1,
                is_dangling:   0,
                sources:       full.sources || [],
                mode_modifier: full.mode_modifier || null,
                routine_count: (full.routines || []).length,
            });
        }
    }

    // ── Live hold countdown (active_holds comes from WATCH_GET_ALL) ──────────
    const activeHolds = watch.active_holds || [];
    const [, setCountdownTick] = useState(0);
    useEffect(() => {
        if (activeHolds.length === 0) return;
        const id = setInterval(() => setCountdownTick(t => t + 1), 1000);
        return () => clearInterval(id);
    }, [activeHolds.length]);
    const soonestFireMs = activeHolds.length
        ? Math.min(...activeHolds.map(h => new Date(h.fire_at).getTime()))
        : null;

    // ── Render ────────────────────────────────────────────────────────────────
    const srcCount   = watch.sources?.length ?? 0;
    const autoCount  = watch.routine_count ?? (watch.routines || []).length;
    const isSchedule = watchFireMode(watch) === 'schedule_do';

    // The armed next fire of a schedule watch, honoring the user's date/time
    // format + timezone (e.g. "Today, 8:26 PM").
    const nextFire = isSchedule && watch.next_fire_at
        ? formatDateTime(watch.next_fire_at, settings)
        : null;

    // Plain-language reason when this watch is broken (does nothing / dangling
    // device). The IssueCard wrapper tints the card from the same resolution;
    // this surfaces WHY inline. Suppressed for unsaved drafts still being built.
    // The reason line takes its tone from the LEVEL, so an inert watch on an
    // unimportant device doesn't read as loudly as a dangling critical one.
    const { reasonKey, reasonVars } = isNew
        ? { reasonKey: null, reasonVars: {} }
        : severity.forRecord(watch, devices, routines);

    return (
        <EditableCard
            saved={!!watch.watch_cid}
            enabled={isEnabled(watch.enabled)}
            name={watch.name || (isNew ? t('watch.new') : t('common.unnamed_paren'))}
            onOpen={() => {
                if (onNavigate) { onNavigate(); return; }
                if (!isNew) onOpenEdit();
            }}
            onDelete={() => onDelete(watch.watch_cid)}
            onToggle={handleToggle}
            onDuplicate={duplicate}
            duplicateTitle={t('watch.duplicate_title')}
            duplicateBody={t('watch.duplicate_body', { name: watch.name })}
            showMenu={showMenu && !onNavigate}
            swipe={!onNavigate}
            rightActions={onNavigate && (
                <span className="dim" style={{ display: 'flex', alignSelf: 'center', cursor: 'pointer' }}
                      onClick={onNavigate}><ChevyRightIcon /></span>
            )}
        >
            {!isNew && (
                <div className="font-sm dim">
                    {isSchedule
                        ? `(${t('watch.routine_count', { count: autoCount })})`
                        : `(${t('watch.source_count', { count: srcCount })}) (${t('watch.routine_count', { count: autoCount })})`}
                </div>
            )}
            <ReasonLine reasonKey={reasonKey} reasonVars={reasonVars} />
            {viaGroup && (
                <div className="font-sm dim row gap-xs">
                    <GroupIcon size={ICON_SIZE_SM} /> {t('watch.via', { group: viaGroup })}
                </div>
            )}
            {soonestFireMs && (
                <div className="font-sm text-accent">{formatHoldCountdown(soonestFireMs, t)}</div>
            )}
            {nextFire && (
                <div className="font-sm text-accent">{t('watch.next', { time: nextFire })}</div>
            )}
            {watch.description && (
                <div className="item-desc"><span className="font-sm dim">{watch.description}</span></div>
            )}
        </EditableCard>
    );
}
