#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// check-client-loads.mjs — does the BUILT client actually start in a browser?
// ============================================================================
// Usage: node scripts/check-client-loads.mjs <client/dist>
// Exit 0 when it loads; 1 when it does not; 2 when it could not check at all.
//
// ★★ A green build can be a blank page. Vite 8's chunking once put two shared
// chunks in an import cycle: one read the other's exports before they existed,
// the app died before its first render, and the build, the tests and a dev
// server that served every file all said fine (2026-11-29). Only running the
// bundle shows it, and only a browser runs it the way a phone does.
//
// So: serve <dist> on loopback (no Vite — after the build the stage has only
// dist/), open it in headless Chromium over the DevTools protocol, and fail on
// an uncaught exception, a console.error (the crash screen logs one), or an
// empty #root. Then import() EVERY chunk, because a lazy page that cannot
// evaluate stays invisible until somebody opens it.
//
// No server behind it, so the app reaches its "can't reach the server" shell —
// which is a render. Network noise (the socket, the manifest) arrives as
// browser LOG entries, not as page exceptions or console calls, and is ignored.
// ============================================================================

import { spawn }   from 'node:child_process';
import fs          from 'node:fs';
import http        from 'node:http';
import os          from 'node:os';
import path        from 'node:path';

const _BROWSERS    = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];
const _SETTLE_MS   = 4000;     // after first render: lazy work and effects run
const _RENDER_MS   = 20000;    // for #root to get children at all
const _DEADLINE_MS = 90000;    // the whole check; a hang must not stall a release
const _MIME = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon',
    '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav', '.ogg': 'audio/ogg',
};

// The browser, so the deadline can stop it rather than orphan it.
const _Running = { Child: null };

const say = (msg) => console.log(`[check-client-loads] ${msg}`);
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function _findBrowser() {
    for (const name of _BROWSERS) {
        for (const dir of (process.env.PATH ?? '').split(':')) {
            const full = path.join(dir, name);
            try { fs.accessSync(full, fs.constants.X_OK); return full; } catch { /* next */ }
        }
    }
    return null;
}

