// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Larry Steere
// This file only (licenses/MIT.txt); the rest of this project is AGPL-3.0-or-later.

// ============================================================================
// BRAND
// ============================================================================
// The product's name, in one place, split by who remembers it.
//
// There are two kinds of name in this project and they have opposite rules.
// Keeping them in one file is the point: the file is where you come to change
// the name, and it is where you find out which half you are allowed to touch.
//
//   NAME — what a PERSON reads. Header, login screen, email subjects, the boot
//          banner, the disclaimer. Nothing depends on its value, so it is free
//          to change as often as the trademark search demands.
//
//   SLUG — what the OPERATING SYSTEM remembers. The install prefix, the
//          systemd unit, the sudoers file, the release tarball. These are
//          physical facts on an already-running machine.
//
// ⚠⚠ CHANGING SLUG STRANDS EVERY EXISTING INSTALL, so it is not part of a
// rebrand. A variable does not make an install path safe to change; it only
// moves the breakage. `update.sh` runs from the copy already on the user's disk,
// with the OLD value, so it keeps looking for the old release asset, writing the
// old unit and unpacking under the old prefix — no release can rename itself.
// Every install has to be MOVED once, by hand (docs/moving-from-opt-auto.md).
//
// It was `auto` until 0.3.x and was changed to `steadyfire` deliberately, while
// the only installs were ones the owner could move: `auto` was generic enough
// to collide with other software in /opt, systemd and sudoers.d, and told
// nobody reading `systemctl` what it was. The database keeps its name
// (`auto.db`) — each install's config.json stores that path, so renaming it
// buys nothing.
//
// Kebab-case is the OS convention, so SLUG composes directly:
//     /opt/steadyfire · steadyfire-server.service · /etc/sudoers.d/steadyfire
//     · steadyfire-1.2.3.tar.gz
//
// ⚠ deploy/_lib.sh carries its own copy of both values (shell needs them before
// a release tarball has been unpacked, so it cannot import this file). If you
// change NAME, change it there too — they are a PAIR.

// What a person reads. Safe to change.
export const NAME = 'SteadyFire';

// What the OS remembers. ⚠ Changing it strands installs — see the warning above.
export const SLUG = 'steadyfire';

// Where releases come from. This is the one coordinate that tracks the
// REPOSITORY rather than either name above, and the repository is named after
// the brand — so a rebrand moves it. That is safe, and deliberately so:
//
//   • GitHub 301-redirects a renamed repository, the REST API included, and
//     both curl calls in deploy/_lib.sh pass -L. Installs still asking for the
//     old name keep updating.
//   • config.example.json deliberately does NOT set update_check.repo, so a
//     fresh install inherits this value at RUN TIME instead of freezing the
//     name of the day into its config.json. Each release therefore carries the
//     current repository, and no install ends up depending on a redirect chain.
//
// ⚠ Never recreate a repository under a retired name. The redirect is what
// existing installs follow, and a new repository occupying the old path
// silently shadows it — those installs would update from the wrong source.
//
// update_check.repo remains a per-install OVERRIDE, which is its AGPL s13
// purpose: a fork running modified code points it at its own repository.
export const REPO = 'lsteere/SteadyFire';

// Derived OS-level names. Everything that needs one of these must read it from
// here rather than spelling it out, so a stray literal can never drift from the
// value the installer actually used. The client shows some of these to the user
// as copy-paste shell commands, which is exactly how a drift would go unnoticed
// until it reached someone's terminal.
export const PREFIX       = `/opt/${SLUG}`;
// How the server names itself to an outside service — GitHub's update check,
// OpenStreetMap's place search, Open-Meteo's time zone lookup. One value, so
// every request says the same product name (Nominatim's usage policy requires
// an identifying User-Agent, and a generic one can be refused).
export const USER_AGENT   = `${SLUG}-server`;
export const SERVICE_UNIT = `${SLUG}-server.service`;
export const SUDOERS_FILE = `/etc/sudoers.d/${SLUG}`;
