// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// helpers.js
// ============================================================================
// Non-UI constants and pure utility functions shared across components.
//
// What is left here is what belongs to no one subject: the key minter, the card
// tap rule, the two reachability questions. Everything that DID have a subject
// now sits in a named sibling, and a call site should reach for that one:
//
//   display.js       values, temperatures, clocks and dates written for a person
//   labels.js        the name a person reads for a device / service / location
//   attributes.js    which attribute earns which role (headline, toggle, slider)
//   args.js          the words and widgets for a command and its arguments
//   behavior.js      what a watch or routine acts on, and what runs it
//   clusterState.js  folding a live attribute change into the loaded state
// ============================================================================

import { steersFlow } from '../../../shared/RoutineBlocks.js';
import { nodeCidOf } from '../../../shared/cid.js';
import { isEnabled } from '../../../shared/Utils.js';
import { usesSpeaker } from '../../../shared/Notify.js';

// What is WRONG with a watch or routine (dangling / offline target / does
// nothing) moved to shared/Broken.js once the SERVER needed the same answer for
// the System Monitor's Broken inventory. Import it from there — a rule with a
// caller on each side of the wire cannot live on one side of it.

/**
 * A unique key for one row of a buffered editor list.
 *
 * Every editor here holds its rows in state and identifies each by a `_key`:
 * it is what patch/delete match on, what `expanded` points at, and what React
 * reconciles on. Two rows sharing one key is not a cosmetic clash — patching
 * one patches both, deleting one deletes both, and expanding one expands both.
 *
 * ⚠ THE COUNTER IS MODULE-LEVEL AND SHARED BY EVERY PREFIX ON PURPOSE. Each
 * list used to mint from its own `useRef(0)`, which restarts on every mount
 * while the keyed rows live in state that OUTLIVES the mount — reopen an editor
 * and the counter hands out keys the surviving rows are already using. The
 * Do-schedule grid had it twice over: rows loaded from the server were keyed by
 * the page's per-mount ref and rows added by the button by this file's own
 * module counter, both spelling "pr-<n>", so adding a row eventually minted a
 * key an existing row already held and the two rows became one.
 *
 * One counter for the whole app means no two calls can ever return the same
 * string, whoever calls and however many times a component has remounted. The
 * prefix is a debugging label only — it carries no uniqueness.
 *
 * Mint in an event handler, an effect, or a state initializer. NEVER during
 * render: a fresh key every render remounts the row on every keystroke.
 *
 * @param {string} prefix - short tag naming the list, for readable DOM keys
 * @returns {string}
 */
let _keySeq = 0;
export function newKey(prefix) {
    return `${prefix}-${++_keySeq}`;
}

// i18n key per node status — resolve with t() at the usage site
// (helpers.js stays UI-framework-free, so it stores keys, not text).
export const STATUS_LABELS = {
    1: 'status.online',
    2: 'status.offline',
    3: 'status.removed',
    4: 'status.pending',
};

// Is this device a MEMBER CONTAINER — a group or a kit — rather than real
// hardware? The two flags are one question everywhere they are read, and the
// question has a name ("is this a container?") that neither flag carries on its
// own. Spelled out, it was the same disjunction in eighteen places.
export function isContainer(device) {
    return !!(device?.is_group || device?.is_kit);
}

/**
 * The kit a service is absorbed into, as a device POJO, or null. A picker that
 * can read a kit offers the kit in place of its members (design/Ranges_Design.md
 * §5.5), so a stored cid on a member reopens on its kit. One kit per service.
 *
 * @param {object[]} devices
 * @param {string}   endpoint_cid
 * @returns {object|null}
 */
export function kitOfMember(devices, endpoint_cid) {
    if (!endpoint_cid) return null;
    return (devices || []).find(d => d.is_kit
        && (d.members || []).some(m => m.endpoint_cid === endpoint_cid)) ?? null;
}

/**
 * The id a container keys one of its members by: a kit holds whole services
 * (endpoint_cid), a group holds one cluster of each (member_cluster_cid, which
 * the server annotates onto every group member).
 */
