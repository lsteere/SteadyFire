// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageHero.jsx — page title block (the "which thing" hero)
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
//   onCommit     — save (the inline Save button, or Enter)
//   onCancel     — discard (the inline Cancel button, or Esc); leaving the field
//                  keeps nothing
//   autoName     — this thing can name ITSELF: show the Auto toggle while
//                  editing, and hold the field read-only while it is on. The
//                  same control inputAutoName.jsx draws, because a service is
//                  named from its hero and a watch from a form field, and one
//                  meaning cannot have two buttons.
//   titleIcon    — a glyph naming the KIND of thing this page is about (device,
//                  group, kit). Same slot name and same shape as cardCollapse's,
//                  because "what marks this thing's name" is one question and it
//                  should not be answered by a differently-named prop per host.
//                  Inline at the start of the name, so the host gives it
//                  verticalAlign: 'middle', as the cards do.
//                  Rendered while editing too: it is a property of the thing,
//                  not of the name, and pulling it out mid-rename shifts the row
//                  under the cursor.
//   actions      — optional trailing content (e.g. a favorite star)

import NameInput from './inputName.jsx';
import { AutoNameToggle, useAutoName } from './inputAutoName.jsx';
import { fieldText } from './_inputAutoName.js';
import { CancelIcon, SaveIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

/**
 * The editing half, as its own component so it MOUNTS WITH THE EDIT SESSION.
 * useAutoName keeps one piece of state — "the user has taken this field back" —
 * and that claim belongs to a single edit. Left mounted, a field claimed and
 * then cancelled would still read as claimed the next time the name was tapped.
 */
function HeroNameEditor({ value, onChange, onCommit, onCancel, autoName }) {
    const { t } = useT();
    const { auto, toggle, change } = useAutoName(value, onChange);
    return (
        <>
            {autoName && <AutoNameToggle auto={auto} onToggle={toggle} />}
            {/* Typing takes an auto-named thing back (_inputAutoName.js). Only
                for something that CAN name itself — everything else has a plain
                name, and routing it through the hook would strip a leading "·"
                out of text the server never owned. */}
            <NameInput value={autoName ? fieldText({ auto, value }) : value}
                       onChange={autoName ? change : onChange} onCommit={onCommit} onCancel={onCancel}
                       autoFocus size="xl" />
            <div className="row-actions">
                <button className="btn btn-icon" onClick={onCancel} title={t('common.cancel')}><CancelIcon /></button>
                <button className="btn btn-icon" onClick={onCommit} title={t('common.save')}><SaveIcon /></button>
            </div>
        </>
    );
}

export default function PageHero({ label, editable = false, editing = false, value, onChange, onStartEdit, onCommit, onCancel, autoName = false, titleIcon, actions }) {
    if (editing) {
        return (
            <div className="page-hero">
                {titleIcon}
                <HeroNameEditor
                    value={value} onChange={onChange} onCommit={onCommit} onCancel={onCancel}
                    autoName={autoName}
                />
            </div>
        );
    }
    // The cards' layout (.card-flow-text, index.css): the trailing content
    // FLOATS in the top-right corner, so a long name wraps beside it and then
    // runs full width underneath, and never moves it. It comes first because a
    // float only affects what follows it.
    return (
        <div className="page-hero">
            <div className="card-flow-text clearfix">
                {actions && <div className="row-actions card-flow-actions">{actions}</div>}
                <h2
                    className="name font-xl"
                    {...(editable ? { onClick: onStartEdit, style: { cursor: 'pointer' } } : {})}
                >{titleIcon}<span>{label}</span></h2>
            </div>
        </div>
    );
}
