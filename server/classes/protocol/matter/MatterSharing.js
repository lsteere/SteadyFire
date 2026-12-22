// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER SHARING — the same device in another app as well
// ============================================================================
// Matter lets a device belong to several apps at once (each one a "fabric"). A
// paired device is opened to one more by its current app: an enhanced
// commissioning window under a fresh random passcode, so the code printed on the
// device is never what is handed out. The other app adds it with that code
// while the window is open; this server's own pairing is untouched.
//
// ★ The code goes back to the caller and nowhere else (ProtocolAdapter's
// sharing section says why).
//
// ★ Which apps have the device is its Fabrics list, read with fabric filtering
// OFF: filtered, a device answers with our own entry only.
//
// ★★ Any app a device is in can remove any other, this server's own entry
// included, so removeApp checks both: never ours, and only the exact entry the
// person was shown. The device takes a slot number (the fabric index), and it
// reuses those: by the time Remove is pressed, slot 3 can be another app.
// ============================================================================

import { createHash } from 'node:crypto';
import { log }        from '../../../../shared/Utils.js';

const _ADMIN_COMMISSIONING     = 60;
const _WINDOW_STATUS           = 0;   // 0 not open, 1 enhanced, 2 basic
const _OPERATIONAL_CREDENTIALS = 62;
const _FABRICS                 = 1;
const _SUPPORTED_FABRICS       = 2;
const _CURRENT_FABRIC_INDEX    = 5;
// Matter's test vendor ids. The registry names them "Test Vendor", which is
// true of no app a person has: an app without a label under one is unnamed.
const _TEST_VENDOR_MIN = 0xFFF1;
const _TEST_VENDOR_MAX = 0xFFF4;

// AdministratorCommissioning's own status codes.
const _BUSY            = 2;
const _WINDOW_NOT_OPEN = 4;

// OperationalCredentials' answers to RemoveFabric. ★ They come inside an
// ordinary reply: a refusal is not thrown.
const _REMOVED       = 0;
const _NO_SUCH_ENTRY = 11;

// The longest Matter allows for an enhanced window: time for a sleepy device and
// a slow phone app.
export const SHARE_WINDOW_SECONDS = 900;
const _STOP_TIMEOUT_MS = 60000;
const _REMOVE_TIMEOUT_MS = 60000;

export class MatterSharing {

    /**
     * @param {object} Link - the MatterFabric
     */
    constructor(Link) {
        this._Link = Link;
        // node id -> when the code we gave out runs out (ISO). Memory only: a
        // restart forgets it, and the device closes the window on its own.
        this._OPEN_UNTIL = new Map();
    }

    /**
     * @returns {Promise<{code: string, expires_at: string}>}
     */
    async open(Peer) {
        this._requireReachable(Peer);
        // Counted from before the ask, so "good until" never overstates it.
        const expires_at = new Date(Date.now() + SHARE_WINDOW_SECONDS * 1000).toISOString();
        let Codes_;
        try {
            Codes_ = await this._Link.openCommissioningWindow(Peer, SHARE_WINDOW_SECONDS);
        } catch (err) {
            if (err?.cluster_status === _BUSY || _clusterCode(err) === _BUSY) {
                throw new Error('This device is being added to another app right now. Try again in a few minutes.');
            }
            throw new Error(`The device did not open to another app: ${err.message}`);
        }
        this._OPEN_UNTIL.set(this._key(Peer), expires_at);
        return { code: _formatCode(Codes_.manual_code), expires_at };
    }

    async stop(Peer) {
        this._requireReachable(Peer);
        try {
            await this._Link.invoke(Peer, 0, _ADMIN_COMMISSIONING, 'RevokeCommissioning', {}, _STOP_TIMEOUT_MS);
        } catch (err) {
            if (err?.cluster_status !== _WINDOW_NOT_OPEN && _clusterCode(err) !== _WINDOW_NOT_OPEN) throw err;
        }
        this._OPEN_UNTIL.delete(this._key(Peer));
    }

    /**
     * @param {object} Vendor_Names - vendor id -> name, from the registry
     * @returns {Promise<{apps: Array<{app_id: string, short_id: string, label: ?string, maker: ?string, this_server: boolean}>, max: ?number, open_until: ?string}>}
     */
    async describe(Peer, Vendor_Names) {
        this._requireReachable(Peer);
        const { apps } = await this._readApps(Peer, Vendor_Names);
        return { apps, max: this._capacity(Peer), open_until: await this._openUntil(Peer) };
    }

    /**
     * Take the device out of another app. The open code is closed before and
     * after, as Matter asks: the removed app could add itself back with it.
     *
     * @param {string} app_id       - from describe
     * @param {object} Vendor_Names - vendor id -> name, from the registry
     * @returns {Promise<{removed: {label: ?string, maker: ?string}, apps: object[], max: ?number, open_until: ?string}>}
     */
    async removeApp(Peer, app_id, Vendor_Names) {
        this._requireReachable(Peer);
        const { apps, INDEXES } = await this._readApps(Peer, Vendor_Names, { live: true });
        const App_ = apps.find(Item => Item.app_id === app_id);
        if (!App_) {
            throw new Error('The apps this device is in have changed. Nothing was removed. Check the list and try again.');
        }
        if (!apps.some(Item => Item.this_server)) {
            throw new Error('The device did not say which app is this server. Nothing was removed.');
        }
        if (App_.this_server) {
            throw new Error('This server cannot be removed here. Use Remove Device instead.');
        }

        try {
            await this.stop(Peer);
        } catch (err) {
            throw new Error(`Nothing was removed: the device could not be closed to other apps first (${err.message}).`);
        }
        await this._removeEntry(Peer, INDEXES.get(app_id), app_id, Vendor_Names);
        await this.stop(Peer).catch(err => log(this._Link.app, 'WARN', 'MatterSharing.removeApp',
            `Removed, but the device could not be closed to other apps afterwards: ${err.message}`));

        const removed = { label: App_.label, maker: App_.maker };
        try {
            return { removed, ...await this.describe(Peer, Vendor_Names) };
        } catch {
            // It is gone; only the fresh list could not be read.
            return { removed, apps: apps.filter(Item => Item !== App_), max: this._capacity(Peer), open_until: null };
        }
    }

