// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _modalCommission.jsx
// ============================================================================
// Handles both QR scanning and manual code entry for Matter commissioning.
//
// On success it shows a brief confirmation and closes. Naming and location are
// no longer collected here — the device surfaces in the home page's "Newly
// Commissioned Devices" section, where the user configures it at their leisure.
//
// Camera strategy:
//   • Enumerates rear-facing cameras on open, scores them to prefer main lens.
//   • Restores the previously-selected camera via localStorage.
//   • Polls every 250 ms; tries BarcodeDetector first, falls back to jsQR.
//   • Applies contrast enhancement before decode for low-contrast labels.

import { useState, useEffect, useRef, useCallback } from 'react';
import jsQR from 'jsqr';
import { extractSetupCode } from '../utils/helpers.js';
import { loadString, saveString } from '../utils/localPrefs.js';

import { useBodyScrollLock } from '../hooks/useBodyScrollLock.js';
import { useTouchScrollContain } from '../hooks/useTouchScrollContain.js';
import styles from './modalCommission.module.css';
import { useT } from '../context/I18nContext.jsx';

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

export default function Commission({ open, onClose, onCommission, onCommissionTarget, target = null }) {
    const { t } = useT();
    const overlayRef = useRef(null);
    useBodyScrollLock(open);
    // Don't let a drag on the modal reach the viewport behind it.
    useTouchScrollContain(overlayRef, open);

    // Targeted mode (Phase 1b): opened from a specific discovered device's "Add".
    // The precise paths are the 8-digit PIN (server targets it by long
    // discriminator) and a QR scan (already carries the long discriminator). The
    // imprecise 11-digit manual entry is dropped here so a targeted add can't
    // silently pair the wrong same-model unit.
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

    const pinValid = /^\d{8}$/.test(pinCode);

    // Success flips this to swap the entry UI for a brief confirmation. Naming
    // and location happen later from the home page's "Newly Commissioned
    // Devices" section, not here.
    const [commissioned, setCommissioned] = useState(false);

    const videoRef    = useRef(null);
    const canvasRef   = useRef(null);
    const streamRef   = useRef(null);
    const timerRef    = useRef(null);
    const camerasRef  = useRef([]);
    const camIndexRef = useRef(0);

    // Derived: which code is ready to commission (scan or manual tab). The PIN
    // tab is a separate targeted path, gated by pinValid rather than pendingCode.
    const pendingCode = activeTab === 'scan'
        ? scannedCode
        : activeTab === 'manual'
            ? (manualCode.trim() || null)
            : null;
    const canCommit = activeTab === 'pin' ? pinValid : !!pendingCode;

    // ---- Scanner start/stop ------------------------------------------------

    const stopScanner = useCallback(() => {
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
        if (name === 'scan') {
            setScannedCode(null);
            startScanner();
        } else {
            stopScanner();
        }
    }

    // ---- Camera switch button ----------------------------------------------

    async function switchCamera() {
        camIndexRef.current = (camIndexRef.current + 1) % camerasRef.current.length;
        stopScanner();
        await startScanner();
    }

    // ---- Commission --------------------------------------------------------

    async function handleCommission() {
        if (!canCommit) return;
        setBusy(true);
        setStatusMsg(t('commission.in_progress'));
        setStatusType('');
        try {
            // Targeted PIN path hands the discovery id + PIN to the server, which
            // resolves the long discriminator; every other path commissions by the
            // scanned/typed code as before.
            if (activeTab === 'pin') {
                await onCommissionTarget(target.discovery_id, Number(pinCode));
            } else {
                await onCommission(pendingCode);
            }
            setStatusMsg(t('commission.success'));
            setStatusType('success');
            stopScanner();
            setCommissioned(true);
            setBusy(false);
            // Stay open on a success confirmation; the user presses Done to close.
            // The device then appears in the home page's "Newly Commissioned
            // Devices" section for naming and location.
        } catch (err) {
            setStatusMsg(t('commission.failed', { error: err.message }));
            setStatusType('error');
            setBusy(false);
        }
    }

    // ---- Open / close lifecycle --------------------------------------------

    function handleClose() {
        stopScanner();
        // Persist camera preference
        const deviceId = camerasRef.current[camIndexRef.current]?.deviceId;
        if (deviceId) saveString('preferred_camera_id', deviceId);
        camerasRef.current = [];
        camIndexRef.current = 0;
        setCommissioned(false);
        onClose();
    }

    // Start scanner when modal opens on the scan tab
    useEffect(() => {
        if (!open) return;
        // Reset state on each open
        setActiveTab(defaultTab);
        setStatusMsg('');
        setStatusType('');
        setScannedCode(null);
        setManualCode('');
        setPinCode('');
        setBusy(false);
        setCommissioned(false);
        // Small delay to allow the video element to mount. Only autostart the
        // camera when the scanner is the landing tab (not in targeted PIN mode).
        const t = defaultTab === 'scan' ? setTimeout(startScanner, 50) : null;
        return () => {
            clearTimeout(t);
            stopScanner();
        };
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!open) return null;

    const confirmLabel = busy ? t('commission.commissioning') : t('commission.commission');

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

                {/* Tab bar — hidden when only one entry path applies (e.g. no
                    camera, or a PIN-only targeted add). */}
                {!commissioned && tabList.length > 1 && (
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

                {/* Scan tab */}
                {!commissioned && activeTab === 'scan' && (
                    <div className={`${styles.tabPanel} ${styles.active}`}>
                        <div className={styles.videoContainer}>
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
                        <p className={`${styles.scanHint}`}>
                            {t('commission.scan_hint')}
                        </p>
                    </div>
                )}

                {/* Manual tab */}
                {!commissioned && activeTab === 'manual' && (
                    <div className={`${styles.tabPanel} ${styles.active}`}>
                        <input
                            type="text"
                            placeholder={t('commission.code_placeholder')}
                            autoComplete="off"
                            value={manualCode}
                            onChange={e => setManualCode(e.target.value)}
                        />
                        <p className={`${styles.scanHint}`}>
                            {t('commission.manual_hint')}
                        </p>
                        {!CAMERA_AVAILABLE && (
                            <p className={`${styles.scanHint}`}>
                                {t('commission.scan_unavailable_hint')}
                            </p>
                        )}
                    </div>
                )}

                {/* PIN tab (targeted add) — 8-digit setup PIN only; the server
                    targets the exact device by its advertised discriminator. */}
                {!commissioned && activeTab === 'pin' && (
                    <div className={`${styles.tabPanel} ${styles.active}`}>
                        <input
                            type="text"
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={8}
                            placeholder={t('commission.pin_placeholder')}
                            value={pinCode}
                            onChange={e => setPinCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                            onKeyDown={e => { if (e.key === 'Enter' && pinValid && !busy) handleCommission(); }}
                        />
                        <p className={`${styles.scanHint}`}>
                            {t('commission.pin_hint')}
                        </p>
                    </div>
                )}

                {/* Status message */}
                <div className={`${styles.statusMsg} ${statusType ? ' ' + styles[statusType] : ''}`}>
                    {statusMsg}
                </div>

                {/* Post-commission hint — where to configure the new device. */}
                {commissioned && (
                    <p className="font-sm dim">{t('commission.setup_hint')}</p>
                )}

                {/* Buttons */}
                <div className="modal-buttons">
                    {!commissioned ? (
                        <>
                            <button
                                className="btn btn-secondary"
                                onClick={handleClose}
                                disabled={busy}
                            >
                                {t('common.cancel')}
                            </button>
                            {canCommit && (
                                <button
                                    className="btn btn-primary"
                                    onClick={handleCommission}
                                    disabled={busy}
                                >
                                    {confirmLabel}
                                </button>
                            )}
                        </>
                    ) : (
                        <button
                            className="btn btn-primary"
                            onClick={handleClose}
                        >
                            {t('common.done')}
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
