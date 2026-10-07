#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/setup-backup.sh — install the optional bootable-backup tools
# ============================================================================
#   sudo bash setup-backup.sh
#
# Bootable backups are OPTIONAL and deliberately NOT part of install.sh: they
# need a root tool that erases disks, and only a box whose operator asked for
# backups should carry it. Raspberry Pi only. Run once; updates refresh it.
#
# Installs, all root-owned: /usr/local/sbin/<slug>-backup, a pinned and
# checksummed rpi-clone in /usr/local/lib/<slug>, and /etc/sudoers.d/<slug>-backup.
# Then turn backups on in Server Config → Features and choose a disk on the
# Backup card. See install_backup_tools in _lib.sh, and design/Backup_Design.md.
#
# Options:
#   --user NAME    account the server runs as (default: read from its unit)
#
# To remove: delete those three paths.
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/_lib.sh
. "$SCRIPT_DIR/_lib.sh"

SERVICE_USER=$(awk -F= '/^User=/{print $2; exit}' "/etc/systemd/system/$SLUG-server.service" 2>/dev/null || true)

while [ $# -gt 0 ]; do
    case "$1" in
        --user)    SERVICE_USER="$2"; shift 2 ;;
        -h|--help) sed -n '5,23p' "$0"; exit 0 ;;
        *)         fail "Unknown option: $1" ;;
    esac
done

[ "$(id -u)" -eq 0 ] || fail "Run with sudo: sudo bash setup-backup.sh"
need curl "Install it with: sudo apt install curl"
[ -n "$SERVICE_USER" ] || fail "Could not read the server's account from $SLUG-server.service. Pass it with --user NAME."

# The release this script came from: deploy/ sits one level below it.
install_backup_tools "$(dirname "$SCRIPT_DIR")" "$SERVICE_USER" \
    || fail "Bootable backups were NOT set up (see above)."

say "Bootable backups are ready. Turn them on in Server Config → Features → Backup,"
say "then choose a disk on the Backup card."
