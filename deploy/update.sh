#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/update.sh — update an installed server to the latest release
# ============================================================================
# Typical use:
#
#   sudo bash /opt/steadyfire/current/deploy/update.sh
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
#                     falling back to /opt/steadyfire)
#   --tarball FILE    update from a local tarball instead of GitHub
#   --repo OWNER/NAME GitHub repo to fetch releases from
#   --no-restart      flip the symlink but do not restart the service
#   --no-systemd      touch nothing outside the prefix: no unit re-render, no
#                     sudoers, no setcap, no service stop/start, no matterjs
#                     convergence. For a scratch install on a machine whose
#                     real services must not be touched (see install.sh).
# ============================================================================
set -euo pipefail

REPO="lsteere/SteadyFire"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# Default prefix: this script normally lives at <prefix>/releases/<v>/deploy/.
# The /opt/$SLUG fallback is applied below, once _lib.sh has defined SLUG.
PREFIX="$(cd "$SCRIPT_DIR/../../.." 2>/dev/null && pwd || true)"
[ -n "$PREFIX" ] && [ -d "$PREFIX/releases" ] || PREFIX=""
TARBALL=""
NO_RESTART=0
NO_SYSTEMD=0

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)     PREFIX="$2";  shift 2 ;;
        --tarball)    TARBALL="$2"; shift 2 ;;
        --repo)       REPO="$2";    shift 2 ;;
        --no-restart) NO_RESTART=1; shift ;;
        --no-systemd) NO_SYSTEMD=1; shift ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
done

# shellcheck source=deploy/_lib.sh
. "$SCRIPT_DIR/_lib.sh"
PREFIX="${PREFIX:-/opt/$SLUG}"

[ -d "$PREFIX/releases" ] || fail "No $BRAND install found at $PREFIX (use --prefix)."

CURRENT=$(current_version)
say "Installed version: ${CURRENT:-none}"

if [ -z "$TARBALL" ]; then
    github_latest_release
    LATEST="${TAG#v}"
    if [ -n "$CURRENT" ] && [ "$(printf '%s\n%s\n' "$LATEST" "$CURRENT" | sort -V | tail -n1)" = "$CURRENT" ]; then
        say "Already up to date ($CURRENT >= $LATEST)."
        exit 0
    fi
    say "Updating to $TAG"
    TARBALL=$(mktemp /tmp/$SLUG-release-XXXX.tar.gz)
    trap 'rm -f "$TARBALL"' EXIT
    download_release_asset "$URL" "$TARBALL"
fi

VERSION=$(unpack_release "$TARBALL" | tail -n1)
RELEASE_DIR="$PREFIX/releases/$VERSION"
say "Unpacked release $VERSION"

wire_release "$RELEASE_DIR"

# The account that owns this install. install.sh chowns the whole prefix to the
# service user, so the prefix's owner is that account — under --no-systemd too,
# where there is no unit to read it from. NOT $SUDO_USER: the person running the
# updater is not necessarily the account the service runs as, and a root shell
# has no SUDO_USER at all. Files written as the wrong account leave the next
# update failing on permissions inside the checkout.
OWNER=$(stat -c %U "$PREFIX")

if [ "$(id -u)" -eq 0 ]; then
    chown -R "$OWNER":"$(id -gn "$OWNER")" "$RELEASE_DIR"
fi

# Can this release's migrations reach the installed database? Asked BEFORE
# anything is stopped: the server refuses the same jump at boot, but by then the
# old server is down and `current` flipped, leaving the house off until a hand
# rollback. Refused here, the running release is untouched. Same rule as the
# boot (Migrator.upgradeRefusal) — see deploy/SchemaCheck.js.
if ! "$(command -v node)" --no-warnings "$RELEASE_DIR/deploy/SchemaCheck.js"; then
    if [ "$VERSION" != "$CURRENT" ]; then rm -rf "$RELEASE_DIR"; fi
    # Re-read: a stepping stone the check DID install leaves the box on it.
    fail "Update to $VERSION stopped; $BRAND $(current_version) is installed (see the lines above)."
