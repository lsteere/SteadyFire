#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/uninstall.sh — take the server off this machine
# ============================================================================
#   sudo bash /opt/steadyfire/current/deploy/uninstall.sh
#
# Shows what goes and what stays, asks once, then removes it. Your data (the
# database, settings, passwords, Matter keys, your own sounds) STAYS unless
# asked: installing again picks up where this left off.
#
# Options:
#   --delete-data     delete your data too. Cannot be undone.
#   --border-router   remove the Thread border router as well, if this server
#                     installed it. Without this it stays and keeps running:
#                     other apps may be using its Thread network.
#   --yes             do not ask
#
# ★★ EXACT NAMES, never a wildcard, in the directories the system shares: a file
# of the owner's own may start with our name (/etc/sudoers.d/steadyfire-dev).
# test/uninstall.test.js fails when a deploy script puts something on the
# machine that this file does not name.
#
# ★ THE INSTALL IS THE ONE THIS FILE IS IN, read from its own path, and the
# server's unit must agree. There is no --prefix: a wrong one would delete
# something else.
#
# ★ SAFE TO RUN AGAIN after a run that died: every step passes over what is
# already gone, and the releases, this file among them, go last.
#
# Left on purpose: packages apt installed (unattended-upgrades, needrestart,
# iptables, ipset), IPv6 on the network connections, Bluetooth switched on, the
# system journal's own files, and the backup disks.
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
# shellcheck source=deploy/_lib.sh
. "$SCRIPT_DIR/_lib.sh"

DELETE_DATA=0
BORDER_ROUTER=0
ASSUME_YES=0

SERVER_UNIT="/etc/systemd/system/$SLUG-server.service"
OTBR_DEFAULTS="/etc/default/otbr-agent"

# What inspect() finds.
NODE_BIN=""        # the server's own Node.js
MATTER_DEVICES=0   # how many are paired to this server
OTHER_DATABASE=""  # a database kept outside PREFIX, which is never touched
OTBR_HERE=0        # there is a border router on this machine
OTBR_OURS=0        # ... and it is the one setup-otbr.sh installed
OTBR_BUNDLE=""     # ... with its networking scripts here
OTBR_BRIDGED=0     # ... and it reaches its radio through our bridge program

# ----------------------------------------------------------------------------
# find_install — PREFIX, or a refusal. Everything deleted hangs off it.
# ----------------------------------------------------------------------------
find_install() {
    local workdir homes
    PREFIX=${SCRIPT_DIR%/releases/*/deploy}
    [ "$PREFIX" != "$SCRIPT_DIR" ] && [ -L "$PREFIX/current" ] \
        || fail "This copy of uninstall.sh is not inside an installed release, so there is nothing for it to remove."
    # At least two levels down, nobody's home directory, and not a source checkout.
    homes=$(getent passwd | cut -d: -f6)
    [[ "$PREFIX" == /*/?* ]] && [ ! -e "$PREFIX/.git" ] && ! grep -qxF -- "$PREFIX" <<< "$homes" \
        || fail "$PREFIX does not look like a folder made for $BRAND. Nothing was removed."

    [ -f "$SERVER_UNIT" ] || return 0
    workdir=$(awk -F= '/^WorkingDirectory=/ {print $2; exit}' "$SERVER_UNIT")
    [ "$workdir" = "$PREFIX/current/server" ] \
        || fail "The $BRAND service on this machine runs from $workdir, not from $PREFIX. Run that install's own uninstall.sh."
}

# ----------------------------------------------------------------------------
# refuse_while_busy — each of these changes the machine as root, and taking its
# files away half-way would leave it half done. A oneshot reads "activating"
# for as long as it runs, so `is-active` would miss it.
# ----------------------------------------------------------------------------
refuse_while_busy() {
    local unit
    for unit in "$SLUG-update" "$SLUG-os-update" "$SLUG-otbr-install" "$SLUG-otbr-update" "$SLUG-backup-setup"; do
        case "$(systemctl show -p ActiveState --value "$unit.service" 2>/dev/null || true)" in
            active|activating|deactivating|reloading)
                fail "$unit.service is running. Wait for it to finish, then run this again." ;;
        esac
    done
    if update_run_unfinished; then
        fail "A server update has not finished. Finish it first with: sudo $UPDATE_TOOL_BIN --recover --prefix $PREFIX"
    fi
    if [ -e "/run/$SLUG-backup/lock" ] && ! flock -n "/run/$SLUG-backup/lock" true; then
        fail "A backup is running. Wait for it to finish, then run this again."
    fi
}

