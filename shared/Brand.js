// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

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
// ⚠⚠ SLUG IS FROZEN. Do not change it for a rebrand — that is precisely what
// this file exists to prevent. A variable does not make an install path safe to
// change; it only moves the breakage. Changing SLUG orphans every existing
// install: the service keeps the old unit name, the sudoers rule keeps the old
// filename, and `update.sh` — running from the copy already on the user's disk
// — stops recognising the release asset and can never self-update again.
//
// SLUG is `auto` because that is what the project has always called itself
// internally: the repository directory, the database (`auto.db`), and the root
// class (`AutoServer`). The brand leaked into the deploy layer later; this puts
// it back. `auto` is NOT short for "automation" — that word stays banned.
//
// Kebab-case is the OS convention, so SLUG composes directly:
//     /opt/auto · auto-server.service · /etc/sudoers.d/auto · auto-1.2.3.tar.gz
//
// ⚠ deploy/_lib.sh carries its own copy of both values (shell needs them before
// a release tarball has been unpacked, so it cannot import this file). If you
// change NAME, change it there too — they are a PAIR.

// What a person reads. Safe to change.
export const NAME = 'SteadyFyer';

// What the OS remembers. ⚠ FROZEN — see the warning above.
export const SLUG = 'auto';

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
export const REPO = 'lsteere/SteadyFyer';

// Derived OS-level names. Everything that needs one of these must read it from
// here rather than spelling it out, so a stray literal can never drift from the
// value the installer actually used. The client shows some of these to the user
// as copy-paste shell commands, which is exactly how a drift would go unnoticed
// until it reached someone's terminal.
export const PREFIX       = `/opt/${SLUG}`;
export const SERVICE_UNIT = `${SLUG}-server.service`;
export const SUDOERS_FILE = `/etc/sudoers.d/${SLUG}`;