export function memberCidOf(container, svc) {
    return container?.is_kit ? svc?.endpoint_cid : svc?.member_cluster_cid;
}

/**
 * Does any group or kit in this list carry a service of the device a
 * DEVICE_UPDATED names?
 *
 * A container is a SERVER-BUILT projection: each member row (a kit: each
 * member's readings) is a COPY of the real service plus its parent device's chrome — name, location, response,
 * badges — taken when device.getAll assembled the list, and the container's own
 * status and response are rolled up from those copies. Patching the real device
 * in place cannot reach any of it, and re-deriving it here would be a second
 * copy of the server's rollup rules, so the only answer is to rebuild the list.
 *
 * ⚠ THE TEST IS WHAT THE EVENT TOUCHES, NOT WHICH FIELD IT CARRIES. This
 * arrived as "service_image changed, so kits need rebuilding" — one of the
 * copied fields named instead of the class of them — so a device MOVED TO
 * ANOTHER ROOM, renamed, or given a different response kept the old one on every
 * kit card until something else refetched. A field list here would be a third
 * copy of what the container builder copies, free to fall out of step with it.
 *
 * @param {object[]} devices - the loaded device list (real + synthetic)
 * @param {object}   data    - the DEVICE_UPDATED payload
 * @returns {boolean}
 */
export function containerHoldsDevice(devices, data) {
    // The services this event is about: the one it names, or — for a
    // device-level or node-level change — every service of the device it names.
    const touched = data?.endpoint_cid
        ? new Set([data.endpoint_cid])
        : new Set((devices || [])
            .filter(d => !isContainer(d) && (data?.device_cid
                ? d.device_cid === data.device_cid
                : !!data?.node_cid && d.node_cid === data.node_cid))
            .flatMap(d => (d.services || []).map(s => s.endpoint_cid)));

    if (touched.size === 0) return false;

    // A group's members are its services; a kit's are listed in `members` (its
    // one service is the kit itself).
    return (devices || []).some(d =>
        isContainer(d) && ((d.is_kit ? d.members : d.services) || []).some(s => touched.has(s.endpoint_cid)));
}

// Is anything about this device offline? A device card shows an Offline label
// for its own status, and — for a member container (group/kit), whose members
// are foreign services carrying their own `status` — for each offline member.
// A group's own status is "any member online", so a partly-offline group reads
// online at the container level while plainly showing offline members. This
// answers the question the user is actually asking when hunting for offline
// things: does this card have an Offline label anywhere on it?
// Plain devices' services carry no status (they inherit the device's), so the
// service pass is a no-op for them.
export function isOffline(device) {
    if (!device) return false;
    if (device.status !== 1) return true;
    return (device.services || []).some(svc => svc.status != null && svc.status !== 1);
}

// Importance levels — how much a physical device matters. The user's ONE
// required piece of severity configuration, declared per device and INHERITED
// by every watch, routine and alert that references it.
//
// This list is presentation only: the labels for the picker, in ascending
// order. It deliberately carries no color and no card status — those are
// derived from the severity matrix now (see shared/Severity.js), not declared
// per tier. Baking a color in here is exactly how the product ended up with
// six disagreeing status vocabularies.
//
// labelKey/descKey resolve with t() at the usage site (see STATUS_LABELS).
// ★ Migration 0021: these are RESPONSES, not abstract importance tiers. The
// user picks what should HAPPEN, in the words they would use, and that choice
// IS the severity level — there is no table in between any more. Order matters:
// it is the display order and it ascends, so the list reads as a ramp.
export const IMPORTANCE_LEVELS = [
    { key: 'ignore', labelKey: 'response.ignore_label', descKey: 'response.ignore_desc' },
    { key: 'show',   labelKey: 'response.show_label',   descKey: 'response.show_desc'   },
    { key: 'notify', labelKey: 'response.notify_label', descKey: 'response.notify_desc' },
    { key: 'wake',   labelKey: 'response.wake_label',   descKey: 'response.wake_desc'   },
];

