// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageCurveEdit.jsx
// ============================================================================
// Full-screen editor for one Curve (a reusable "value that follows the clock").
// A curve is a name + ordered rows of { from:<TimeSpec>, value:0-100 percent }.
// The row editing reuses _curveEditor; this page just wraps it with a name field
// and the save round-trip. Values are percent (device-neutral); 0% = off is a
// consumer policy, so it's an allowed value here.
// ============================================================================

import { useState, useRef, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { SaveIcon } from '../utils/Icons.jsx';
import Page         from './_page.jsx';
import NameInput    from './_nameInput.jsx';
import CurveEditor  from './_curveEditor.jsx';
import ModalConfirm from './_modalConfirm.jsx';
import DeleteFooter, { ImpactList } from './_deleteFooter.jsx';
import { specValid } from './_timeSpec.jsx';
import { useT }    from '../context/I18nContext.jsx';

// Signature of the editable state, for dirty detection. Rows reduce to their
// meaningful fields so incidental object identity doesn't read as a change.
function curveSig(name, rows) {
    return `${(name ?? '').trim()}|${JSON.stringify((rows ?? []).map(r => [r.from, r.value]))}`;
}

export default function CurveEditPage({ open, initialCurve = null, send, onSaved, onClose, navGuardRef, active }) {
    const { t }     = useT();
    const isNew     = !initialCurve?.curve_cid;
    const curve_cid = initialCurve?.curve_cid ?? null;

    const [nameValue, setNameValue] = useState(initialCurve?.name ?? '');
    const [rows,      setRows]      = useState(initialCurve?.rows ?? []);
    const [saving,    setSaving]    = useState(false);
    const [saveError, setSaveError] = useState(null);

    // ── Dirty tracking + unsaved-changes guard ────────────────────────────────
    // The curve arrives fully in initialCurve (no async load), so the baseline
    // signature is captured once at mount.
    const loadedSig = useRef(curveSig(initialCurve?.name, initialCurve?.rows));
    const isDirty = open && curveSig(nameValue, rows) !== loadedSig.current;
    const isDirtyRef = useRef(false);
    useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);

    const [discardOpen, setDiscardOpen] = useState(false);

    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.
    const pendingNavRef = useRef(null);

    // While this is the ACTIVE (top) page, register a nav guard so the back arrow
    // / browser-back / Home logo / hamburger prompt before discarding unsaved
    // edits. Returning false blocks the navigation; the stashed `proceed` runs it
    // after confirm. Gated on `active`, not just `open`: if a sub-editor is
    // pushed on top, this page stays mounted but must release the shared guard.
    useEffect(() => {
        if (!open || !active || !navGuardRef) return;
        navGuardRef.current = (proceed) => {
            if (!isDirtyRef.current) return true;
            pendingNavRef.current = proceed ?? null;
            setDiscardOpen(true);
            return false;
        };
        const onBeforeUnload = (e) => { if (isDirtyRef.current) { e.preventDefault(); e.returnValue = ''; } };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => { navGuardRef.current = null; window.removeEventListener('beforeunload', onBeforeUnload); };
    }, [open, active, navGuardRef]);

    function confirmDiscard() {
        setDiscardOpen(false);
        if (navGuardRef) navGuardRef.current = null;
        const proceed = pendingNavRef.current;
        pendingNavRef.current = null;
        if (proceed) proceed(); else onClose();
    }

    async function handleSave() {
        if (!nameValue.trim()) { setSaveError(t('curveedit.need_name')); return; }
        if (!rows.length)      { setSaveError(t('curveedit.need_row'));  return; }
        for (const r of rows) {
            if (!specValid(r.from)) { setSaveError(t('curveedit.finish_rows')); return; }
            if (typeof r.value !== 'number' || r.value < 0 || r.value > 100) {
                setSaveError(t('curveedit.bad_value')); return;
            }
        }

        setSaving(true);
        setSaveError(null);
        const params = { name: nameValue.trim(), rows, value_type: 'level_percent' };
        try {
            const res = isNew
                ? await send(COMMANDS.CURVE_CREATE, params)
                : await send(COMMANDS.CURVE_UPDATE, { curve_cid, ...params });
            onSaved?.(res.curve);
            if (navGuardRef) navGuardRef.current = null;   // saved — bypass the dirty guard
            onClose();
        } catch (e) {
            setSaveError(e.message || t('common.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    return (
        <Page open={open} title={isNew ? t('curveedit.title_new') : t('curveedit.title_edit')} onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={handleSave} disabled={saving || !isDirty}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }>
            <main className="card-grid">
                <div className="editor-content">

                    <div className="separator-line">
                        <div className="field">
                            <label className="font-sm dim">{t('curveedit.name_label')}</label>
                            <NameInput value={nameValue} onChange={setNameValue} placeholder={t('curveedit.name_placeholder')} />
                        </div>
                    </div>

                    <div className="separator-line">
                        <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-md)', whiteSpace: 'normal' }}>
                            {t('curveedit.hint')}
                        </div>
                        <CurveEditor
                            rows={rows}
                            onChange={setRows}
                            title={t('curve.times')}
                            valueLabel={t('curveedit.value_label')}
                            min={0} max={100} step={1}
                            formatValue={v => `${v}%`}
                        />
                    </div>

                    {saveError && <p className="status-error">{saveError}</p>}

                    {!isNew && (
                        <DeleteFooter
                            send={send}
                            command={COMMANDS.CURVE_DELETE}
                            idParams={{ curve_cid }}
                            itemName={nameValue || initialCurve?.name}
                            label={t('curveedit.delete')}
                            title={t('curves.delete_title')}
                            renderImpacts={r => (r.services?.length > 0 ? (
                                <ImpactList heading={t('curves.used_by')}
                                    items={[{ name: t('curves.used_by_count', { count: r.services.length }) }]} />
                            ) : null)}
                            navGuardRef={navGuardRef}
                            onDeleted={onClose}
                        />
                    )}
                </div>
            </main>

            {/* Discard unsaved changes */}
            <ModalConfirm
                open={discardOpen}
                title={t('common.discard_title')}
                body={t('curveedit.discard_body')}
                confirmLabel={t('common.discard')}
                danger={true}
                onConfirm={confirmDiscard}
                onCancel={() => { pendingNavRef.current = null; setDiscardOpen(false); }}
            />
        </Page>
    );
}
