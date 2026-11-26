// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// menuHamburger.jsx
// ============================================================================
// Reusable hamburger button + dropdown, used in the main header and all
// full-screen overlays.
//
// Navigation actions come from NavContext — no props needed. The seven
// top-level destinations in the middle come from navDestinations.js, shared
// with the bottom nav bar. The Organizer is one of them: it used to be a row of
// its own here AND a glyph in the Home header, and it is now neither.

import { useState } from 'react';
import { useNav }  from '../context/NavContext.js';
import { useUser } from '../context/UserContext.js';
import { useT }    from '../context/I18nContext.jsx';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import Gate         from './gate.jsx';
import MenuDropDown from './menuDropDown.jsx';
import { visibleDestinations } from '../utils/navDestinations.js';
import { pageAllowed } from '../utils/pageAccess.js';
import {
    AccountIcon,
    InfoIcon,
    MenuIcon,
    SettingsIcon,
    VolumeIcon,
    ServerConfigIcon,
    SystemMonitorIcon,
    UserAdminIcon,
} from '../utils/Icons.jsx';

export default function MenuHamburger() {
    const nav = useNav();
    const { onSettingsManager, onAccount, onSystemMonitor, onServerConfig, onUserAdmin, onAbout, onSounds } = nav;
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
            {/* The seven top-level destinations, from the one table the bottom
                nav bar also renders (navDestinations.js) — same order, same
                glyph, same gate, because they are the same seven places.
                ⚠ The gate is `visibleDestinations`, i.e. pageAccess's answer,
                not a per-row <Gate>: the menu's own commands and the route
                guard's PAGE_COMMAND agreed only by hand, so the menu could
                offer a row that pushing would then silently refuse. */}
            {visibleDestinations(user, nav.hiddenPages).map(({ page, navKey, labelKey, Icon }) => (
                <div key={page} className="drawer-item" onClick={() => go(nav[navKey])}>
                    <Icon />{t(labelKey)}
                </div>
            ))}
            <div className="drawer-divider" />
            <div className="drawer-item" onClick={() => go(onSettingsManager)}><SettingsIcon />{t('menu.settings')}</div>
            {/* The sound library — for whoever may write a routine, since they
                are the ones who choose its sounds. Gated by pageAccess. Not a
                top-level destination: it would join the bottom bar. */}
            {pageAllowed(user, { page: 'sounds' }) && (
                <div className="drawer-item" onClick={() => go(onSounds)}><VolumeIcon />{t('menu.sounds')}</div>
            )}
            {/* Gated by pageAccess, like the seven above: read-level, so it sits
                outside the admin block below rather than inside it. */}
            {pageAllowed(user, { page: 'system_monitor' }) && (
                <div className="drawer-item" onClick={() => go(onSystemMonitor)}>
                    <SystemMonitorIcon />{t('maintenance.title')}
                </div>
            )}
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
            {/* Last, and for everyone: About carries the AGPL source offer,
                which no account may be gated out of. */}
            <div className="drawer-divider" />
            <div className="drawer-item" onClick={() => go(onAbout)}><InfoIcon />{t('menu.about')}</div>
        </MenuDropDown>
    );
}