// dist/ as the PWA server would serve it: a real file, else index.html for an
// extensionless route, else 404. Never outside dist/.
function _serve(dist) {
    const root = path.resolve(dist);
    const Server = http.createServer((req, res) => {
        const url_path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        let file = path.resolve(root, '.' + url_path);
        if (!file.startsWith(root + path.sep) && file !== root) { res.writeHead(403); return res.end(); }
        if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            if (path.extname(url_path)) { res.writeHead(404); return res.end(); }
            file = path.join(root, 'index.html');
        }
        res.writeHead(200, { 'Content-Type': _MIME[path.extname(file)] ?? 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise(resolve => Server.listen(0, '127.0.0.1', () => resolve(Server)));
}

// Chromium picks its own debugging port (0) and writes it to DevToolsActivePort.
async function _launch(browser, profile) {
    const Child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run',
        '--no-default-browser-check', '--password-store=basic', `--user-data-dir=${profile}`,
        '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
    const port_file = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 100; i++) {
        if (Child.exitCode !== null) throw new Error(`${browser} exited at start (code ${Child.exitCode})`);
        if (fs.existsSync(port_file)) {
            const port = fs.readFileSync(port_file, 'utf8').split('\n')[0].trim();
            if (port) {
                const Targets_ = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
                const Page = Targets_.find(T_ => T_.type === 'page');
                if (Page) return { Child, ws_url: Page.webSocketDebuggerUrl };
            }
        }
        await sleep(200);
    }
    throw new Error(`${browser} did not open its debugging port`);
}

async function _connect(ws_url, Problems_) {
    const Socket = new WebSocket(ws_url);
    await new Promise((resolve, reject) => { Socket.onopen = resolve; Socket.onerror = () => reject(new Error('DevTools connection failed')); });
    const Pending_ = new Map();
    let next_id = 0;
    Socket.onmessage = (Event_) => {
        const Msg_ = JSON.parse(Event_.data);
        if (Msg_.id && Pending_.has(Msg_.id)) { Pending_.get(Msg_.id)(Msg_); Pending_.delete(Msg_.id); }
        if (Msg_.method === 'Runtime.exceptionThrown') {
            const Detail_ = Msg_.params.exceptionDetails;
            Problems_.push(`uncaught: ${(Detail_.exception?.description ?? Detail_.text ?? '').split('\n')[0]}`);
        }
        if (Msg_.method === 'Runtime.consoleAPICalled' && Msg_.params.type === 'error') {
            const text = Msg_.params.args.map(A_ => A_.value ?? A_.description ?? '').join(' ');
            Problems_.push(`console.error: ${text.split('\n')[0].slice(0, 300)}`);
        }
    };
    const send = (method, params = {}) => new Promise(resolve => {
        const id = ++next_id;
        Pending_.set(id, resolve);
        Socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
        const Reply_ = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        return Reply_.result?.result?.value;
    };
    return { Socket, send, evaluate };
}

async function _check(dist) {
    if (!fs.existsSync(path.join(dist, 'index.html'))) { say(`no index.html in ${dist}`); return 2; }
    const browser = _findBrowser();
    if (!browser) { say(`no Chromium found (tried ${_BROWSERS.join(', ')}). Install chromium to check the build.`); return 2; }

    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'check-client-loads-'));
    const Server = await _serve(dist);
    const origin = `http://127.0.0.1:${Server.address().port}`;
    const Problems_ = [];
    let Browser_ = null, Cdp = null;
    try {
        Browser_ = await _launch(browser, profile);
        _Running.Child = Browser_.Child;
        Cdp = await _connect(Browser_.ws_url, Problems_);
        await Cdp.send('Runtime.enable');
        await Cdp.send('Page.enable');
        await Cdp.send('Page.navigate', { url: `${origin}/` });

        let children = 0;
        for (let waited = 0; waited < _RENDER_MS && !children && !Problems_.length; waited += 250) {
            await sleep(250);
            children = (await Cdp.evaluate("document.getElementById('root')?.childElementCount ?? 0")) ?? 0;
        }
        await sleep(_SETTLE_MS);
        if (!children) Problems_.push('blank page: #root never rendered anything');

        const Chunks_ = fs.readdirSync(path.join(dist, 'assets')).filter(f => f.endsWith('.js'));
        const Failed_ = await Cdp.evaluate(`Promise.all(${JSON.stringify(Chunks_)}.map(f =>
            import('/assets/' + f).then(() => null, e => f + ': ' + String(e).split('\\n')[0])))
            .then(r => r.filter(Boolean))`) ?? ['chunk import check returned nothing'];
        for (const failure of Failed_) Problems_.push(`chunk: ${failure}`);

        if (Problems_.length) {
            say(`FAILED — the built client does not load (${Problems_.length} problem(s)):`);
            for (const problem of [...new Set(Problems_)].slice(0, 20)) say(`  ${problem}`);
            return 1;
        }
        say(`OK — first screen rendered, ${Chunks_.length} chunks imported, no errors.`);
        return 0;
    } finally {
        Cdp?.Socket.close();
        if (Browser_?.Child && Browser_.Child.exitCode === null) {
            const exited = new Promise(resolve => Browser_.Child.once('exit', resolve));
            Browser_.Child.kill();
            await Promise.race([exited, sleep(5000)]);
        }
        Server.close();
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

const dist = process.argv[2];
if (!dist) { say('usage: check-client-loads.mjs <client/dist>'); process.exit(2); }
const Deadline = setTimeout(() => {
    say(`gave up after ${_DEADLINE_MS / 1000} s`);
    _Running.Child?.kill();
    process.exit(2);
}, _DEADLINE_MS);
_check(dist).then(code => { clearTimeout(Deadline); process.exit(code); },
                  error => { clearTimeout(Deadline); say(`could not check: ${error.message}`); process.exit(2); });
