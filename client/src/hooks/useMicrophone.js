// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useMicrophone.js — can this page record sound, right now?
// ============================================================================
// { state, recheck }. `state` is null while it is being found out, then:
//   'ready'       — there is a microphone, and it is allowed or can be asked for
//   'needs_https' — the browser gives no microphone to a plain HTTP page
//   'unsupported' — this browser cannot record
//   'missing'     — no microphone is connected
//   'denied'      — the browser has been told not to allow it
// Finding out never asks for the microphone, so no permission prompt appears.
// Plugging one in, or changing the browser's permission, is noticed at once.
// ============================================================================

import { useState, useEffect, useCallback } from 'react';

const supported = () => !!navigator.mediaDevices?.getUserMedia && typeof window.MediaRecorder === 'function';

// Some browsers have no microphone permission to ask about: null, not a refusal.
const permission = () => Promise.resolve()
    .then(() => navigator.permissions.query({ name: 'microphone' }))
    .catch(() => null);

async function look() {
    if (!window.isSecureContext) return 'needs_https';
    if (!supported())            return 'unsupported';
    if ((await permission())?.state === 'denied') return 'denied';
    try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        return devices.some(d => d.kind === 'audioinput') ? 'ready' : 'missing';
    } catch {
        return 'unsupported';
    }
}

export function useMicrophone(active) {
    const [state, setState] = useState(null);
    const recheck = useCallback(() => look().then(setState), []);

    useEffect(() => {
        if (!active) return;
        recheck();
        if (!window.isSecureContext || !supported()) return;

        let live = true;
        let Permission_ = null;
        navigator.mediaDevices.addEventListener?.('devicechange', recheck);
        permission().then(P_ => {
            if (!live || !P_) return;
            Permission_ = P_;
            P_.addEventListener?.('change', recheck);
        });
        return () => {
            live = false;
            navigator.mediaDevices.removeEventListener?.('devicechange', recheck);
            Permission_?.removeEventListener?.('change', recheck);
        };
    }, [active, recheck]);

    return { state, recheck };
}
