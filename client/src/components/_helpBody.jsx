// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _helpBody.jsx — reusable "ⓘ" help affordance + formatted help content
// ============================================================================
// The information mechanism for the app: a small ⓘ glyph that, when tapped,
// slides up a BottomSheet (content mode) showing plain-English help. Dialogs are
// deliberately avoided — this reuses the same bottom-sheet shell as every picker.
//
// Formatting lives here (not in the i18n strings): the JSON holds flat prose,
// these components supply the structure — an optional lead paragraph, then a
// list of "term → explanation" items. That keeps translation simple and the look
// consistent everywhere help appears.
//
//   <HelpButton title={t('help.settings.title')}>
//       <HelpBody lead={t('help.settings.lead')}>
//           <HelpItem term={t('detail.when_offline')} desc={t('help.settings.offline')} />
//           …
//       </HelpBody>
//   </HelpButton>

import { useState } from 'react';
import BottomSheet from './_bottomSheet.jsx';
import { InfoIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

// One "term → explanation" row. `term` is the label as it appears on the card;
// `desc` is the plain-English meaning.
export function HelpItem({ term, desc }) {
    return (
        <div className="help-item">
            <div className="help-item-term">{term}</div>
            <div className="help-item-desc">{desc}</div>
        </div>
    );
}

// Body wrapper: optional lead paragraph, then the help items (children).
export function HelpBody({ lead, children }) {
    return (
        <div className="help-body">
            {lead && <p className="help-lead">{lead}</p>}
            {children}
        </div>
    );
}

// The ⓘ watch. Owns its own open state and renders the sheet, so a caller just
// drops it into a card header (or anywhere) with the help content as children.
// stopPropagation keeps a tap from also toggling a clickable ancestor (e.g. the
// CollapseCard header that opens/closes the card).
export default function HelpButton({ title, children }) {
    const { t } = useT();
    const [open, setOpen] = useState(false);
    return (
        <>
            <button
                className="btn btn-icon help-button"
                title={t('common.help')}
                aria-label={t('common.help')}
                onClick={e => { e.stopPropagation(); setOpen(true); }}
                onPointerDown={e => e.stopPropagation()}
            ><InfoIcon /></button>
            <BottomSheet open={open} title={title} onClose={() => setOpen(false)}>
                {children}
            </BottomSheet>
        </>
    );
}
