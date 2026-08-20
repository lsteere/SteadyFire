// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// helpers.test.js
// ============================================================================
// See RoutineParam.test.js for the convention. These are the invariants of
// client/src/utils/helpers.js that other code silently depends on.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { toDisplayTemp, fromDisplayTemp } from '../client/src/utils/display.js';
import { isSystemRoutine } from '../client/src/utils/behavior.js';
import { commandLabel, paramValueLabel, argLabel, isSliderArg, argApplies } from '../client/src/utils/args.js';
import { pickToggleAttr, pickStateCommandAttr, stateCommandPressable } from '../client/src/utils/attributes.js';
import { deviceLabel, serviceLabel, compareLabels } from '../client/src/utils/labels.js';
import { newKey, serviceOnline, announceOffline, removeBlockReason, canRunInParallel } from '../client/src/utils/helpers.js';
import { AUTO_NAME_PREFIX, markAutoName, stripAutoName, productIdentity } from '../shared/Utils.js';
import { NAME as BRAND } from '../shared/Brand.js';

// The i18n lookup returns the key back when a string is unmapped, which is what
// makes commandLabel fall through to its spaced-words rule.
const t = (k) => k;

test('a key is never reused, whatever the prefix', () => {
    const prefixes = ['pr', 'sk', 'al', 'ak', 'ma'];
    const keys = [];
    for (let i = 0; i < 500; i++) keys.push(newKey(prefixes[i % prefixes.length]));
    assert.equal(new Set(keys).size, keys.length);
});

test('the counter is SHARED across prefixes — it does not restart per list', () => {
    // The bug this exists for: Do-schedule rows loaded from the server were
    // keyed by a per-mount useRef starting at 0, while rows added by the button
    // were keyed by a module counter — both spelling "pr-<n>". When the two
    // overlapped, patchRow edited two rows, deleteRow deleted two, and
    // expanding one opened both. A per-prefix counter reintroduces exactly that.
    const first = Number(newKey('pr').split('-')[1]);
    newKey('sk');
    newKey('al');
    const next  = Number(newKey('pr').split('-')[1]);
    assert.ok(next > first + 1,
        'a per-list counter would have handed "pr" the very next number again');
});

test('a key carries its prefix, which is a label and not an identity', () => {
    assert.match(newKey('pr'), /^pr-\d+$/);
    assert.notEqual(newKey('pr').split('-')[1], newKey('pr').split('-')[1]);
});

test('an identifier is spoken, not spelled', () => {
    // 'UnlockDoor' in front of a person is the thing the lock's own buttons
    // stopped doing; every string answer goes through the command rule.
    assert.equal(commandLabel('LockDoor', t), 'Lock Door');
    assert.equal(paramValueLabel('UnlockDoor', t), 'Unlock Door');
    assert.equal(commandLabel('', t), '');
});

test('a numeric answer passes through untouched', () => {
    // A setpoint is already readable — only strings are identifiers.
    assert.equal(paramValueLabel(73, t), 73);
    assert.equal(paramValueLabel(undefined, t), undefined);
});

// ============================================================================
// TEMPERATURE — the user's unit and the system's
// ============================================================================
// ★★ ONLY HALF THE PAIR EXISTED. Every surface converted Celsius OUT for
// display and nothing converted an answer back, so a setpoint typed as 71 was
// stored and sent as the number 71 — read by a Matter thermostat as 0.71 °C,
// refused by the device, and reported by nothing at all. The round trip is what
// has to hold, and it is asserted here because the failure is silent.

const F = { temperature: 'F' };
const C = { temperature: 'C' };

test('★★ a temperature survives the trip out and back', () => {
    assert.equal(Math.round(toDisplayTemp(fromDisplayTemp(71, F), F)), 71);
    assert.equal(Math.round(toDisplayTemp(fromDisplayTemp(66, F), F)), 66);
    assert.equal(toDisplayTemp(fromDisplayTemp(22, C), C), 22);

    // ★ THE BUG. 71 °F is not 71 °C, and the number that leaves the box for
    // storage must not be the one that was typed into it.
    assert.notEqual(fromDisplayTemp(71, F), 71);
    assert.equal(Math.round(fromDisplayTemp(71, F) * 100) / 100, 21.67);

    // A Celsius reader types the stored unit, so nothing moves.
    assert.equal(fromDisplayTemp(22, C), 22);
});

