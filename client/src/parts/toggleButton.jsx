// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// toggleButton.jsx — a service's ONE toggle, held to fire
// ============================================================================
// The same button for every two-state thing — a light's on/off, a lock's
// lock/unlock, a garage door's open/close, an opener's press — on its card
// and on its page (decided 2026-10-20). Which one it is, and what it sends,
// is utils/attributes.js serviceToggle; this only draws it.
//
// ★ HELD, NEVER TAPPED. It fires once held for the house's hold delay
// (useHoldMs — System Settings › Advanced), with the fill-bar every hold
// button shows (.hold-btn), so a stray touch never opens a garage.
//
//   <ToggleButton svc={svc} send={send} online={online} />
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';
import { PowerIcon, ButtonIcon } from '../utils/Icons.jsx';
import { serviceToggle } from '../utils/attributes.js';
import { commandLabel } from '../utils/args.js';
import { useLongPress } from '../hooks/useLongPress.js';
import { useHoldMs } from '../hooks/useHoldMs.js';
import { useT } from '../context/I18nContext.jsx';

/**
 * @param {object}  props
 * @param {object}  props.svc
 * @param {Function} props.send
 * @param {boolean} [props.online]
 * @param {string}  [props.className] - the slot's own button classes
 * @param {string}  [props.idleTone]  - the glyph's tone while not lit
 */
export default function ToggleButton({ svc, send, online = true,
                                       className = 'btn btn-icon', idleTone = undefined }) {
    const { t }  = useT();
    const holdMs = useHoldMs();
    const T_     = serviceToggle(svc);

    const fire = () => {
        if (!T_) return;
        const sent = T_.kind === 'operate'
            ? send(COMMANDS.KIT_OPERATE, { kit_cid: svc.endpoint_cid })
            : send(COMMANDS.CLUSTER_TOGGLE, { cluster_cid: T_.cluster_cid, command: T_.command });
        sent?.catch?.(() => {});
    };
    const longPress = useLongPress(fire, { duration: holdMs });
    if (!T_ || !online) return null;

    const title = T_.kind === 'power'   ? (T_.active ? t('device.turn_off') : t('device.turn_on'))
                : T_.kind === 'state'   ? commandLabel(T_.command, t)
                : T_.kind === 'operate' ? t('device.operate')
                : t('device.press');
    const disabled = !T_.known;

    return (
        <button
            className={`${className} hold-btn`}
            style={{ '--hold-ms': `${holdMs}ms` }}
            title={`${title} — ${t('device.hold_hint')}`}
            disabled={disabled}
            // A card opens on a click; a hold here must not open it as well.
            onClick={e => e.stopPropagation()}
            {...(disabled ? {} : longPress)}
        >
            {T_.kind === 'press'
                ? <ButtonIcon tone={idleTone} />
                : <PowerIcon tone={T_.active ? 'accent-amber' : idleTone} />}
        </button>
    );
}
