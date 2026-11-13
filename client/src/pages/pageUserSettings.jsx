// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageUserSettings.jsx
// ============================================================================
// Full-screen settings manager page.
// Each control calls updateSetting immediately on change — no Save button.
//
// Controls:
//   Theme                toggle  Dark / Light
//   System Monitor       select  Always / Only When Needed / Never  (Sheet)
//   Temperature          toggle  Celsius / Fahrenheit
//   Time Format          toggle  12h / 24h
//   Date Format          select  MDY / DMY / YMD  (Sheet)
//   Notification Prefs   per-event/channel delivery matrix (cardNotificationPrefs)
//
// Account identity, password, and Sign Out live on the separate Account
// page (pageAccount.jsx), not here — INCLUDING the email address, which is where
// notifications are sent and is no longer duplicated here (migration 2043).
// Developer Mode lives in Preferences below.
//
// Props:
//   open     — whether the page is visible
//   send     — WebSocket send function (notification email/prefs sub-cards)
//   onClose  — called when the page is dismissed

import { useState } from 'react';
import { useUser }     from '../context/UserContext.js';
import { userCan, CAP } from '../../../shared/Shared.js';
import Header          from '../parts/header.jsx';
import Sheet     from '../parts/sheet.jsx';
import { MONITOR_ON_HOME, MONITOR_ON_HOME_DEFAULT } from '../parts/monitorVisibility.js';
import CollapseCard    from '../parts/cardCollapse.jsx';
import NotificationPrefsCard    from '../cards/cardNotificationPrefs.jsx';
import { useT }        from '../context/I18nContext.jsx';
import { useOrganizer } from '../context/OrganizerContext.jsx';
import { useFeature }  from '../hooks/useFeature.js';
import HouseDatesSheet from '../parts/sheetHouseDates.jsx';
import { houseToday }  from '../utils/display.js';