test('an empty or unreadable temperature is an absence, not a zero', () => {
    // '' from a cleared box must not store 0 °C — which is a real setpoint.
    assert.equal(fromDisplayTemp('', F), null);
    assert.equal(fromDisplayTemp(null, F), null);
    assert.equal(fromDisplayTemp('abc', F), null);
});

test("a stored answer is read back in the reader's own unit", () => {
    // Without the type, the same row reads "?=21.6667" — a number nobody typed.
    assert.equal(paramValueLabel(21.6667, t, F, 'temperature'), '71°F');
    assert.equal(paramValueLabel(21.6667, t, C, 'temperature'), '22°C');
    // Anything else is still printed as it stands.
    assert.equal(paramValueLabel(73, t, F, 'int8u'), 73);
});

test('service count never decides whether a device shows its vendor name', () => {
    // The bug: a YoLink leak sensor exposes two endpoints (leak + temperature)
    // and so took the multi-service branch, which reads product identity; a door
    // sensor on the SAME account exposes one and took the single-service branch,
    // which read only the endpoint type. One account, one vendor name, two
    // answers. The chain is now one chain, so both surface the vendor's name.
    const vendor = { vendor_name: 'YoLink', product_name: 'Hallway Door' };
    const leak = deviceLabel({ ...vendor, services: [
        { endpoint_type_name: 'WaterLeakDetector' }, { endpoint_type_name: 'TemperatureSensor' },
    ] });
    const door = deviceLabel({ ...vendor, services: [{ endpoint_type_name: 'ContactSensor' }] });
    assert.equal(door, leak);
    assert.match(door, /Hallway Door/);
});

test('a name the user typed outranks the vendor name, at any service count', () => {
    const vendor = { vendor_name: 'YoLink', product_name: 'Hallway Door', name: 'Back Door' };
    // The name rides on the DEVICE row either way. It used to ride on the SERVICE
    // when there was only one, which is the fork this whole change deleted — see
    // "a device and its ONLY service are named independently".
    assert.equal(deviceLabel({ ...vendor,
        services: [{ endpoint_type_name: 'ContactSensor' }] }), 'Back Door');
    assert.equal(deviceLabel({ ...vendor,
        services: [{ endpoint_type_name: 'WaterLeakDetector' }, { endpoint_type_name: 'TemperatureSensor' }] }),
        'Back Door');
    // And a service's own name is not consulted for it, ever.
    assert.equal(deviceLabel({ vendor_name: 'YoLink', product_name: 'Hallway Door',
        services: [{ endpoint_type_name: 'ContactSensor', name: 'Chime' }] }), 'YoLink Hallway Door');
});

test('a vendor with no product name is not an identity', () => {
    // Every YoLink node carries vendor_name "YoLink". Joining it unguarded
    // labelled an unnamed device "YoLink" — displacing a real answer with a
    // brand. With nothing to derive from, the generic marker is the answer, and
    // it matches AutoName's `fallback` for the device deriver so the text shown
    // before the first sweep is the text the sweep then stores.
    assert.equal(deviceLabel({ vendor_name: 'YoLink',
        services: [{ endpoint_type_name: 'ContactSensor' }] }), 'Device');
    assert.equal(deviceLabel({ vendor_name: 'YoLink', services: [
        { endpoint_type_name: 'WaterLeakDetector' }, { endpoint_type_name: 'TemperatureSensor' },
    ] }), 'Device');
});

test('a protocol-provided name distinguishes twins, in parentheses', () => {
    // Two speakers on one machine are both an Annunciator with no location, so
    // resolveLabel had nothing to separate them but an ordinal derived from a
    // cid hash — "Annunciator 1" / "Annunciator 2", where 1 and 2 mean nothing
    // to whoever plugged them in. The user already named both on the audio
    // device card, so the label borrows that.
    assert.equal(
        serviceLabel({ endpoint_type_name: 'Annunciator', provided_name: 'Kitchen Speaker' }),
        'Annunciator (Kitchen Speaker)',
    );
    // Distinct base labels are what keeps the ordinal away — the two must not
    // collapse back to one string.
    assert.notEqual(
        serviceLabel({ endpoint_type_name: 'Annunciator', provided_name: 'USB' }),
        serviceLabel({ endpoint_type_name: 'Annunciator', provided_name: 'HDMI' }),
    );
    // The type alone is still the label when no protocol offers a name — every
    // service that is not an audio output takes this path.
    assert.equal(serviceLabel({ endpoint_type_name: 'ContactSensor' }), 'Contact Sensor');
    assert.equal(serviceLabel({ endpoint_type_name: 'Annunciator', provided_name: null }), 'Annunciator');
});

