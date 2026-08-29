// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// FIRMWARE — the manufacturer's firmware on the devices, swept centrally
// ============================================================================
// Mounted on App.Firmware. Asks every protocol that can update firmware whether
// any of its devices has a newer version, on a slow timer, and holds the answer
// for the System Monitor and the Home notice to read.
//
// ★ CENTRAL, NOT PER-DEVICE. Firmware started as a card on each device page,
// which put the only way to learn about an update behind the user visiting the
// one page they had no reason to visit. Nobody opens a working lock's page to
// see whether its firmware moved. It is a house-level maintenance question and
// the house-level surfaces answer it.
//
// ★★ WHY WE SWEEP RATHER THAN LISTEN. matter.js raises an `updateAvailable`
// event and matterjs-server subscribes to it — but only to fill its own cache;
// the event is not among the eleven it forwards over the websocket, so hearing
// it would mean patching the middleware and moving the peg
// (see deploy/_lib.sh converge_matterjs). That is the small reason.
//
// The large one: that event is MATTER'S. YoLink has its own update mechanism and
// Zigbee will have a third, and none of them will ever emit it. Sweeping through
// the ProtocolAdapter contract means one mechanism serves every protocol that
// declares can_update_firmware, now and later, instead of a Matter path plus a
// second mechanism for everything after it.
//
// The duplicated cost is real and small: matterjs-server runs its own DCL check
// every 24h, so ours is a second pass over the same public ledger — measured at
// eleven HTTPS GETs for this house.
//
// ★ NOTHING IS STORED. The result is memory-only, like HealthMonitor's subsystem
// state, and rebuilt by each sweep. An available update is not a fact about the
// house worth surviving a restart — it is a fact about the vendor's ledger, and
// re-asking is cheaper and more honest than trusting a saved copy. The cost is
// that Home says nothing until the first sweep, which is why that one runs
// minutes after boot rather than a day later.
// ============================================================================

import { log, nameList, cidName } from '../../../shared/Utils.js';

export class Firmware {
    // Slow on purpose. Firmware moves a few times a year per device, so a daily
    // sweep is already far more often than the thing it watches changes — and
    // it matches the cadence the middleware uses for its own check.
    static SWEEP_MS = 24 * 60 * 60 * 1000;

    // The first sweep waits for the house to finish coming up: adapters connect,
    // sync walks every node, and asking before that means asking about an empty
    // index. Deliberately longer than any observed boot sync.
    static FIRST_SWEEP_MS = 5 * 60 * 1000;

    constructor(app) {
        this.App = app;
        this._timer = null;

        // node_cid → { node_cid, name, protocol, version, version_string,
        //              available: { version, version_string, release_notes_url } }
        // Only nodes WITH an update are kept. The absence of a row is the
        // answer "nothing newer", so the map's size is the count Home renders.
        this.UPDATES = new Map();

        // The sweep in flight, if any. A sweep is N network round-trips, and
        // there are now two ways to start one — the daily timer and the Check
        // Now button — so two can be asked for at once. The second gets the
        // first one's promise rather than a second pass over the same ledger,
        // which also keeps the newly-found diff from running twice against a
        // half-updated map and announcing the same device to nobody's benefit.
        this._sweeping = null;

        // When the last sweep finished, and whether one has ever finished.
        // Home and the Monitor must be able to tell "no updates" from "have not
        // looked yet" — the two look identical in a bare count and mean opposite
        // things to someone deciding whether their house is patched.
        this._last_swept_at = null;
    }

    start() {
        this.stop();
        this._timer = setTimeout(() => this._run(), Firmware.FIRST_SWEEP_MS);
        log(this.App, 'INFO', 'Firmware.start',
            `First firmware sweep in ${Math.round(Firmware.FIRST_SWEEP_MS / 60000)} min, then every ` +
            `${Math.round(Firmware.SWEEP_MS / 3600000)}h`);
    }

    stop() {
        if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    }

    async _run() {
        try { await this.sweep(); }
        catch (err) { log(this.App, 'WARN', 'Firmware._run', `Sweep failed: ${err.message}`); }
        finally { this._timer = setTimeout(() => this._run(), Firmware.SWEEP_MS); }
    }

