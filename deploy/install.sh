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
# Downloads the latest GitHub release, installs to /opt/steadyfire, sets up
# the matterjs-server middleware, and creates + starts the systemd services.
#
# Options:
#   --prefix DIR      install root (default /opt/steadyfire)
#   --tarball FILE    install from a local tarball instead of GitHub
#   --repo OWNER/NAME GitHub repo to fetch releases from
#   --user NAME       user the services run as (default: the invoking user)
#   --matter-ref REF  matterjs-server git ref to install (default: the version
#                     pegged in the release's server/package.json "matterjsServer")
#   --no-matter       skip matterjs-server setup (also disables the Matter
#                     adapter in a freshly-created config.json)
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
#   <prefix>/matter_data/          matterjs-server storage
#   <prefix>/matterjs-server/      Matter middleware checkout
# ============================================================================
set -euo pipefail

REPO="lsteere/SteadyFire"
PREFIX=""        # default /opt/$SLUG, resolved once _lib.sh is loaded
TARBALL=""
SERVICE_USER="${SUDO_USER:-$USER}"
MATTER_REPO="https://github.com/matter-js/matterjs-server.git"
MATTER_REF=""   # empty = use the version pegged by the release (resolved after unpack)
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
        --matter-ref) MATTER_REF="$2";   shift 2 ;;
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
need git  "Install it with: sudo apt install git"
need tar
check_node

# ⚠ Checked HERE, not where it is first used. The service user is not touched
# until the chown near the end — after the download, the unpack, an npm install
# and a matterjs-server build. A typo in --user therefore failed ten minutes in,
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

# npm install + build for matterjs-server needs room, and a Pi that runs out
# mid-build leaves a checkout that looks complete and is not. Warn while there
# is still time to free space.
if command -v df >/dev/null 2>&1; then
    _free_mb=$(df -Pm "$(dirname "$PREFIX")" 2>/dev/null | awk 'NR==2 {print $4}')
    if [ -n "${_free_mb:-}" ] && [ "$_free_mb" -lt 2048 ]; then
        say "WARNING: only ${_free_mb}MB free on $(dirname "$PREFIX") — the matterjs-server build wants ~2GB."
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
fi

if [ ! -f "$PREFIX/config.json" ]; then
    say "Creating config.json from template (SQLite, data under $PREFIX/data)"
    if [ "$NO_MATTER" -eq 1 ]; then say "  --no-matter: disabling the Matter adapter (config.matter.enabled = false)"; fi
    node -e '
        const fs   = require("fs");
        const conf = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        conf.db = { type: "sqlite", path: process.argv[2] + "/data/auto.db" };
        // Keep the app in step with the install choice: skipping the middleware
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
# MATTERJS-SERVER (Matter middleware — its own service, its own upstream)
# ============================================================================
if [ "$NO_MATTER" -eq 0 ]; then
    # Default the matter ref to the version this release is pegged to (tested
    # against). An explicit --matter-ref overrides. Fall back to main if unset.
    if [ -z "$MATTER_REF" ]; then
        MATTER_REF="$(node -p "require('$RELEASE_DIR/server/package.json').matterjsServer || 'main'" 2>/dev/null || echo main)"
    fi
    # ⚠ Keyed on the .git directory, not on the folder existing. A clone that was
    # interrupted (power cut, network drop, full disk — all ordinary on a Pi)
    # leaves a directory behind, and testing `-d` alone sent that straight to
    # convergence, which skips out with "not installed" and returns SUCCESS. The
    # install then reported everything fine with no middleware at all.
    if [ -d "$PREFIX/matterjs-server" ] && [ ! -d "$PREFIX/matterjs-server/.git" ]; then
        fail "$PREFIX/matterjs-server exists but is not a git checkout (an interrupted clone?).
       Remove it and re-run:  sudo rm -rf $PREFIX/matterjs-server"
    fi

    if [ ! -d "$PREFIX/matterjs-server" ]; then
        say "Cloning matterjs-server ($MATTER_REF)..."
        git clone --depth 1 --branch "$MATTER_REF" "$MATTER_REPO" "$PREFIX/matterjs-server" \
            || git clone "$MATTER_REPO" "$PREFIX/matterjs-server"
        say "Installing matterjs-server (this is the slow part — several minutes)..."
        (cd "$PREFIX/matterjs-server" && npm install --no-audit --no-fund --loglevel=error)
        if [ ! -f "$PREFIX/matterjs-server/packages/matter-server/dist/esm/MatterServer.js" ]; then
            say "Building matterjs-server..."
            (cd "$PREFIX/matterjs-server" && npm run build)
        fi
        # Record the finished build, or the first update rebuilds it all again
        # (converge_matterjs trusts only the marker). Only when the clone really
        # is the ref: the fallback clone above lands on the default branch.
        if [ "$(git -C "$PREFIX/matterjs-server" describe --tags --always 2>/dev/null)" = "$MATTER_REF" ]; then
            printf '%s\n' "$MATTER_REF" > "$(matterjs_built_marker "$PREFIX")"
        fi
    else
        # Already installed — bring it in step with this release's peg (no-op if
        # already matching or if Matter is disabled). Never abort the install.
        converge_matterjs "$PREFIX" "$MATTER_REF" "$SERVICE_USER" \
            || say "Continuing despite matterjs-server convergence failure."
    fi

    # Which interface link-local peer addresses belong to. Set before the unit
    # is started below, so the very first run already has it — a device that
    # times out on a fresh install reads as broken hardware, not as a setting
    # nobody wrote yet. Re-running with --force repairs a file that lost it.
    ensure_primary_interface
    # Loopback only: matterjs-server has no login of its own (see _lib.sh).
    ensure_matterjs_loopback
    # Device clocks: a device with none asks hourly until it is told (_lib.sh).
    ensure_matterjs_time_sync
    # Thread devices reached through a border router on the LAN (_lib.sh).
    ensure_thread_routes
fi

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
    if [ "$NO_MATTER" -eq 0 ]; then unit matterjs-server.service; fi
    systemctl daemon-reload

    install_sudoers "$SERVICE_USER"

    # BLE commissioning needs raw HCI access from a non-root process. Skipped
    # with --no-matter: nothing consumes BLE, so there is no capability to grant.
    #
    # ★★ BEFORE the services start, and that ordering is the whole point. File
    # capabilities are applied at EXEC time, so granting this after matterjs-
    # server is already running leaves the running process without it. The
    # monitor reads CapEff from that live process, correctly reports "Server
    # can't use the Bluetooth radio", and a brand-new install greets its first
    # user with a setcap command to run by hand — which then stops appearing
    # after the next reboot re-execs node with the capability already on the
    # binary. A real fault that heals itself is indistinguishable from a phantom,
    # and it teaches people to ignore the one message that is always true.
    if [ "$NO_MATTER" -eq 0 ]; then grant_ble_capability "$NODE_BIN"; fi

    # Same ordering, same reason: matterjs-server should start on a radio that
    # is already on. See enable_bluetooth.
    if [ "$NO_MATTER" -eq 0 ]; then enable_bluetooth; fi

    if [ "$NO_START" -eq 0 ]; then
        if [ "$NO_MATTER" -eq 0 ]; then systemctl enable --now matterjs-server.service; fi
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
