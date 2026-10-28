// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// normalize-icons.mjs
// ============================================================================
// One canonical form for every line icon. Rewrites each .svg under
// client/images/icons/ — BOTH system/ and user/ — to:
//
//     <svg xmlns="…" viewBox="0 0 24 24"><path d="…"/>…</svg>
//
//     <svg … viewBox="0 0 24 24" fill="none" stroke="currentColor"
//          stroke-width="2" stroke-linecap="round" stroke-linejoin="round">…
//
// i.e. no width/height, no inline color style, no editor metadata, and no
// per-element fill/stroke/stroke-width. The stroke defaults live on the ROOT
// <svg> so the file renders correctly on its own (a standalone viewer would
// otherwise fill the open paths solid black). <Glyph> discards that root and
// supplies its own overridable attrs, so currentColor theming, the app's
// stroke width, and prop overrides (e.g. the filled heart) still win.
//
// Run this whenever a new icon is dropped in, so the files cannot drift out of
// the standard. It is idempotent: a clean file rewrites to itself.
//
// ⚠ NEITHER DIRECTORY RENDERS THE ROOT <svg>, so normalizing is about keeping
// ONE form on disk — it cannot change a pixel in the app:
//   • system/ — inline via <Glyph>, which DISCARDS the root and supplies its
//     own paint.
//   • user/   — mode icons resolved to a URL and used as a CSS MASK
//     (.tile-btn-icon in index.css). A mask reads ALPHA ONLY: paint comes from
//     the element's background-color: currentColor, and `center / contain`
//     against a fixed --icon-size makes the file's own width/height irrelevant.
//     So a source colour, fill, stroke or intrinsic size cannot reach the
//     screen — the CSS comment there says as much.
// The canonical root exists so a file looks right opened on its own, and so
// the two sets read alike. user/ went unnormalized until 2026-08-10 and had
// accumulated three redistributor exports carrying a hardcoded `style="color:
// …"`, 64×64 sizing and aria/role cruft. That is dead weight and drift, NOT a
// rendering bug — do not "fix" a visual complaint by reaching for this script.
//
// Two kinds of files are deliberately SKIPPED (and reported), never mangled:
//   • multicolor assets (logos: gradients / hardcoded hex|rgb fills / <style>) —
//     these belong on the <img> path, not <Glyph>.
//   • anything whose source viewBox is not "0 0 24 24" — flagged for a manual
//     24×24 re-export rather than silently cropped.
//
//   usage: node scripts/normalize-icons.mjs [--dry-run]
// ============================================================================

import { readdirSync, readFileSync, writeFileSync } from 'fs';
import { fileURLToPath }                            from 'url';
import path, { dirname }                            from 'path';

const _ICONS   = path.join(dirname(fileURLToPath(import.meta.url)), '../client/images/icons');
const _SETS    = ['system', 'user'];
const _DRY_RUN = process.argv.includes('--dry-run');

// A file is multicolor (a logo) if it carries gradients, a <style> block, or a
// hardcoded color fill. Those are out of scope — left untouched for <img>.
function _isMulticolor(svg) {
    return /<(?:linear|radial)Gradient|<style\b|stop-color|fill="(?:#|rgb)/i.test(svg);
}

// Some sources embed a required license/credit in a comment or <metadata>/
// <title>/<desc>. normalizeInner() would strip those, so detect and SKIP such
// files (leave them untouched) — credit them by hand in THIRD_PARTY_LICENSES.md
// rather than silently destroying an attribution we're obligated to keep.
function _hasAttribution(svg) {
    const meta = svg.match(/<!--[\s\S]*?-->|<metadata[\s\S]*?<\/metadata>|<title[\s\S]*?<\/title>|<desc[\s\S]*?<\/desc>/gi) || [];
    return meta.some(m => /copyright|\(c\)|licen[sc]e|author|attribution|creativecommons|cc-by|\bdc:/i.test(m));
}

// Attributes <Glyph> owns (or that are pure editor cruft). Stripped from every
// inner element so the root <svg>'s attributes — and caller props — take over.
// Geometry attrs (d, cx, cy, r, x, y, x1, y1, x2, y2, width, height, points,
// rx, ry, transform, fill-rule, clip-rule) are intentionally NOT listed and are
// preserved — note x/y are <rect>/<text>/<use> coordinates, never strip them.
const _STRIP = /\s(?:fill|stroke|stroke-width|stroke-linecap|stroke-linejoin|stroke-miterlimit|stroke-opacity|fill-opacity|opacity|style|class|id|aria-hidden|role)="[^"]*"/g;

