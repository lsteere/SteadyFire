// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// NETWORK
// ============================================================================
// Link-layer probing of a node, by the MAC on its `node.hardware_id`.
//
// ★★ WHY THIS EXISTS. A LAN node can be perfectly alive and still unreachable
// to its protocol, because the failure is on OUR side of the wire: when this
// host's IPv6 neighbour entry for the device goes FAILED, the KERNEL drops
// outbound packets before they reach the air. Nothing on the protocol transport
// can see that, and nothing sent over it can repair it — the packets never
// leave. Measured 2026-09-07: a Wi-Fi plug answered ICMP on IPv4, link-local
// IPv6 and global IPv6 with no loss, and was advertising itself on mDNS, while
// matterjs-server had sent 152 unanswered CASE handshakes to it over 4h45m.
//
//   fe80::a8bb:ccff:fe00:1 dev wlan0                             FAILED
//   fe80::a8bb:ccff:fe00:2 dev wlan0 lladdr aa:bb:cc:00:00:02 REACHABLE  ← sibling
//
// ⚠ THIS IS WHY POWER-CYCLING A DEVICE "FIXES" IT. Re-joining the network makes
// it send a gratuitous ARP / unsolicited neighbour advertisement, which flushes
// the stale entry HERE. The device was never at fault; the cache was.
//
// ★ Deliberately protocol-agnostic and deliberately NOT in an adapter: ICMP is
// not Matter, and a node is addressed here by its MAC, which every LAN protocol
// has and no cloud protocol does. A protocol with no hardware_id gets a no-op
// for free rather than an exception to write.
//
// Also the one read of this host's IPv6 routing table (hasIpv6Route) and of
// its IPv6 addresses (hasIpv6Address).
// ============================================================================

import { exec }      from 'child_process';
import { readFile }  from 'fs/promises';
import { promisify } from 'util';

import { log } from '../../../shared/Utils.js';

const execAsync = promisify(exec);

// One packet, short deadline. This runs per offline node on the re-check timer,
// so the whole probe has to cost less than the interval it rides on.
const _PING_COUNT      = 1;
const _PING_TIMEOUT_S  = 2;

// A six-byte MAC and nothing else. Length IS the medium: six bytes is Wi-Fi or
// ethernet and sits on our LAN, eight is a Thread EUI-64 reached through the
// border router, where this host holds no neighbour entry to go stale. Also the
// injection guard — every address below is built from these validated hex
// pairs, never from free text.
const _MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;

// Addresses parsed back out of `ip neigh`. Hex, dots, colons; nothing that can
// escape an argument.
const _ADDR = /^[0-9a-fA-F.:]+$/;

// Interface names, likewise. Everything here is interpolated into a shell
// command, so each piece is checked against what it is ALLOWED to look like
// rather than scrubbed for what it must not contain.
const _IFACE = /^[A-Za-z0-9_.-]{1,15}$/;

// The kernel's routing table: readable unprivileged, no shell, no `ip`. Columns
// are destination, prefix length, source, source length, next hop, metric,
// refcount, use, flags, device.
const _IPV6_ROUTES = '/proc/net/ipv6_route';
const _RTF_REJECT  = 0x0200;

// The kernel's IPv6 addresses, one per line, interface name last.
const _IPV6_ADDRESSES = '/proc/net/if_inet6';

/**
 * The IPv6 link-local address a MAC takes under EUI-64.
 *
 * ★ DERIVED, NOT LOOKED UP, and that is the whole point: the broken entry is
 * the one with no `lladdr` on it —
 *
 *   fe80::a8bb:ccff:fe00:1 dev wlan0 FAILED     ← no lladdr to match on
 *
 * so searching the neighbour table by MAC finds every address EXCEPT the one
 * that is wedged. Deriving it reconstructs exactly that address.
 *
 * ⚠ Best-effort: a device using RFC 7217 stable-privacy IIDs has a link-local
 * that its MAC does not predict. Then this address simply belongs to nobody and
 * the ping goes unanswered, which costs one packet — the table-derived
 * addresses below still get probed. (The same asymmetry noted in the unit
 * identity notes: a MAC predicts an EUI-64 link-local, a link-local does not
 * identify a unit.)
 *
 * @param {string} mac  validated six-byte MAC
 * @returns {string} e.g. "fe80::a8bb:ccff:fe00:0001"
 */
function _linkLocalOf(mac) {
    const b = mac.toLowerCase().split(':');
    // Flip the universal/local bit, then split the OUI from the NIC half with
    // the ff:fe that makes a 48-bit MAC into a 64-bit interface identifier.
    const flipped = (parseInt(b[0], 16) ^ 0x02).toString(16).padStart(2, '0');
    const eui = [flipped, b[1], b[2], 'ff', 'fe', b[3], b[4], b[5]];
    return 'fe80::' +
        `${eui[0]}${eui[1]}:${eui[2]}${eui[3]}:${eui[4]}${eui[5]}:${eui[6]}${eui[7]}`;
}

/**
 * Every address the kernel currently associates with this MAC, plus the
 * interface they sit on. Read in ONE call and filtered here rather than with
 * `ip neigh show` per address, because the addresses are what we are trying to
 * discover.
 *
 * @returns {Promise<{addresses: string[], iface: string|null}>}
 */