test('a name the user typed replaces the borrowed one rather than joining it', () => {
    // Once they name the service, that IS the service. Appending the config name
    // would argue with the name they just chose, in their own UI.
    assert.equal(
        serviceLabel({ endpoint_type_name: 'Annunciator', provided_name: 'USB', name: 'Loud One' }),
        'Loud One',
    );
});

// ── auto-named services ─────────────────────────────────────────────────────
// A service that nobody has named now carries a STORED name the server derived,
// marked with "·" (shared/Utils.js). Two rules follow, and the second is the one
// that breaks quietly.

test('a derived service name is shown as it stands, marker and all', () => {
    // Same as a watch card: the glyph is how a user tells a name the system
    // wrote from one they typed, which is why the names are stored at all.
    assert.equal(
        serviceLabel({ endpoint_type_name: 'ContactSensor', name: `${AUTO_NAME_PREFIX}Contact Sensor` }),
        `${AUTO_NAME_PREFIX}Contact Sensor`,
    );
    // The computation stays as the fallback: a row created since the last sweep,
    // or one whose endpoint was not indexed when the sweep ran, still reads.
    assert.equal(serviceLabel({ endpoint_type_name: 'ContactSensor', name: null }), 'Contact Sensor');
});

test('a swept device and an unswept one label IDENTICALLY', () => {
    // ★★ THE INVARIANT THE WHOLE FEATURE RESTS ON. The client falls back to
    // productIdentity when a device has no stored name; the server DERIVES the
    // stored name from that same call. Let the two answer differently and the
    // seam shows immediately — a door sensor's page read "Hallway Door" while
    // its own rename box read "·Door Sensor", because the deriver replied with
    // the bare type where the display rule replies with the product identity.
    const svc = { endpoint_cid: 'Matter.1.2.1', endpoint_type_name: 'ContactSensor' };
    const unswept = { vendor_name: 'Eve', product_name: 'Door', services: [svc] };

    // What the server stores for that device, by the shared rule.
    const derived = markAutoName(productIdentity(unswept.vendor_name, unswept.product_name));
    const swept = { ...unswept, name: derived };

    assert.equal(deviceLabel(swept), `${AUTO_NAME_PREFIX}Eve Door`);
    assert.equal(stripAutoName(deviceLabel(swept)), deviceLabel(unswept));

    // A name they DID type still wins, marker or no marker.
    assert.equal(deviceLabel({ ...unswept, name: 'Tuna' }), 'Tuna');
});

test('a device and its ONLY service are named independently', () => {
    // ★ THE FORK THAT WAS DELETED. A device with one service used to answer with
    // THAT SERVICE'S name (deviceLabel) and be renamed by writing that service's
    // row (Device.setName), while the service in turn borrowed the VENDOR
    // identity instead of its own type (serviceIdentity's `sole` flag). One
    // string did duty as two names, which is why a single-service device could
    // never hold a name of its own — and why the card, the page hero and the
    // rename box could not show the device and the service as two things.
    //
    // Both levels answer from their own row now, and neither consults the other.
    const svc    = { endpoint_cid: 'Matter.1.2.1', endpoint_type_name: 'ContactSensor' };
    const device = { name: 'Front Door', vendor_name: 'Eve', product_name: 'Door', services: [svc] };

    assert.equal(deviceLabel(device), 'Front Door');
    assert.equal(serviceLabel(svc),   'Contact Sensor');

    // Sibling count changes NEITHER answer. Adding a second service used to flip
    // the device from its service's name to the product identity, and flip the
    // first service from the product identity to its type — two labels moving
    // because a THIRD thing was added.
    const twoUp = { ...device, services: [svc, { endpoint_cid: 'Matter.1.2.2', endpoint_type_name: 'OnOffLight' }] };
    assert.equal(deviceLabel(twoUp), 'Front Door');
    assert.equal(serviceLabel(svc),  'Contact Sensor');

    // An unnamed device falls to its hardware, never to a service's type.
    assert.equal(deviceLabel({ ...device, name: null }), 'Eve Door');
});

