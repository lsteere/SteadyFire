// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSeverityColors.jsx — "Severity Colours" (developer tool)
// ============================================================================
// The four colours the severity ramp paints, and a picker for choosing them.
//
// ★ THIS IS ALL THAT REMAINS OF THE "SYSTEM PROBLEMS" PAGE, and the story is
// worth keeping because the same mistake was made three times in a row.
//
// The page began as a 24-cell matrix — a level per [situation x importance] —
// retired by migration 0021. It became a list of subsystems, each with a
// response (Ignore / Just show it / Notify me / Wake me) stored in a
// `system_response` table. That list is gone too (migration 0022), because
// every subsystem on it already had its OWN editable alert — "Matter Server
// Unreachable", "Network Restored" — carrying an on/off switch, a channel list,
// targets, a sound, a volume and a priority. The setting could only contradict
// the alert, from a page the alert's author never sees.
//
// ★ The rule each round proved again: a setting is worth having only where a
// choice changes what the system DOES *and nothing else already expresses it*.
// The first half was always checked. The second half is what kept being missed.
//
// The per-DEVICE response survives on the device itself, because it passes both
// halves: no alert can know that this lamp is not worth mentioning while that
// freezer is.
//
// What is left here is not a setting at all — it is a DEVELOPER tool. The four
// colours ship for everybody and index.css is their source of truth; picking one
// writes a local trial (see severityColors.js), and "Copy CSS" produces the
// lines to paste back. Nothing here reaches the server.
//
// Props:
//   open      — whether the page is visible
//   onClose() — pop the nav stack
//   showToast — toast feedback for the clipboard copy

import { useState } from 'react';
import { IMPORTANCE_LEVELS } from '../utils/helpers.js';
import Page        from '../parts/_page.jsx';
import BottomSheet from '../parts/_bottomSheet.jsx';
import { useT }    from '../context/I18nContext.jsx';
import {
    EDITABLE_LEVELS, readSwatches, resolveSwatch, currentSwatch,
    setLevelColor, clearOverrides, cssText,
} from '../utils/severityColors.js';

// response key -> level, so a row shows the same chip the rest of the app uses.
const _LEVEL_OF = { ignore: 0, show: 1, notify: 2, wake: 3 };

export default function SeverityColorsPage({ open, onClose, showToast }) {
    const { t } = useT();

    // The CHIPS need no state — they read --severity-N-pip from CSS, so writing
    // the custom property repaints them for free. This tracks the swatch NAMES
    // only, for the label beside each row. Seeded from the live CSS so the
    // shipped colours are already named before anything is overridden.
    const _live = () => Object.fromEntries(EDITABLE_LEVELS.map(l => [l, currentSwatch(l)]));
    const [chosen,  setChosen]  = useState(_live);
    const [picking, setPicking] = useState(null);   // level being edited, or null

    // Built only while the sheet is open: every swatch costs a getComputedStyle
    // to resolve, and that forces a style recalc for a list nobody is looking at.
    const options = picking === null ? [] : readSwatches().map(name => {
        const color = resolveSwatch(name);
        return {
            value: name,
            label: name,
            // A dynamic colour can't be a static class, so the sample is the
            // real chip with its fill passed inline.
            icon: <span className="severity-chip" style={{ background: color, borderColor: color }} />,
        };
    });

    async function copyCss() {
        const css = cssText();
        try {
            await navigator.clipboard.writeText(css);
            showToast?.(t('severitycolors.copied'));
        } catch {
            // Clipboard needs a secure context and a user gesture; if either is
            // missing the text itself is more useful than a failure message.
            showToast?.(css);
        }
    }

    if (!open) return null;

    return (
        <Page open={open} title={t('severitycolors.title')} onClose={onClose}>
            <main>
                <div className="drawer-item font-md dim">
                    {t('severitycolors.hint')}
                </div>

                <div className="card">
                    {IMPORTANCE_LEVELS.map(r => {
                        const level      = _LEVEL_OF[r.key];
                        const isEditable = EDITABLE_LEVELS.includes(level);
                        return (
                            <div
                                key={r.key}
                                className={`drawer-item drawer-item--spread${isEditable ? '' : ' dim'}`}
                                onClick={isEditable ? () => setPicking(level) : undefined}
                            >
                                <span className="row gap-sm">
                                    <span className="severity-chip" data-severity={level} />
                                    <span>{t(r.labelKey)}</span>
                                </span>
                                <span className="font-sm dim">
                                    {isEditable ? (chosen[level] ?? t('severitycolors.custom'))
                                                : t('severitycolors.none')}
                                </span>
                            </div>
                        );
                    })}

                    <div className="drawer-divider" />
                    <div className="row gap-sm wrap">
                        <button className="btn" onClick={copyCss}>{t('severitycolors.copy')}</button>
                        <button className="btn" onClick={() => { clearOverrides(); setChosen(_live()); }}>
                            {t('severitycolors.reset')}
                        </button>
                    </div>
                </div>

                <BottomSheet
                    open={picking !== null}
                    title={t('severitycolors.pick')}
                    value={picking !== null ? chosen[picking] : null}
                    options={options}
                    onSelect={(name) => {
                        setLevelColor(picking, name);
                        setChosen(prev => ({ ...prev, [picking]: name }));
                    }}
                    onClose={() => setPicking(null)}
                />
            </main>
        </Page>
    );
}
