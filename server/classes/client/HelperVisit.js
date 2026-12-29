// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// HELPER VISIT — one visit of the helper app: its one screen, and what it adds
// ============================================================================
// design/Bluetooth_Helper_Design.md section 12. A person opened the helper app
// with a pass (App.BluetoothRelay); its phone listens for devices waiting to be
// added, and this draws them, takes the code for one, and pairs it. The helper
// knows none of this: it draws the screen it is sent and reports what was
// pressed and typed. Protocol-agnostic: the adapters say what to listen for,
// what was heard, and whether a code could be right.
//
// ★ ONE SCREEN. Each device is a row, and the row is its whole story: Add → a
// code, Pair and Cancel → how far it has got → Added. One row at a time is being
// added; the others wait. Several can be added in one visit.
//
// ★ THE PERSON ALWAYS PRESSES PAIR (user, 2026-12-03), a code entered in the app
// included: it is filled in on the row it fits.
//
// ★ ROWS STAY PUT. They are in the order found and never sorted, and one that has
// gone quiet goes only while nothing is being done with it: a device stops
// announcing itself once it is connected to.
//
// ★ ONE CODE, TWO ANSWERS. The adapter says whether a code COULD be right before
// anything connects; only the device says whether it is, and then the row goes
// back to its code with the reason.
//
// ★ THE PASS IS WORTH NO MORE THAN THE PERSON'S SESSION: it is asked again before
// every pairing.
//
// The screen sent (RELAY_OPS.SCREEN), everything in it already worded:
//   { title, rows: [{ id, title, text, field, progress, caption, buttons }],
//     note: { text, busy }, buttons }
//   field:    { value, placeholder, keyboard, max } or null — `value` is what to
//             start with; what a person has typed is never overwritten
//   progress: 0 to 1, or null
//   button:   { id, label, enabled, primary, closes, confirm: { text, yes, no } }
//             — `closes` ends the visit on the phone itself
// ============================================================================

import { ERRORS, HELPER_WORDS as W, PAIRING_STAGE, RELAY_EVENTS, RELAY_OPS } from '../../../shared/Shared.js';
import { log } from '../../../shared/Utils.js';

const _TICK_MS         = 2_000;
const _DRAW_MS         = 100;
// A device in pairing mode announces itself several times a second.
const _QUIET_MS        = 10_000;
const _ROW_LIFE_MS     = 30_000;
// A device on the network is asked for, not listened for.
const _NETWORK_LOOK_MS = 15_000;
const _NETWORK_LIFE_MS = 60_000;
const _IDLE_MS         = 10 * 60_000;
const _ROWS_MAX        = 64;
const _CODE_MAX        = 32;
// Helper 1.1.2 and older report the field as empty while they set it up.
const _FIELD_SETUP_MS  = 3_000;
// How much stronger another device must be to be the one marked.
const _STRONGER_DBM    = 8;

// Where the status bar stands when a stage begins, from the pairings timed on
// 2026-12-02. The bar moves by what has happened, never by a clock.
const _STAGE_AT = Object.freeze({
    [PAIRING_STAGE.CONNECTING]: 0.05,
    [PAIRING_STAGE.CHECKING]:   0.2,
    [PAIRING_STAGE.SECURING]:   0.4,
    [PAIRING_STAGE.JOINING]:    0.55,
    [PAIRING_STAGE.FINISHING]:  0.8,
});

const _IDLE = 'idle', _EDITING = 'editing', _PAIRING = 'pairing', _ADDED = 'added';

export class HelperVisit {
    /**
     * @param {object} App
     * @param {object} Relay  from App.BluetoothRelay.open
     * @param {object} Pass_  as minted: { Target_, Words_ }
     * @param {Function} whoNow async; the person as App.Pairing wants one, { by, token },
     *        or null when their session may no longer add devices
     */
    constructor(App, Relay, { Target_, Words_ }, whoNow) {
        this.App     = App;
        this._Relay  = Relay;
        this._Words_ = Words_;
        this._whoNow = whoNow;
        // A code entered in the app, for whichever device it fits.
        this._setup_code   = Target_.setup_code ?? null;
        this._discovery_id = Target_.discovery_id ?? null;
        // discovery_id -> row, in the order found
        this._ROWS    = new Map();
        this._started = Date.now();
        this._touched = Date.now();
        this._busy    = false;      // a press is being acted on
        this._strongest = null;
        this._network_at = 0;
        this._looking = false;
        this._drawn   = null;
        this._draw_timer = null;
    }

