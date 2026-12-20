// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// privateIdentifiers.test.js
// ============================================================================
// An example copied from this server into a comment or doc looks like any other
// example, builds clean, and ships in every release. Nothing else can see it:
// real fabric ids, MACs and vendor ids sat in the tree for months that way.
//
// Matches by SHAPE, so it holds no real value and can be committed. Examples
// must use the placeholders below, or a reserved range such as 192.0.2.x.
// Names in prose ("master bedroom") cannot be caught this way.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Third-party text, full of other people's addresses and hashes.
const SKIP = /(^|\/)(package-lock\.json|LICENSE\.md|THIRD_PARTY_LICENSES\.md)$|^licenses\//;

const RULES = [
    { kind: 'MAC address',     pattern: /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi,  allowed: /^aa[:-]bb[:-]cc[:-]/i },
    { kind: 'link-local IPv6', pattern: /\bfe80::[0-9a-f:]{4,}/gi,                  allowed: /^fe80::a8bb:ccff:/i },
    { kind: 'ULA IPv6',        pattern: /\bfd[0-9a-f]{2}:[0-9a-f:]{4,}/gi },
    { kind: 'private IPv4',    pattern: /\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b/g },
    { kind: 'YoLink id',       pattern: /\bd88b4c[0-9a-f]{10}\b/gi },
    { kind: 'YoLink fabric',   pattern: /\byolink\.[0-9a-f]{32}\b/gi },
    { kind: 'Matter fabric',   pattern: /\b\d{19,20}\b/g,                           allowed: /^(12345678901234567890|4611686018427388000)$/ },
    { kind: 'home path',       pattern: /\/home\/[a-z][a-z0-9_-]+/g },
    { kind: 'tailnet name',    pattern: /\b[a-z0-9-]+\.[a-z0-9-]+\.ts\.net\b/gi },
    { kind: 'email address',   pattern: /[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z.]{2,}/gi,  allowed: /^you@proton\.me$|@(example|ejemplo)\.com$/i },
];

// Tracked files plus new ones not yet committed; ignored files are nobody else's to read.
function repoFiles() {
    return execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8' })
        .split('\0')
        .filter(f => f && !SKIP.test(f) && fs.existsSync(path.join(ROOT, f)));
}

test('no real identifier from this server is in the repo', () => {
    const found = [];
    for (const file of repoFiles()) {
        const data = fs.readFileSync(path.join(ROOT, file));
        if (data.includes(0)) continue;     // binary
        const text = data.toString('utf8');
        for (const { kind, pattern, allowed } of RULES) {
            for (const match of text.matchAll(pattern)) {
                if (allowed?.test(match[0])) continue;
                const line = text.slice(0, match.index).split('\n').length;
                found.push(`${file}:${line}  ${kind}  ${match[0]}`);
            }
        }
    }
    assert.deepEqual(found, [], `Replace these with placeholders:\n${found.join('\n')}`);
});
