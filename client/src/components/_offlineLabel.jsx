// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _offlineLabel.jsx
// ============================================================================
// The one "Offline · 2h" line. Device cards, service cards and the service
// detail page all render it, so both the wording and the typography live here:
// large + bright, identical everywhere. Losing contact with a device is the
// most important thing a card can say — it never reads as a muted footnote,
// and severity is carried by the ⚠ badge beside the name, not by this text.

import { useT } from '../context/I18nContext.jsx';
import { formatElapsedSince } from '../utils/helpers.js';

export default function OfflineLabel({ since }) {
    const { t } = useT();
    return (
        <span className="font-lg bright">
            {t('status.offline')}
            {since && <span> · {formatElapsedSince(since)}</span>}
        </span>
    );
}