    /** Is there anything this server can pair through a phone? */
    static isPossible(App) {
        return (App.Adapters ?? []).some(adapter => adapter.phoneAdvertServices().length > 0);
    }

    /** Run the visit to its end. Never throws. */
    async run() {
        const closed = new Promise(resolve => this._Relay.onClose(resolve));
        const offEvent = this._Relay.onEvent(Event_ => this._onEvent(Event_));
        const timer = setInterval(() => this._tick(), _TICK_MS);
        try {
            this._addNamedDevice();
            this._draw();
            await this._listen();
            this._tick();
            await closed;
        } finally {
            offEvent();
            clearInterval(timer);
            clearTimeout(this._draw_timer);
        }
    }

    // ------------------------------------------------------------------------
    // What is waiting
    // ------------------------------------------------------------------------

    /** A waiting device's card in the app: its row is there from the start, open. */
    _addNamedDevice() {
        if (this._discovery_id === null) return;
        const Device = this.App.Discovery?.getSeen().find(d => d.discovery_id === this._discovery_id);
        if (!Device) return;
        const Row = this._addRow(Device);
        Row.stays = true;
        this._open(Row);
    }

    async _listen() {
        const services = this.App.Adapters.flatMap(adapter => adapter.phoneAdvertServices());
        try {
            await this._Relay.request(RELAY_OPS.SCAN, { services });
        } catch (error) {
            if (this._Relay.closed) return;
            log(this.App, 'WARN', 'HelperVisit', `A phone's helper app could not look: ${error.message}`);
            this._end(W.CANNOT_LOOK);
        }
    }

    async _heard(Advert_) {
        for (const adapter of this.App.Adapters) {
            const Device = await adapter.readPhoneAdvert(Advert_);
            if (!Device) continue;
            if (this._Relay.closed) return;
            const Row = this._ROWS.get(Device.discovery_id) ?? this._addRow(Device);
            if (!Row) return;
            const rssi = Number(Advert_.rssi);
            Row.heard_at = Date.now();
            if (Number.isFinite(rssi) && rssi < 0) Row.rssi = rssi;
            // Its name can come a moment after its announcement.
            if (!Row.over_phone || Device.is_named) Row.Device = { ...Row.Device, ...Device };
            Row.over_phone = true;
            this._markStrongest();
            this._draw();
            return;
        }
    }

    /** A code entered in the app can be for a device already on the network, which no phone hears. */
    async _lookOnNetwork() {
        if (this._setup_code === null || this._looking || this._pairingRow()) return;
        if (Date.now() - this._network_at < _NETWORK_LOOK_MS) return;
        this._looking = true;
        this._network_at = Date.now();
        try {
            for (const adapter of this.App.Adapters) {
                for (const Device of await adapter.discoverCommissionable()) {
                    if (Device.over_bluetooth || !this._fits(Device)) continue;
                    const Row = this._ROWS.get(Device.discovery_id) ?? this._addRow(Device);
                    if (!Row) continue;
                    Row.heard_at = Date.now();
                    if (!Row.over_phone) Row.Device = Device;
                }
            }
        } catch (error) {
            log(this.App, 'DEBUG', 'HelperVisit', `Could not look on the network: ${error.message}`);
        } finally {
            this._looking = false;
            this._draw();
        }
    }

