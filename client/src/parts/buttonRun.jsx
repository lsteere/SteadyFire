// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// buttonRun.jsx — a routine's Run button, held to fire
// ============================================================================
// Every Run button outside the Home tiles — the Routines page card and the
// routine editor's name row. ★ HELD, NEVER TAPPED, on the same delay and with
// the same fill-bar as a service's toggle (useHoldToFire, .hold-btn), so a
// stray touch never runs a routine. The Home tiles were already held.
//
//   <RunButton onRun={() => runRoutine(cid)} />
// ============================================================================

import { RunIcon } from '../utils/Icons.jsx';
import { useHoldToFire } from '../hooks/useHoldToFire.js';
import { useT } from '../context/I18nContext.jsx';

/**
 * @param {object}   props
 * @param {Function} props.onRun
 * @param {boolean}  [props.disabled]
 * @param {string}   [props.title] - replaces the default "Run — hold to run"
 */
export default function RunButton({ onRun, disabled = false, title }) {
    const { t }     = useT();
    const longPress = useHoldToFire(onRun);
    return (
        <button
            className="btn btn-icon hold-btn shrink-0"
            title={title ?? `${t('cardroutine.run')} — ${t('cardroutine.hold_hint')}`}
            disabled={disabled}
            // A card opens on a click; a hold here must not open it as well.
            onClick={e => e.stopPropagation()}
            {...(disabled ? {} : longPress)}
        >
            <RunIcon />
        </button>
    );
}
