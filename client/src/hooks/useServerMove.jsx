// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useServerMove — this page follows the server to a new port
// ============================================================================
// Changing the server's port changes its address, and everything still on the
// old one loses it (user, 2027-01-02). The browser that made the change goes to
// the new address by itself, once something answers there. Every other phone has
// to be told, which is what portWarning says before the Save.
//
// ★ ONLY A PAGE OPENED ON THAT PORT MOVES. Through Tailscale or the relay the
// address has no such port in it and stays what it is; what may have to change
// is where Tailscale forwards to, and the warning says that instead.
//
// ⚠ Asking another port of the same host is allowed by the server's own policy
// (connect-src, PwaServer._securityHeaders). Where it is not (an IPv6 address),
// nothing ever answers, and the dialog's button is the way.
//
// Usage:
//     const { portWarning, followTo, moveModal } = useServerMove();
//     portWarning(from, to)   — what to say before saving the new port
//     followTo(from, to)      — once it is saved
//     …{moveModal}
// ============================================================================

import { useState, useEffect } from 'react';
import ModalConfirm from '../parts/modalConfirm.jsx';
import { useT } from '../context/I18nContext.jsx';
import { MANIFEST_PATH } from '../../../shared/Manifest.js';

const _ASK_EVERY_MS = 2000;
const _ASK_LIMIT_MS = 5000;

/** This page's address with the server on port `to`, or null if `from` is not in it. */
function movedAddress(from, to) {
    const { protocol, hostname, port } = window.location;
    return port === String(from) ? `${protocol}//${hostname}:${to}` : null;
}

export function useServerMove() {
    const { t } = useT();
    const [address, setAddress] = useState(null);

    useEffect(() => {
        if (!address) return;
        let timer = null, over = false;
        async function ask() {
            try {
                // Another origin, so the answer cannot be read — only that there is one.
                await fetch(address + MANIFEST_PATH, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(_ASK_LIMIT_MS) });
                if (!over) window.location.href = address;
            } catch {
                if (!over) timer = setTimeout(ask, _ASK_EVERY_MS);
            }
        }
        ask();
        return () => { over = true; clearTimeout(timer); };
    }, [address]);

    function portWarning(from, to) {
        const moved = movedAddress(from, to);
        return (
            <>
                <p className="mb-sm">{moved
                    ? t('serverconfig.port_moves', { address: moved })
                    : t('serverconfig.port_moves_proxied', { host: window.location.host, from, to })}</p>
                <p className="mb-sm">{t('serverconfig.port_moves_everyone', { to })}</p>
                {moved && <p className="mb-sm">{t('serverconfig.port_moves_others', { from })}</p>}
                <p>{t('serverconfig.port_moves_firewall', { to })}</p>
            </>
        );
    }

    const moveModal = (
        <ModalConfirm
            open={!!address}
            title={t('serverconfig.port_moved_title')}
            body={t('serverconfig.port_moved_body', { address })}
            confirmLabel={t('serverconfig.port_moved_open')}
            cancelLabel={t('common.close')}
            danger={false}
            onConfirm={() => { window.location.href = address; }}
            onCancel={() => setAddress(null)}
        />
    );

    return { portWarning, followTo: (from, to) => setAddress(movedAddress(from, to)), moveModal };
}