    _addRow(Device) {
        if (this._Relay.closed || this._ROWS.size >= _ROWS_MAX) return null;
        const Row = {
            id: Device.discovery_id, Device, state: _IDLE,
            heard_at: Date.now(), rssi: null, over_phone: false, stays: false,
            code: '', Check_: null, error: null, filled_at: null,
            stage: null, pairing_id: null, stopping: false,
        };
        this._ROWS.set(Row.id, Row);
        this._logScreen(`"${Device.display_name}" (${Device.label_tail ?? '?'}) was added, ${Device.over_bluetooth ? 'heard over Bluetooth' : 'on the network'}; `
            + `${this._setup_code === null ? 'no code was entered in the app' : `the code entered in the app ${this._fits(Device) ? 'fits' : 'does not fit'}`}`);
        if (!this._openRow() && this._fits(Device)) this._open(Row);
        return Row;
    }

    _adapterOf(Device) {
        return this.App.Adapters.find(adapter => adapter.protocol === Device.protocol) ?? null;
    }

    /** Is this a device the code entered in the app fits? */
    _fits(Device) {
        if (this._setup_code === null) return false;
        try {
            return !!this._adapterOf(Device)?.isCodeForDiscovered(Device.protocol_ref, this._setup_code);
        } catch {
            return false;
        }
    }

    /** The row being added, if any: one at a time. */
    _openRow() {
        return [...this._ROWS.values()].find(Row => Row.state === _EDITING || Row.state === _PAIRING) ?? null;
    }

    _pairingRow() {
        return [...this._ROWS.values()].find(Row => Row.state === _PAIRING) ?? null;
    }

    _markStrongest() {
        const Waiting = [...this._ROWS.values()].filter(Row => Row.state !== _ADDED && Row.rssi !== null);
        if (Waiting.length < 2) { this._strongest = null; return; }
        const Best = Waiting.reduce((A, B) => (B.rssi > A.rssi ? B : A));
        const Now = Waiting.find(Row => Row.id === this._strongest);
        if (!Now || Best.rssi >= Now.rssi + _STRONGER_DBM) this._strongest = Best.id;
    }

    // ------------------------------------------------------------------------
    // What the person does
    // ------------------------------------------------------------------------

    _onEvent({ event, data }) {
        const run = {
            [RELAY_EVENTS.ADVERT]:  () => this._heard(data ?? {}),
            [RELAY_EVENTS.PRESSED]: () => this._pressed(data ?? {}),
            [RELAY_EVENTS.TYPED]:   () => this._typed(data ?? {}),
        }[event];
        if (!run) return;
        Promise.resolve().then(run).catch(error =>
            log(this.App, 'ERROR', 'HelperVisit', `A helper app's "${event}" failed`, error));
    }

    _rowNamed(id) {
        return typeof id === 'string' ? this._ROWS.get(id) ?? null : null;
    }

    _typed({ row, text }) {
        const Row = this._rowNamed(row);
        if (Row?.state !== _EDITING) return;
        const code = String(text ?? '').slice(0, _CODE_MAX);
        // Not a person clearing the code just filled in: the phone setting up its field.
        if (code === '' && Row.filled_at !== null && Date.now() - Row.filled_at < _FIELD_SETUP_MS) {
            this._logScreen(`an empty code for "${Row.Device.display_name}" was ignored: it had just been filled in`);
            return;
        }
        Row.filled_at = null;
        this._touched = Date.now();
        this._setCode(Row, code);
        this._draw();
    }

    /** What happened on the phone's screen, for a bug report. */
    _logScreen(text) {
        log(this.App, 'DEBUG', 'HelperVisit', `On the helper's screen, ${text}`);
    }

    _setCode(Row, code) {
        Row.code   = code;
        Row.error  = null;
        Row.Check_ = this._adapterOf(Row.Device)?.readDeviceCode(Row.Device.protocol_ref, code) ?? null;
        // Never the code itself: it proves ownership of the device.
        this._logScreen(`the code for "${Row.Device.display_name}" is ${code.length} long: ${Row.Check_?.state ?? 'not read'}`);
    }

