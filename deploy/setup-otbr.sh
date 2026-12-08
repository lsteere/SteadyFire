#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/setup-otbr.sh — install the optional Thread border router
# ============================================================================
#   sudo bash setup-otbr.sh
#
# A Thread border router of this server's own is OPTIONAL and deliberately NOT
# part of install.sh. A server reaches Thread devices just as well through any
# other border router on the LAN (another server, Apple, Google), and installing
# one changes the machine's networking: IPv6 forwarding, router adverts,
# firewall and NAT rules. Whoever plugs a Thread radio into this machine runs
# this once.
#
# Builds OpenThread Border Router (ot-br-posix) from upstream at a pinned
# commit, runs it as a supervised otbr-agent.service on the radio, and leaves it
# running with NO network. The app's Thread card (Matter Config) then starts a
# new network on it, or joins one.
#
# Options:
#   --prefix DIR   install root (default /opt/steadyfire); the source is kept
#                  in DIR/ot-br-posix
#   --radio PATH   the radio (default: the radio already named in
#                  /etc/default/otbr-agent, else the only device in
#                  /dev/serial/by-id)
#   --baud N       the radio's speed, with --radio or a USB radio found here
#                  (default 460800: the SONOFF Dongle Lite MG21, and OTBR's
#                  own default)
#   --infra IF     the LAN interface (default: the one with the default route)
#   --no-start     install, but leave the border router off
#
# Running it again rebuilds only when the pinned commit has changed. The unit
# is rewritten every time. ★ The radio is KEPT: /etc/default/otbr-agent is the
# one record of which radio this server drives, so a run without --radio keeps
# the radio named there, exactly as written, whatever kind it is. --radio
# changes it. A USB radio is looked for only when none is named, so running it
# again is also how to start the border router once a radio is plugged in.
# ★ OFF IS DISABLED, never masked: with no radio, with --no-start, or when the
# radio does not answer, the border router is installed, disabled and stopped,
# which the server reads as not in use here rather than as down. With no radio
# the options line names none, which is how "none" is written (D14). The app's
# Thread card chooses the radio (the $SLUG-thread-radio chooser this installs).
#
# ⚠ OTBR's bootstrap installs bind9 and rsyslog. Neither is needed: OpenThread
# forwards Thread devices' DNS to this machine's own resolver, the journal
# already keeps the logs, and bind9 answers DNS on every address the machine
# has. Both are removed again, unless they were installed before this ran.
#
# ⚠ OpenThread Border Router is BSD-3-Clause. It is built HERE, from upstream,
# at the operator's direction. This project never redistributes it, and talks
# to it only over its loopback REST API. See THIRD_PARTY_LICENSES.md.
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/_lib.sh
. "$SCRIPT_DIR/_lib.sh"

# The commit every server builds: the one the server's REST client was measured
# against (server/classes/host/ThreadBorderRouter.js). Change it deliberately.
OTBR_REPO="https://github.com/openthread/ot-br-posix"
OTBR_REF="563d4381c34e69d8552e97933eefe32138ffd176"

PREFIX="/opt/$SLUG"
RADIO=""
BAUD=460800
BAUD_GIVEN=0
INFRA=""
NO_START=0

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)   PREFIX="$2"; shift 2 ;;
        --radio)    RADIO="$2";  shift 2 ;;
        --baud)     BAUD="$2";   BAUD_GIVEN=1; shift 2 ;;
        --infra)    INFRA="$2";  shift 2 ;;
        --no-start) NO_START=1;  shift ;;
        -h|--help)  sed -n '5,53p' "$0"; exit 0 ;;
        *)          fail "Unknown option: $1" ;;
    esac
done

[ "$(id -u)" -eq 0 ] || fail "Run with sudo: sudo bash setup-otbr.sh"
need systemctl "systemd is required to run the border router."
need git       "Install git with your package manager."
need curl      "curl is used to confirm the border router came up."
need ip        "iproute2 is needed to find the LAN interface."
[[ "$BAUD" =~ ^[0-9]+$ ]] || fail "--baud takes a number, e.g. 460800"

