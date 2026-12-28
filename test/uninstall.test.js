// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// uninstall.test.js
// ============================================================================
// Whatever a deploy script puts on the machine, uninstall.sh must name. A file
// it does not know about is left behind with no error, on somebody else's
// machine, and nothing else would ever say so.
//
// Reads every system path in the code that runs as root: the deploy scripts,
// and the Thread radio programs (THREAD_RADIO_FILES). A path is accounted for
// when uninstall.sh names it or a directory it empties, or it is listed below.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT   = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEPLOY = path.join(ROOT, 'deploy');
const read   = file => fs.readFileSync(file, 'utf8');

// Directories of ours that uninstall.sh empties, so what is in them is covered.
const EMPTIED = ['/usr/local/lib/SLUG', '/var/lib/SLUG', '/var/lib/thread'];

// Only read, never written.
const READ_ONLY = ['/etc/rpi-issue', '/etc/os-release', '/etc/fstab', '/etc/passwd', '/usr/local/bin', '/usr/local/bin/node',
                   '/usr/sbin/ip', '/usr/sbin/rfkill',
                   '/etc/systemd/system/matterjs-server.service'];   // an old install's: deleted by _lib.sh itself

// Left on purpose: the machine's own logs.
const LEFT = ['/var/log/journal', '/var/log/syslog', '/var/log/unattended-upgrades'];

// Names built from a variable. Each is checked another way, or spelled out in
// uninstall.sh; a new one fails here until somebody has looked at it.
const BUILT = {
    '/etc/systemd/system/$unit':         'render_unit: the unit templates, checked below',
    '/etc/systemd/system/$name.service': 'install_setup_unit: its units, checked below',
    '/etc/systemd/system/$recover_name': 'SLUG-update-recover.service',
    '/etc/systemd/system/${_UNIT}.service.d': 'otbr-agent.service.d',
    '/etc/systemd/system/SLUG-wifi-reconnect': '.service and .timer, both spelled out',
    '/usr/local/lib/SLUG/$3':            'install_setup_unit: in a directory that is emptied',
    '/usr/sbin/$bin':                    'otbr-agent and ot-ctl',
    '/usr/sbin/.$bin.new':               'the same, before the rename',
};

// The three ways our name is written, as one word.
const slugged = text => text.replace(/@SLUG@|\$\{?(?:_Args\.)?_?slug\}?(?![\w])/gi, 'SLUG');

function pathsIn(file) {
    const code = slugged(read(file)).split('\n').filter(line => !/^\s*(#|\/\/|\*|\/\*)/.test(line)).join('\n');
    const found = code.match(/(?<![\w}.])\/(?:etc|usr\/local|usr\/sbin|var\/lib|var\/log)\/[\w.$@{}/-]+/g) ?? [];
    return found.map(p => p.replace(/[./]+$/, ''));
}

const UNINSTALL = slugged(read(path.join(DEPLOY, 'uninstall.sh')))
    .split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
const named = p => new RegExp(`${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`).test(UNINSTALL);

test('★★ uninstall.sh names everything the deploy scripts put on the machine', () => {
    const lib = read(path.join(DEPLOY, '_lib.sh'));
    const radio = lib.match(/^THREAD_RADIO_FILES="([^"]+)"/m)[1].split(' ')
        .map(f => path.join(ROOT, 'server/classes/host', f));
    const scripts = fs.readdirSync(DEPLOY).filter(f => f.endsWith('.sh') && f !== 'uninstall.sh')
        .map(f => path.join(DEPLOY, f));

    const Missing_ = new Map();
    let seen = 0;
    for (const file of [...scripts, ...radio]) {
        for (const p of pathsIn(file)) {
            seen++;
            if (p in BUILT || READ_ONLY.includes(p) || LEFT.some(l => p.startsWith(l))) continue;
            if (EMPTIED.some(dir => p === dir || p.startsWith(`${dir}/`))) continue;
            // A bare parent, made or listed on the way to a file in it.
            if (UNINSTALL.includes(`${p}/`)) continue;
            if (!named(p)) Missing_.set(p, path.relative(ROOT, file));
        }
    }
    assert.ok(seen > 40, `only ${seen} paths found: the scan no longer reads the scripts`);
    assert.deepEqual([...Missing_], [], 'uninstall.sh leaves these behind');
});

test('★★ uninstall.sh names every unit built from a name or a template', () => {
    const units = fs.readdirSync(path.join(DEPLOY, 'systemd'))
        .map(f => f.replace(/\.template$/, '').replace(/^steadyfire-/, 'SLUG-'));
    for (const m of read(path.join(DEPLOY, '_lib.sh')).matchAll(/^\s+install_setup_unit "\$1" ([\w-]+)/gm)) {
        units.push(`SLUG-${m[1]}.service`);
    }
    assert.ok(units.length >= 6, `only ${units.length} units found: the scan no longer reads _lib.sh`);
    assert.deepEqual(units.filter(u => !named(`/etc/systemd/system/${u}`)), [], 'uninstall.sh leaves these behind');
});
