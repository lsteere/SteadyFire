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
// what a problem should look like. Color on one small mark also pairs the
// level with a SHAPE, so it survives being read by someone who cannot separate
// the colors.
//
// ★★ THIS COMPONENT TAKES NO LEVEL, deliberately. The mark's color comes from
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
// ★★ THIS LINE IS NEVER A LINK, and that is a decision rather than an omission.
// A reason whose repair lives elsewhere (a schedule waiting on the home
// location) briefly rendered its sentence as a button to that setting. Two
// things were wrong with it: the whole CARD is already clickable, so the click
// bubbled and pushed two pages at once — the setting AND the record's editor —
// and even fixed, a link buried in the middle of a tappable card gives the user
// two targets with no way to tell them apart.
//
// So the sentence NAMES where to go instead of going there: "Home location not
// set in System Settings" is a complete instruction. The System Monitor's Broken
// list is where such a row is actually clickable, and it shows this same
// sentence — one key, so the two can never word it differently.
//
// ★ GONE TARGETS ARE ONE CLAUSE PER WAY THEY WENT — "A kit this routine uses
// was deleted and a device it uses is missing:" — from `reasonParts`. Each
// clause names its own noun and goes plural on its own count; the names under
// it follow the clauses in order. A clause after the first is lowercased at its
// first letter, which is right for every language the app ships.
//
// Props: reasonKey / reasonVars / reasonParts, straight from severity.forRecord().

import { IssueIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function ReasonLine({ reasonKey, reasonVars = {}, reasonParts = null }) {
    const { t } = useT();
    if (!reasonKey) return null;

    const sentence = reasonParts?.length
        ? reasonParts.map((Part_, i) => {
            const clause = t(Part_.key, { thing: t(Part_.thingKey, { count: Part_.count }), count: Part_.count });
            return i === 0 ? clause : clause.charAt(0).toLowerCase() + clause.slice(1);
        }).join(` ${t('common.and')} `) + ':'
        : t(reasonKey, reasonVars);

    return (
        <>
            <div className="font-sm severity-text">
                {/* Inline, NOT a flex row: this line sits under the card's
                    floated corner actions, and only inline content wraps around
                    a float (see _card.jsx) — a row here would be a box and would
                    sit beside them instead. */}
                <IssueIcon size={ICON_SIZE_SM} className="severity-mark" />
                {sentence}
            </div>
            {reasonVars.devices && (
                <div className="font-sm severity-text">
                    {reasonVars.devices}
                </div>
            )}
        </>
    );
}