SRC="$PREFIX/ot-br-posix"
STATE_DIR="/var/lib/$SLUG"
BUILT_REF_FILE="$STATE_DIR/otbr-built-ref"
# Packages OTBR's bootstrap added that this machine did not have before. Kept
# in a file so a run that fails part-way still removes them on the next run.
ADDED_FILE="$STATE_DIR/otbr-added-packages"
UNIT="otbr-agent.service"
DEFAULTS="/etc/default/otbr-agent"
REST="http://127.0.0.1:8081"
mkdir -p "$STATE_DIR"

# ----------------------------------------------------------------------------
# The LAN interface: the one carrying the default route, not an assumed wlan0.
# ----------------------------------------------------------------------------
route_dev() { ip "$1" route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}'; }
if [ -z "$INFRA" ]; then
    INFRA=$(route_dev -4)
    [ -n "$INFRA" ] || INFRA=$(route_dev -6)
    [ -n "$INFRA" ] || fail "This machine has no default route, so its LAN interface is unknown. Pass it with --infra IF."
fi
[ -d "/sys/class/net/$INFRA" ] || fail "No such network interface: $INFRA"
say "LAN interface: $INFRA"

# ----------------------------------------------------------------------------
# The radio. RADIO_URL is what otbr-agent is given; RADIO_SHOWN names it in
# messages.
# ----------------------------------------------------------------------------
RADIO_URL=""
RADIO_SHOWN=""