test('lists sort on the NAME, not on the marker in front of it', () => {
    // "·" sorts ahead of every letter. Sorted raw, the auto-named rows clump at
    // the top of the list — and once services name themselves that is most of
    // the device list, alphabetical in name only.
    const names = ['Zebra', `${AUTO_NAME_PREFIX}Contact Sensor`, 'Alpha', 'Tuna'];
    assert.deepEqual(
        [...names].sort(compareLabels),
        ['Alpha', `${AUTO_NAME_PREFIX}Contact Sensor`, 'Tuna', 'Zebra'],
    );
});

// ── pickToggleAttr ──────────────────────────────────────────────────────────
// The bug: a power switch is rendered from an attribute's FACETS, which say
// what the attribute is, not what can be done to it. A YoLink SpeakerHub has a
// real OnOff attribute and no stop — YoLink documents none — so it got a switch
// that turned it on and then threw "unsupported command Off" on the press meant
// to turn it off. Every filter that would have caught it (required_feature) was
// applied by the command listers and by nothing on the card.

const TOGGLE_FACETS = { earns_control: 1, type: 'boolean', value_category: 'mapped' };

test('a switch is only offered when it can go both ways', () => {
    const light = { ...TOGGLE_FACETS, state_commands: [
        { command_name: 'Off', state_value: 'False' }, { command_name: 'On', state_value: 'True' },
    ] };
    assert.equal(pickToggleAttr([light]), light);

    // The SpeakerHub: two commands, one destination. Both sound it; neither
    // silences it, so there is no second position for a switch to be in.
    const hub = { ...TOGGLE_FACETS, state_commands: [
        { command_name: 'On', state_value: 'True' }, { command_name: 'Play', state_value: 'True' },
    ] };
    assert.equal(pickToggleAttr([hub]), null);
});

test('an undeclared command list keeps its switch — absence is not a one-way street', () => {
    // ★ POLARITY. state_commands is derived only for a service's PRIMARY
    // cluster, so a type with no primary_cluster_id seeded carries none at all.
    // Reading that absence as "one-directional" would strip the power button off
    // every such service — a far bigger failure than the one being fixed.
    const unseeded = { ...TOGGLE_FACETS };
    assert.equal(pickToggleAttr([unseeded]), unseeded);
    assert.equal(pickToggleAttr([{ ...TOGGLE_FACETS, state_commands: null }])?.type, 'boolean');
});

// ── pickStateCommandAttr ────────────────────────────────────────────────────
// The bug: the two picks are a pair, and the SpeakerHub fell between them. The
// switch was correctly withheld (nothing can silence it), and the state control
// asked for MORE THAN ONE state — a rule inherited from the lock that
// introduced it. Once the server started collapsing On and Play into one
// button, "one state" became the hub's normal answer and it was left with no
// control at all.

test('a service with one reachable state still gets its button', () => {
    const hub = { ...TOGGLE_FACETS, is_primary: 1,
        state_commands: [{ command_name: 'Play', state_value: 'True' }] };
    assert.equal(pickToggleAttr([hub]), null);          // no stop — no switch
    assert.equal(pickStateCommandAttr([hub]), hub);     // but Play is still offered
});

// ── stateCommandPressable ───────────────────────────────────────────────────
// The sequel to the bug above, and the same shape: having WON its button, the
// hub then had it disabled. A state button is spent once its state is current —
// true for a lock, false for a speaker, and the catalog already said so with
// is_repeatable (migration 2016, the fix for a Play being dropped as
// already_in_state). The control simply never asked.

test('a repeatable command stays pressable in the state it produces', () => {
    const Play_ = { command_name: 'Play', state_value: 'True', is_repeatable: true };
    assert.equal(stateCommandPressable(Play_, true),  true);   // sounding — sound it again
    assert.equal(stateCommandPressable(Play_, false), true);
});

