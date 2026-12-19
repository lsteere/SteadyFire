#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/install.sh — install the server from a release tarball
# ============================================================================
# Typical use (fresh Raspberry Pi OS / Debian-family box):
#
#   sudo bash install.sh
#
# Downloads the latest GitHub release, installs to /opt/steadyfire, and creates
# + starts the systemd service.
#
# Options:
#   --tarball FILE    install from a local tarball instead of GitHub
#   --user NAME       user the services run as (default: the invoking user)
#   --force           re-install a version that is already unpacked (repairs a
#                     run that died partway; config/database are never touched)
#
# For a scratch test beside a live server only (docs/release-process.md Step 9):
#   --prefix DIR      install root (default /opt/steadyfire). Moves the app's
#                     files only: the machine setup belongs to the whole machine,
#                     so use it with --no-systemd.
#   --no-systemd      no units, no machine setup, no root check
#
# Matter and YoLink are both installed and both start switched OFF
# (config.example.json): a person switches on the protocols they use, in the
# app. The installer assumes nothing about which.
#
# Layout created:
#   <prefix>/releases/<version>/   versioned code (from the tarball)
#   <prefix>/current               symlink -> the active release
#   <prefix>/config.json, .env     your configuration (survives updates)
#   <prefix>/data/                 SQLite database + automatic backups
#   <prefix>/certs/, logs/         shared runtime dirs
#   <prefix>/matter_data/          Matter's store
# ============================================================================
set -euo pipefail

REPO="lsteere/SteadyFire"
PREFIX=""        # default /opt/$SLUG, resolved once _lib.sh is loaded
TARBALL=""
SERVICE_USER="${SUDO_USER:-$USER}"
NO_SYSTEMD=0
FORCE_REINSTALL=0

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)     PREFIX="$2";       shift 2 ;;
        --tarball)    TARBALL="$2";      shift 2 ;;
        --user)       SERVICE_USER="$2"; shift 2 ;;
        --no-systemd) NO_SYSTEMD=1;      shift ;;
        --force)      FORCE_REINSTALL=1; shift ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=deploy/_lib.sh
. "$SCRIPT_DIR/_lib.sh"
PREFIX="${PREFIX:-/opt/$SLUG}"

# ============================================================================
# PREFLIGHT — fail loudly and early, with instructions
# ============================================================================
say "Preflight checks..."

[ "$(uname -s)" = "Linux" ] || fail "$BRAND runs on Linux (found $(uname -s))."
case "$(uname -m)" in
    aarch64|x86_64) ;;
    *) fail "64-bit OS required (found $(uname -m)). On a Raspberry Pi, install the 64-bit Raspberry Pi OS." ;;
esac

if [ "$NO_SYSTEMD" -eq 0 ]; then
    [ "$(id -u)" -eq 0 ] || fail "Run with sudo (needed for $PREFIX and systemd units)."
    command -v systemctl >/dev/null 2>&1 || fail "systemd is required (systemctl not found). Use --no-systemd to install without services."
fi

# Before anything changes: one install or update at a time (_lib.sh).
take_update_lock

need curl "Install it with: sudo apt install curl"
need tar
# Before anything below: this script itself runs node (GitHub's answer,
# config.json). Installs this release's own copy when the machine has none.
ensure_node

# ⚠ Checked HERE, not where it is first used. The service user is not touched
# until the chown near the end, after the download, the unpack and an npm install.
# A typo in --user therefore failed ten minutes in,
# with `id: no such user` and nothing to say which flag caused it.
id "$SERVICE_USER" >/dev/null 2>&1 \
    || fail "No such user: '$SERVICE_USER'. Pass an existing account with --user NAME."

# Running the server as root defeats the design: BLE access is granted narrowly
# by its unit precisely so this process does not need privilege, and the sudoers
# rule exists to hand it three exact commands. Not fatal — a deliberate root
# install still works — but it should never happen by accident, and it does when
# install.sh is run from a root shell where SUDO_USER is unset.
if [ "$SERVICE_USER" = "root" ]; then
    say "WARNING: services will run as ROOT. That is not the tested configuration."
    say "         Prefer: sudo bash install.sh   (or pass --user NAME)"
fi

