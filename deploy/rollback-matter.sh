#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# Put this server back on the release before the move off matterjs-server.
#
#   sudo bash /opt/steadyfire/current/deploy/rollback-matter.sh [--to VERSION]
#
# Undoes what server/classes/protocol/matter/MatterMove.js did, from the copy it
# kept. Changes made since the move are lost: settings, schedules, anything in the
# database, and any device paired since, which would have to be paired again.
# ============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
. "$SCRIPT_DIR/_lib.sh"

PREFIX="$(dirname "$(dirname "$(dirname "$SCRIPT_DIR")")")"
TO=""
while [ $# -gt 0 ]; do
    case "$1" in
        --to) TO="$2"; shift 2 ;;
        *)    fail "Unknown option: $1" ;;
    esac
done

[ "$(id -u)" -eq 0 ] || fail "Run this with sudo."

CURRENT="$(basename "$(readlink -f "$PREFIX/current")")"
BACKUP="$PREFIX/migration-backup-$CURRENT"
[ -d "$BACKUP" ] || fail "No copy at $BACKUP, so this server was not moved by $CURRENT."
[ -d "$PREFIX/matterjs-server" ] || fail "$PREFIX/matterjs-server is gone, so there is nothing to go back to."
[ -f /etc/systemd/system/matterjs-server.service ] || fail "The matterjs-server unit is gone, so there is nothing to go back to."

# The release the move left, which it wrote into the backup. Only a backup from
# before that record guesses the newest other release, and a leftover newer
# release fools the guess: it once landed on a test build that runs Matter itself.
if [ -z "$TO" ] && [ -f "$BACKUP/from-release" ]; then
    TO="$(tr -d '[:space:]' < "$BACKUP/from-release")"
fi
if [ -z "$TO" ]; then
    TO="$(ls "$PREFIX/releases" | grep -vxF "$CURRENT" | sort -V | tail -n1 || true)"
fi
[ -n "$TO" ] && [ -d "$PREFIX/releases/$TO" ] || fail "No earlier release to go back to (looked for '${TO:-any}')."
[ "$TO" != "$CURRENT" ] || fail "$TO is the release running now, so there is nothing to go back to."

# The Migrator's copy from just before this release's migrations ran.
DB_COPY="$(ls -t "$PREFIX"/data/auto.db.bak-* 2>/dev/null | head -n1 || true)"

say "This puts the server back on $TO, using $BACKUP."
say "Database restored from: ${DB_COPY:-NO COPY FOUND, the old release may refuse to start}"
say "Anything changed since the update is lost, including devices paired since."
read -r -p "Type yes to go ahead: " ANSWER
[ "$ANSWER" = "yes" ] || fail "Nothing changed."

OWNER=$(stat -c %U "$PREFIX")

say "Stopping $SLUG-server..."
systemctl stop "$SLUG-server.service"

if [ -d "$PREFIX/matter_data/fabric" ] && [ ! -d "$PREFIX/matter_data/server-1-fff1" ]; then
    mv "$PREFIX/matter_data/fabric" "$PREFIX/matter_data/server-1-fff1"
fi
for name in config.json .env; do
    if [ -f "$BACKUP/$name" ]; then
        cp -p "$BACKUP/$name" "$PREFIX/$name"
        chown "$OWNER": "$PREFIX/$name"
    fi
done
if [ -n "$DB_COPY" ]; then
    # What the running server left beside the database belongs to the one replaced.
    rm -f "$PREFIX/data/auto.db-wal" "$PREFIX/data/auto.db-shm"
    cp -p "$DB_COPY" "$PREFIX/data/auto.db"
    chown "$OWNER": "$PREFIX/data/auto.db"
fi

ln -sfn "$PREFIX/releases/$TO" "$PREFIX/current"

# That release's own unit and sudoers rule, which name the service again.
bash -c '. "$0"; PREFIX="$1"; converge_host "$2"' \
    "$PREFIX/releases/$TO/deploy/_lib.sh" "$PREFIX" "$PREFIX/releases/$TO"
systemctl daemon-reload

say "Starting matterjs-server and $SLUG-server..."
# Restart, not `enable --now`, which leaves a running one alone: it may have been
# started beside a release that holds its storage locks, and keeps their failures.
systemctl enable matterjs-server.service
systemctl restart matterjs-server.service
systemctl start "$SLUG-server.service"

# ★ The release stepped off goes, or updating again is refused: the updater now
# running is $TO's, whose unpack_release will not replace a release folder that
# exists. It holds only tarball content, and this script is its last user (bash
# reads on from the open file, so removing it under a running script is safe).
rm -rf "${PREFIX:?}/releases/$CURRENT"

say "Back on $TO. Check that devices come online. Updating again would move this server again."
say "$BACKUP was kept. Remove it once you are sure: it holds the Wi-Fi password and the Thread key."