    async _pressed({ row, button }) {
        const Row = this._rowNamed(row);
        this._logScreen(`"${String(button).slice(0, 20)}" was pressed (${Row ? `the row is ${Row.state}, its code ${Row.Check_?.state ?? 'not read'}` : 'no such row'}${this._busy ? ', busy' : ''})`);
        if (!Row) return;
        this._touched = Date.now();
        if (button === 'add' && Row.state === _IDLE && !this._openRow()) this._open(Row);
        else if (button === 'cancel' && Row.state === _EDITING && !this._busy) this._shut(Row);
        else if (button === 'cancel' && Row.state === _PAIRING) this._stop(Row);
        else if (button === 'pair' && Row.state === _EDITING && Row.Check_?.state === 'valid' && !this._busy) await this._pair(Row);
        this._draw();
    }

    _open(Row) {
        Row.state = _EDITING;
        // Filled in where it can be typed; a QR code has a typed form of its own.
        const typed = this._fits(Row.Device) ? this._adapterOf(Row.Device).typedCodeOf(this._setup_code) : null;
        Row.filled_at = typed ? Date.now() : null;
        this._setCode(Row, typed ?? Row.code);
    }

    _shut(Row) {
        Row.state = _IDLE;
        Row.code  = '';
        Row.error = Row.Check_ = null;
    }

    _stop(Row) {
        if (Row.stopping || Row.pairing_id === null || Row.stage === PAIRING_STAGE.FINISHING) return;
        Row.stopping = true;
        this.App.Pairing.stop(Row.pairing_id);
    }

    async _pair(Row) {
        this._busy = true;
        const Who_ = await this._whoNow().finally(() => { this._busy = false; });
        if (this._Relay.closed) return;
        if (!Who_) { this._end(W.SIGNED_OUT); return; }

        Object.assign(Row, { state: _PAIRING, stage: PAIRING_STAGE.CONNECTING, pairing_id: null, stopping: false, error: null });
        this._draw();
        const Watch_ = {
            onStarted:    pairing_id => { Row.pairing_id = pairing_id; },
            onStage:      stage => { Row.stage = stage; this._draw(); },
            tellsFailure: () => !this._Relay.closed,
        };
        try {
            const Prepared_ = this.App.Pairing.prepare({ device: Row.Device, ...Row.Check_.Secret_ });
            // One on the network needs nobody's Bluetooth.
            await this.App.Pairing.pair(Prepared_, { ...Who_, Watch_ },
                Row.Device.over_bluetooth ? this._Relay : null);
            Object.assign(Row, { state: _ADDED, code: '', Check_: null });
            this._setup_code = null;
        } catch (error) {
            if (Row.stopping && error?.code === ERRORS.PAIRING_STOPPED) this._shut(Row);
            else {
                Row.state = _EDITING;
                Row.error = error?.code === ERRORS.SETUP_CODE_REFUSED ? this._Words_[W.CODE_REFUSED] : error?.message ?? '';
            }
        }
        Row.stage = Row.pairing_id = null;
        Row.heard_at = this._touched = Date.now();
        if (this._Relay.closed) return;
        this._markStrongest();
        this._draw();
        // The pairing took the phone's scan over and stopped it when it was done.
        await this._listen();
    }

    // ------------------------------------------------------------------------
    // Time
    // ------------------------------------------------------------------------

    _tick() {
        if (this._Relay.closed) return;
        const now = Date.now();
        if (this._pairingRow()) {
            // The phone is busy with it, and hears the rest badly or not at all.
            for (const Row of this._ROWS.values()) if (Row.state === _IDLE) Row.heard_at = now;
            this._touched = now;
        } else if (now - this._touched > _IDLE_MS) {
            this._end(W.IDLE);
            return;
        }
        for (const Row of this._ROWS.values()) {
            if (Row.state === _IDLE && !Row.stays && now - Row.heard_at > this._lifeOf(Row)) this._ROWS.delete(Row.id);
        }
        this._markStrongest();
        this._lookOnNetwork();
        this._draw();
    }

    _lifeOf(Row) {
        return Row.over_phone ? _ROW_LIFE_MS : _NETWORK_LIFE_MS;
    }

    /** Say why, and let the phone go. */
    _end(word) {
        this._Relay.screen({ title: this._Words_[W.TITLE], rows: [], note: { text: this._Words_[word], busy: false }, buttons: [this._closeButton()] });
        this._Relay.close();
    }

    // ------------------------------------------------------------------------
    // The screen
    // ------------------------------------------------------------------------

