// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardLocation.jsx
// ============================================================================
// Root location card with inline drill-down editor.
//
// Unlike the other card components this one owns its own .card wrapper: the
// whole card face opens/closes the drawer, and a wrapper supplied by the caller
// couldn't carry that (the open state lives here).
//
// Props:
//   loc                          — root location (location_id null = new)
//   locations                    — full location list
//   onCreate(name, parentId)     — create new location
//   onUpdate(id, name)           — rename location
//   onDelete(id, force)          — delete (may return { confirm_required, nodes })
//   onMoveRequest(location_id)   — request move overlay from parent page
//   onDismiss()                  — called after new root saved or cancelled
//   defaultOpen                  — start with drawer open

import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import styles from './cardLocation.module.css';
import { CancelIcon, SaveIcon, MoveIcon, AddIcon, ChevyRightIcon, BeginningIcon, DeviceIcon } from '../utils/Icons.jsx';
import ModalConfirm from './_modalConfirm.jsx';
import SwipeRow from './_swipeRow.jsx';
import NameInput from './_nameInput.jsx';
import { useLongPress } from '../hooks/useLongPress.js';
import { cardActivate } from '../utils/helpers.js';
import { useT } from '../context/I18nContext.jsx';

// Location name span: tap drills/toggles, long-press renames (established
// pattern, replaces the old per-row Edit icon). One place so root and the
// child/grandchild rows behave identically.
//
// The name owns its own tap because useLongPress suppresses the native click on
// touch (it preventDefaults touchstart to kill the context menu), so a tap on
// the text would never reach the row. data-own-tap keeps the row's own handler
// off this span — otherwise a mouse tap would fire both and cancel out. It is
// deliberately NOT data-no-activate: the span is flex:1, so calling it a control
// would hand it every pixel of the row and leave nowhere to start a swipe.
function LocName({ name, count = 0, showArrow, arrowOpen = false, onTap, onRename, className, style }) {
    const { t } = useT();
    const longPress = useLongPress(onRename, { onTap });
    return (
        <span className={className} data-own-tap="" style={{ display: 'inline-flex', alignItems: 'center', ...style }} title={t('location.long_press_rename')} {...longPress}>
            {name}
            {count > 0 && <span className="count-badge ml-sm">{count}</span>}
            {showArrow && (
                <span className={`${styles.drillArrow}${arrowOpen ? ` ${styles.arrowOpen}` : ''}`}><ChevyRightIcon /></span>
            )}
        </span>
    );
}

// Trailing action buttons shown on every non-editing location row (root, child,
// grandchild): pick the devices assigned here, and move the location itself.
// One place so all three row levels stay identical.
function RowActions({ onDevices, onMove }) {
    const { t } = useT();
    return (
        <div className="row-actions">
            <button className="btn btn-icon" title={t('location.devices_here')} onClick={onDevices}><DeviceIcon /></button>
            <button className="btn btn-icon" title={t('location.move')} onClick={onMove}><MoveIcon /></button>
        </div>
    );
}