# The radio already named in the defaults file, as its whole URL, into
# RADIO_URL. Kept exactly as written: a network radio's URL carries the bridge's
# arguments, and a hand-built server's may carry options this script never
# writes. Nothing named leaves RADIO_URL empty; more than one is refused.
read_kept_radio() {
    [ -r "$DEFAULTS" ] || return 0
    local opts word words found=()
    opts=$(grep -E '^[[:space:]]*OTBR_AGENT_OPTS=' "$DEFAULTS" | tail -n 1 || true)
    opts=${opts#*OTBR_AGENT_OPTS=}
    opts=${opts%"${opts##*[![:space:]]}"}
    opts=${opts#[\"\']}
    opts=${opts%[\"\']}
    # read -a splits on spaces without expanding a glob in the options.
    read -r -a words <<< "$opts"
    for word in "${words[@]}"; do
        case "$word" in spinel+*://*) found+=("$word") ;; esac
    done
    case ${#found[@]} in
        0) ;;
        1) RADIO_URL="${found[0]}" ;;
        *) printf '  %s\n' "${found[@]}" >&2
           fail "$DEFAULTS names more than one radio. Choose one with --radio PATH." ;;
    esac
    case "$RADIO_URL" in
        *'"'*|*\\*) fail "The radio named in $DEFAULTS cannot be read: $RADIO_URL. Choose one with --radio PATH." ;;
    esac
}

if [ -z "$RADIO" ]; then
    read_kept_radio
fi

if [ -n "$RADIO_URL" ]; then
    [ "$BAUD_GIVEN" -eq 0 ] || fail "--baud changes the speed of a radio given with --radio. To change this radio's speed, name it too: --radio PATH --baud N"
    # The part after the scheme and before the query: a device for a USB
    # radio, the program it runs for a bridged one.
    kept_path=${RADIO_URL#*://}
    kept_path=${kept_path%%\?*}
    RADIO_SHOWN="$kept_path"
    say "Radio: keeping the one already set, $RADIO_URL"
    # Not a failure: a bridged radio's device can exist only while its bridge
    # runs, and starting the border router below is what decides.
    [ -e "$kept_path" ] || say "WARNING: $kept_path is not there right now. The border router is started on it anyway."
fi

# Otherwise a USB radio, by its /dev/serial/by-id path, which survives a replug.
if [ -z "$RADIO_URL" ] && [ -z "$RADIO" ]; then
    RADIOS=()
    if [ -d /dev/serial/by-id ]; then
        for dev in /dev/serial/by-id/*; do [ -e "$dev" ] && RADIOS+=("$dev"); done
    fi
    case ${#RADIOS[@]} in
        0) say "No USB radio found. The border router is installed but left off until one is plugged in." ;;
        1) RADIO="${RADIOS[0]}" ;;
        *) printf '  %s\n' "${RADIOS[@]}" >&2
           fail "More than one USB serial device is plugged in. Choose the Thread radio with --radio PATH." ;;
    esac
fi
if [ -n "$RADIO" ]; then
    [ -e "$RADIO" ] || fail "No such device: $RADIO"
    case "$RADIO" in
        /dev/serial/by-id/*) ;;
        *) say "WARNING: $RADIO can change name when USB devices are replugged; its /dev/serial/by-id path cannot." ;;
    esac
    say "Radio: $RADIO at $BAUD baud"
    RADIO_URL="spinel+hdlc+uart://$RADIO?uart-baudrate=$BAUD"
    RADIO_SHOWN="$RADIO"
fi

# ----------------------------------------------------------------------------
# The server goes quiet while this runs. The build can use most of a small
# machine's memory, and the kernel's answer to running out is to kill the
# biggest process, which is the server. A border router installed but not yet
# running would also read to it as one that is down.
# ----------------------------------------------------------------------------
SERVER_UNIT="$SLUG-server.service"
SERVER_WAS_RUNNING=0
if systemctl is-active --quiet "$SERVER_UNIT"; then
    SERVER_WAS_RUNNING=1
    say "Stopping $BRAND while the border router is set up ..."
    systemctl stop "$SERVER_UNIT"
fi
restart_server() {
    if [ "$SERVER_WAS_RUNNING" -eq 1 ]; then
        say "Starting $BRAND again ..."
        systemctl start "$SERVER_UNIT" || true
    fi
}
trap restart_server EXIT

# A masked unit makes OTBR's own setup stop with an error, and a rendered unit
# file cannot be written over the mask's symlink.
systemctl unmask "$UNIT" >/dev/null 2>&1 || true

had_pkg() {
    command -v dpkg-query >/dev/null 2>&1 \
        && dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'install ok installed'
}

# ----------------------------------------------------------------------------
# Build, only when the pinned commit is not the one already built here.
# ----------------------------------------------------------------------------
if [ "$(cat "$BUILT_REF_FILE" 2>/dev/null || true)" = "$OTBR_REF" ] && [ -x /usr/sbin/otbr-agent ]; then
    say "OpenThread Border Router ${OTBR_REF:0:8} is already built."
else
    for pkg in bind9 rsyslog; do
        if ! had_pkg "$pkg" && ! grep -qx "$pkg" "$ADDED_FILE" 2>/dev/null; then
            echo "$pkg" >> "$ADDED_FILE"
        fi
    done

    # Built and run as root, so never from a checkout another account could edit.
    if [ -e "$SRC" ] && [ "$(stat -c %u "$SRC")" -ne 0 ]; then rm -rf "$SRC"; fi

    say "Fetching OpenThread Border Router ${OTBR_REF:0:8} into $SRC ..."
    [ -d "$SRC/.git" ] || git clone --quiet "$OTBR_REPO" "$SRC"
    git -C "$SRC" fetch --quiet origin
    git -C "$SRC" checkout --quiet --detach "$OTBR_REF"
    # Fetched in full here: OTBR's bootstrap fetches them shallowly and ignores
    # a failure (`|| true`), which on a commit behind upstream fails silently.
    git -C "$SRC" submodule update --init --recursive

    # Compile jobs that fit in memory: about 400 MB each, never more than CPUs.
    # A Pi 3 (905 MB) gets 2; without a cap it runs nproc + 2 and runs out.
    mem_mb=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo)
    jobs=$(( mem_mb / 400 ))
    [ "$jobs" -ge 1 ] || jobs=1
    [ "$jobs" -le "$(nproc)" ] || jobs=$(nproc)

    say "Installing build tools (OTBR's bootstrap) ..."
    ( cd "$SRC" && ./script/bootstrap ) || fail "OTBR's bootstrap failed (above)."
    say "Building with $jobs job(s). This takes about 25 minutes on a Raspberry Pi 3, less on anything newer ..."
    ( cd "$SRC" && INFRA_IF_NAME="$INFRA" \
        OTBR_OPTIONS="-DCMAKE_JOB_POOLS=otbr=$jobs -DCMAKE_JOB_POOL_COMPILE=otbr -DCMAKE_JOB_POOL_LINK=otbr" \
        ./script/setup ) || fail "The OTBR build failed (above). If it says Killed, it ran out of memory: run this again with fewer programs open."
    echo "$OTBR_REF" > "$BUILT_REF_FILE"
fi

# ----------------------------------------------------------------------------
# What the bootstrap added and nothing here needs. Only what it added.
# ----------------------------------------------------------------------------
if [ -s "$ADDED_FILE" ] && command -v apt-get >/dev/null 2>&1; then
    while read -r pkg; do
        [ -n "$pkg" ] && had_pkg "$pkg" || continue
        say "Removing $pkg (installed by OTBR's bootstrap, not needed here) ..."
        [ "$pkg" = bind9 ] && systemctl disable --now named >/dev/null 2>&1 || true
        # </dev/null: apt would otherwise read the rest of this loop's list.
        apt-get purge -y -qq "$pkg" >/dev/null </dev/null
        case "$pkg" in
            bind9)   rm -rf /var/cache/bind ;;
            rsyslog) rm -f /var/log/syslog /var/log/syslog.* ;;
        esac
    done < "$ADDED_FILE"
    rm -f "$ADDED_FILE"
fi

if ! ip -6 route show default 2>/dev/null | grep -q .; then
    say "WARNING: $INFRA has no IPv6 default route. Thread devices are reached over IPv6; check the network before going on."
fi

# ----------------------------------------------------------------------------
# The radio programs: the network radio bridge, and the chooser the app's
# Thread card runs. Every install and update puts them in place too; here as
# well, so a border router set up from a newer release has them at once.
# ----------------------------------------------------------------------------
ensure_thread_radio "$SCRIPT_DIR/.."

# ----------------------------------------------------------------------------
# The supervised unit, and the radio it runs on: with none, the options line
# names none.
# ----------------------------------------------------------------------------
render_unit "$UNIT" "$SCRIPT_DIR/.." "" "" ""
{
    echo "# Written by $BRAND setup-otbr.sh. The radio is chosen in the app's Thread card, or with --radio here."
    echo "OTBR_AGENT_OPTS=\"-I wpan0 -B $INFRA${RADIO_URL:+ $RADIO_URL} trel://$INFRA\""
    echo "OTBR_NO_AUTO_ATTACH=0"
} > "$DEFAULTS"
systemctl daemon-reload

# Off is disabled and stopped (see the top of this file).
switch_off() { systemctl disable --now "$UNIT" >/dev/null 2>&1 || true; }

if [ -z "$RADIO_URL" ] || [ "$NO_START" -eq 1 ]; then
    switch_off
    if [ -z "$RADIO_URL" ]; then
        say "Border router installed and left off: there is no radio yet. Plug in a USB Thread radio, then run this again:"
        say "  sudo bash $SCRIPT_DIR/setup-otbr.sh"
    else
        say "Border router installed and left off (--no-start), set to $RADIO_SHOWN."
    fi
    exit 0
fi

systemctl enable --quiet "$UNIT"
# --no-block: a network radio's drop-in has otbr-agent wait until the radio is
# found, and a restart that waited with it would hang here for as long as the
# radio is away. The check below decides instead.
systemctl --no-block restart "$UNIT"

# The REST API answers only once otbr-agent has the radio: it exits if the
# radio does not answer, and systemd keeps restarting it.
say "Waiting for the border router to reach its radio ..."
up=0
for _ in $(seq 1 30); do
    if curl -sf -o /dev/null --max-time 2 "$REST/node"; then up=1; break; fi
    sleep 1
done
if [ "$up" -eq 0 ]; then
    journalctl -u "$UNIT" -n 15 --no-pager >&2 || true
    switch_off
    fail "The border router could not reach the radio at $RADIO_SHOWN (log above). It is left off, still set to that radio, so running this again tries it again. Check that the radio runs OpenThread RCP firmware, and its speed (--baud)."
fi

# Which network it runs, if any, by name only. The dataset holds the network
# key, so it is never printed.
dataset=$(curl -s --max-time 3 -H 'Accept: text/plain' "$REST/node/dataset/active" || true)
if [ -z "$dataset" ]; then
    say "Border router running, with no Thread network yet."
    say "Next: in the app, open Matter Config, and on the Thread card press Start a new Thread network (or Join one)."
else
    name=$(curl -s --max-time 3 "$REST/node" | sed -n 's/.*"networkName":[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)
    say "Border router running on ${name:-the Thread network} this radio was last on here."
    say "Next: check the Thread card in Matter Config."
fi
unset dataset
