// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// statusPip.jsx — the status disc every Monitor surface draws
// ============================================================================
// One disc per state, drawn by the subsystem/protocol icons (in an icon's
// corner) and by the System card's resource lines (on its own, `standalone`).
// One part so the two can never drift into two pictures of the same state.
//
//   <StatusPip state="up" />                              — on an icon's corner
//   <StatusPip state="down" standalone label="Too hot" /> — alone, in a line
//   <StatusPip state="degraded" className="status-pip--secondary" /> — the other corner
// ============================================================================

// Fixed, theme-independent palette + redundant glyph per state, from the shared
// --status-* tokens in index.css (same hues as the Thread badge). Colors are the
// owner's locked scheme: Sage green=Up, Red=Down, Amber=Degraded, Dark gray=Not
// configured. The ✓/✕ glyphs carry Up/Down redundantly so the green pip never
// depends on hue (owner is red/green color impaired). `ink` is the glyph color
// drawn on the colored pip.
export const PIP_STATES = {
    up:             { color: 'var(--status-up)',       ink: 'var(--status-ink-dark)', glyph: '✓' },
    down:           { color: 'var(--status-down)',     ink: 'var(--text-on-accent)',  glyph: '✕' },
    degraded:       { color: 'var(--status-degraded)', ink: 'var(--status-ink-dark)', glyph: '!' },
    not_configured: { color: 'var(--status-off)',      ink: 'var(--status-ink-mut)',  glyph: '–' },
};

/**
 * @param {object}  props
 * @param {string}  props.state       - a PIP_STATES key
 * @param {boolean} [props.standalone] - drawn in the flow, not on an icon's corner
 * @param {string}  [props.label]      - what the state means here; standalone only
 *                                      (on an icon, the icon carries the label)
 * @param {string}  [props.className]  - added to .status-pip: the corner, the ring
 */
export default function StatusPip({ state, standalone = false, label = undefined, className = '' }) {
    const s = PIP_STATES[state] ?? PIP_STATES.not_configured;
    // Geometry lives in .status-pip (shared with the Thread repeater badge);
    // only the per-state colors are set here. On an icon the ring defaults to
    // the page background, so the pip reads as a cutout over it; standalone it
    // sits in the flow and its ring takes the card it is on.
    const Style_ = standalone
        ? { '--pip-bg': s.color, color: s.ink, position: 'static', '--pip-ring': 'var(--card-bg, var(--surface))' }
        : { '--pip-bg': s.color, color: s.ink };
    const classes = className ? `status-pip ${className}` : 'status-pip';
    return standalone
        ? <span className={classes} role="img" title={label} aria-label={label} style={Style_}>{s.glyph}</span>
        : <span className={classes} aria-hidden="true" style={Style_}>{s.glyph}</span>;
}
