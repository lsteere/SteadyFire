// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// buttonMoveNetwork.jsx — move a device onto the Thread network this server uses
// ============================================================================
// The device page's Thread network row and the Thread card's list of devices
// left on another network both offer the move; one part, so the two cannot ask
// different questions or wait different lengths of time.
//
// The move is an ACTION (Save rules, rule 6): it happens at once, after a
// confirm, because it takes the device away for about two minutes. A host that
// already IS that confirm — the device page's Thread sheet, whose title asks the
// question — passes confirm={false}: a dialog cannot open over a sheet, since a
// sheet draws above it. The command
// resolves only when the device is there, so the button waits with it — the
// client timeout is longer than the server's own fail-safe.
//
//   <MoveNetworkButton send={send} node_cid={…} name="Back door" target="OpenThread-e7c0"
//                      moving={device.mesh_network.moving} showToast={showToast} />
// ============================================================================

import { useState } from 'react';
import { COMMANDS, NETWORK_MOVE_TIMEOUT_MS } from '../../../shared/Shared.js';
import ModalConfirm from './modalConfirm.jsx';
import { useT } from '../context/I18nContext.jsx';

/**
 * @param {object}   props
 * @param {Function} props.send
 * @param {string}   props.node_cid
 * @param {string}   props.name       - the device, as the user knows it
 * @param {string}   props.target     - the network it moves onto
 * @param {boolean}  [props.moving]   - a move the server already has under way
 * @param {boolean}  [props.confirm]  - false when the host already asked (above)
 * @param {Function} [props.showToast]
 * @param {Function} [props.onMoved]  - after it lands, to refresh a list
 */
export default function MoveNetworkButton({ send, node_cid, name, target, moving = false, confirm = true, showToast, onMoved }) {
    const { t } = useT();
    const [asking, setAsking] = useState(false);
    const [busy,   setBusy]   = useState(false);

    async function move() {
        setAsking(false);
        setBusy(true);
        try {
            await send(COMMANDS.NODE_MOVE_NETWORK, { node_cid }, { timeout_ms: NETWORK_MOVE_TIMEOUT_MS });
            showToast?.(t('thread.moved', { name, network: target }));
            onMoved?.();
        } catch (e) {
            showToast?.(e.message || t('thread.move_failed', { name }));
        } finally {
            setBusy(false);
        }
    }

    const working = busy || moving;
    return (<>
        <button className="btn btn-secondary font-md py-xs px-md shrink-0"
                disabled={working} onClick={() => (confirm ? setAsking(true) : move())}>
            {working ? t('thread.moving') : t('thread.move')}
        </button>
        <ModalConfirm
            open={asking}
            title={t('thread.move_title', { name, network: target })}
            body={t('thread.move_body')}
            confirmLabel={t('thread.move')}
            danger={false}
            onConfirm={move}
            onCancel={() => setAsking(false)}
        />
    </>);
}
