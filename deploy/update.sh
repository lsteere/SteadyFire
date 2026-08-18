#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/update.sh — update an installed RapidFyer to the latest release
# ============================================================================
# Typical use:
#
#   sudo bash /opt/rapidfyer/current/deploy/update.sh
#
# Downloads the newest GitHub release, unpacks it NEXT TO the running version,
# flips the 'current' symlink, and restarts the service. The database is
# backed up and migrated automatically by the server on startup (Migrator).
#
# Rollback: point 'current' back at the previous release dir and restore the
# matching auto.db.bak-* from <prefix>/data, then restart. Old releases are
# kept (last 3) for exactly this purpose.
#
# Options:
#   --prefix DIR      install root (default: derived from this script's path,
#                     falling back to /opt/rapidfyer)
#   --tarball FILE    update from a local tarball instead of GitHub
#   --repo OWNER/NAME GitHub repo to fetch releases from
#   --no-restart      flip the symlink but do not restart the service
# ============================================================================
set -euo pipefail

REPO="lsteere/RapidFyer"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# Default prefix: this script normally lives at <prefix>/releases/<v>/deploy/.
PREFIX="$(cd "$SCRIPT_DIR/../../.." 2>/dev/null && pwd || echo /opt/rapidfyer)"
[ -d "$PREFIX/releases" ] || PREFIX="/opt/rapidfyer"
TARBALL=""
NO_RESTART=0

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)     PREFIX="$2";  shift 2 ;;
        --tarball)    TARBALL="$2"; shift 2 ;;
        --repo)       REPO="$2";    shift 2 ;;
        --no-restart) NO_RESTART=1; shift ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
done

# shellcheck source=deploy/_lib.sh
. "$SCRIPT_DIR/_lib.sh"

[ -d "$PREFIX/releases" ] || fail "No RapidFyer install found at $PREFIX (use --prefix)."

CURRENT=$(current_version)
say "Installed version: ${CURRENT:-none}"

if [ -z "$TARBALL" ]; then
    read -r TAG URL <<< "$(github_latest_release)"
    LATEST="${TAG#v}"
    if [ -n "$CURRENT" ] && [ "$(printf '%s\n%s\n' "$LATEST" "$CURRENT" | sort -V | tail -n1)" = "$CURRENT" ]; then
        say "Already up to date ($CURRENT >= $LATEST)."
        exit 0
    fi
    say "Updating to $TAG"
    TARBALL=$(mktemp /tmp/rapidfyer-release-XXXX.tar.gz)
    trap 'rm -f "$TARBALL"' EXIT
    download_release_asset "$URL" "$TARBALL"
fi

VERSION=$(unpack_release "$TARBALL" | tail -n1)
RELEASE_DIR="$PREFIX/releases/$VERSION"
say "Unpacked release $VERSION"

wire_release "$RELEASE_DIR"

if [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ]; then
    chown -R "$SUDO_USER":"$(id -gn "$SUDO_USER")" "$RELEASE_DIR"
fi

# Deliver this release's systemd unit and sudoers rule before the restart, so
# deployment-level fixes land on existing installs and not just new ones. The
# service user comes from the unit rather than SUDO_USER — the person running
# the updater is not necessarily the account the service runs as.
refresh_server_unit "$RELEASE_DIR"
refresh_piper_unit  "$RELEASE_DIR"
install_sudoers "$(awk -F= '/^User=/{print $2; exit}' \
    /etc/systemd/system/rapidfyer-server.service 2>/dev/null)"

# Re-grant on every update, not just at install: a node upgrade replaces the
# binary and silently drops its capabilities, taking BLE commissioning with it
# and reporting a device-discovery failure instead. Idempotent when already set.
# The binary comes from the matterjs unit — that is the node that opens the HCI
# socket, and it need not be the one on this shell's PATH.
grant_ble_capability "$(awk -F'=' '/^ExecStart=/{print $2; exit}' \
    /etc/systemd/system/matterjs-server.service 2>/dev/null | awk '{print $1}')"

# Flip + restart. The Migrator backs up the DB and applies any pending
# migrations on startup; its downgrade guard refuses to run old code against
# a newer schema, so a failed flip can always be reverted safely.
if [ "$NO_RESTART" -eq 0 ] && command -v systemctl >/dev/null 2>&1 \
   && systemctl is-active --quiet rapidfyer-server.service; then
    say "Stopping rapidfyer-server..."
    systemctl stop rapidfyer-server.service
    activate_release "$VERSION"
    say "Starting rapidfyer-server..."
    systemctl start rapidfyer-server.service
else
    activate_release "$VERSION"
    if [ "$NO_RESTART" -eq 1 ]; then say "Symlink flipped; restart skipped (--no-restart)."; fi
fi

# Bring matterjs-server into line with the version this release is pegged to.
# matterjs-server tracks the RapidFyer release (a tested pair), so it converges
# here rather than through any user-facing action. No-op when Matter isn't
# installed/enabled or is already at the peg; a failed build never blocks the
# RapidFyer update that just completed.
MATTER_PEG="$(node -p "require('$RELEASE_DIR/server/package.json').matterjsServer || ''" 2>/dev/null || echo "")"
converge_matterjs "$PREFIX" "$MATTER_PEG" "${SUDO_USER:-$USER}" \
    || say "matterjs-server not converged (see warning above); RapidFyer update itself is complete."

prune_releases 3
say "Updated: ${CURRENT:-none} -> $VERSION"

# Same report as install.sh. Worth repeating on every update because a node
# upgrade silently drops the BLE capability, and this is where anyone would
# notice — the alternative is finding out weeks later when a device won't pair.
if [ -f "$PREFIX/current/deploy/Verify.js" ]; then
    "$(command -v node)" "$PREFIX/current/deploy/Verify.js" || true
fi
