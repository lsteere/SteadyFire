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
# Installs OpenThread Border Router (ot-br-posix), as this project builds it
# from upstream's release (scripts/build-otbr.sh, on GitHub Actions) and pins it
# here by sha256, runs it as a supervised otbr-agent.service on the radio, and
# leaves it running with NO network. The app's Thread card (Matter Config) then
# starts a new network on it, or joins one.
#
# Options:
#   --prefix DIR   install root (default /opt/steadyfire). Before 0.17 this
#                  script BUILT OTBR, from source kept in DIR/ot-br-posix; a
#                  run here removes that source and what its build installed.
#   --radio PATH   the radio (default: the radio already named in
#                  /etc/default/otbr-agent, else the only device in
#                  /dev/serial/by-id)
#   --baud N       the radio's speed, with --radio or a USB radio found here
#                  (default 460800: the SONOFF Dongle Lite MG21, and OTBR's
#                  own default)
#   --infra IF     the LAN interface (default: the one with the default route)
#   --no-start     install, but leave the border router off
#   --update       only replace the programs of a border router this script
#                  installed, or of one built by hand, with the version this
#                  release pins. Nothing else changes: the radio, the
#                  settings, and whether it is on. A border router that was off
#                  stays off. Takes no other option but --prefix.
#
# More than one USB serial device and no --radio: installed and left off, and
# the radio is chosen in the Thread card (or with --radio).
#
# ★★ A WORKING BORDER ROUTER IS NEVER LEFT WORSE. When the programs are
# replaced on a border router that answered before, and the new ones do not
# reach the radio within 30 seconds, the previous programs (kept in
# OTBR_HOME/previous) are put back and started, and the run says it failed.
#
# ★ THE APP CAN RUN IT TOO (design/Network_Radio_Design.md D19): converge_host
# installs a root-owned copy of this script, with _lib.sh, otbr-release and the
# unit template, under /usr/local/lib/$SLUG/otbr-setup, and two oneshots that
# run it: $SLUG-otbr-install.service (Install, where there is none) and
# $SLUG-otbr-update.service (--update: Update on the card, and by itself after
# a Server Update that worked). The server may only start those units. Every
# run, from a shell too, writes what it is doing to
# /var/lib/$SLUG/otbr-install.json, which the Thread card shows
# (host/BorderRouterInstall.js).
#
# ★★ NOTHING IS COMPILED HERE. The bundle is a few MB: the two programs,
# upstream's own setup scripts, and the licenses. The machine's networking is
# set up by upstream's script/setup itself, run without its build
# (script/host-setup in the bundle), so it is what upstream's setup would do.
# Which build, and its sha256 for each architecture: deploy/otbr-release.
#
# ★ "OURS" is /var/lib/$SLUG/otbr-version (this script
# installed a build) or otbr-built-ref (a version of it before 0.17 compiled
# one). A border router built by hand has neither. --update switches it to
# ours when a person asks (Switch on the Thread card; the server never does it
# by itself), and it is ours from then on. Its source, wherever it was built,
# is not ours and is never removed: going back is installing it again the way
# it was built.
#
# Running it again installs only when the pinned version has changed. The unit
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
# ⚠ OpenThread Border Router is BSD-3-Clause, with BSD, Apache-2.0 and MIT code
# inside it. This project redistributes it as built, with every license in the
# bundle's LICENSES/ (kept under OTBR_HOME), and talks to it only over its
# loopback REST API. See THIRD_PARTY_LICENSES.md.
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/_lib.sh
. "$SCRIPT_DIR/_lib.sh"

