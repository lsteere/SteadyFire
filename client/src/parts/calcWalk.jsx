// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// calcWalk.jsx — renaming a host's calculated readings, and combining for one
// ============================================================================
// A calculated reading is a value no device sends, computed from readings that
// devices do send: dew point and dew point gap from a temperature and a
// humidity (design/Ranges_Design.md §5). They are listed, placed and given
// Ranges in the Readings sheet (sheetReadings.jsx), which uses this hook for
// the rest: a rename, and "combine into a kit".
//
// ★★ NOTHING IS ADDED OR DELETED HERE (2026-10-29). A service or kit makes
// every reading it is capable of by itself (shared/Calc.js calcsFrom), and one
// nobody wants is hidden in the sheet. There was a walk to add one (kind →
// inputs → name) and a delete; both went with the rule that made them
// unnecessary.
//
// ★ "COMBINE THEM?" When this service cannot make a reading alone but it can
// together with its device's other services (a YoLink sensor reports
// temperature and humidity on two), it is offered to combine them into a kit —
// the only way that reading can exist, since a reading reads its host's own
// services (design/Ranges_Design.md §5.5). The kit then makes it by itself.
// `siblings` are those other services, already free of any kit; `onCombine`
// does the combining.
//
//   const Calc_ = useCalcWalk({ device, send, siblings, onCombine });
//   Calc_.startRename(reading)   …   {Calc_.sheets}
//   Calc_.active — a sheet of the walk is open (the Readings sheet steps aside)
// ============================================================================

import { useState } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { useFeature } from '../hooks/useFeature.js';
import { calcsFrom } from '../../../shared/Calc.js';
import Sheet  from './sheet.jsx';
import { useT }     from '../context/I18nContext.jsx';
import { useUser }  from '../context/UserContext.js';
import { CancelIcon, SaveIcon } from '../utils/Icons.jsx';

// What a set of services measures, in the shape the shared rule reads: each
// telemetry attribute with its type, and the service it is on. Telemetry is
// what tells a measurement from a setting (a setpoint is a temperature too) —
// the server's Calc._measured asks the same of the live index.
function sourcesOf(services) {
    return services.flatMap(s => (s.primary_attrs || [])
        .filter(p => p.is_telemetry && p.type && p.cluster_cid)
        .map(p => ({ attribute_cid: `${p.cluster_cid}.${p.attribute_id}`, type: p.type, endpoint_cid: s.endpoint_cid })));
}

/**
 * @param {object}   opts
 * @param {?object}  opts.device      - device-shaped, its `services` being exactly
 *                                      the services the host reads from; null
 *                                      where there is nothing to combine
 * @param {Function} opts.send
 * @param {object[]} [opts.siblings]  - the device's other services, none in a kit
 * @param {Function} [opts.onCombine] - (services) → Promise; combines them into a kit
 */
export function useCalcWalk({ device, send, siblings = [], onCombine = null }) {
    const { t }    = useT();
    const { user } = useUser();

    const [name,     setName]     = useState('');
    const [renaming, setRenaming] = useState(null);   // the reading being renamed
    const [busy,     setBusy]     = useState(false);
    const [error,    setError]    = useState(null);

    const canRename  = canRun(user, COMMANDS.CALC_UPDATE);
    const kitsOn     = useFeature('kits');
    const canCombine = !!onCombine && kitsOn && canRun(user, COMMANDS.KIT_CREATE);

    const kindLabel = k => t(`calc.kind_${k}`);

    // What this service could make together with its device's other services
    // and cannot make alone — and which services that takes.
    const alone    = device && canCombine ? calcsFrom(sourcesOf(device.services)).map(c => c.kind) : [];
    const wideSrc  = device && canCombine && siblings.length > 0 ? sourcesOf([...device.services, ...siblings]) : [];
    const gained   = calcsFrom(wideSrc).filter(c => !alone.includes(c.kind));
    const combineKinds = gained.map(c => c.kind);
    const combineWith  = [...new Set(gained.flatMap(c => Object.values(c.inputs))
        .map(cid => wideSrc.find(S_ => S_.attribute_cid === cid)?.endpoint_cid).filter(Boolean))];
    const offerCombine = combineKinds.length > 0
        && combineWith.some(cid => siblings.some(s => s.endpoint_cid === cid));

    async function rename() {
        setBusy(true); setError(null);
        try {
            await send(COMMANDS.CALC_UPDATE, { calc_cid: renaming.calc_cid, name });
            setRenaming(null); setName('');
        } catch (e) {
            setError(e?.message || t('calc.rename_failed'));
        } finally {
            setBusy(false);
        }
    }

    async function combine() {
        setBusy(true); setError(null);
        try {
            const services = [...device.services, ...siblings];
            await onCombine(services.filter(s => combineWith.includes(s.endpoint_cid)));
        } catch (e) {
            setError(e?.message || t('calc.combine_failed'));
        } finally {
            setBusy(false);
        }
    }

    function closeRename() { setRenaming(null); setName(''); setError(null); }

    const sheets = (
        <Sheet open={!!renaming} title={t('calc.rename_title')}
               onClose={closeRename}
               showCancel={false}
               headerActions={<>
                   <button className="btn btn-icon" title={t('common.cancel')} onClick={closeRename}><CancelIcon /></button>
                   <button className="btn btn-icon" title={t('common.save')} disabled={busy || !name.trim()} onClick={rename}>
                       {busy ? '…' : <SaveIcon />}
                   </button>
               </>}>
            <div className="col gap-md pt-sm px-lg pb-md">
                <input type="text" value={name} placeholder={t('common.name_placeholder')}
                       onChange={e => setName(e.target.value)} />
                {error && <p className="detail-empty">{error}</p>}
            </div>
        </Sheet>
    );

    return {
        offerCombine, combineKinds, canRename, busy,
        // An error from combining — the rename sheet shows its own.
        error: !renaming ? error : null,
        kindLabel,
        active:      !!renaming,
        startRename: r => { setError(null); setName(r.name); setRenaming(r); },
        combine, sheets,
    };
}
