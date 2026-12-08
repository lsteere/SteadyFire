#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// host/ThreadRadioChooser.js — puts a person's choice of Thread radio in place
// ============================================================================
// Installed root-owned as /usr/local/sbin/<slug>-thread-radio (deploy/_lib.sh
// ensure_thread_radio), the one thing the server's sudoers rule lets it run for
// the radio (spec D5). Building the border router stays setup-otbr.sh's; this
// changes only WHICH radio it drives.
//
//   <slug>-thread-radio set --usb=/dev/serial/by-id/… [--baud=N]
//   <slug>-thread-radio set --serial=S --mac=M [--mac=M…] --port=P
//                           [--name=N] [--service=T] [--key=K] [--addr=A]
//   <slug>-thread-radio set --none
//
// In order, changing nothing until every check has passed:
//   1. the border router is installed, and not masked (an older setup-otbr.sh
//      masked it; setup-otbr.sh run again unmasks it);
//   2. /etc/default/otbr-agent has its OTBR_AGENT_OPTS line, naming at most
//      one radio (D13);
//   3. a USB radio is a character device; a network radio answers the Spinel
//      version question (D6, the bridge's --probe), unless it is the radio in
//      use, which is never asked (it takes one client at a time, Q7);
//   4. the radio word is set, and nothing else in the file (D13);
//   5. a network radio gets the drop-in that makes otbr-agent wait for it (D4);
//      a USB radio, or none, loses it;
//   6. a radio: otbr-agent is enabled and restarted, without waiting, since
//      whether the radio came up is told by the bridge's status file and the
//      health check. None: otbr-agent is stopped and DISABLED, which the
//      server reads as "this server's border router is not in use" (D14).
//
// Prints one line of JSON: { ok, changed, radio, firmware } or { ok: false,
// reason, detail }. Exit 0 done, 1 refused, 2 the arguments do not pass.
//
// ★ Choosing the radio already in use again (same serial) keeps the MACs it was
// seen with and adds the new ones (D3): the MAC belongs to an interface, and a
// radio moved from cable to Wi-Fi answers with another.
// ============================================================================

import fs   from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { OTBR_DEFAULTS, RADIO_MACS_MAX, bridgeLauncher, readRadioOptions, radioOptions,
         radioUrl, findRadioUrl, parseRadioUrl, setRadioUrl, journal } from './ThreadRadio.js';

const _SYSTEMCTL = '/usr/bin/systemctl';
const _UNIT      = 'otbr-agent';
const _DROPIN_DIR = `/etc/systemd/system/${_UNIT}.service.d`;
const _BRIDGE    = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ThreadRadioBridge.js');
const _PROBE_TIMEOUT_MS = 30_000;

const { slug: _slug, verb: _verb, Options_: _Options_ } = _readArgs(process.argv.slice(2));

try {
    if (_verb === 'set') _set();
} catch (err) {
    _refuse('fault', err.message);
}

function _set() {
    let Chosen;
    try { Chosen = readRadioOptions(_Options_); }
    catch (err) { _usage(err.message); }

    // 1. Installed, and not masked.
    const Unit = _unitState();
    if (Unit.LoadState === 'masked') _refuse('masked', 'The border router is masked. Run setup-otbr.sh again to set it up.');
    if (Unit.LoadState !== 'loaded') _refuse('not_installed', 'No border router is installed on this server.');

    // 2. The options line, naming at most one radio.
    let text, url;
    try {
        text = fs.readFileSync(OTBR_DEFAULTS, 'utf8');
        url  = findRadioUrl(text);
    } catch (err) {
        _refuse('defaults_unreadable', err.message);
    }
    const Current = url ? parseRadioUrl(url) : { kind: 'none' };

    // 3. The radio, checked. The radio in use is known by its serial.
    const same = Chosen.kind === 'network' && Current.kind === 'network'
              && Boolean(Current.serial) && Current.serial === Chosen.serial;
    let firmware = null;
    if (Chosen.kind === 'none') {
        // Nothing to ask.
    } else if (Chosen.kind === 'usb') {
        let device;
        try { device = fs.statSync(Chosen.path); } catch { device = null; }
        if (!device?.isCharacterDevice()) _refuse('not_found', `${Chosen.path} is not plugged in.`);
    } else if (same) {
        // The radio in use: never asked (Q7), and its MACs kept (D3).
        Chosen.macs = [...new Set([...Chosen.macs, ...Current.macs])].slice(0, RADIO_MACS_MAX);
        Chosen.name ??= Current.name;
    }
    const chosen_url = radioUrl(Chosen, _slug);
    let new_text;
    try { new_text = setRadioUrl(text, chosen_url); }
    catch (err) { _refuse('defaults_unreadable', err.message); }
    if (Chosen.kind === 'network' && !same) {
        const Probe = _probe(Chosen);
        if (Probe.outcome !== 'found') _refuse(Probe.outcome ?? 'probe_failed', Probe.message ?? 'The radio could not be asked what it is.');
        firmware = Probe.firmware ?? null;
    }

    // 4. The radio word, and only that.
    const changed = chosen_url !== url;
    if (changed) _writeAtomically(OTBR_DEFAULTS, new_text, 0o644);

    // 5. The drop-in.
    const dropin_changed = _placeDropin(Chosen.kind === 'network');
    if (dropin_changed) _systemctl(['daemon-reload']);

    // 6. Started, or switched off. Choosing the radio already named starts a
    // border router that is off, and leaves a running one alone.
    const off     = Unit.UnitFileState !== 'enabled';
    const stopped = Unit.ActiveState === 'inactive' || Unit.ActiveState === 'failed';
    let acted = changed || dropin_changed;
    if (Chosen.kind === 'none') {
        if (!off || !stopped) { _systemctl(['disable', '--now', _UNIT]); acted = true; }
    } else if (acted || off || stopped) {
        if (off) _systemctl(['enable', _UNIT]);
        _systemctl(['--no-block', 'restart', _UNIT]);
        acted = true;
    }
    if (acted) {
        journal(`${_slug}-thread-radio`, `Thread radio set: ${_describe(Chosen)}${firmware ? `, firmware ${firmware}` : ''} (was ${_describe(Current)})`);
    }
    _answer(0, { ok: true, changed: acted, radio: Chosen, firmware });
}