async function _knownAddresses(mac) {
    const addresses = [];
    let   iface     = null;

    try {
        const { stdout } = await execAsync('ip neigh show');
        for (const line of stdout.split('\n')) {
            // "<addr> dev <iface> lladdr <mac> <STATE>"
            const m = line.match(/^(\S+)\s+dev\s+(\S+)\s+lladdr\s+(\S+)/);
            if (!m || m[3].toLowerCase() !== mac.toLowerCase()) continue;
            if (!_ADDR.test(m[1])) continue;
            addresses.push(m[1]);
            if (_IFACE.test(m[2])) iface ??= m[2];
        }
    } catch {
        // No `ip`, or it failed. The derived link-local still gets probed if we
        // can name an interface for it — see the caller.
    }

    return { addresses, iface };
}

/** The interface carrying the default route, as the scope of last resort. */
async function _defaultIface() {
    try {
        const { stdout } = await execAsync('ip route show default');
        const iface = stdout.match(/\bdev (\S+)/)?.[1] ?? null;
        return iface && _IFACE.test(iface) ? iface : null;
    } catch {
        return null;
    }
}

/**
 * The interface this host's default route leaves by, or null with no such route.
 *
 * @returns {Promise<string|null>}
 */
export async function defaultRouteInterface() {
    try {
        const { stdout } = await execAsync('ip route show default', { timeout: 3000 });
        return stdout.match(/\bdev\s+(\S+)/)?.[1] ?? null;
    } catch {
        return null;
    }
}

/**
 * Does this host have a route to exactly this IPv6 prefix? Exact, so the default
 * route — which would carry the packets somewhere that cannot deliver them —
 * never counts.
 *
 * @param {string} prefix_hex  the prefix as bare hex, e.g. "fd78768423140001"
 * @param {number} length      its length in bits
 * @returns {Promise<boolean|null>} null = the table cannot be read (no IPv6)
 */
export async function hasIpv6Route(prefix_hex, length) {
    const destination = prefix_hex.toLowerCase().padEnd(32, '0');
    const bits        = length.toString(16).padStart(2, '0');

    let table;
    try {
        table = await readFile(_IPV6_ROUTES, 'utf8');
    } catch {
        return null;
    }
    return table.split('\n').some(line => {
        const Fields_ = line.trim().split(/\s+/);
        return Fields_[0] === destination && Fields_[1] === bits
            && (parseInt(Fields_[8], 16) & _RTF_REJECT) === 0;
    });
}

/**
 * Does this interface have any IPv6 address at all?
 *
 * ★ ANY, NOT A GLOBAL ONE. A house whose router hands out no IPv6 still has a
 * link-local on every interface, and Matter on the LAN runs on exactly that —
 * so only an interface with NONE is broken. That is what NetworkManager leaves
 * behind when it switches IPv6 off after a link drop (see ensure_lan_ipv6 in
 * deploy/_lib.sh): IPv4 comes back, this stays empty.
 *
 * Read from /proc/net/if_inet6 (address, index, prefix length, scope, flags,
 * name): unprivileged, no shell.
 *
 * @param {string} iface
 * @returns {Promise<boolean|null>} null = no IPv6 in this kernel at all, which
 *   is a deliberate build or boot choice rather than a lost address
 */
export async function hasIpv6Address(iface) {
    let table;
    try {
        table = await readFile(_IPV6_ADDRESSES, 'utf8');
    } catch {
        return null;
    }
    return table.split('\n').some(line => line.trim().split(/\s+/)[5] === iface);
}

/**
 * Probe a node at the IP layer to force the kernel to re-resolve its
 * link-layer address.
 *
 * ★★ THE REPAIR IS THE SIDE EFFECT, NOT THE ANSWER. Sending to a FAILED
 * neighbour is what drives it back through resolution, so the value here is
 * that the packets go out at all — the boolean is only for logging. Callers
 * MUST NOT use it to decide a node is up: it says an IP stack answered, which
 * is a strictly weaker claim than the protocol one, and the whole bug being
 * fixed is a device that answers ICMP while its protocol session cannot form.
 *
 * @param {object} app
 * @param {string|null} hardware_id  node.hardware_id — a MAC, or null
 * @returns {Promise<boolean|null>} true/false if probed, null if not applicable
 */
export async function refreshNeighbor(app, hardware_id) {
    if (!hardware_id || !_MAC.test(hardware_id)) return null;

    const { addresses, iface } = await _knownAddresses(hardware_id);
    const scope = iface ?? await _defaultIface();

    // The derived link-local needs a scope — an fe80:: address is meaningless
    // without one — so it is only probed when an interface could be named.
    const targets = [...addresses];
    if (scope) targets.push(`${_linkLocalOf(hardware_id)}%${scope}`);
    if (targets.length === 0) return null;

    const results = await Promise.all(targets.map(target =>
        execAsync(`ping -c ${_PING_COUNT} -W ${_PING_TIMEOUT_S} ${target}`)
            .then(()  => true)
            .catch(() => false)
    ));

    const answered = results.some(Boolean);
    log(app, 'DEBUG', 'Network.refreshNeighbor',
        `${hardware_id}: probed ${targets.length} address(es), ` +
        `${answered ? 'answered' : 'no reply'}`, { targets });

    return answered;
}
