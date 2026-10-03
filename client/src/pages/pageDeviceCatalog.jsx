// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageDeviceCatalog.jsx
// ============================================================================
// Developer editor for the device catalog — the runtime dictionary tables
// endpoint_type_dict (per device type: service_image, icon_always_hot, and the
// identity/headline attribute pointers), attribute_dict (per attribute:
// behaviour flags), cluster_command_dict (per command: suppress_routine) and
// cluster_event_dict (per event: suppress_watch, log_changes).
// Pushed from Server Config; the route guard keys it to catalog.get (dev.tools).
//
// Fully BUFFERED like the Security Policy editor: edits land in local state and
// nothing is sent until the header Save, which submits ONLY the changed rows
// via catalog.update (save-and-stay — the server's response re-baselines the
// buffers). The server reloads the affected in-memory dict and broadcasts
// DEVICE_LIST_CHANGED, so the whole UI refreshes with no restart.
//
// Navigation is device-type-first (how a human looks for config), but attribute
// flags are keyed by (protocol, cluster_id, attribute_id) — shared by every
// type that uses the cluster. Each cluster shows a "⚠ N types" badge so that
// blast radius is honest.
//
// Props:
//   open, send, onClose(), navGuardRef, active, showToast — as pageSecurityPolicy.

import { useState, useRef, useEffect, useMemo } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { COMPARISONS, isRangeOperator } from '../../../shared/Severity.js';
import { isDefaultImageRow } from '../../../shared/ImageStates.js';
import { SaveIcon, AddIcon, DeleteIcon, DragIcon, serviceImageVariants } from '../utils/Icons.jsx';
import { useDragReorder } from '../hooks/useDragReorder.js';
import Page               from '../parts/page.jsx';
import CollapseCard       from '../parts/collapseCard.jsx';
import ServiceImagePicker from '../parts/serviceImagePicker.jsx';
import BottomSheet        from '../parts/bottomSheet.jsx';
import { useDirtyNavGuard } from '../hooks/useDirtyNavGuard.jsx';
import { useT }           from '../context/I18nContext.jsx';
// Shared tab-strip styles (same reuse as pageDevices).

// The editable attribute_dict flags, in display order (label via i18n).
const _ATTR_FLAGS = [
    'suppress_watch', 'suppress_routine', 'log_changes',
    'user_interactive', 'earns_control', 'is_telemetry', 'display_in_ui',
    'hide_by_default',
];

// The editable cluster_command_dict flags. Same label as the attribute flag of
// the same name — it means the same thing — but a DIFFERENT ROW: the routine
// action picker offers COMMANDS, so excluding every attribute of a cluster
// leaves its commands on offer. That is why "Identify" kept appearing.
const _CMD_FLAGS = ['suppress_routine'];

// The editable cluster_event_dict flags. Same labels as the attribute flags of
// the same names: the watch picker offers EVENTS from their own list, so
// suppressing a cluster's attributes leaves its events on offer.
const _EVT_FLAGS = ['suppress_watch', 'log_changes', 'hide_by_default'];

// The editable endpoint_type_dict boolean flags, in display order (label and
// hint via i18n as `devicecatalog.<flag>` / `devicecatalog.<flag>_hint`).
//
// ★ A LIST, NOT THREE NAMED FIELDS. Each of these has to be spelled in FOUR
// places — ingest, the change signature, the save diff and the save payload —
// and adding `is_overridable` by hand meant writing it in all four correctly or
// getting a flag that renders, toggles, marks the page dirty and then silently
// fails to save. One list, read by all four.
const _ET_FLAGS = ['icon_always_hot', 'is_overridable', 'is_annunciator'];

// Matter global metadata attributes (FeatureMap, AttributeList, …) live at the
// top of the id space and fan out onto every cluster — noise for this editor,
// so hide anything at/above this id and show only functional attributes.
const _GLOBAL_ATTR_FLOOR = 65000;

const etKey   = (p, id)          => `${p}/${id}`;
const attrKey = (p, cid, aid)    => `${p}/${cid}/${aid}`;
const cmdKey  = (p, cid, cmdid)  => `${p}/${cid}/${cmdid}`;
const evtKey  = (p, cid, eid)    => `${p}/${cid}/${eid}`;

// One named row (attribute or command) with its flag toggles. Both slices carry
// booleans off `devicecatalog.flag.<name>`, so one renderer serves both and the
// two can never drift apart on styling or label lookup.
function FlagRows({ label, flags, values, onToggle, t }) {
    return (
        <div className="pl-sm">
            <div className="drawer-item"><span className="font-sm dim">{label}</span></div>
            {flags.map(flag => (
                <label key={flag} className="drawer-item drawer-item--spread">
                    <span className="font-sm">{t(`devicecatalog.flag.${flag}`)}</span>
                    <span className="toggle-switch">
                        <input type="checkbox" checked={!!values[flag]}
                            onChange={() => onToggle(flag)} />
                        <span className="toggle-slider" />
                    </span>
                </label>
            ))}
        </div>
    );
}

