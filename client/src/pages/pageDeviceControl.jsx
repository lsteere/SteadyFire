// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageDeviceControl.jsx
// ============================================================================
// Full-screen device control surface. Opens when a device card is tapped.
// Fetches the node's control surface (commands + writable attrs) via
// NODE_GET_CONTROL, then renders all sub-components inline.
//
// State owned here:
//   controlData  — server response (services → clusters → commands/writable_attrs)
//   dirtyAttrs   — { attribute_cid → string value } — user edits not yet saved
//
// Props: open, node_cid, send, onClose

import { useState, useEffect, useRef }      from 'react';
import { COMMANDS }                         from '../../../shared/Shared.js';
import { parseId }                          from '../../../shared/cid.js';
import { useBodyScrollLock }                from '../hooks/useBodyScrollLock.js';
import { useUser }                          from '../context/UserContext.js';
import { parseAttributeValue, formatAttributeValue, toDisplayTemp } from '../utils/display.js';
import { serviceLabel } from '../utils/labels.js';
import { formatPascalCase }                from '../../../shared/Shared.js';
import Header                              from '../parts/header.jsx';
import styles                              from './pageDeviceControl.module.css';
import { useT }                            from '../context/I18nContext.jsx';

// ── Input rendering helpers ───────────────────────────────────────────────────

function resolveInputType(type) {
    if (!type) return 'string';
    const lc = type.toLowerCase();
    if (lc === 'boolean')             return 'boolean';
    if (/^uint/.test(lc) || /^int\d+u/.test(lc)) return 'number';
    if (/^int/.test(lc))              return 'number';
    if (lc === 'float' || lc === 'single' || lc === 'double') return 'number';
    return 'string';
}

