// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// imports.test.js
// ============================================================================
// ★ Moving logic out of a .jsx file into its testable .js sibling is a refactor
// this codebase does deliberately and often (see the note at the bottom of
// _scheduleDoRow.js). It has one silent failure: the symbol moves, the file that
// still uses it never gets an import, and NOTHING catches it.
//
// Not the bundler — an undefined identifier is a runtime ReferenceError, so
// `vite build` succeeds. Not the type system — there isn't one. Not a page load —
// only the branch that renders the symbol throws. `DAY_LABELS` moved out of
// _timeSpec.jsx and the DayChips use of it went un-imported; the crash surfaced
// only when a user tapped "add a time-frame" on a NEW schedule, and it took the
// whole app down with it.
//
// So this asserts the module graph is consistent, by reading the source rather
// than importing it — which is why it can cover .jsx that `node --test` could
// never load.
//
// Two rules, both mechanical:
//   1. Every named import resolves to something the target actually exports.
//   2. No file references a name that some other module exports, without either
//      importing it or defining it itself.
//
// Rule 2 is a heuristic and could in principle false-positive. It is worth the
// risk because it is the only thing standing between this refactor and a black
// screen — but if it ever cries wolf, tighten the declaration forms below rather
// than deleting the test. It ran clean on the whole tree the day it was written.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT  = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = [path.join(ROOT, 'client', 'src'), path.join(ROOT, 'shared')];
// Rule 1 reads the server and the deploy scripts too: deploy/Verify.js imported
// a function that had moved, and every install and update of 0.11.0 would have
// skipped its checks. Rule 2's heuristic is client-shaped (App.Watch reads as a
// bare Watch), so it stays on ROOTS.
const IMPORT_ROOTS = [...ROOTS, path.join(ROOT, 'server'), path.join(ROOT, 'deploy')];

function sourceFiles(roots = ROOTS) {
    const out = [];
    for (const root of roots) {
        if (!fs.existsSync(root)) continue;
        (function walk(dir) {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const p = path.join(dir, e.name);
                if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); }
                else if (/\.(jsx?|mjs)$/.test(e.name)) out.push(p);
            }
        })(root);
    }
    return out;
}

// ⚠ TWO STRIPS, AND THE DIFFERENCE IS THE WHOLE POINT. Rule 2 scans for bare
// identifiers, so it drowns unless string/template literals go too — prose and
// data use words like "now" and "log" constantly, and every one is also an
// exported symbol somewhere. Rule 1 reads the SPECIFIER, which IS a string
// literal, so blanking literals leaves it nothing to match.
//
// It was written with one strip doing both, and rule 1 passed vacuously from the
// day it landed: `from './x.js'` became `from ''`, and the specifier pattern
// needs at least one character between the quotes. Deleting a file the whole
// client imports did not turn it red.
// ⚠ A `/*` THAT IS NOT A COMMENT IS THE HAZARD HERE, and this file has two of
// them. Prose writes globs ("artwork lives in images/icons/system/*.svg") and
// so does code (`import.meta.glob('.../system/*.svg')`). Matching /\*…\*/ across
// the whole text reads either one as an opening delimiter and swallows
// everything up to the next `*/` thousands of characters away — that cost
// Icons.jsx 86 of its 90 exports, invisibly, for both rules below.
//
// So: line comments per LINE, and block comments only where one OPENS a line,
// which is the only form this codebase writes them in. Neither can be started
// from inside a string.
// So block comments are matched only in the two forms this codebase opens them
// in — one starting a line (JSDoc) and a JSX `{/* … */}` — neither of which can
// begin inside a string. They go FIRST: stripping line comments first can eat a
// `*/` terminator off the end of a JSX comment and reopen the same swallow.
const stripComments = (s) => s
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, ' ')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}?/g, ' ')
    .split('\n').map(l => l.replace(/(^|[^:])\/\/.*$/, '$1')).join('\n');