# ----------------------------------------------------------------------------
# inspect — what is here, for the plan and the choices. Changes nothing.
# ----------------------------------------------------------------------------
inspect() {
    local line version

    [ ! -f "$SERVER_UNIT" ] || NODE_BIN=$(awk '/^ExecStart=/ {sub(/^ExecStart=/, ""); print $1; exit}' "$SERVER_UNIT")
    [ -x "$NODE_BIN" ] || NODE_BIN="$NODE_HOME/bin/node"
    [ -x "$NODE_BIN" ] || NODE_BIN=$(command -v node || true)

    # As the account that owns the data: opened as root, SQLite can leave files
    # of root's beside the database that the server could not then open. What
    # cannot be read is not reported, and never stops an uninstall.
    if [ -n "$NODE_BIN" ] && [ -f "$PREFIX/config.json" ]; then
        while IFS= read -r line; do
            case "$line" in
                matter=*)   MATTER_DEVICES=${line#matter=} ;;
                database=*) OTHER_DATABASE=${line#database=} ;;
            esac
        done < <(runuser -u "$(install_owner)" -- "$NODE_BIN" --no-warnings -e '
            const fs = require("fs"), path = require("path");
            const prefix = process.argv[1];
            const Db_ = JSON.parse(fs.readFileSync(prefix + "/config.json", "utf8")).db ?? {};
            if (!String(Db_.type).toLowerCase().startsWith("sqlite")) {
                console.log("database=" + Db_.type + " database " + (Db_.database ?? ""));
                process.exit(0);
            }
            // Relative to the server, as at boot.
            const file = path.resolve(prefix + "/current/server", Db_.path || "./data/auto.db");
            if (!fs.realpathSync(file).startsWith(prefix + "/")) console.log("database=" + file);
            const { DatabaseSync } = require("node:sqlite");
            const Sqlite = new DatabaseSync(file, { readOnly: true });
            const Row_ = Sqlite.prepare("SELECT COUNT(*) AS n FROM node WHERE protocol = ?").get("Matter");
            console.log("matter=" + Row_.n);
        ' "$PREFIX" 2>/dev/null || true)
    fi

    [ -x /usr/sbin/otbr-agent ] || return 0
    OTBR_HERE=1
    if grep -qs -- "$SLUG-thread-radio-bridge" "$OTBR_DEFAULTS"; then OTBR_BRIDGED=1; fi
    if [ -f "/var/lib/$SLUG/otbr-version" ] || [ -f "/var/lib/$SLUG/otbr-built-ref" ]; then
        OTBR_OURS=1
        version=$(cat "/var/lib/$SLUG/otbr-version" 2>/dev/null || true)
        for line in "/usr/local/lib/$SLUG/otbr/otbr-$version-linux-"*; do
            if [ -n "$version" ] && [ -f "$line/script/host-setup" ]; then OTBR_BUNDLE="$line"; fi
        done
        # The record outlives a border router built by hand over ours, so the
        # programs themselves have to be the ones we installed.
        if [ -n "$OTBR_BUNDLE" ]; then
            for line in otbr-agent ot-ctl; do
                [ -e "/usr/sbin/$line" ] || continue
                cmp -s "$OTBR_BUNDLE/sbin/$line" "/usr/sbin/$line" || OTBR_OURS=0
            done
        fi
    fi
}

check_border_router() {
    [ "$BORDER_ROUTER" -eq 1 ] || return 0
    [ "$OTBR_HERE" -eq 1 ] || fail "There is no Thread border router on this machine. Run this again without --border-router."
    [ "$OTBR_OURS" -eq 1 ] \
        || fail "The Thread border router on this machine is not the one $BRAND installs, so it has to be removed the way it was installed. Run this again without --border-router."
    [ -n "$OTBR_BUNDLE" ] \
        || fail "The scripts that undo the border router's network settings are missing. Put them back with: sudo bash $PREFIX/current/deploy/setup-otbr.sh --update --prefix $PREFIX   Then run this again."
}

# ----------------------------------------------------------------------------
# The plan, and the one question
# ----------------------------------------------------------------------------
show_plan() {
    say "This removes $BRAND from this machine:"
    say "  - the server, its services, and the tools and settings it added to the system"
    [ ! -d "$PREFIX/piper-venv" ] || say "  - voice alerts (Piper and its voices)"
    [ "$BORDER_ROUTER" -eq 0 ]    || say "  - the Thread border router and its network settings"
    [ "$DELETE_DATA" -eq 0 ]      || say "  - YOUR DATA in $PREFIX: the database, settings, passwords and Matter keys. This cannot be undone."
    if [ "$DELETE_DATA" -eq 1 ] && [ "$BORDER_ROUTER" -eq 1 ]; then
        say "  - every Thread network saved on this machine, including any from before $BRAND. Devices on them have to join another network."
    fi

    say "This stays:"
    [ "$DELETE_DATA" -eq 1 ]      || say "  - your data, in $PREFIX. Installing $BRAND again picks up where you left off."
    [ -z "$OTHER_DATABASE" ]      || say "  - the database, which is kept elsewhere: $OTHER_DATABASE"
    if [ "$OTBR_HERE" -eq 1 ] && [ "$BORDER_ROUTER" -eq 0 ]; then
        say "  - the Thread border router. Other apps may be using its network."
    fi
    if [ "$BORDER_ROUTER" -eq 1 ] && [ "$DELETE_DATA" -eq 0 ]; then
        say "  - the Thread network saved on this machine, for a border router installed here later"
    fi
    say "  - backup disks, and system packages added with apt"

    if [ "$DELETE_DATA" -eq 1 ] && [ "$MATTER_DEVICES" -gt 0 ]; then
        say ""
        say "WARNING: Matter devices paired to this server: $MATTER_DEVICES. They are not told that it is going."
        say "         One that is paired to no other app needs a factory reset before it can be added anywhere."
        say "         To unpair them first, answer no. Then, in the app: System Settings -> Protocol Adapters ->"
        say "         Matter, switch off Enable Matter, and choose Unpair and forget."
    fi
    say ""
}

confirm() {
    local answer=""
    [ "$ASSUME_YES" -eq 0 ] || return 0
    [ -t 0 ] || fail "There is no terminal to ask on. Add --yes to go ahead without being asked. Nothing was removed."
    read -r -p "[$SLUG] Go ahead? [y/N] " answer || true
    case "$answer" in
        y|Y|yes|Yes|YES) ;;
        *) say "Nothing was removed."; exit 0 ;;
    esac
}