test('an ordinary state command is spent once its state is current', () => {
    const Lock_ = { command_name: 'LockDoor', state_value: 'Locked' };
    assert.equal(stateCommandPressable(Lock_, true),  false);  // already locked
    assert.equal(stateCommandPressable(Lock_, false), true);
});

test('an empty command list is the only thing that means no control', () => {
    const inert = { ...TOGGLE_FACETS, is_primary: 1, state_commands: [] };
    assert.equal(pickStateCommandAttr([inert]), null);
});

test('a service that can be switched keeps the switch and not both controls', () => {
    // pickStateCommandAttr yields to the toggle on purpose — an OnOff cluster
    // declares static state commands too, so without this a light would grow a
    // second, redundant control beside its power button.
    const light = { ...TOGGLE_FACETS, is_primary: 1, state_commands: [
        { command_name: 'Off', state_value: 'False' }, { command_name: 'On', state_value: 'True' },
    ] };
    assert.equal(pickStateCommandAttr([light]), null);
});

test('a container keeps its own name, whatever its members are', () => {
    // Groups and kits are abstract — no service may ever label them.
    assert.equal(deviceLabel({ is_group: true, name: 'Upstairs',
        vendor_name: 'YoLink', product_name: 'Hallway Door', services: [] }), 'Upstairs');
    assert.equal(deviceLabel({ is_kit: true, name: 'Garage',
        vendor_name: 'YoLink', product_name: 'Hallway Door', services: [] }), 'Garage');
});

// ── removeBlockReason ───────────────────────────────────────────────────────
// The bug: a device the server cannot unpair still opened the remove confirm
// dialog, which says "…from the fabric? This cannot be undone." The user read
// three false claims, pressed Remove, and only then got an error. A device that
// can't be removed must be refused BEFORE the dialog, not after.

test('a device that cannot be unpaired never reaches the confirm dialog', () => {
    assert.equal(removeBlockReason({ node_cid: 'YoLink.1.5', can_remove: false }),
        'devices.vendor_paired_msg');
});

test('a removable device is not blocked', () => {
    assert.equal(removeBlockReason({ node_cid: 'Matter.1.5', can_remove: true }), null);
});

test('the two refusals stay distinct — different fixes need different sentences', () => {
    // A bridged child on a protocol that CAN unpair is still bridge-blocked:
    // the bridge owns it, so the vendor sentence would send the user nowhere.
    assert.equal(removeBlockReason({ node_cid: 'Matter.1.5', bridge_cid: 'd-1', can_remove: true }),
        'devices.bridged_child_msg');
    // The bridge itself is a real node and removable.
    assert.equal(removeBlockReason({ node_cid: 'Matter.1.5', bridge_cid: 'd-1', is_bridge: 1, can_remove: true }),
        null);
});

test('only an explicit false blocks — groups and kits delete by their own command', () => {
    // Synthetic container rows carry no node_cid and no protocol, so the server
    // never stamps can_remove on them. Treating absent as false would have made
    // every group and kit undeletable.
    assert.equal(removeBlockReason({ is_group: true, device_cid: 'g-1' }), null);
    assert.equal(removeBlockReason({ is_kit: true, device_cid: 'k-1' }), null);
    assert.equal(removeBlockReason(null), null);
});

// ── argApplies ───────────────────────────────────────────────────────────────
// A command's argument list is static; whether an argument MEANS anything can
// depend on another argument. An annunciator's Play declares Duration, which is
// meaningless unless the chosen Urgency resolves to a sound that loops — the
// editor showed it unconditionally.

test('an argument with no condition always applies', () => {
    assert.equal(argApplies({ name: 'Repeat' }, {}), true);
    assert.equal(argApplies({ name: 'Repeat', applies_when: null }, { Urgency: 0 }), true);
});

test('a conditional argument applies only for the listed values', () => {
    const duration = { name: 'Duration', applies_when: { arg: 'Urgency', values: [3] } };
    assert.equal(argApplies(duration, { Urgency: 3 }), true);
    assert.equal(argApplies(duration, { Urgency: 0 }), false);
    // The rung below Emergency is the one that regressed: a chime cannot loop,
    // so a duration on it does nothing.
    assert.equal(argApplies(duration, { Urgency: 2 }), false);
});

