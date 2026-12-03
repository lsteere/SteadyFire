// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// modalCommission.jsx
// ============================================================================
// Handles both QR scanning and manual code entry for Matter commissioning.
//
// ★ It says up front when the server's Bluetooth cannot pair, where that is the
// Bluetooth that would be used. A new device is reached over Bluetooth first,
// and with the radio off (or anything else in the way) the attempt runs for minutes and ends "No commissionable device was discovered",
// which reads as a device fault. The System Monitor's reason is shown here,
// before the attempt, with Turn on where that is the fix — and again in the
// failure, as the likely cause.
//
// On success it shows a brief confirmation and closes. Naming and location are
// no longer collected here — the device surfaces in the home page's "Newly
// Commissioned Devices" section, where the user configures it at their leisure.
//
// ★ SUCCESS IS THE DEVICE ARRIVING, not only the request answering. A slow
// pairing (a sleepy Thread lock took ~6.5 min) can outlive this phone's hold on
// the reply — a reconnect loses it — yet the node still arrives, by the server's
// own node event, into `devices`. So while an attempt is out, or its reply was
// lost, a new unconfigured device appearing in `devices` IS the success. Before
// this, the lock was on Home while this sheet said "Failed", and each retry
// started a pairing that fought the one still running.
//
// ★ THIS PHONE CAN LEND ITS BLUETOOTH (design/Phone_Bluetooth_Design.md), for a
// device out of the server's range. Where both can, the sheet shows which
// Bluetooth will reach the device — This phone / Server — and ★★ THIS PHONE IS
// THE DEFAULT (user, 2026-11-30): whoever reads a code off a device, or scans
// it, is standing next to it, while a device the server merely HEARD may be too
// far to pair (a pairing at the edge of range ran 15 minutes and failed). With
// the phone chosen the main button is "Pick device": it opens the browser's own
// list (which opens only within a few seconds of a tap, so the list's options
// are fetched BEFORE it — BLUETOOTH_PICKER) and the pairing starts as soon as a
// device is picked. "Server" is one tap away. Where only the server can,
// nothing is asked. A "cancelled" from the list
// faster than a person could press Cancel is the browser refusing without
// showing it; that is said once and the phone is not offered again in this
// browser. A failed or stopped pairing asks again.
//
// ★ OR THROUGH THE HELPER APP (design/Bluetooth_Helper_Design.md), where this
// person has said it is installed: the main button opens it, and the server
// finds the device by its code, with no list. It also works where the browser's
// Bluetooth does not (plain HTTP, Firefox). The pairing is the helper's, not this
// window's: it is followed here through the pairings list, as Home follows it,
// and the device arriving is still the answer. Never forced: a line offers it.
// ★★ SWITCHED ON, IT IS THE ANSWER TO WHICH BLUETOOTH (user, 2026-12-02): the
// question is not asked. The other ways (browser, server) are offered only where
// nothing opened or the helper failed, for that once: the setting is a person's,
// not a phone's, and a device beside the server may be nowhere near this phone.
//
// ★ The last code sent is remembered (this browser only) and offered on both
// the Scan and Enter Code tabs — a retry after a failure, or a re-pair of the
// same unit after a factory reset, uses the same label code. ONE value for both
// tabs: a scanned MT: payload and a typed code are the same thing to
// onCommission. The targeted PIN tab neither saves nor offers it, because that
// PIN is bound to one discovered device and reusing it elsewhere pairs the
// wrong unit.
//
// Camera strategy:
//   • Enumerates rear-facing cameras on open, scores them to prefer main lens.
//   • Restores the previously-selected camera via localStorage.
//   • Polls every 250 ms; tries BarcodeDetector first, falls back to jsQR.
//   • Applies contrast enhancement before decode for low-contrast labels.

import { useState, useEffect, useRef, useCallback } from 'react';
import jsQR from 'jsqr';
import { extractSetupCode, isContainer } from '../utils/helpers.js';
import { loadString, saveString, loadFlag, saveFlag } from '../utils/localPrefs.js';
import { canLendBluetooth, lendBluetooth } from '../utils/bluetoothRelay.js';
import { isAndroid, helperLink, helperWords, openHelperInstall, openHelperLink } from '../utils/helperApp.js';

import { useBodyScrollLock } from '../hooks/useBodyScrollLock.js';
import { useSystemStatus } from '../hooks/useSystemStatus.js';
import { useUser } from '../context/UserContext.js';
import { useTouchScrollContain } from '../hooks/useTouchScrollContain.js';
import styles from './modalCommission.module.css';
import { useT } from '../context/I18nContext.jsx';
import { CancelIcon, CheckIcon } from '../utils/Icons.jsx';
import { COMMANDS, ERRORS, canRun } from '../../../shared/Shared.js';
import { isBleGap } from '../../../shared/CommissionReadiness.js';

// ---------------------------------------------------------------------------
// Camera helpers
// ---------------------------------------------------------------------------

// Score a camera label — penalise ultra-wide, reward main/standard lenses.
function scoreCamera(label) {
    const l = label.toLowerCase();
    if (/ultra.?wide|ultrawide|0\.5x|0\.6x|wide angle/.test(l)) return -1;
    if (/main|back camera|rear|telephoto|standard/.test(l))     return  2;
    return 0;
}

