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
// ★★ WHY WE SWEEP RATHER THAN LISTEN. @matter/main raises an `updateAvailable`
// event, but that event is MATTER'S. YoLink has its own update mechanism and
// Zigbee will have a third, and none of them will ever emit it. Sweeping through
// the ProtocolAdapter contract means one mechanism serves every protocol that
// declares can_update_firmware, now and later, instead of a Matter path plus a
// second mechanism for everything after it.
//
// ★ NOTHING IS STORED. The result is memory-only, like HealthMonitor's subsystem
// state, and rebuilt by each sweep. An available update is not a fact about the
// server worth surviving a restart — it is a fact about the vendor's ledger, and
// re-asking is cheaper and more honest than trusting a saved copy. The cost is
// that Home says nothing until the first sweep, which is why that one runs
// minutes after boot rather than a day later.
//
// ★ The one thing that IS stored is which version we last ANNOUNCED for a node
// (`node.firmware_notified_version`, migration 3023). That is a fact about the
// server, not the ledger — and kept only in memory, every restart re-announced
// every pending update.
// ============================================================================

import { log, nameList, cidName, isEnabled } from '../../../shared/Utils.js';
import { Periodic }              from '../Periodic.js';
import { FIRMWARE_RUNNING_STATES } from '../../../shared/Shared.js';

export class Firmware {
    // Slow on purpose. Firmware moves a few times a year per device, so a daily
    // sweep is already far more often than the thing it watches changes — and
    // it matches the cadence Matter uses for its own check.
    static SWEEP_MS = 24 * 60 * 60 * 1000;

    // The first sweep waits for the server to finish coming up: adapters connect,
    // sync walks every node, and asking before that means asking about an empty
    // index. Deliberately longer than any observed boot sync.
    static FIRST_SWEEP_MS = 5 * 60 * 1000;

    // How long a running update may go without a word from the device before it
    // is called stalled. A downloading Matter device reports every few seconds,
    // so minutes of silence is not slowness. `config.firmware.stall_minutes`.
    static STALL_MINUTES_DEFAULT = 5;

    constructor(app) {
        this.App = app;

        // The daily sweep. Periodic was factored out OF this loop — its header
        // names Firmware as the shape it copied — and then Firmware kept its own
        // copy anyway, which is how it ended up the one repeating pass in the
        // server whose timer did not unref.
        this._Sweep = new Periodic(app, {
            name:            'Firmware sweep',
            run:             () => this.sweep(),
            default_seconds: Firmware.SWEEP_MS / 1000,
            min_seconds:     Firmware.SWEEP_MS / 1000,
        });

        // The first sweep is a one-off delay, not a cadence: it waits for the
        // server to finish coming up before the daily loop takes over.
        this._firstTimer = null;

        // node_cid → { node_cid, name, protocol, version, version_string,
        //              available: { version, version_string, release_notes_url } }
        // Only nodes WITH an update are kept. The absence of a row is the
        // answer "nothing newer", so the map's size is the count Home renders.
        this.UPDATES = new Map();

        // node_cid → { version, at }, for updates Matter has ACCEPTED and that
        // have not installed yet. See progressOf for why the device's own word
        // is not enough. Memory-only: after a restart the device's reports
        // carry it, and a stale entry would hide the Install button for good.
        this._STARTED = new Map();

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
        this._firstTimer = setTimeout(() => {
            this._firstTimer = null;
            // Periodic re-arms only after a pass settles, so starting it with
            // the first sweep IS the first sweep — there is no window in which
            // two passes can overlap.
            this._Sweep.start({ immediate: true });
        }, Firmware.FIRST_SWEEP_MS);
        this._firstTimer.unref?.();

        log(this.App, 'INFO', 'Firmware.start',
            `First firmware sweep in ${Math.round(Firmware.FIRST_SWEEP_MS / 60000)} min, then every ` +
            `${Math.round(Firmware.SWEEP_MS / 3600000)}h`);
    }