# The border router every server installs (deploy/otbr-release): the version
# scripts/build-otbr.sh builds, published as the prerelease otbr-v<version>,
# and each architecture's sha256. Its REST API is the one the server's client
# was checked against (server/classes/host/ThreadBorderRouter.js). Read, never
# sourced: it is data. A sum that does not match stops the install.
PIN_FILE="$SCRIPT_DIR/otbr-release"
pinned() { { sed -n "s/^$1=//p" "$PIN_FILE" 2>/dev/null || true; } | head -n 1; }
OTBR_VERSION=$(pinned version)
REPO="lsteere/SteadyFire"
# Root's, never in the prefix: the prefix is writable by the server's group,
# and these run as root (ensure_node's rule).
OTBR_HOME="/usr/local/lib/$SLUG/otbr"
# The programs a replace took the place of, until the next one.
PREVIOUS="$OTBR_HOME/previous"

PREFIX="/opt/$SLUG"
RADIO=""
BAUD=460800
BAUD_GIVEN=0
INFRA=""
NO_START=0
UPDATE=0
OTHER_OPTION=0

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)   PREFIX="$2"; shift 2 ;;
        --radio)    RADIO="$2";  OTHER_OPTION=1; shift 2 ;;
        --baud)     BAUD="$2";   BAUD_GIVEN=1; OTHER_OPTION=1; shift 2 ;;
        --infra)    INFRA="$2";  OTHER_OPTION=1; shift 2 ;;
        --no-start) NO_START=1;  OTHER_OPTION=1; shift ;;
        --update)   UPDATE=1;    shift ;;
        -h|--help)  sed -n '5,84p' "$0"; exit 0 ;;
        *)          fail "Unknown option: $1" ;;
    esac
done
[ "$UPDATE" -eq 0 ] || [ "$OTHER_OPTION" -eq 0 ] \
    || fail "--update keeps the radio and settings as they are, so it takes no other option but --prefix."

[ "$(id -u)" -eq 0 ] || fail "Run with sudo: sudo bash setup-otbr.sh"

STATE_DIR="/var/lib/$SLUG"
mkdir -p "$STATE_DIR"

# ----------------------------------------------------------------------------
# What this run is doing, for the app's Thread card. Replaced whole each time,
# so a reader never sees half of one; world-readable, as it holds no secret.
#   started_at   when this run began
#   (the server matches its own request by finished_at: a request while a run
#   is going joins that run)
#   stage        checking | fetching | installing | starting, and restoring
#                while the previous programs are put back
#   stage_at     when that stage began
#   finished_at, ok, message   once it has ended
# Every way out goes through stop (failed) or finish (done); the EXIT trap
# catches anything else, such as a command `set -e` ended the run on.
# ----------------------------------------------------------------------------
STATUS_FILE="$STATE_DIR/otbr-install.json"
STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
STAGE="checking"
STAGE_AT="$STARTED_AT"
FINISHED=0

write_status() {   # write_status [true|false message]
    local ended=""
    if [ $# -gt 0 ]; then
        ended=", \"finished_at\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\", \"ok\": $1, \"message\": $(json_string "$2")"
    fi
    printf '{ "started_at": "%s", "stage": "%s", "stage_at": "%s"%s }\n' \
        "$STARTED_AT" "$STAGE" "$STAGE_AT" "$ended" > "$STATUS_FILE.tmp"
    chmod 0644 "$STATUS_FILE.tmp"
    mv -f "$STATUS_FILE.tmp" "$STATUS_FILE"
}

stage() { STAGE="$1"; STAGE_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ); write_status; }
stop()   { FINISHED=1; write_status false "$*"; fail "$*"; }
finish() { FINISHED=1; write_status true "$*"; say "$*"; exit 0; }
trap '[ "$FINISHED" -eq 1 ] || write_status false "The install stopped unexpectedly. Its log is in the system journal."' EXIT
write_status
for tool in systemctl curl ip tar sha256sum; do
    command -v "$tool" >/dev/null 2>&1 || stop "'$tool' is required but not installed. Install it with the package manager, then try again."
done
[[ "$BAUD" =~ ^[0-9]+$ ]] || stop "--baud takes a number, e.g. 460800"

