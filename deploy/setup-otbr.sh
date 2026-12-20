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
# ★★ NOTHING IS COMPILED HERE. The bundle is a few MB: the two programs,
# upstream's own setup scripts, and the licenses. The machine's networking is
# set up by upstream's script/setup itself, run without its build
# (script/host-setup in the bundle), so it is what upstream's setup would do.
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

# The border router every server installs: scripts/build-otbr.sh's VERSION,
# built by .github/workflows/otbr.yml and published as the prerelease
# otbr-vVERSION. Its REST API is the one the server's client was checked
# against (server/classes/host/ThreadBorderRouter.js). Moving it:
# docs/release-process.md. A sum that does not match stops the install.
OTBR_VERSION="2026.12.0-1"
OTBR_SHA256_ARM64=""
OTBR_SHA256_X64=""
REPO="lsteere/SteadyFire"
# Root's, never in the prefix: the prefix is writable by the server's group,
# and these run as root (ensure_node's rule).
OTBR_HOME="/usr/local/lib/$SLUG/otbr"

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
        -h|--help)  sed -n '5,67p' "$0"; exit 0 ;;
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
#   stage        checking | fetching | installing | starting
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
# Whether to install, and which build: checked before anything on the machine
# changes, so a run refused here leaves it as it was.
# ----------------------------------------------------------------------------
case "$(uname -m)" in
    aarch64) ARCH=arm64; SHA256="$OTBR_SHA256_ARM64" ;;
    x86_64)  ARCH=x64;   SHA256="$OTBR_SHA256_X64" ;;
    *)       stop "There is no border router build for this machine ($(uname -m)), only for 64-bit ARM and x86." ;;
esac
[[ "$SHA256" =~ ^[0-9a-f]{64}$ ]] || stop "This release pins no border router build for $ARCH."
NAME="otbr-$OTBR_VERSION-linux-$ARCH"
BUNDLE="$OTBR_HOME/$NAME"

NEED_INSTALL=1
if [ "$(cat "$VERSION_FILE" 2>/dev/null || true)" = "$OTBR_VERSION" ] \
    && [ -x /usr/sbin/otbr-agent ] && [ -x "$BUNDLE/script/host-setup" ]; then
    NEED_INSTALL=0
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

    # By rename, so an agent already running keeps the copy it started with
    # until the restart below.
    for bin in otbr-agent ot-ctl; do
        install -m 0755 -o root -g root "$BUNDLE/sbin/$bin" "/usr/sbin/.$bin.new"
        mv -f "/usr/sbin/.$bin.new" "/usr/sbin/$bin"
    done
    echo "$OTBR_VERSION" > "$VERSION_FILE"
    find "$OTBR_HOME" -mindepth 1 -maxdepth 1 ! -name "$NAME" -exec rm -rf {} +
    say "Installed OpenThread Border Router $OTBR_VERSION."
fi

# ----------------------------------------------------------------------------
# A border router a version of this script before 0.17 BUILT here: its source
# (about 1.5 GB), and what that build installed that this one does not (an init
# script, a DBus policy, the web GUI). The two programs have just been replaced,
# and the defaults file is this script's own record of the radio: both stay.
# ----------------------------------------------------------------------------
if [ -d "$SRC" ]; then
    say "Removing the border router source an earlier version built from ($SRC) ..."
    systemctl disable --now otbr-web >/dev/null 2>&1 || true
    if [ -f "$SRC/build/otbr/install_manifest.txt" ]; then
        while IFS= read -r f; do
            case "$f" in ''|/usr/sbin/otbr-agent|/usr/sbin/ot-ctl|"$DEFAULTS") continue ;; esac
            rm -f "$f"
        done < "$SRC/build/otbr/install_manifest.txt"
    fi
    rm -rf "$SRC"
fi
rm -f "$BUILT_REF_FILE"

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