fi

# Deliver this release's systemd unit and sudoers rule before the restart, so
# deployment-level fixes land on existing installs and not just new ones. The
# service user comes from the unit rather than SUDO_USER — the person running
# the updater is not necessarily the account the service runs as.
#
# ★★ --prefix does NOT confine these — they write /etc/systemd/system and
# /etc/sudoers.d, which belong to whatever install owns this MACHINE. Run against
# a scratch prefix on a live box without --no-systemd, this re-rendered the real
# piper-tts.service to point into the scratch dir and restarted it.
if [ "$NO_SYSTEMD" -eq 0 ]; then
    refresh_server_unit "$RELEASE_DIR"
    refresh_piper_unit  "$RELEASE_DIR"
    install_sudoers "$(awk -F= '/^User=/{print $2; exit}' \
        /etc/systemd/system/$SLUG-server.service 2>/dev/null)"
    refresh_backup_tools "$RELEASE_DIR"

    # Re-grant on every update, not just at install: a node upgrade replaces the
    # binary and silently drops its capabilities, taking BLE commissioning with
    # it and reporting a device-discovery failure instead. Idempotent when
    # already set. The binary comes from the matterjs unit — that is the node
    # that opens the HCI socket, and it need not be the one on this shell's PATH.
    grant_ble_capability "$(awk -F'=' '/^ExecStart=/{print $2; exit}' \
        /etc/systemd/system/matterjs-server.service 2>/dev/null | awk '{print $1}')"
fi

# Same reason as the unit re-render above: an install that predates this setting
# has a matterjs.env without it, and nothing else would ever add it. A key that
# is already there is left alone, so this is a no-op after the first update.
# Placed before converge_matterjs, which is what restarts the middleware.
ensure_primary_interface
# Same again, and the one that matters most: an install from before this has
# matterjs-server listening, unauthenticated, on every interface.
ensure_matterjs_loopback

# Flip + restart. The Migrator backs up the DB and applies any pending
# migrations on startup; its downgrade guard refuses to run old code against
# a newer schema, so a failed flip can always be reverted safely.
if [ "$NO_RESTART" -eq 0 ] && [ "$NO_SYSTEMD" -eq 0 ] && command -v systemctl >/dev/null 2>&1 \
   && systemctl is-active --quiet $SLUG-server.service; then
    say "Stopping $SLUG-server..."
    systemctl stop $SLUG-server.service
    activate_release "$VERSION"
    say "Starting $SLUG-server..."
    systemctl start $SLUG-server.service
else
    activate_release "$VERSION"
    if [ "$NO_RESTART" -eq 1 ] || [ "$NO_SYSTEMD" -eq 1 ]; then say "Symlink flipped; restart skipped."; fi
fi

# Bring matterjs-server into line with the version this release is pegged to.
# matterjs-server tracks the release (a tested pair), so it converges
# here rather than through any user-facing action. No-op when Matter isn't
# installed/enabled or is already at the peg; a failed build never blocks the
# update that just completed.
if [ "$NO_SYSTEMD" -eq 0 ]; then
    MATTER_PEG="$(node -p "require('$RELEASE_DIR/server/package.json').matterjsServer || ''" 2>/dev/null || echo "")"
    converge_matterjs "$PREFIX" "$MATTER_PEG" "$OWNER" \
        || say "matterjs-server not converged (see warning above); the update itself is complete."
fi

prune_releases 3
say "Updated: ${CURRENT:-none} -> $VERSION"

# Same report as install.sh. Worth repeating on every update because a node
# upgrade silently drops the BLE capability, and this is where anyone would
# notice — the alternative is finding out weeks later when a device won't pair.
if [ -f "$PREFIX/current/deploy/Verify.js" ]; then
    "$(command -v node)" "$PREFIX/current/deploy/Verify.js" || true
fi