// One cluster's editable block: header (name + shared-count badge) followed by
// its attribute flag rows, then its command flag rows. Shared by the pinned
// "Common Clusters" card and the per-device-type cards so the two renderings can
// never drift.
function ClusterSection({ protocol, cid, meta, attrState, toggleAttr, cmdState, toggleCmd,
                          evtState, toggleEvt, t }) {
    const ck       = `${protocol}/${cid}`;
    const rows     = meta.attrsByCluster[ck] ?? [];
    const cmd_rows = meta.cmdsByCluster[ck] ?? [];
    const evt_rows = meta.evtsByCluster[ck] ?? [];
    // A cluster with commands or events but no editable attributes (Groups,
    // Scenes) still has something to edit, so every list gates the section.
    if (!rows.length && !cmd_rows.length && !evt_rows.length) return null;
    const count = meta.clusterCount[ck];
    return (
        <div>
            <div className="drawer-item drawer-item--spread">
                <span className="font-sm name">
                    {meta.clusterName[ck] ?? `Cluster ${cid}`}
                </span>
                {count != null && (
                    <span className={`font-sm${count > 1 ? '' : ' dim'}`}
                        style={count > 1 ? { color: 'var(--warning-fg)' } : undefined}>
                        {count > 1 ? '⚠ ' : ''}{t('devicecatalog.shared_types', { count })}
                    </span>
                )}
            </div>
            {rows.map(r => {
                const ak = attrKey(r.protocol, r.cluster_id, r.attribute_id);
                const a = attrState[ak];
                if (!a) return null;
                return <FlagRows key={ak} label={r.name} flags={_ATTR_FLAGS} values={a}
                    onToggle={flag => toggleAttr(ak, flag)} t={t} />;
            })}
            {cmd_rows.length > 0 && <>
                <div className="drawer-item pl-sm">
                    <span className="font-sm name">{t('devicecatalog.commands')}</span>
                </div>
                {cmd_rows.map(r => {
                    const ckey = cmdKey(r.protocol, r.cluster_id, r.command_id);
                    const c = cmdState[ckey];
                    if (!c) return null;
                    return <FlagRows key={ckey} label={r.name} flags={_CMD_FLAGS} values={c}
                        onToggle={flag => toggleCmd(ckey, flag)} t={t} />;
                })}
            </>}
            {evt_rows.length > 0 && <>
                <div className="drawer-item pl-sm">
                    <span className="font-sm name">{t('devicecatalog.events')}</span>
                </div>
                {evt_rows.map(r => {
                    const ekey = evtKey(r.protocol, r.cluster_id, r.event_id);
                    const e = evtState[ekey];
                    if (!e) return null;
                    return <FlagRows key={ekey} label={r.name} flags={_EVT_FLAGS} values={e}
                        onToggle={flag => toggleEvt(ekey, flag)} t={t} />;
                })}
            </>}
        </div>
    );
}

