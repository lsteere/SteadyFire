// ============================================================================
// _pageHero.jsx — page title block (the "which thing" hero)
// ============================================================================
// The page Header now names the *type* of page ("Service", "Device", …); the
// specific thing's name lives here, at the top of the body. Optional inline
// rename reuses NameInput. Callers own the edit state + rename logic; this
// component owns the layout and the edit affordance (long-press to start).
//
// Props:
//   label        — display name (string or node) when not editing
//   editable     — enable long-press-to-edit + save/cancel controls
//   editing      — whether the inline input is shown
//   value        — controlled input value while editing
//   onChange     — input change handler
//   onStartEdit  — begin editing (long-press)
//   onCommit     — save
//   onCancel     — discard
//   showEditControls — show the inline Save/Cancel buttons while editing
//                      (default true; false when naming is part of creation and
//                      the value is committed elsewhere, e.g. live-bound)
//   actions      — optional trailing content (e.g. a favorite star)

import NameInput from './_nameInput.jsx';
import { useLongPress } from '../hooks/useLongPress.js';
import { CancelIcon, SaveIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function PageHero({ label, editable = false, editing = false, value, onChange, onStartEdit, onCommit, onCancel, showEditControls = true, actions }) {
    const { t } = useT();
    const longPress = useLongPress(onStartEdit || (() => {}));
    return (
        <div className="page-hero">
            {editing ? (
                <>
                    <NameInput value={value} onChange={onChange} onCommit={onCommit} onCancel={onCancel} autoFocus size="xl" />
                    {showEditControls && (<>
                        <button className="btn btn-icon" onClick={onCancel} title={t('common.cancel')}><CancelIcon /></button>
                        <button className="btn btn-icon" onClick={onCommit} title={t('common.save')}><SaveIcon /></button>
                    </>)}
                </>
            ) : (
                <h2
                    className="page-hero-name font-xl"
                    {...(editable ? longPress : {})}
                    style={{ userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }}
                >{label}</h2>
            )}
            {!editing && actions}
        </div>
    );
}
