// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _pageHero.jsx — page title block (the "which thing" hero)
// ============================================================================
// The page Header now names the *type* of page ("Service", "Device", …); the
// specific thing's name lives here, at the top of the body. Optional inline
// rename reuses NameInput. Callers own the edit state + rename logic; this
// component owns the layout and the edit affordance (single tap to start).
//
// Props:
//   label        — display name (string or node) when not editing
//   editable     — enable tap-to-edit + save/cancel controls
//   editing      — whether the inline input is shown
//   value        — controlled input value while editing
//   onChange     — input change handler
//   onStartEdit  — begin editing (single tap)
//   onCommit     — save
//   onCancel     — discard
//   showEditControls — show the inline ✓ / Cancel buttons while editing (Enter and
//                      Esc do the same; leaving the field keeps nothing)
//                      (default true; false when naming is part of creation and
//                      the value is committed elsewhere, e.g. live-bound)
//   autoName     — this thing can name ITSELF: show the Auto toggle while
//                  editing, and hold the field read-only while it is on. The
//                  same control _autoNameFields.jsx draws, because a service is
//                  named from its hero and a watch from a form field, and one
//                  meaning cannot have two buttons.
//   titleIcon    — a glyph naming the KIND of thing this page is about (device,
//                  group, kit). Same slot name and same shape as collapseCard's,
//                  because "what marks this thing's name" is one question and it
//                  should not be answered by a differently-named prop per host.
//                  Rendered while editing too: it is a property of the thing,
//                  not of the name, and pulling it out mid-rename shifts the row
//                  under the cursor.
//   actions      — optional trailing content (e.g. a favorite star)

import NameInput from './nameInput.jsx';
import { AutoNameToggle, useAutoName } from './autoNameFields.jsx';
import { fieldText } from './_autoNameFields.js';
import { CancelIcon, CheckIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

/**
 * The editing half, as its own component so it MOUNTS WITH THE EDIT SESSION.
 * useAutoName keeps one piece of state — "the user has taken this field back" —
 * and that claim belongs to a single edit. Left mounted, a field claimed and
 * then cancelled would still read as claimed the next time the name was tapped.
 */
function HeroNameEditor({ value, onChange, onCommit, onCancel, showEditControls, autoName }) {
    const { t } = useT();
    const { auto, toggle, change } = useAutoName(value, onChange);
    return (
        <>
            {autoName && <AutoNameToggle auto={auto} onToggle={toggle} />}
            {/* Typing takes an auto-named thing back (_autoNameFields.js). Only
                for something that CAN name itself — everything else has a plain
                name, and routing it through the hook would strip a leading "·"
                out of text the server never owned. */}
            <NameInput value={autoName ? fieldText({ auto, value }) : value}
                       onChange={autoName ? change : onChange} onCommit={onCommit} onCancel={onCancel}
                       autoFocus size="xl" />
            {showEditControls && (
                <div className="row-actions">
                    <button className="btn btn-icon" onClick={onCancel} title={t('common.cancel')}><CancelIcon /></button>
                    <button className="btn btn-icon" onClick={onCommit} title={t('common.done')}><CheckIcon /></button>
                </div>
            )}
        </>
    );
}

export default function PageHero({ label, editable = false, editing = false, value, onChange, onStartEdit, onCommit, onCancel, showEditControls = true, autoName = false, titleIcon, actions }) {
    return (
        <div className="page-hero">
            {titleIcon}
            {editing ? (
                <HeroNameEditor
                    value={value} onChange={onChange} onCommit={onCommit} onCancel={onCancel}
                    showEditControls={showEditControls} autoName={autoName}
                />
            ) : (
                <h2
                    className="page-hero-name font-xl"
                    {...(editable ? { onClick: onStartEdit, style: { cursor: 'pointer' } } : {})}
                >{label}</h2>
            )}
            {!editing && actions}
        </div>
    );
}