/** Look up a response's presentation row, defaulting to Notify me. */
export function importanceLevel(key) {
    return IMPORTANCE_LEVELS.find(i => i.key === key) ?? IMPORTANCE_LEVELS[2];
}

// ── Card activation ─────────────────────────────────────────────────────────
// A tappable card is tapped AS A WHOLE: the hit target is the entire row, not
// just its text. That only works if the row-level handler ignores events that
// belong to a nested control, so this is the one definition of "this event
// isn't mine" — wrap a card/header handler in it instead of hanging the
// handler off an inner text node or making every child stopPropagation.
// Anything else that must not activate its card opts out with data-no-activate
// (e.g. an icon column hosting a live control).
const _CONTROL_SELECTOR = 'button, input, textarea, select, a, .drag-handle, [data-no-activate]';

// "I answer my own tap" — NOT the same claim as being a control. A name span
// that long-presses to rename must keep the row's tap handler off itself (the
// suppressed native click would otherwise fire both, or neither), but it is
// still ordinary row content as far as a SWIPE is concerned. Marking such a
// span as a control instead is what silently killed slide-to-delete on rows
// whose name spans the full width: the gesture never armed anywhere.
const _OWN_TAP_SELECTOR = '[data-own-tap]';

// Does this event start on a nested control rather than on the card itself?
// Shared by BOTH row-level gestures — the tap (cardActivate below) and the
// swipe (useSwipeRow's pointerdown). Keeping one selector for both is what lets
// a card stay swipeable across its whole surface: a child that must not swipe
// declares itself a control, instead of the child blanket-stopping pointerdown
// and killing the gesture over its empty space too.
export function isControlTarget(e) {
    // SVG/text targets still answer closest(); the guard is a no-op when the
    // event landed on plain card content.
    return !!e?.target?.closest?.(_CONTROL_SELECTOR);
}

export function cardActivate(handler) {
    if (!handler) return undefined;
    return (e) => {
        // A control's event isn't the card's, and neither is one that landed on
        // a child owning its own tap — but only the former blocks the swipe.
        if (isControlTarget(e) || e?.target?.closest?.(_OWN_TAP_SELECTOR)) return;
        handler(e);
    };
}

// nodeCidOf moved to shared/cid.js once the SERVER needed it too (resolving a
// record's targets to their nodes). Re-exported here so components keep
// importing cid helpers from one place rather than reaching past this module.
export { nodeCidOf };

// The endpoint_cid of a real device's first service — the landing target when a
// device is opened without a specific service (device header tap, deep link).
// The device page is retired, so a whole-device navigation resolves to a
// concrete service page here. Returns null if the node/device isn't loaded yet.
export function firstServiceEpFilter(devices, node_cid) {
    const dev = (devices || []).find(d => d.node_cid === node_cid);
    return (dev?.services || []).find(s => s.endpoint_type_name)?.endpoint_cid ?? null;
}

/**
 * Is this SERVICE reachable right now?
 *
 * Two independent facts, and a service needs both: its device has to answer
 * (`device.status`), and the service itself has to be there (`svc.available`).
 * The second is what a Pi speaker needs — the host is the process serving this
 * page and can never be offline, while the USB speaker it presents as a service
 * can be unplugged, and before this the card cheerfully read "online" for a
 * speaker with nothing connected to it.
 *
 * ⚠ ABSENT MEANS AVAILABLE. Every protocol but Local omits `available`, and an
 * older server omits it entirely; `!== false` is what keeps those reading as
 * online instead of silently darkening every card in the house.
 *
 * ⚠ NOT THE SAME QUESTION AS `enabled`. A service the user has taken out of
 * service is not unreachable — it is switched off on purpose, and the card says
 * so in its own way. Reachability only.
 *
 * @param {object} device - device POJO (needs status)
 * @param {object} svc    - service POJO (needs available)
 * @returns {boolean}
 */
