// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _reasonLine.jsx
// ============================================================================
// The plain-language reason a watch or routine is impaired, as rendered on its
// card: the sentence, then the device(s) it is about on their own line.
//
// The names are SPLIT OUT of the sentence rather than interpolated into it,
// because a card that is broken almost always names its device somewhere else
// too (an auto-named routine says it in its title AND its description), and the
// same name reading three times in three phrasings looks like three problems.
// One sentence, one list, no repetition.
//
// Both cards render this identically, so it lives here — the sentence and the
// list must never drift apart into two half-answers.
//
// Props: reasonKey / reasonVars / level, straight from severity.forRecord().

import { useT } from '../context/I18nContext.jsx';

export default function ReasonLine({ reasonKey, reasonVars = {}, level = 0 }) {
    const { t } = useT();
    if (!reasonKey) return null;

    return (
        <>
            <div className="font-sm severity-text" data-severity={level}>
                {t(reasonKey, reasonVars)}
            </div>
            {reasonVars.devices && (
                <div className="font-sm severity-text" data-severity={level}>
                    {reasonVars.devices}
                </div>
            )}
        </>
    );
}
