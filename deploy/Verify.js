// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Verify.js — can this install actually do the things it claims?
// ============================================================================
// Run at the end of install.sh and update.sh. Prints a report and ALWAYS exits
// 0: this is information, not a gate. Preflight.js is the gate, and it answers
// a different question (is the middleware up yet).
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
// over the newer one, and had no matterjs loopback step at all. This file is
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

import { listAdapters, resolveAdapterChoice, readRadio } from '../server/classes/host/Bluetooth.js';
import { bleReadiness, matterBleGaps }                   from '../shared/CommissionReadiness.js';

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

    // Ask the unit where its env file lives, which radio it was started on and
    // whether the running process can scan, exactly as the server does.
    // Imported lazily so a --no-matter install never pays for loading the adapter.
    const adapters = await listAdapters();
    let Probe = null, env_file = null, in_use = null;
    if (matter_on) {
        const { MatterAdapter } = await import('../server/classes/protocol/matter/MatterAdapter.js');
        Probe    = Object.create(MatterAdapter.prototype);
        env_file = await Probe._envFilePath();
        in_use   = await Probe._configuredAdapterId(env_file);
    }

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

    // ── Matter's use of it ──────────────────────────────────────────────────
    if (!matter_on) {
        say(INFO, 'Matter is disabled — skipping its Bluetooth checks.');
        return;
    }

    const can_scan = await Probe._nodeCanScanBle();
    const gaps = matterBleGaps({
        can_scan,
        env_wired:       env_file !== null,
        adapter_chosen:  in_use !== null,
        adapter_present: adapters === null || in_use === null ? null : Adapter_?.hci_id === in_use,
        // Deliberately NOT probed: the middleware was started seconds ago and may
        // still be coming up, so its own answer would be noise here. Everything
        // above is a deployment fact that is true the moment the files are on
        // disk, and those are the ones that were silently wrong.
        middleware_ble:  true,
    });

    if (env_file === null) {
        say(WARN, 'The Matter service has no EnvironmentFile, so a Bluetooth adapter cannot be applied.',
            'Reinstall, or add EnvironmentFile=- to matterjs-server.service');
    } else {
        say(PASS, `Matter reads its Bluetooth setting from ${env_file}`);
    }

    if (can_scan === false) {
        say(WARN, 'The Matter service cannot open a raw Bluetooth socket, so pairing will find nothing.',
            'sudo setcap cap_net_raw,cap_net_admin+eip "$(readlink -f "$(command -v node)")"'
            + ' && sudo systemctl restart matterjs-server');
    } else if (can_scan === true) {
        say(PASS, 'The Matter service can use the Bluetooth radio.');
    } else {
        say(INFO, 'Could not read the Matter service capabilities (it may not be running yet).');
    }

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