    // ★ No answer is not a failure: a reply can be lost after the device did it.
    // So the list decides.
    async _removeEntry(Peer, fabric_index, app_id, Vendor_Names) {
        let reason;
        try {
            const Reply_ = await this._Link.invoke(Peer, 0, _OPERATIONAL_CREDENTIALS, 'RemoveFabric',
                { fabricIndex: fabric_index }, _REMOVE_TIMEOUT_MS);
            if (Reply_?.statusCode === _REMOVED || Reply_?.statusCode === _NO_SUCH_ENTRY) return;
            reason = `it answered ${Reply_?.statusCode ?? 'nothing'}${Reply_?.debugText ? ` (${Reply_.debugText})` : ''}`;
        } catch (err) {
            reason = err.message;
        }

        const After_ = await this._readApps(Peer, Vendor_Names, { live: true }).catch(() => null);
        // A list without this server in it is no list: it proves nothing gone.
        if (!After_?.apps.some(Item => Item.this_server)) {
            throw new Error('The device stopped answering, so it is not known whether the app was removed. Check the list again in a minute.');
        }
        if (After_.apps.some(Item => Item.app_id === app_id)) {
            throw new Error(`The device did not remove the app: ${reason}`);
        }
    }

    // The device's own list, now. INDEXES (app_id -> slot number) stays in this
    // file. live asks the device which entry is ours too, rather than trusting
    // the stored answer: a removal rests on it.
    async _readApps(Peer, Vendor_Names, { live = false } = {}) {
        const Fabrics_ = await this._Link.readAttribute(Peer, 0, _OPERATIONAL_CREDENTIALS, _FABRICS,
            undefined, { fabric_filter: false }) ?? [];
        const ours = (live ? null : this._Link.storedValue(Peer, 0, _OPERATIONAL_CREDENTIALS, _CURRENT_FABRIC_INDEX))
            ?? await this._Link.readAttribute(Peer, 0, _OPERATIONAL_CREDENTIALS, _CURRENT_FABRIC_INDEX);

        const INDEXES = new Map();
        const apps = Fabrics_.map(Fabric_ => {
            const vendor_id = Fabric_.vendorId ?? null;
            const test_id   = vendor_id >= _TEST_VENDOR_MIN && vendor_id <= _TEST_VENDOR_MAX;
            const app_id    = _hash(Fabric_.fabricIndex, Fabric_.rootPublicKey, Fabric_.fabricId, Fabric_.nodeId);
            INDEXES.set(app_id, Fabric_.fabricIndex);
            return {
                app_id,
                // Tells two rows apart on screen, nothing more. Without the slot
                // number, so an app removed and added back keeps it.
                short_id:    _hash(Fabric_.rootPublicKey, Fabric_.fabricId).slice(0, 4).toUpperCase(),
                label:       (Fabric_.label ?? '').trim() || null,
                maker:       vendor_id != null && !test_id ? (Vendor_Names?.[String(vendor_id)] ?? null) : null,
                this_server: Fabric_.fabricIndex === ours,
            };
        });
        // Ours first: the list reads "this server, and also …".
        apps.sort((a, b) => Number(b.this_server) - Number(a.this_server));

        return { apps, INDEXES };
    }

    // How many apps the device can be in, null when it does not say.
    _capacity(Peer) {
        const max = this._Link.storedValue(Peer, 0, _OPERATIONAL_CREDENTIALS, _SUPPORTED_FABRICS);
        return Number.isInteger(max) ? max : null;
    }

    // A code of ours counts as open only while the device says a window is: it
    // closes the moment the other app finishes adding it.
    async _openUntil(Peer) {
        const key = this._key(Peer);
        const open_until = this._OPEN_UNTIL.get(key);
        if (!open_until) return null;
        if (Date.parse(open_until) <= Date.now()) {
            this._OPEN_UNTIL.delete(key);
            return null;
        }
        const status = await this._Link.readAttribute(Peer, 0, _ADMIN_COMMISSIONING, _WINDOW_STATUS).catch(() => null);
        if (status === 0) {
            this._OPEN_UNTIL.delete(key);
            return null;
        }
        return open_until;
    }

    _requireReachable(Peer) {
        if (!this._Link.isAvailable(Peer)) {
            throw new Error('The device cannot be reached right now. Check it has power and is online, then try again.');
        }
    }

    _key(Peer) {
        return String(this._Link.nodeIdOf(Peer));
    }
}

// The library's own status error carries the cluster's code as clusterCode.
function _clusterCode(err) {
    for (let Cause = err; Cause; Cause = Cause.cause) {
        if (Cause.clusterCode != null) return Cause.clusterCode;
    }
    return null;
}

function _hash(...parts) {
    return createHash('sha256').update(parts.join('|')).digest('hex');
}

// 11 digits as a phone app prints them: 1234-567-8901.
function _formatCode(digits) {
    const plain = String(digits).replace(/\D/g, '');
    return plain.length === 11 ? `${plain.slice(0, 4)}-${plain.slice(4, 7)}-${plain.slice(7)}` : plain;
}
