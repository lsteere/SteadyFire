// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSeverityPolicy.jsx
// ============================================================================
// Developer editor for the severity matrix (severity_policy). Pushed from
// Server Config; the route guard keys it to severity.policy.update (dev.tools).
//
// The matrix is the product's ONE definition of "how bad is this":
//
//     severity(0-3) = matrix[ situation ][ importance ]
//
// Rows are situations (what is true — system-derived, never authored by a
// user); columns are importance (how much the device matters — authored once
// per device and inherited by everything that references it). Editing a cell
// re-levels every card, badge and notification that resolves through it, with
// no restart: severity is derived client-side, so the save broadcast is the
// whole update.
//
// Fully BUFFERED, matching the Security Policy and Device Catalog editors:
// edits land in local state and only the CHANGED cells are sent on Save.
//
// `kind` is not editable here. It is functionally dependent on the situation
// (whether it is about the system or about the world), it drives the glyph
// rather than the colour, and making it per-cell is the one edit that could
// make a single situation mean two different things.
//
// Level 3 is refused for health situations, by the server as well as here. That
// ceiling is the point of the scale: a misconfigured watch must never be able to
// shout as loudly as a flood.
//
// Props:
//   open        — whether the page is visible
//   send        — server comms function
//   onClose()   — pop the nav stack
//   navGuardRef — dirty-editor back-navigation guard (shared pattern)
//   active      — pane-active flag (guard is released while covered)
//   showToast   — toast feedback for save/load results

import { useState, useRef, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { LEVEL, KIND } from '../../../shared/Severity.js';
import { SaveIcon } from '../utils/Icons.jsx';
import Page         from './_page.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }     from '../context/I18nContext.jsx';

const _cellKey = (situation_key, importance) => `${situation_key}|${importance}`;

// The scale, ascending — derived from LEVEL so adding a rung never needs a
// literal [0, 1, 2, 3] updated in two places here.
const LEVELS = Object.values(LEVEL).sort((a, b) => a - b);

export default function SeverityPolicyPage({ open, send, onClose, navGuardRef, active, showToast }) {
    const { t } = useT();

    const [rows,        setRows]        = useState([]);   // server snapshot
    const [importances, setImportances] = useState([]);
    const [draft,       setDraft]       = useState({});   // cellKey -> level
    const [loadError,   setLoadError]   = useState(false);
    const [saving,      setSaving]      = useState(false);

    const baselineRef   = useRef({});

    // ---- Load ---------------------------------------------------------------
    useEffect(() => {
        if (!open) return;
        setLoadError(false);
        send(COMMANDS.SEVERITY_POLICY_GET)
            .then(res => {
                setRows(res.policy || []);
                setImportances(res.importances || []);
                const base = {};
                for (const r of (res.policy || [])) base[_cellKey(r.situation_key, r.importance)] = r.level;
                baselineRef.current = base;
                setDraft({ ...base });
            })
            .catch(() => setLoadError(true));
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    const changed = Object.keys(draft).filter(k => draft[k] !== baselineRef.current[k]);
    const isDirty = changed.length > 0;

    // Unsaved-changes guard. The polarity, ref lifecycle and modal all live in
    // the hook — see useDirtyNavGuard for why this is not hand-written.
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        bodyKey: 'severitypolicy.discard_body',
        onDiscard: () => setDraft({ ...baselineRef.current }),
    });

    // Situations in the order the server declared them, each with its kind.
    const situations = [];
    const kindOf = {};
    for (const r of rows) {
        if (!situations.includes(r.situation_key)) situations.push(r.situation_key);
        kindOf[r.situation_key] = r.kind;
    }

    function setCell(situation_key, importance, level) {
        setDraft(prev => ({ ...prev, [_cellKey(situation_key, importance)]: level }));
    }

    async function save() {
        setSaving(true);
        try {
            const cells = changed.map(k => {
                const [situation_key, importance] = k.split('|');
                return { situation_key, importance, level: draft[k] };
            });
            const res = await send(COMMANDS.SEVERITY_POLICY_UPDATE, { cells });
            setRows(res.policy || []);
            const base = {};
            for (const r of (res.policy || [])) base[_cellKey(r.situation_key, r.importance)] = r.level;
            baselineRef.current = base;
            setDraft({ ...base });
            showToast?.(t('severitypolicy.saved'));
        } catch (e) {
            showToast?.(e.message || t('severitypolicy.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    return (
        <Page
            open={open}
            title={t('severitypolicy.title')}
            onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={save} disabled={saving || !isDirty}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }
        >
            <main>
                {loadError && <p className="status-error">{t('severitypolicy.load_failed')}</p>}

                <div className="drawer-item font-md ws-normal dim">
                    {t('severitypolicy.hint')}
                </div>

                {/* Level legend. The cells below are numbered rather than named:
                    "Emergency" next to a radio, four across, does not survive a
                    phone. The names are not lost, they are stated once here —
                    read from the same level_* keys the cells used to render, so
                    there is still exactly one place a level is named. */}
                <div className="row wrap gap-lg px-md py-sm font-sm dim">
                    {LEVELS.map(l => (
                        <span key={l} className="row gap-xs">
                            {l > 0 && <span className="severity-chip" data-severity={l} />}
                            <span>{l} {t(`severitypolicy.level_${l}`)}</span>
                        </span>
                    ))}
                </div>

                {situations.map(situation_key => (
                    <div key={situation_key} className="card">
                        <div className="row gap-sm">
                            <span className="font-md">{t(`situation.${situation_key}`)}</span>
                            <span className="font-sm dim ml-auto">
                                {kindOf[situation_key] === KIND.CONDITION
                                    ? t('severitypolicy.kind_condition')
                                    : t('severitypolicy.kind_health')}
                            </span>
                        </div>
                        <div className="font-sm dim ws-normal">{t(`situation.${situation_key}.desc`)}</div>
                        <div className="drawer-divider" />

                        {importances.map(importance => {
                            const key = _cellKey(situation_key, importance);
                            const val = draft[key] ?? 0;
                            // Health situations stop at 2 — see the header note.
                            const max = kindOf[situation_key] === KIND.CONDITION
                                ? LEVEL.EMERGENCY
                                : LEVEL.SERIOUS;
                            return (
                                <div key={importance} className="row gap-lg">
                                    {/* grow, not a fixed label column: the radio
                                        groups then end on a common right edge
                                        without a magic width, and a health row
                                        (three rungs) lines up with a condition
                                        row (four). */}
                                    <span className="dim font-sm grow">
                                        {t(`tier.${importance}_label`)}
                                    </span>
                                    <span className="row gap-sm shrink-0">
                                        {LEVELS.filter(l => l <= max).map(l => (
                                            <label key={l} className="row gap-xs">
                                                <input
                                                    type="radio"
                                                    name={key}
                                                    checked={val === l}
                                                    onChange={() => setCell(situation_key, importance, l)}
                                                />
                                                {l > 0 && <span className="severity-chip" data-severity={l} />}
                                                <span className="font-sm">{l}</span>
                                            </label>
                                        ))}
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                ))}
            </main>

            {dirtyModal}
        </Page>
    );
}
