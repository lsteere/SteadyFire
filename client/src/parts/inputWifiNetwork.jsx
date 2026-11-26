// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// inputWifiNetwork.jsx
// ============================================================================
// A WiFi network name: typed, or chosen from the networks this server hears
// (SYSTEM_WIFI_LIST). Typing stays. A hidden network broadcasts no name, and a
// server on Ethernet with its radio off hears nothing, so the list fills the
// box and never replaces it.
//
// The list is asked for each time the sheet opens, and the server scans for it
// (about 3 seconds), so it shows what is in the air now rather than what was.
//
// ★ BAND. Most smart-home devices join only on 2.4 GHz, so a name not heard
// on 2.4 GHz is marked in the list, and a warning stands under the box while
// the name in it is one of those. ONLY from a fresh scan: a list the server
// could not scan for is NetworkManager's cache, which can have lost a
// dual-band network's 2.4 GHz half (Host.listWifiNetworks), and a warning
// built on that would be wrong about the house's own network.
//
// ★ A "scan" that heard only this server's own access point is the cache too
// (`only_own_network`): a WiFi driver can refuse every scan while nmcli
// reports success, until the machine reboots. The list keeps that network,
// since it is usually the one wanted, and a note under the box says what was
// seen and offers the reboot — under the box rather than in the sheet,
// because a sheet shows a list or free content, never both.
//
// Props:
//   value, onChange — controlled value; onChange receives the string
//   send            — WebSocket send function
//   autoFocus

import { useState, useRef } from 'react';
import { COMMANDS }         from '../../../shared/Shared.js';
import { useT }             from '../context/I18nContext.jsx';
import Sheet                from './sheet.jsx';
import Gate                 from './gate.jsx';
import ModalConfirm         from './modalConfirm.jsx';
import { WifiListIcon }     from '../utils/Icons.jsx';

export default function WifiNetworkInput({ value, onChange, send, autoFocus = false }) {
    const { t, tError } = useT();
    const [open, setOpen] = useState(false);
    // null while a scan is out; else { networks, scanned } or { error }.
    const [list, setList] = useState(null);
    // A sheet closed and opened again sends a second scan; only the newest
    // answer may land.
    const askRef = useRef(0);
    // The reboot offered when the scan heard only this server's own network.
    const [confirmReboot, setConfirmReboot] = useState(false);
    const [reboot,        setReboot]        = useState(null);   // null | 'started' | { error }

    function openSheet() {
        const ask = ++askRef.current;
        setList(null);
        setOpen(true);
        send(COMMANDS.SYSTEM_WIFI_LIST)
            .then(result => { if (ask === askRef.current) setList(result); })
            .catch(e => { if (ask === askRef.current) setList({ error: tError(e) }); });
    }

    // The band is known only from a scan; see the header.
    const bandKnown = list?.scanned === true && Array.isArray(list.networks);
    const typed     = value.trim();
    const offBand   = bandKnown && list.networks.some(n => n.ssid === typed && !n.on_24ghz);

    function label(n) {
        const name = n.in_use ? t('wifi.in_use', { ssid: n.ssid }) : n.ssid;
        return bandKnown && !n.on_24ghz ? t('wifi.not_24ghz', { name }) : name;
    }

    const onlyOwn = list?.only_own_network === true;

    async function runReboot() {
        setConfirmReboot(false);
        try {
            await send(COMMANDS.SYSTEM_REBOOT);
            setReboot('started');
        } catch (e) {
            setReboot({ error: tError(e) });
        }
    }

    // What the sheet says instead of a list, when there is no list to show.
    const message =
          list === null                              ? t('wifi.scanning')
        : list.error                                 ? list.error
        : list.networks === null                     ? t('wifi.cannot_list')
        : list.networks.length === 0                 ? t('wifi.none_heard')
        : null;

    const options = message ? [] : [
        ...(list.scanned ? [] : [{ header: true, label: t(onlyOwn ? 'wifi.only_own_network' : 'wifi.not_scanned') }]),
        ...list.networks.map(n => ({ value: n.ssid, label: label(n) })),
    ];

    return (
        <div className="col gap-sm">
            <div className="row">
                <input
                    type="text"
                    className="grow"
                    value={value}
                    onChange={e => onChange(e.target.value)}
                    autoFocus={autoFocus}
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                />
                <button type="button" className="btn btn-icon" title={t('wifi.choose')} onClick={openSheet}>
                    <WifiListIcon />
                </button>
            </div>
            {offBand && <span className="font-sm text-warning">{t('wifi.not_24ghz_warning')}</span>}
            {onlyOwn && !open && (
                <div className="col gap-sm">
                    <span className="font-sm text-warning">{t('wifi.only_own_network_note')}</span>
                    <Gate run={COMMANDS.SYSTEM_REBOOT}>
                        {reboot === 'started'
                            ? <span className="font-sm text-warning">{t('serverconfig.power_rebooting')}</span>
                            : <button type="button" className="btn btn-secondary font-md py-xs px-lg"
                                      style={{ alignSelf: 'flex-start' }}
                                      onClick={() => setConfirmReboot(true)}>
                                  {t('serverconfig.power_reboot')}
                              </button>}
                        {reboot?.error && <span className="font-sm text-danger">{reboot.error}</span>}
                    </Gate>
                </div>
            )}

            <Sheet
                open={open}
                title={t('wifi.sheet_title')}
                options={options}
                value={typed}
                onSelect={ssid => onChange(ssid)}
                onClose={() => setOpen(false)}
            >
                {message && <div className="font-md dim py-md px-lg">{message}</div>}
            </Sheet>

            <ModalConfirm
                open={confirmReboot}
                title={t('serverconfig.power_reboot_title')}
                body={t('wifi.reboot_body')}
                confirmLabel={t('serverconfig.power_reboot')}
                danger
                onConfirm={runReboot}
                onCancel={() => setConfirmReboot(false)}
            />
        </div>
    );
}
