// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// meshPath.jsx — the hops a mesh device's traffic takes to the border router
// ============================================================================
// Shown in the device page's signal sheet, above the history chart. The chart
// is the WEAKEST hop over time; this is the path that number came from, as of
// the last walk.
//
// ★ THE WEAKEST HOP IS NAMED IN WORDS, never by colour (the owner is red/green
// colour impaired) — the same rule as the Mesh card, whose labels these are.
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { useUser } from '../context/UserContext.js';
import { formatTime } from '../utils/display.js';

export default function MeshPath({ node_cid, send, t }) {
    const { settings } = useUser();
    const [result, setResult] = useState(null);   // NODE_GET_MESH_PATH response
    const [busy,   setBusy]   = useState(false);
    const [error,  setError]  = useState(null);

    const aliveRef = useRef(true);
    useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);

    async function load(refresh) {
        setBusy(true);
        setError(null);
        try {
            const res = await send(COMMANDS.NODE_GET_MESH_PATH, { node_cid, refresh });
            if (!aliveRef.current) return;
            setResult(res);
            if (res?.error) setError(t('mesh.map_failed', { error: res.error }));
        } catch (err) {
            if (aliveRef.current) setError(t('mesh.map_failed', { error: err.message }));
        } finally {
            if (aliveRef.current) setBusy(false);
        }
    }

    useEffect(() => { load(false); }, [node_cid]);   // eslint-disable-line react-hooks/exhaustive-deps

    const path   = result?.path ?? [];
    const nameOf = End => End.name ?? (End.node_cid ? End.id : t(`mesh.unknown_${End.role ?? 'router'}`));

    return (
        <div className="col gap-xs">
            <div className="font-md dim">{t('detail.mesh_path')}</div>

            {path.length === 0
                ? !busy && <span className="dim font-sm">{t('detail.mesh_path_none')}</span>
                : (
                    <div className="col" style={{ paddingLeft: 'var(--space-2xl)' }}>
                        <span className="font-sm">{nameOf(path[0].from)}</span>
                        {path.map(Hop => (
                            <div key={`${Hop.from.id}-${Hop.to.id}`} className="col">
                                <span className="dim font-sm" style={{ paddingLeft: 'var(--space-3xl)' }}>
                                    {'│ '}
                                    {Hop.rssi == null
                                        ? t('mesh.no_reading')
                                        : t('mesh.link_line', { rssi: Hop.rssi, quality: t(`mesh.quality_${Hop.quality ?? 'none'}`) })}
                                    {Hop.weakest && ` ◀ ${t('detail.mesh_weakest')}`}
                                </span>
                                <span className="font-sm">{nameOf(Hop.to)}</span>
                            </div>
                        ))}
                    </div>
                )}

            {error && <span className="text-warning font-sm">{error}</span>}
            {result?.no_radio && (
                <span className="dim font-sm">{t('network.mesh_no_radio', { technology: result.no_radio })}</span>
            )}

            <div className="row-inline gap-sm wrap pt-lg">
                <button className="btn btn-secondary" onClick={() => load(true)} disabled={busy}>
                    {busy ? t('mesh.mapping') : t('detail.mesh_path_refresh')}
                </button>
                {result?.captured_at && (
                    <span className="dim font-sm">{t('mesh.mapped_at', { when: formatTime(result.captured_at, settings) })}</span>
                )}
            </div>
        </div>
    );
}
