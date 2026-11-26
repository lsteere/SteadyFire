// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardPairing.jsx
// ============================================================================
// The "Pairing" section on Home: every pairing the server is running, and every
// one that failed until somebody dismisses it (App.Pairing, held in App.jsx from
// pairing.getAll). Before this, closing the pairing window left a pairing
// running with nothing anywhere to say so, and its failure reached nobody.
//
// ★ A SUCCESS IS NOT SHOWN HERE. Its row goes, and the device itself appears
// in Newly Commissioned, directly below.
//
// ★ STOP NEVER PROMISES: a pairing that has already reached the device
// finishes anyway, so a pressed Stop reads "Stopping…" until the outcome.
//
// ★ The start time is a clock time, not a running counter — Home has no
// minute tick, by decision (a timestamp already says how long).
//
// Returns null when there is nothing, so it costs nothing in the normal case.

import { useT } from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { formatTime } from '../utils/display.js';

export default function PairingSection({ pairings, onStop, onDismiss }) {
    const { t, tError } = useT();
    const { settings } = useUser();
    const active = pairings?.active ?? [];
    const failed = pairings?.failed ?? [];
    if (active.length === 0 && failed.length === 0) return null;

    // A setup code names no product, so that pairing has no label.
    const nameOf = (Row) => Row.label || t('pairing.by_code');
    const byText = (Row) => Row.by ? ` · ${t('pairing.started_by', { name: Row.by })}` : '';

    return (
        <>
            <div className="grid-section-header font-lg row">
                <span>{t('pairing.section_title')}</span>
                <span className="count-badge">{active.length + failed.length}</span>
            </div>
            <div className="card">
                {active.map(Row => (
                    <div key={Row.pairing_id} className="drawer-item drawer-item--spread">
                        <div className="col grow">
                            <span className="font-md">{nameOf(Row)}</span>
                            <span className="font-sm dim">
                                {Row.stopping
                                    ? t('pairing.stopping')
                                    : t('pairing.running_since', { time: formatTime(Row.started_at, settings) })}
                                {byText(Row)}
                            </span>
                        </div>
                        {onStop && !Row.stopping && (
                            <button
                                className="btn btn-secondary font-sm py-xs px-md"
                                onClick={() => onStop(Row.pairing_id)}
                            >
                                {t('pairing.stop')}
                            </button>
                        )}
                    </div>
                ))}
                {failed.map(Row => (
                    <div key={Row.pairing_id} className="drawer-item drawer-item--spread">
                        <div className="col grow">
                            <span className="font-md">{nameOf(Row)}</span>
                            <span className="font-sm">{t('pairing.failed', { error: tError(Row) })}</span>
                            <span className="font-xs dim">
                                {t('pairing.failed_at', { time: formatTime(Row.finished_at, settings) })}
                                {byText(Row)}
                            </span>
                        </div>
                        {onDismiss && (
                            <button
                                className="btn btn-secondary font-sm py-xs px-md"
                                onClick={() => onDismiss(Row.pairing_id)}
                            >
                                {t('pairing.dismiss')}
                            </button>
                        )}
                    </div>
                ))}
            </div>
        </>
    );
}
