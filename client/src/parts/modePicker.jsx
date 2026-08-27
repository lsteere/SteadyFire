// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// modePicker.jsx
// ============================================================================
// The MODE a service is in, as a picklist — the control for a writable enum
// attribute (Thermostat SystemMode today). The trigger reads the current mode;
// choosing another writes it.
//
// A picklist rather than a row of buttons because an enum is open-ended: nine
// SystemMode values exist, a device may reach five, and FanMode and the lock's
// OperatingMode are queued behind it. A button row is a control whose width is
// the device's vocabulary, and it wraps to two ragged lines at the first long
// word ("Emergency Heat"). The sheet costs one tap and stays one line however
// many modes a future device turns out to have.
//
// ⚠ NOT StateCommandControl's shape, deliberately. That one stays buttons: a
// lock has exactly two positions, both always present, and hiding either behind
// a tap would be worse. The dividing line is whether the list is CLOSED.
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
import BottomSheet                    from './bottomSheet.jsx';
import { STACKED_SLIDER }             from './holdSlider.jsx';

// How long a pressed mode stays lit before the device's own report is expected
// to have taken over. Long enough to cover a sleepy Thread device's round trip,
// short enough that a mode that never landed stops claiming it did.
const _ECHO_MS = 4000;

export default function ModePicker({ modeAttr, online, send }) {
    const { t } = useT();
    const [sheetOpen, setSheetOpen] = useState(false);

    // Optimistic selection: the value we asked for, held until the device
    // reports back or the wait runs out. Without it the trigger springs back to
    // the old mode for as long as the write takes, which reads as a failure on
    // a device that is merely slow.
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

    function modeLabel(label) {
        const key = `mode.${label}`;
        const word = t(key);
        return word === key ? formatPascalCase(label) : word;
    }

    // ★ THE SHEET IS KEYED ON `state`, NOT `value`. The resolved spelling is
    // what the attribute reports and therefore the only thing that can mark the
    // current row; the wire number is recovered on the way out, where the write
    // is the one thing that needs it.
    const options = modeAttr.options.map(o => ({ value: o.state, label: modeLabel(o.label) }));
    const current = shown == null ? null : String(shown);

    function pick(state) {
        setSheetOpen(false);
        const Option_ = modeAttr.options.find(o => String(o.state) === String(state));
        if (!Option_ || !online || !send) return;
        setPending(Option_.state);
        send(COMMANDS.CLUSTER_SET_STATE, {
            cluster_cid:  modeAttr.cluster_cid,
            attribute_id: modeAttr.attribute_id,
            value:        Option_.value,
        }).catch(() => setPending(null));
    }

    return (
        // The same width as the sliders below it — STACKED_SLIDER is where that
        // geometry is written down, and lining up is a relationship between the
        // controls rather than a property of any one of them.
        <div style={{ width: STACKED_SLIDER.length }}>
            <button
                className="sheet-trigger"
                disabled={!online}
                onClick={() => setSheetOpen(true)}
            >
                {options.find(o => String(o.value) === current)
                    ? <span>{options.find(o => String(o.value) === current).label}</span>
                    : <span className="sheet-trigger-placeholder">{t('devices.unknown')}</span>}
                <span className="sheet-trigger-arrow">▾</span>
            </button>
            {/* The attribute names itself — 'SystemMode' spaced. A literal "Mode"
                would be wrong the first time this renders a lock's OperatingMode
                or a fan's FanMode, which is the whole point of a control chosen
                by capability. */}
            <BottomSheet
                open={sheetOpen}
                title={formatPascalCase(modeAttr.system_name)}
                options={options}
                value={current}
                onSelect={pick}
                onClose={() => setSheetOpen(false)}
            />
        </div>
    );
}
