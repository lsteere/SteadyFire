#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/changelog.sh — generate a Markdown changelog from git history
# ============================================================================
# Usage:
#   deploy/changelog.sh [from_ref] [to_ref]
#
#   from_ref   start of the range, EXCLUSIVE (default: the most recent tag
#              reachable from to_ref's parent — i.e. the previous release).
#   to_ref     end of the range, inclusive (default: HEAD).
#
# Emits one Markdown bullet per commit, oldest first. Our commits mostly follow
# an "area: summary" convention; where a single-token prefix is present it is
# bolded ("- **Trigger** — …"), otherwise the subject becomes a plain bullet.
# No grouping is imposed because only ~a third of subjects are prefixed — a flat
# list stays honest and needs no per-commit convention going forward.
#
# Prints the bullet list to stdout (no header) so callers can wrap it however
# they like; make-release.sh prepends a version/date heading.
# ============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TO="${2:-HEAD}"
FROM="${1:-}"

# Default the range start to the previous tag (the last release) if not given.
# Only a server release's: the helper app has tags of its own (helper-v…).
if [ -z "$FROM" ]; then
    FROM="$(git -C "$ROOT" describe --tags --match 'v[0-9]*' --abbrev=0 "${TO}^" 2>/dev/null || true)"
fi
RANGE="${FROM:+$FROM..}$TO"

# --reverse = oldest first; drop merge and "Release vX" bookkeeping commits.
# The sed bolds a leading single-token "area:" prefix; lines without one fall
# through to a plain bullet (the `t` branches away only when the first sub hit).
git -C "$ROOT" log "$RANGE" --no-merges --reverse --pretty="%s" \
    | grep -vE '^(Merge |Release v)' \
    | sed -E 's/^([A-Za-z0-9_.+-]+): (.*)$/- **\1** — \2/; t; s/^/- /'