test('UNSET is a value the rule decides, not a condition left unmet', () => {
    // Play with no Urgency still sounds — at SERIOUS — so "does Duration apply
    // while Urgency is blank" is the adapter's answer, not a default of ours.
    const not_when_blank = { applies_when: { arg: 'Urgency', values: [3] } };
    const also_when_blank = { applies_when: { arg: 'Urgency', values: [3, null] } };
    assert.equal(argApplies(not_when_blank, {}), false);
    assert.equal(argApplies(also_when_blank, {}), true);
    assert.equal(argApplies(also_when_blank, { Urgency: undefined }), true);
});

test('a malformed rule never hides an argument', () => {
    // Hiding a field the user needs is worse than showing one they do not: a
    // half-shipped rule must fail toward the form still being fillable.
    assert.equal(argApplies({ applies_when: {} }, {}), true);
    assert.equal(argApplies({ applies_when: { arg: 'Urgency' } }, {}), true);
    assert.equal(argApplies(null, {}), true);
});

// ── serviceOnline — a service is not its device ────────────────────────────
// The bug these exist for: a USB speaker unplugged from the Pi kept reading
// "online" on its card, because the host node it hangs off IS the server
// process and can never be offline. Nothing threw; the card just lied, and the
// speaker stayed pickable for an intruder routine.

test('a service on a live device is online only if the service is there too', () => {
    const device = { status: 1 };
    assert.equal(serviceOnline(device, { available: true }),  true);
    assert.equal(serviceOnline(device, { available: false }), false);
});

test('a missing `available` means AVAILABLE, never missing', () => {
    // ⚠ Every protocol but Local omits the field, and an older server omits it
    // everywhere. Reading absence as "unavailable" darkens every card in the
    // house — the loudest possible failure for the quietest possible cause.
    assert.equal(serviceOnline({ status: 1 }, {}),                      true);
    assert.equal(serviceOnline({ status: 1 }, { available: undefined }), true);
    assert.equal(serviceOnline({ status: 1 }, { available: null }),      true);
});

test('an offline device takes its services with it, however available they claim to be', () => {
    // The endpoint answer may only ever SUBTRACT. Letting it overturn the node
    // would resurrect a dark device one service at a time.
    assert.equal(serviceOnline({ status: 2 }, { available: true }), false);
    assert.equal(serviceOnline({ status: 2 }, {}),                  false);
});

test('out of service is not the same question as unreachable', () => {
    // `enabled: 0` is the user switching a service off on purpose. It is not a
    // fault and must not read as one — the card says so its own way.
    assert.equal(serviceOnline({ status: 1 }, { enabled: 0, available: true }), true);
});

test('a group/kit member carries its OWN device status, not the container\'s', () => {
    // A container card is a rollup of several different devices, so the member
    // brings its parent's status with it. Reading the container's would paint
    // every member with one device's state.
    const container = { status: 1 };
    assert.equal(serviceOnline(container, { status: 2, available: true }),  false);
    assert.equal(serviceOnline(container, { status: 1, available: false }), false);
    assert.equal(serviceOnline(container, { status: 1, available: true }),  true);
});

test('an unnamed device reads as its vendor and product together', () => {
    // ★ These two strings ARE the card's label when the user has not named the
    // device — deviceLabel falls through to the product identity, which joins
    // them. So they have to read as a phrase: "This Server" beside the vendor
    // made the card say "<brand> This Server".
    assert.equal(
        deviceLabel({ vendor_name: BRAND, product_name: 'Server',
                      services: [{ endpoint_type_name: 'Annunciator' },
                                 { endpoint_type_name: 'Annunciator' }] }),
        `${BRAND} Server`);
});

test("a user's own name still beats the product identity", () => {
    assert.equal(
        deviceLabel({ name: 'Hall', vendor_name: BRAND, product_name: 'Server',
                      services: [{ endpoint_type_name: 'Annunciator' },
                                 { endpoint_type_name: 'Annunciator' }] }),
        'Hall');
});

// ── announceOffline — who gets to say it ────────────────────────────────────

test('a reachable service never says "Offline", whatever is around it', () => {
    assert.equal(announceOffline(true, true,  true),  false);
    assert.equal(announceOffline(true, false, false), false);
});

test('a standalone card always speaks — nothing sits above it', () => {
    assert.equal(announceOffline(false, true,  true), true);
    assert.equal(announceOffline(false, false, true), true);
});