function _unitState() {
    const Out = _systemctl(['show', _UNIT, '-p', 'LoadState', '-p', 'UnitFileState', '-p', 'ActiveState']).stdout;
    const value = key => Out.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1].trim() ?? '';
    return { LoadState: value('LoadState'), UnitFileState: value('UnitFileState'), ActiveState: value('ActiveState') };
}

// The bridge's own --probe, run as a child: finding the radio and speaking to
// it are the bridge's, and are written once.
function _probe(Radio) {
    const Run = spawnSync(process.execPath, [_BRIDGE, '--probe', `--slug=${_slug}`, ...radioOptions(Radio)],
        { encoding: 'utf8', timeout: _PROBE_TIMEOUT_MS });
    try { return JSON.parse(Run.stdout.trim().split('\n').pop()); }
    catch { return { outcome: 'probe_failed', message: Run.error?.message ?? (Run.stderr.trim() || 'no answer from the check') }; }
}

// The drop-in a network radio needs and a USB radio, or none, must not have.
// True when it changed.
function _placeDropin(wanted) {
    const file = `${_DROPIN_DIR}/${_slug}-thread-radio.conf`;
    const body = [
        `# Written by ${_slug}-thread-radio. Choosing a USB radio removes it.`,
        '# otbr-agent waits here until its network radio is found and keeps a',
        '# connection, rather than restarting every few seconds while it is gone.',
        '[Service]',
        `ExecStartPre=${bridgeLauncher(_slug)} --wait`,
        'TimeoutStartSec=infinity',
        '',
    ].join('\n');
    let current = null;
    try { current = fs.readFileSync(file, 'utf8'); } catch { /* none yet */ }
    if (wanted) {
        if (current === body) return false;
        fs.mkdirSync(_DROPIN_DIR, { recursive: true, mode: 0o755 });
        _writeAtomically(file, body, 0o644);
        return true;
    }
    if (current === null) return false;
    fs.rmSync(file);
    return true;
}

// Beside the file, then renamed over it: a reader sees the old file or the new
// one, never half of either.
function _writeAtomically(file, content, mode) {
    const tmp = `${file}.${_slug}-tmp`;
    fs.writeFileSync(tmp, content, { mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
}

function _systemctl(Argv_) {
    const Run = spawnSync(_SYSTEMCTL, Argv_, { encoding: 'utf8', timeout: 30_000 });
    if (Run.error) throw Run.error;
    if (Run.status !== 0) throw new Error(`systemctl ${Argv_.join(' ')}: ${Run.stderr.trim() || `exit ${Run.status}`}`);
    return Run;
}

function _describe(Radio) {
    if (Radio.kind === 'none')    return 'none';
    if (Radio.kind === 'usb')     return `USB ${Radio.path}`;
    if (Radio.kind === 'network') return `network ${Radio.name ?? Radio.serial ?? Radio.macs[0]}`;
    return Radio.url;
}

function _answer(code, Body) {
    process.stdout.write(JSON.stringify(Body) + '\n');
    process.exit(code);
}

function _refuse(reason, detail) {
    journal(`${_slug ?? 'thread-radio'}-thread-radio`, `Thread radio not changed: ${detail}`);
    _answer(1, { ok: false, reason, detail });
}

function _usage(detail) {
    _answer(2, { ok: false, reason: 'usage', detail });
}

// --slug=S (the launcher gives it), a verb, then the radio's options.
function _readArgs(Argv_) {
    const Rest_ = [...Argv_];
    const slug_arg = Rest_[0]?.startsWith('--slug=') ? Rest_.shift().slice('--slug='.length) : null;
    if (!slug_arg || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(slug_arg)) _usage('--slug is required');
    const verb = Rest_.shift();
    if (verb !== 'set') _usage('usage: set --usb=PATH [--baud=N] | set --serial=S --mac=M --port=P [--name=N] | set --none');
    return { slug: slug_arg, verb, Options_: Rest_ };
}
