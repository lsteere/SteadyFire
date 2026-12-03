// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER PAIRING SEARCH — a search that ends when the code has been refused
// ============================================================================
// The library's own search goes on to its time limit (15 minutes, see
// COMMISSION_TIMEOUT_MS) whatever the devices it finds answer. A device that
// refuses the code is never tried again, so a wrong code kept a person waiting
// for an end that was already decided.
//
// ★ A REFUSAL ENDS IT AT ONCE only where the code names one device: a QR code
// or a waiting device's card, by the whole discriminator. A typed code carries
// 4 bits of it and can match a neighbour's device too, so the search goes on a
// little longer for the right one.
//
// ★ ONLY A REFUSAL. A device that could not be reached says nothing about the
// code, and may yet be heard at another address. An attempt still running is
// always waited for.
//
// ★ Stopped, the search fails as it would have at its limit, with the refusal
// among the causes (MatterCommissioning.pairingFailure words it).
//
// The library loads late, so the class is defined from it the first time.
// ============================================================================

const _OTHER_DEVICE_MS = 30_000;

let _SearchClass = null;

/**
 * Find the device the options name, and pair it.
 *
 * @param {object} Lib      - the loaded library
 * @param {object} Node     - our node
 * @param {object} Options_ - from MatterCommissioning.pairingOptions
 * @returns {Promise<object>} the paired peer; the library's own cancelable search
 */
export function pairingSearch(Lib, Node, Options_) {
    _SearchClass ??= _define(Lib);
    return new _SearchClass(Node, Options_);
}

function _define({ CommissioningDiscovery, PasscodeMismatchError, causedBy }) {

    return class PairingSearch extends CommissioningDiscovery {
        constructor(Node, Options_) {
            super(Node, Options_);
            this._other_ms   = Options_.longDiscriminator !== undefined ? 0 : _OTHER_DEVICE_MS;
            this._running    = 0;
            this._refused_at = null;
            this._timer      = null;
            this.settled.then(() => clearTimeout(this._timer));
        }

        registerAttempt(start, extractWinner) {
            this._running++;
            super.registerAttempt(async (...Args_) => {
                try {
                    return await start(...Args_);
                } catch (error) {
                    if (causedBy(error, PasscodeMismatchError)) this._refused_at ??= Date.now();
                    throw error;
                } finally {
                    this._running--;
                    this._endIfRefused();
                }
            }, extractWinner);
        }

        // Later, never here: the attempt's own error is recorded after this returns.
        _endIfRefused() {
            if (this._refused_at === null || this.paseWon) return;
            clearTimeout(this._timer);
            this._timer = setTimeout(() => {
                if (this._running === 0 && !this.paseWon) this.stop();
            }, Math.max(0, this._refused_at + this._other_ms - Date.now()));
        }
    };
}
