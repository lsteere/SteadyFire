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
# More than one USB serial device and no --radio: installed and left off, and
# the radio is chosen in the Thread card (or with --radio).
#
# ★ THE APP CAN RUN IT TOO (design/Network_Radio_Design.md D19): converge_host
# installs a root-owned copy of this script, with _lib.sh and the unit template,
# under /usr/local/lib/$SLUG/otbr-setup, and a oneshot $SLUG-otbr-install.service
# that runs it. The server may only start that unit. Every run, from a shell
# too, writes what it is doing to /var/lib/$SLUG/otbr-install.json, which the
# Thread card shows (host/BorderRouterInstall.js).
#
# ★★ THE SERVER KEEPS RUNNING (Q13, proven on a Pi 3 on 2026-12-08). The build
# runs one compile job per ~500 MB of memory AVAILABLE beside the server, marks
# itself the kernel's first choice to kill, and takes the CPU and the disk only
# when nothing else wants them. A memory cap would be neater, and cannot work:
# Raspberry Pi OS boots with the kernel's memory accounting switched off.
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
        -h|--help)  sed -n '5,70p' "$0"; exit 0 ;;
        *)          fail "Unknown option: $1" ;;
    esac
done

[ "$(id -u)" -eq 0 ] || fail "Run with sudo: sudo bash setup-otbr.sh"

STATE_DIR="/var/lib/$SLUG"
mkdir -p "$STATE_DIR"

# ----------------------------------------------------------------------------
# What this run is doing, for the app's Thread card. Replaced whole each time,
# so a reader never sees half of one; world-readable, as it holds no secret.
#   started_at   when this run began
#   (the server matches its own request by finished_at: a request while a run
#   is going joins that run)
#   stage        checking | fetching | tools | building | installing | starting
#   stage_at     when that stage began (the card's time left is built from it)
#   step, steps  ninja's own [n/N] while building
#   finished_at, ok, message   once it has ended
# Every way out goes through stop (failed) or finish (done); the EXIT trap
# catches anything else, such as a command `set -e` ended the run on.
# ----------------------------------------------------------------------------
STATUS_FILE="$STATE_DIR/otbr-install.json"
STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
STAGE="checking"
STAGE_AT="$STARTED_AT"
STEP=0
STEPS=0
FINISHED=0

write_status() {   # write_status [true|false message]
    local ended=""
    if [ $# -gt 0 ]; then
        ended=", \"finished_at\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\", \"ok\": $1, \"message\": $(json_string "$2")"
    fi
    printf '{ "started_at": "%s", "stage": "%s", "stage_at": "%s", "step": %d, "steps": %d%s }\n' \
        "$STARTED_AT" "$STAGE" "$STAGE_AT" "$STEP" "$STEPS" "$ended" > "$STATUS_FILE.tmp"
    chmod 0644 "$STATUS_FILE.tmp"
    mv -f "$STATUS_FILE.tmp" "$STATUS_FILE"
}

stage() { STAGE="$1"; STAGE_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ); STEP=0; STEPS=0; write_status; }
stop()   { FINISHED=1; write_status false "$*"; fail "$*"; }
finish() { FINISHED=1; write_status true "$*"; say "$*"; exit 0; }
trap '[ "$FINISHED" -eq 1 ] || write_status false "The install stopped unexpectedly. Its log is in the system journal."' EXIT
write_status
for tool in systemctl curl ip; do
    command -v "$tool" >/dev/null 2>&1 || stop "'$tool' is required but not installed. Install it with the package manager, then try again."
done
[[ "$BAUD" =~ ^[0-9]+$ ]] || stop "--baud takes a number, e.g. 460800"

SRC="$PREFIX/ot-br-posix"
BUILT_REF_FILE="$STATE_DIR/otbr-built-ref"
# Packages OTBR's bootstrap added that this machine did not have before. Kept
# in a file so a run that fails part-way still removes them on the next run.
ADDED_FILE="$STATE_DIR/otbr-added-packages"
UNIT="otbr-agent.service"
DEFAULTS="/etc/default/otbr-agent"
REST="http://127.0.0.1:8081"

# ----------------------------------------------------------------------------
# The LAN interface: the one carrying the default route, not an assumed wlan0.
# ----------------------------------------------------------------------------
route_dev() { ip "$1" route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}'; }
if [ -z "$INFRA" ]; then
    INFRA=$(route_dev -4)
    [ -n "$INFRA" ] || INFRA=$(route_dev -6)
    [ -n "$INFRA" ] || stop "This machine has no default route, so its LAN interface is unknown. Pass it with --infra IF."
fi
[ -d "/sys/class/net/$INFRA" ] || stop "No such network interface: $INFRA"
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
           stop "$DEFAULTS names more than one radio. Choose one with --radio PATH." ;;
    esac
    case "$RADIO_URL" in
        *'"'*|*\\*) stop "The radio named in $DEFAULTS cannot be read: $RADIO_URL. Choose one with --radio PATH." ;;
    esac
}

