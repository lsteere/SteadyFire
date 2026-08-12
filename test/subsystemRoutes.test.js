// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// subsystemRoutes.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The bug these exist for: two of the eight System Monitor icons went
// nowhere. Whether an icon was tappable and where it led were kept in two
// different files — a `link: true` flag in _subsystemStatusStrip.jsx and a
// switch in App.jsx — so a subsystem was only reachable if both were edited.
// `local_audio` had the flag and no destination, which made it work from Server
// Config (which intercepts its own sections) and do nothing from Home; `email`
// had neither and was inert everywhere.
//
// The fix makes the flag DERIVED from the route table, which retires the
// "tappable but goes nowhere" half of that class outright — there is no longer
// a second place for it to disagree with. What a test still has to hold down is
// the half no amount of deriving can catch: a subsystem the server reports that
// nobody ever routed. Silence is what that looks like at the edit site, and
// silence is what these assertions break.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { SUBSYSTEM_ROUTE, _NO_ROUTE, subsystemRoute, hasSubsystemRoute }
    from '../client/src/utils/subsystemRoutes.js';
import { HealthMonitor } from '../server/classes/managers/HealthMonitor.js';

// ★ THE ASSERTION THAT WOULD HAVE CAUGHT IT. `email` was added to
// HealthMonitor.SUBSYSTEMS and given an icon, and nothing anywhere asked what
// tapping it should do. Adding a subsystem now fails here until that question
// is answered — either with a route, or by saying in _NO_ROUTE that there
// deliberately isn't one.
test('every subsystem the server reports is either routed or declared unroutable', () => {
    for (const { key } of HealthMonitor.SUBSYSTEMS) {
        const routed = hasSubsystemRoute(key);
        const declared_inert = _NO_ROUTE.includes(key);
        assert.ok(routed || declared_inert,
            `subsystem "${key}" has no route and is not in _NO_ROUTE — decide which`);
        assert.ok(!(routed && declared_inert),
            `subsystem "${key}" is both routed and declared unroutable`);
    }
});

// The reverse direction: a route to a subsystem the server does not report is a
// destination nothing can ever reach, which is how a key survives a rename.
test('no route names a subsystem that does not exist', () => {
    const Known_ = HealthMonitor.SUBSYSTEMS.map(S_ => S_.key);
    for (const key of [...Object.keys(SUBSYSTEM_ROUTE), ..._NO_ROUTE]) {
        assert.ok(Known_.includes(key), `"${key}" is not a HealthMonitor subsystem`);
    }
});

// ⚠ A row IS a pushPage descriptor, so a row with no page pushes a page with no
// key — a blank screen rather than a dead icon, which is worse than the bug
// this file is about.
test('every route names a page', () => {
    for (const [key, Route_] of Object.entries(SUBSYSTEM_ROUTE)) {
        assert.equal(typeof Route_.page, 'string', `"${key}" route has no page`);
        assert.ok(Route_.page.length > 0, `"${key}" route has an empty page`);
    }
});

// ★ The Server Config page decides whether to scroll in place or push a second
// copy of itself by asking whether the route is a SECTION of this page — see
// handleOpenSubsystem. A server_config route with no focus answers "no", so
// tapping the icon while already on Server Config would stack a duplicate of
// the page the user is looking at.
test('a route into Server Config names the section to scroll to', () => {
    for (const [key, Route_] of Object.entries(SUBSYSTEM_ROUTE)) {
        if (Route_.page !== 'server_config') continue;
        assert.ok(Route_.focus, `"${key}" opens Server Config without naming a section`);
    }
});

test('an unroutable subsystem is inert, and an unknown key does not throw', () => {
    for (const key of _NO_ROUTE) {
        assert.equal(hasSubsystemRoute(key), false);
        assert.equal(subsystemRoute(key), null);
    }
    assert.equal(subsystemRoute('no_such_subsystem'), null);
    assert.equal(hasSubsystemRoute(undefined), false);
});