    stop() {
        this._Sweep.stop();
        if (this._firstTimer) { clearTimeout(this._firstTimer); this._firstTimer = null; }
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
            const Adapter = this.App.adapterFor(Node.protocol);
            if (!Adapter?.can_update_firmware) continue;

            // Only ask a device we believe is up. A check that fails because
            // nobody answered is not evidence there is no update, and one that
            // is switched off is not ours to be planning maintenance for. Status
            // 1 is online; offline, removed and pending all wait for a later
            // sweep (see STATUS_LABELS).
            //
            // ⚠ An offline device KEEPS its row, the same as a failed lookup
            // below: not hearing from it is not evidence the update went away,
            // and dropping it made a sleepy sensor vanish from the card for a day.
            if (!isEnabled(Node.enabled)) continue;
            if (Node.status !== 1) {
                const Previous = this.UPDATES.get(Node.node_cid);
                if (Previous) Found.set(Node.node_cid, Previous);
                continue;
            }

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

        // What has never been announced — the only thing worth speaking about.
        // A device whose update we already announced must not announce itself
        // again every day until someone installs it; that is how a notification
        // channel gets muted.
        //
        // ★★ Asked of the NODE TABLE, not of this.UPDATES. The map is empty
        // after every restart, so comparing against it re-announced every
        // pending update each time the server came up.
        const notified = await this._notifiedVersions();
        const Fresh = [...Found.values()].filter(Row =>
            notified.get(Row.node_cid) !== String(Row.available.version));

        this.UPDATES        = Found;
        this._last_swept_at = new Date().toISOString();

        // A started update the vendor no longer lists has nothing left to hold.
        for (const node_cid of this._STARTED.keys()) {
            if (!Found.has(node_cid)) this._STARTED.delete(node_cid);
        }

        log(this.App, 'INFO', 'Firmware.sweep',
            `${Found.size} device(s) with a firmware update, ${Fresh.length} newly found`);

        if (Fresh.length > 0) {
            await this._announce(Fresh);
            await this._markNotified(Fresh);
        }

        return Found.size;
    }

    /**
     * node_cid → the update version last announced for it (as text).
     * @returns {Promise<Map<string,string>>}
     */
    async _notifiedVersions() {
        const Rows = await this.App.Database.all(
            'SELECT node_cid, firmware_notified_version FROM node WHERE firmware_notified_version IS NOT NULL');
        return new Map(Rows.map(Row => [Row.node_cid, String(Row.firmware_notified_version)]));
    }

