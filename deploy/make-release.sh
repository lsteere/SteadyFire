#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/make-release.sh — package a git ref into a release tarball
# ============================================================================
# Usage:
#   deploy/make-release.sh [ref] [-o outdir] [--allow-audit]
#
#   ref     git ref to package (default: HEAD). For real releases use a tag,
#           e.g. deploy/make-release.sh v0.1.0
#   -o      output directory (default: releases/<version>/). All three assets
#           for a release land together in that per-version subdirectory.
#   --allow-audit
#           package even though npm audit reports a high or critical advisory
#           (or could not reach the registry). For an advisory with no fixed
#           version yet — say why in the release notes.
#   --skip-load-check
#           package without opening the built client in headless Chromium
#           (scripts/check-client-loads.mjs) — only for a machine with no
#           Chromium. A client that does not load is never shipped knowingly.
#
# Produces <slug>-<version>.tar.gz (SLUG from deploy/_lib.sh) where <version> comes from
# server/package.json at the packaged ref. The tarball contains only runtime
# files: server/, shared/, client/dist/ (built here, so users never need the
# client toolchain), deploy/, config.example.json, README.md,
# LICENSE.md and licenses/ (MIT.txt covers three files, Apache-2.0.txt third-party code).
#
# Dev-only directories are excluded via export-ignore rules in .gitattributes
# (git archive honors them); the client source tree is removed after the
# production build below.
# ============================================================================
set -euo pipefail

REF="HEAD"
OUTDIR=""   # default deferred to releases/<version>/ once VERSION is known
ALLOW_AUDIT=0
SKIP_LOAD_CHECK=0
while [ $# -gt 0 ]; do
    case "$1" in
        -o) OUTDIR="$2"; shift 2 ;;
        --allow-audit) ALLOW_AUDIT=1; shift ;;
        --skip-load-check) SKIP_LOAD_CHECK=1; shift ;;
        *)  REF="$1";    shift   ;;
    esac
done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
say()  { echo "[make-release] $*"; }
fail() { echo "[make-release] ERROR: $*" >&2; exit 1; }

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

say "Staging git archive of $REF"
git -C "$ROOT" archive --format=tar "$REF" | tar -x -C "$STAGE"

# No test run here. The suite checks SOURCE, so it runs when source changes
# (`npm test`, release-process Step 1) — packaging changes no code. test/ is
# export-ignored and does not ship. A test gate once ran against this stage;
# all three times it refused a release, the fault was a test that could not
# load inside a package without node_modules, never a defect in the code.

VERSION=$(node -p "require('$STAGE/server/package.json').version")
# The asset name comes from the PACKAGED ref, like the version: a tag cut before
# a rename must still produce the name its own update.sh looks for. Read, not
# sourced — _lib.sh's say/fail would replace the [make-release] prefix.
SLUG=$(sed -n 's/^SLUG="\(.*\)"$/\1/p' "$STAGE/deploy/_lib.sh")
[ -n "$SLUG" ] || fail "Could not read SLUG from deploy/_lib.sh at $REF."
say "Packaging version $VERSION"

# --- Audit the dependencies this release pins -------------------------------
# An install never moves a package: update.sh installs exactly the shipped
# lockfile, with --no-audit, so nothing downstream ever looks again. This is
# the one point where a known-vulnerable version can be stopped. Production
# dependencies only — the client's toolchain builds dist/ and does not ship.
# npm audit reads the lockfile alone, so it runs before any npm install.
audit_failed=0
for part in server client; do
    say "Auditing $part dependencies..."
    if ! (cd "$STAGE/$part" && npm audit --omit=dev --audit-level=high); then
        audit_failed=1
    fi
done
if [ "$audit_failed" -eq 1 ]; then
    [ "$ALLOW_AUDIT" -eq 1 ] \
        || fail "npm audit reports a high or critical advisory (or could not reach the registry). Update the package and commit the lockfile, or pass --allow-audit when no fixed version exists yet."
    say "WARNING: packaging despite the audit (--allow-audit)."
fi

# Default the output to a per-version subdir under releases/; -o still overrides.
[ -n "$OUTDIR" ] || OUTDIR="$ROOT/releases/$VERSION"
mkdir -p "$OUTDIR"