export default function CardLocation({
    loc, locations, subLocationCounts = {}, onCreate, onUpdate, onDelete, onMoveRequest, onDevicesRequest, onDismiss, defaultOpen = false,
}) {
    const { t } = useT();
    const isNew = !loc.location_id;

    // ── Drawer ────────────────────────────────────────────────────────────────
    const [isOpen,       setIsOpen]       = useState(defaultOpen);


    // ── Drill-down navigation ─────────────────────────────────────────────────
    const [pathIds,      setPathIds]      = useState([]);
    const [slideClass,   setSlideClass]   = useState('');
    const [newCrumbId,   setNewCrumbId]   = useState(null);
    const [expandedId,   setExpandedId]   = useState(null);
    const pendingNavRef = useRef(null);
    const breadcrumbRef = useRef(null);

    // ── Child editing ─────────────────────────────────────────────────────────
    const [editingId,    setEditingId]    = useState(null);
    const [editChildName,setEditChildName]= useState('');
    const [editSaving,   setEditSaving]   = useState(false);

    // ── Adding ────────────────────────────────────────────────────────────────
    const [addingParentId, setAddingParentId] = useState(undefined);
    const [addingName,     setAddingName]     = useState('');
    const [addingSaving,   setAddingSaving]   = useState(false);

    // ── Delete / error ────────────────────────────────────────────────────────
    const [error,         setError]        = useState(null);
    const [pendingDelete, setPendingDelete] = useState(null);

    // Scroll breadcrumb to end on drill
    useEffect(() => {
        if (breadcrumbRef.current) {
            breadcrumbRef.current.scrollLeft = breadcrumbRef.current.scrollWidth;
        }
    }, [pathIds]);

    // ── Derived ───────────────────────────────────────────────────────────────

    // Root of this card is loc.location_id (not null)
    const currentParentId = pathIds.length > 0 ? pathIds[pathIds.length - 1] : loc.location_id;

    const currentItems = locations
        .filter(l => l.parent_id === currentParentId)
        .sort((a, b) => a.name.localeCompare(b.name));

    const breadcrumbNames = pathIds.map(id => locations.find(l => l.location_id === id)?.name ?? '?');

    const hasChildren = l => locations.some(c => c.parent_id === l.location_id);

    // ── Root name editing ─────────────────────────────────────────────────────

    const [editingName, setEditingName] = useState(isNew);
    const [nameValue,   setNameValue]   = useState(loc.name || '');

    async function commitName() {
        setEditingName(false);
        const name = nameValue.trim();
        if (!name) { if (isNew) onDismiss?.(); return; }
        if (name === loc.name) return;
        try {
            if (isNew) { await onCreate(name, null); onDismiss?.(); }
            else { await onUpdate(loc.location_id, name); }
        } catch {}
    }

    // ── Drawer open/close ─────────────────────────────────────────────────────

    function toggleDrawer() {
        if (isOpen) {
            setPathIds([]);
            setEditingId(null);
            setAddingParentId(undefined);
            setError(null);
        }
        setIsOpen(prev => !prev);
    }

    // ── Drill-down navigation ─────────────────────────────────────────────────

    function drillInto(location_id, autoExpandId = null) {
        if (pendingNavRef.current) return;
        pendingNavRef.current = {
            newPath: [...pathIds, location_id],
            direction: 'in',
            newCrumbId: location_id,
            autoExpandId,
        };
        setSlideClass(styles.slideOutUp);
        setEditingId(null);
        setAddingParentId(undefined);
    }

    function navigateTo(index) {
        if (pendingNavRef.current) return;
        const newPath = index < 0 ? [] : pathIds.slice(0, index + 1);
        if (newPath.join(',') === pathIds.join(',')) return;
        pendingNavRef.current = { newPath, direction: 'out' };
        setSlideClass(styles.slideOutDown);
        setEditingId(null);
        setAddingParentId(undefined);
    }

    function handleSlideEnd(e) {
        if (e.target !== e.currentTarget) return;
        const nav = pendingNavRef.current;
        if (nav) {
            pendingNavRef.current = null;
            setPathIds(nav.newPath);
            setSlideClass(nav.direction === 'in' ? styles.slideInUp : styles.slideInDown);
            if (nav.newCrumbId) setNewCrumbId(nav.newCrumbId);
            setExpandedId(nav.autoExpandId || null);
        } else {
            setSlideClass('');
            setNewCrumbId(null);
        }
    }

    function handleItemClick(item) {
        setExpandedId(prev => prev === item.location_id ? null : item.location_id);
    }

    function handleChildClick(parentId, child) {
        drillInto(parentId, child.location_id);
    }

    // ── Child edit ────────────────────────────────────────────────────────────

    function startEdit(item) {
        setEditingId(item.location_id);
        setEditChildName(item.name);
        setAddingParentId(undefined);
    }

    function cancelEdit() { setEditingId(null); }

    async function saveEdit() {
        if (!editChildName.trim()) return;
        setEditSaving(true); setError(null);
        try {
            await onUpdate(editingId, editChildName.trim());
            setEditingId(null);
        } catch (e) {
            setError(e.message);
        } finally {
            setEditSaving(false);
        }
    }

    // ── Add child ─────────────────────────────────────────────────────────────

    function startAdding(parent_id) {
        setAddingParentId(parent_id);
        setAddingName('');
        setEditingId(null);
    }

    function cancelAdding() { setAddingParentId(undefined); setAddingName(''); }

    async function saveAdding() {
        if (!addingName.trim()) return;
        setAddingSaving(true); setError(null);
        try {
            await onCreate(addingName.trim(), addingParentId ?? null);
            setAddingParentId(undefined);
            setAddingName('');
        } catch (e) {
            setError(e.message);
        } finally {
            setAddingSaving(false);
        }
    }

    // ── Delete ────────────────────────────────────────────────────────────────

    async function handleDelete(location_id, name) {
        setError(null);
        try {
            const result = await onDelete(location_id, false); // probe
            setPendingDelete({ location_id, name, nodes: result.nodes || [] });
        } catch (e) {
            setError(e.message);
        }
    }

    async function confirmDelete() {
        const { location_id } = pendingDelete;
        setError(null);
        try {
            await onDelete(location_id, true);
            setPendingDelete(null);
            setPathIds(prev => {
                const idx = prev.indexOf(location_id);
                return idx >= 0 ? prev.slice(0, idx) : prev;
            });
        } catch (e) {
            setError(e.message);
            setPendingDelete(null);
        }
    }

    // ── Render helpers ────────────────────────────────────────────────────────


    function renderAddForm(parentId, isChild = false) {
        const isAdding = addingParentId === parentId;
        const rowClass = `${styles.row}${isChild ? ` ${styles.rowChild}` : ''}`;
        if (isAdding) {
            return (
                <div className={`${rowClass} ${styles.rowAddActive}`}>
                    <input
                        className="row-name-input"
                        style={{ flex: 1, width: 'auto' }}
                        value={addingName}
                        onChange={e => setAddingName(e.target.value)}
                        autoFocus
                        placeholder={t('location.name_placeholder')}
                        onKeyDown={e => { if (e.key === 'Enter') saveAdding(); if (e.key === 'Escape') cancelAdding(); }}
                    />
                    <div className="row-actions">
                        <button className="btn btn-icon" title={t('common.cancel')} onClick={cancelAdding} disabled={addingSaving}><CancelIcon /></button>
                        <button className="btn btn-icon" title={t('common.save')} onClick={saveAdding} disabled={addingSaving || !addingName.trim()}><SaveIcon /></button>
                    </div>
                </div>
            );
        }
        return (
            <div className={`${rowClass} ${styles.rowAdd}`} onClick={() => startAdding(parentId)}>
                <button className="btn btn-icon btn-icon--small"><AddIcon /></button>
                <span className="font-sm dim">{t('location.add_here')}</span>
            </div>
        );
    }

    // ── Render ────────────────────────────────────────────────────────────────

    const rowLive = !editingName && !isNew;

    return (
        <>
        {/* The CARD is the hit target, not the row inside it: a bare row leaves
            the card's padding ring dead, which on a one-row card is most of what
            the thumb aims at. The row keeps its own (swipe-guarded) handler and
            stops there, so a swipe-to-delete can't read as a tap. The confirm
            modal stays OUTSIDE this div — a portal still bubbles its events
            through the React tree, so inside it every backdrop click would
            collapse the card. */}
        <div className={`card${rowLive ? ' pointer' : ''}`}
             onClick={cardActivate(rowLive ? toggleDrawer : null)}>
            {/* Summary row — always visible */}
            <SwipeRow
                className="card-layout"
                disabled={isNew || editingName}
                onDelete={() => handleDelete(loc.location_id, loc.name)}
                onClick={cardActivate(rowLive ? (e) => { e.stopPropagation(); toggleDrawer(); } : null)}
            >
                <div className="card-left">
                    <div className="name font-lg">
                        {editingName
                            ? <NameInput value={nameValue} onChange={setNameValue} autoFocus
                                placeholder={t('location.new_placeholder')}
                                onCommit={commitName}
                                onCancel={() => { setNameValue(loc.name || ''); setEditingName(false); if (isNew) onDismiss?.(); }} />
                            : <LocName
                                className="flex-1"
                                name={loc.name}
                                count={subLocationCounts[loc.location_id] || 0}
                                showArrow={hasChildren(loc)}
                                arrowOpen={isOpen}
                                onTap={toggleDrawer}
                                onRename={() => { setNameValue(loc.name || ''); setEditingName(true); }}
                              />
                        }
                    </div>
                </div>
                {(loc.location_id || isNew) && (
                    <div className="card-right">
                        {editingName
                            ? <div className="row-actions">
                                <button className="btn btn-icon" title={t('common.cancel')} onMouseDown={e => e.preventDefault()} onClick={e => { e.stopPropagation(); if (isNew) { onDismiss?.(); } else { setNameValue(loc.name || ''); setEditingName(false); } }}><CancelIcon /></button>
                                <button className="btn btn-icon" title={t('common.save')} onMouseDown={e => e.preventDefault()} onClick={commitName} disabled={!nameValue.trim()}><SaveIcon /></button>
                              </div>
                            : <RowActions
                                onDevices={() => onDevicesRequest?.(loc.location_id)}
                                onMove={() => onMoveRequest?.(loc.location_id)}
                              />
                        }
                    </div>
                )}
            </SwipeRow>

            {/* Expandable editor drawer. Its contents are a world of their own
                (drill rows, breadcrumb, add form), so the drawer is where the
                card-level tap stops — nothing inside it collapses the card. */}
            <div className={`drawer--inline ${styles.editorDrawer}${isOpen ? ' open' : ''}`}
                 onClick={e => e.stopPropagation()}>
                {isOpen && (
                    <div className={styles.editorContent} style={!isNew ? { borderTop: '1px solid var(--border)' } : undefined}>
                        {error && <div className={styles.error}>{error}</div>}

                        {/* Breadcrumb — shown when drilled into sub-levels */}
                        <div
                            className={`${styles.breadcrumb}${pathIds.length > 0 ? ` ${styles.visible}` : ''}`}
                            ref={breadcrumbRef}
                        >
                            <span
                                className={`${styles.crumb}${pathIds.length === 0 ? ` ${styles.crumbActive}` : ''}`}
                                onClick={() => navigateTo(-1)}
                                style={{ fontSize: 'var(--font-size-xl)', lineHeight: 1, display: 'inline-flex', alignItems: 'center', verticalAlign: 'middle', transform: 'translateY(-1px)' }}
                            >
                                <BeginningIcon/>
                            </span>
                            {breadcrumbNames.map((name, i) => (
                                <span key={pathIds[i]} className={styles.crumbGroup}>
                                    <span className={styles.crumbSep}><ChevyRightIcon /></span>
                                    <span
                                        className={`${styles.crumb}${i === pathIds.length - 1 ? ` ${styles.crumbActive}` : ''}${pathIds[i] === newCrumbId ? ` ${styles.crumbNew}` : ''}`}
                                        onClick={() => navigateTo(i)}
                                        onAnimationEnd={() => { if (pathIds[i] === newCrumbId) setNewCrumbId(null); }}
                                    >
                                        {name}
                                    </span>
                                </span>
                            ))}
                        </div>

                        {/* Current level items with slide animation */}
                        <section
                            className={`plain-section${slideClass ? ` ${slideClass}` : ''}`}
                            onAnimationEnd={handleSlideEnd}
                        >

                            {currentItems.map(item => {
                                const children  = locations
                                    .filter(l => l.parent_id === item.location_id)
                                    .sort((a, b) => a.name.localeCompare(b.name));
                                const isExpanded = expandedId === item.location_id;

                                return (
                                    <div key={item.location_id} className={styles.node}>
                                        {/* Item row */}
                                        <SwipeRow
                                            className={`${styles.row}${editingId === item.location_id ? '' : ' pointer'}`}
                                            style={editingId === item.location_id ? { borderBottom: 'none' } : undefined}
                                            disabled={editingId === item.location_id}
                                            onDelete={() => handleDelete(item.location_id, item.name)}
                                            onClick={cardActivate(editingId === item.location_id ? null : () => handleItemClick(item))}
                                        >
                                            {editingId === item.location_id ? (
                                                <input className="row-name-input" style={{ flex: 1, width: 'auto' }} value={editChildName}
                                                    onChange={e => setEditChildName(e.target.value)} autoFocus onClick={e => e.stopPropagation()}
                                                    onKeyDown={e => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') cancelEdit(); }} />
                                            ) : (
                                                <LocName
                                                    className={styles.nameDrillable}
                                                    style={{ flex: 1 }}
                                                    name={item.name}
                                                    count={subLocationCounts[item.location_id] || 0}
                                                    showArrow={children.length > 0}
                                                    arrowOpen={isExpanded}
                                                    onTap={() => handleItemClick(item)}
                                                    onRename={() => startEdit(item)}
                                                />
                                            )}
                                            {editingId === item.location_id
                                                ? <div className="row-actions">
                                                    <button className="btn btn-icon" title={t('common.cancel')} onClick={e => { e.stopPropagation(); cancelEdit(); }}><CancelIcon /></button>
                                                    <button className="btn btn-icon" title={t('common.save')} onClick={saveEdit} disabled={editSaving || !editChildName.trim()}><SaveIcon /></button>
                                                  </div>
                                                : <RowActions
                                                    onDevices={() => onDevicesRequest?.(item.location_id)}
                                                    onMove={() => onMoveRequest?.(item.location_id)}
                                                  />
                                            }
                                        </SwipeRow>

                                        {/* Children drawer */}
                                        <div className={`${styles.childrenDrawer}${isExpanded ? ` ${styles.childrenDrawerOpen}` : ''}`}>
                                            <div>
                                                {children.map(child => (
                                                    <div key={child.location_id}>
                                                        <SwipeRow
                                                            className={`${styles.row} ${styles.rowChild}${editingId === child.location_id ? '' : ' pointer'}`}
                                                            style={editingId === child.location_id ? { borderBottom: 'none' } : undefined}
                                                            disabled={editingId === child.location_id}
                                                            onDelete={() => handleDelete(child.location_id, child.name)}
                                                            onClick={cardActivate(editingId === child.location_id ? null : () => handleChildClick(item.location_id, child))}
                                                        >
                                                            {editingId === child.location_id ? (
                                                                <input className="row-name-input" style={{ flex: 1, width: 'auto' }} value={editChildName}
                                                                    onChange={e => setEditChildName(e.target.value)} autoFocus onClick={e => e.stopPropagation()}
                                                                    onKeyDown={e => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') cancelEdit(); }} />
                                                            ) : (
                                                                <LocName
                                                                    className={styles.nameDrillable}
                                                                    style={{ flex: 1 }}
                                                                    name={child.name}
                                                                    count={subLocationCounts[child.location_id] || 0}
                                                                    showArrow={hasChildren(child)}
                                                                    onTap={() => handleChildClick(item.location_id, child)}
                                                                    onRename={() => startEdit(child)}
                                                                />
                                                            )}
                                                            {editingId === child.location_id
                                                                ? <div className="row-actions">
                                                                    <button className="btn btn-icon" title={t('common.cancel')} onClick={e => { e.stopPropagation(); cancelEdit(); }}><CancelIcon /></button>
                                                                    <button className="btn btn-icon" title={t('common.save')} onClick={saveEdit} disabled={editSaving || !editChildName.trim()}><SaveIcon /></button>
                                                                  </div>
                                                                : <RowActions
                                                                    onDevices={() => onDevicesRequest?.(child.location_id)}
                                                                    onMove={() => onMoveRequest?.(child.location_id)}
                                                                  />
                                                            }
                                                        </SwipeRow>
                                                    </div>
                                                ))}
                                                {renderAddForm(item.location_id, true)}
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}

                            {/* Add at current level */}
                            {renderAddForm(currentParentId, false)}
                        </section>
                    </div>
                )}
            </div>
        </div>

        {pendingDelete != null && createPortal(
                <ModalConfirm
                    open={true}
                    title={t('location.delete_title')}
                    body={pendingDelete.nodes.length > 0
                        ? <>
                            <p className="mb-sm">{t('location.delete_devices_warn')}</p>
                            <ul className="pl-lg mb-sm">
                                {pendingDelete.nodes.map(n => <li key={n.node_cid}>{n.display_name}</li>)}
                            </ul>
                          </>
                        : <>{t('location.delete_label')} <strong>{pendingDelete.name}</strong></>
                    }
                    confirmLabel={t('common.delete')}
                    onConfirm={confirmDelete}
                    onCancel={() => setPendingDelete(null)}
                />,
                document.body
            )}
        </>
    );
}