export default function UserSettingsPage({ open, send, connected, onClose }) {

    const { user, settings, updateSetting } = useUser();
    const { t } = useT();
    const organizer = useOrganizer();
    const datesOn   = useFeature('dates');

    const [datePickerOpen,    setDatePickerOpen]    = useState(false);
    const [monitorPickerOpen, setMonitorPickerOpen] = useState(false);
    const [houseDatesOpen,    setHouseDatesOpen]    = useState(false);

    if (!open) return null;

    const DATE_FORMAT_OPTIONS = [
        { value: 'MDY', label: t('settings.date_mdy') },
        { value: 'DMY', label: t('settings.date_dmy') },
        { value: 'YMD', label: t('settings.date_ymd') },
    ];

    // Ordered most-visible to least, so the list reads as a dial rather than
    // unrelated words. The values come from the shared enum — the same one Home
    // reads and migration 2029 wrote — never typed here.
    const MONITOR_OPTIONS = [
        { value: MONITOR_ON_HOME.WHEN_NEEDED, label: t('settings.monitor_when_needed') },
        { value: MONITOR_ON_HOME.NEVER,       label: t('settings.monitor_never')       },
    ];

    const s = settings ?? {};
    // The row shows the CHOICE, not a checkmark, so the setting reads as an
    // answer to a question. Falls back to the shared default rather than a
    // literal — a settings page that shows a different default from the page it
    // governs is the one thing this row must never do.
    const monitorValue = s.system_monitor_on_home ?? MONITOR_ON_HOME_DEFAULT;
    const monitorLabel = MONITOR_OPTIONS.find(o => o.value === monitorValue)?.label ?? monitorValue;

    // Which house dates (special dates, holidays) this person sees on the
    // Organizer and Coming Up — design/Dates_Design.md D9. This row is the ONLY
    // way in (user, 2026-11-12). The Dates switch removes it only while nothing
    // is chosen: off removes adding, never reaching what is already there.
    const houseShown    = (organizer?.dateNotices?.notices ?? [])
        .filter(N_ => (organizer?.dateNotices?.house ?? []).some(H_ => H_.special_date_cid === N_.subject_cid)).length;
    const showHouseRow  = datesOn || houseShown > 0;

    return (
        <div className="drawer-container--fullscreen">
            <Header title={t('nav.settings')} onClose={onClose} />

            <main className="card-grid">

                {/* Account identity + security (email, password, sign out) now
                    live on their own page — see pageAccount.jsx. */}

                {/* ── Preferences ──────────────────────────────────────── */}
                <CollapseCard title={t('settings.preferences')} persistKey="settings-preferences" defaultExpanded>
                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.theme')}</span>
                        <span className="row">
                            <span className="dim font-sm">{t('settings.dark')}</span>
                            <span className="toggle-switch">
                                <input
                                    type="checkbox"
                                    checked={s.theme === 'light'}
                                    onChange={e => updateSetting('theme', e.target.checked ? 'light' : 'dark')}
                                />
                                <span className="toggle-slider" />
                            </span>
                            <span className="dim font-sm">{t('settings.light')}</span>
                        </span>
                    </label>

                    <div className="drawer-divider" />

                    {/* The monitor always lives on its own page; this puts a
                        copy on Home, behind the page's own gate.

                        Three-way rather than a switch: "Only When Needed" shows
                        just the cards that are surfacing something, which is a
                        different answer from both on and off and could not be
                        said with a toggle. */}
                    <div className="drawer-item drawer-item--spread" onClick={() => setMonitorPickerOpen(true)}>
                        <span>{t('settings.subsystem_monitor')}</span>
                        <span className="row gap-sm">
                            <span className="dim font-sm">{monitorLabel}</span>
                            <span className="dim">›</span>
                        </span>
                    </div>

                    <div className="drawer-divider" />

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.quick_note_fab')}</span>
                        <span className="toggle-switch">
                            <input
                                type="checkbox"
                                checked={s.show_quick_note_fab === 1}
                                onChange={e => updateSetting('show_quick_note_fab', e.target.checked ? 1 : 0)}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>

                    <div className="drawer-divider" />

                    {/* ⚠ `!== 0`, not `=== 1`: the bar is on by default and an
                        account older than the setting has no key at all, so
                        checking for a stored 1 would show this switch OFF while
                        the bar was plainly on screen. The read matches
                        barNav.jsx's. */}
                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.nav_bar')}</span>
                        <span className="toggle-switch">
                            <input
                                type="checkbox"
                                checked={s.show_nav_bar !== 0}
                                onChange={e => updateSetting('show_nav_bar', e.target.checked ? 1 : 0)}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>

                    <div className="drawer-divider" />

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.temperature')}</span>
                        <span className="row">
                            <span className="dim font-sm">°C</span>
                            <span className="toggle-switch">
                                <input
                                    type="checkbox"
                                    checked={s.temperature === 'F'}
                                    onChange={e => updateSetting('temperature', e.target.checked ? 'F' : 'C')}
                                />
                                <span className="toggle-slider" />
                            </span>
                            <span className="dim font-sm">°F</span>
                        </span>
                    </label>

                    <div className="drawer-divider" />

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.time_format')}</span>
                        <span className="row">
                            <span className="dim font-sm">12h</span>
                            <span className="toggle-switch">
                                <input
                                    type="checkbox"
                                    checked={s.time_format === '24h'}
                                    onChange={e => updateSetting('time_format', e.target.checked ? '24h' : '12h')}
                                />
                                <span className="toggle-slider" />
                            </span>
                            <span className="dim font-sm">24h</span>
                        </span>
                    </label>

                    <div className="drawer-divider" />

                    <div className="drawer-item drawer-item--spread" onClick={() => setDatePickerOpen(true)}>
                        <span>{t('settings.date_format')}</span>
                        <span className="row gap-sm">
                            <span className="dim font-sm">{s.date_format || 'MDY'}</span>
                            <span className="dim">›</span>
                        </span>
                    </div>

                    {showHouseRow && <>
                        <div className="drawer-divider" />
                        <div className="drawer-item drawer-item--spread" onClick={() => setHouseDatesOpen(true)}>
                            <span>{t('settings.house_dates')}</span>
                            <span className="row gap-sm">
                                <span className="dim font-sm">
                                    {houseShown > 0 ? t('settings.house_dates_shown', { n: houseShown }) : t('settings.house_dates_none')}
                                </span>
                                <span className="dim">›</span>
                            </span>
                        </div>
                    </>}

                    {/* ⚠ TIMEZONE SAT HERE AND IS GONE (migration 2087). It was
                        never the zone anything actually ran in: the schedule
                        engines read the process clock, so this row could only
                        restyle timestamps — and did, producing a Do that said
                        "8:00 PM" beside its own event log entry saying 11:00 PM.
                        One house, one clock; it is now System Settings → Home
                        Location, beside the coordinates that answer the same
                        question for sunset. The two rows above stay because
                        12h-vs-24h and MDY-vs-DMY really are reading
                        preferences. */}

                    {/* Developer Mode — dev role only. Personal sub-switch that
                        controls the Developer card on each device page; unlocked
                        by the DEV_TOOLS capability. */}
                    {userCan(user, CAP.DEV_TOOLS) && <>
                        <div className="drawer-divider" />
                        <label className="drawer-item drawer-item--spread">
                            <span>{t('settings.developer_mode')}</span>
                            <span className="toggle-switch">
                                <input
                                    type="checkbox"
                                    checked={s.developer_mode === 1}
                                    onChange={e => updateSetting('developer_mode', e.target.checked ? 1 : 0)}
                                />
                                <span className="toggle-slider" />
                            </span>
                        </label>
                    </>}
                </CollapseCard>

                {/* ── Notifications ────────────────────────────────────── */}
                {/* ⚠⚠ THE EMAIL ADDRESS ROW SAT HERE AND IS GONE (migration 2043),
                    and it is the row that CAUSED the bug rather than a casualty
                    of fixing it. It wrote a second address into
                    notification_channel while the account already had one, and
                    since only a person who visited this card ever got such a row,
                    the email resolver could reach exactly those people: "Who gets
                    the email → Everyone" mailed one user out of four.

                    An address is the ACCOUNT'S — shown on My Account, edited in
                    User Admin — so there is nothing to duplicate here. What
                    actually gets delivered is governed by the Notification
                    Preferences card below; there is no master on/off switch.

                    ⚠ QUIET HOURS SAT HERE AND IS GONE TOO (migration 2035). It
                    read as "do not disturb me at night" and could not deliver
                    that: the server checked it for EMAIL only, so the siren
                    sounded at 3am exactly as loud as ever and the silent channel
                    went quieter. If a real push channel ever lands, its schedule
                    is written against that channel. */}

                {/* Per-event/channel delivery preferences (formerly a separate page). */}
                <NotificationPrefsCard open={open} send={send} />

            </main>

            <Sheet
                open={datePickerOpen}
                title={t('settings.date_format')}
                options={DATE_FORMAT_OPTIONS}
                value={s.date_format || 'MDY'}
                onSelect={v => updateSetting('date_format', v)}
                onClose={() => setDatePickerOpen(false)}
                showCancel
            />

            <HouseDatesSheet
                open={houseDatesOpen}
                send={send}
                connected={connected}
                dateNotices={organizer?.dateNotices}
                today={houseToday(settings)}
                onSet={(cid, n) => organizer.setDateNotice(cid, n)}
                onClose={() => setHouseDatesOpen(false)}
            />

            <Sheet
                open={monitorPickerOpen}
                title={t('settings.subsystem_monitor')}
                options={MONITOR_OPTIONS}
                value={monitorValue}
                onSelect={v => updateSetting('system_monitor_on_home', v)}
                onClose={() => setMonitorPickerOpen(false)}
                showCancel
            />
        </div>
    );
}