// Stretch image contrast to full 0-255 range — improves jsQR decode rate.
function enhanceContrast(imageData) {
    const d = imageData.data;
    let min = 255, max = 0;
    const gray = new Uint8Array(d.length / 4);
    for (let i = 0; i < d.length; i += 4) {
        const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        gray[i / 4] = g;
        if (g < min) min = g;
        if (g > max) max = g;
    }
    const range = max - min || 1;
    for (let i = 0; i < d.length; i += 4) {
        const v = ((gray[i / 4] - min) / range * 255) | 0;
        d[i] = d[i + 1] = d[i + 2] = v;
        d[i + 3] = 255;
    }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

// Camera/QR scanning requires a secure context (HTTPS or localhost); browsers
// block getUserMedia otherwise. Gate the Scan tab on this so an HTTP-served app
// offers manual entry only, instead of a dead camera view + "camera denied".
const CAMERA_AVAILABLE =
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    !!navigator.mediaDevices?.getUserMedia;

// The client's own "I don't know" failures (useWebSocket's clientError): the
// reply never came or the socket dropped, so the pairing may well be running.
const OUTCOME_UNKNOWN = new Set(['CLIENT_TIMEOUT', 'CONNECTION_CLOSED']);

const LAST_CODE_KEY = 'last_setup_code';
// This browser refused to show its Bluetooth list once: never offered again.
const PHONE_REFUSED_KEY = 'bluetooth_list_refused';
// A "cancelled" from the list sooner than this was no person's doing.
const PHONE_REFUSAL_MS = 500;
// Typing pauses this long before the list's options are asked for.
const PICKER_FETCH_DELAY_MS = 300;
// What can be typed on a discovered device's card: the PIN, or a manual setup code.
const TYPED_PIN_LENGTH   = 8;
const TYPED_CODE_LENGTHS = [TYPED_PIN_LENGTH, 11, 21];
const TYPED_CODE_MAX     = Math.max(...TYPED_CODE_LENGTHS);

// Devices awaiting setup — the set a newly paired one joins.
const newDeviceCids = (devices) => (devices || [])
    .filter(d => d.is_new && !isContainer(d))
    .map(d => d.device_cid);

// The first thing stopping Bluetooth pairing, from the System Monitor's rows —
// the radio's own subsystem, then each protocol's use of it. Null when nothing is.
function firstBleGap(Status_) {
    const Rows_ = Status_?.subsystems ?? [];
    const Ordered_ = [
        ...Rows_.filter(Row => Row.key === 'bluetooth'),
        ...Rows_.filter(Row => Row.group === 'protocol'),
    ];
    for (const Row of Ordered_) {
        const gap = Row.detail?.gaps?.find(isBleGap);
        if (gap) return gap;
    }
    return null;
}

export default function Commission({ open, onClose, onCommission, onCommissionTarget, send, target = null, devices = [],
                                     pairings = [], failedPairings = [], onStopPairing }) {
    const { t, tError, lang } = useT();
    const { user, settings, updateSetting } = useUser();
    const overlayRef = useRef(null);
    useBodyScrollLock(open);
    // Don't let a drag on the modal reach the viewport behind it.
    useTouchScrollContain(overlayRef, open);

    // Targeted mode (Phase 1b): opened from a specific discovered device's "Add".
    // A QR scan carries the long discriminator. A typed PIN or setup code goes with
    // the card's id and the server supplies the discriminator, so it cannot pair
    // another unit of the same model.
    const targeted   = !!target;
    const defaultTab = targeted ? 'pin' : (CAMERA_AVAILABLE ? 'scan' : 'manual');
    const tabList    = targeted
        ? ['pin', ...(CAMERA_AVAILABLE ? ['scan'] : [])]
        : [...(CAMERA_AVAILABLE ? ['scan'] : []), 'manual'];

    const [activeTab,    setActiveTab]    = useState(defaultTab);
    const [statusMsg,    setStatusMsg]    = useState('');
    const [statusType,   setStatusType]   = useState('');   // '' | 'error' | 'success'
    const [scannedCode,  setScannedCode]  = useState(null); // code ready to commission
    const [manualCode,   setManualCode]   = useState('');
    const [pinCode,      setPinCode]      = useState('');   // 8-digit setup PIN (targeted)
    const [busy,         setBusy]         = useState(false);
    const [multipleCams, setMultipleCams] = useState(false);
    const [lastCode,     setLastCode]     = useState('');   // last code sent, from this browser

    const pinValid = TYPED_CODE_LENGTHS.includes(pinCode.length);

    // This phone's Bluetooth (see the header). `picker` is the server's answer
    // for the current code: the list's options, or null when it cannot.
    const [picker,       setPicker]       = useState(null);
    const [phoneRefused, setPhoneRefused] = useState(() => loadFlag(PHONE_REFUSED_KEY));
    const [path,         setPath]         = useState(null);    // null | 'phone' | 'server'
    const [picked,       setPicked]       = useState(null);    // the BluetoothDevice picked on the phone
    // Still asking whether the phone can be used: Commission waits, or it would
    // show for a moment and then give way to the question.
    const [pickerPending, setPickerPending] = useState(false);
    const browserCapable = canLendBluetooth() && !phoneRefused && canRun(user, COMMANDS.BLUETOOTH_PICKER);
    // The helper app: could this phone use it, and does this person?
    const [instead,      setInstead]      = useState(null);    // this once: null | 'browser' | 'server'
    const [helperFailed, setHelperFailed] = useState(false);   // the helper did not pair it
    const helperPossible = isAndroid() && canRun(user, COMMANDS.BLUETOOTH_HELPER_PASS);
    const helperOn       = helperPossible && settings?.helper_app === 1;
    const usesHelper     = helperOn && instead !== 'server' && !(instead === 'browser' && browserCapable);
    const phoneCapable   = usesHelper || (browserCapable && instead !== 'server');
    // A pairing handed to the helper: { link, seen, pairing_id, stopping }. `seen`
    // is the pairings there already; pairing_id is null until the helper joins.
    const [helper,       setHelper]       = useState(null);

    // A device found on the NETWORK has no use for Bluetooth; one found over it,
    // and an untargeted add, need the radio. `radioOn` hides a radio_off the
    // health check has not caught up on.
    const needsRadio   = !target || !!target.over_bluetooth;
    const Status_      = useSystemStatus(send, open && needsRadio);
    const [radioOn,    setRadioOn]    = useState(false);
    const [powering,   setPowering]   = useState(false);
    const reported_gap = firstBleGap(Status_);
    const ble_gap      = reported_gap === 'radio_off' && radioOn ? null : reported_gap;
    const canTurnOn    = ble_gap === 'radio_off' && canRun(user, COMMANDS.SYSTEM_BT_POWER_ON);

    async function turnBluetoothOn() {
        setPowering(true);
        try {
            const r = await send(COMMANDS.SYSTEM_BT_POWER_ON);
            if (r?.restarting) {
                setRadioOn(true);
                setStatusMsg(t('serverconfig.bt_on_restarting')); setStatusType('success');
            }
            else if (r?.powered) setRadioOn(true);
            else { setStatusMsg(t('serverconfig.bt_still_off')); setStatusType('error'); }
        } catch (err) {
            setStatusMsg(t('commission.failed', { error: err.message }));
            setStatusType('error');
        } finally {
            setPowering(false);
        }
    }

    // Success flips this to swap the entry UI for a brief confirmation. Naming
    // and location happen later from the home page's "Newly Commissioned
    // Devices" section, not here.
    const [commissioned, setCommissioned] = useState(false);
    // The reply was lost but the pairing may not be over — waiting on the
    // device itself. A second Commission is not offered: it would take over from
    // the one the server is still running, which may be about to finish.
    const [stillPairing, setStillPairing] = useState(false);
    // Unconfigured devices when the attempt started; a cid outside it is ours.
    const knownRef = useRef(null);

    const videoRef    = useRef(null);
    const canvasRef   = useRef(null);
    const streamRef   = useRef(null);
    const timerRef    = useRef(null);
    const camerasRef  = useRef([]);
    const camIndexRef = useRef(0);
    // Bumped by every stop, so a start still awaiting the camera when it was
    // stopped knows to hand the stream back instead of keeping it live.
    const scanGenRef  = useRef(0);

    // Derived: which code is ready to commission (scan or manual tab). The PIN
    // tab is a separate targeted path, gated by pinValid rather than pendingCode.
    const pendingCode = activeTab === 'scan'
        ? scannedCode
        : activeTab === 'manual'
            ? (manualCode.trim() || null)
            : null;
    const canCommit = activeTab === 'pin' ? pinValid : !!pendingCode;

    // What the list is asked for — for a waiting device's card, by the card
    // (only one heard over Bluetooth: one on the network needs no Bluetooth);
    // otherwise by the code. Asked before any tap; a new code asks the
    // question again.
    const pickerFor = target
        ? (target.over_bluetooth ? { discovery_id: target.discovery_id } : null)
        : (pendingCode ? { setup_code: pendingCode } : null);
    const picker_key = pickerFor ? JSON.stringify(pickerFor) : null;
    useEffect(() => {
        setPicker(null);
        setPath(null);
        setPicked(null);
        const asking = !!(open && phoneCapable && pickerFor);
        setPickerPending(asking);
        if (!asking) return;
        let live = true;
        const timer = setTimeout(() => {
            send(COMMANDS.BLUETOOTH_PICKER, pickerFor)
                .then(r => { if (live) setPicker(r?.picker ?? null); })
                .catch(() => {})
                .finally(() => { if (live) setPickerPending(false); });
        }, PICKER_FETCH_DELAY_MS);
        return () => { live = false; clearTimeout(timer); };
    }, [open, phoneCapable, picker_key]); // eslint-disable-line react-hooks/exhaustive-deps

    // ---- Scanner start/stop ------------------------------------------------

    const stopScanner = useCallback(() => {
        scanGenRef.current++;
        clearInterval(timerRef.current);
        timerRef.current = null;
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => t.stop());
            streamRef.current = null;
        }
        if (videoRef.current) videoRef.current.srcObject = null;
    }, []);

    const startScanner = useCallback(async () => {
        if (!videoRef.current || !canvasRef.current) return;
        const gen = scanGenRef.current;

        if (typeof jsQR === 'undefined') {
            setStatusMsg(t('commission.qr_unavailable'));
            setStatusType('error');
            return;
        }

        try {
            // Enumerate cameras once per modal open
            if (camerasRef.current.length === 0) {
                const devices = await navigator.mediaDevices.enumerateDevices();
                let rear = devices.filter(d =>
                    d.kind === 'videoinput' &&
                    !d.label.toLowerCase().includes('front') &&
                    !d.label.toLowerCase().includes('selfie')
                );
                if (rear.length === 0) rear = devices.filter(d => d.kind === 'videoinput');
                rear.sort((a, b) => scoreCamera(b.label) - scoreCamera(a.label));
                camerasRef.current = rear;
                setMultipleCams(rear.length > 1);

                // Restore previously preferred camera
                const savedId  = loadString('preferred_camera_id');
                const savedIdx = savedId ? rear.findIndex(c => c.deviceId === savedId) : -1;
                camIndexRef.current = savedIdx !== -1 ? savedIdx : 0;
            }

            const deviceId = camerasRef.current[camIndexRef.current]?.deviceId;
            const stream   = await navigator.mediaDevices.getUserMedia({
                video: {
                    deviceId:   deviceId ? { exact: deviceId } : undefined,
                    facingMode: deviceId ? undefined : 'environment',
                    width:  { ideal: 3840 },
                    height: { ideal: 2160 },
                },
            });

            if (gen !== scanGenRef.current || !videoRef.current) {
                stream.getTracks().forEach(t => t.stop());
                return;
            }

            streamRef.current            = stream;
            videoRef.current.srcObject   = stream;

            // Apply continuous autofocus after stream starts (getUserMedia ignores it)
            const track = stream.getVideoTracks()[0];
            const caps  = track.getCapabilities?.() || {};
            if (caps.focusMode?.includes('continuous')) {
                track.applyConstraints({ focusMode: 'continuous' }).catch(() => {});
            }

            const ctx      = canvasRef.current.getContext('2d');
            const detector = 'BarcodeDetector' in window
                ? new BarcodeDetector({ formats: ['qr_code'] })
                : null;

            timerRef.current = setInterval(async () => {
                const video = videoRef.current;
                if (!video || video.readyState < 2 || video.videoWidth === 0) return;

                // Crop to center 60% — matches the scan-frame guide overlay
                const vw = video.videoWidth, vh = video.videoHeight;
                const cropW = vw * 0.6, cropH = vh * 0.6;
                const outSize = 600;

                canvasRef.current.width  = outSize;
                canvasRef.current.height = outSize;
                ctx.drawImage(video, (vw - cropW) / 2, (vh - cropH) / 2, cropW, cropH, 0, 0, outSize, outSize);

                try {
                    let raw = null;

                    // Enhance contrast — critical for small or low-contrast codes
                    const imageData = ctx.getImageData(0, 0, outSize, outSize);
                    enhanceContrast(imageData);
                    ctx.putImageData(imageData, 0, 0);

                    if (detector) {
                        const barcodes = await detector.detect(canvasRef.current);
                        if (barcodes.length > 0) raw = barcodes[0].rawValue;
                    }
                    if (!raw) {
                        const enhanced = ctx.getImageData(0, 0, outSize, outSize);
                        const code = jsQR(enhanced.data, outSize, outSize, { inversionAttempts: 'attemptBoth' });
                        if (code) raw = code.data;
                    }
                    if (raw) {
                        stopScanner();
                        const setupCode = extractSetupCode(raw);
                        setScannedCode(setupCode);
                        setStatusMsg(t('commission.scanned', { code: setupCode }));
                        setStatusType('');
                    }
                } catch (_) {}
            }, 250);

        } catch (_) {
            setStatusMsg(t('commission.camera_denied'));
            setStatusType('error');
        }
    }, [stopScanner, t]);

    // ---- Tab switching -----------------------------------------------------

    function switchTab(name) {
        setActiveTab(name);
        setStatusMsg('');
        setStatusType('');
        if (name === 'scan') setScannedCode(null);
    }

    // ---- Camera switch button ----------------------------------------------

    async function switchCamera() {
        camIndexRef.current = (camIndexRef.current + 1) % camerasRef.current.length;
        stopScanner();
        await startScanner();
    }

    // ---- Last code ---------------------------------------------------------

    // On Scan it stands in for a scan; on Enter Code it fills the field, where
    // it can still be edited.
    function applyLastCode() {
        if (activeTab === 'scan') {
            stopScanner();
            setScannedCode(lastCode);
            setStatusMsg(t('commission.using_last', { code: lastCode }));
            setStatusType('');
        } else {
            setManualCode(lastCode);
        }
    }

    // ---- Commission --------------------------------------------------------

    // Stay open on a success confirmation; the user presses Done to close. The
    // device then appears in the home page's "Newly Commissioned Devices"
    // section for naming and location.
    function succeed() {
        knownRef.current = null;
        setStatusMsg(t('commission.success'));
        setStatusType('success');
        stopScanner();
        setStillPairing(false);
        setHelper(null);
        setCommissioned(true);
        setBusy(false);
    }

    function waitForDevice() {
        setStatusMsg(t('commission.still_pairing'));
        setStatusType('');
        stopScanner();
        setStillPairing(true);
        setBusy(false);
    }

    function rememberCode() {
        if (activeTab === 'pin') return;
        saveString(LAST_CODE_KEY, pendingCode);
        setLastCode(pendingCode);
    }

    // What was typed on a waiting device's card: its PIN, or its setup code.
    function typedSecret() {
        return pinCode.length === TYPED_PIN_LENGTH ? { setup_pin_code: Number(pinCode) } : { setup_code: pinCode };
    }

    /**
     * @param {?object} relay - { name } when this phone lends its Bluetooth
     */
    async function handleCommission(relay = null) {
        if (!canCommit) return;
        knownRef.current = new Set(newDeviceCids(devices));
        rememberCode();
        setBusy(true);
        setStatusMsg(t(relay ? 'commission.in_progress_phone' : 'commission.in_progress'));
        setStatusType('');
        try {
            // Targeted path hands the discovery id + typed code to the server, which
            // resolves the long discriminator; every other path commissions by the
            // scanned/typed code as before.
            if (activeTab === 'pin') {
                await onCommissionTarget(target.discovery_id, { ...typedSecret(), ...(relay ? { relay } : {}) });
            } else {
                await onCommission(pendingCode, relay);
            }
            if (!knownRef.current) return;   // the device already arrived
            succeed();
        } catch (err) {
            if (!knownRef.current) return;
            if (OUTCOME_UNKNOWN.has(err?.code)) { waitForDevice(); return; }
            knownRef.current = null;
            // Ended without a device: which Bluetooth to use is asked again.
            setPath(null);
            setPicked(null);
            if (err?.code === ERRORS.PAIRING_STOPPED) {
                setStatusMsg(t('commission.stopped'));
                setStatusType('');
                setStillPairing(false);
                setBusy(false);
                return;
            }
            // Unfinished is not refused — its own words say what to check.
            // The server's radio is no likely cause when the phone's was used.
            setStatusMsg(err?.code === ERRORS.COMMISSION_UNFINISHED
                ? tError(err)
                : ble_gap && !relay
                    ? t('commission.failed_ble', { error: err.message, reason: t(`monitor.gap_${ble_gap}`) })
                    : t('commission.failed', { error: err.message }));
            setStatusType('error');
            setBusy(false);
        }
    }

    /**
     * "Pick device": the browser's own list — opened straight from the tap,
     * since it opens only within one — then the pairing, at once: the pick is
     * the go-ahead. EVERY device is listed: a maker may name it after the
     * product (see MatterCommissioning.bluetoothPicker), so the sheet says what
     * to look for. A wrong pick fails at the code, as a wrong code does.
     */
    async function pickAndPair() {
        if (!picker || busy) return;
        setPath('phone');
        const started = performance.now();
        let Device;
        try {
            Device = await navigator.bluetooth.requestDevice(picker.request);
        } catch (err) {
            if (err?.name === 'NotFoundError' && performance.now() - started < PHONE_REFUSAL_MS) {
                saveFlag(PHONE_REFUSED_KEY, true);
                setPhoneRefused(true);
                setStatusMsg(t('commission.phone_refused'));
                setStatusType('error');
            }
            return;   // otherwise a person cancelled: nothing to say
        }
        setPicked(Device);
        // The picked device is lent to the pairing until it ends.
        const release = lendBluetooth(Device, send);
        try {
            await handleCommission({ name: Device.name ?? null });
        } finally {
            release();
        }
    }

    /**
     * Hand the pairing to the helper app: a pass for it, and the link that opens
     * it. The link is kept, because a browser may not follow one that comes after
     * a wait, and never says whether anything opened.
     */
    async function openHelper() {
        if (!canCommit || busy) return;
        rememberCode();
        setPath('phone');
        setHelperFailed(false);
        setBusy(true);
        setStatusMsg('');
        setStatusType('');
        try {
            const Target_ = activeTab === 'pin'
                ? { discovery_id: target.discovery_id, ...typedSecret() }
                : { setup_code: pendingCode };
            const { pass, expires_in_ms } = await send(COMMANDS.BLUETOOTH_HELPER_PASS, { ...Target_, words: helperWords(t) });
            knownRef.current = new Set(newDeviceCids(devices));
            const link = helperLink(pass, settings?.server_name);
            setHelper({
                link,
                expires_at: Date.now() + expires_in_ms,
                seen:       new Set([...pairings, ...failedPairings].map(Row => Row.pairing_id)),
                pairing_id: null,
                stopping:   false,
            });
            stopScanner();
            setStatusMsg(t('commission.helper_opening'));
            openHelperLink(link);
        } catch (err) {
            setStatusMsg(t('commission.failed', { error: tError(err) }));
            setStatusType('error');
        } finally {
            setBusy(false);
        }
    }

    // Back to the code, with how it ended.
    function leaveHelper(msg = '', type = '') {
        knownRef.current = null;
        setHelper(null);
        setHelperFailed(type === 'error');
        setPath(null);
        setStillPairing(false);
        setStatusMsg(msg);
        setStatusType(type);
    }

    // The helper's pairing, as the server lists it: begun, failed, stopped, or
    // gone from the list because it worked and the device is about to arrive.
    useEffect(() => {
        if (!helper || commissioned) return;
        const isOurs = Row => Row.mine && (helper.pairing_id ? Row.pairing_id === helper.pairing_id : !helper.seen.has(Row.pairing_id));
        const Failed = failedPairings.find(isOurs);
        if (Failed) {
            leaveHelper(t('commission.failed', { error: tError(Failed) }), 'error');
            return;
        }
        const Running = pairings.filter(isOurs).sort((a, b) => Number(b.pairing_id) - Number(a.pairing_id))[0];
        if (Running) {
            if (!helper.pairing_id || (Running.stopping && !helper.stopping)) {
                setHelper(Was_ => ({ ...Was_, pairing_id: Running.pairing_id, stopping: !!Running.stopping }));
                setStatusMsg(t('commission.in_progress_helper'));
            }
        } else if (helper.pairing_id) {
            if (helper.stopping) leaveHelper(t('commission.stopped'));
            else { setHelper(null); waitForDevice(); }
        }
    }, [helper, pairings, failedPairings, commissioned]); // eslint-disable-line react-hooks/exhaustive-deps

    // A pass nobody used.
    useEffect(() => {
        if (!helper || helper.pairing_id) return;
        const timer = setTimeout(() => leaveHelper(t('commission.helper_not_joined'), 'error'),
            Math.max(0, helper.expires_at - Date.now()));
        return () => clearTimeout(timer);
    }, [helper]); // eslint-disable-line react-hooks/exhaustive-deps

    // The device arriving is the answer, whatever the request is doing.
    useEffect(() => {
        const known = knownRef.current;
        if (!known || commissioned) return;
        if (newDeviceCids(devices).some(cid => !known.has(cid))) succeed();
    }, [devices]); // eslint-disable-line react-hooks/exhaustive-deps

    // ---- Open / close lifecycle --------------------------------------------

    function handleClose() {
        stopScanner();
        // Persist camera preference
        const deviceId = camerasRef.current[camIndexRef.current]?.deviceId;
        if (deviceId) saveString('preferred_camera_id', deviceId);
        camerasRef.current = [];
        camIndexRef.current = 0;
        knownRef.current = null;
        setCommissioned(false);
        setStillPairing(false);
        setHelper(null);
        onClose();
    }

    // Reset state on each open
    useEffect(() => {
        if (!open) return;
        // Reset state on each open
        setActiveTab(defaultTab);
        setStatusMsg('');
        setStatusType('');
        setScannedCode(null);
        setManualCode('');
        setPinCode('');
        setLastCode(loadString(LAST_CODE_KEY));
        setBusy(false);
        setCommissioned(false);
        setStillPairing(false);
        setPath(null);
        setPicked(null);
        setPhoneRefused(loadFlag(PHONE_REFUSED_KEY));
        setInstead(null);
        setHelperFailed(false);
        setHelper(null);
        knownRef.current = null;
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    // ★ The camera runs while the Scan panel shows and has no code yet. It is
    // started HERE, after the render that mounts the panel — started from the
    // tab tap, it ran before the video element existed, gave up silently, and
    // Enter Code → Scan left a blank frame. Leaving the tab, capturing a code
    // or closing all stop it through the cleanup.
    useEffect(() => {
        if (!open || activeTab !== 'scan' || scannedCode) return;
        startScanner();
        return stopScanner;
    }, [open, activeTab, scannedCode, startScanner, stopScanner]);

    if (!open) return null;

    // The code-entry UI, hidden once there is nothing left to enter.
    const entering     = !commissioned && !stillPairing && !helper;
    // This window's own pairing, to stop: the newest one this session started
    // that the server is still running (App.Pairing marks it `mine`).
    const pairing      = helper ? pairings.find(Row => Row.pairing_id === helper.pairing_id) ?? null
        : (busy || stillPairing)
        ? pairings.filter(Row => Row.mine).sort((a, b) => Number(b.pairing_id) - Number(a.pairing_id))[0] ?? null
        : null;
    const confirmLabel = busy ? t('commission.commissioning') : t('commission.commission');
    // A phone can reach the device for this code. The helper, switched on, is the
    // choice already made; the browser's Bluetooth or the server's is asked.
    const phoneFits    = entering && !!picker;
    const askPath      = phoneFits && !usesHelper;
    // This phone unless Server was chosen; a failed pairing comes back to it.
    const chosen       = path ?? 'phone';
    const viaPhone     = phoneFits && (usesHelper || chosen === 'phone');
    // The server's radio is the only way: no phone to lend, or a waiting device
    // a phone cannot pair. (No answer for a typed code is usually half a code.)
    const onlyServer   = !phoneCapable || (targeted && !pickerPending && !picker);
    const viaServer    = needsRadio && (onlyServer || (askPath && chosen === 'server'));
    const pathReady    = phoneFits || !pickerPending;
    const commit       = () => (!viaPhone ? handleCommission() : usesHelper ? openHelper() : pickAndPair());
    const commitLabel  = !viaPhone || busy ? confirmLabel
        : usesHelper ? t('commission.open_helper') : t('commission.pick_device');
    const offerLast    = !!lastCode && !busy && (activeTab === 'scan' ? !scannedCode
        : activeTab === 'manual' && manualCode.trim() !== lastCode);
    const lastButton   = offerLast && (
        <button className="btn btn-secondary" onClick={applyLastCode}>
            {t('commission.use_last', { code: lastCode })}
        </button>
    );

    // The other ways, this once, where the helper did not do it.
    const takeInstead  = (way) => { leaveHelper(); setInstead(way); };
    const otherWays    = (
        <>
            {browserCapable && (
                <button className="btn btn-secondary" onClick={() => takeInstead('browser')}>
                    {t('commission.helper_in_browser')}
                </button>
            )}
            <button className="btn btn-secondary" onClick={() => takeInstead('server')}>
                {t('commission.helper_use_server')}
            </button>
        </>
    );

    return (
        <div className="modal-overlay" ref={overlayRef}>
            <div className="modal">
                <h2 className="font-xl">{t('devices.add_device')}</h2>

                {/* Targeted add: name the device being paired. */}
                {targeted && !commissioned && (
                    <p className="font-md dim my-0">
                        {t('commission.adding', { name: target.display_name })}
                    </p>
                )}

                {/* Range — the SERVER's radio has to reach the device. Where this
                    phone can do it instead, the question or the helper's line
                    says what applies. */}
                {entering && needsRadio && onlyServer && (
                    <p className="font-md dim my-0">{t('commission.ble_range')}</p>
                )}

                {/* The server's Bluetooth cannot pair — said before the attempt, not
                    after, and only where it is the one that would. */}
                {entering && viaServer && ble_gap && (
                    <div className="col gap-sm">
                        <p className="font-md text-warning my-0">
                            {t('commission.ble_blocked', { reason: t(`monitor.gap_${ble_gap}`) })}
                        </p>
                        {canTurnOn && (
                            <button
                                className="btn btn-secondary"
                                style={{ alignSelf: 'flex-start' }}
                                onClick={turnBluetoothOn}
                                disabled={powering}
                            >
                                {powering ? t('serverconfig.bt_turning_on') : t('serverconfig.bt_turn_on')}
                            </button>
                        )}
                    </div>
                )}

                {/* Tab bar — hidden when only one entry path applies (e.g. no
                    camera, or a PIN-only targeted add). */}
                {entering && tabList.length > 1 && (
                    <div className={styles.tabBar} role="tablist">
                        {tabList.map(tab => (
                            <button
                                key={tab}
                                role="tab"
                                aria-selected={activeTab === tab}
                                className={`tab${activeTab === tab ? ' tab-active' : ''}`}
                                onClick={() => !busy && switchTab(tab)}
                            >
                                {tab === 'scan'   ? t('commission.tab_scan')
                                    : tab === 'pin' ? t('commission.tab_pin')
                                        : t('commission.tab_manual')}
                            </button>
                        ))}
                    </div>
                )}

                {/* Scan tab. Once a code is in hand the camera has stopped, so its
                    frame and hint go — a black square held through minutes of
                    pairing. Hidden, not unmounted: startScanner needs the
                    video element to exist. */}
                {entering && activeTab === 'scan' && (
                    <div className={`${styles.tabPanel} ${styles.active}`}>
                        <div className={styles.videoContainer} hidden={!!scannedCode}>
                            <video ref={videoRef} autoPlay playsInline muted />
                            <canvas ref={canvasRef} style={{ display: 'none' }} />
                            <div className={styles.scanFrame} />
                            {multipleCams && (
                                <button
                                    onClick={switchCamera}
                                    style={{
                                        position: 'absolute', top: 8, right: 8,
                                        background: 'var(--sheet-overlay)', border: '1px solid var(--text-on-accent)',
                                        color: 'var(--text-on-accent)', borderRadius: 'var(--radius-md)', padding: 'var(--space-xs) var(--space-md)',
                                        fontSize: 'var(--font-size-sm)', cursor: 'pointer',
                                    }}
                                >
                                    {t('commission.switch_camera')}
                                </button>
                            )}
                        </div>
                        <p className="font-md dim" hidden={!!scannedCode}>
                            {t('commission.scan_hint')}
                        </p>
                        {lastButton}
                    </div>
                )}

                {/* Manual tab */}
                {entering && activeTab === 'manual' && (
                    <div className={`${styles.tabPanel} ${styles.active}`}>
                        <input
                            type="text"
                            placeholder={t('commission.code_placeholder')}
                            autoComplete="off"
                            spellCheck={false}
                            value={manualCode}
                            onChange={e => setManualCode(e.target.value)}
                        />
                        {lastButton}
                        <p className="font-md dim">
                            {t('commission.manual_hint')}
                        </p>
                        {!CAMERA_AVAILABLE && (
                            <p className="font-md dim">
                                {t('commission.scan_unavailable_hint')}
                            </p>
                        )}
                    </div>
                )}

                {/* Typed tab (targeted add) — the setup code or PIN; the server
                    targets the exact device by its advertised discriminator. */}
                {entering && activeTab === 'pin' && (
                    <div className={`${styles.tabPanel} ${styles.active}`}>
                        <input
                            type="text"
                            inputMode="numeric"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder={t('commission.pin_placeholder')}
                            value={pinCode}
                            onChange={e => setPinCode(e.target.value.replace(/\D/g, '').slice(0, TYPED_CODE_MAX))}
                            onKeyDown={e => { if (e.key === 'Enter' && pinValid && !busy && pathReady) commit(); }}
                        />
                        <p className="font-md dim">
                            {t('commission.pin_hint')}
                        </p>
                    </div>
                )}

                {/* Status message — a paragraph like the rest, so it takes the
                    modal's line spacing, and only there while it has something
                    to say rather than holding a blank band above the buttons. */}
                {statusMsg && (
                    <p className={`font-md ${styles.statusMsg} ${statusType ? styles[statusType] : 'dim'}`}>
                        {pairing?.stopping ? t('pairing.stopping') : statusMsg}
                    </p>
                )}

                {/* Which Bluetooth reaches the device: the browser's or the server's. Held
                    still while a pairing runs. */}
                {askPath && (
                    <div className="col gap-sm">
                        <p className="font-md my-0">{t('commission.path_question')}</p>
                        <div className="row gap-sm" role="group" aria-label={t('commission.path_question')}>
                            <button
                                className={`btn ${chosen === 'phone' ? 'btn-primary' : 'btn-secondary'}`}
                                aria-pressed={chosen === 'phone'}
                                onClick={() => { setPath('phone'); setPicked(null); }}
                                disabled={busy}
                            >{t('commission.path_phone')}</button>
                            <button
                                className={`btn ${chosen === 'server' ? 'btn-primary' : 'btn-secondary'}`}
                                aria-pressed={chosen === 'server'}
                                onClick={() => { setPath('server'); setPicked(null); }}
                                disabled={busy}
                            >{t('commission.path_server')}</button>
                        </div>
                        <p className="font-md dim my-0">{t('commission.path_hint')}</p>
                        {/* The list shows every device nearby: say which is this one. */}
                        {chosen === 'phone' && (picked ? (
                            <p className="font-md my-0">
                                {t('commission.path_picked', { name: picked.name || t('commission.path_unnamed') })}
                            </p>
                        ) : (
                            <p className="font-md dim my-0">
                                {t('commission.phone_look_for', { name: picker.look_for })}
                            </p>
                        ))}
                    </div>
                )}

                {/* The helper, switched on: nothing to choose until it has failed. */}
                {phoneFits && usesHelper && !busy && (
                    <div className="col gap-sm">
                        <p className="font-md dim my-0">{t('commission.helper_hint')}</p>
                        {helperFailed && <div className="row gap-sm wrap">{otherWays}</div>}
                    </div>
                )}

                {/* The helper app, for a phone that could use it, offered to a
                    person without it. */}
                {entering && needsRadio && helperPossible && !helperOn && !busy && (
                    <div className="col gap-sm">
                        <p className="font-md dim my-0">{t('commission.helper_offer')}</p>
                        <div className="row gap-sm wrap">
                            <button className="btn btn-secondary" onClick={() => openHelperInstall(lang)}>
                                {t('commission.helper_install')}
                            </button>
                            <button className="btn btn-secondary" onClick={() => updateSetting('helper_app', 1)}>
                                {t('commission.helper_have')}
                            </button>
                        </div>
                    </div>
                )}

                {/* Waiting for the helper. Nothing here can tell whether it opened. */}
                {helper && !helper.pairing_id && (
                    <div className="col gap-sm">
                        <p className="font-md dim my-0">{t('commission.helper_nothing')}</p>
                        <div className="row gap-sm wrap">
                            <button className="btn btn-secondary" onClick={() => openHelperLink(helper.link)}>
                                {t('commission.helper_again')}
                            </button>
                            <button className="btn btn-secondary" onClick={() => openHelperInstall(lang)}>
                                {t('commission.helper_install')}
                            </button>
                            {otherWays}
                        </div>
                    </div>
                )}

                {/* Post-commission hint — where to configure the new device. */}
                {commissioned && (
                    <p className="font-md dim">{t('commission.setup_hint')}</p>
                )}

                {/* Buttons */}
                <div className="modal-buttons">
                    {!commissioned ? (
                        <>
                            {/* ★★ NO ✕ WHILE A PAIRING REQUEST RUNS (user,
                                2026-11-30): beside Stop it reads as cancel, and a
                                person who takes it for one and switches apps ends a
                                pairing through the phone. Stop is the one way to end
                                a pairing; the back gesture still leaves the page,
                                and the pairing goes on (Home lists it). Shown once
                                the reply is lost (stillPairing): the socket dropped,
                                so nothing runs on this phone, and that screen would
                                otherwise have no way out. */}
                            {!busy && (
                                <button
                                    className="btn btn-icon"
                                    title={stillPairing || helper?.pairing_id ? t('commission.close_continues') : t('common.cancel')}
                                    onClick={handleClose}
                                ><CancelIcon /></button>
                            )}
                            {pairing && onStopPairing && !pairing.stopping && (
                                <button
                                    className="btn btn-secondary"
                                    onClick={() => onStopPairing(pairing.pairing_id)}
                                >
                                    {t('pairing.stop')}
                                </button>
                            )}
                            {canCommit && entering && pathReady && (
                                <button
                                    className="btn btn-primary"
                                    onClick={commit}
                                    disabled={busy}
                                >
                                    {commitLabel}
                                </button>
                            )}
                        </>
                    ) : (
                        <button
                            className="btn btn-icon"
                            title={t('common.done')}
                            onClick={handleClose}
                        ><CheckIcon /></button>
                    )}
                </div>
            </div>
        </div>
    );
}
