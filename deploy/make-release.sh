#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/make-release.sh — package a git ref into a release tarball
# ============================================================================
# Usage:
#   deploy/make-release.sh [ref] [-o outdir]
#
#   ref     git ref to package (default: HEAD). For real releases use a tag,
#           e.g. deploy/make-release.sh v0.1.0
#   -o      output directory (default: releases/<version>/). All three assets
#           for a release land together in that per-version subdirectory.
#
# Produces rapidfyer-<version>.tar.gz where <version> comes from
# server/package.json at the packaged ref. The tarball contains only runtime
# files: server/, shared/, client/dist/ (built here, so users never need the
# client toolchain), deploy/, config.example.json, README.md,
# LICENSE (when present).
#
# Dev-only directories are excluded via export-ignore rules in .gitattributes
# (git archive honors them); the client source tree is removed after the
# production build below.
# ============================================================================
set -euo pipefail

REF="HEAD"
OUTDIR=""   # default deferred to releases/<version>/ once VERSION is known
while [ $# -gt 0 ]; do
    case "$1" in
        -o) OUTDIR="$2"; shift 2 ;;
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

# --- Test gate --------------------------------------------------------------
# Run against the STAGED archive rather than the working tree, so what is
# verified is exactly what ships — an uncommitted fix cannot make a release pass.
#
# Placed before the client build for two reasons: a failure costs seconds
# instead of a full npm ci, and the stage has no node_modules yet, so
# `node --test` has nothing but our own test/ files to discover.
#
# A release is one of only two moments this suite is guaranteed to run (the
# other is the editor's Stop hook, which is local and gitignored). A suite with
# no guaranteed run is one that rots: it stops being run, breaks on an unrelated
# refactor, and gets deleted.
say "Running tests..."
(cd "$STAGE" && node --test) || fail "tests failed — refusing to package $REF"

VERSION=$(node -p "require('$STAGE/server/package.json').version")
say "Packaging version $VERSION"

# Default the output to a per-version subdir under releases/; -o still overrides.
[ -n "$OUTDIR" ] || OUTDIR="$ROOT/releases/$VERSION"
mkdir -p "$OUTDIR"

# --- Build the client (ships pre-built; testers never run vite) -------------
say "Building client..."
(cd "$STAGE/client" && npm ci --no-audit --no-fund --loglevel=error && npm run build)

# --- Strip the client down to the built bundle ------------------------------
find "$STAGE/client" -mindepth 1 -maxdepth 1 \
    ! -name dist ! -name images \
    -exec rm -rf {} +

# --- Root-level dev files that survive export-ignore ------------------------
rm -rf "$STAGE/package.json" "$STAGE/package-lock.json"

# --- Manifest check: refuse to ship a broken artifact ------------------------
for f in server/Server.js server/package.json \
         shared/Shared.js client/dist/index.html config.example.json \
         deploy/install.sh deploy/update.sh deploy/_lib.sh deploy/Preflight.js \
         deploy/systemd/rapidfyer-server.service.template; do
    [ -e "$STAGE/$f" ] || fail "Manifest check failed: $f missing from release."
done

# The schema baseline and seed are numbered by epoch and get renumbered at every
# consolidation (see server/data/migrations/README.md), so match the shape rather
# than a filename that is designed to move. Without these a fresh install comes
# up with an empty database.
for kind in baseline seed; do
    compgen -G "$STAGE/server/data/migrations/*_$kind.sqlite.sql" >/dev/null \
        || fail "Manifest check failed: no schema $kind in server/data/migrations/."
done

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

# --- Pack --------------------------------------------------------------------
OUT="$OUTDIR/rapidfyer-$VERSION.tar.gz"
tar -czf "$OUT" -C "$STAGE" .
say "Wrote $OUT ($(du -h "$OUT" | cut -f1))"

# --- Standalone install.sh (second release asset) ----------------------------
# Users download install.sh by itself, so inline _lib.sh in place of the
# 'source' line. bash -n guards against a broken splice.
awk -v lib="$STAGE/deploy/_lib.sh" '
    /^\. "\$SCRIPT_DIR\/_lib.sh"$/ { while ((getline line < lib) > 0) print line; next }
    { print }
' "$STAGE/deploy/install.sh" > "$OUTDIR/install.sh"
bash -n "$OUTDIR/install.sh" || fail "Standalone install.sh failed syntax check."
say "Wrote $OUTDIR/install.sh (standalone)"

# --- Changelog (third asset) -------------------------------------------------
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
say "  gh release create v$VERSION \"$OUT\" \"$OUTDIR/install.sh\" --title v$VERSION --notes-file \"$CHANGELOG\""
