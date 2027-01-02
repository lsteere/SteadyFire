#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# scripts/helper-apk.sh — the released Android helper, checked
# ============================================================================
# Usage: scripts/helper-apk.sh <destination file> [ref]
#
# Copies the helper app pinned in helper/release (at ref, default HEAD) to the
# destination, with its version in version.json beside it: from releases/helper/ where it is already here, else from its
# GitHub release. Refused unless it is byte for byte the one pinned. Used by
# make-release.sh, and by hand to put the app on a development server:
#   scripts/helper-apk.sh client/public/helper/steadyfire-helper.apk
#
# It cannot be built here: the Android tools do not run on a Raspberry Pi, and
# the signing key is only on GitHub (.github/workflows/helper.yml).
#
# ★ A helper's GitHub release is always a PRERELEASE. Servers update to the
# newest release that is not one (_lib.sh, releases/latest), and it has no server.
# ============================================================================
set -euo pipefail

DEST="${1:?Usage: scripts/helper-apk.sh <destination file> [ref]}"
REF="${2:-HEAD}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
fail() { echo "[helper-apk] ERROR: $*" >&2; exit 1; }

PIN=$(git -C "$ROOT" show "$REF:helper/release" 2>/dev/null) || fail "No helper app is pinned at $REF (helper/release)."
VERSION=$(sed -n 's/^version=//p' <<< "$PIN")
SHA256=$(sed -n 's/^sha256=//p' <<< "$PIN")
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$SHA256" =~ ^[0-9a-f]{64}$ ]] \
    || fail "helper/release at $REF does not name a version and a sha256."

NAME="steadyfire-helper-$VERSION.apk"
KEPT="$ROOT/releases/helper/$NAME"
is_pinned() { [ -f "$1" ] && echo "$SHA256  $1" | sha256sum -c --status -; }

if ! is_pinned "$KEPT"; then
    mkdir -p "$(dirname "$KEPT")"
    (cd "$ROOT" && gh release download "helper-v$VERSION" -p "$NAME" -D "$(dirname "$KEPT")" --clobber) \
        || fail "Could not download $NAME from the release helper-v$VERSION."
    is_pinned "$KEPT" || fail "$NAME is not the one pinned in helper/release: sha256 $(sha256sum "$KEPT" | cut -d' ' -f1), expected $SHA256."
fi
mkdir -p "$(dirname "$DEST")"
cp "$KEPT" "$DEST"
# What the server says is available (command/Bluetooth.js).
printf '{"version":"%s"}\n' "$VERSION" > "$(dirname "$DEST")/version.json"
echo "[helper-apk] $NAME ($SHA256)"
