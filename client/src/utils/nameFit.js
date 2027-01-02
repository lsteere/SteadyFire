// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// nameFit.js — how a name fits the room it is drawn in, by the person's choice
// ============================================================================
// Three places draw names often too long for their room, and each is its own
// setting on My Settings (user, 2026-12-17): the mode bar, the favourite
// routines and the Organizer's Month view. One table, so the settings page,
// the tile bar (parts/barTile.jsx) and the calendar (parts/sectionReminders.jsx)
// cannot disagree about a choice or a default.
//
// It is how many LINES a name may take (user, 2027-01-02):
//
//   truncate  "1 line"
//   lines_N   "N lines": wrapped, and cut after the Nth
//   wrap      "No limit": the whole name, on as many lines as it needs
//   hide      no name — tiles only, where the icon says which one it is. A
//             calendar bar has no icon, so the calendar never offers it
//             (user, 2026-12-17).
//
// Cut short, a name ends in "…" on a tile, and at the bar's edge on the
// calendar, whose bars have no room for the dots (2026-12-22).
//
// `truncate` and `wrap` keep the names they were first stored under.
// ⚠ Absent reads as the setting's default: new accounts are not stamped.
// ============================================================================

export const NAME_FIT = Object.freeze({ WRAP: 'wrap', TRUNCATE: 'truncate', HIDE: 'hide' });

// The choices between one line and no limit: value → lines.
const _LINES = Object.freeze({ lines_2: 2, lines_3: 3, lines_4: 4 });
// What every place offers, in the order the picker lists them.
const _LINE_CHOICES = Object.freeze([NAME_FIT.TRUNCATE, ...Object.keys(_LINES), NAME_FIT.WRAP]);

// My Settings' rows, in order. `choices` is what each place offers.
export const NAME_FIT_SETTINGS = Object.freeze([
    { key: 'mode_names',     label: 'settings.mode_names',
      choices: [..._LINE_CHOICES, NAME_FIT.HIDE], fallback: NAME_FIT.WRAP },
    { key: 'routine_names',  label: 'settings.routine_names',
      choices: [..._LINE_CHOICES, NAME_FIT.HIDE], fallback: NAME_FIT.WRAP },
    // Truncate by default: the closest to how the Month view always drew a
    // name, cut at the bar's end.
    { key: 'calendar_names', label: 'settings.calendar_names',
      choices: _LINE_CHOICES,                     fallback: NAME_FIT.TRUNCATE },
]);

/**
 * The choice in force for one setting: the person's own while it is one that
 * place offers, otherwise the default.
 */
export function nameFit(settings, key) {
    const S_    = NAME_FIT_SETTINGS.find(Row => Row.key === key);
    const value = settings?.[key];
    return S_.choices.includes(value) ? value : S_.fallback;
}

/**
 * What the element holding the names wears so the CSS can fit them:
 * [data-names], and --name-lines for a choice of several lines.
 */
export function nameFitProps(fit) {
    return { 'data-names': fit, style: _LINES[fit] ? { '--name-lines': _LINES[fit] } : undefined };
}

/** A choice in words: "1 line", "3 lines", "No limit", "Hide". */
export function nameFitText(fit, t) {
    return _LINES[fit] ? t('settings.names_lines', { n: _LINES[fit] }) : t(`settings.names_${fit}`);
}
