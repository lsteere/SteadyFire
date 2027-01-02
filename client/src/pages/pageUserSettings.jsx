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
//   Helper App           toggle  Pair through the Android helper app, and how to install it
//   Temperature          toggle  Celsius / Fahrenheit
//   Time Format          toggle  12h / 24h
//   Date Format          select  MDY / DMY / YMD  (Sheet)
//   Mode Names, Favorite Routine Names, Calendar Names
//                        select  how many lines a name may take  (Sheet, utils/nameFit.js)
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
import { COMMANDS, userCan, canRun, CAP } from '../../../shared/Shared.js';
import Header          from '../parts/header.jsx';
import Sheet     from '../parts/sheet.jsx';
import { MONITOR_ON_HOME, MONITOR_ON_HOME_DEFAULT } from '../parts/monitorVisibility.js';
import { NAME_FIT_SETTINGS, nameFit, nameFitText } from '../utils/nameFit.js';
import CollapseCard    from '../parts/cardCollapse.jsx';
import NotificationPrefsCard    from '../cards/cardNotificationPrefs.jsx';
import { useT }        from '../context/I18nContext.jsx';
import { openHelperInstall } from '../utils/helperApp.js';
import { useOrganizer } from '../context/OrganizerContext.jsx';

export default function UserSettingsPage({ open, send, helperState = null, helperPossible = false, onClose }) {

    const { user, settings, updateSetting } = useUser();
    const { t, lang } = useT();
    const organizer = useOrganizer();

    const [datePickerOpen,    setDatePickerOpen]    = useState(false);
    const [monitorPickerOpen, setMonitorPickerOpen] = useState(false);
    // Which name setting's picker is open (a NAME_FIT_SETTINGS row), or null.
    const [namesPicker,       setNamesPicker]       = useState(null);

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

    // One setting's choices, as its picker lists them.
    const namesOptions = S_ => S_.choices.map(v => ({ value: v, label: nameFitText(v, t) }));

    const s = settings ?? {};
    // The row shows the CHOICE, not a checkmark, so the setting reads as an
    // answer to a question. Falls back to the shared default rather than a
    // literal — a settings page that shows a different default from the page it
    // governs is the one thing this row must never do.
    const monitorValue = s.system_monitor_on_home ?? MONITOR_ON_HOME_DEFAULT;
    const monitorLabel = MONITOR_OPTIONS.find(o => o.value === monitorValue)?.label ?? monitorValue;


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

                    {/* The Quick Note button (on every page's header) adds notes, so it goes with the
                        Organizer switch (OrganizerContext `create`). */}
                    {organizer.create && <>
                    <div className="drawer-divider" />

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.quick_note_button')}</span>
                        <span className="toggle-switch">
                            <input
                                type="checkbox"
                                checked={s.show_quick_note_fab === 1}
                                onChange={e => updateSetting('show_quick_note_fab', e.target.checked ? 1 : 0)}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>
                    </>}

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

                    {/* Home's Getting Started cards (useGettingStarted.js): on is
                        a list of dismissed cards, off is null — what Hide all
                        writes. Switching it on starts the list empty, so every
                        card is offered again and still goes once its step is
                        done; this is the only way back after Hide all. */}
                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.getting_started')}</span>
                        <span className="toggle-switch">
                            <input
                                type="checkbox"
                                checked={Array.isArray(s.getting_started)}
                                onChange={e => updateSetting('getting_started', e.target.checked ? [] : null)}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>

                    <div className="drawer-divider" />

                    {/* How a name fits where it is drawn: the mode bar, the
                        favourite routines and the Month view, one row each
                        (utils/nameFit.js). The row shows the choice in force. */}
                    {NAME_FIT_SETTINGS.map(S_ => (
                        <div key={S_.key} className="drawer-item drawer-item--spread" onClick={() => setNamesPicker(S_.key)}>
                            <span>{t(S_.label)}</span>
                            <span className="row gap-sm">
                                <span className="dim font-sm">{nameFitText(nameFit(s, S_.key), t)}</span>
                                <span className="dim">›</span>
                            </span>
                        </div>
                    ))}

                    <div className="drawer-divider" />

                    {/* The Android helper app, for whoever may pair a device, where
                        this server can pair through a phone. */}
                    {helperPossible && canRun(user, COMMANDS.BLUETOOTH_HELPER_PASS) && <>
                    <div className="drawer-item drawer-item--spread" onClick={() => openHelperInstall(lang)}>
                        <span>{t('settings.helper_install')}</span>
                        <span className="dim">›</span>
                    </div>
                    {helperState?.update && helperState.available && (
                        <p className="font-md dim my-0">{t('helper_app.old', helperState)}</p>
                    )}

                    <div className="drawer-divider" />
                    </>}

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


            <Sheet
                open={monitorPickerOpen}
                title={t('settings.subsystem_monitor')}
                options={MONITOR_OPTIONS}
                value={monitorValue}
                onSelect={v => updateSetting('system_monitor_on_home', v)}
                onClose={() => setMonitorPickerOpen(false)}
                showCancel
            />

            {/* One picker per setting, so each keeps its own title and
                choices while it slides closed. */}
            {NAME_FIT_SETTINGS.map(S_ => (
                <Sheet
                    key={S_.key}
                    open={namesPicker === S_.key}
                    title={t(S_.label)}
                    options={namesOptions(S_)}
                    value={nameFit(s, S_.key)}
                    onSelect={v => updateSetting(S_.key, v)}
                    onClose={() => setNamesPicker(null)}
                    showCancel
                />
            ))}
        </div>
    );
}
