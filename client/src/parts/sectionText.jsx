// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sectionText.jsx
// ============================================================================
// Reading text laid out as titled sections, title over body — the disclaimer
// (sectionDisclaimer.jsx) and the Privacy Policy (pagePrivacy.jsx). One layout,
// so the two documents read alike.
//
// Props:
//   keys — i18n key prefixes, in order; each renders `<key>_title` over
//          `<key>_body`

import { useT } from '../context/I18nContext.jsx';

export default function TextSections({ keys }) {
    const { t } = useT();
    return keys.map(key => (
        <div key={key} className="my-md mx-0">
            <div className="font-md bright fw-semibold">{t(`${key}_title`)}</div>
            <div className="font-md dim mt-xs">{t(`${key}_body`)}</div>
        </div>
    ));
}
