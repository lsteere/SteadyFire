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

// ★ Same shape as the route assertion above, for the same reason. `group` is
// which of the Monitor's two icon cards a subsystem draws on, and the Monitor
// renders what arrives — so a subsystem added without one silently lands on the
// host card, which is the "looked fine and was wrong" failure this file exists
// for. The client's fallback keeps an OLDER SERVER working; it is not a licence
// for this server to omit it.
test('every subsystem declares which Monitor card it belongs on', () => {
    for (const { key, group } of HealthMonitor.SUBSYSTEMS) {
        assert.ok(HealthMonitor.GROUPS.includes(group),
            `subsystem "${key}" has group ${JSON.stringify(group)}, not one of ${HealthMonitor.GROUPS.join('/')}`);
    }
    // Both cards must actually have something on them — a heading over nothing
    // is the state the Protocol card is conditionally rendered to avoid, and if
    // a group empties out the split itself has stopped being worth drawing.
    for (const group of HealthMonitor.GROUPS) {
        assert.ok(HealthMonitor.SUBSYSTEMS.some(S_ => S_.group === group),
            `no subsystem is in group "${group}"`);
    }
});

// The group has to survive the trip to the client, or the Monitor falls back to
// drawing every icon as a host resource and the split silently disappears.
test('getStatus ships the group with each row', () => {
    const Rows_ = HealthMonitor.prototype.getStatus.call({
        _status: Object.fromEntries(HealthMonitor.SUBSYSTEMS.map(S_ =>
            [S_.key, { configured: true, down: false, failures: 0 }])),
        _Gaps: {},
        _Network_Link: null,
    });
    assert.equal(Rows_.length, HealthMonitor.SUBSYSTEMS.length);
    for (const Row_ of Rows_) {
        assert.ok(HealthMonitor.GROUPS.includes(Row_.group),
            `row "${Row_.key}" reached the client with group ${JSON.stringify(Row_.group)}`);
    }
    assert.equal(Rows_.find(R_ => R_.key === 'matter').group, 'protocol');
    assert.equal(Rows_.find(R_ => R_.key === 'network').group, 'host');
});

test('an unroutable subsystem is inert, and an unknown key does not throw', () => {
    for (const key of _NO_ROUTE) {
        assert.equal(hasSubsystemRoute(key), false);
        assert.equal(subsystemRoute(key), null);
    }
    assert.equal(subsystemRoute('no_such_subsystem'), null);
    assert.equal(hasSubsystemRoute(undefined), false);
});
