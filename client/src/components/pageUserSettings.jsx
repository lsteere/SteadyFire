// ============================================================================
// pageUserSettings.jsx
// ============================================================================
// Full-screen settings manager page.
// Each control calls updateSetting immediately on change — no Save button.
//
// Controls:
//   Theme                toggle  Dark / Light
//   Temperature          toggle  Celsius / Fahrenheit
//   Time Format          toggle  12h / 24h
//   Date Format          select  MDY / DMY / YMD  (BottomSheet)
//   Timezone             read-only + Edit button  (searchable BottomSheet)
//   Email Address        notification delivery address (_notificationEmail)
//   Quiet Hours          toggle  on/off (derived: quiet_start != null)
//   Quiet Hours Start    time input  (quiet_start HH:MM)
//   Quiet Hours End      time input  (quiet_end HH:MM)
//   Notification Prefs   per-event/channel delivery matrix (cardNotificationPrefs)
//   Developer Mode       toggle  on/off (developer_mode)
//
// Props:
//   open     — whether the page is visible
//   send     — WebSocket send function (notification email/prefs sub-cards)
//   onClose  — called when the page is dismissed

import { useState } from 'react';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock.js';
import { useUser }     from '../context/UserContext.js';
import Header          from './_header.jsx';
import BottomSheet     from './_bottomSheet.jsx';
import CollapseCard    from './_collapseCard.jsx';
import NotificationEmail        from './_notificationEmail.jsx';
import NotificationPrefsCard    from './cardNotificationPrefs.jsx';
import { userCan, CAP } from '../../../shared/Shared.js';
import { useT }        from '../context/I18nContext.jsx';

// Lazy-evaluated so we don't block module load on the Intl call
let _tzOptions = null;
function getTimezoneOptions() {
    if (!_tzOptions) {
        _tzOptions = Intl.supportedValuesOf('timeZone').map(tz => ({ value: tz, label: tz }));
    }
    return _tzOptions;
}

export default function UserSettingsPage({ open, send, onClose }) {
    useBodyScrollLock(open);

    const { user, settings, updateSetting, onSignOut } = useUser();
    const { t } = useT();

    const [datePickerOpen, setDatePickerOpen] = useState(false);
    const [tzPickerOpen,   setTzPickerOpen]   = useState(false);

    if (!open) return null;

    const DATE_FORMAT_OPTIONS = [
        { value: 'MDY', label: t('settings.date_mdy') },
        { value: 'DMY', label: t('settings.date_dmy') },
        { value: 'YMD', label: t('settings.date_ymd') },
    ];

    const s = settings ?? {};
    const quietHoursOn = s.quiet_hours_active === 1;

    return (
        <div className="drawer-container--fullscreen">
            <Header title={t('nav.settings')} onClose={onClose} />

            <main className="card-grid">

                {/* ── Account ──────────────────────────────────────────── */}
                {user?.email && (
                    <CollapseCard title={t('settings.account')} persistKey="settings-account" defaultExpanded>
                        <div className="drawer-item drawer-item--spread">
                            <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>{user.email}</span>
                            <button
                                className="btn btn-secondary"
                                style={{ padding: '4px 14px', fontSize: '0.85rem' }}
                                onClick={() => onSignOut()}
                            >
                                {t('settings.sign_out')}
                            </button>
                        </div>
                    </CollapseCard>
                )}

                {/* ── Preferences ──────────────────────────────────────── */}
                <CollapseCard title={t('settings.preferences')} persistKey="settings-preferences" defaultExpanded>
                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.theme')}</span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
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

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.hide_modes')}</span>
                        <span className="toggle-switch">
                            <input
                                type="checkbox"
                                checked={s.hide_modes === 1}
                                onChange={e => updateSetting('hide_modes', e.target.checked ? 1 : 0)}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>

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

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.temperature')}</span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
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
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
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

                    <div className="drawer-item drawer-item--spread" onClick={() => setDatePickerOpen(true)} style={{ cursor: 'pointer' }}>
                        <span>{t('settings.date_format')}</span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span className="dim font-sm">{s.date_format || 'MDY'}</span>
                            <span className="dim">›</span>
                        </span>
                    </div>

                    <div className="drawer-divider" />

                    <div className="drawer-item drawer-item--spread">
                        <span>{t('settings.timezone')}</span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span className="dim font-sm" style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {s.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone}
                            </span>
                            <button className="btn" style={{ padding: '2px 10px', fontSize: '0.8rem' }} onClick={() => setTzPickerOpen(true)}>
                                {t('common.edit')}
                            </button>
                        </span>
                    </div>

                    {/* Developer Mode — dev role only. Personal sub-switch that
                        controls the Developer card on each device page. */}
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
                {/* Email delivery address + Quiet Hours. What actually gets
                    delivered is governed by the Notification Preferences card
                    below (and Quiet Hours) — there is no master on/off switch. */}
                <CollapseCard title={t('settings.notifications')} persistKey="settings-notifications" defaultExpanded>
                    <NotificationEmail open={open} send={send} />

                    <div className="drawer-divider" />

                    <label className="drawer-item drawer-item--spread">
                        <span>{t('settings.quiet_hours')}</span>
                        <span className="toggle-switch">
                            <input
                                type="checkbox"
                                checked={quietHoursOn}
                                onChange={e => updateSetting('quiet_hours_active', e.target.checked ? 1 : 0)}
                            />
                            <span className="toggle-slider" />
                        </span>
                    </label>

                    {quietHoursOn && <>
                        <div className="drawer-divider" />

                        <div className="drawer-item drawer-item--spread">
                            <span>{t('settings.start')}</span>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <input
                                    type="time"
                                    value={s.quiet_start || ''}
                                    onChange={e => updateSetting('quiet_start', e.target.value)}
                                />
                            </span>
                        </div>

                        <div className="drawer-divider" />

                        <div className="drawer-item drawer-item--spread">
                            <span>{t('settings.end')}</span>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <input
                                    type="time"
                                    value={s.quiet_end || ''}
                                    onChange={e => updateSetting('quiet_end', e.target.value)}
                                />
                            </span>
                        </div>
                    </>}
                </CollapseCard>

                {/* Per-event/channel delivery preferences (formerly a separate page). */}
                <NotificationPrefsCard open={open} send={send} />

            </main>

            <BottomSheet
                open={datePickerOpen}
                title={t('settings.date_format')}
                options={DATE_FORMAT_OPTIONS}
                value={s.date_format || 'MDY'}
                onSelect={v => updateSetting('date_format', v)}
                onClose={() => setDatePickerOpen(false)}
                showCancel
            />

            <BottomSheet
                open={tzPickerOpen}
                title={t('settings.timezone')}
                options={getTimezoneOptions()}
                value={s.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone}
                onSelect={v => updateSetting('timezone', v)}
                onClose={() => setTzPickerOpen(false)}
                showCancel
                searchable
            />
        </div>
    );
}
