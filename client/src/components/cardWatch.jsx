// ============================================================================
// cardWatch.jsx
// ============================================================================
// Watch summary card for the watches list. Tapping it opens the full-screen
// editor (pageWatchEdit.jsx) via onOpenEdit; the card itself only renders the
// summary plus the enable / duplicate affordances. All editing logic lives in
// pageWatchEdit.jsx so the device/group page reuses the exact same editor.
//
// (User-facing term is "Watch"; the code/DB term remains "trigger".)
//
// Props:
//   trigger      — watch summary (trigger_cid, name, enabled, sources, …)
//   send         — server comms function
//   onOpenEdit() — open the editor page for this watch
//   onDelete(cid)        — request delete in the parent
//   onUpdate(trigger)    — patch the watch in the parent list (enable toggle)
//   onDuplicate(trigger) — append a duplicated watch to the parent list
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
import { formatDateTime, watchFireMode, recordHealth, CARD_TAG_STYLE } from '../utils/helpers.js';
import EditableCard from './_editableCard.jsx';
import { useT } from '../context/I18nContext.jsx';

// Human-readable countdown to a hold watch's next fire time.
function formatHoldCountdown(fireMs, t) {
    const ms = fireMs - Date.now();
    if (ms <= 0) return t('home.firing');
    const s = Math.ceil(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const time = h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${sec}s` : `${sec}s`;
    return t('watch.counting_down', { time });
}

export default function CardWatch({ trigger, send, onOpenEdit, viaGroup = null, onNavigate = null, showMenu = true, tag = null, devices = null, routines = null, onDelete, onUpdate, onDuplicate }) {
    const { settings } = useUser();
    const { t } = useT();
    const isNew = !trigger.trigger_cid;

    // ── Card actions ─────────────────────────────────────────────────────────
    async function handleToggle() {
        const result = await send(COMMANDS.TRIGGER_TOGGLE, { trigger_cid: trigger.trigger_cid }).catch(() => null);
        if (result) onUpdate({ ...trigger, enabled: result.enabled });
    }

    async function duplicate() {
        const { trigger: full } = await send(COMMANDS.TRIGGER_GET, { trigger_cid: trigger.trigger_cid });
        // Carry each source's full per-source shape — fire_mode, hold/schedule
        // fields, and its own run-list (run → actions) — so the copy behaves
        // identically (program rows and all).
        const sources = (full.sources || []).map(s => ({
            target_cid:                 s.target_cid,
            target_type:                s.target_type ?? 'cluster',
            internal_value:             s.internal_value,
            comparison_operator:        s.comparison_operator ?? 'eq',
            threshold_value:            s.threshold_value ?? null,
            fire_mode:                  s.fire_mode ?? 'change',
            hold_duration_seconds:      s.hold_duration_seconds ?? null,
            recurring_interval_minutes: s.recurring_interval_minutes ?? null,
            max_repeats:                s.max_repeats ?? null,
            time_spec:                  s.time_spec ?? null,
            actions: (s.run || []).map(r => ({ kind: r.kind, id: r.action_cid })),
        }));
        // Merge routines + alerts into one ordered watch-default action list.
        const actions = [
            ...(full.routines || []).map(r => ({ order: r.execution_order ?? 0, kind: 'routine', id: r.routine_cid })),
            ...(full.alerts   || []).map(a => ({ order: a.execution_order ?? 0, kind: 'alert',   id: a.alert_id })),
        ].sort((x, y) => x.order - y.order).map(({ kind, id }) => ({ kind, id }));

        const result = await send(COMMANDS.TRIGGER_CREATE, {
            name:         t('common.copy_of', { name: full.name }),
            description:  full.description ?? null,
            source_logic: full.source_logic ?? 'or',
            mode_cids:    (full.mode_modifier || []).map(m => m.mode_cid),
            actions,
            sources,
            schedule_cids: full.schedule_cids ?? [],
        });
        if (onDuplicate) {
            onDuplicate({
                trigger_cid:   result.trigger_cid,
                _key:          `dup-${result.trigger_cid}`,
                name:          t('common.copy_of', { name: full.name }),
                description:   full.description ?? null,
                source_logic:  full.source_logic ?? 'or',
                enabled:       1,
                is_broken:     0,
                sources:       full.sources || [],
                mode_modifier: full.mode_modifier || null,
                routine_count: (full.routines || []).length + (full.alerts || []).length,
            });
        }
    }

    // ── Live hold countdown (active_holds comes from TRIGGER_GET_ALL) ──────────
    const activeHolds = trigger.active_holds || [];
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
    const srcCount   = trigger.sources?.length ?? 0;
    const autoCount  = trigger.routine_count ?? (trigger.routines || []).length;
    const isSchedule = watchFireMode(trigger) === 'schedule';

    // The armed next fire of a schedule trigger, honoring the user's date/time
    // format + timezone (e.g. "Today, 8:26 PM").
    const nextFire = isSchedule && trigger.next_fire_at
        ? formatDateTime(trigger.next_fire_at, settings)
        : null;

    // Plain-language reason when this watch is broken (does nothing / dangling
    // device). The IssueCard wrapper already tints the card by the same health;
    // this surfaces WHY inline. Suppressed for unsaved drafts still being built.
    const { reasonKey } = isNew ? { reasonKey: null } : recordHealth(trigger, devices, routines);

    return (
        <EditableCard
            saved={!!trigger.trigger_cid}
            enabled={trigger.enabled !== 0}
            broken={trigger.is_broken === 1}
            name={trigger.name || (isNew ? t('watch.new') : t('common.unnamed_paren'))}
            nameAccessories={tag ? <span style={CARD_TAG_STYLE}>{tag}</span> : null}
            onOpen={() => {
                if (onNavigate) { onNavigate(); return; }
                if (!isNew) onOpenEdit();
            }}
            onDelete={() => onDelete(trigger.trigger_cid)}
            onToggle={handleToggle}
            onDuplicate={duplicate}
            duplicateTitle={t('watch.duplicate_title')}
            duplicateBody={t('watch.duplicate_body', { name: trigger.name })}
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
            {reasonKey && (
                <div className="font-sm" style={{ color: 'var(--danger)' }}>{t(reasonKey)}</div>
            )}
            {viaGroup && (
                <div className="font-sm dim" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <GroupIcon size={ICON_SIZE_SM} /> {t('watch.via', { group: viaGroup })}
                </div>
            )}
            {soonestFireMs && (
                <div className="font-sm" style={{ color: 'var(--accent)' }}>{formatHoldCountdown(soonestFireMs, t)}</div>
            )}
            {nextFire && (
                <div className="font-sm" style={{ color: 'var(--accent)' }}>{t('watch.next', { time: nextFire })}</div>
            )}
            {trigger.description && (
                <div className="item-desc"><span className="font-sm dim">{trigger.description}</span></div>
            )}
        </EditableCard>
    );
}
