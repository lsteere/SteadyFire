// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Config.test.js — the runtime-secret contract
// ============================================================================
// ★ These exist because enabling YoLink from the UI BRICKED the server, and the
// cause was three copies of one fact disagreeing. Every assertion below is one
// of those disagreements, frozen:
//
//   1. The secret was declared in RUNTIME_SECRETS but never ROUTED to .env, so
//      write() deleted it on the way to disk. The save destroyed its own input.
//   2. ALLOWED_ENV_KEYS was a separate hand-written array missing
//      YOLINK_UAC_SECRET, so writeEnv() would have refused it anyway.
//   3. install.sh seeds `# YOLINK_UAC_SECRET=` and the upsert only matched
//      uncommented lines, so a real value landed BELOW a placeholder that looks
//      just as authoritative.
//   4. Persisting `enabled: true` with no secret produced a config the boot path
//      rejects — and `yolink` is a RESTART_KEY, so the process exited straight
//      into it and could not come back to be corrected.
// ============================================================================

import { test }   from 'node:test';
import assert     from 'node:assert/strict';

import {
    upsertEnvLine,
    secretsInPatch,
    withoutBlankSecrets,
    unbootableSections,
    ALLOWED_ENV_KEYS,
    RUNTIME_SECRETS,
} from '../server/classes/Config.js';

// The installer's seeded .env, verbatim from deploy/install.sh.
const SEEDED_ENV = [
    '# RapidFyer secrets — referenced from config.json, never stored there.',
    '# EMAIL_PASSWORD=',
    '# YOLINK_UAC_SECRET=',
    '',
].join('\n');

// ── upsertEnvLine ───────────────────────────────────────────────────────────

test('upsertEnvLine replaces the installer\'s COMMENTED placeholder', () => {
    const out = upsertEnvLine(SEEDED_ENV, 'YOLINK_UAC_SECRET', 'sec123');

    assert.match(out, /^YOLINK_UAC_SECRET=sec123$/m);
    // The bug: appending below the comment left both, and the placeholder reads
    // as authoritative sitting next to the real one.
    assert.doesNotMatch(out, /^#\s*YOLINK_UAC_SECRET=/m);
    assert.equal(out.match(/YOLINK_UAC_SECRET=/g).length, 1);
});

test('upsertEnvLine replaces an existing live value in place', () => {
    const out = upsertEnvLine('EMAIL_PASSWORD=old\nDB_PASSWORD=keep\n', 'EMAIL_PASSWORD', 'new');

    assert.match(out, /^EMAIL_PASSWORD=new$/m);
    assert.doesNotMatch(out, /old/);
    assert.match(out, /^DB_PASSWORD=keep$/m, 'must not disturb other keys');
});

test('upsertEnvLine prefers a live assignment over a commented one', () => {
    const content = '# DB_PASSWORD=\nDB_PASSWORD=real\n';
    const out     = upsertEnvLine(content, 'DB_PASSWORD', 'next');

    assert.match(out, /^DB_PASSWORD=next$/m);
    assert.equal(out.match(/^DB_PASSWORD=/gm).length, 1);
});

test('upsertEnvLine appends a missing key with one trailing newline', () => {
    const out = upsertEnvLine('EMAIL_PASSWORD=a\n', 'DB_PASSWORD', 'b');

    assert.equal(out, 'EMAIL_PASSWORD=a\nDB_PASSWORD=b\n');
});

test('upsertEnvLine refuses a value containing a line break', () => {
    // A newline ends the assignment and injects whatever follows as further env
    // lines — an arbitrary-variable write from a text field.
    assert.throws(() => upsertEnvLine('', 'DB_PASSWORD', 'a\nADMIN=1'), /line break/);
});

// ── the three-way agreement ─────────────────────────────────────────────────

test('every runtime secret is writable to .env', () => {
    // ★ The exact divergence that blocked the YoLink secret: ALLOWED_ENV_KEYS
    // was maintained by hand and did not list it, so writeEnv() refused the one
    // key the YoLink page needs most.
    for (const { env_key } of RUNTIME_SECRETS) {
        assert.ok(ALLOWED_ENV_KEYS.includes(env_key), `${env_key} must be writable`);
    }
});

test('a secret in a config patch is routed to .env', () => {
    // The YoLink page sends the secret inside the config patch, never via
    // SYSTEM_ENV_SET. If write() only strips, the value is silently discarded.
    const routed = secretsInPatch({ yolink: { enabled: true, uac_secret: 'sec123' } });

    assert.equal(routed.length, 1);
    assert.equal(routed[0].env_key, 'YOLINK_UAC_SECRET');
    assert.equal(routed[0].value, 'sec123');
});

test('an absent or blank secret does not erase a stored one', () => {
    // The page omits the field entirely unless the user retyped it.
    assert.equal(secretsInPatch({ yolink: { enabled: true } }).length, 0);
    assert.equal(secretsInPatch({ yolink: { uac_secret: '   ' } }).length, 0);
    assert.equal(secretsInPatch({}).length, 0);
});

test('a redacted blank secret is dropped rather than merged over the live one', () => {
    // CONFIG_GET redacts uac_secret to '' and the page round-trips the whole
    // section, so an unrelated edit would otherwise erase the running secret.
    const clean = withoutBlankSecrets({ yolink: { enabled: true, uac_secret: '' } });

    assert.equal('uac_secret' in clean.yolink, false);
    assert.equal(clean.yolink.enabled, true, 'the rest of the section survives');
});

test('withoutBlankSecrets does not mutate the caller\'s patch', () => {
    const patch = { yolink: { uac_secret: '' } };
    withoutBlankSecrets(patch);

    assert.equal(patch.yolink.uac_secret, '', 'routing still needs the original');
});

test('a real secret passes through the blank filter untouched', () => {
    const clean = withoutBlankSecrets({ yolink: { uac_secret: 'sec123' } });

    assert.equal(clean.yolink.uac_secret, 'sec123');
});

// ── the refusal that stops the brick ────────────────────────────────────────

test('enabling an adapter with no secret anywhere is refused', () => {
    const blocked = unbootableSections({ yolink: { enabled: true } }, {}, {});

    assert.equal(blocked.length, 1);
    assert.equal(blocked[0].section, 'yolink');
});

test('enabling is allowed when the secret rides along in the same save', () => {
    const blocked = unbootableSections(
        { yolink: { enabled: true, uac_secret: 'sec123' } }, {}, {});

    assert.equal(blocked.length, 0, 'the common path: type the secret and enable together');
});

test('enabling is allowed when the secret is already in the environment', () => {
    const blocked = unbootableSections(
        { yolink: { enabled: true } }, {}, { YOLINK_UAC_SECRET: 'stored' });

    assert.equal(blocked.length, 0);
});

test('a patch that leaves an adapter enabled still needs its secret', () => {
    // Editing any other YoLink field on an already-enabled adapter must not
    // sneak past the check — `enabled` falls through to the live config.
    const blocked = unbootableSections(
        { yolink: { uac_id: 'ua_x' } }, { yolink: { enabled: true } }, {});

    assert.equal(blocked.length, 1);
});

test('disabling is never refused', () => {
    assert.equal(unbootableSections({ yolink: { enabled: false } }, {}, {}).length, 0);
});

test('sections with no enabled flag can never be refused', () => {
    // email and db carry secrets but no on/off switch — the rule is generic and
    // must not invent a gate for them.
    const blocked = unbootableSections({ email: { host: 'x' } }, { email: {} }, {});

    assert.equal(blocked.length, 0);
});