if [ -z "$RADIO" ]; then
    read_kept_radio
fi

if [ -n "$RADIO_URL" ]; then
    [ "$BAUD_GIVEN" -eq 0 ] || stop "--baud changes the speed of a radio given with --radio. To change this radio's speed, name it too: --radio PATH --baud N"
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
RADIOS_MANY=0
if [ -z "$RADIO_URL" ] && [ -z "$RADIO" ]; then
    RADIOS=()
    if [ -d /dev/serial/by-id ]; then
        for dev in /dev/serial/by-id/*; do [ -e "$dev" ] && RADIOS+=("$dev"); done
    fi
    case ${#RADIOS[@]} in
        0) say "No USB radio found. The border router is installed but left off until one is plugged in." ;;
        1) RADIO="${RADIOS[0]}" ;;
        *) printf '  %s\n' "${RADIOS[@]}" >&2
           say "More than one USB serial device is plugged in, so none is chosen here. The border router is installed but left off: choose its radio in the app's Thread card, or run this again with --radio PATH."
           RADIOS_MANY=1 ;;
    esac
fi
if [ -n "$RADIO" ]; then
    [ -e "$RADIO" ] || stop "No such device: $RADIO"
    case "$RADIO" in
        /dev/serial/by-id/*) ;;
        *) say "WARNING: $RADIO can change name when USB devices are replugged; its /dev/serial/by-id path cannot." ;;
    esac
    say "Radio: $RADIO at $BAUD baud"
    RADIO_URL="spinel+hdlc+uart://$RADIO?uart-baudrate=$BAUD"
    RADIO_SHOWN="$RADIO"
fi

# ----------------------------------------------------------------------------
# Whether a build is needed, and if so, whether it can succeed: checked before
# anything on the machine changes, so a run refused here leaves it as it was.
# ----------------------------------------------------------------------------
NEED_BUILD=1
if [ "$(cat "$BUILT_REF_FILE" 2>/dev/null || true)" = "$OTBR_REF" ] && [ -x /usr/sbin/otbr-agent ]; then
    NEED_BUILD=0
fi

if [ "$NEED_BUILD" -eq 1 ]; then
    # The source and the build together are about 1.5 GB.
    free_mb=$(df -Pm "$(dirname "$SRC")" | awk 'NR == 2 { print $4 }')
    [ "${free_mb:-0}" -ge 2048 ] || stop "Not enough disk space to build the border router: it needs about 2 GB free, and there is ${free_mb:-no} MB."
    # One compile job needs up to ~500 MB (measured on a Pi 3); swap absorbs
    # the rest, as long as there is something to start from.
    avail_mb=$(awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo)
    [ "${avail_mb:-0}" -ge 400 ] || stop "Not enough free memory to build the border router: it needs about 400 MB, and there is ${avail_mb:-no} MB. Close some programs, then try again."
    if command -v apt-get >/dev/null 2>&1; then
        timeout 180 apt-get update -qq >/dev/null 2>&1 \
            || stop "The package mirror cannot be reached, so the build tools cannot be installed. Check this machine's internet connection, then try again."
    fi
    # git fetches the source. A fresh Raspberry Pi OS Lite may not have it, and
    # nothing before this asks for it (the installer installs Node itself).
    if ! command -v git >/dev/null 2>&1; then
        command -v apt-get >/dev/null 2>&1 \
            || stop "'git' is required but not installed. Install it with the package manager, then try again."
        DEBIAN_FRONTEND=noninteractive timeout 600 apt-get install -y -qq git >/dev/null 2>&1 \
            || stop "git could not be installed, so the border router's source cannot be fetched."
    fi
    timeout 30 git ls-remote --exit-code "$OTBR_REPO" HEAD >/dev/null 2>&1 \
        || stop "GitHub cannot be reached, so the border router's source cannot be fetched. Check this machine's internet connection, then try again."

    # ★ THE BUILD IS WHAT GIVES WAY, never the server (see the top of this
    # file). Everything started from here on inherits it.
    echo 1000 > "/proc/$$/oom_score_adj"
    renice -n 10 -p $$ >/dev/null 2>&1 || true
    if command -v ionice >/dev/null 2>&1; then ionice -c 3 -p $$ >/dev/null 2>&1 || true; fi
fi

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
# ninja's own count, passed through and kept in the status file.
show_progress() {
    local line
    while IFS= read -r line; do
        printf '%s\n' "$line"
        if [[ $line =~ ^\[([0-9]+)/([0-9]+)\] ]]; then
            STEP=${BASH_REMATCH[1]}
            STEPS=${BASH_REMATCH[2]}
            write_status
        fi
    done
}

if [ "$NEED_BUILD" -eq 0 ]; then
    say "OpenThread Border Router ${OTBR_REF:0:8} is already built."
else
    for pkg in bind9 rsyslog; do
        if ! had_pkg "$pkg" && ! grep -qx "$pkg" "$ADDED_FILE" 2>/dev/null; then
            echo "$pkg" >> "$ADDED_FILE"
        fi
    done

    # Built and run as root, so never from a checkout another account could edit.
    if [ -e "$SRC" ] && [ "$(stat -c %u "$SRC")" -ne 0 ]; then rm -rf "$SRC"; fi

    stage fetching
    say "Fetching OpenThread Border Router ${OTBR_REF:0:8} into $SRC ..."
    # Submodules are fetched in full here: OTBR's bootstrap fetches them
    # shallowly and ignores a failure (`|| true`), which on a commit behind
    # upstream fails silently.
    # The fetch is only for a checkout made before the pinned commit changed:
    # a fresh clone already holds it, and asking GitHub again is one more
    # connection that can hang (tst, 2026-12-20: the clone took 5 s, the fetch
    # after it hung for 5 minutes).
    fetch_source() {
        { [ -d "$SRC/.git" ] || git clone --quiet "$OTBR_REPO" "$SRC"; } \
            && { git -C "$SRC" cat-file -e "$OTBR_REF^{commit}" 2>/dev/null \
                 || git -C "$SRC" fetch --quiet origin; } \
            && git -C "$SRC" checkout --quiet --detach "$OTBR_REF" \
            && git -C "$SRC" submodule update --init --recursive
    }
    # One connection that hangs or drops ends a try, so try again, keeping
    # what is already downloaded: each step above reuses it.
    tries=3
    for try in $(seq 1 "$tries"); do
        fetch_source && break
        [ "$try" -lt "$tries" ] \
            || stop "Downloading the border router's source failed $tries times. Its log is in the system journal; try again in a while."
        say "Downloading the border router's source failed (try $try of $tries). Trying again in 30 seconds ..."
        sleep 30
    done

    # Compile jobs that fit beside the server: about 500 MB each of the memory
    # AVAILABLE now (its largest file took 494 MB on a Pi 3), never more than
    # the CPUs. A Pi 3 with the server running gets 1; without a limit it runs
    # nproc + 2 and runs out.
    mem_mb=$(awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo)
    jobs=$(( mem_mb / 500 ))
    [ "$jobs" -ge 1 ] || jobs=1
    [ "$jobs" -le "$(nproc)" ] || jobs=$(nproc)

    stage tools
    say "Installing build tools (OTBR's bootstrap) ..."
    ( cd "$SRC" && ./script/bootstrap ) || stop "Installing the build tools failed. Its log is in the system journal."
    stage building
    say "Building with $jobs job(s). This takes about 30 minutes on a Raspberry Pi 3, less on anything newer ..."
    if ! ( cd "$SRC" && INFRA_IF_NAME="$INFRA" \
        OTBR_OPTIONS="-DCMAKE_JOB_POOLS=otbr=$jobs -DCMAKE_JOB_POOL_COMPILE=otbr -DCMAKE_JOB_POOL_LINK=otbr" \
        ./script/setup ) 2>&1 | show_progress; then
        stop "The border router's build failed. If its log in the system journal says Killed, it ran out of memory: close some programs, then try again."
    fi
    echo "$OTBR_REF" > "$BUILT_REF_FILE"
fi

stage installing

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
# Only from a release: the app's copy of this script has no server source next
# to it, and converge_host has already put them in place.
if [ -d "$SCRIPT_DIR/../server/classes/host" ]; then
    ensure_thread_radio "$SCRIPT_DIR/.."
fi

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
    if [ "$RADIOS_MANY" -eq 1 ]; then
        finish "Border router installed and left off: more than one USB serial device is plugged in. Choose its radio in the Thread card."
    elif [ -z "$RADIO_URL" ]; then
        finish "Border router installed and left off: there is no radio yet. Plug in a USB Thread radio, or choose a network one, in the Thread card."
    else
        finish "Border router installed and left off (--no-start), set to $RADIO_SHOWN."
    fi
fi

systemctl enable --quiet "$UNIT"
# --no-block: a network radio's drop-in has otbr-agent wait until the radio is
# found, and a restart that waited with it would hang here for as long as the
# radio is away. The check below decides instead.
systemctl --no-block restart "$UNIT"

stage starting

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
    stop "The border router is installed, but it could not reach the radio at $RADIO_SHOWN (log above). It is left off, still set to that radio, so running this again tries it again. Check that the radio runs OpenThread RCP firmware, and its speed (--baud)."
fi

# Which network it runs, if any, by name only. The dataset holds the network
# key, so it is never printed.
dataset=$(curl -s --max-time 3 -H 'Accept: text/plain' "$REST/node/dataset/active" || true)
if [ -z "$dataset" ]; then
    unset dataset
    finish "Border router running, with no Thread network yet. Next: in the app's Thread card (Matter Config), start a new Thread network, or join one."
fi
unset dataset
name=$(curl -s --max-time 3 "$REST/node" | sed -n 's/.*"networkName":[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)
finish "Border router running on ${name:-the Thread network} this radio was last on here. Next: check the Thread card in Matter Config."