    /**
     * Ask every updatable node whether something newer exists.
     *
     * Runs the adapters SEQUENTIALLY. Each call is a round-trip to a vendor
     * ledger, and firing eleven at once at a public endpoint is the kind of
     * thing that gets a house rate-limited for no gain — nothing is waiting on
     * this result.
     *
     * @returns {Promise<number>} how many devices have an update
     */
    async sweep() {
        if (this._sweeping) return this._sweeping;
        this._sweeping = this._sweep().finally(() => { this._sweeping = null; });
        return this._sweeping;
    }

    async _sweep() {
        const Found = new Map();

        for (const Node of Object.values(this.App.DeviceService?.getAllNodes() ?? {})) {
            const Adapter = this.App[Node.protocol];
            if (!Adapter?.can_update_firmware) continue;

            // Only ask a device we believe is up. A check that fails because
            // nobody answered is not evidence there is no update, and one that
            // is switched off is not ours to be planning maintenance for. Status
            // 1 is online; offline, removed and pending all wait for a later
            // sweep (see STATUS_LABELS).
            if (Node.status !== 1 || Node.enabled === 0) continue;

            let update = null;
            try {
                update = await Adapter.checkFirmwareUpdate(Node.node_id);
            } catch (err) {
                // ⚠ A FAILED LOOKUP IS NOT "UP TO DATE". Log it and leave this
                // node out of the sweep entirely — including out of the
                // comparison below, so a network blip cannot read as an update
                // that appeared or one that went away.
                log(this.App, 'WARN', 'Firmware.sweep',
                    `Could not check ${Node.node_cid}: ${err.message}`);
                const Previous = this.UPDATES.get(Node.node_cid);
                if (Previous) Found.set(Node.node_cid, Previous);
                continue;
            }

            if (!update) continue;

            const Current = Adapter.getFirmware(Node.node_id);
            Found.set(Node.node_cid, {
                node_cid:       Node.node_cid,
                protocol:       Node.protocol,
                name:           await cidName(this.App, Node.node_cid),
                version:        Current.version,
                version_string: Current.version_string,
                available:      update,
            });
        }

        // What is NEW since the last sweep — the only thing worth speaking
        // about. A device whose update we already announced yesterday must not
        // announce itself again every day until someone installs it; that is how
        // a notification channel gets muted.
        const Fresh = [...Found.values()].filter(Row =>
            this.UPDATES.get(Row.node_cid)?.available?.version !== Row.available.version);

        this.UPDATES        = Found;
        this._last_swept_at = new Date().toISOString();

        log(this.App, 'INFO', 'Firmware.sweep',
            `${Found.size} device(s) with a firmware update, ${Fresh.length} newly found`);

        if (Fresh.length > 0) await this._announce(Fresh);

        return Found.size;
    }

    /**
     * One notice for the whole sweep, never one per device.
     *
     * The same rule the offline notices settled on: a person who plugs a hub
     * back in and gets nine separate notifications learns to ignore the channel.
     * The system routine seeded for this key sends an app notification and
     * nothing else — and being a routine, the user can widen or quieten it.
     */
    async _announce(Fresh_) {
        await this.App.Notification?.fireSystem('firmware.update_available', {
            message: nameList(Fresh_.map(Row => Row.name)),
            count:   Fresh_.length,
        });
    }

    /**
     * What SYSTEM_STATUS ships to the System Monitor and Home.
     *
     * `checked` is what separates "nothing to update" from "have not looked",
     * which a count of zero cannot say on its own.
     */
    getStatus() {
        return {
            count:      this.UPDATES.size,
            checked:    this._last_swept_at !== null,
            checked_at: this._last_swept_at,
            devices:    [...this.UPDATES.values()],
            unmanaged:  this.unmanagedProtocols(),
        };
    }

    /**
     * Protocols in this house whose firmware we cannot speak for.
     *
     * ⚠ SILENCE IS NOT AN ANSWER. A YoLink device simply never appears in the
     * sweep, so a house that is half YoLink reads a Firmware card that has
     * quietly omitted half of it — indistinguishable from a card saying those
     * devices are fine. Naming the protocol is the difference between "nothing
     * to do" and "not ours to do".
     *
     * DERIVED from the adapters and the live index, never a list: a protocol
     * that gains the ability later drops off this line by answering true, and a
     * protocol nobody owns a device on is not mentioned at all.
     */
    unmanagedProtocols() {
        const Protocols = new Set();
        for (const Node of Object.values(this.App.DeviceService?.getAllNodes() ?? {})) {
            if (Node.protocol && !this.App[Node.protocol]?.can_update_firmware) {
                Protocols.add(Node.protocol);
            }
        }
        return [...Protocols].sort();
    }
}