test('★ an embedded leaf speaks ONLY when its device is fine', () => {
    // The new case: an unplugged speaker on a host that cannot be offline. The
    // device header is telling the truth and still says nothing about it.
    assert.equal(announceOffline(false, true, false), true);
});

test('★ an embedded leaf stays QUIET when the whole device is dark', () => {
    // The header already says "Offline". Repeating it on every service row of a
    // dark multi-service device is the noise this rule exists to prevent — and
    // is what ungating the line outright would have caused.
    assert.equal(announceOffline(false, false, false), false);
});

test('a caller that passes nothing keeps its old silence', () => {
    // ⚠ The default is the safe direction. Every existing embedded call site
    // predates this argument, and defaulting the other way would have added a
    // line to every service row in the app at once.
    assert.equal(announceOffline(false), false);
});

// ── argLabel — the words above the box ──────────────────────────────────────

const SETTINGS = {};

test('an argument is titled by its own name, spaced', () => {
    assert.equal(argLabel({ name: 'Message', is_optional: true }, t, SETTINGS), 'Message');
    assert.equal(argLabel({ name: 'TransitionTime', is_optional: true }, t, SETTINGS),
                 'Transition Time');
});

test("★ the adapter's own wording replaces the name, and only the name", () => {
    // getArgLabel exists so a protocol can say something the identifier cannot —
    // here, that a spoken Message needs a TTS voice this host may not have. The
    // required marker and the unit are facts ABOUT the argument and still apply.
    assert.equal(
        argLabel({ name: 'Message', label: 'Message (Needs TTS to work)', is_optional: true },
                 t, SETTINGS),
        'Message (Needs TTS to work)');
    assert.equal(
        argLabel({ name: 'Message', label: 'Spoken', is_optional: false }, t, SETTINGS),
        'Spoken common.required');
});

test('a caller override still beats the descriptor', () => {
    assert.equal(
        argLabel({ name: 'Message', label: 'Message (Needs TTS to work)', is_optional: true },
                 t, SETTINGS, 'Say what'),
        'Say what');
});

test('★ a slider prints its value in the LABEL — but only once chosen', () => {
    // ⚠ An untouched slider rests on what would happen anyway. Printing that
    // number would report a default back to the user as a decision they made.
    const volume = { name: 'Volume', input_type: 'percent', min: 0, max: 100, is_optional: true };
    assert.equal(argLabel(volume, t, SETTINGS, undefined, 70), 'Volume (%) — 70');
    assert.equal(argLabel(volume, t, SETTINGS, undefined, 0),  'Volume (%) — 0');
    assert.equal(argLabel(volume, t, SETTINGS, undefined, undefined), 'Volume (%)');
    assert.equal(argLabel(volume, t, SETTINGS, undefined, null),      'Volume (%)');
});

test('a non-slider argument never grows a readout', () => {
    // The wheel and the number box show their own value; repeating it in the
    // label would be the same number twice, disagreeing while the user types.
    const repeat = { name: 'Repeat', input_type: 'integer', min: 0, max: 10, is_optional: true };
    assert.equal(argLabel(repeat, t, SETTINGS, undefined, 3), 'Repeat');
});

test('★ only a percent is a slider', () => {
    // A magnitude is set by feel; an exact quantity is not. percent100ths is
    // excluded by the same rule read the other way — its two decimals are the
    // whole reason it exists and a slider cannot express them.
    assert.equal(isSliderArg({ input_type: 'percent' }),        true);
    assert.equal(isSliderArg({ input_type: 'percent100ths' }),  false);
    assert.equal(isSliderArg({ input_type: 'integer' }),        false);
    assert.equal(isSliderArg({ input_type: 'enum' }),           false);
    assert.equal(isSliderArg(null),                             false);
});

// ── canRunInParallel — may the editor OFFER "Don't wait"? ───────────────────
// ★ It must agree with Routine._runsInParallel, which enforces the same two
// exclusions server-side. This half exists so the editor does not offer a
// promise the executor will refuse; it is not itself the enforcement.

