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
//   • an adapter id naming a radio the host does not have.
//
// All three are silent at runtime. Discovery returns EMPTY rather than failing,
// so the first symptom is a device that "won't pair" hours later, with nothing
// in any log to connect it to the install. The install is the one moment
// somebody is watching, so it is the cheapest possible place to say so.
//
// ⚠ Reuses shared/CommissionReadiness.js rather than restating the rules. The
// installer and the System Monitor disagreeing about whether Bluetooth works is
// exactly the confusion this whole area exists to remove.
// ============================================================================

import { promises as fsp } from 'fs';
import path                from 'path';
import { fileURLToPath }   from 'url';

import { listAdapters, adapterPresent, readRadio } from '../server/classes/Bluetooth.js';
import { bleReadiness, matterBleGaps }             from '../shared/CommissionReadiness.js';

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

async function main() {
    const Config = await readConfig();
    console.log('\nChecking this install:');

    // ── The host radio ──────────────────────────────────────────────────────
    const Radio    = await readRadio();
    const adapters = await listAdapters();
    const host     = bleReadiness({ radio_powered: Radio.powered, radio_tooling: Radio.tooling });

    if (!Radio.tooling) {
        say(WARN, 'Bluetooth tools are missing, so the radio cannot be checked.',
            'sudo apt install bluez');
    } else if (host.state === 'up') {
        say(PASS, `Bluetooth radio is on (${adapters?.length ?? 0} adapter(s) present).`);
    } else if (host.state === 'down') {
        say(WARN, 'The Bluetooth radio is switched off.', 'sudo rfkill unblock bluetooth');
    } else {
        say(INFO, 'No Bluetooth adapter on this machine — pairing over Bluetooth is unavailable.');
    }

    // ── Matter's use of it ──────────────────────────────────────────────────
    if (Config.matter?.enabled === false) {
        say(INFO, 'Matter is disabled — skipping its Bluetooth checks.');
        return;
    }

    // Ask the unit where its env file lives and whether the running process can
    // scan, exactly as the server does. Imported lazily so a --no-matter install
    // never pays for loading the adapter.
    const { Matter } = await import('../server/classes/protocol/Matter.js');
    const Probe      = Object.create(Matter.prototype);
    const env_file   = await Probe._envFilePath();
    const can_scan   = await Probe._nodeCanScanBle();
    const chosen     = await Probe._configuredAdapterId(env_file);

    const gaps = matterBleGaps({
        can_scan,
        env_wired:       env_file !== null,
        adapter_chosen:  chosen !== null,
        adapter_present: adapterPresent(chosen, adapters),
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

    if (chosen === null) {
        say(INFO, 'No Bluetooth adapter chosen yet — pick one in Server Config before pairing.');
    } else if (gaps.includes('adapter_missing')) {
        say(WARN, `Matter is set to use hci${chosen}, which is not present on this machine.`,
            'Choose an adapter that exists in Server Config → Bluetooth');
    } else {
        say(PASS, `Matter is set to use hci${chosen}.`);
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