// Two monochrome families, each with a self-contained canonical root. The paint
// lives on the root so the file renders correctly standalone; <Glyph> discards
// the root and supplies its own (overridable) paint, so theming still wins.
//   • stroke (Lucide line glyphs) — the default for the system UI set.
//   • fill   (solid glyphs, e.g. the Carbon home) — rendered inline via
//     <Glyph d={…} fill="currentColor" stroke="none" />, the same explicit
//     override pattern as FavoriteFilledIcon.
const _ROOT_STROKE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
const _ROOT_FILL   = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">';

// A file is a stroke glyph if its source paints with a real stroke; otherwise
// it is a fill glyph. Read from the file's own attributes — not guessed.
function _rootFor(src) {
    return /stroke="(?!none)[^"]+"/i.test(src) ? _ROOT_STROKE : _ROOT_FILL;
}

// Pull the inner markup, drop comments + editor metadata (Inkscape/Adobe leave
// <defs>, <metadata>, <sodipodi:*>, <inkscape:*>), strip owned/cruft attrs,
// unwrap now-pointless <g> wrappers, collapse space.
function _normalizeInner(svg) {
    let inner = svg
        .replace(/^[\s\S]*?<svg[^>]*>/, '')
        .replace(/<\/svg>\s*$/, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<defs\b[^>]*\/>/gi, '')
        .replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, '')
        .replace(/<metadata\b[^>]*>[\s\S]*?<\/metadata>/gi, '')
        .replace(/<(?:sodipodi|inkscape):[\w-]+\b[^>]*\/>/gi, '')
        .replace(/<(?:sodipodi|inkscape):([\w-]+)\b[^>]*>[\s\S]*?<\/(?:sodipodi|inkscape):\1>/gi, '')
        .replace(/\s(?:sodipodi|inkscape):[\w-]+="[^"]*"/gi, '')
        .replace(_STRIP, '')
        .replace(/\s+/g, ' ')
        .replace(/>\s+</g, '><')
        .trim();
    // Unwrap attribute-less <g> — purely structural once its attrs are stripped.
    // Pair-wise so a <g transform="…"> (preserved geometry) keeps its closer;
    // loop because unwrapping can expose another bare wrapper.
    for (let prev; prev !== inner; ) {
        prev  = inner;
        inner = inner.replace(/<g ?>([\s\S]*?)<\/g>/g, '$1');
    }
    return inner;
}

let changed = 0, skipped = 0, clean = 0;

// Both sets are reported under their directory: the two can hold the same
// filename, so a bare name would not say which file was rewritten.
for (const set of _SETS) {
    const dir = path.join(_ICONS, set);

    for (const name of readdirSync(dir).filter(f => f.endsWith('.svg')).sort()) {
        const file = path.join(dir, name);
        const id   = `${set}/${name}`;
        const src  = readFileSync(file, 'utf8');

        if (_hasAttribution(src)) { console.log(`  SKIP  ${id}  (embedded license/credit — preserve & attribute by hand)`); skipped++; continue; }
        if (_isMulticolor(src))   { console.log(`  skip  ${id}  (multicolor — keep as <img>)`); skipped++; continue; }

        const vb = (src.match(/viewBox="([^"]*)"/) || [])[1];
        if (vb !== '0 0 24 24') { console.log(`  SKIP  ${id}  (viewBox "${vb ?? 'none'}" — re-export at 24×24)`); skipped++; continue; }

        const out = `${_rootFor(src)}${_normalizeInner(src)}</svg>\n`;

        if (out === src) { clean++; continue; }
        console.log(`  ${_DRY_RUN ? 'would fix' : 'fixed'}  ${id}`);
        if (!_DRY_RUN) writeFileSync(file, out);
        changed++;
    }
}

console.log(`\n${_DRY_RUN ? '[dry-run] ' : ''}${changed} ${_DRY_RUN ? 'to fix' : 'fixed'}, ${clean} already clean, ${skipped} skipped.`);
