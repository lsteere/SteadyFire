#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# @SLUG@-os-update — install the operating system's updates
# ============================================================================
# Installed root-owned to /usr/local/sbin/@SLUG@-os-update by deploy/_lib.sh
# (ensure_os_updates), which replaces @SLUG@ on the way, and run ONLY as the
# oneshot unit of the same name, which the server starts
# (server/classes/host/OsUpdates.js). It never restarts the machine: it says
# whether one is needed, and the server decides.
#
# One run:
#   1. on the first run, install unattended-upgrades and needrestart — so a
#      machine whose owner never switches updates on is left as it was
#   2. apt-get update, then unattended-upgrade with EVERY origin allowed (the
#      Raspberry Pi's kernel and firmware included), keeping a changed config
#      file rather than asking (--force-confold)
#   3. needrestart, once, restarting the services still running old libraries
#   4. write the result to /var/lib/@SLUG@/os-update.json
#
# ★ A PERSON'S OWN apt IS LEFT ALONE. Our choices travel in this run's
# environment and a private APT_CONFIG, never in /etc/apt: Debian's own nightly
# run stays off unless someone had it on, and needrestart only LISTS services
# for a person running apt by hand (its conf.d file below, written only when
# this script installed it).
#
# ★ The unit has RefuseManualStop=yes, which needrestart reads as "never
# restart this", so it cannot kill the run it is part of. It may restart the
# server itself, which picks the run back up.
#
# The result file, world-readable, replaced whole:
#   { "started_at", "finished_at" (absent while running), "ok", "code",
#     "message", "packages": [{ "name", "from", "to" }], "reboot_required" }
# Package names and versions cannot hold a quote or a backslash (Debian policy),
# and every message is one of this script's own, so nothing here needs escaping.
# ============================================================================
set -u

STATE_DIR=/var/lib/@SLUG@
STATUS="$STATE_DIR/os-update.json"
NR_CONF=/etc/needrestart/conf.d/50-@SLUG@.conf

export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export DEBIAN_FRONTEND=noninteractive
export APT_LISTCHANGES_FRONTEND=none
export LC_ALL=C

STARTED=$(date -u +%Y-%m-%dT%H:%M:%SZ)
PACKAGES_JSON="[]"
REBOOT=false

mkdir -p "$STATE_DIR"

# write_status <finished: true|false> <ok> <code> <message>
write_status() {
    local finished="$1" ok="$2" code="$3" message="$4" tmp
    tmp=$(mktemp "$STATE_DIR/.os-update.XXXXXX")
    {
        printf '{\n  "started_at": "%s",\n' "$STARTED"
        [ "$finished" = true ] && printf '  "finished_at": "%s",\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
        printf '  "ok": %s,\n  "code": "%s",\n  "message": "%s",\n' "$ok" "$code" "$message"
        printf '  "packages": %s,\n  "reboot_required": %s\n}\n' "$PACKAGES_JSON" "$REBOOT"
    } > "$tmp"
    chmod 0644 "$tmp"
    mv -f "$tmp" "$STATUS"
}

finish() {
    write_status true "$1" "$2" "$3"
    echo "$3"
    exit 0
}

installed() {
    dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'install ok installed'
}

# Every installed package and its version, sorted for join. binary:Package
# carries the architecture where two are installed (libc6:armhf beside libc6),
# so no name appears twice.
snapshot() {
    dpkg-query -W -f='${binary:Package}\t${Version}\n' 2>/dev/null | sort -t "$(printf '\t')" -k1,1
}

write_status false false running "Installing updates."

command -v apt-get >/dev/null 2>&1 \
    || finish false no_apt "This system does not install its software with apt."

# ★ A source that cannot be reached does not stop the others' updates: the
# run installs what it found, then ends failed, saying so (a stale source in
# /etc/apt would otherwise block every update for good).
apt-get update -q
update_rc=$?

