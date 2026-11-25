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
// Props:
//   value, onChange — controlled value; onChange receives the string
//   send            — WebSocket send function
//   autoFocus

import { useState, useRef } from 'react';
import { COMMANDS }         from '../../../shared/Shared.js';
import { useT }             from '../context/I18nContext.jsx';
import Sheet                from './sheet.jsx';
import { WifiListIcon }     from '../utils/Icons.jsx';

export default function WifiNetworkInput({ value, onChange, send, autoFocus = false }) {
    const { t, tError } = useT();
    const [open, setOpen] = useState(false);
    // null while a scan is out; else { networks, scanned } or { error }.
    const [list, setList] = useState(null);
    // A sheet closed and opened again sends a second scan; only the newest
    // answer may land.
    const askRef = useRef(0);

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

    // What the sheet says instead of a list, when there is no list to show.
    const message =
          list === null                              ? t('wifi.scanning')
        : list.error                                 ? list.error
        : list.networks === null                     ? t('wifi.cannot_list')
        : list.networks.length === 0                 ? t('wifi.none_heard')
        : null;

    const options = message ? [] : [
        ...(list.scanned ? [] : [{ header: true, label: t('wifi.not_scanned') }]),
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
        </div>
    );
}
