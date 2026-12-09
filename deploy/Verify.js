// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Verify.js — can this install actually do the things it claims?
// ============================================================================
// Run at the end of install.sh and update.sh. Prints a report and ALWAYS exits
// 0: this is information, not a gate. SchemaCheck.js is the gate, and it
// answers a different question (can this database take this release).
//
// ★★ Why this exists. The installer warned about MISSING TOOLS — no bluez, no
// setcap — and nothing else. Every actual failure of the last two releases got
// through it untouched:
//
//   • the BLE adapter written to a path the unit never reads,
//   • the capability granted after the process that needed it had started,
//   • an adapter id naming a radio the host does not have,
//   • and a radio left switched off, which the installer now turns on.
//
// All three are silent at runtime. Discovery returns EMPTY rather than failing,
// so the first symptom is a device that "won't pair" hours later, with nothing
// in any log to connect it to the install. The install is the one moment
// somebody is watching, so it is the cheapest possible place to say so.
//
// ⚠ Reuses shared/CommissionReadiness.js rather than restating the rules. The
// installer and the System Monitor disagreeing about whether Bluetooth works is
// exactly the confusion this whole area exists to remove.
//
// ★★ Its one other job: bring the MACHINE into line with this release when an
// OLDER updater installed it. The updater that runs is the installed one, and
// its own copy of the host steps runs — a 0.5.5 updater wrote its sudoers rule
// over the newer one. This file is
// the one part of the new release every updater runs, last and as root, so it
// runs the release's own converge_host (deploy/_lib.sh). HOST_CONVERGED names the
// release whose steps have already run, and this skips only when that is THIS
// release. ⚠ An updater that has a converge_host still ran its OWN list: 0.6.2's
// sent a bare "1", so 0.6.3's steps never reached a box updating from it. That
// "1" now reads as older, like any other version. Only for the install the system
// service runs (Install.js serviceOwns): a release rehearsed in a scratch prefix
// must never rewrite the live machine.
// ============================================================================

import fs, { promises as fsp } from 'fs';
import path                from 'path';
import { fileURLToPath }   from 'url';

import { prefixOf, serviceOwns, runLib } from './Install.js';

import { canOpenRawBluetooth, listAdapters, resolveAdapterChoice, readRadio } from '../server/classes/host/Bluetooth.js';
import { unitProperty, parseMainPid }                   from '../server/classes/host/Systemd.js';
import { SLUG }                                          from '../shared/Brand.js';
import { bleReadiness }                                  from '../shared/CommissionReadiness.js';
import { matterBleGaps }                                 from '../server/classes/protocol/matter/MatterReadiness.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PASS = '  [ ok ]';
const WARN = '  [warn]';
const INFO = '  [ -- ]';

let _warnings = 0;

function say(mark, text, fix) {
    console.log(`${mark} ${text}`);
    if (fix) console.log(`         → ${fix}`);
    if (mark === WARN) _warnings++;
}

async function readConfig() {
    try {
        return JSON.parse(await fsp.readFile(path.join(__dirname, '..', 'config.json'), 'utf8'));
    } catch {
        return {};
    }
}

// See the header: an older updater installed this release.
function convergeHost() {
    if (process.getuid?.() !== 0) return;
    const release_dir = fs.realpathSync(path.join(__dirname, '..'));
    const Package_    = JSON.parse(fs.readFileSync(path.join(release_dir, 'server', 'package.json'), 'utf8'));
    if (process.env.HOST_CONVERGED === Package_.version) return;
    const prefix      = prefixOf(release_dir);
    if (!serviceOwns(prefix)) return;
    console.log('\nBringing this machine into line with this release (an older updater installed it):');
    if (!runLib(release_dir, prefix, 'converge_host "$1"', [release_dir])) {
        say(WARN, 'Could not finish bringing this machine into line with this release.',
            `sudo bash -c '. ${prefix}/current/deploy/_lib.sh; PREFIX=${prefix}; converge_host ${prefix}/current'`);
    }
}