# ----------------------------------------------------------------------------
# Removal
# ----------------------------------------------------------------------------

# remove_except <dir> <name>... — everything in one of OUR directories but the
# names given, and the directory itself once it is empty.
remove_except() {
    local dir="$1" entry keep
    shift
    [ -d "$dir" ] || return 0
    while IFS= read -r -d '' entry; do
        for keep in "$@"; do
            [ "${entry##*/}" != "$keep" ] || continue 2
        done
        rm -rf -- "$entry"
    done < <(find "$dir" -mindepth 1 -maxdepth 1 -print0)
    rmdir -- "$dir" 2>/dev/null || true
}

stop_server() {
    say "Stopping the server ..."
    if [ -f "$SERVER_UNIT" ]; then systemctl disable --now "$SLUG-server.service"; fi
    if [ -f "/etc/systemd/system/$SLUG-wifi-reconnect.timer" ]; then systemctl disable --now "$SLUG-wifi-reconnect.timer"; fi
    if [ -f "/etc/systemd/system/$SLUG-update-recover.service" ]; then systemctl disable "$SLUG-update-recover.service"; fi
}

# Only a speech service that runs from this install.
remove_voice() {
    local unit=/etc/systemd/system/piper-tts.service
    [ -f "$unit" ] && [ "$(awk -F= '/^WorkingDirectory=/ {print $2; exit}' "$unit")" = "$PREFIX/voices" ] || return 0
    say "Removing voice alerts ..."
    systemctl disable --now piper-tts.service
    rm -f "$unit"
}