const strip = (s) => stripComments(s)
    .replace(/`(?:\\[\s\S]|\$\{[^}]*\}|[^`\\])*`/g, '``')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""');

const IMPORT_RE = /^\s*import[\s\S]*?;/gm;
const rel       = (f) => path.relative(ROOT, f);

function readAll(roots) {
    const files = sourceFiles(roots);
    const raw   = new Map(files.map(f => [f, fs.readFileSync(f, 'utf8')]));
    const specs = new Map([...raw].map(([f, s]) => [f, stripComments(s)]));
    const src   = new Map([...raw].map(([f, s]) => [f, strip(s)]));
    // name -> the module(s) that export it
    const exported = new Map();
    for (const [f, s] of src) {
        for (const m of s.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) {
            if (!exported.has(m[1])) exported.set(m[1], new Set());
            exported.get(m[1]).add(f);
        }
    }
    return { src, specs, exported };
}

test('every named import resolves to a real export', () => {
    const { specs: src } = readAll(IMPORT_ROOTS);

    // Re-derive per-file export sets, including `export { … }` and defaults,
    // which the name index above deliberately ignores.
    const exportsOf = new Map();
    for (const [f, s] of src) {
        const set = new Set();
        for (const m of s.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) set.add(m[1]);
        for (const m of s.matchAll(/export\s*\{([^}]*)\}/g))
            for (const part of m[1].split(',')) {
                const n = part.trim().split(/\s+as\s+/).pop().trim();
                if (n) set.add(n);
            }
        if (/export\s+default/.test(s)) set.add('default');
        if (/export\s*\*/.test(s))      set.add('*');
        exportsOf.set(f, set);
    }

    const broken = [];
    for (const [f, s] of src) {
        for (const m of s.matchAll(/import\s+([^;]*?)\s+from\s+["'`]([^"'`]+)["'`]/g)) {
            const spec = m[2];
            if (!spec.startsWith('.')) continue;              // package, not ours
            const target = path.resolve(path.dirname(f), spec);
            if (!fs.existsSync(target)) { broken.push(`${rel(f)} imports missing file ${spec}`); continue; }
            const ex = exportsOf.get(target);
            if (!ex || ex.has('*')) continue;                 // re-export barrel
            const named = m[1].match(/\{([^}]*)\}/);
            if (!named) continue;
            for (const part of named[1].split(',')) {
                const n = part.trim().split(/\s+as\s+/)[0].trim();
                if (n && !ex.has(n)) broken.push(`${rel(f)} imports { ${n} } from ${spec}, which does not export it`);
            }
        }

        // ★ A LAZY ROUTE IS AN IMPORT TOO. Every page in the app is reached by
        // `import('./pages/pageX.jsx')` inside React.lazy, which has
        // no `from` and so is invisible to the loop above. A wrong path there
        // builds clean and blanks the screen on the navigation that needs it —
        // no other check covers the one specifier that is only read at runtime.
        for (const m of s.matchAll(/\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
            const spec = m[1];
            if (!spec.startsWith('.')) continue;
            const target = path.resolve(path.dirname(f), spec);
            if (!fs.existsSync(target)) broken.push(`${rel(f)} lazy-imports missing file ${spec}`);
        }
    }
    assert.deepEqual(broken, [], `\n${broken.join('\n')}\n`);
});

test('no file uses a name another module exports without importing it', () => {
    const { src, exported } = readAll();
    const suspects = [];

    for (const [f, clean] of src) {
        const imported = new Set();
        for (const m of clean.matchAll(IMPORT_RE))
            for (const w of m[0].matchAll(/[A-Za-z0-9_$]+/g)) imported.add(w[0]);
        const body = clean.replace(IMPORT_RE, ' ');

        for (const [name, owners] of exported) {
            if (owners.has(f) || imported.has(name)) continue;
            if (!new RegExp(`\\b${name}\\b`).test(body)) continue;

            // Declared here under some other guise — not a missing import.
            if (new RegExp(`(?:const|let|var|function|class)\\s+${name}\\b`).test(body)) continue;
            if (new RegExp(`[{,(]\\s*${name}\\s*[,})=:]`).test(body)) continue;   // destructure / param
            if (new RegExp(`\\b${name}\\s*=>`).test(body)) continue;              // arrow param
            if (new RegExp(`:\\s*${name}\\b`).test(body)) continue;               // renamed destructure ({ of: severityOf })
            if (new RegExp(`\\b${name}\\s*=[^=]`).test(body)) continue;           // assignment or JSX prop name
            // Only ever seen as a property access (foo.name), never bare.
            if (new RegExp(`[.]${name}\\b`).test(body) && !new RegExp(`(?<![.\\w])${name}\\b`).test(body)) continue;

            suspects.push(`${rel(f)} uses ${name}, exported by ${[...owners].map(rel).join(', ')}`);
        }
    }
    assert.deepEqual(suspects, [], `\n${suspects.join('\n')}\n`);
});
