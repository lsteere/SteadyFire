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
import { userCan, CAP } from '../../../shared/Shared.js';
import MenuDropDown from './_menuDropDown.jsx';
import {
    AccountIcon,
    ActionIcon,
    DeviceIcon,
    LocationIcon,
    MenuIcon,
    SettingsIcon,
    TriggerIcon,
    ScheduleIcon,
    CurveIcon,
    AlertIcon,
    NotesIcon,
    ServerConfigIcon,
    UserAdminIcon,
} from '../utils/Icons.jsx';

export default function MenuHamburger() {
    const { theme, onToggleTheme, onNotes, onDevices, onLocationManager, onWatchesManager, onSchedulesManager, onCurvesManager, onRoutineManager, onSettingsManager, onAccount, onServerConfig, onAlerts, onUserAdmin } = useNav();
    const { user, settings } = useUser();
    const { t } = useT();
    const [open, setOpen] = useState(false);

    function go(fn) { setOpen(false); fn(); }

    const trigger = (
        <button className="btn btn-icon header-menu-btn" title={t('common.menu')} aria-label={t('common.menu')}><MenuIcon /></button>
    );

    return (
        <MenuDropDown trigger={trigger} isOpen={open} onToggle={() => setOpen(o => !o)} onClose={() => setOpen(false)} align="right">
            <div className="drawer-item" onClick={() => go(onAccount)}>
                <AccountIcon />{user?.display_name || user?.email || t('menu.account')}
            </div>
            <div className="drawer-divider" />
            <div className="drawer-item" onClick={() => go(onNotes)}><NotesIcon />{t('menu.notes')}</div>
            <div className="drawer-divider" />
            {userCan(user, CAP.DEVICE_MANAGE) && (
                <div className="drawer-item" onClick={() => go(onLocationManager)}><LocationIcon />{t('menu.locations')}</div>
            )}
            <div className="drawer-item" onClick={() => go(onDevices)}><DeviceIcon />{t('menu.devices')}</div>
            <div className="drawer-item" onClick={() => go(onRoutineManager)}><ActionIcon />{t('menu.routines')}</div>
            {userCan(user, CAP.WATCH_AUTHOR) && (
                <div className="drawer-item" onClick={() => go(onWatchesManager)}><TriggerIcon />{t('menu.watches')}</div>
            )}
            {userCan(user, CAP.WATCH_AUTHOR) && (
                <div className="drawer-item" onClick={() => go(onAlerts)}><AlertIcon />{t('menu.alerts')}</div>
            )}
            {userCan(user, CAP.WATCH_AUTHOR) && (
                <div className="drawer-item" onClick={() => go(onCurvesManager)}><CurveIcon />{t('menu.curves')}</div>
            )}
            {userCan(user, CAP.WATCH_AUTHOR) && (
                <div className="drawer-item" onClick={() => go(onSchedulesManager)}><ScheduleIcon />{t('menu.schedules')}</div>
            )}
            <div className="drawer-divider" />
            <div className="drawer-item" onClick={() => go(onSettingsManager)}><SettingsIcon />{t('menu.settings')}</div>
            {(userCan(user, CAP.USER_ADMIN) || userCan(user, CAP.SYSTEM_ADMIN)) && (
                <>
                    <div className="drawer-divider" />
                    {userCan(user, CAP.USER_ADMIN) && (
                        <div className="drawer-item" onClick={() => go(onUserAdmin)}>
                            <UserAdminIcon />{t('menu.user_admin')}
                        </div>
                    )}
                    {userCan(user, CAP.SYSTEM_ADMIN) && (
                        <div className="drawer-item" onClick={() => go(onServerConfig)}>
                            <ServerConfigIcon />{t('menu.server_admin')}
                        </div>
                    )}
                </>
            )}
        </MenuDropDown>
    );
}