# ── 1. The two tools, on the first run ──────────────────────────────────────
missing=()
installed unattended-upgrades || missing+=(unattended-upgrades)
installed needrestart         || missing+=(needrestart)
if [ ${#missing[@]} -gt 0 ]; then
    # Installed fresh, unattended-upgrades switches Debian's own nightly run on
    # (20auto-upgrades). That would be a second clock, still running with the
    # switch in System Settings off — so it is asked to leave it off.
    case " ${missing[*]} " in *" unattended-upgrades "*)
        echo 'unattended-upgrades unattended-upgrades/enable_auto_updates boolean false' | debconf-set-selections ;;
    esac
    if ! NEEDRESTART_SUSPEND=1 apt-get install -y -q --no-install-recommends "${missing[@]}"; then
        [ "$update_rc" -eq 0 ] \
            || finish false update_failed "Could not reach the servers the updates come from."
        finish false prepare_failed "Could not install the updater (${missing[*]})."
    fi
    case " ${missing[*]} " in *" needrestart "*)
        mkdir -p "$(dirname "$NR_CONF")"
        printf '%s\n' \
            "# Installed by @SLUG@ when it installed needrestart. Remove it to choose for yourself." \
            "# Lists the services an upgrade left on old libraries, for a person running apt" \
            "# by hand; restarts nothing. The automatic updates restart them (NEEDRESTART_MODE=a)." \
            "\$nrconf{restart} = 'l';" > "$NR_CONF" ;;
    esac
fi

# ── 2. The updates ──────────────────────────────────────────────────────────
before=$(snapshot)

conf=$(mktemp)
trap 'rm -f "$conf"' EXIT
cat > "$conf" <<'EOF'
Unattended-Upgrade::Origins-Pattern { "origin=*"; };
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::OnlyOnACPower "false";
Unattended-Upgrade::Skip-Updates-On-Metered-Connections "false";
Dpkg::Options { "--force-confdef"; "--force-confold"; };
EOF

# needrestart held back for the whole run and asked once at the end, rather
# than after every package unattended-upgrade installs.
NEEDRESTART_SUSPEND=1 APT_CONFIG="$conf" unattended-upgrade -v
upgrade_rc=$?

after=$(snapshot)
changed=$(join -t "$(printf '\t')" -a 2 -e '-' -o '0,1.2,2.2' <(printf '%s\n' "$before") <(printf '%s\n' "$after") \
          | awk -F'\t' '$2 != $3')
if [ -n "$changed" ]; then
    PACKAGES_JSON=$(printf '%s\n' "$changed" | awk -F'\t' '
        BEGIN { printf "[" }
        { printf "%s{ \"name\": \"%s\", \"from\": \"%s\", \"to\": \"%s\" }", (NR > 1 ? ", " : ""), $1, ($2 == "-" ? "" : $2), $3 }
        END { printf "]" }')
fi

# ── 3. Services still running old libraries ────────────────────────────────
if [ -n "$changed" ] && command -v needrestart >/dev/null 2>&1; then
    NEEDRESTART_MODE=a needrestart -r a </dev/null || echo "needrestart could not restart every service."
fi

# ── Does the machine need a restart? ────────────────────────────────────────
# A kernel package's postinst runs /etc/kernel/postinst.d, where
# unattended-upgrades put the hook that writes reboot-required. The Pi's
# firmware takes effect only on a restart, so its packages say so too.
# ⚠ NOT needrestart's own kernel check: Pi OS keeps a second kernel flavour
# installed for older boards (rpi-v8 beside rpi-2712), and needrestart reads the
# other flavour as a newer kernel (KSTA 3) — every run asked for a restart (dev
# Pi, 2026-11-25, 6.18.60+rpt-rpi-2712 running, 6.18.60+rpt-rpi-v8 "expected").
[ -e /run/reboot-required ] && REBOOT=true
if printf '%s\n' "$changed" | grep -qE '^(raspi-firmware|rpi-eeprom)(:[^[:space:]]+)?'$'\t'; then
    REBOOT=true
fi

if [ "$upgrade_rc" -ne 0 ]; then
    finish false upgrade_failed "Some updates could not be installed. The details are in /var/log/unattended-upgrades."
fi
if [ "$update_rc" -ne 0 ]; then
    finish false update_failed "Some of the servers the updates come from could not be reached, so not every update was found. Running apt-get update in a terminal names them."
fi
finish true ok "Updates installed."