export function serviceOnline(device, svc) {
    // A container member carries its OWN device status, because the card is a
    // rollup of several different devices rather than services of one.
    const deviceOnline = svc?.status != null ? svc.status === 1 : device?.status === 1;
    return deviceOnline && svc?.available !== false;
}

/**
 * May this routine action be marked "Don't wait"?
 *
 * ★ THE CLIENT HALF OF Routine._runsInParallel, and it must agree with it. The
 * server enforces the same two exclusions independently — a stale client or a
 * direct API write can store a flag the editor would never have offered — so
 * this exists to stop the editor OFFERING a promise the executor will refuse,
 * not to enforce anything.
 *
 * Two things can never run beside the next line:
 *
 *   · a `delay` — its whole meaning is "the next step starts later", which is a
 *     claim about the following line that a line running alongside it has no
 *     standing to make. A parallel delay would sleep and do nothing.
 *   · anything aimed at a NOISEMAKER — one output has one queue, so plays are
 *     serialised whatever the flag says. Marking it would not buy concurrency,
 *     only an ambiguous order that looks like a promise.
 *
 * A GROUP counts as a noisemaker when ANY member sounds: a mixed group still
 * ends up behind a speaker's queue.
 *
 * ⚠ AN UNRESOLVABLE TARGET IS ALLOWED, not refused. A target still loading, or
 * belonging to a device this client has not been sent, must not silently lose a
 * flag the user already set — and the executor is the one that actually decides.
 *
 * @param {object} action  - { action_type, target_cid }
 * @param {object[]} devices - device POJOs (groups included, via is_group)
 * @returns {boolean}
 */
export function canRunInParallel(action, devices) {
    if (!action?.action_type) return false;
    if (action.action_type === 'delay') return false;
    // An If, Else, End or Stop with error decides which steps run next, so
    // there is no "next" for it to not wait for. The server drops the flag too.
    if (steersFlow(action)) return false;

    // ⚠ A TELL SOMEONE STEP THAT SOUNDS IS AIMED AT A NOISEMAKER TOO, and it
    // does not say so through target_cid — the speaker rides in params, so the
    // cid check below cannot see it (Routine._executeNotify explains why it must
    // not). Same rule, asked of the channels: one output has one queue, so the
    // flag would buy no concurrency and only an ambiguous order.
    if (action.action_type === 'notify') {
        // The draft carries `channels`; a stored row carries them inside params.
        let channels = action.channels;
        if (!channels && typeof action.params === 'string') {
            try { channels = JSON.parse(action.params).channels; } catch { channels = null; }
        }
        return !usesSpeaker(channels ?? action.params?.channels);
    }

    const target_cid = action.target_cid;
    if (!target_cid) return true;

    for (const d of (devices || [])) {
        // A group's device_cid IS the target a group action stores, and its
        // `services` are the members' own POJOs — so both cases read the same
        // is_annunciator field off the same shape.
        if (d.is_group && d.device_cid === target_cid) {
            return !(d.services || []).some(s => s.is_annunciator);
        }
        for (const s of (d.services || [])) {
            // The action stores a CLUSTER cid; the service carries its endpoint.
            if (s.endpoint_cid && target_cid.startsWith(s.endpoint_cid + '.')) {
                return !s.is_annunciator;
            }
        }
    }
    return true;
}

/**
 * Should THIS card say "Offline", or has something above it already?
 *
 * ★ A standalone card has no header above it — it IS the device, or it is a
 * group/kit member drawing its own chrome — so it always speaks. An embedded
 * leaf sits under a device header that already carries the device's state, and
 * repeating "Offline" on every service row of a dark device was noise, which is
 * why the line used to be standalone-only outright.
 *
 * What changed is that a service can now be dark while its device is NOT: an
 * unplugged USB speaker on a host that, being the server process itself, cannot
 * be offline. The header is telling the truth and still says nothing about it,
 * so the leaf has to.
 *
 * ⚠ `deviceOnline` DEFAULTS TO FALSE — silence. Every caller that does not pass
 * it keeps exactly the behaviour it had, so no card in the app gains a line it
 * did not have before.
 *
 * @param {boolean} online       is this SERVICE reachable (see serviceOnline)
 * @param {boolean} deviceOnline is the device behind it reachable
 * @param {boolean} standalone   does this card draw its own device chrome
 * @returns {boolean}
 */