# --- The Android helper app (served from /helper/; built by GitHub Actions) ---
# Put beside its install pages before the client build copies them. A ref from
# before the helper has no such pages. Asked of the REF, not the stage: an
# export-ignore rule that swallowed them would otherwise ship nothing, silently.
HELPER_APK=""
if git -C "$ROOT" cat-file -e "$REF:client/public/helper/en.html" 2>/dev/null; then
    [ -f "$STAGE/client/public/helper/en.html" ] || fail "client/public/helper is missing from the archive of $REF."
    HELPER_APK="helper/$SLUG-helper.apk"
    "$ROOT/scripts/helper-apk.sh" "$STAGE/client/public/$HELPER_APK" "$REF" \
        || fail "The Android helper app is missing (see above)."
    HELPER_SHA=$(sha256sum "$STAGE/client/public/$HELPER_APK" | cut -d' ' -f1)
fi

# --- Build the client (ships pre-built; testers never run vite) -------------
say "Building client..."
(cd "$STAGE/client" && npm ci --no-audit --no-fund --loglevel=error && npm run build)

# --- Does the built client actually start? ----------------------------------
# A green build can be a blank page (Vite 8 chunking, 2026-11-29: two shared
# chunks in an import cycle killed the app before its first render, and the
# build and tests passed). Not a test — this runs the ARTIFACT being shipped,
# in a real browser, and it lives in scripts/ (export-ignored) so it does not
# ship itself. See the script's header for what counts as a failure.
if [ "$SKIP_LOAD_CHECK" -eq 1 ]; then
    say "WARNING: packaging without the client load check (--skip-load-check)."
else
    say "Opening the built client in headless Chromium..."
    node "$ROOT/scripts/check-client-loads.mjs" "$STAGE/client/dist" \
        || fail "The built client does not load (or could not be checked — see above). Fix it, or pass --skip-load-check on a machine with no Chromium."
fi

# --- Strip the client down to the built bundle ------------------------------
find "$STAGE/client" -mindepth 1 -maxdepth 1 \
    ! -name dist ! -name images \
    -exec rm -rf {} +

# --- Root-level dev files that survive export-ignore ------------------------
rm -rf "$STAGE/package.json" "$STAGE/package-lock.json"

# --- Manifest check: refuse to ship a broken artifact ------------------------
for f in server/Server.js server/package.json \
         shared/Shared.js client/dist/index.html config.example.json \
         deploy/install.sh deploy/update.sh deploy/uninstall.sh deploy/_lib.sh deploy/SchemaCheck.js deploy/backup-clone.sh deploy/setup-backup.sh deploy/wifi-reconnect.sh deploy/os-update.sh \
         deploy/server-update.sh deploy/setup-otbr.sh deploy/otbr-release deploy/systemd/otbr-agent.service.template \
         server/classes/host/ThreadRadioBridge.js server/classes/host/ThreadRadioChooser.js \
         server/classes/host/ThreadRadio.js server/classes/host/Mdns.js \
         deploy/systemd/$SLUG-server.service.template; do
    [ -e "$STAGE/$f" ] || fail "Manifest check failed: $f missing from release."
done