// One device type's IMAGE STATES (endpoint_type_image_dict): condition rows in
// the order they are tried, then the optional default ("Otherwise") pinned last
// — it always holds, so nothing below it could ever be reached. Conditions test
// the type's primary-cluster attributes only; the server refuses anything else.
//
// `values` maps attribute_id → the stored values it can hold (a picklist);
// an attribute without one is typed. Variants come from the files on disk for
// the type's image, falling back to hot/cold when it has none.
function ImageStateList({ typeKey, rows, onChange, image, attrOpts, values, primary_cluster_id, sheetField, t }) {
    const conds = rows.filter(r => !isDefaultImageRow(r));
    const fallback = rows.find(isDefaultImageRow) ?? null;
    const variants = serviceImageVariants(image);
    const variantOpts = (variants.length ? variants : ['cold', 'hot']).map(v => ({ value: v, label: v }));
    const opOpts = COMPARISONS.map(C_ => ({ value: C_.op, label: t(C_.i18n) }));
    const attrName = (id) => attrOpts.find(o => o.attribute_id === id)?.name ?? String(id);

    const commit = (nextConds, nextDefault = fallback) =>
        onChange(nextDefault ? [...nextConds, nextDefault] : nextConds);
    const patchCond = (i, patch) => commit(conds.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    const reorder = (from, to) => {
        const next = [...conds];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        commit(next);
    };
    // One attribute per TYPE: two open type cards are two lists on one page.
    const dragAttr = `image-state-${typeKey.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
    const drag = useDragReorder(dragAttr, reorder);

    const addCond = () => {
        const first = attrOpts[0];
        if (!first) return;
        commit([...conds, {
            image_state: 'hot', cluster_id: primary_cluster_id, attribute_id: first.attribute_id,
            comparison_operator: 'eq', internal_value: values[first.attribute_id]?.[0] ?? '',
            threshold_value: null,
        }]);
    };

    // A typed value — the attribute has no vocabulary to pick from.
    const typedField = (label, value, onSet) => (
        <label className="drawer-item drawer-item--stack">
            <span className="dim">{label}</span>
            <input type="text" inputMode="decimal" className="w-full"
                value={value ?? ''} onChange={e => onSet(e.target.value)} />
        </label>
    );

    return (
        <div>
            <div className="drawer-item drawer-item--spread">
                <span className="dim">{t('devicecatalog.image_states')}</span>
                {attrOpts.length > 0 && (
                    <button className="btn btn-icon btn-icon--small" title={t('devicecatalog.image_state_add')}
                        onClick={addCond}><AddIcon /></button>
                )}
            </div>
            <div className="drawer-item"><span className="dim font-sm">
                {t('devicecatalog.image_states_hint')}
            </span></div>

            {conds.map((r, i) => {
                const range = isRangeOperator(r.comparison_operator);
                const choices = values[r.attribute_id] ?? null;
                const op = COMPARISONS.find(C_ => C_.op === r.comparison_operator);
                return (
                    <div key={i} className="pl-sm" {...{ [`data-${dragAttr}`]: i }} style={drag.getRowStyle(i)}>
                        <div className="drawer-item drawer-item--spread">
                            {conds.length > 1 && (
                                <span className="btn btn-icon drag-handle" title={t('common.drag_reorder')}
                                    onPointerDown={e => drag.onPointerDown(e, i)}
                                    onPointerMove={drag.onPointerMove}
                                    onPointerUp={drag.onPointerUp}
                                    onPointerCancel={drag.onPointerCancel}><DragIcon /></span>
                            )}
                            <span className="font-sm name">
                                {`${r.image_state} — ${attrName(r.attribute_id)} ${op ? t(op.i18n) : ''} `
                                    + `${r.internal_value ?? ''}${range ? `–${r.threshold_value ?? ''}` : ''}`}
                            </span>
                            <button className="btn btn-icon btn-icon--small" title={t('common.remove')}
                                onClick={() => commit(conds.filter((_, j) => j !== i))}><DeleteIcon /></button>
                        </div>
                        {sheetField(t('devicecatalog.image_state_image'), variantOpts, r.image_state,
                            v => patchCond(i, { image_state: v }))}
                        {sheetField(t('devicecatalog.image_state_attribute'),
                            attrOpts.map(o => ({ value: o.attribute_id, label: `${o.attribute_id} — ${o.name}` })),
                            r.attribute_id,
                            v => patchCond(i, { attribute_id: v, internal_value: values[v]?.[0] ?? '' }))}
                        {sheetField(t('devicecatalog.image_state_comparison'), opOpts, r.comparison_operator,
                            v => patchCond(i, { comparison_operator: v }))}
                        {choices && !range
                            ? sheetField(t('devicecatalog.image_state_value'),
                                choices.map(v => ({ value: v, label: v })), r.internal_value,
                                v => patchCond(i, { internal_value: v }))
                            : typedField(t('devicecatalog.image_state_value'), r.internal_value,
                                v => patchCond(i, { internal_value: v }))}
                        {range && typedField(t('devicecatalog.image_state_upper'), r.threshold_value,
                            v => patchCond(i, { threshold_value: v }))}
                    </div>
                );
            })}

            {fallback ? (
                <div className="pl-sm">
                    <div className="drawer-item drawer-item--spread">
                        <span className="font-sm name">{t('devicecatalog.image_state_otherwise')}</span>
                        <button className="btn btn-icon btn-icon--small" title={t('common.remove')}
                            onClick={() => commit(conds, null)}><DeleteIcon /></button>
                    </div>
                    {sheetField(t('devicecatalog.image_state_image'), variantOpts, fallback.image_state,
                        v => commit(conds, { ...fallback, image_state: v }))}
                </div>
            ) : (
                <div className="drawer-item drawer-item--spread">
                    <span className="dim font-sm">{t('devicecatalog.image_state_add_default')}</span>
                    <button className="btn btn-icon btn-icon--small" title={t('devicecatalog.image_state_add_default')}
                        onClick={() => commit(conds, {
                            image_state: 'cold', cluster_id: null, attribute_id: null,
                            comparison_operator: 'eq', internal_value: null, threshold_value: null,
                        })}><AddIcon /></button>
                </div>
            )}
        </div>
    );
}

export default function DeviceCatalogPage({ open, send, onClose, navGuardRef, active, showToast, target }) {
    const { t } = useT();

    // ── Loaded snapshot (read-only structure) + buffered edits ────────────────
    const [meta,      setMeta]      = useState(null);   // { typeClusters, clusterName, clusterCount, attrsByCluster, types }
    const [etState,   setEtState]   = useState({});     // key → { protocol, endpoint_type_id, service_image, icon_always_hot }
    const [attrState, setAttrState] = useState({});     // key → { protocol, cluster_id, attribute_id, ...flags }
    const [cmdState,  setCmdState]  = useState({});     // key → { protocol, cluster_id, command_id, ...flags }
    const [evtState,  setEvtState]  = useState({});     // key → { protocol, cluster_id, event_id, ...flags }
    const [hotState,  setHotState]  = useState({});     // et key → { ...server hot_state, hot_inbound_value }
    const [imgState,  setImgState]  = useState({});     // et key → image-state rows, in order
    const [loaded,    setLoaded]    = useState(false);
    const [loadError, setLoadError] = useState(false);
    const [saving,    setSaving]    = useState(false);
    const [filter,    setFilter]    = useState('');

    const loadedSig = useRef('');
    const baseline  = useRef({ et: {}, attr: {}, cmd: {}, evt: {}, hot: {}, img: {} });   // as-loaded values, for change diffing

    const sigOf = (et, attr, cmd, evt, hot, img) => JSON.stringify({
        et: Object.entries(et).map(([k, v]) => [k, v.service_image ?? null,
            ..._ET_FLAGS.map(f => (v[f] ? 1 : 0)),
            v.primary_attribute_id ?? 0, v.identity_attribute_id ?? 0]).sort(),
        attr: Object.entries(attr).map(([k, v]) => [k, ..._ATTR_FLAGS.map(f => (v[f] ? 1 : 0))]).sort(),
        cmd: Object.entries(cmd).map(([k, v]) => [k, ..._CMD_FLAGS.map(f => (v[f] ? 1 : 0))]).sort(),
        evt: Object.entries(evt).map(([k, v]) => [k, ..._EVT_FLAGS.map(f => (v[f] ? 1 : 0))]).sort(),
        hot: Object.entries(hot).map(([k, v]) => [k, v.hot_inbound_value ?? '']).sort(),
        img: Object.entries(img).map(([k, v]) => [k, JSON.stringify(v)]).sort(),
    });

    // Fold a catalog.get / catalog.update payload into the buffers + baseline.
    function ingest(cat) {
        const et = {}, attr = {}, cmd = {}, evt = {}, hot = {}, img = {}, imageValues = {};
        for (const r of (cat.endpoint_types || [])) {
            et[etKey(r.protocol, r.endpoint_type_id)] = {
                protocol: r.protocol, endpoint_type_id: r.endpoint_type_id,
                service_image: r.service_image ?? null,
                ...Object.fromEntries(_ET_FLAGS.map(f => [f, r[f] ? 1 : 0])),
                // primary_cluster_id is read-only context for the pointer pickers.
                primary_cluster_id:    r.primary_cluster_id ?? null,
                primary_attribute_id:  r.primary_attribute_id ?? 0,
                identity_attribute_id: r.identity_attribute_id ?? 0,
            };
        }
        for (const r of (cat.attributes || [])) {
            const v = { protocol: r.protocol, cluster_id: r.cluster_id, attribute_id: r.attribute_id };
            for (const f of _ATTR_FLAGS) v[f] = r[f] ? 1 : 0;
            attr[attrKey(r.protocol, r.cluster_id, r.attribute_id)] = v;
        }
        for (const r of (cat.commands || [])) {
            const v = { protocol: r.protocol, cluster_id: r.cluster_id, command_id: r.command_id };
            for (const f of _CMD_FLAGS) v[f] = r[f] ? 1 : 0;
            cmd[cmdKey(r.protocol, r.cluster_id, r.command_id)] = v;
        }
        for (const r of (cat.events || [])) {
            const v = { protocol: r.protocol, cluster_id: r.cluster_id, event_id: r.event_id };
            for (const f of _EVT_FLAGS) v[f] = r[f] ? 1 : 0;
            evt[evtKey(r.protocol, r.cluster_id, r.event_id)] = v;
        }
        // Polarity is carried as "which value is hot", not a flag per value —
        // a two-valued attribute has exactly one hot state (or none yet, when
        // neither row was ever given a hot_value).
        for (const r of (cat.hot_states || [])) {
            hot[etKey(r.protocol, r.endpoint_type_id)] = {
                ...r,
                hot_inbound_value: r.values.find(v => v.hot_value === 1)?.inbound_value ?? '',
            };
        }

        for (const r of (cat.image_states || [])) img[etKey(r.protocol, r.endpoint_type_id)] = r.rows;
        for (const r of (cat.image_values || [])) {
            imageValues[etKey(r.protocol, r.endpoint_type_id)] =
                Object.fromEntries(r.attrs.map(a => [a.attribute_id, a.values]));
        }

        // Structure used only for rendering the type→cluster→attribute tree.
        const clusterName = {}, clusterCount = {}, attrsByCluster = {}, cmdsByCluster = {}, evtsByCluster = {},
              typeClusters = {}, commonClusters = {};
        for (const c of (cat.cluster_names || [])) {
            clusterName[`${c.protocol}/${c.cluster_id}`] = c.name;
            // cluster_dict.is_common → rendered once in the pinned "Common
            // Clusters" card instead of inside every device-type card.
            if (c.is_common) (commonClusters[c.protocol] ??= []).push(c.cluster_id);
        }
        for (const c of (cat.cluster_type_counts || [])) clusterCount[`${c.protocol}/${c.cluster_id}`] = c.type_count;
        for (const tc of (cat.type_clusters || [])) {
            (typeClusters[etKey(tc.protocol, tc.endpoint_type_id)] ??= []).push(tc.cluster_id);
        }
        for (const r of (cat.attributes || [])) {
            if (r.attribute_id >= _GLOBAL_ATTR_FLOOR) continue;   // hide global metadata attrs
            const ck = `${r.protocol}/${r.cluster_id}`;
            (attrsByCluster[ck] ??= []).push(r);
        }
        for (const r of (cat.commands || [])) {
            (cmdsByCluster[`${r.protocol}/${r.cluster_id}`] ??= []).push(r);
        }
        for (const r of (cat.events || [])) {
            (evtsByCluster[`${r.protocol}/${r.cluster_id}`] ??= []).push(r);
        }

        setMeta({ clusterName, clusterCount, attrsByCluster, cmdsByCluster, evtsByCluster, typeClusters,
                  commonClusters, imageValues, types: cat.endpoint_types || [] });
        setEtState(et); setAttrState(attr); setCmdState(cmd); setEvtState(evt); setHotState(hot);
        setImgState(img);
        baseline.current = {
            et:   JSON.parse(JSON.stringify(et)),
            attr: JSON.parse(JSON.stringify(attr)),
            cmd:  JSON.parse(JSON.stringify(cmd)),
            evt:  JSON.parse(JSON.stringify(evt)),
            hot:  JSON.parse(JSON.stringify(hot)),
            img:  JSON.parse(JSON.stringify(img)),
        };
        loadedSig.current = sigOf(et, attr, cmd, evt, hot, img);
    }

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        (async () => {
            try {
                const result = await send(COMMANDS.CATALOG_GET, {});
                if (cancelled) return;
                ingest(result);
                setLoaded(true);
            } catch {
                if (!cancelled) setLoadError(true);
            }
        })();
        return () => { cancelled = true; };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Save — submit ONLY changed rows (diff against baseline) ───────────────
    async function saveEditor() {
        const base = baseline.current;
        const changedET = Object.entries(etState)
            .filter(([k, v]) => {
                const b = base.et[k];
                return !b || (b.service_image ?? null) !== (v.service_image ?? null)
                    || _ET_FLAGS.some(f => (b[f] ? 1 : 0) !== (v[f] ? 1 : 0))
                    || (b.primary_attribute_id ?? 0) !== (v.primary_attribute_id ?? 0)
                    || (b.identity_attribute_id ?? 0) !== (v.identity_attribute_id ?? 0);
            })
            .map(([, v]) => ({
                protocol: v.protocol, endpoint_type_id: v.endpoint_type_id,
                service_image: v.service_image ?? null,
                ...Object.fromEntries(_ET_FLAGS.map(f => [f, v[f] ? 1 : 0])),
                primary_attribute_id: v.primary_attribute_id ?? 0,
                identity_attribute_id: v.identity_attribute_id ?? 0,
            }));
        const changedAttr = Object.entries(attrState)
            .filter(([k, v]) => {
                const b = base.attr[k];
                return !b || _ATTR_FLAGS.some(f => (b[f] ? 1 : 0) !== (v[f] ? 1 : 0));
            })
            .map(([, v]) => {
                const row = { protocol: v.protocol, cluster_id: v.cluster_id, attribute_id: v.attribute_id };
                for (const f of _ATTR_FLAGS) row[f] = v[f] ? 1 : 0;
                return row;
            });

        const changedCmd = Object.entries(cmdState)
            .filter(([k, v]) => {
                const b = base.cmd[k];
                return !b || _CMD_FLAGS.some(f => (b[f] ? 1 : 0) !== (v[f] ? 1 : 0));
            })
            .map(([, v]) => {
                const row = { protocol: v.protocol, cluster_id: v.cluster_id, command_id: v.command_id };
                for (const f of _CMD_FLAGS) row[f] = v[f] ? 1 : 0;
                return row;
            });

        const changedEvt = Object.entries(evtState)
            .filter(([k, v]) => {
                const b = base.evt[k];
                return !b || _EVT_FLAGS.some(f => (b[f] ? 1 : 0) !== (v[f] ? 1 : 0));
            })
            .map(([, v]) => {
                const row = { protocol: v.protocol, cluster_id: v.cluster_id, event_id: v.event_id };
                for (const f of _EVT_FLAGS) row[f] = v[f] ? 1 : 0;
                return row;
            });

        // Only types whose hot state actually moved — an unchanged type must not
        // be sent, or the server would mint an override row for a type that is
        // perfectly happy inheriting the generic one. Nor one whose identity
        // attribute was re-pointed since load: its values are the old attribute's.
        const changedHot = Object.entries(hotState)
            .filter(([k, v]) => v.hot_inbound_value
                && v.attribute_id === (etState[k]?.identity_attribute_id ?? 0)
                && v.hot_inbound_value !== (base.hot[k]?.hot_inbound_value ?? ''))
            .map(([, v]) => ({
                protocol: v.protocol, endpoint_type_id: v.endpoint_type_id,
                cluster_id: v.cluster_id, attribute_id: v.attribute_id,
                hot_inbound_value: v.hot_inbound_value,
            }));

        // A type's image states go as its WHOLE list — the server replaces it.
        const changedImg = Object.entries(imgState)
            .filter(([k, rows]) => JSON.stringify(rows) !== JSON.stringify(base.img[k] ?? []))
            .map(([k, rows]) => ({
                protocol: etState[k].protocol, endpoint_type_id: etState[k].endpoint_type_id, rows,
            }));

        setSaving(true);
        try {
            const result = await send(COMMANDS.CATALOG_UPDATE, {
                endpoint_types: changedET, attributes: changedAttr,
                commands: changedCmd, events: changedEvt, hot_states: changedHot,
                image_states: changedImg,
            });
            ingest(result);
            showToast?.(t('devicecatalog.saved'));
        } catch (e) {
            showToast?.(e.message || t('devicecatalog.save_failed'));
        } finally { setSaving(false); }
    }

    // ── Dirty tracking + unsaved-changes guard (shared editor pattern) ────────
    const isDirty = open && loaded && sigOf(etState, attrState, cmdState, evtState, hotState, imgState) !== loadedSig.current;


    // Unsaved-changes guard — polarity, ref lifecycle and modal all live in the
    // hook, so this page cannot get the boolean backwards. See useDirtyNavGuard.
    const { dirtyModal } = useDirtyNavGuard({
        navGuardRef, open, active, isDirty, onClose,
        bodyKey: 'devicecatalog.discard_body',
    });


    // ── Edit helpers ──────────────────────────────────────────────────────────
    const patchET   = (k, patch) => setEtState(prev => ({ ...prev, [k]: { ...prev[k], ...patch } }));
    const toggleAttr = (k, flag) => setAttrState(prev => ({ ...prev, [k]: { ...prev[k], [flag]: prev[k][flag] ? 0 : 1 } }));
    const toggleCmd  = (k, flag) => setCmdState(prev => ({ ...prev, [k]: { ...prev[k], [flag]: prev[k][flag] ? 0 : 1 } }));
    const toggleEvt  = (k, flag) => setEvtState(prev => ({ ...prev, [k]: { ...prev[k], [flag]: prev[k][flag] ? 0 : 1 } }));
    const setHot    = (k, inbound_value) =>
        setHotState(prev => ({ ...prev, [k]: { ...prev[k], hot_inbound_value: inbound_value } }));

    const [imageSheetKey, setImageSheetKey] = useState(null);   // et key whose image picker is open

    // ── Picklists — one BottomSheet for the page, as everywhere else ─────────
    // A row shows its label over a sheet-trigger; tapping it loads that row's
    // options into the one sheet. { title, options, value, onSelect } or null.
    const [pick, setPick] = useState(null);

    const sheetField = (label, options, value, onSelect) => (
        <div className="drawer-item drawer-item--stack">
            <span className="dim">{label}</span>
            <button className="sheet-trigger"
                onClick={() => setPick({ title: label, options, value, onSelect })}>
                <span>{options.find(o => o.value === value)?.label ?? ''}</span>
                <span className="sheet-trigger-arrow">▾</span>
            </button>
        </div>
    );

    // Identity/headline pointers — which attribute of the primary cluster drives
    // the image variant, and which supplies the headline value. Only offered
    // when the type has a primary cluster to point into; both default to 0.
    const attrPicker = (k, et, col) => {
        if (et?.primary_cluster_id == null) return null;
        const attrOpts = meta.attrsByCluster[`${et.protocol}/${et.primary_cluster_id}`] ?? [];
        if (!attrOpts.length) return null;
        return sheetField(t(`devicecatalog.${col}`),
            attrOpts.map(o => ({ value: o.attribute_id, label: `${o.attribute_id} — ${o.name}` })),
            et[col] ?? 0,
            v => patchET(k, { [col]: v }));
    };

    // A type-level boolean with its hint row under it — every one of them has
    // been misread at least once from its label alone:
    //   · icon_always_hot — the name says half of it. Offline ALWAYS reads cold
    //     (iconVariantSuffixes short-circuits), so the pair is really "hot while
    //     reachable, cold while not"; without the hint the toggle looked
    //     unrelated to online/offline and the capability looked missing.
    //   · is_overridable — opt-in, and OFF for anything not named in migration 2032.
    //   · is_annunciator — the one flag with two distant consumers (the override
    //     guard and the routine editor's "Don't wait"), so the hint has to say both.
    const flagRow = (k, et, flag) => (
        <div key={flag}>
            <label className="drawer-item drawer-item--spread">
                <span className="dim">{t(`devicecatalog.${flag}`)}</span>
                <span className="toggle-switch">
                    <input type="checkbox" checked={!!et?.[flag]}
                        onChange={e => patchET(k, { [flag]: e.target.checked ? 1 : 0 })} />
                    <span className="toggle-slider" />
                </span>
            </label>
            <div className="drawer-item"><span className="dim font-sm">
                {t(`devicecatalog.${flag}_hint`)}
            </span></div>
        </div>
    );

    // ── Deep-link target ({ protocol, endpoint_type_id }) ─────────────────────
    // When opened from a service's Developer card we land directly on that
    // service's type: the tab seeds to its protocol (below), and the matching
    // type card is force-expanded, scrolled into view, and briefly highlighted —
    // all of which CollapseCard does for us off its `focus` prop. The token is
    // held back until `loaded`, because the type cards render behind that gate.

    // ── One tab per protocol; types of the active tab, filtered by name ───────
    const [tab, setTab] = useState(target?.protocol ?? null);   // null until first load → first protocol
    const protocols = useMemo(
        () => [...new Set((meta?.types ?? []).map(ty => ty.protocol))].sort(),
        [meta]);
    const activeProtocol = tab ?? protocols[0] ?? null;

    const visibleTypes = useMemo(() => {
        if (!meta || !activeProtocol) return [];
        const q = filter.trim().toLowerCase();
        return meta.types.filter(ty =>
            ty.protocol === activeProtocol
            && (!q || ty.name.toLowerCase().includes(q)));
    }, [meta, filter, activeProtocol]);

    // Common clusters for the active tab, alphabetical by name.
    const commonCids = useMemo(() => {
        if (!meta || !activeProtocol) return [];
        return (meta.commonClusters[activeProtocol] ?? []).slice().sort((a, b) =>
            (meta.clusterName[`${activeProtocol}/${a}`] ?? '').localeCompare(
                meta.clusterName[`${activeProtocol}/${b}`] ?? ''));
    }, [meta, activeProtocol]);
    const isCommon = (protocol, cid) => (meta?.commonClusters[protocol] ?? []).includes(cid);

    if (!open) return null;

    return (
        <Page open={open} title={t('devicecatalog.title')} onClose={onClose}
            actions={
                <button className="btn btn-icon" title={t('common.save')}
                    onClick={saveEditor} disabled={saving || !isDirty}>
                    {saving ? '…' : <SaveIcon />}
                </button>
            }>
            <main className="card-grid">
                {loadError && <p className="status-error">{t('devicecatalog.load_failed')}</p>}
                {!loaded && !loadError && <p className="status-loading">{t('common.loading')}</p>}

                {loaded && meta && <>
                    {/* Protocol tabs — the shared .tab-bar / .tab strip from index.css. */}
                    <div className="tab-bar" role="tablist">
                        {protocols.map(p => (
                            <button key={p} role="tab" aria-selected={p === activeProtocol}
                                className={`tab tab-lg ${p === activeProtocol ? 'tab-active' : ''}`}
                                onClick={() => setTab(p)}>
                                {p}
                            </button>
                        ))}
                    </div>

                    <input type="text" value={filter}
                        placeholder={t('devicecatalog.search')}
                        onChange={e => setFilter(e.target.value)}
                        className="w-full" />

                    {/* ── Common Clusters — pinned first. Clusters flagged
                        cluster_dict.is_common are edited ONCE here; the
                        device-type cards below skip them. ── */}
                    {commonCids.length > 0 && (
                        <CollapseCard title={t('devicecatalog.common_clusters')}
                            persistKey={`devcat.${activeProtocol}.common`}>
                            <div className="drawer-item"><span className="dim font-sm">
                                {t('devicecatalog.common_clusters_hint')}
                            </span></div>
                            {commonCids.map(cid => (
                                <ClusterSection key={cid} protocol={activeProtocol} cid={cid}
                                    meta={meta} attrState={attrState} toggleAttr={toggleAttr}
                                    cmdState={cmdState} toggleCmd={toggleCmd}
                                    evtState={evtState} toggleEvt={toggleEvt} t={t} />
                            ))}
                        </CollapseCard>
                    )}

                    <div>
                            {visibleTypes.map(ty => {
                                const k = etKey(ty.protocol, ty.endpoint_type_id);
                                const et = etState[k];
                                // Common clusters render once in the pinned card above.
                                const allClusters = meta.typeClusters[k] ?? [];
                                const clusters = allClusters.filter(cid => !isCommon(ty.protocol, cid));
                                // Any slice is enough to render the section — a
                                // cluster can carry editable commands or events and no editable
                                // attributes, and gating on attributes alone hid it.
                                const hasClusterRows = clusters.some(cid =>
                                    (meta.attrsByCluster[`${ty.protocol}/${cid}`] ?? []).length > 0
                                    || (meta.cmdsByCluster[`${ty.protocol}/${cid}`] ?? []).length > 0
                                    || (meta.evtsByCluster[`${ty.protocol}/${cid}`] ?? []).length > 0);
                                // Whether any of this type's clusters were moved to the
                                // pinned Common Clusters card — so the type card can point
                                // there instead of looking empty.
                                const hasCommon = allClusters.some(cid => isCommon(ty.protocol, cid));
                                // Deep-link target: this card opens itself, scrolls into
                                // view and flashes off the `focus` token.
                                const isTarget = !!target && ty.protocol === target.protocol
                                    && ty.endpoint_type_id === target.endpoint_type_id;
                                return (
                                    <CollapseCard key={k} title={ty.name}
                                        summary={`#${ty.endpoint_type_id}`}
                                        persistKey={`devcat.${k}`}
                                        focus={isTarget && loaded ? k : null}>
                                        {/* ── Type settings ── */}
                                        <div className="drawer-item"><span className="dim font-sm">
                                            {t('devicecatalog.affects_all_type', { name: ty.name })}
                                        </span></div>

                                        {/* ── Image ──
                                            Everything that decides which picture the service
                                            wears, in the order it is decided: the artwork, the
                                            attribute that picks its variant, which of that
                                            attribute's values is hot — and last the switch that
                                            ignores the two above it. */}
                                        <div className="drawer-item drawer-item--spread"
                                            onClick={() => setImageSheetKey(k)}>
                                            <span className="dim">{t('devicecatalog.service_image')}</span>
                                            <span className="font-md">
                                                {et?.service_image || t('devicecatalog.service_image_none')}
                                            </span>
                                        </div>
                                        {attrPicker(k, et, 'identity_attribute_id')}

                                        {/* ── Hot state (cluster_adapter_dict.hot_value) ──
                                            Which of the identity attribute's two values shows the
                                            hot image. Sits here rather than on the attribute row
                                            because it is scoped to THIS type — and because a
                                            type's primary cluster is often is_common (YoLink
                                            On/Off is), so the attribute rows below wouldn't carry
                                            it. Purely visual: is_active, not this, decides what
                                            "on" means.
                                            ⚠ The server reads the values of the SAVED identity
                                            attribute. While a different one is picked and
                                            unsaved, the values on hand belong to the old one, so
                                            the picker waits for the save instead of offering
                                            them. */}
                                        {(() => {
                                            const hs = hotState[k];
                                            if (!hs) return null;
                                            if (hs.attribute_id !== (et?.identity_attribute_id ?? 0)) {
                                                return <div className="drawer-item"><span className="dim font-sm">
                                                    {t('devicecatalog.hot_state_after_save')}
                                                </span></div>;
                                            }
                                            const options = [
                                                // Only when no value is hot yet — picking a real
                                                // state replaces it and it never returns, because
                                                // polarity is not nullable once set.
                                                ...(!hs.hot_inbound_value
                                                    ? [{ value: '', label: t('devicecatalog.hot_state_none') }] : []),
                                                ...hs.values.map(v => ({ value: v.inbound_value, label: v.internal_value })),
                                            ];
                                            return <>
                                                {sheetField(t('devicecatalog.hot_state'), options, hs.hot_inbound_value || '',
                                                    v => setHot(k, v))}
                                                <div className="drawer-item"><span className="dim font-sm">
                                                    {t(hs.is_override
                                                        ? 'devicecatalog.hot_state_hint_override'
                                                        : 'devicecatalog.hot_state_hint')}
                                                </span></div>
                                            </>;
                                        })()}
                                        {flagRow(k, et, 'icon_always_hot')}

                                        {/* ── Image states — tried before everything above;
                                            a type with none is decided by it alone. ── */}
                                        {et?.primary_cluster_id != null && (
                                            <ImageStateList typeKey={k} rows={imgState[k] ?? []}
                                                onChange={rows => setImgState(prev => ({ ...prev, [k]: rows }))}
                                                image={et.service_image}
                                                attrOpts={meta.attrsByCluster[`${et.protocol}/${et.primary_cluster_id}`] ?? []}
                                                values={meta.imageValues[k] ?? {}}
                                                primary_cluster_id={et.primary_cluster_id}
                                                sheetField={sheetField} t={t} />
                                        )}

                                        {/* ── Headline ── */}
                                        {attrPicker(k, et, 'primary_attribute_id')}

                                        {/* ── Behaviour flags — every _ET_FLAGS entry but the
                                            image one, which sits in the image group above. */}
                                        {_ET_FLAGS.filter(f => f !== 'icon_always_hot').map(f => flagRow(k, et, f))}

                                        {/* ── Attributes, grouped by cluster (common ones excluded) ── */}
                                        {hasClusterRows && <>
                                            <div className="drawer-divider" />
                                            <div className="drawer-item drawer-item--stack">
                                                <span className="name font-md">{t('devicecatalog.attributes')}</span>
                                                <span className="dim font-sm">{t('devicecatalog.telemetry_hint')}</span>
                                            </div>
                                            {clusters.map(cid => (
                                                <ClusterSection key={cid} protocol={ty.protocol} cid={cid}
                                                    meta={meta} attrState={attrState} toggleAttr={toggleAttr}
                                                    cmdState={cmdState} toggleCmd={toggleCmd}
                                    evtState={evtState} toggleEvt={toggleEvt} t={t} />
                                            ))}
                                        </>}

                                        {/* Point at the pinned card when some (or all) of this
                                            type's attributes live under a common cluster. */}
                                        {hasCommon && (
                                            <div className="drawer-item"><span className="dim font-sm">
                                                {t('devicecatalog.see_common_clusters')}
                                            </span></div>
                                        )}
                                    </CollapseCard>
                                );
                            })}
                    </div>
                </>}
            </main>

            {/* Service image picker (type default) */}
            <ServiceImagePicker
                open={!!imageSheetKey}
                currentImage={imageSheetKey ? (etState[imageSheetKey]?.service_image ?? null) : null}
                defaultLabel={t('devicecatalog.service_image_none')}
                onSelect={img => { if (imageSheetKey) patchET(imageSheetKey, { service_image: img || null }); setImageSheetKey(null); }}
                onClose={() => setImageSheetKey(null)}
            />

            <BottomSheet
                open={!!pick}
                title={pick?.title}
                options={pick?.options ?? []}
                value={pick?.value}
                onSelect={v => { pick?.onSelect(v); setPick(null); }}
                onClose={() => setPick(null)}
            />

            {dirtyModal}
        </Page>
    );
}