function AttrInput({ inputType, value, onChange, min, max, step, options, disabled, placeholder }) {
    if (inputType === 'boolean') {
        return (
            <label className="toggle-switch mt-xs">
                <input
                    type="checkbox"
                    checked={value === 'true' || value === true}
                    onChange={e => onChange(e.target.checked ? 'true' : 'false')}
                    disabled={disabled}
                />
                <span className="toggle-slider" />
            </label>
        );
    }
    if (inputType === 'enum' && options?.length > 0) {
        return (
            <select
                className={styles.input}
                value={value ?? ''}
                onChange={e => onChange(e.target.value)}
                disabled={disabled}
            >
                <option value="">— Select —</option>
                {options.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
            </select>
        );
    }
    if (inputType === 'bitmap') {
        // Checkbox group over the named bits — value is the integer mask.
        // No boxes checked == 0, the valid "no options" value.
        const bits = typeof value === 'number' ? value : (parseInt(value, 10) || 0);
        return (
            <div className="bitmap-options">
                {(options ?? []).map(opt => (
                    <label key={opt.value} className="bitmap-option">
                        <input
                            type="checkbox"
                            checked={!!(bits & opt.value)}
                            disabled={disabled}
                            onChange={e => onChange(e.target.checked ? (bits | opt.value) : (bits & ~opt.value))}
                        />
                        {opt.label}
                    </label>
                ))}
            </div>
        );
    }
    if (inputType === 'number' || inputType === 'integer' || inputType === 'percent' || inputType === 'percent100ths') {
        return (
            <input
                className={styles.input}
                type="number"
                value={value ?? ''}
                min={min ?? undefined}
                max={max ?? undefined}
                step={step ?? 1}
                onChange={e => onChange(e.target.value)}
                disabled={disabled}
            />
        );
    }
    return (
        <input
            className={styles.input}
            type="text"
            value={value ?? ''}
            onChange={e => onChange(e.target.value)}
            disabled={disabled}
            placeholder={placeholder}
        />
    );
}

// ── CommandRow ────────────────────────────────────────────────────────────────

function CommandRow({ command, clusterCid, offline, onCommand, onToggleSuppress }) {
    const { t } = useT();
    const [argValues, setArgValues] = useState({});
    const [running,   setRunning]   = useState(false);
    const [runError,  setRunError]  = useState(null);
    const [flagBusy,  setFlagBusy]  = useState(false);

    // Flip the catalog's routine-exclusion flag for this command. The write goes
    // through CATALOG_UPDATE — the same handler the Device Catalog editor uses —
    // so validation, the transaction and the in-memory dictionary reload are all
    // the one path, and the routine picker reflects the change immediately.
    async function handleFlagToggle() {
        if (flagBusy) return;
        setFlagBusy(true);
        setRunError(null);
        try {
            await onToggleSuppress?.(clusterCid, command.command_id, !command.suppress_routine);
        } catch (e) {
            setRunError(e.message);
        } finally {
            setFlagBusy(false);
        }
    }

    const hasArgs = command.args.length > 0;

    function setArg(name, value) {
        setArgValues(prev => ({ ...prev, [name]: value }));
    }

    async function handleRun() {
        if (running || offline) return;
        setRunning(true);
        setRunError(null);
        try {
            const coercedArgs = {};
            for (const arg of command.args) {
                const raw = argValues[arg.name];

                if (arg.input_type === 'bitmap') {
                    // Checkbox group holds the integer mask (0 == no bits set).
                    // Mandatory masks are always sent; an untouched optional mask
                    // is omitted.
                    const mask = typeof raw === 'number' ? raw : (parseInt(raw, 10) || 0);
                    if (!arg.is_optional || mask !== 0) coercedArgs[arg.name] = mask;
                    continue;
                }

                if (raw === '' || raw === undefined) {
                    // Optional args are simply omitted. A mandatory arg the user
                    // left blank still has to be sent or the device rejects the
                    // command — fill a type-appropriate default: null when
                    // nullable, false for boolean, '' for text, 0 for numeric.
                    if (arg.is_optional)                   continue;
                    if (arg.is_nullable)                   coercedArgs[arg.name] = null;
                    else if (arg.input_type === 'boolean') coercedArgs[arg.name] = false;
                    else if (arg.input_type === 'text')    coercedArgs[arg.name] = '';
                    else                                   coercedArgs[arg.name] = 0;
                    continue;
                }

                if (arg.input_type === 'enum' || arg.input_type === 'integer' ||
                    arg.input_type === 'percent' || arg.input_type === 'percent100ths' ||
                    // Composed by the adapter and typed in milliseconds — a
                    // number like any other, and sent as one rather than as the
                    // string the box holds it in.
                    arg.input_type === 'duration_ms') {
                    coercedArgs[arg.name] = parseInt(raw, 10);
                } else if (arg.input_type === 'boolean') {
                    coercedArgs[arg.name] = raw === 'true' || raw === true;
                } else {
                    coercedArgs[arg.name] = raw;
                }
            }
            await onCommand(clusterCid, command.system_name, coercedArgs);
        } catch (e) {
            setRunError(e.message);
        } finally {
            setRunning(false);
        }
    }

    return (
        <div className={styles.commandRow}>
            <div className={styles.commandHeader}>
                <span className={styles.commandName}>{formatPascalCase(command.system_name)}</span>
                <button
                    className={`btn ${styles.runBtn}`}
                    onClick={handleRun}
                    disabled={running || offline}
                >
                    {running ? '…' : t('devicecontrol.run_command')}
                </button>
            </div>
            {/* Routine exclusion, editable in place. Borrows the Device Catalog's
                own label key rather than coining a second wording for one flag —
                the two surfaces edit the same column and must say the same thing.
                Reaching this page already requires dev tools, and catalog.update
                enforces the same capability server-side. */}
            <label className={`drawer-item drawer-item--spread ${styles.commandFlag}`}>
                <span className="font-sm">{t('devicecatalog.flag.suppress_routine')}</span>
                <span className="toggle-switch">
                    <input
                        type="checkbox"
                        checked={!!command.suppress_routine}
                        disabled={flagBusy}
                        onChange={handleFlagToggle}
                    />
                    <span className="toggle-slider" />
                </span>
            </label>
            {hasArgs && (
                <div className={styles.argList}>
                    {command.args.map(arg => {
                        // Adapter-supplied hint (units/scale) takes precedence;
                        // otherwise fall back to a generic numeric range.
                        const hint = arg.hint
                            ?? ((arg.min != null || arg.max != null)
                                ? `Range ${arg.min ?? 0}–${arg.max ?? '∞'}`
                                : null);
                        return (
                            <div key={arg.argument_id} className={styles.argRow}>
                                <label className={`${styles.argLabel} font-sm dim`}>{arg.name}{arg.is_optional ? ' (optional)' : ''}</label>
                                <div className="item-info">
                                    <AttrInput
                                        inputType={arg.input_type === 'enum' ? 'enum' : arg.input_type}
                                        value={argValues[arg.name] ?? ''}
                                        onChange={v => setArg(arg.name, v)}
                                        min={arg.min}
                                        max={arg.max}
                                        options={arg.options ?? null}
                                        disabled={offline}
                                    />
                                    {hint && <span className={`${styles.argHint} font-sm dim`}>{hint}</span>}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
            {runError && <div className={styles.rowError}>{runError}</div>}
        </div>
    );
}

// ── WritableAttrRow ───────────────────────────────────────────────────────────

function WritableAttrRow({ attr, dirtyValue, offline, onAttrChange, onAttrSave, onAttrCancel }) {
    const [saving,    setSaving]    = useState(false);
    const [saveError, setSaveError] = useState(null);
    const { settings } = useUser();

    const isDirty = dirtyValue !== undefined;
    const isTemp  = attr.type === 'temperature';

    const tempDisplayStr = isTemp && attr.value != null
        ? (settings?.temperature === 'F'
            ? String(Math.round((attr.value * 9 / 5) + 32))
            : parseFloat(attr.value).toFixed(1))
        : null;

    const inputVal = isDirty ? dirtyValue
        : (tempDisplayStr ?? (attr.value != null ? String(attr.value) : ''));

    const attrMin = isTemp ? toDisplayTemp(attr.min_value, settings) : attr.min_value;
    const attrMax = isTemp ? toDisplayTemp(attr.max_value, settings) : attr.max_value;

    const inputType = attr.options?.length > 0 ? 'enum'
                    : attr.type === 'boolean' ? 'boolean'
                    : isTemp ? 'number'
                    : resolveInputType(attr.type);

    async function handleSave() {
        setSaving(true);
        setSaveError(null);
        try {
            await onAttrSave(attr.attribute_cid);
        } catch (e) {
            setSaveError(e.message);
        } finally {
            setSaving(false);
        }
    }

    function handleCancel() {
        setSaveError(null);
        onAttrCancel(attr.attribute_cid);
    }

    return (
        <div className={styles.attrRow}>
            <div className={styles.attrHeader}>
                <span className={styles.attrName}>{formatPascalCase(attr.system_name)}</span>
                {attr.value != null && (
                    <span className={`${styles.attrCurrentVal} font-sm dim`}>
                        {formatAttributeValue(attr.value, attr.type, settings, attr.precision) ?? String(attr.value)}
                    </span>
                )}
            </div>
            <div className="row">
                <AttrInput
                    inputType={inputType}
                    value={inputVal}
                    onChange={v => { setSaveError(null); onAttrChange(attr.attribute_cid, v); }}
                    min={attrMin}
                    max={attrMax}
                    step={isTemp ? 1 : undefined}
                    options={attr.options ?? null}
                    disabled={offline || saving}
                    placeholder={tempDisplayStr ?? (attr.value != null ? String(attr.value) : undefined)}
                />
                {isDirty && (
                    <>
                        <button
                            className={`btn btn-primary ${styles.runBtn}`}
                            onClick={handleSave}
                            disabled={saving || offline}
                        >
                            {saving ? '…' : 'Set'}
                        </button>
                        <button
                            className={`btn ${styles.runBtn}`}
                            onClick={handleCancel}
                            disabled={saving}
                        >
                            ✕
                        </button>
                    </>
                )}
            </div>
            {saveError && <span className={styles.rowError}>{saveError}</span>}
        </div>
    );
}

// ── ClusterSection ────────────────────────────────────────────────────────────

// Exported so per-device-type control components (controls/) can render the
// clusters they don't handle specially without duplicating this.
export function ClusterSection({ cluster, dirtyAttrs, offline, onAttrChange, onAttrSave, onAttrCancel, onCommand, onToggleSuppress }) {
    return (
        <div className={styles.cluster}>
            <div className={`${styles.clusterName} font-sm`}>{formatPascalCase(cluster.system_name) ?? `Cluster ${cluster.cluster_id}`}</div>

            {cluster.commands.map(cmd => (
                <CommandRow
                    key={cmd.command_id}
                    command={cmd}
                    clusterCid={cluster.cluster_cid}
                    offline={offline}
                    onCommand={onCommand}
                    onToggleSuppress={onToggleSuppress}
                />
            ))}

            {cluster.writable_attrs.map(attr => (
                <WritableAttrRow
                    key={attr.attribute_id}
                    attr={attr}
                    dirtyValue={dirtyAttrs[attr.attribute_cid]}
                    offline={offline}
                    onAttrChange={onAttrChange}
                    onAttrSave={onAttrSave}
                    onAttrCancel={onAttrCancel}
                />
            ))}
        </div>
    );
}

// ── ServiceSection ────────────────────────────────────────────────────────────

function ServiceSection({ service, dirtyAttrs, offline, onAttrChange, onAttrSave, onAttrCancel, onCommand, onToggleSuppress }) {
    return (
        <div className="card">
            {service.endpoint_type_name && (
                <div className={styles.serviceHeader}>{serviceLabel(service)}</div>
            )}
            {service.clusters.map(cl => (
                <ClusterSection
                    key={cl.cluster_cid}
                    cluster={cl}
                    dirtyAttrs={dirtyAttrs}
                    offline={offline}
                    onAttrChange={onAttrChange}
                    onAttrSave={onAttrSave}
                    onAttrCancel={onAttrCancel}
                    onCommand={onCommand}
                    onToggleSuppress={onToggleSuppress}
                />
            ))}
        </div>
    );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function DeviceControlPage({ open, node_cid, endpoint_cid, connected, send, onClose, onProperties, onClusterStateChange }) {
    const { t } = useT();
    useBodyScrollLock(open);
    const { settings } = useUser();

    const [controlData, setControlData] = useState(null);
    const [loading,     setLoading]     = useState(false);
    const [error,       setError]       = useState(null);
    const [dirtyAttrs,  setDirtyAttrs]  = useState({});
    const dirtyAttrsRef = useRef({});

    // Load control surface whenever the page opens, node/endpoint changes, or connection restores.
    useEffect(() => {
        if (!open || !node_cid || !connected) return;
        setControlData(null);
        setDirtyAttrs({});
        dirtyAttrsRef.current = {};
        setError(null);
        setLoading(true);
        send(COMMANDS.NODE_GET_CONTROL, { node_cid, endpoint_cid: endpoint_cid ?? undefined })
            .then(result => setControlData(result))
            .catch(e => setError(e.message))
            .finally(() => setLoading(false));
    }, [open, node_cid, endpoint_cid, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!open) return null;

    const offline = controlData ? controlData.status !== 1 : false;

    // ── Cluster state change patch (called from App.jsx) ─────────────────────
    // Exposed via ref in App.jsx — patches live values without overriding dirty edits.
    function patchClusterState(data, parsed) {
        const { attribute_id } = parsed;
        if (attribute_id == null) return;
        setControlData(prev => {
            if (!prev) return prev;
            return {
                ...prev,
                services: prev.services.map(svc => ({
                    ...svc,
                    clusters: svc.clusters.map(cl => {
                        if (cl.cluster_cid !== parsed.parent_id) return cl;
                        return {
                            ...cl,
                            writable_attrs: cl.writable_attrs.map(attr => {
                                if (attr.attribute_id !== attribute_id) return attr;
                                // Don't overwrite a user's in-progress edit
                                if (dirtyAttrsRef.current[attr.attribute_cid] !== undefined) return attr;
                                return { ...attr, value: data.new_value, is_active: data.is_active ?? null };
                            }),
                        };
                    }),
                })),
            };
        });
    }

    // Expose patch function so App can call it on CLUSTER_STATE_CHANGE
    if (typeof onClusterStateChange === 'object' && onClusterStateChange !== null) {
        onClusterStateChange.current = patchClusterState;
    }

    // ── Attribute edit ────────────────────────────────────────────────────────
    function handleAttrChange(attribute_cid, value) {
        setDirtyAttrs(prev => {
            const next = { ...prev, [attribute_cid]: value };
            dirtyAttrsRef.current = next;
            return next;
        });
    }

    // ── Per-attribute save ────────────────────────────────────────────────────
    async function handleAttrSave(attribute_cid) {
        const value = dirtyAttrs[attribute_cid];
        if (value === undefined) return;
        const parsed       = parseId(attribute_cid);
        const cluster_cid  = parsed.parent_id;
        const attribute_id = parsed.attribute_id;

        let coercedValue = value;
        const attr = controlData?.services
            .flatMap(s => s.clusters)
            .flatMap(cl => cl.writable_attrs)
            .find(a => a.attribute_cid === attribute_cid);
        let localValue = coercedValue;
        if (attr) {
            if (attr.type === 'temperature') {
                // Celsius, which is both what the server takes and what the
                // optimistic local echo below has to show — the two used to
                // differ by a factor of 100 because this page did Matter's own
                // scaling itself. It is the server's now (ValueResolver.toWire),
                // so one number serves both.
                coercedValue = parseAttributeValue(value, 'temperature', settings);
                localValue   = coercedValue;
            } else if (attr.options?.length > 0) {
                const n = parseInt(value, 10);
                if (isNaN(n)) return;
                coercedValue = n;
                localValue   = n;
            } else {
                const lc = (attr.type ?? '').toLowerCase();
                const isNumeric = /^uint|^int|^float|^single|^double/.test(lc);
                if (isNumeric) {
                    const n = parseInt(value, 10);
                    if (isNaN(n)) return;
                    coercedValue = n;
                    localValue   = n;
                } else if (lc === 'boolean') {
                    coercedValue = value === 'true' || value === true;
                    localValue   = coercedValue;
                }
            }
        }

        await send(COMMANDS.CLUSTER_SET_STATE, { cluster_cid, attribute_id, value: coercedValue });
        setControlData(prev => {
            if (!prev) return prev;
            return {
                ...prev,
                services: prev.services.map(svc => ({
                    ...svc,
                    clusters: svc.clusters.map(cl => {
                        if (cl.cluster_cid !== cluster_cid) return cl;
                        return {
                            ...cl,
                            writable_attrs: cl.writable_attrs.map(a =>
                                a.attribute_cid === attribute_cid ? { ...a, value: localValue } : a
                            ),
                        };
                    }),
                })),
            };
        });
        setDirtyAttrs(prev => {
            const next = { ...prev };
            delete next[attribute_cid];
            dirtyAttrsRef.current = next;
            return next;
        });
    }

    // ── Per-attribute cancel ──────────────────────────────────────────────────
    function handleAttrCancel(attribute_cid) {
        setDirtyAttrs(prev => {
            const next = { ...prev };
            delete next[attribute_cid];
            dirtyAttrsRef.current = next;
            return next;
        });
    }

    // ── Routine-exclusion flag ────────────────────────────────────────────────
    // A catalog edit, not a device command: it writes cluster_command_dict, so it
    // takes effect for EVERY device sharing that protocol/cluster, not just this
    // one. CATALOG_UPDATE requires the whole payload shape, and the empty arrays
    // are the point — only the one command row is touched.
    async function handleToggleSuppress(cluster_cid, command_id, next) {
        const { protocol, cluster_id } = parseId(cluster_cid);
        await send(COMMANDS.CATALOG_UPDATE, {
            endpoint_types: [],
            attributes:     [],
            commands: [{ protocol, cluster_id, command_id, suppress_routine: next ? 1 : 0 }],
        });
        // Reflect it locally rather than refetching the whole control surface —
        // the server has already reloaded its dictionary, and a refetch would
        // discard the user's in-progress argument entries.
        setControlData(prev => prev && ({
            ...prev,
            services: prev.services.map(svc => ({
                ...svc,
                clusters: svc.clusters.map(cl => cl.cluster_cid !== cluster_cid ? cl : ({
                    ...cl,
                    commands: cl.commands.map(c =>
                        c.command_id !== command_id ? c : { ...c, suppress_routine: next }),
                })),
            })),
        }));
    }

    // ── Command run ───────────────────────────────────────────────────────────
    async function handleCommand(cluster_cid, command_name, args) {
        await send(COMMANDS.CLUSTER_TOGGLE, {
            cluster_cid,
            command: command_name,
            value:   Object.keys(args).length > 0 ? args : null,
        });
    }

    return (
        <div className="drawer-container--fullscreen">
            <Header
                title={t('devicecontrol.title')}
                onClose={onClose}
                actions={onProperties
                    ? <button className="btn btn-icon" onClick={onProperties} title={t('devicecontrol.properties')}>⚙</button>
                    : null}
            />

            {offline && (
                <div className="status-error" style={{ margin: '0 var(--space-md) 0', padding: 'var(--space-md) var(--space-md)', borderRadius: 'var(--radius-md)', flexShrink: 0 }}>
                    Device is offline — controls disabled
                </div>
            )}

            <main className="card-grid">
                {loading && <p className="status-loading">Loading…</p>}
                {error   && <p className="status-error">Failed to load: {error}</p>}

                {controlData && !loading && controlData.services.length === 0 && (
                    <p className="status-loading">No controls available for this device.</p>
                )}

                {controlData && !loading && controlData.services.map(svc => (
                    <ServiceSection
                        key={svc.endpoint_cid}
                        service={svc}
                        dirtyAttrs={dirtyAttrs}
                        offline={offline}
                        onAttrChange={handleAttrChange}
                        onAttrSave={handleAttrSave}
                        onAttrCancel={handleAttrCancel}
                        onCommand={handleCommand}
                        onToggleSuppress={handleToggleSuppress}
                    />
                ))}
            </main>
        </div>
    );
}
