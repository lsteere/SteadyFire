// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _menuHamburger.jsx
// ============================================================================
// Reusable hamburger button + dropdown, used in the main header and all
// full-screen overlays.
//
// Navigation actions and theme come from NavContext — no props needed.

import { useState } from 'react';
import { useNav }  from '../context/NavContext.js';
import { useUser } from '../context/UserContext.js';
import { useT }    from '../context/I18nContext.jsx';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import Gate         from './_gate.jsx';
import MenuDropDown from './_menuDropDown.jsx';
import {
    AccountIcon,
    ActionIcon,
    DeviceIcon,
    LocationIcon,
    MenuIcon,
    SettingsIcon,
    WatchIcon,
    ScheduleIcon,
    CurveIcon,
    AlertIcon,
    NotesIcon,
    ServerConfigIcon,
    UserAdminIcon,
} from '../utils/Icons.jsx';

export default function MenuHamburger() {
    const { theme, onToggleTheme, onNotes, onDevices, onLocationManager, onWatchesManager, onSchedulesManager, onCurvesManager, onRoutineManager, onSettingsManager, onAccount, onServerConfig, onAlerts, onUserAdmin } = useNav();
    const { user } = useUser();
    const { t } = useT();
    const [open, setOpen] = useState(false);

    function go(fn) { setOpen(false); fn(); }

    const watch = (
        <button className="btn btn-icon header-menu-btn" title={t('common.menu')} aria-label={t('common.menu')}><MenuIcon /></button>
    );

    return (
        <MenuDropDown watch={watch} isOpen={open} onToggle={() => setOpen(o => !o)} onClose={() => setOpen(false)} align="right">
            <div className="drawer-item" onClick={() => go(onAccount)}>
                <AccountIcon />{user?.display_name || user?.email || t('menu.account')}
            </div>
            <div className="drawer-divider" />
            <div className="drawer-item" onClick={() => go(onNotes)}><NotesIcon />{t('menu.notes')}</div>
            <div className="drawer-divider" />
            <Gate run={COMMANDS.LOCATION_UPDATE}>
                <div className="drawer-item" onClick={() => go(onLocationManager)}><LocationIcon />{t('menu.locations')}</div>
            </Gate>
            <div className="drawer-item" onClick={() => go(onDevices)}><DeviceIcon />{t('menu.devices')}</div>
            <Gate run={COMMANDS.ROUTINE_UPDATE}>
                <div className="drawer-item" onClick={() => go(onRoutineManager)}><ActionIcon />{t('menu.routines')}</div>
            </Gate>
            <Gate run={COMMANDS.WATCH_GET_ALL}>
                <div className="drawer-item" onClick={() => go(onWatchesManager)}><WatchIcon />{t('menu.watches')}</div>
            </Gate>
            <Gate run={COMMANDS.ALERT_LIST}>
                <div className="drawer-item" onClick={() => go(onAlerts)}><AlertIcon />{t('menu.alerts')}</div>
            </Gate>
            <Gate run={COMMANDS.CURVE_GET_ALL}>
                <div className="drawer-item" onClick={() => go(onCurvesManager)}><CurveIcon />{t('menu.curves')}</div>
            </Gate>
            <Gate run={COMMANDS.SCHEDULE_ALLOW_GET_ALL}>
                <div className="drawer-item" onClick={() => go(onSchedulesManager)}><ScheduleIcon />{t('menu.schedules')}</div>
            </Gate>
            <div className="drawer-divider" />
            <div className="drawer-item" onClick={() => go(onSettingsManager)}><SettingsIcon />{t('menu.settings')}</div>
            {(canRun(user, COMMANDS.USER_GET_ALL) || canRun(user, COMMANDS.SYSTEM_CONFIG_GET)) && (
                <>
                    <div className="drawer-divider" />
                    <Gate run={COMMANDS.USER_GET_ALL}>
                        <div className="drawer-item" onClick={() => go(onUserAdmin)}>
                            <UserAdminIcon />{t('menu.user_admin')}
                        </div>
                    </Gate>
                    <Gate run={COMMANDS.SYSTEM_CONFIG_GET}>
                        <div className="drawer-item" onClick={() => go(onServerConfig)}>
                            <ServerConfigIcon />{t('menu.server_admin')}
                        </div>
                    </Gate>
                </>
            )}
        </MenuDropDown>
    );
}