# npm install needs room. Warn while there is still time to free space.
if command -v df >/dev/null 2>&1; then
    _free_mb=$(df -Pm "$(dirname "$PREFIX")" 2>/dev/null | awk 'NR==2 {print $4}')
    if [ -n "${_free_mb:-}" ] && [ "$_free_mb" -lt 1024 ]; then
        say "WARNING: only ${_free_mb}MB free on $(dirname "$PREFIX"), and the install wants about 500MB."
    fi
fi

for port in 8443; do
    # Our own server, on a reinstall: it is stopped before the new one starts.
    if [ "$NO_SYSTEMD" -eq 0 ] && systemctl is-active --quiet $SLUG-server.service 2>/dev/null; then continue; fi
    if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | grep -q ":$port "; then
        say "WARNING: port $port is already in use — $BRAND needs it. Continuing, but the server may fail to start."
    fi
done

# Bluetooth tooling. Never fatal: a headless server with no radio, or one that
# only ever uses YoLink or already-commissioned devices, installs perfectly well
# without it. But the failure is SILENT at runtime, so it is worth naming here
# rather than leaving to be discovered as "no device found":
#   bluez        — bluetoothctl/hciconfig. Without it the server cannot SEE the
#                  radio, and used to report "no Bluetooth adapter" on hosts that
#                  had one. It now says the tools are missing instead.
if [ "$NO_SYSTEMD" -eq 0 ]; then
    command -v bluetoothctl >/dev/null 2>&1 \
        || say "WARNING: bluez not installed — Bluetooth commissioning unavailable. Install it with: sudo apt install bluez"
fi

# ============================================================================
# FETCH + UNPACK
# ============================================================================
if [ -z "$TARBALL" ]; then
    say "Looking up the latest release of $REPO..."
    github_latest_release
    say "Latest release: $TAG"
    TARBALL=$(mktemp /tmp/$SLUG-release-XXXX.tar.gz)
    trap 'rm -f "$TARBALL"' EXIT
    say "Downloading $URL"
    download_release_asset "$URL" "$TARBALL"
    check_release_digest "$TARBALL"
fi

mkdir -p "$PREFIX"
VERSION=$(unpack_release "$TARBALL" | tail -n1)
RELEASE_DIR="$PREFIX/releases/$VERSION"
say "Unpacked release $VERSION"

# ============================================================================
# SHARED DIRS + CONFIG BOOTSTRAP (never overwrites an existing config)
# ============================================================================
# Before anything creates it: no database yet means the server's first boot
# mints a setup code, which the summary below waits for and prints.
FRESH_DB=0
if [ ! -f "$PREFIX/data/auto.db" ]; then FRESH_DB=1; fi

mkdir -p "$PREFIX/data" "$PREFIX/logs" "$PREFIX/certs" "$PREFIX/matter_data"

if [ ! -f "$PREFIX/.env" ]; then
    cat > "$PREFIX/.env" <<'EOF'
# Secrets — referenced from config.json, never stored there.
# EMAIL_PASSWORD=
# YOLINK_UAC_SECRET=
EOF
    chmod 600 "$PREFIX/.env"
fi

if [ ! -f "$PREFIX/config.json" ]; then
    say "Creating config.json from template (SQLite, data under $PREFIX/data)"
    node -e '
        const fs   = require("fs");
        const conf = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        conf.db = { type: "sqlite", path: process.argv[2] + "/data/auto.db" };
        fs.writeFileSync(process.argv[3], JSON.stringify(conf, null, 4));
    ' "$RELEASE_DIR/config.example.json" "$PREFIX" "$PREFIX/config.json"
fi

wire_release "$RELEASE_DIR"
activate_release "$VERSION"

# Trim old release dirs (keep newest 3, never the active one) — same as
# update.sh, so re-running the installer to update doesn't let releases pile up.
prune_releases 3

# ============================================================================
# MACHINE SETUP
# ============================================================================
# Everything this release sets up on the machine outside its prefix: Thread
# routes, LAN IPv6, Wi-Fi reconnect, OS updates, the Thread radio chooser, the
# border router install, the persistent journal. The SAME list an update runs
# (ensure_host in _lib.sh) — never list a step here.
ensure_host "$RELEASE_DIR"