const DEVICES = [
    { device_cid: 'Dev.lamp', services: [
        { endpoint_cid: 'Matter.fab.39.1', is_annunciator: false } ] },
    { device_cid: 'Dev.pi', services: [
        { endpoint_cid: 'Local.host.server.2910', is_annunciator: true } ] },
    { device_cid: 'Group.speakers', is_group: true, services: [
        { endpoint_cid: 'Matter.fab.39.1', is_annunciator: false },
        { endpoint_cid: 'Local.host.server.2910', is_annunciator: true } ] },
    { device_cid: 'Group.plugs', is_group: true, services: [
        { endpoint_cid: 'Matter.fab.32.1', is_annunciator: false } ] },
];

test("an ordinary target may decline to hold up the next line", () => {
    assert.equal(canRunInParallel({ action_type: 'command', target_cid: 'Matter.fab.39.1.6' }, DEVICES), true);
    // A target-less action (notify, run_routine) is ordinary too.
    assert.equal(canRunInParallel({ action_type: 'run_routine' }, DEVICES), true);
});

test("a NOISEMAKER may not — the output queue serialises it anyway", () => {
    assert.equal(canRunInParallel({ action_type: 'command', target_cid: 'Local.host.server.2910.6' }, DEVICES), false);
});

test("a group counts as a noisemaker when ANY member sounds", () => {
    // A mixed group still ends up behind a speaker's queue.
    assert.equal(canRunInParallel({ action_type: 'command', target_cid: 'Group.speakers' }, DEVICES), false);
    assert.equal(canRunInParallel({ action_type: 'command', target_cid: 'Group.plugs' },    DEVICES), true);
});

test('a delay may never — it would delay nothing', () => {
    assert.equal(canRunInParallel({ action_type: 'delay' }, DEVICES), false);
});

test('★ an unresolvable target is ALLOWED, so a flag already set is not silently lost', () => {
    // Devices still loading, or a device this client was never sent. Refusing
    // here would strip a flag the user set, on a page that looks fine.
    assert.equal(canRunInParallel({ action_type: 'command', target_cid: 'Matter.fab.99.1.6' }, DEVICES), true);
    assert.equal(canRunInParallel({ action_type: 'command', target_cid: 'Matter.fab.99.1.6' }, []), true);
    assert.equal(canRunInParallel({ action_type: 'command', target_cid: 'X' }, undefined), true);
    // No action type at all is not a row yet.
    assert.equal(canRunInParallel({}, DEVICES), false);
});

// ── User Created / System routine tabs ──────────────────────────────────────
// Migration 2036 converted the eighteen alerts, so fourteen system routines now
// sit in the routine list beside hand-authored ones — twelve entries became
// thirty. The tabs are what keep "the things I made" findable.

test('★ the two tabs PARTITION the list — nothing is shown twice or lost', () => {
    // The property that matters, and the one a filter typo breaks silently: a
    // routine missing from both tabs is invisible with no error anywhere.
    const List_ = [
        { routine_cid: 'Rout.a', system_key: null },
        { routine_cid: 'Rout.b', system_key: 'node.offline' },
        { routine_cid: 'Rout.c' },                              // never carried the field
        { routine_cid: 'Rout.d', system_key: 'matter.unreachable' },
    ];
    const user   = List_.filter(r => !isSystemRoutine(r));
    const system = List_.filter(r =>  isSystemRoutine(r));

    assert.equal(user.length + system.length, List_.length, 'every routine lands somewhere');
    assert.deepEqual(user.map(r => r.routine_cid),   ['Rout.a', 'Rout.c']);
    assert.deepEqual(system.map(r => r.routine_cid), ['Rout.b', 'Rout.d']);
});

test('★ a routine that never carried system_key is USER, not system', () => {
    // `!= null` not `!== null`. The column arrives as NULL from the server and
    // as undefined from any POJO built before 2036 — both mean "not system".
    // Tightening this to `!== null` would file every such routine under System,
    // where it cannot be deleted.
    assert.equal(isSystemRoutine({}), false);
    assert.equal(isSystemRoutine({ system_key: null }), false);
    assert.equal(isSystemRoutine({ system_key: undefined }), false);
    assert.equal(isSystemRoutine({ system_key: 'node.offline' }), true);
    // Not a crash on a missing record.
    assert.equal(isSystemRoutine(null), false);
    assert.equal(isSystemRoutine(undefined), false);
});