    /**
     * Record that these updates have been announced. Written AFTER the notice
     * is sent, so a notice that throws is retried by the next sweep rather than
     * recorded as told.
     */
    async _markNotified(Fresh_) {
        for (const Row of Fresh_) {
            await this.App.Database.run(
                'UPDATE node SET firmware_notified_version = ? WHERE node_cid = ?',
                [String(Row.available.version), Row.node_cid]);
        }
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
     * Has a running update gone quiet?
     *
     * `state` is only ever what the device last SAID, and a device that drops
     * off mid-transfer says nothing more — so it reads Downloading forever. This
     * is our judgment on top of that report, kept separate from `state` so the
     * device's word is never overwritten by ours. A device that resumes simply
     * stamps a newer `reported_at` and stops being stalled.
     *
     * @param {{state:string, reported_at:string|null}} Fw_ - from getFirmware()
     * @returns {boolean}
     */
    isStalled(Fw_) {
        if (!FIRMWARE_RUNNING_STATES.has(Fw_.state) || !Fw_.reported_at) return false;
        const minutes = Number(this.App.config?.firmware?.stall_minutes);
        const limit_ms = (minutes > 0 ? minutes : Firmware.STALL_MINUTES_DEFAULT) * 60_000;
        return Date.now() - new Date(Fw_.reported_at).getTime() > limit_ms;
    }

    /**
     * Record that an install was accepted, so progressOf can hold it as running
     * through the gaps where the device itself reads Idle.
     */
    markStarted(node_cid, version) {
        this._STARTED.set(node_cid, { version, at: new Date().toISOString() });
    }

    /**
     * Where a node's update stands: the adapter's local read, plus our judgment.
     * THE answer for both the status poll and NODE_GET_FIRMWARE, so the card
     * cannot hear two different things from the two.
     *
     * ★★ A STARTED UPDATE IS NOT OVER BECAUSE THE DEVICE SAYS IDLE. A device
     * reads Idle between the accept and its first query, and again between
     * attempts — measured on a Thread sensor that rebooted ~90s into each
     * download and was re-announced by Matter every time. The card took
     * each Idle as "finished", stopped polling and put Install back, and Install
     * was then refused as "already in the process of updating". Held as
     * 'checking' instead; a run that truly died goes quiet and isStalled says so.
     *
     * @param {object} Node_ - from DeviceService
     * @returns {{version, version_string, state, progress, reported_at, stalled, as_of}}
     */
    progressOf(Node_) {
        const Fw = { ...this.App.adapterFor(Node_.protocol).getFirmware(Node_.node_id) };
        if (Fw.state === 'idle' && this._STARTED.has(Node_.node_cid)) Fw.state = 'checking';
        // as_of lets a client holding two readings (the status poll and its
        // own faster one) keep the newer instead of whichever arrived last.
        return { ...Fw, stalled: this.isStalled(Fw), as_of: new Date().toISOString() };
    }

    /**
     * Home's In progress (monitor/Jobs.js): one row per update started here
     * that is still under way. Only those started here: a device asking for an
     * update by itself reads 'checking' now and then, and is not a job.
     */
    jobs() {
        const Rows_ = [];
        for (const [node_cid, Started_] of this._STARTED) {
            const Node = this.App.DeviceService?.getNode(node_cid);
            const Live_ = Node ? this.progressOf(Node) : null;
            if (!FIRMWARE_RUNNING_STATES.has(Live_?.state)) continue;
            Rows_.push({ kind: 'firmware', cid: node_cid, started_at: Started_.at,
                         state: Live_.state, progress: Live_.progress ?? null });
        }
        return Rows_;
    }

    /**
     * What SYSTEM_STATUS ships to the System Monitor and Home.
     *
     * `checked` is what separates "nothing to update" from "have not looked",
     * which a count of zero cannot say on its own.
     */
    getStatus() {
        this._dropInstalled();
        return {
            count:      this.UPDATES.size,
            checked:    this._last_swept_at !== null,
            checked_at: this._last_swept_at,
            // Each row carries where its install stands, so every client — and
            // one opened mid-download — draws the progress, not an Install button.
            devices:    [...this.UPDATES.values()].map(Row => {
                const Node = this.App.DeviceService?.getNode(Row.node_cid);
                return { ...Row, live: Node ? this.progressOf(Node) : null };
            }),
            unmanaged:  this.unmanagedProtocols(),
        };
    }

    /**
     * Forget the offer for any device already running that version or newer.
     *
     * ★ The map is otherwise rebuilt only by the daily sweep, so a device updated
     * a minute ago kept its row — and its Install button — until tomorrow. Asked
     * of the installed version rather than of "an install finished here", so an
     * update made from the maker's own app drops off the same way.
     *
     * A local read per row (getFirmware never touches the device). A device the
     * index cannot name right now keeps its row: not knowing is not "installed".
     */
    _dropInstalled() {
        for (const [node_cid, Row] of this.UPDATES) {
            const Node      = this.App.DeviceService?.getNode(node_cid);
            const installed = Node ? this.App.adapterFor(Node.protocol)?.getFirmware(Node.node_id)?.version : null;
            if (typeof installed === 'number' && installed >= Row.available.version) {
                this.UPDATES.delete(node_cid);
                this._STARTED.delete(node_cid);
                log(this.App, 'INFO', 'Firmware._dropInstalled',
                    `${Row.name} is on ${Row.available.version_string ?? Row.available.version} — no longer listed`);
            }
        }
    }

    /**
     * Protocols on this server whose firmware we cannot speak for.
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
            if (Node.protocol && !this.App.adapterFor(Node.protocol)?.can_update_firmware) {
                Protocols.add(Node.protocol);
            }
        }
        return [...Protocols].sort();
    }
}