    // A moment later, once: an announcement and a press often come together.
    _draw() {
        if (this._draw_timer || this._Relay.closed) return;
        this._draw_timer = setTimeout(() => {
            this._draw_timer = null;
            if (this._Relay.closed) return;
            const Screen_ = this._screen();
            const text = JSON.stringify(Screen_);
            if (text === this._drawn) return;
            this._drawn = text;
            this._Relay.screen(Screen_);
        }, _DRAW_MS);
    }

    _screen() {
        const Rows = [...this._ROWS.values()];
        return {
            title:   this._Words_[W.TITLE],
            rows:    Rows.map(Row => this._rowOf(Row, Rows)),
            note:    this._note(Rows),
            buttons: [this._closeButton()],
        };
    }

    _rowOf(Row, Rows) {
        const { Device, state } = Row;
        const name   = Device.display_name;
        const shared = Rows.some(Other => Other !== Row && Other.Device.display_name === name);
        const texts  = [
            Device.vendor_name && Device.vendor_name !== name ? Device.vendor_name : null,
            state !== _ADDED && !Device.over_bluetooth ? this._Words_[W.ON_NETWORK] : null,
            state !== _ADDED && this._strongest === Row.id ? this._Words_[W.STRONGEST] : null,
        ];
        return {
            id:       Row.id,
            title:    shared && Device.label_tail ? `${name} …${Device.label_tail}` : name,
            text:     texts.filter(Boolean).join(' · '),
            field:    state === _EDITING
                ? { value: Row.code, placeholder: this._Words_[W.CODE_FIELD], keyboard: 'number', max: _CODE_MAX } : null,
            progress: state === _PAIRING ? _STAGE_AT[Row.stage] : null,
            caption:  this._caption(Row),
            buttons:  this._buttons(Row),
        };
    }

    _caption(Row) {
        switch (Row.state) {
            case _ADDED:   return this._Words_[W.ADDED];
            case _PAIRING: return this._Words_[Row.stopping ? W.STOPPING : Row.stage];
            case _EDITING: break;
            default:       return '';
        }
        if (Row.error) return Row.error;
        if (Row.Check_?.state === 'invalid' && Row.code !== '') return this._Words_[W.CODE_INVALID];
        if (Row.Check_?.state === 'other_device') return this._Words_[W.CODE_OTHER];
        if (Date.now() - Row.heard_at > this._lifeOf(Row)) return this._Words_[W.NOT_HEARD];
        return this._Words_[W.CODE_HINT];
    }

    _buttons(Row) {
        const button = (id, word, enabled, primary = false) => ({ id, label: this._Words_[word], enabled, primary });
        switch (Row.state) {
            case _IDLE:    return [button('add', W.ADD, !this._openRow())];
            case _EDITING: return [button('pair', W.PAIR, Row.Check_?.state === 'valid', true), button('cancel', W.CANCEL, true)];
            case _PAIRING: return [button('cancel', W.CANCEL, !Row.stopping && Row.stage !== PAIRING_STAGE.FINISHING)];
            default:       return [];
        }
    }

    _closeButton() {
        const added = [...this._ROWS.values()].some(Row => Row.state === _ADDED);
        return {
            id: 'close', label: this._Words_[added ? W.DONE : W.CLOSE], enabled: true, primary: added, closes: true,
            confirm: this._pairingRow()
                ? { text: this._Words_[W.CLOSE_STOPS], yes: this._Words_[W.CLOSE_YES], no: this._Words_[W.CLOSE_NO] } : null,
        };
    }

    _note(Rows) {
        const say = (word, busy = true) => ({ text: this._Words_[word], busy });
        if (this._pairingRow()) return { text: '', busy: false };
        const quiet = Date.now() - this._started > _QUIET_MS;
        if (Rows.length === 0) return say(quiet ? W.NONE_HEARD : W.LOOKING);
        if (this._setup_code !== null && quiet && !Rows.some(Row => this._fits(Row.Device))) return say(W.OTHER_HEARD);
        return say(W.LOOKING_MORE);
    }
}
