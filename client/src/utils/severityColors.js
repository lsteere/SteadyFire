// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// severityColors.js — developer colour tuner for the severity ramp
// ============================================================================
// ★ THIS IS NOT A SETTING. The four severity colours ship for everybody, the
// same way a font size or a corner radius does, and index.css is their source
// of truth. Putting them in the database would create a second registry of
// design tokens competing with the one index.css already is, and the two would
// drift the first time either was edited alone.
//
// What this module provides is a way to TRY a colour without a rebuild: it
// writes an inline custom property onto :root, which beats the stylesheet, and
// remembers the trial in localStorage so it survives a reload while you live
// with it. When a choice sticks, `cssText()` emits the lines to paste back into
// index.css and the trial is cleared. Nothing here reaches the server, so
// nothing here can make one person's install look different from another's for
// longer than they meant it to.
//
// Level 0 is deliberately absent from EDITABLE_LEVELS. "Ignore" means "nothing
// to see here, use the app's own colours" — a colour for it would contradict
// the setting it is named after.
// ============================================================================

const _STORAGE_KEY = 'severity_colors';

/** The levels a colour can be chosen for. 0 is "no colour" by definition. */
export const EDITABLE_LEVELS = [1, 2, 3];

const _root = () => document.documentElement;

/**
 * The palette entries the picker offers, read from --severity-swatches in
 * index.css so the CSS stays the single definition.
 *
 * Custom properties cannot be enumerated portably (Safari does not expose them
 * on the computed style object), so the list is published as one comma-joined
 * property rather than discovered by scanning for a --palette-* prefix.
 *
 * @returns {string[]} palette suffixes, e.g. ['sage', 'amber-vivid', …]
 */
export function readSwatches() {
    const raw = getComputedStyle(_root()).getPropertyValue('--severity-swatches');
    return raw.split(',').map(s => s.trim()).filter(Boolean);
}

/**
 * Resolve a swatch name to the colour it actually paints, so the picker can
 * render a real sample and match the current selection by value.
 *
 * @param {string} name - a palette suffix from readSwatches()
 * @returns {string} computed colour, e.g. 'rgba(156, 175, 136, 1)'
 */
export function resolveSwatch(name) {
    return getComputedStyle(_root()).getPropertyValue(`--palette-${name}`).trim();
}

/**
 * Which swatch currently paints a level — whether it came from index.css or
 * from a local trial. Matching by resolved COLOUR rather than by remembering
 * what we wrote is what lets the picker open with the shipped value already
 * selected, before anything has been overridden.
 *
 * @param {number} level - a severity level
 * @returns {string|null} swatch name, or null if the level is off-palette
 */
export function currentSwatch(level) {
    const now = getComputedStyle(_root()).getPropertyValue(`--severity-${level}-pip`).trim();
    return readSwatches().find(name => resolveSwatch(name) === now) ?? null;
}

/** Read the stored trial. Malformed storage is treated as no trial at all. */
export function readOverrides() {
    try {
        const parsed = JSON.parse(localStorage.getItem(_STORAGE_KEY) || '{}');
        return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch {
        return {};
    }
}

function _write(overrides) {
    try {
        if (Object.keys(overrides).length) localStorage.setItem(_STORAGE_KEY, JSON.stringify(overrides));
        else                               localStorage.removeItem(_STORAGE_KEY);
    } catch {
        // Private-browsing quota failure — the live override below still applies
        // for this session, which is the part that matters while tuning.
    }
}

/**
 * Paint a level, or clear it back to whatever index.css says.
 *
 * Clearing REMOVES the inline property rather than writing the shipped value
 * back, so the stylesheet stays authoritative and a later edit to index.css
 * takes effect without anyone having to clear a stale trial first.
 *
 * @param {number} level - a severity level
 * @param {string|null} name - a swatch name, or null to revert to shipped
 */
export function setLevelColor(level, name) {
    const overrides = readOverrides();
    if (name) {
        _root().style.setProperty(`--severity-${level}-pip`, `var(--palette-${name})`);
        overrides[level] = name;
    } else {
        _root().style.removeProperty(`--severity-${level}-pip`);
        delete overrides[level];
    }
    _write(overrides);
}

/** Drop every trial and fall back to the shipped ramp. */
export function clearOverrides() {
    for (const level of EDITABLE_LEVELS) _root().style.removeProperty(`--severity-${level}-pip`);
    _write({});
}

/**
 * Re-apply the stored trial. Called once at boot so a trial colours the WHOLE
 * app — the point is to walk the Devices grid and see the edges, not to preview
 * them on the settings page that set them.
 */
export function applyStoredOverrides() {
    for (const [level, name] of Object.entries(readOverrides())) {
        if (name) _root().style.setProperty(`--severity-${level}-pip`, `var(--palette-${name})`);
    }
}

/**
 * The lines to paste into the severity token block in index.css — the step that
 * turns a trial into what everybody gets.
 *
 * @returns {string} CSS declarations, indented to match index.css
 */
export function cssText() {
    return EDITABLE_LEVELS
        .map(level => {
            const name = currentSwatch(level);
            const value = name ? `var(--palette-${name})`
                               : getComputedStyle(_root()).getPropertyValue(`--severity-${level}-pip`).trim();
            return `    --severity-${level}-pip:    ${value};`;
        })
        .join('\n');
}