export function announceOffline(online, deviceOnline = false, standalone = false) {
    if (online) return false;
    return standalone ? true : !!deviceOnline;
}

/**
 * Why this device can't be removed, or null if it can. Returns an i18n key so
 * the caller shows the reason and skips the confirm dialog entirely.
 *
 * ★ The confirm dialog is not a safe place to explain a refusal. Its copy is
 * "…from the fabric? This cannot be undone." — three claims that are all false
 * for a device we can't unpair, and the user has to read them and press Remove
 * before anything tells them otherwise. A device that can't be removed should
 * never reach that dialog, which is how bridged children already work.
 *
 * Two independent reasons, deliberately not merged into one flag: they have
 * different fixes (remove the bridge vs. remove it in the vendor's app) and so
 * need different sentences.
 *
 *   bridged child → the bridge owns it; it has no pairing of its own.
 *   can_remove    → the adapter says this protocol can't unpair (see
 *                   ProtocolAdapter.can_remove_node). Only an explicit false
 *                   blocks: groups and kits are synthetic rows with no node and
 *                   no protocol, and they delete through their own commands.
 *
 * @param {object} device  - device object (from DEVICE_GET_ALL)
 * @returns {string|null} i18n key for the reason, or null if removable
 */
export function removeBlockReason(device) {
    if (!device) return null;
    if (device.bridge_cid && !device.is_bridge) return 'devices.bridged_child_msg';
    if (device.node_cid && device.can_remove === false) return 'devices.vendor_paired_msg';
    return null;
}

/**
 * WHICH RECORD OWNS THIS DEVICE'S OUT-OF-SERVICE FLAG — the second reachability
 * question about a device, and the sibling of removeBlockReason above: one rule,
 * read by the card's slide gesture AND by the detail page's footer, because the
 * two pointing at different flags is exactly the bug this was extracted for.
 *
 * ⚠ A BRIDGED CHILD DOES NOT OWN THE NODE'S FLAG. Its node row is the BRIDGE's,
 * shared with every sibling, so writing it from a child takes the bridge and all
 * its siblings out of service. With one service, the service's flag stands in —
 * "the device" and "the service" are the same object to the person looking at a
 * one-service card, and both silence the same single thing (see ★★ in
 * deviceGestures.js). With more than one there is nothing to stand in for it, so
 * the answer is "nothing": no such device exists yet, and inventing an aggregate
 * out of N service flags is deferred until one can be tested.
 *
 * A group or kit owns no flag either — members carry their own, on their own
 * cards — which is why the surfaces that CAN explain that (the card's slide)
 * hand the user a sentence instead.
 *
 * `enabled` is the owning record's flag, already read through isEnabled, so no
 * caller has to know which record it came from to ask whether it is on.
 *
 * @param {object}  device   - device POJO (is_group / is_kit / bridge_cid /
 *                             is_bridge / enabled)
 * @param {?object} sole_svc - this device's ONLY service, when it has exactly
 *                             one (the caller owns that count: it filters the
 *                             untyped services out first)
 * @returns {?{level: 'node'|'service', svc: ?object, enabled: boolean}}
 */
export function disableTarget(device, sole_svc = null) {
    if (!device) return null;
    if (isContainer(device)) return null;

    if (device.bridge_cid && !device.is_bridge) {
        return sole_svc
            ? { level: 'service', svc: sole_svc, enabled: isEnabled(sole_svc.enabled) }
            : null;
    }

    return { level: 'node', svc: null, enabled: isEnabled(device.enabled) };
}

// Strips URL wrappers from a raw QR scan value, returning just the MT: code.
export function extractSetupCode(raw) {
    const match = raw.match(/MT:[A-Z0-9.%-]+/i);
    return match ? match[0] : raw;
}