# The version installed here, as this script last installed it.
VERSION_FILE="$STATE_DIR/otbr-version"
# What a version of this script before 0.17 left: the source it built from,
# the commit it built, and the packages OTBR's bootstrap added (bind9, rsyslog)
# that it had still to remove.
SRC="$PREFIX/ot-br-posix"
BUILT_REF_FILE="$STATE_DIR/otbr-built-ref"
ADDED_FILE="$STATE_DIR/otbr-added-packages"
UNIT="otbr-agent.service"
DEFAULTS="/etc/default/otbr-agent"
REST_PORT=8081
REST="http://127.0.0.1:$REST_PORT"

# ----------------------------------------------------------------------------
# The border router's options as the defaults file has them, one word each, into
# AGENT_WORDS (empty with no file). read -a splits on spaces without expanding a
# glob in them.
# ----------------------------------------------------------------------------
AGENT_WORDS=()
if [ -r "$DEFAULTS" ]; then
    agent_opts=$(grep -E '^[[:space:]]*OTBR_AGENT_OPTS=' "$DEFAULTS" | tail -n 1 || true)
    agent_opts=${agent_opts#*OTBR_AGENT_OPTS=}
    agent_opts=${agent_opts%"${agent_opts##*[![:space:]]}"}
    agent_opts=${agent_opts#[\"\']}
    agent_opts=${agent_opts%[\"\']}
    read -r -a AGENT_WORDS <<< "$agent_opts"
fi

# ----------------------------------------------------------------------------
# The LAN interface: the one carrying the default route, not an assumed wlan0.
# ----------------------------------------------------------------------------
route_dev() { ip "$1" route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}'; }
# --update keeps the interface the border router was set up on (its -B).
if [ "$UPDATE" -eq 1 ]; then
    for i in "${!AGENT_WORDS[@]}"; do
        if [ "${AGENT_WORDS[$i]}" = "-B" ]; then INFRA="${AGENT_WORDS[$((i + 1))]:-}"; fi
    done
fi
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
RADIOS_MANY=0

# The radio already named in the defaults file, as its whole URL, into
# RADIO_URL. Kept exactly as written: a network radio's URL carries the bridge's
# arguments, and a hand-built server's may carry options this script never
# writes. Nothing named leaves RADIO_URL empty; more than one is refused.
read_kept_radio() {
    local word found=()
    for word in "${AGENT_WORDS[@]}"; do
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

# --update never chooses a radio: the border router keeps the one it has, and
# whether it is on.
if [ "$UPDATE" -eq 0 ]; then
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
fi

# ----------------------------------------------------------------------------
# Whether to install, and which build: checked before anything on the machine
# changes, so a run refused here leaves it as it was.
# ----------------------------------------------------------------------------
case "$(uname -m)" in
    aarch64) ARCH=arm64 ;;
    x86_64)  ARCH=x64 ;;
    *)       stop "There is no border router build for this machine ($(uname -m)), only for 64-bit ARM and x86." ;;
esac
SHA256=$(pinned "sha256_$ARCH")
[[ "$OTBR_VERSION" =~ ^[0-9A-Za-z.-]+$ ]] && [[ "$SHA256" =~ ^[0-9a-f]{64}$ ]] \
    || stop "This release pins no border router build for $ARCH."
NAME="otbr-$OTBR_VERSION-linux-$ARCH"
BUNDLE="$OTBR_HOME/$NAME"
INSTALLED=$(cat "$VERSION_FILE" 2>/dev/null || true)

# The border router running now, in words, for what happens to it below.
if [ -n "$INSTALLED" ]; then
    PREVIOUS_NAME="version $INSTALLED"
elif [ -f "$BUILT_REF_FILE" ]; then
    PREVIOUS_NAME="the version built on this server"
else
    PREVIOUS_NAME="the version that was installed"
fi

BY_HAND=0
if [ "$UPDATE" -eq 1 ]; then
    [ -x /usr/sbin/otbr-agent ] || stop "There is no border router on this machine to update."
    if [ -z "$INSTALLED" ] && [ ! -f "$BUILT_REF_FILE" ]; then
        BY_HAND=1
        PREVIOUS_NAME="the border router built by hand"
    fi
fi
# What a finished update is called: a border router built by hand is switched.
if [ "$BY_HAND" -eq 1 ]; then
    DONE_AS="Border router switched to $BRAND's build, $OTBR_VERSION"
else
    DONE_AS="Border router updated to $OTBR_VERSION"
fi

NEED_INSTALL=1
if [ "$INSTALLED" = "$OTBR_VERSION" ] && [ -x /usr/sbin/otbr-agent ] && [ -x "$BUNDLE/script/host-setup" ]; then
    NEED_INSTALL=0
fi

# ----------------------------------------------------------------------------
# A border router a version of this script before 0.17 BUILT here: its source
# (about 1.5 GB), and what that build installed that this one does not (an init
# script, a DBus policy, the web GUI). The two programs have been replaced by
# then, and the defaults file is this script's own record of the radio: both
# stay. Only once the programs that replace it are kept: put back, the old
# build is what is running.
# ----------------------------------------------------------------------------
# ★ That build's list of what it installed is followed as root, and the server's
# own account can create files beside it ($PREFIX is its group's to write in, the
# sticky bit keeping root's entries root's). So the list counts only where root
# alone could have written it: each path given is a real file or folder, root's,
# and nobody else's to write.
roots_own() {
    local p mode
    for p in "$@"; do
        [ -e "$p" ] && [ ! -L "$p" ] && [ "$(stat -c %u "$p")" = 0 ] || return 1
        mode=$(stat -c %a "$p")
        (( (8#$mode & 8#022) == 0 )) || return 1
    done
}

remove_source_build() {
    # A border router built by hand: whatever is at $SRC is its, not ours.
    [ "$BY_HAND" -eq 0 ] || return 0
    if [ -d "$SRC" ]; then
        say "Removing the border router source an earlier version built from ($SRC) ..."
        systemctl disable --now otbr-web >/dev/null 2>&1 || true
        if roots_own "$SRC" "$SRC/build" "$SRC/build/otbr" "$SRC/build/otbr/install_manifest.txt"; then
            while IFS= read -r f; do
                case "$f" in
                    /usr/sbin/otbr-agent|/usr/sbin/ot-ctl|"$DEFAULTS"|*/../*) continue ;;
                    /usr/*|/etc/*|/lib/*) rm -f "$f" ;;
                esac
            done < "$SRC/build/otbr/install_manifest.txt"
        fi
        rm -rf "$SRC"
    fi
    rm -f "$BUILT_REF_FILE"
}

# Off is disabled and stopped (see the top of this file).
switch_off() { systemctl disable --now "$UNIT" >/dev/null 2>&1 || true; }

# The REST API answers only once otbr-agent has the radio: it exits if the
# radio does not answer, and systemd keeps restarting it.
answers_within_30s() {
    local _
    for _ in $(seq 1 30); do
        curl -sf -o /dev/null --max-time 2 "$REST/node" && return 0
        sleep 1
    done
    return 1
}

# ★ NEW PROGRAMS ARE STARTED ONLY ONCE THE REST PORT IS CLEAR. Connections the
# old agent closed linger on the port for up to a minute (TIME-WAIT), and Linux
# lets a new listener bind over them only when both set the same reuse
# option. OTBR moved from SO_REUSEPORT to SO_REUSEADDR on 2026-05-27 (#3361),
# so a build from before then and one from after cannot follow each other
# straight away: the new agent runs, but its REST server never starts and
# never tries again. Found switching the dev box's hand-built May agent to
# 2026.12.0-2. Stopped, then started once nothing is left on the port (at
# most a minute). With no ss, it is started at once.
# ★ ONLY WHERE THE OLD PROGRAMS ARE NOT OURS (a hand build, or one compiled
# here before 0.17), whose option nobody knows. The server talks to the port
# all the time, so there is always something left on it, and the wait is the
# whole minute with Thread down (prd's switch, 2026-12-21). Every build of
# ours is December 2026 or later and sets SO_REUSEADDR, so ours follows ours
# at once. ⚠ When the pin moves, check the new release still sets it
# (src/rest/rest_web_server.cpp); if not, ours needs the wait too.
rest_port_lingering() {
    ss -Htan state time-wait "( sport = :$REST_PORT )" 2>/dev/null | grep -q .
}
restart_on_new_programs() {
    if [ -n "$INSTALLED" ]; then
        systemctl --no-block restart "$UNIT"
        return
    fi
    systemctl stop "$UNIT" >/dev/null 2>&1 || true
    if rest_port_lingering; then
        say "Waiting for the old border router's connections to close (up to a minute) ..."
        local _
        for _ in $(seq 1 65); do
            rest_port_lingering || break
            sleep 1
        done
    fi
    systemctl --no-block start "$UNIT"
}

# The previous programs back in place and started. True when they reach the
# radio.
put_back() {
    stage restoring
    say "Putting $PREVIOUS_NAME back ..."
    local bin
    for bin in otbr-agent ot-ctl; do
        [ -e "$PREVIOUS/$bin" ] || continue
        install -m 0755 -o root -g root "$PREVIOUS/$bin" "/usr/sbin/.$bin.new"
        mv -f "/usr/sbin/.$bin.new" "/usr/sbin/$bin"
    done
    if [ -s "$PREVIOUS/version" ]; then cp "$PREVIOUS/version" "$VERSION_FILE"; else rm -f "$VERSION_FILE"; fi
    restart_on_new_programs
    answers_within_30s
}

if [ "$UPDATE" -eq 1 ] && [ "$NEED_INSTALL" -eq 0 ]; then
    remove_source_build
    finish "OpenThread Border Router $OTBR_VERSION is already installed."
fi
# An update never goes back: an older release run here leaves a newer one be.
if [ "$UPDATE" -eq 1 ] && [ -n "$INSTALLED" ] && [ "$INSTALLED" != "$OTBR_VERSION" ] \
    && [ "$(printf '%s\n%s\n' "$INSTALLED" "$OTBR_VERSION" | sort -V | tail -n 1)" = "$INSTALLED" ]; then
    finish "OpenThread Border Router $INSTALLED is installed, newer than this release's $OTBR_VERSION, and is left as it is."
fi

MISSING=()
if [ "$NEED_INSTALL" -eq 1 ]; then
    # Upstream's setup runs everything through sudo, as root as well.
    command -v sudo >/dev/null 2>&1 \
        || stop "'sudo' is required but not installed. Install it with the package manager, then try again."
    # Upstream's firewall and NAT services, and the agent's own firewall rules.
    for tool in iptables ipset; do
        command -v "$tool" >/dev/null 2>&1 || MISSING+=("$tool")
    done
    if [ ${#MISSING[@]} -gt 0 ] && ! command -v apt-get >/dev/null 2>&1; then
        stop "${MISSING[*]} is required but not installed. Install it with the package manager, then try again."
    fi
fi

# A rendered unit file cannot be written over a mask's symlink.
systemctl unmask "$UNIT" >/dev/null 2>&1 || true

had_pkg() {
    command -v dpkg-query >/dev/null 2>&1 \
        && dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'install ok installed'
}

# How the border router was doing before anything changes: whether it is on
# (enabled, the server's own reading), and whether it answered. A replace that
# loses a radio the old programs had is put back (see the top of this file).
WAS_ON=0
if systemctl is-enabled --quiet "$UNIT" 2>/dev/null; then WAS_ON=1; fi
WAS_UP=0
if curl -sf -o /dev/null --max-time 2 "$REST/node"; then WAS_UP=1; fi
REPLACED=0

# ----------------------------------------------------------------------------
# Install, only when the pinned version is not the one installed here.
# ----------------------------------------------------------------------------
if [ "$NEED_INSTALL" -eq 0 ]; then
    say "OpenThread Border Router $OTBR_VERSION is already installed."
    stage installing
else
    stage fetching
    install -d -m 0755 -o root -g root "/usr/local/lib/$SLUG" "$OTBR_HOME"
    PART="$OTBR_HOME/.download"
    rm -rf "$PART"
    mkdir -m 0700 "$PART"
    say "Downloading OpenThread Border Router $OTBR_VERSION ($ARCH) ..."
    URL="https://github.com/$REPO/releases/download/otbr-v$OTBR_VERSION/$NAME.tar.gz"
    tries=3
    for try in $(seq 1 "$tries"); do
        fetch -fsSL -o "$PART/$NAME.tar.gz" "$URL" && break
        [ "$try" -lt "$tries" ] \
            || stop "Downloading the border router failed $tries times. Check this machine's internet connection, then try again."
        say "Downloading the border router failed (try $try of $tries). Trying again in 30 seconds ..."
        sleep 30
    done
    echo "$SHA256  $PART/$NAME.tar.gz" | sha256sum -c --status - \
        || stop "The border router downloaded is not the one this release pins (sha256 $(sha256sum "$PART/$NAME.tar.gz" | cut -d' ' -f1)). Nothing was installed."
    mkdir "$PART/$NAME"
    tar -xzf "$PART/$NAME.tar.gz" -C "$PART/$NAME" --strip-components=1 --no-same-owner \
        || stop "The border router download could not be unpacked."
    for f in sbin/otbr-agent sbin/ot-ctl script/host-setup; do
        [ -x "$PART/$NAME/$f" ] || stop "The border router download has no $f."
    done
    rm -rf "$BUNDLE"
    mv "$PART/$NAME" "$BUNDLE"
    rm -rf "$PART"

    stage installing
    if [ ${#MISSING[@]} -gt 0 ]; then
        say "Installing ${MISSING[*]} ..."
        timeout 180 apt-get update -qq >/dev/null 2>&1 \
            || stop "The package mirror cannot be reached, so ${MISSING[*]} cannot be installed. Check this machine's internet connection, then try again."
        DEBIAN_FRONTEND=noninteractive timeout 600 apt-get install -y -qq --no-install-recommends "${MISSING[@]}" >/dev/null 2>&1 \
            || stop "${MISSING[*]} could not be installed."
    fi

    # The machine's networking, as upstream's script/setup sets it up. PLATFORM
    # only names the system in its log; upstream asks lsb_release, which a
    # minimal system may not have. OTBR_NFTABLES=0 is how the bundle is built
    # (iptables and ipset, upstream's default); said here, not read from the
    # marker file a source build leaves, which an older one may have left.
    say "Setting up this machine's networking for the border router (upstream's setup, without its build) ..."
    HOST_ENV=("INFRA_IF_NAME=$INFRA" "OTBR_NFTABLES=0")
    if [ ! -f /etc/rpi-issue ] && ! command -v lsb_release >/dev/null 2>&1; then
        HOST_ENV+=("PLATFORM=$(. /etc/os-release 2>/dev/null && echo "${ID:-linux}")")
    fi
    env "${HOST_ENV[@]}" "$BUNDLE/script/host-setup" \
        || stop "Setting up this machine's networking for the border router failed. Its log is in the system journal."

    # The programs being replaced, kept until the next replace: what is put back
    # if the new ones do not reach the radio.
    rm -rf "$PREVIOUS"
    if [ -x /usr/sbin/otbr-agent ]; then
        mkdir -m 0755 "$PREVIOUS"
        for bin in otbr-agent ot-ctl; do
            [ ! -e "/usr/sbin/$bin" ] || cp -p "/usr/sbin/$bin" "$PREVIOUS/$bin"
        done
        [ -z "$INSTALLED" ] || echo "$INSTALLED" > "$PREVIOUS/version"
        REPLACED=1
    fi

    # By rename, so an agent already running keeps the copy it started with
    # until the restart below.
    for bin in otbr-agent ot-ctl; do
        install -m 0755 -o root -g root "$BUNDLE/sbin/$bin" "/usr/sbin/.$bin.new"
        mv -f "/usr/sbin/.$bin.new" "/usr/sbin/$bin"
    done
    echo "$OTBR_VERSION" > "$VERSION_FILE"
    find "$OTBR_HOME" -mindepth 1 -maxdepth 1 ! -name "$NAME" ! -name previous -exec rm -rf {} +
    say "Installed OpenThread Border Router $OTBR_VERSION."
fi

# ----------------------------------------------------------------------------
# Packages OTBR's bootstrap added for an earlier version's build and that it
# had still to remove (a run that failed part-way): bind9 and rsyslog. Only
# what it added.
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
# The supervised unit, and with Install the radio it runs on: with none, the
# options line names none. --update keeps the defaults file as it is.
# ----------------------------------------------------------------------------
render_unit "$UNIT" "$SCRIPT_DIR/.." "" "" ""
if [ "$UPDATE" -eq 0 ]; then
    {
        echo "# Written by $BRAND setup-otbr.sh. The radio is chosen in the app's Thread card, or with --radio here."
        echo "OTBR_AGENT_OPTS=\"-I wpan0 -B $INFRA${RADIO_URL:+ $RADIO_URL} trel://$INFRA\""
        echo "OTBR_NO_AUTO_ATTACH=0"
    } > "$DEFAULTS"
fi
systemctl daemon-reload

if [ "$UPDATE" -eq 1 ]; then
    if [ "$WAS_ON" -eq 0 ]; then
        remove_source_build
        finish "$DONE_AS. It was switched off, and is left off."
    fi
elif [ -z "$RADIO_URL" ] || [ "$NO_START" -eq 1 ]; then
    switch_off
    remove_source_build
    if [ "$RADIOS_MANY" -eq 1 ]; then
        finish "Border router installed and left off: more than one USB serial device is plugged in. Choose its radio in the Thread card."
    elif [ -z "$RADIO_URL" ]; then
        finish "Border router installed and left off: there is no radio yet. Plug in a USB Thread radio, or choose a network one, in the Thread card."
    else
        finish "Border router installed and left off (--no-start), set to $RADIO_SHOWN."
    fi
else
    systemctl enable --quiet "$UNIT"
fi
# --no-block: a network radio's drop-in has otbr-agent wait until the radio is
# found, and a restart that waited with it would hang here for as long as the
# radio is away. The check below decides instead.
stage starting
if [ "$REPLACED" -eq 1 ]; then
    restart_on_new_programs
else
    systemctl --no-block restart "$UNIT"
fi
say "Waiting for the border router to reach its radio ..."
if ! answers_within_30s; then
    journalctl -u "$UNIT" -n 15 --no-pager >&2 || true
    if [ "$REPLACED" -eq 1 ] && [ "$WAS_UP" -eq 1 ]; then
        put_back \
            && stop "Version $OTBR_VERSION of the border router did not reach its radio within 30 seconds, so $PREVIOUS_NAME was put back, and it is running again."
        stop "Version $OTBR_VERSION of the border router did not reach its radio within 30 seconds, and nor did $PREVIOUS_NAME when it was put back. Check the radio in the Thread card."
    fi
    if [ "$UPDATE" -eq 1 ]; then
        # It was not answering before the update either: the radio, not the
        # version. The new programs are kept.
        remove_source_build
        finish "$DONE_AS. It was not reaching its radio before and still is not: check the radio in the Thread card."
    fi
    switch_off
    stop "The border router is installed, but it could not reach the radio at $RADIO_SHOWN. It is left off, still set to that radio, so running this again tries it again. Check that the radio runs OpenThread RCP firmware, and its speed (--baud)."
fi
remove_source_build
[ "$UPDATE" -eq 0 ] || finish "$DONE_AS, and running."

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
