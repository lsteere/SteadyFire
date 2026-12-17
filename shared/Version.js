// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// VERSION PRECEDENCE — semver §11
// ============================================================================
// Whether one release outranks another: the update check (App.UpdateCheck)
// and the Helper app's too-old check ask it.
//
// ⚠ Every version we ship is a PRERELEASE ("0.2.0-alpha"), so the prerelease
// rules here are the ordinary path, not an edge case.
//
// The parser this replaces split on '.' and ran all three fields through
// Number(), which turned "0-alpha" into NaN. Since NaN !== NaN, an IDENTICAL
// patch field read as "these differ", and the NaN > NaN that followed answered
// false — so 0.2.0-alpha → 0.2.1-alpha reported NOT newer. A patch-level alpha
// release therefore left every installed box on a dark update badge, with no
// error logged anywhere to say why. Nothing about a silent false is debuggable,
// which is why this now implements the real rules instead of approximating them.
//
// The four rules, in the order applied below:
//   1. major, minor, patch compared numerically;
//   2. a version WITH a prerelease ranks BELOW the same version without one
//      (1.0.0-alpha < 1.0.0) — this is what makes a final release an upgrade
//      from every alpha of it;
//   3. otherwise dot-separated prerelease identifiers, left to right: numeric
//      ones compared as numbers, alphanumeric ones as ASCII, numeric ranking
//      below alphanumeric, and a longer list winning a tie of prefixes
//      (1.0.0-alpha < 1.0.0-alpha.1);
//   4. build metadata (+sha) carries no precedence and is discarded.
// ============================================================================

function _parseVersion(v) {
    // Tolerate the leading "v" of a git tag, and drop build metadata (rule 4).
    const text  = String(v).trim().replace(/^v/, '').split('+')[0];
    const dash  = text.indexOf('-');
    const core  = dash === -1 ? text : text.slice(0, dash);
    const pre   = dash === -1 ? ''   : text.slice(dash + 1);
    const parts = core.split('.').map(n => Number.parseInt(n, 10));

    return {
        // A non-numeric or absent field reads as 0 rather than NaN, so an
        // unparseable version compares as 0.0.0 instead of poisoning every
        // comparison it touches.
        core: [0, 1, 2].map(i => (Number.isInteger(parts[i]) ? parts[i] : 0)),
        pre:  pre === '' ? [] : pre.split('.'),
    };
}

// -1 / 0 / 1, comparing two prerelease identifier lists (rules 2 and 3).
function _comparePrerelease(a, b) {
    if (a.length === 0 && b.length === 0) return 0;
    if (a.length === 0) return  1;          // a is final, b is a prerelease of it
    if (b.length === 0) return -1;

    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const x = a[i];
        const y = b[i];
        if (x === undefined) return -1;     // shorter list loses a tie of prefixes
        if (y === undefined) return  1;

        const xIsNum = /^\d+$/.test(x);
        const yIsNum = /^\d+$/.test(y);
        if (xIsNum && yIsNum) {
            if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
        } else if (xIsNum !== yIsNum) {
            return xIsNum ? -1 : 1;         // numeric ranks below alphanumeric
        } else if (x !== y) {
            return x < y ? -1 : 1;          // ASCII order
        }
    }
    return 0;
}

function _compareVersions(a, b) {
    const pa = _parseVersion(a);
    const pb = _parseVersion(b);
    for (let i = 0; i < 3; i++) {
        if (pa.core[i] !== pb.core[i]) return pa.core[i] < pb.core[i] ? -1 : 1;
    }
    return _comparePrerelease(pa.pre, pb.pre);
}

// "Is b newer than a" — a is what is installed, b is what is on offer.
// Argument order is (b, a) deliberately: _compareVersions answers "does the
// first outrank the second", so this reads as "b outranks what is installed".
// The idiomatic _compareVersions(a, b) < 0 says the same thing with a sign that
// is one slip away from being silently inverted, and a silent inversion here is
// invisible — it just shows an update that does not exist, or hides one.
export function isNewerVersion(a, b) {
    if (!a || !b) return false;
    return _compareVersions(b, a) > 0;
}
