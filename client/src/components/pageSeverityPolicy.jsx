// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSeverityPolicy.jsx — "System Problems"
// ============================================================================
// How the house should react when part of the SYSTEM breaks: the network, the
// Thread border router, the Matter server, the YoLink cloud link, or the server
// itself hitting something it cannot retry.
//
// ★ THIS PAGE REPLACED A 24-CELL MATRIX (migration 0021). The old editor asked
// for a level per [situation x importance], and nobody could hold it in their
// head — including its author. Three measurements killed it: five of its cells
// could never resolve at all, it had roughly eight real degrees of freedom
// rather than twenty-four, and only three of its eight situations could ever
// notify anybody. The rest could only tint something, so their cells asked a
// question with no answer.
//
// What replaced it is one line per thing that can actually raise an alert, each
// reading as a sentence a person can check:
//
//     Network down .................. Wake me
//     Matter server down ............ Notify me
//
// The four choices ARE the four severity levels, so nothing has to be decoded.
// The DEVICE half of the same question lives on the device itself ("if this
// device goes offline: ..."), which is where you already are when you care.
//
// ⚠ If you are tempted to add a second axis back here — "but a critical device
// should be louder" — read the header of shared/Severity.js first. The answer
// is to ask whether the situation can notify at all; if it cannot, it wants a
// constant, not a knob.
//
// Fully BUFFERED, matching the Security Policy and Device Catalog editors:
// edits land in local state and only CHANGED rows are sent on Save.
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
import { IMPORTANCE_LEVELS } from '../utils/helpers.js';
import { SaveIcon } from '../utils/Icons.jsx';
import Page         from './_page.jsx';
import BottomSheet  from './_bottomSheet.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }     from '../context/I18nContext.jsx';
import {
    EDITABLE_LEVELS, readSwatches, resolveSwatch, currentSwatch,
    setLevelColor, clearOverrides, cssText,
} from '../utils/severityColors.js';

// Display order, loudest concern first. Keys match HealthMonitor.SUBSYSTEMS
// plus 'server_fault'; anything the server sends that is not listed still
// renders, at the end, so a new subsystem is never invisible here.
const _ORDER = ['network', 'border_router', 'matter', 'yolink', 'server_fault', 'database', 'bluetooth'];

// response key -> level, so a row can show the same chip the rest of the app uses.
const _LEVEL_OF = { ignore: 0, show: 1, notify: 2, wake: 3 };

// ── Colour legend + developer picker ────────────────────────────────────────
// The legend is the reference the rest of the page reads against: four rows,
// one per response, each showing the colour that response actually paints. It
// leads the page because "Network down → Wake me" only means something if you
// can see what Wake me looks like.
//
// Ignore gets a row but no picker. "Nothing to see here, use the app's own
// colours" is a real entry in a reference — leaving it out would imply the ramp
// starts at Notice — but giving it a colour would contradict its own name.
//
// ★ The colours are DEVELOPER tokens, not user settings: they ship for
// everybody and index.css is their source of truth. Picking one writes a local
// trial (see severityColors.js), and "Copy CSS" produces the lines to paste
// back. Nothing here is sent to the server, and nothing here is per-user.
function ColorLegend({ showToast }) {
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
            showToast?.(t('severitypolicy.color_copied'));
        } catch {
            // Clipboard needs a secure context and a user gesture; if either is
            // missing the text itself is more useful than a failure message.
            showToast?.(css);
        }
    }

    return (
        <div className="card">
            <div className="font-md">{t('severitypolicy.colors_title')}</div>
            <div className="font-sm dim ws-normal">{t('severitypolicy.colors_hint')}</div>
            <div className="drawer-divider" />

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
                            {isEditable ? (chosen[level] ?? t('severitypolicy.color_custom'))
                                        : t('severitypolicy.color_none')}
                        </span>
                    </div>
                );
            })}

            <div className="drawer-divider" />
            <div className="row gap-sm wrap">
                <button className="btn" onClick={copyCss}>{t('severitypolicy.color_copy')}</button>
                <button className="btn" onClick={() => { clearOverrides(); setChosen(_live()); }}>
                    {t('severitypolicy.color_reset')}
                </button>
            </div>

            <BottomSheet
                open={picking !== null}
                title={t('severitypolicy.color_pick')}
                value={picking !== null ? chosen[picking] : null}
                options={options}
                onSelect={(name) => {
                    setLevelColor(picking, name);
                    setChosen(prev => ({ ...prev, [picking]: name }));
                }}
                onClose={() => setPicking(null)}
            />
        </div>
    );
}

