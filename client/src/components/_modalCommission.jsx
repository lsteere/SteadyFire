// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _modalCommission.jsx
// ============================================================================
// Handles both QR scanning and manual code entry for Matter commissioning.
//
// After a successful commission, a setup panel always offers optional service
// names and a device location. Services whose label would collide with a
// same-type twin (a sibling on this device, or an existing service that would
// share the same location) carry an amber nudge urging a name.
//
// Camera strategy:
//   • Enumerates rear-facing cameras on open, scores them to prefer main lens.
//   • Restores the previously-selected camera via localStorage.
//   • Polls every 250 ms; tries BarcodeDetector first, falls back to jsQR.
//   • Applies contrast enhancement before decode for low-contrast labels.

import { useState, useEffect, useRef, useCallback } from 'react';
import jsQR from 'jsqr';
import { extractSetupCode, OFFLINE_TIERS, serviceLabel, locationPathParts, locationPathFull } from '../utils/helpers.js';
import { COMMANDS } from '../../../shared/Shared.js';

import BottomSheet, { locationOptions } from './_bottomSheet.jsx';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock.js';
import styles from './_modalCommission.module.css';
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

export default function Commission({ open, onClose, onCommission, onCommissionTarget, target = null, newlyCommissionedDevice, send, devices = [], locations = [] }) {
    const { t } = useT();
    useBodyScrollLock(open);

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

    // Post-commission state — drives the service setup panel (names + location).
    const [commissioned, setCommissioned] = useState(false);
    const [nameInputs,   setNameInputs]   = useState({});    // endpoint_cid → input string
    const [locationId,   setLocationId]   = useState(null);  // buffered — saved with the names
    const [locSheetOpen, setLocSheetOpen] = useState(false);
    const [savingNames,  setSavingNames]  = useState(false);
    const [tier,         setTier]         = useState('non_critical');  // offline_tier picker

    // Set the offline tier on the freshly-commissioned device. Optional and
    // non-blocking — the device already defaults to non_critical server-side.
    function pickTier(next) {
        setTier(next);
        const cid = newlyCommissionedDevice?.device_cid;
        if (cid) send(COMMANDS.DEVICE_UPDATE, { device_cid: cid, offline_tier: next }).catch(() => {});
    }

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
                const savedId  = localStorage.getItem('preferred_camera_id');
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
            // Stay open — the parent will set newlyCommissionedDevice once the
            // device list refresh completes. If no same-type group is found
            // there, the user can press Done.
        } catch (err) {
            setStatusMsg(t('commission.failed', { error: err.message }));
            setStatusType('error');
            setBusy(false);
        }
    }

    // ── Post-commission setup panel ────────────────────────────────────────
    // Every service on the new device gets an optional name input, plus one
    // shared location pick for the device. A service is flagged as a twin when
    // the label resolver would have to fall back to a bare ordinal to tell it
    // apart: a sibling on this device shares its base label (power-strip case),
    // or an existing service elsewhere has the same base label AND the same
    // location path. Recomputed against the buffered location pick, so choosing
    // a distinct room clears the nudge live.
    const newServices = (() => {
        if (!commissioned || !newlyCommissionedDevice?.services) return [];
        const myPath = locationPathParts(locationId, locations).join(' › ');

        // Peer universe — mirrors LabelContext's svcEntries: real devices only,
        // excluding the new device itself.
        const peers = [];
        for (const d of (devices || [])) {
            if (d.is_group || d.is_kit || d.device_cid === newlyCommissionedDevice.device_cid) continue;
            for (const s of (d.services || [])) {
                if (!s.endpoint_cid) continue;
                peers.push({
                    baseLabel: serviceLabel(s),
                    path:      locationPathParts(s.location_id ?? d.location_id ?? null, locations).join(' › '),
                });
            }
        }

        const services = newlyCommissionedDevice.services.filter(s => s.endpoint_cid);
        const typeCounts = new Map();
        for (const s of services) {
            const label = serviceLabel(s);
            typeCounts.set(label, (typeCounts.get(label) || 0) + 1);
        }
        return services.map(s => {
            const label = serviceLabel(s);
            return {
                endpoint_cid: s.endpoint_cid,
                type_name:    label,
                sibling_twin: typeCounts.get(label) > 1,
                peer_twin:    peers.some(p => p.baseLabel === label && p.path === myPath),
            };
        });
    })();

    async function saveSetup() {
        setSavingNames(true);
        try {
            for (const s of newServices) {
                const value = (nameInputs[s.endpoint_cid] || '').trim();
                if (!value) continue;
                await send(COMMANDS.ENDPOINT_RENAME, {
                    endpoint_cid: s.endpoint_cid,
                    name:         value,
                });
            }
            if (locationId != null && newlyCommissionedDevice?.device_cid) {
                await send(COMMANDS.DEVICE_UPDATE, {
                    device_cid:  newlyCommissionedDevice.device_cid,
                    location_id: locationId,
                });
            }
        } finally {
            setSavingNames(false);
            handleClose();
        }
    }

    // ---- Open / close lifecycle --------------------------------------------

    function handleClose() {
        stopScanner();
        // Persist camera preference
        const deviceId = camerasRef.current[camIndexRef.current]?.deviceId;
        if (deviceId) localStorage.setItem('preferred_camera_id', deviceId);
        camerasRef.current = [];
        camIndexRef.current = 0;
        setCommissioned(false);
        setNameInputs({});
        setLocationId(null);
        setLocSheetOpen(false);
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
        setNameInputs({});
        setLocationId(null);
        setLocSheetOpen(false);
        setTier('non_critical');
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
        <div className="modal-overlay">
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
                    <div className={styles.tabBar}>
                        {tabList.map(tab => (
                            <div
                                key={tab}
                                className={`${styles.tab} ${activeTab === tab ? ' ' + styles.active : ''}`}
                                onClick={() => !busy && switchTab(tab)}
                            >
                                {tab === 'scan'   ? t('commission.tab_scan')
                                    : tab === 'pin' ? t('commission.tab_pin')
                                        : t('commission.tab_manual')}
                            </div>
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
                                        background: 'var(--palette-overlay-light)', border: '1px solid var(--text-on-accent)',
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

                {/* Service setup panel (post-commission) — optional names and a
                    device location, always offered. The amber nudge appears on a
                    service that a same-type twin would otherwise reduce to a bare
                    ordinal, and clears once a name is typed (or a location pick
                    resolves the collision). */}
                {commissioned && newServices.length > 0 && (
                    <div className={styles.namingPanel}>
                        <h3 className="font-md">{t('commission.name_services')}</h3>
                        <label className={`field ${styles.nameRow}`}>
                            <span className={styles.nameRowLabel}>{t('detail.location')}</span>
                            <button type="button" className="btn btn-secondary" onClick={() => setLocSheetOpen(true)}>
                                {locationId != null ? locationPathFull(locationId, locations) : t('detail.no_location')}
                            </button>
                        </label>
                        {newServices.map(s => (
                            <label key={s.endpoint_cid} className={`field ${styles.nameRow}`}>
                                <span className={styles.nameRowLabel}>{s.type_name}</span>
                                <input
                                    type="text"
                                    placeholder={t('commission.optional_name')}
                                    value={nameInputs[s.endpoint_cid] ?? ''}
                                    onChange={e => setNameInputs(prev => ({
                                        ...prev,
                                        [s.endpoint_cid]: e.target.value,
                                    }))}
                                />
                                {(s.sibling_twin || s.peer_twin) && !(nameInputs[s.endpoint_cid] || '').trim() && (
                                    <span className={styles.twinNudge}>
                                        ⚠ {s.sibling_twin
                                            ? t('commission.twin_sibling', { type: s.type_name })
                                            : (locationId != null
                                                ? t('commission.twin_in_location', { type: s.type_name, location: locationPathFull(locationId, locations) })
                                                : t('commission.twin_no_location', { type: s.type_name }))}
                                    </span>
                                )}
                            </label>
                        ))}
                    </div>
                )}

                {/* Optional offline-tier picker (post-commission). Defaults to
                    Non-Critical; the admin can downgrade a bulb to Benign or
                    promote something important to Critical right here. */}
                {commissioned && newlyCommissionedDevice?.device_cid && (
                    <div className={styles.namingPanel}>
                        <h3 className="font-md">{t('commission.offline_heading')}</h3>
                        <div className="row">
                            {OFFLINE_TIERS.map(tr => (
                                <button
                                    key={tr.key}
                                    className={`btn ${tr.key === tier ? 'btn-primary' : 'btn-secondary'}`}
                                    style={{ flex: 1 }}
                                    onClick={() => pickTier(tr.key)}
                                >
                                    {t(tr.labelKey)}
                                </button>
                            ))}
                        </div>
                        <div className="font-sm dim mt-sm">
                            {t((OFFLINE_TIERS.find(x => x.key === tier) ?? OFFLINE_TIERS[1]).descKey)}
                        </div>
                    </div>
                )}

                {/* Buttons */}
                <div className="modal-buttons">
                    {!commissioned && (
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
                    )}
                    {commissioned && newServices.length > 0 && (
                        <>
                            <button
                                className="btn btn-secondary"
                                onClick={handleClose}
                                disabled={savingNames}
                            >
                                {t('commission.skip')}
                            </button>
                            <button
                                className="btn btn-primary"
                                onClick={saveSetup}
                                disabled={savingNames}
                            >
                                {savingNames ? t('common.saving') : t('common.save')}
                            </button>
                        </>
                    )}
                    {commissioned && newServices.length === 0 && (
                        <button
                            className="btn btn-primary"
                            onClick={handleClose}
                        >
                            {t('common.done')}
                        </button>
                    )}
                </div>
            </div>

            <BottomSheet
                open={locSheetOpen}
                title={t('detail.location')}
                options={locationOptions(locations, t)}
                value={locationId}
                onSelect={v => setLocationId(v)}
                onClose={() => setLocSheetOpen(false)}
                searchable showCancel scrollToActive
            />
        </div>
    );
}
