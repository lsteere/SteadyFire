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

import { useState, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { SaveIcon } from '../utils/Icons.jsx';
import Page         from '../parts/page.jsx';
import NameInput    from '../parts/nameInput.jsx';
import { AutoField } from '../parts/autoNameFields.jsx';
import { AUTO_NAME_PREFIX } from '../../../shared/Utils.js';
import CurveEditor  from '../parts/curveEditor.jsx';
import EditorFooter, { ImpactList } from '../parts/editorFooter.jsx';
import { specValid } from '../parts/timeSpec.js';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }    from '../context/I18nContext.jsx';
import { useSeverity } from '../context/SeverityContext.jsx';
import ReasonLine from '../parts/reasonLine.jsx';

// Signature of the editable state, for dirty detection. Rows reduce to their
// meaningful fields so incidental object identity doesn't read as a change.
function curveSig(name, description, rows) {
    return `${(name ?? '').trim()}|${(description ?? '').trim()}|${JSON.stringify((rows ?? []).map(r => [r.from, r.value]))}`;
}

export default function CurveEditPage({ open, initialCurve = null, send, showToast, onSaved, onClose, navGuardRef, active }) {
    const { t }     = useT();
    const isNew     = !initialCurve?.curve_cid;
    const curve_cid = initialCurve?.curve_cid ?? null;

    const [nameValue, setNameValue] = useState(initialCurve?.name ?? '');
    // Handed to the server on a curve nobody has described — the same default
    // the Do and Allow editors use. ★ THE NAME IS NEVER THE SERVER'S here (no
    // toggle beside it): a curve is met in a picklist, and a name derived from
    // three sun anchors is a sentence. Only the description derives, and the
    // marker alone IS auto — see _autoNameFields.js.
    const [descValue, setDescValue] = useState(initialCurve?.description ?? AUTO_NAME_PREFIX);
    const [rows,      setRows]      = useState(initialCurve?.rows ?? []);
    const [saving,    setSaving]    = useState(false);
    const [saveError, setSaveError] = useState(null);

    // Why this curve is broken, on the page that can fix it — the same sentence
    // its card shows, resolved from the same key so the two can never word it
    // differently.
    //
    // Read from the LIVE rows rather than the loaded ones: emptying a curve says
    // so before it is saved, and adding the first point back stops saying so at
    // once. Suppressed while new, like every other editor — a record still being
    // built has nothing wrong with it yet.
    const severity = useSeverity();
    const { reasonKey, reasonVars } = isNew
        ? { reasonKey: null, reasonVars: {} }
        : severity.forRecord({ ...initialCurve, rows, row_count: rows.length }, [], []);

    // ── Dirty tracking + unsaved-changes guard ────────────────────────────────
    // The curve arrives fully in initialCurve (no async load), so the baseline
    // signature is captured once at mount.
    const loadedSig = useRef(curveSig(initialCurve?.name, initialCurve?.description ?? AUTO_NAME_PREFIX, initialCurve?.rows));
    const isDirty = open && curveSig(nameValue, descValue, rows) !== loadedSig.current;


    // Holds the navigation continuation (`proceed`) while the discard modal is
    // open, so confirm can complete a Home/hamburger jump instead of just
    // popping back once.

    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        bodyKey: 'curveedit.discard_body',
    });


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
        const params = { name: nameValue.trim(), description: descValue.trim(), rows, value_type: 'level_percent' };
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
        <Page open={open} title={isNew ? t('curveedit.title_new') : t('curveedit.title_edit')}
            onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={handleSave} disabled={saving || !isDirty}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }>
            <main className="card-grid">
                <div className="editor-content">

                    <ReasonLine reasonKey={reasonKey} reasonVars={reasonVars} />

                    <div className="separator-line">
                        <div className="field">
                            <label className="font-sm dim">{t('curveedit.name_label')}</label>
                            <NameInput value={nameValue} onChange={setNameValue} placeholder={t('curveedit.name_placeholder')} />
                        </div>
                        {/* Written from the points below unless taken back — the
                            same control, in the same place, as the Do and Allow
                            editors. Typing in the box takes it back; the
                            example placeholder is what to write once it is
                            yours, which is what the points cannot say. */}
                        <AutoField
                            label={t('common.description_optional')}
                            value={descValue}
                            onChange={setDescValue}
                            placeholder={t('curveedit.description_placeholder')}
                            autoPlaceholder={t('common.description_auto_placeholder')}
                            field="description"
                            multiline
                        />
                    </div>

                    <div className="separator-line">
                        <div className="drawer-item font-md dim">
                            {t('curveedit.hint')}
                        </div>
                        <CurveEditor
                            rows={rows}
                            onChange={setRows}
                            title={t('curve.times')}
                        />
                    </div>

                    {saveError && <p className="status-error">{saveError}</p>}

                    {!isNew && (
                        <EditorFooter
                            send={send}
                            onError={showToast}
                            command={COMMANDS.CURVE_DELETE}
                            idParams={{ curve_cid }}
                            itemName={nameValue || initialCurve?.name}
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
            {dirtyModal}
        </Page>
    );
}
