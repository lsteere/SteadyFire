// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// deviceGestures.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// Slide-to-delete was dead on the Groups and Kits tabs. cardDevice.jsx nulled
// ONE `gestures` variable for a member container — correct for the rows inside
// it, wrong for the header — and the header read the same variable, so the
// container's own delete went with it. The SwipeRow was rendered
// `disabled={true}` and nothing looked broken: no error, no warning, just a
// card that ignored the gesture. pageDevices' entire is_group/is_kit delete
// branch was unreachable.
//
// The assertion that would have caught it is the first one below.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { headerSwipeFor, rowsSlideWithin } from '../client/src/utils/deviceGestures.js';

const Swipe_ = {
    onDelete:                  () => 'deleted',
    onToggleDevice:            () => 'toggled-device',
    onToggleService:           () => 'toggled-service',
    onDisableContainerBlocked: () => 'explained',
};

test('a group or kit header offers delete', () => {
    // The bug. No member's card can remove the container — deleting a member is
    // not deleting the group — so if the header does not offer it, nothing does.
    for (const Container_ of [{ is_group: true }, { is_kit: true }]) {
        const Header_ = headerSwipeFor(Container_, Swipe_);
        assert.ok(Header_, 'container header got no gesture at all');
        assert.equal(Header_.onDelete, Swipe_.onDelete);
    }
});

test('a group or kit header sets no out-of-service flag, but answers the slide', () => {
    // The half of the container rule that IS true: no collective on/off, so
    // there is no flag for the header to carry. Fixing delete must not smuggle
    // this back in — a group has no `enabled` of its own to read.
    //
    // It still answers the gesture, though: a card that refuses to move reads as
    // broken rather than as an answer, so the blocked handler must be there to
    // say where the flag actually lives.
    for (const Container_ of [{ is_group: true }, { is_kit: true }]) {
        const Header_ = headerSwipeFor(Container_, Swipe_);
        assert.equal(Header_.onDisable, undefined);
        assert.equal(Header_.onEnable,  undefined);
        assert.equal(Header_.onBlockedDisable, Swipe_.onDisableContainerBlocked);
    }
});

test('nothing inside a group or kit slides', () => {
    // Members are foreign leaves borrowed from other cards, and a leaf's
    // out-of-service flag belongs where the leaf lives. This is the rule the
    // header must NOT share.
    assert.equal(rowsSlideWithin({ is_group: true }), false);
    assert.equal(rowsSlideWithin({ is_kit:   true }), false);
    assert.equal(rowsSlideWithin({ node_cid: 'Matter.1.2' }), true);
});

test('a multi-service bridged child header offers delete but not out of service', () => {
    // Same shape as a container, different reason: the NODE's flag belongs to
    // the bridge, shared with every sibling, so with several services the only
    // flags that mean anything are the rows' own.
    const Header_ = headerSwipeFor({ bridge_cid: 'Matter.1.9', enabled: 1 }, Swipe_);
    assert.equal(Header_.onDelete,  Swipe_.onDelete);
    assert.equal(Header_.onDisable, undefined);
    assert.equal(Header_.onEnable,  undefined);
});

test('a ONE-service bridged child header carries that service out of service', () => {
    // The device and the service are the same object to the person looking at
    // it, so the card must answer like any other one-service card. What comes up
    // is the SERVICE's flag routed through onToggleService — never the node's,
    // which would take the bridge and every sibling with it.
    const Svc_ = { endpoint_cid: 'Matter.1.9.2', enabled: 1 };
    const On_  = headerSwipeFor({ bridge_cid: 'Matter.1.9', enabled: 1 }, Swipe_, Svc_);
    assert.equal(On_.onDelete, Swipe_.onDelete);
    assert.equal(On_.onEnable, undefined, 'an in-service leaf offered Enable');
    assert.equal(On_.open,     false);
    assert.equal(On_.onDisable(), 'toggled-service', 'wrong level: not the service flag');

    const Off_ = headerSwipeFor({ bridge_cid: 'Matter.1.9' }, Swipe_, { ...Svc_, enabled: 0 });
    assert.equal(Off_.onDisable, undefined, 'an out-of-service leaf offered Disable');
    assert.equal(Off_.open,      true);
    assert.equal(Off_.onEnable(), 'toggled-service');

    // A container is NOT included even holding exactly one member: a member is a
    // foreign leaf whose flag lives on its own card, so there is nothing to
    // bring up. Only the bridged case collapses.
    const Group_ = headerSwipeFor({ is_group: true }, Swipe_, Svc_);
    assert.equal(Group_.onDisable, undefined);
    assert.equal(Group_.onEnable,  undefined);
});

test('an ordinary device header carries delete and its own out-of-service flag', () => {
    const Enabled_ = headerSwipeFor({ node_cid: 'Matter.1.2', enabled: 1 }, Swipe_);
    assert.equal(Enabled_.onDelete,  Swipe_.onDelete);
    assert.equal(Enabled_.onDisable, Swipe_.onToggleDevice);
    assert.equal(Enabled_.onEnable,  undefined, 'an enabled device offered Enable');
    assert.equal(Enabled_.open,      false);

    // Already out of service: the slide reads back the other way and the row
    // sits open, which is what shows the state at rest.
    const Disabled_ = headerSwipeFor({ node_cid: 'Matter.1.2', enabled: 0 }, Swipe_);
    assert.equal(Disabled_.onEnable,  Swipe_.onToggleDevice);
    assert.equal(Disabled_.onDisable, undefined, 'a disabled device offered Disable');
    assert.equal(Disabled_.open,      true);
});

test('a card given no swipe handlers gets no gesture', () => {
    // pageHome and the standalone-service renderings pass nothing; the header
    // must come back null rather than an object of undefineds, because the
    // component reads `disabled={!headerSwipe}`.
    assert.equal(headerSwipeFor({ is_group: true }, null),  null);
    assert.equal(headerSwipeFor({ node_cid: 'x' },  false), null);
    // A container whose delete is missing is the same case — an object holding
    // only `onDelete: undefined` would arm a gesture that does nothing.
    assert.equal(headerSwipeFor({ is_group: true }, { onToggleDevice: () => {} }), null);
});