export default function SeverityPolicyPage({ open, send, onClose, navGuardRef, active, showToast }) {
    const { t } = useT();

    const [rows,      setRows]      = useState([]);   // server snapshot
    const [alerting,  setAlerting]  = useState([]);   // keys that can announce
    const [draft,     setDraft]     = useState({});   // system_key -> response
    const [loadError, setLoadError] = useState(false);
    const [saving,    setSaving]    = useState(false);

    const baselineRef = useRef({});

    const _responseOf = (level) =>
        IMPORTANCE_LEVELS.find(r => _LEVEL_OF[r.key] === Number(level))?.key ?? 'notify';

    // ---- Load ---------------------------------------------------------------
    useEffect(() => {
        if (!open) return;
        setLoadError(false);
        send(COMMANDS.SEVERITY_POLICY_GET)
            .then(res => {
                const list = res.system || [];
                setRows(list);
                setAlerting(res.alerting || []);
                const base = {};
                for (const r of list) base[r.system_key] = _responseOf(r.level);
                baselineRef.current = base;
                setDraft({ ...base });
            })
            .catch(() => setLoadError(true));
    }, [open, send]);   // eslint-disable-line react-hooks/exhaustive-deps

    const changed = Object.keys(draft).filter(k => draft[k] !== baselineRef.current[k]);
    const isDirty = changed.length > 0;

    useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        bodyKey: 'severitypolicy.discard_body',
        onDiscard: () => setDraft({ ...baselineRef.current }),
    });

    async function save() {
        setSaving(true);
        try {
            const payload = changed.map(system_key => ({ system_key, response: draft[system_key] }));
            const res = await send(COMMANDS.SEVERITY_POLICY_UPDATE, { rows: payload });
            const list = res.system || [];
            setRows(list);
            const base = {};
            for (const r of list) base[r.system_key] = _responseOf(r.level);
            baselineRef.current = base;
            setDraft({ ...base });
            showToast?.(t('severitypolicy.saved'));
        } catch (e) {
            showToast?.(e.message || t('severitypolicy.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    // Known keys first in _ORDER, then anything unrecognised, so a subsystem
    // added later still appears rather than silently dropping out of settings.
    const ordered = [
        ..._ORDER.filter(k => rows.some(r => r.system_key === k)),
        ...rows.map(r => r.system_key).filter(k => !_ORDER.includes(k)),
    ];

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

                <ColorLegend showToast={showToast} />

                {ordered.map(system_key => {
                    // Status-only subsystems (bluetooth, database) can't announce
                    // anything, so their control is disabled with the reason shown
                    // rather than hidden — a subsystem visible in the status strip
                    // and absent from its own settings page is worse than one that
                    // explains why it has no choice to make.
                    const canAlert = alerting.includes(system_key);
                    const value    = draft[system_key] ?? 'notify';
                    return (
                        <div key={system_key} className="card">
                            <div className="font-md">{t(`system.${system_key}`)}</div>
                            <div className="font-sm dim ws-normal">
                                {canAlert ? t(`system.${system_key}.desc`) : t('severitypolicy.status_only')}
                            </div>
                            <div className="drawer-divider" />
                            <div className="row gap-sm wrap">
                                {IMPORTANCE_LEVELS.map(r => (
                                    <label key={r.key} className="row gap-xs">
                                        <input
                                            type="radio"
                                            name={`sys-${system_key}`}
                                            checked={value === r.key}
                                            disabled={!canAlert}
                                            onChange={() => setDraft(prev => ({ ...prev, [system_key]: r.key }))}
                                        />
                                        {/* Every response shows its chip, Ignore included — the
                                            legend above defines it as the plain card edge, so a
                                            gap here would read as a missing swatch rather than
                                            as "no colour". */}
                                        <span className="severity-chip" data-severity={_LEVEL_OF[r.key]} />
                                        <span className="font-sm">{t(r.labelKey)}</span>
                                    </label>
                                ))}
                            </div>
                        </div>
                    );
                })}
            </main>
        </Page>
    );
}
