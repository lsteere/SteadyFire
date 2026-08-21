// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageDeviceProperties.jsx
// ============================================================================
// Slide-in screen for viewing and editing node/endpoint properties.

import { useState, useEffect } from 'react';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock.js';
import { COMMANDS, formatPascalCase } from '../../../../shared/Shared.js';
import { parseId } from '../../../../shared/cid.js';
import { formatDate, formatValue, formatAttributeValue } from '../../utils/display.js';
import { applyClusterStateToNodes } from '../../utils/clusterState.js';
import { STATUS_LABELS } from '../../utils/helpers.js';
import { useUser } from '../../context/UserContext.js';
import Header from '../_header.jsx';
import { useT } from '../../context/I18nContext.jsx';
import CollapseCard from '../_collapseCard.jsx';
import styles from './pageDeviceProperties.module.css';

// ── Endpoint detail sub-components ───────────────────────────────────────────

function AttributeRow({ attr, cluster_cid, commands, settings }) {
    const { t } = useT();
    const attribute_cid = `${cluster_cid}.${attr.attribute_id}`;
    const formatted = formatAttributeValue(attr.value, attr.type, settings, attr.precision);
    const displayVal = formatted !== null ? formatted
        : attr.display_name != null ? attr.display_name
        : formatValue(attr.value);
    const normalize = s => String(s).toLowerCase().replace(/[\s_-]/g, '');
    const rawStr = formatValue(attr.value);
    const rawVal = formatted === null && attr.display_name != null &&
                   normalize(rawStr) !== normalize(attr.display_name) &&
                   !attr.display_name.includes(rawStr) ? rawStr : null;
    const isCommandList = (attr.attribute_id === 65528 || attr.attribute_id === 65529)
                          && Array.isArray(attr.value);
    const cmdById = isCommandList
        ? Object.fromEntries((commands || []).map(c => [c.command_id, c.system_name]))
        : null;
    const isStruct = !isCommandList
        && attr.value !== null && attr.value !== undefined
        && typeof attr.value === 'object'
        && (Array.isArray(attr.value)
            ? attr.value.length > 0 && typeof attr.value[0] === 'object' && attr.value[0] !== null
            : true);
    const structItems = isStruct
        ? (Array.isArray(attr.value) ? attr.value : [attr.value])
        : null;

    const hasFeatures = attr.feature_names?.length > 0;
    const sortedFeatures = hasFeatures
        ? [...attr.feature_names].sort((a, b) => a.name.localeCompare(b.name))
        : [];
    const activeFeatures   = sortedFeatures.filter(f => f.active);
    const inactiveFeatures = sortedFeatures.filter(f => !f.active);

    return (
        <div className={styles.attrBlock} data-attribute-cid={attribute_cid}>
            <div className={styles.row}>
                <span className={`${styles.key}`}>
                    {attr.system_name
                        ? <>{attr.system_name} <span className={`${styles.id}`}>[{attr.attribute_id}]</span></>
                        : <span className={`${styles.id}`}>attr {attr.attribute_id}</span>
                    }
                    {attr.is_writable === 1 && (
                        <span className="attr-writable">W</span>
                    )}:
                </span>{' '}
                {!isCommandList && !isStruct && (
                    <span className={`${styles.val}`}>
                        {displayVal || <span className={`${styles.id}`}>(no value)</span>}
                        {rawVal != null && (
                            <span className={`${styles.raw}`}>({rawVal})</span>
                        )}
                    </span>
                )}
            </div>
            {isStruct && (
                <div className={styles.featureList}>
                    {structItems.map((item, i) => (
                        <div key={i} className="field">
                            {structItems.length > 1 && (
                                <span className={styles.featureGroupLabel}>[{i}]</span>
                            )}
                            {Object.entries(item).map(([k, v]) => (
                                <div key={k} className={styles.featureRow}>
                                    <span className={styles.id}>{k}:</span>
                                    {v === null || v === undefined
                                        ? <span className={styles.id}>—</span>
                                        : typeof v === 'object'
                                            ? <span className={styles.id}>{JSON.stringify(v)}</span>
                                            : String(v)
                                    }
                                </div>
                            ))}
                        </div>
                    ))}
                </div>
            )}
            {isCommandList && (
                <div className={styles.featureList}>
                    <div className="field">
                        {attr.value.length === 0
                            ? <span className={styles.id}>(none)</span>
                            : attr.value.map(id => (
                                <div key={id} className={styles.featureRow}>
                                    <span className={styles.id}>{id}</span>
                                    {cmdById[id] ?? <span className={styles.id}>—</span>}
                                </div>
                            ))
                        }
                    </div>
                </div>
            )}
            {hasFeatures && (
                <div className={styles.featureList}>
                    {activeFeatures.length > 0 && (
                        <div className="field">
                            <span className={styles.featureGroupLabel}>{t('deviceprops.available')}</span>
                            {activeFeatures.map(f => (
                                <div key={f.code} className={styles.featureRow}>
                                    <span className={styles.featureDot} />
                                    {f.name}
                                </div>
                            ))}
                        </div>
                    )}
                    {inactiveFeatures.length > 0 && (
                        <div className="field">
                            <span className={styles.featureGroupLabel}>{t('deviceprops.not_available')}</span>
                            {inactiveFeatures.map(f => (
                                <div key={f.code} className={`${styles.featureRow} ${styles.featureInactive}`}>
                                    <span className={styles.featureDot} />
                                    {f.name}
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

function ClusterSection({ cluster, settings }) {
    const { t } = useT();
    const protocol = cluster.cluster_cid ? parseId(cluster.cluster_cid).protocol : undefined;
    const attrs = (cluster.attributes || [])
        .filter(attr => !(protocol === 'Matter' && attr.attribute_id === 65531));
    return (
        <div className="editor-section">
            <h4 className={`${styles.endpointTitle}`}>
                {formatPascalCase(cluster.system_name) || t('deviceprops.cluster_n', { id: cluster.cluster_id })}
                <span className={`${styles.id}`}>
                    cluster_id={cluster.cluster_id} rev={cluster.revision ?? '?'}{' '}
                    {cluster.is_server ? 'server' : 'client'}
                </span>
            </h4>
            {attrs.length > 0
                ? attrs.map(attr => (
                    <AttributeRow key={attr.attribute_id} attr={attr} cluster_cid={cluster.cluster_cid} commands={cluster.commands} settings={settings} />
                ))
                : (
                <p className="detail-empty">{t('deviceprops.no_attributes')}</p>
            )}
        </div>
    );
}

// ── Card sub-components ───────────────────────────────────────────────────────

function EndpointCard({ ep }) {
    const { settings } = useUser();
    const { t } = useT();
    const epRows = [
        [t('deviceprops.revision'), ep.endpoint_type_revision],
        [t('deviceprops.category'), ep.endpoint_type_category],
    ].filter(([, v]) => v != null && v !== '');
    return (
        <CollapseCard
            defaultExpanded
            title={`${t('deviceprops.endpoint_n', { id: ep.endpoint_id })}${ep.endpoint_type_name ? ` — ${ep.endpoint_type_name}` : ''}`}
        >
            {epRows.map(([key, val]) => (
                <div key={key} className={styles.row}>
                    <span className={`${styles.key}`}>{key}:</span>{' '}
                    <span className={`${styles.val}`}>{String(val)}</span>
                </div>
            ))}
            {(ep.clusters || []).length > 0
                ? (ep.clusters || []).map(cl => (
                    <ClusterSection key={`${cl.cluster_id}-${cl.is_server}`} cluster={cl} settings={settings} />
                ))
                : <p className="detail-empty">{t('deviceprops.no_clusters')}</p>
            }
        </CollapseCard>
    );
}

function DeviceCard({ node, status }) {
    const { settings } = useUser();
    const { t } = useT();
    return (
        <>
            {[
                [t('deviceprops.protocol'),     node.protocol],
                [t('deviceprops.fabric'),       (node.node_cid ? parseId(node.node_cid).fabric_id : null) ?? null],
                [t('deviceprops.device_id'),    node.node_id],
                [t('deviceprops.vendor'),       node.vendor_name],
                [t('deviceprops.vendor_id'),    node.vendor_id],
                [t('deviceprops.product'),      node.product_name],
                [t('deviceprops.product_id'),   node.product_id],
                [t('deviceprops.is_bridge'),    node.is_bridge ? t('common.yes') : t('common.no')],
                [t('deviceprops.status'),       status],
                [t('deviceprops.commissioned'), formatDate(node.date_commissioned, settings)],
                [t('deviceprops.last_seen'),    formatDate(node.last_seen, settings)],
            ].filter(([, v]) => v != null && v !== '').map(([key, val]) => (
                <div key={key} className={styles.row}>
                    <span className={`${styles.key}`}>{key}:</span>{' '}
                    <span className={`${styles.val}`}>{String(val)}</span>
                </div>
            ))}

        </>
    );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function DevicePropertiesPage({ open, node_cid, ep_filter, connected, endpoints, locations = [], onClose, send, onClusterStateChange }) {
    const { t } = useT();
    useBodyScrollLock(open);

    const [node,    setNode]    = useState(null);
    const [loading, setLoading] = useState(false);
    const [error,   setError]   = useState(null);

    useEffect(() => {
        if (!open || !node_cid || !connected) return;
        setNode(null);
        setError(null);
        setLoading(true);
        send(COMMANDS.NODE_GET_DETAILS, { node_cid })
            .then(result => {
                const freshNode = result.node;

                // Merge primary_attrs from the already-loaded endpoints list —
                // ENDPOINT_GET_ALL has already resolved these correctly.
                const cachedEndpoints = (endpoints || []).filter(ep => ep.node_cid === node_cid);
                if (cachedEndpoints.length > 0) {
                    freshNode.endpoints = freshNode.endpoints.map(ep => {
                        const cachedEp = cachedEndpoints.find(e => e.endpoint_cid === ep.endpoint_cid);
                        return cachedEp ? { ...ep, primary_attrs: cachedEp.primary_attrs } : ep;
                    });
                }

                // For bridge endpoint cards, restrict to the one endpoint tapped.
                if (ep_filter) {
                    freshNode.endpoints = freshNode.endpoints.filter(ep => ep.endpoint_cid === ep_filter);
                }

                setNode(freshNode);
            })
            .catch(e => setError(e.message))
            .finally(() => setLoading(false));
    }, [open, node_cid, ep_filter, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    // Expose patch function so App can apply CLUSTER_STATE_CHANGE updates
    function patchClusterState(data, parsed) {
        setNode(prev => prev ? applyClusterStateToNodes([prev], data, parsed)[0] : prev);
    }
    if (typeof onClusterStateChange === 'object' && onClusterStateChange !== null) {
        onClusterStateChange.current = patchClusterState;
    }

    if (!open) return null;

    const status = node ? (STATUS_LABELS[node.status] ? t(STATUS_LABELS[node.status]) : String(node.status)) : '';
    // Temporarily showing the root endpoint too so the network-diagnostics
    // clusters (53 Thread / 54 Wi-Fi / 55 Ethernet) are visible. May re-enable.
    // const userEndpoints = (node?.endpoints || []).filter(ep => ep.system_name !== 'RootNode');
    const userEndpoints = (node?.endpoints || []);

    return (
        <div className="drawer-container--fullscreen">
            <Header title={t('deviceprops.title')} onClose={onClose} />
            <main className="card-grid">
                {loading && <p className="status-loading">{t('common.loading')}</p>}
                {error   && <p className="status-error">{t('deviceprops.load_failed', { error })}</p>}

                {node && !loading && (
                    <>
                        <div className="card">
                            <DeviceCard
                                node={node}
                                status={status}
                            />
                        </div>

                        {userEndpoints.map(ep => (
                            <EndpointCard key={ep.endpoint_id} ep={ep} />
                        ))}
                    </>
                )}
            </main>
        </div>
    );
}
