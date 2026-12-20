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
# ★ THE APP CAN RUN IT TOO: Set up backups, on the Backup card. converge_host
# installs a root-owned copy of this script, with _lib.sh and backup-clone.sh,
# under /usr/local/lib/<slug>/backup-setup, and a oneshot
# <slug>-backup-setup.service that runs it. The server may only start that unit.
# Every run, from a shell too, writes how it ended to
# /var/lib/<slug>/backup-setup.json, which host/Backup.js reads.
#
# Installs, all root-owned: /usr/local/sbin/<slug>-backup, a pinned and
# checksummed rpi-clone in /usr/local/lib/<slug>, and /etc/sudoers.d/<slug>-backup.
# Then turn backups on in System Settings → Advanced Features and choose a disk
# on the Backup card. See install_backup_tools in _lib.sh, and design/Backup_Design.md.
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
        -h|--help) sed -n '5,30p' "$0"; exit 0 ;;
        *)         fail "Unknown option: $1" ;;
    esac
done

[ "$(id -u)" -eq 0 ] || fail "Run with sudo: sudo bash setup-backup.sh"

# ----------------------------------------------------------------------------
# How this run ended, for the app's Backup card. Replaced whole, so a reader
# never sees half of it; world-readable, as it holds no secret. Every way out
# goes through stop (failed) or the end of the script (done); the EXIT trap
# catches anything else.
# ----------------------------------------------------------------------------
STATUS_FILE="/var/lib/$SLUG/backup-setup.json"
FINISHED=0
write_result() {   # write_result true|false <message>
    FINISHED=1
    mkdir -p "$(dirname "$STATUS_FILE")"
    printf '{ "finished_at": "%s", "ok": %s, "message": %s }\n' \
        "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$(json_string "$2")" > "$STATUS_FILE.tmp"
    chmod 0644 "$STATUS_FILE.tmp"
    mv -f "$STATUS_FILE.tmp" "$STATUS_FILE"
}
OUTPUT=$(mktemp)
stop() { write_result false "$*"; fail "$*"; }
trap 'rm -f "$OUTPUT"; [ "$FINISHED" -eq 1 ] || write_result false "It stopped unexpectedly. Its log is in the system journal."' EXIT

command -v curl >/dev/null 2>&1 || stop "curl is required but not installed. Install it with: sudo apt install curl"
[ -n "$SERVICE_USER" ] || stop "Could not read the server's account from $SLUG-server.service. Pass it with --user NAME."

# The release this script came from: deploy/ sits one level below it.
if ! install_backup_tools "$(dirname "$SCRIPT_DIR")" "$SERVICE_USER" | tee "$OUTPUT"; then
    reason=$(sed -n 's/^.*ERROR: //p' "$OUTPUT" | tail -n 1)
    write_result false "${reason:-Bootable backups were not set up.}"
    fail "Bootable backups were NOT set up (see above)."
fi

write_result true ""
say "Bootable backups are ready. Turn them on in System Settings → Advanced Features →"
say "Server: Bootable Backups, then choose a disk on the Backup card."
