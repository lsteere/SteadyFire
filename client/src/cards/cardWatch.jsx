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
import { isEnabled } from '../../../shared/Utils.js';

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

    // The copy is made where the watch lives. Re-stating the create payload here
    // cost this card its event sources once (a source that states no conditions
    // is refused outright) and, before that, widened them — and it dropped each
    // source's own switch, so a held source came back on in the copy.
    async function duplicate() {
        const { watch: created } = await send(COMMANDS.WATCH_DUPLICATE, {
            watch_cid: watch.watch_cid,
            name:      t('common.copy_of', { name: watch.name }),
        });
        onDuplicate?.({ ...created, _key: `dup-${created.watch_cid}` });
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
                    {/* An EACH watch is a list of When → Run pairs, so it is
                        counted in pairs — its source and routine counts would
                        read like a condition watch's and hide the difference. */}
                    {isSchedule
                        ? `(${t('watch.routine_count', { count: autoCount })})`
                        : watch.source_logic === 'each'
                            ? `(${t('watch.when_count', { count: srcCount })})`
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
