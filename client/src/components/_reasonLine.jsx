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
// The LEVEL rides on the ⚠ mark in front of the sentence, not on the sentence
// itself. Tinting the whole line made a level-1 reason ("no routine attached")
// render in the level-1 grey, which reads as de-emphasised — the opposite of
// what a problem should look like. Colour on one small mark also pairs the
// level with a SHAPE, so it survives being read by someone who cannot separate
// the colours.
//
// ★★ THIS COMPONENT TAKES NO LEVEL, deliberately. The mark's colour comes from
// --severity-color, inherited from the card this line sits in, and the card is
// the element that owns the level.
//
// It used to take a `level` prop and stamp its own data-severity. That made the
// mark a SECOND OPINION: the card resolved severity from (record, devices,
// routines) while the card body resolved it again from whatever it happened to
// have in scope — and CardRoutine passed no `devices` at all. The two agreed
// only by luck, and stopped agreeing the moment a record's importance began to
// be inherited from the devices it touches: the border went red and the ⚠ beside
// it stayed amber, on routines only, because the watch card passed its devices
// and the routine card did not.
//
// A mark that describes a card cannot be allowed to disagree with that card, so
// it no longer computes anything. Weight for level 3 comes from a descendant
// rule on the owning card (see index.css) for the same reason.
//
// Some reasons cannot be repaired where they are read — a schedule that names
// sunrise is built correctly and is waiting on a server-wide setting. For those,
// and ONLY those, the sentence becomes a link to the setting that fixes it
// (shared/Broken.js REASON_FIX says which). Navigation comes from useNav rather
// than a prop so this stays a leaf: every card that renders a reason would
// otherwise have to drill a handler it never uses.
//
// Props: reasonKey / reasonVars, straight from severity.forRecord().

import { IssueIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';
import { useNav } from '../context/NavContext.js';
import { REASON_FIX } from '../../../shared/Broken.js';

export default function ReasonLine({ reasonKey, reasonVars = {} }) {
    const { t } = useT();
    const nav = useNav();
    if (!reasonKey) return null;

    const fixSection = REASON_FIX[reasonKey];
    const openFix    = fixSection && nav?.onServerConfigSection
        ? () => nav.onServerConfigSection(fixSection)
        : null;
    const sentence   = t(reasonKey, reasonVars);

    return (
        <>
            <div className="font-sm severity-text">
                {/* Inline, NOT a flex row: this line sits under the card's
                    floated corner actions, and only inline content wraps around
                    a float (see _card.jsx) — a row here would be a box and would
                    sit beside them instead. */}
                <IssueIcon size={ICON_SIZE_SM} className="severity-mark" />
                {openFix
                    ? <button type="button" className="link-inline" onClick={openFix}>{sentence}</button>
                    : sentence}
            </div>
            {reasonVars.devices && (
                <div className="font-sm severity-text">
                    {reasonVars.devices}
                </div>
            )}
        </>
    );
}