# ============================================================================
# OWNERSHIP + SYSTEMD
# ============================================================================
if [ "$(id -u)" -eq 0 ]; then
    # Everything but the code, which is root's (secure_install), and never
    # through a link.
    find "$PREFIX" -mindepth 1 -maxdepth 1 ! -name releases ! -name current ! -name ot-br-posix \
        -exec chown -hR "$SERVICE_USER":"$(id -gn "$SERVICE_USER")" {} +
    secure_install "$RELEASE_DIR"
fi

if [ "$NO_SYSTEMD" -eq 0 ]; then
    NODE_BIN=$(command -v node)
    # render_unit lives in _lib.sh so update.sh can re-render the server unit
    # too — see refresh_server_unit(). A unit rendered once at install and never
    # again means template fixes only ever reach new installs.
    unit() { render_unit "$1" "$RELEASE_DIR" "$NODE_BIN" "$SERVICE_USER" "$PREFIX/current/server"; }
    unit $SLUG-server.service
    systemctl daemon-reload

    install_sudoers "$SERVICE_USER"

    # ★ On a reinstall the server is already running, on the code it started
    # with, and `enable --now` below leaves a running unit alone: it said
    # "Services started" and the old version carried on. Stopped here, after
    # everything slow, and before the radio is switched on, which a running
    # server must not see (BluetoothChoice.js). Nothing to stop on a new install.
    systemctl stop $SLUG-server.service

    # BLE commissioning needs raw HCI access from a non-root process. The
    # server's unit grants it (AmbientCapabilities), so it is there from the
    # first start and survives any upgrade of the node binary. The radio is
    # switched on before the services start, so the server starts on a radio
    # that is already on. See enable_bluetooth.
    enable_bluetooth

    systemctl enable --now $SLUG-server.service
    say "Services started."
fi

# ============================================================================
# DONE
# ============================================================================
say ""
say "$BRAND $VERSION installed at $PREFIX"
say "Config: $PREFIX/config.json   Secrets: $PREFIX/.env   Logs: journalctl -u $SLUG-server -f -o cat"

# Report what this install can actually DO, not just what got copied. Every
# failure of the last two releases was silent at runtime — discovery returns
# empty rather than erroring — so the install is the one moment anyone is
# watching. Never fatal: a machine with no Bluetooth is a fine server.
# ⚠ NODE_BIN is only set inside the systemd block above, so resolve it again —
# --no-systemd would otherwise call "" and print a confusing shell error at the
# very end of an otherwise clean install.
# HOST_CONVERGED: this script set the host up itself for this release (see
# converge_host).
if [ -f "$PREFIX/current/deploy/Verify.js" ]; then
    HOST_CONVERGED="$VERSION" "$(command -v node)" "$PREFIX/current/deploy/Verify.js" || true
fi
say "Thread devices need a border router, on this machine or another on your network — see OPTIONAL-FEATURES.md, section 'Thread devices: OpenThread Border Router'."

# Where to go next is printed LAST, so it is what is on the screen when the
# install ends rather than scrolled away above the checks.
IP=$(hostname -I 2>/dev/null | awk '{print $1}')
say ""
say "Open http://${IP:-<this-machine>}:8443 in a browser."

# The first sign-in needs the setup code the server writes on its first boot
# (server/classes/client/SetupCode.js) — without it, the owner account would go
# to whoever on the network opened the page first. A file already there means
# the box is still unclaimed from an earlier run; a fresh database means the
# server is booting now and will write one shortly. Neither: already claimed.
SETUP_CODE_FILE="$PREFIX/setup-code"
if [ "$FRESH_DB" -eq 1 ] && [ "$NO_SYSTEMD" -eq 0 ]; then
    for _ in $(seq 1 60); do
        [ -s "$SETUP_CODE_FILE" ] && break
        sleep 1
    done
fi
if [ -s "$SETUP_CODE_FILE" ]; then
    say "The first login creates the admin account. It asks for this setup code:"
    say ""
    say "    $(cat "$SETUP_CODE_FILE")"
    say ""
    say "(Saved in $SETUP_CODE_FILE until the account is created — sudo cat it if you lose it.)"
elif [ "$FRESH_DB" -eq 1 ]; then
    say "The first login creates the admin account. It asks for a setup code, which the"
    say "server writes to $SETUP_CODE_FILE on its first start — sudo cat it from there."
fi
