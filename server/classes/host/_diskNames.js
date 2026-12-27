// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _diskNames.js — the name a backup disk is given
// ============================================================================
// A word, short enough to write on an SD card (user decision, 2026-12-27). Not a
// number: cards wear out and are replaced, and "Backup 2, 5 and 7" makes a
// person look for the missing ones.
//
// ★ ONE LIST, NOT TRANSLATED: every word is spelled the same in English and in
// Spanish, so a disk has one name whoever is looking. Keep that true of any
// word added.
// ============================================================================

const _NAMES = [
    'Alpaca', 'Aurora', 'Azalea', 'Banana', 'Banjo', 'Begonia', 'Cactus', 'Cobra', 'Cosmos', 'Coyote',
    'Delta', 'Eclipse', 'Gardenia', 'Iguana', 'Iris', 'Jaguar', 'Karma', 'Kayak', 'Kimono', 'Kiwi',
    'Koala', 'Lava', 'Llama', 'Magnolia', 'Mango', 'Oasis', 'Orca', 'Origami', 'Panda', 'Papaya',
    'Petunia', 'Piano', 'Plaza', 'Poncho', 'Puma', 'Safari', 'Sombrero', 'Tango', 'Tundra',
];

/**
 * A name for a new disk.
 *
 * @param {string[]} taken  the names on the disks in use
 * @param {string[]} given  every name given before, oldest first. A disk no longer
 *                          in use may still have its name written on it, so these
 *                          come round again only when every other is gone, the
 *                          oldest first.
 */
export function diskNameFor(taken, given) {
    const has  = (names, name) => names.some(other => other.toLowerCase() === name.toLowerCase());
    const Free = _NAMES.filter(name => !has(taken, name));
    const New  = Free.filter(name => !has(given, name));
    if (New.length)  return New[Math.floor(Math.random() * New.length)];
    if (Free.length) return given.find(name => has(Free, name));
    let n = 2;
    while (has(taken, `${_NAMES[0]} ${n}`)) n++;
    return `${_NAMES[0]} ${n}`;
}
