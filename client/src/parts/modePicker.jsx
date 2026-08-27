// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// modePicker.jsx
// ============================================================================
// One button per MODE a service can be put into, the current one selected —
// the control for a writable enum attribute (Thermostat SystemMode today).
//
// The same shape as StateCommandControl in pageDeviceDetail.jsx, and
// deliberately so: to a person these are the same control, a row of mutually
// exclusive positions with the present one lit. They differ only in HOW the
// state is reached — that one sends a COMMAND, this WRITES A VALUE — which is a
// protocol detail and no reason to draw two different things.
//
// ★ IT NEVER DECIDES WHICH MODES EXIST. `modeAttr.options` arrives from the
// server, already narrowed by the adapter to what this device can actually
// reach (a heating-only furnace is not offered Cool). A picker that filtered
// would be a second opinion about a device it cannot see.
//
// ⚠⚠ AN OPTION HAS TWO SPELLINGS AND THEY ARE NOT INTERCHANGEABLE. `value` is
// the protocol number and is what a WRITE must carry; `state` is the resolved
// name ('Auto') and is the only thing `modeAttr.value` can be compared against,
// because a device's report arrives resolved. Comparing against `value` matches
// nothing and lights no button.
//
// Labels come from i18n keyed by the catalog's value name, falling back to the
// spaced name — so a newly seeded enum reads as "Emergency Heat" before anyone
// writes it a better word, exactly as a newly seeded command does.
// ============================================================================

import { useState, useEffect }        from 'react';
import { COMMANDS, formatPascalCase } from '../../../shared/Shared.js';
import { useT }                       from '../context/I18nContext.jsx';

// How long a pressed mode stays lit before the device's own report is expected
// to have taken over. Long enough to cover a sleepy Thread device's round trip,
// short enough that a mode that never landed stops claiming it did.
const _ECHO_MS = 4000;

export default function ModePicker({ modeAttr, online, send }) {
    const { t } = useT();

    // Optimistic selection: the value we asked for, held until the device
    // reports back or the wait runs out. Without it the pressed button springs
    // back to the old mode for as long as the write takes, which reads as a
    // failure on a device that is merely slow.
    const [pending, setPending] = useState(null);

    // The report has arrived (or another one has) — the optimistic value has
    // done its job. Keyed on the real value, so this clears whether the device
    // agreed with us or not.
    useEffect(() => { setPending(null); }, [modeAttr.value]);

    useEffect(() => {
        if (pending === null) return undefined;
        const timer = setTimeout(() => setPending(null), _ECHO_MS);
        return () => clearTimeout(timer);
    }, [pending]);

    // Held in the RESOLVED spelling, so the optimistic value and the device's
    // report are the same kind of thing and one can replace the other.
    const shown = pending ?? modeAttr.value;

    function pick(Option_) {
        if (!online || !send) return;
        setPending(Option_.state);
        send(COMMANDS.CLUSTER_SET_STATE, {
            cluster_cid:  modeAttr.cluster_cid,
            attribute_id: modeAttr.attribute_id,
            value:        Option_.value,
        }).catch(() => setPending(null));
    }

    return (
        <div className="row gap-xs wrap center-x">
            {modeAttr.options.map((Option_) => {
                const { value, state, label } = Option_;
                const active = String(shown) === String(state);
                const key    = `mode.${label}`;
                const word   = t(key);
                return (
                    <button
                        key={value}
                        className={`btn ${active ? 'btn-primary' : 'btn-secondary'} font-sm py-xs px-sm`}
                        disabled={!online || active}
                        onClick={() => pick(Option_)}
                    >
                        {word === key ? formatPascalCase(label) : word}
                    </button>
                );
            })}
        </div>
    );
}
