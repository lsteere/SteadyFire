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
//          `<key>_body`. A blank line in a body starts a new paragraph (the
//          helper section's points), so no body needs markup of its own.

import { useT } from '../context/I18nContext.jsx';

export default function TextSections({ keys }) {
    const { t } = useT();
    return keys.map(key => (
        <div key={key} className="my-md mx-0">
            <div className="font-md bright fw-semibold">{t(`${key}_title`)}</div>
            {t(`${key}_body`).split('\n\n').map((para, i) => (
                <div key={i} className="font-md dim mt-xs">{para}</div>
            ))}
        </div>
    ));
}