# The install pages offer the helper app: it ships with them, unchanged.
if [ -n "$HELPER_APK" ]; then
    echo "$HELPER_SHA  $STAGE/client/dist/$HELPER_APK" | sha256sum -c --status - \
        || fail "Manifest check failed: client/dist/$HELPER_APK is missing or changed."
    [ -f "$STAGE/client/dist/helper/version.json" ] || fail "Manifest check failed: client/dist/helper/version.json missing."
    for page in "$STAGE"/client/dist/helper/*.html; do
        grep -qF "/$HELPER_APK" "$page" || fail "Manifest check failed: $page does not offer /$HELPER_APK."
    done
fi

# The schema baseline and seed are numbered by epoch and get renumbered at every
# consolidation (see server/data/migrations/README.md), so match the shape rather
# than a filename that is designed to move. Without these a fresh install comes
# up with an empty database.
for kind in baseline seed; do
    compgen -G "$STAGE/server/data/migrations/*_$kind.sqlite.sql" >/dev/null \
        || fail "Manifest check failed: no schema $kind in server/data/migrations/."
done
# The migrations of closed epochs, for a server behind by more than one: each
# file listed, there and unchanged. A server that needs them could not update.
(cd "$STAGE" && node --no-warnings --input-type=module -e '
    const { readStream } = await import(process.cwd() + "/server/classes/storage/Migrator.js");
    const { problem } = readStream("server/data/migrations", "sqlite");
    if (problem) { console.error(problem); process.exit(1); }') \
    || fail "Manifest check failed: the closed epochs in server/data/migrations/closed/ are damaged (see above)."

# YoLink device definitions are a DIRECTORY of per-type files, so a name check
# can't cover them. Compare the staged count against the packaged ref itself —
# self-maintaining as types are added, and it catches the real failure (an
# export-ignore rule swallowing the directory, which git archive does silently).
YOLINK_DIR="server/data/yolink/types"
want=$(git -C "$ROOT" ls-tree -r --name-only "$REF" -- "$YOLINK_DIR" | grep -c '\.json$' || true)
got=$(find "$STAGE/$YOLINK_DIR" -maxdepth 1 -name '*.json' 2>/dev/null | wc -l)
[ "$want" -gt 0 ] || fail "Manifest check failed: no YoLink definitions at $REF ($YOLINK_DIR)."
[ "$got" -eq "$want" ] || fail "Manifest check failed: $YOLINK_DIR has $got of $want definition file(s)."

node --check "$STAGE/server/Server.js" || fail "server/Server.js does not parse."

# --- Nothing private of this server's in it ----------------------------------
# A published release cannot be corrected. Searches what is about to be packed for
# the real passwords, keys, accounts and device ids of the server in THIS checkout
# (.env, config.json, the key folders, the database). It never prints one.
say "Looking for this server's private values..."
node --no-warnings "$ROOT/scripts/check-release-secrets.mjs" "$STAGE" \
    || fail "Something private is in the release, or it could not be checked (see above). Nothing was packed."

# --- Pack --------------------------------------------------------------------
OUT="$OUTDIR/$SLUG-$VERSION.tar.gz"
# Stored as root's and writable by nobody else, not as the builder's account
# with group write: an updater that unpacks as root and keeps what is stored
# hands the new scripts to that uid until secure_install. unpack_release no
# longer keeps it, but older updaters install this tarball too.
tar -czf "$OUT" -C "$STAGE" --owner=0 --group=0 --numeric-owner --mode=go-w .
say "Wrote $OUT ($(du -h "$OUT" | cut -f1))"

# --- Checksum (second release asset) -----------------------------------------
# What an update checks its download against (_lib.sh check_release_digest).
(cd "$OUTDIR" && sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256")
say "Wrote $OUT.sha256"

# --- Standalone install.sh (third release asset) -----------------------------
# Users download install.sh by itself, so inline _lib.sh in place of the
# 'source' line. bash -n guards against a broken splice.
awk -v lib="$STAGE/deploy/_lib.sh" '
    /^\. "\$SCRIPT_DIR\/_lib.sh"$/ { while ((getline line < lib) > 0) print line; next }
    { print }
' "$STAGE/deploy/install.sh" > "$OUTDIR/install.sh"
bash -n "$OUTDIR/install.sh" || fail "Standalone install.sh failed syntax check."
say "Wrote $OUTDIR/install.sh (standalone)"

# --- Changelog (the release's text) ------------------------------------------
# Generated from git history of the real repo (the staged archive has no .git),
# spanning the previous tag → the packaged ref. Review/trim before publishing.
CHANGELOG="$OUTDIR/CHANGELOG-$VERSION.md"
{
    echo "## v$VERSION — $(date +%Y-%m-%d)"
    echo
    "$ROOT/deploy/changelog.sh" "" "$REF"
} > "$CHANGELOG"
say "Wrote $CHANGELOG ($(grep -c '^- ' "$CHANGELOG") changes)"

say ""
say "Review $CHANGELOG, then publish with:"
say "  gh release create v$VERSION \"$OUT\" \"$OUT.sha256\" \"$OUTDIR/install.sh\" --title v$VERSION --notes-file \"$CHANGELOG\""