async function main() {
    convergeHost();
    const Config    = await readConfig();
    const matter_on = Config.matter?.enabled !== false;
    console.log('\nChecking this install:');

    const adapters = await listAdapters();
    const in_use   = matter_on ? Config.matter?.bluetooth_hci ?? null : null;

    // The radio pairing goes through — resolved by the server's own rule, so a
    // Pi with a USB dongle is judged on the dongle and not on BlueZ's default.
    const { Adapter_, source } = resolveAdapterChoice(Config.bluetooth_adapter ?? null, in_use, adapters);

    // ── The host radio ──────────────────────────────────────────────────────
    const Radio = await readRadio(Adapter_?.address ?? null);
    const host  = bleReadiness({ radio_powered: Radio.powered, radio_tooling: Radio.tooling });
    const which = Adapter_ ? ` (${Adapter_.name}, ${Adapter_.bus})` : '';

    if (!Radio.tooling) {
        say(WARN, 'Bluetooth tools are missing, so the radio cannot be checked.',
            'sudo apt install bluez');
    } else if (host.state === 'up') {
        say(PASS, `Bluetooth radio is on${which} — ${adapters?.length ?? 0} adapter(s) present.`);
    } else if (host.state === 'down') {
        say(WARN, `The Bluetooth radio${which} is switched off, so new devices cannot be paired.`,
            'Server Config → Bluetooth → Turn on, or: sudo rfkill unblock bluetooth && bluetoothctl power on');
    } else {
        say(INFO, 'No Bluetooth adapter on this machine — pairing over Bluetooth is unavailable.');
    }

    // ── The server's use of it ──────────────────────────────────────────────
    // Whether Matter is on or not: the unit grants the capability either way, and
    // a fresh install starts with Matter off, so this is its only chance to be seen.
    // Asked of the running server, since this script runs as root and can do anything.
    const pid      = parseMainPid(await unitProperty(`${SLUG}-server.service`, 'MainPID'));
    const can_scan = pid === null ? null : await canOpenRawBluetooth(pid);

    if (can_scan === false) {
        say(WARN, 'The server cannot open a raw Bluetooth socket, so pairing will find nothing.',
            'sudo setcap cap_net_raw,cap_net_admin+eip "$(readlink -f "$(command -v node)")"'
            + ` && sudo systemctl restart ${SLUG}-server`);
    } else if (can_scan === true) {
        say(PASS, 'The server can use the Bluetooth radio.');
    } else {
        say(INFO, 'Could not read the server\'s capabilities (it may not be running yet).');
    }

    // ── Matter's use of it ──────────────────────────────────────────────────
    if (!matter_on) {
        say(INFO, 'Matter is switched off — switch it on in the app to pair Matter devices.');
        return;
    }

    const gaps = matterBleGaps({
        can_scan,
        adapter_chosen:  in_use !== null,
        adapter_present: adapters === null || in_use === null ? null : Adapter_?.hci_id === in_use,
        // Deliberately NOT probed: the server was started seconds ago and may still
        // be coming up, so its own answer would be noise here.
        ble_enabled:     true,
    });

    // Which radio. The server chooses on its first health check when nobody has
    // (BluetoothChoice), so a fresh install that has not got there yet is told
    // what it WILL use rather than asked to choose.
    if (source === 'missing') {
        say(WARN, `Matter is set to use Bluetooth adapter ${Config.bluetooth_adapter}, which is not on this machine.`,
            'Choose an adapter that exists in Server Config → Bluetooth');
    } else if (source === 'none' && adapters?.length > 1) {
        say(INFO, 'There are several Bluetooth adapters — choose one in Server Config → Bluetooth before pairing.');
    } else if (Adapter_ && Adapter_.hci_id === in_use && !gaps.includes('adapter_missing')) {
        say(PASS, `Matter pairs through ${Adapter_.name} (${Adapter_.bus}).`);
    } else if (Adapter_) {
        say(INFO, `Matter will pair through ${Adapter_.name} (${Adapter_.bus}) once the server has started — change it in Server Config → Bluetooth.`);
    }
}

main()
    .catch(err => console.log(`${WARN} Verification could not complete: ${err?.message ?? err}`))
    .finally(() => {
        console.log(_warnings === 0
            ? '\nAll checks passed.\n'
            : `\n${_warnings} thing(s) above need attention before pairing will work.\n`);
        // ★ ALWAYS 0. A warning here must never fail an install that is otherwise
        // fine — a machine with no Bluetooth is a perfectly good server.
        process.exit(0);
    });
