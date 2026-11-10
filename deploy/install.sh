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
#   --prefix DIR      install root (default /opt/steadyfire)
#   --tarball FILE    install from a local tarball instead of GitHub
#   --repo OWNER/NAME GitHub repo to fetch releases from
#   --user NAME       user the services run as (default: the invoking user)
#   --no-matter       skip Matter's setup (also disables the Matter adapter in
#                     a freshly-created config.json)
#   --no-systemd      skip unit creation/start (also skips the root check)
#   --no-start        create units but do not enable/start them
#   --force           re-install a version that is already unpacked (repairs a
#                     run that died partway; config/database are never touched)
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
NO_MATTER=0
NO_SYSTEMD=0
NO_START=0
FORCE_REINSTALL=0

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)     PREFIX="$2";       shift 2 ;;
        --tarball)    TARBALL="$2";      shift 2 ;;
        --repo)       REPO="$2";         shift 2 ;;
        --user)       SERVICE_USER="$2"; shift 2 ;;
        --no-matter)  NO_MATTER=1;       shift ;;
        --no-systemd) NO_SYSTEMD=1;      shift ;;
        --no-start)   NO_START=1;        shift ;;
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

need curl "Install it with: sudo apt install curl"
need tar
check_node

# ⚠ Checked HERE, not where it is first used. The service user is not touched
# until the chown near the end, after the download, the unpack and an npm install.
# A typo in --user therefore failed ten minutes in,
# with `id: no such user` and nothing to say which flag caused it.
id "$SERVICE_USER" >/dev/null 2>&1 \
    || fail "No such user: '$SERVICE_USER'. Pass an existing account with --user NAME."

# Running the server as root defeats the design: BLE access is granted narrowly
# with setcap precisely so this process does not need privilege, and the sudoers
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
    if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | grep -q ":$port "; then
        say "WARNING: port $port is already in use — $BRAND needs it. Continuing, but the server may fail to start."
    fi
done

# Bluetooth tooling. Never fatal: a headless server with no radio, or one that
# only ever uses YoLink or already-commissioned devices, installs perfectly well
# without either of these. But both failures are SILENT at runtime, so they are
# worth naming here rather than leaving to be discovered as "no device found":
#   bluez        — bluetoothctl/hciconfig. Without it the server cannot SEE the
#                  radio, and used to report "no Bluetooth adapter" on hosts that
#                  had one. It now says the tools are missing instead.
#   libcap2-bin  — setcap, needed to GRANT raw HCI access below. Without it BLE
#                  commissioning scans and finds nothing, with no error anywhere.
if [ "$NO_MATTER" -eq 0 ]; then
    command -v bluetoothctl >/dev/null 2>&1 \
        || say "WARNING: bluez not installed — Bluetooth commissioning unavailable. Install it with: sudo apt install bluez"
    command -v setcap >/dev/null 2>&1 \
        || say "WARNING: libcap2-bin not installed — cannot grant Bluetooth access. Install it with: sudo apt install libcap2-bin"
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
    if [ "$NO_MATTER" -eq 1 ]; then say "  --no-matter: disabling the Matter adapter (config.matter.enabled = false)"; fi
    node -e '
        const fs   = require("fs");
        const conf = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        conf.db = { type: "sqlite", path: process.argv[2] + "/data/auto.db" };
        // Keep the app in step with the install choice: skipping Matter
        // means Matter should boot disabled ("not configured"), not down. Only
        // on a fresh config — an existing config is left for the in-app toggle.
        if (process.argv[4] === "1") conf.matter = { ...(conf.matter || {}), enabled: false };
        fs.writeFileSync(process.argv[3], JSON.stringify(conf, null, 4));
    ' "$RELEASE_DIR/config.example.json" "$PREFIX" "$PREFIX/config.json" "$NO_MATTER"
fi

wire_release "$RELEASE_DIR"
activate_release "$VERSION"

# Trim old release dirs (keep newest 3, never the active one) — same as
# update.sh, so re-running the installer to update doesn't let releases pile up.
prune_releases 3

# ============================================================================
# THREAD
# ============================================================================
if [ "$NO_MATTER" -eq 0 ]; then
    # Thread devices reached through a border router on the LAN (_lib.sh).
    ensure_thread_routes
fi

# The journal survives a reboot, so a fault can be read after one (_lib.sh).
ensure_persistent_journal

# ============================================================================
# OWNERSHIP + SYSTEMD
# ============================================================================
if [ "$(id -u)" -eq 0 ]; then
    chown -R "$SERVICE_USER":"$(id -gn "$SERVICE_USER")" "$PREFIX"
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

    # BLE commissioning needs raw HCI access from a non-root process. Skipped
    # with --no-matter: nothing consumes BLE, so there is no capability to grant.
    #
    # ★★ BEFORE the services start, and that ordering is the whole point. File
    # capabilities are applied at EXEC time, so granting this after the server is
    # already running leaves the running process without it. The
    # monitor reads CapEff from that live process, correctly reports "Server
    # can't use the Bluetooth radio", and a brand-new install greets its first
    # user with a setcap command to run by hand — which then stops appearing
    # after the next reboot re-execs node with the capability already on the
    # binary. A real fault that heals itself is indistinguishable from a phantom,
    # and it teaches people to ignore the one message that is always true.
    if [ "$NO_MATTER" -eq 0 ]; then grant_ble_capability "$NODE_BIN"; fi

    # Same ordering, same reason: the server should start on a radio that is
    # already on. See enable_bluetooth.
    if [ "$NO_MATTER" -eq 0 ]; then enable_bluetooth; fi

    if [ "$NO_START" -eq 0 ]; then
        systemctl enable --now $SLUG-server.service
        say "Services started."
    else
        say "Units created (not started; --no-start)."
    fi
fi

# ============================================================================
# DONE
# ============================================================================
IP=$(hostname -I 2>/dev/null | awk '{print $1}')
say ""
say "$BRAND $VERSION installed at $PREFIX"
say "Open http://${IP:-<this-machine>}:8443 in a browser."

# The first sign-in needs the setup code the server writes on its first boot
# (server/classes/client/SetupCode.js) — without it, the owner account would go
# to whoever on the network opened the page first. A file already there means
# the box is still unclaimed from an earlier run; a fresh database means the
# server is booting now and will write one shortly. Neither: already claimed.
SETUP_CODE_FILE="$PREFIX/setup-code"
if [ "$FRESH_DB" -eq 1 ] && [ "$NO_SYSTEMD" -eq 0 ] && [ "$NO_START" -eq 0 ]; then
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
