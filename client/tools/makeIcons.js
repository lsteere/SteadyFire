// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// makeIcons.js — every app-icon PNG, made from the one flame
// ============================================================================
// client/public/icons/flame.svg is the ONLY drawing of the icon. The header
// shows it bare and the browser tab uses it as the favicon. Everything else is a
// PNG made here, by setting the flame on a tile and rendering it with Inkscape.
//
// An SVG loaded as an <img> or an icon cannot pull in another file, so a tiled
// SVG would have to carry its own copy of the flame. Making the tiles here, in
// a temporary file, keeps one copy.
//
// The PNGs are committed, so builds and installs never need Inkscape. To change
// the icon, edit flame.svg (or a tile below) and run, from the repo root:
//
//     node client/tools/makeIcons.js
//
// Needs `inkscape` on PATH (the Pi has it).
// ============================================================================

import fs            from 'node:fs';
import os            from 'node:os';
import path          from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ICONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/icons');
const FLAME_SVG = path.join(ICONS_DIR, 'flame.svg');

// The flame is drawn in a 200 x 300 box (flame.svg's viewBox). Each tile places
// it on a 512 canvas: translate(x y) scale(s).
const BACKGROUND = `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1d3049"/>
      <stop offset="1" stop-color="#0f1722"/>
    </linearGradient>`;

const _Tiles = {
    // Rounded navy tile; the flame fills about 90% of the height.
    rounded: {
        background: '<rect width="512" height="512" rx="112" fill="url(#bg)"/>',
        transform:  'translate(103 26) scale(1.53)',
    },
    // Full-bleed navy for Android's maskable icon and Apple's touch icon. The
    // flame is kept inside the maskable safe zone (a circle of 80% diameter)
    // so no crop shape cuts it.
    maskable: {
        background: '<rect width="512" height="512" fill="url(#bg)"/>',
        transform:  'translate(120 52) scale(1.36)',
    },
    // No background: the flame on transparent, square, for the PNG favicon.
    bare: {
        background: '',
        transform:  'translate(96 16) scale(1.6)',
    },
};

const _Outputs = [
    { tile: 'rounded',  size: 192, file: 'icon-192.png' },
    { tile: 'rounded',  size: 512, file: 'icon-512.png' },
    { tile: 'maskable', size: 512, file: 'icon-maskable-512.png' },
    { tile: 'maskable', size: 180, file: 'apple-touch-icon-180.png' },
    { tile: 'bare',     size: 32,  file: 'favicon-32.png' },
];

// The flame's drawing: everything inside its <svg> element.
function _flameContent() {
    const svg   = fs.readFileSync(FLAME_SVG, 'utf8');
    const match = svg.match(/<svg[^>]*>([\s\S]*)<\/svg>/);
    if (!match) throw new Error(`No <svg> element in ${FLAME_SVG}`);
    return match[1];
}

function _tileSvg(Tile_, flame) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>${BACKGROUND}</defs>
  ${Tile_.background}
  <g transform="${Tile_.transform}">${flame}</g>
</svg>
`;
}

function makeIcons() {
    const flame = _flameContent();
    const tmp   = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-'));
    try {
        for (const Output_ of _Outputs) {
            const source = path.join(tmp, `${Output_.tile}.svg`);
            if (!fs.existsSync(source)) fs.writeFileSync(source, _tileSvg(_Tiles[Output_.tile], flame));
            const target = path.join(ICONS_DIR, Output_.file);
            execFileSync('inkscape', [source, '--export-type=png', `--export-width=${Output_.size}`,
                `--export-filename=${target}`], { stdio: ['ignore', 'ignore', 'pipe'] });
            console.log(`${Output_.file}  ${Output_.size}px  (${Output_.tile})`);
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

makeIcons();