# The machine's networking is undone by upstream's own uninstall functions, from
# the bundle whose install functions set it up (script/host-setup), so the two
# always match. They are read from inside the bundle, and _initrc finds it from
# $0. PLATFORM only names the system; asking for it needs lsb_release.
remove_border_router() {
    local file
    say "Removing the Thread border router ..."
    systemctl disable --now otbr-agent.service
    ( cd "$OTBR_BUNDLE" && env PLATFORM=linux OTBR_NFTABLES=0 bash -c '
        . script/_initrc
        for part in _border_routing _otbr _ipforward _nat64 _dhcpcd _systemd_networkd _rt_tables _firewall; do
            . "script/$part"
        done
        for undo in border_routing systemd_networkd dhcpcd nat64 rt_tables ipforward firewall; do
            "${undo}_uninstall" || true
        done' "$OTBR_BUNDLE/script/host-setup" ) >/dev/null 2>&1 < /dev/null || true
    for file in /etc/sysctl.d/60-otbr-accept-ra.conf /etc/sysctl.d/60-otbr-ip-forward.conf \
                /etc/init.d/otbr-firewall /etc/init.d/otbr-nat44; do
        [ ! -e "$file" ] || say "WARNING: could not remove $file, part of the border router's network settings."
    done
    # Upstream adds these two lines on every install and never removes them, in a
    # file it makes when there is none.
    if [ -f /etc/sysctl.conf ]; then
        sed -i '/^# OpenThread configuration$/{N;/\nnet\.core\.optmem_max=65536$/d}' /etc/sysctl.conf
        grep -q '[^[:space:]]' /etc/sysctl.conf || rm -f /etc/sysctl.conf
    fi
    # Upstream takes its line out of rt_tables, and leaves the file it made empty
    # with a backup beside it. Either goes only when it holds nothing else.
    for file in /etc/iproute2/rt_tables /etc/iproute2/rt_tables.bak; do
        [ -f "$file" ] || continue
        grep -qvE '^[[:space:]]*(88[[:space:]]+openthread[[:space:]]*)?$' "$file" || rm -f "$file"
    done

    rm -f "/etc/systemd/system/otbr-agent.service.d/$SLUG-thread-radio.conf"
    rmdir /etc/systemd/system/otbr-agent.service.d 2>/dev/null || true
    rm -f /etc/systemd/system/otbr-agent.service "$OTBR_DEFAULTS" /usr/sbin/otbr-agent /usr/sbin/ot-ctl
    # The Thread network itself, with its key: data, like the rest.
    if [ "$DELETE_DATA" -eq 1 ]; then rm -rf /var/lib/thread; fi
    OTBR_HERE=0
}

# Everything ensure_host, install.sh and the optional setup scripts put outside
# PREFIX. One name a line: test/uninstall.test.js reads them here.
remove_from_system() {
    # What a border router that stays still needs: its licenses and record of
    # being ours, and for a network radio the program that reaches the radio,
    # which may run on our Node.js.
    local lib_keep=() state_keep=()
    if [ "$OTBR_HERE" -eq 1 ] && [ "$OTBR_OURS" -eq 1 ]; then
        lib_keep+=(otbr)
        state_keep+=(otbr-version otbr-built-ref)
    fi
    if [ "$OTBR_HERE" -eq 1 ] && [ "$OTBR_BRIDGED" -eq 1 ]; then
        lib_keep+=(thread-radio)
        state_keep+=(thread-radio-address)
        if grep -qsF -- "$NODE_HOME/" "/usr/local/sbin/$SLUG-thread-radio-bridge"; then lib_keep+=(node); fi
    else
        rm -f "/usr/local/sbin/$SLUG-thread-radio-bridge"
    fi

    say "Removing what $BRAND added to the system ..."
    rm -f "/etc/sudoers.d/$SLUG" \
          "/etc/sudoers.d/$SLUG-backup"
    rm -f "/etc/systemd/system/$SLUG-server.service" \
          "/etc/systemd/system/$SLUG-wifi-reconnect.service" \
          "/etc/systemd/system/$SLUG-wifi-reconnect.timer" \
          "/etc/systemd/system/$SLUG-os-update.service" \
          "/etc/systemd/system/$SLUG-otbr-install.service" \
          "/etc/systemd/system/$SLUG-otbr-update.service" \
          "/etc/systemd/system/$SLUG-backup-setup.service" \
          "/etc/systemd/system/$SLUG-update.service" \
          "/etc/systemd/system/$SLUG-update-recover.service"
    rm -f "/usr/local/sbin/$SLUG-wifi-reconnect" \
          "/usr/local/sbin/$SLUG-os-update" \
          "/usr/local/sbin/$SLUG-thread-radio" \
          "/usr/local/sbin/$SLUG-backup" \
          "/usr/local/sbin/$SLUG-update"
    rm -f "/etc/sysctl.d/60-thread-routes.conf" \
          "/etc/systemd/journald.conf.d/60-$SLUG-persistent.conf" \
          "/etc/needrestart/conf.d/50-$SLUG.conf"
    if [ -f "/etc/udev/rules.d/90-$SLUG-backup.rules" ]; then
        rm -f "/etc/udev/rules.d/90-$SLUG-backup.rules"
        udevadm control --reload-rules 2>/dev/null || true
    fi
    remove_except "/usr/local/lib/$SLUG" "${lib_keep[@]}"
    remove_except "/var/lib/$SLUG" "${state_keep[@]}"
    systemctl daemon-reload
    systemctl reset-failed "$SLUG-server.service" 2>/dev/null || true
}

# The program, and with --delete-data everything. The releases go last: this
# file is in one, and a run that dies before then can be run again.
remove_install() {
    local name
    if [ "$DELETE_DATA" -eq 1 ]; then
        say "Deleting your data ..."
        remove_except "$PREFIX" current releases
    else
        # A snapshot marked KEPT is the good copy of the data after an update
        # that could not be put back; any other is a second copy of it.
        [ -e "$PREFIX/update-snapshot/KEPT" ] || rm -rf -- "$PREFIX/update-snapshot"
        for name in piper-venv piper.env voices ot-br-posix update-request.json \
                    "$SLUG-server.ready" "$SLUG-server.pid"; do
            rm -rf -- "${PREFIX:?}/$name"
        done
    fi
    say "Removing the program ..."
    rm -f -- "$PREFIX/current"
    rm -rf -- "$PREFIX/releases"
    rmdir -- "$PREFIX" 2>/dev/null || true
}

# ----------------------------------------------------------------------------
# All in functions, called on the last line: bash has read the whole file by
# then, and this deletes the file it is running from.
# ----------------------------------------------------------------------------
main() {
    while [ $# -gt 0 ]; do
        case "$1" in
            --delete-data)   DELETE_DATA=1;   shift ;;
            --border-router) BORDER_ROUTER=1; shift ;;
            --yes)           ASSUME_YES=1;    shift ;;
            -h|--help)       sed -n '5,20p' "$SCRIPT_DIR/uninstall.sh"; exit 0 ;;
            *)               fail "Unknown option: $1" ;;
        esac
    done

    [ "$(id -u)" -eq 0 ] || fail "Run with sudo: sudo bash $SCRIPT_DIR/uninstall.sh"
    command -v systemctl >/dev/null 2>&1 || fail "systemd is required (systemctl not found)."
    cd /
    find_install
    take_update_lock
    refuse_while_busy
    inspect
    check_border_router
    show_plan
    confirm

    trap 'say "The uninstall stopped before it finished. Run it again to carry on." >&2' ERR
    set -E
    stop_server
    remove_voice
    if [ "$BORDER_ROUTER" -eq 1 ]; then remove_border_router; fi
    remove_from_system
    remove_install
    trap - ERR

    say ""
    say "$BRAND is removed. A few network settings last until this machine next restarts."
    if [ -d "$PREFIX" ]; then
        if [ "$DELETE_DATA" -eq 1 ]; then
            say "WARNING: something is still in $PREFIX. Look in it, then delete it with: sudo rm -rf $PREFIX"
        else
            say "Your data is in $PREFIX. To delete it later: sudo rm -rf $PREFIX"
        fi
    fi
    if [ "$OTBR_HERE" -eq 1 ]; then
        say "The Thread border router is still installed. To switch it off: sudo systemctl disable --now otbr-agent"
    fi
}

main "$@"
exit 0
