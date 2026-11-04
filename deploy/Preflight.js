// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// BOOT PREFLIGHT
// ============================================================================
// Runs before Server.js (systemd ExecStartPre) and waits until the services
// the server depends on are actually accepting connections.
//
// systemd's After= is not enough on its own: matterjs-server is Type=simple, so
// systemd calls it "started" the instant it forks — seconds before its socket
// answers. The server then started against a middleware that was not up yet.
//
// Every wait is bounded and this ALWAYS exits 0. A dependency that never comes
// up must delay the server, never block it — YoLink, the PWA and the schedule
// engine do not need Matter to run.
//
// Targets come from config.json, so a changed port cannot leave this waiting on
// a socket nobody is listening on. To gate on something new, add one entry to
// targets() below.
// ============================================================================

import net                 from 'node:net';
import { readFile }        from 'node:fs/promises';
import path                from 'node:path';
import { fileURLToPath }   from 'node:url';

const TIMEOUT_MS = 90_000;   // give up waiting on any one dependency
const RETRY_MS   = 1_000;
const PROBE_MS   = 2_000;    // per-attempt connect timeout

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const say = (msg) => console.log(`[Preflight] ${msg}`);

/** Everything that must be answering before the server starts. */
function targets(config) {
    const list = [];

    // Matter middleware. Opt-out mirrors Server.js: absent means ON. With
    // matter.direct there is no middleware: Matter runs inside the server.
    if (config.matter?.enabled !== false && !config.matter?.direct) {
        const url = config.matter?.url || config.matterServerUrl;
        if (url) {
            const { hostname, port } = new URL(url);
            list.push({ name: 'matterjs-server', host: hostname, port: Number(port) || 5580 });
        }
    }

    return list;
}

/** One TCP connect attempt. Resolves true if the socket answered. */
function probe({ host, port }) {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        const done = (ok) => { socket.destroy(); resolve(ok); };
        socket.setTimeout(PROBE_MS);
        socket.once('connect', () => done(true));
        socket.once('timeout', () => done(false));
        socket.once('error',   () => done(false));
        socket.connect(port, host);
    });
}

/** Wait for one target, up to TIMEOUT_MS. Returns whether it came up. */
async function waitFor(target) {
    const deadline = Date.now() + TIMEOUT_MS;
    let announced = false;

    while (Date.now() < deadline) {
        if (await probe(target)) {
            if (announced) say(`${target.name} ready`);
            return true;
        }
        if (!announced) {
            say(`waiting for ${target.name} at ${target.host}:${target.port}...`);
            announced = true;
        }
        await new Promise(r => setTimeout(r, RETRY_MS));
    }

    say(`${target.name} did not answer within ${TIMEOUT_MS / 1000}s — starting anyway`);
    return false;
}

async function main() {
    let config = {};
    try {
        config = JSON.parse(await readFile(path.join(ROOT, 'config.json'), 'utf8'));
    } catch (err) {
        // No readable config is not a reason to hold up boot — Server.js will
        // report it far better than a preflight check can.
        say(`config.json unreadable (${err.message}) — skipping checks`);
        return;
    }

    for (const target of targets(config)) await waitFor(target);
}

// Never fail the unit: exit 0 whatever happens.
main().catch(err => say(`skipped after error: ${err.message}`)).finally(() => process.exit(0));
