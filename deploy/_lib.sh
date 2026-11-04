# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/_lib.sh — shared helpers for install.sh and update.sh
# ============================================================================
# Sourced, not executed. Requires bash. All functions use the globals
# REPO and PREFIX set by the calling script.
#
# NAMES — the same two-kind split as shared/Brand.js, which is the source of
# truth. Shell cannot import it: install.sh prints messages and resolves paths
# before any release tarball has been unpacked, so there is nothing to read yet.
# These are therefore a deliberate SECOND COPY.
#
#   SLUG  — ⚠ Install prefix, systemd unit, sudoers file, release asset.
#           Changing it strands every existing install, because the update.sh
#           doing the changing runs from the user's OLD copy. See shared/Brand.js.
#   BRAND — display only. ⚠ If you change it in shared/Brand.js, change it here
#           too; nothing checks that they agree.
# ============================================================================

SLUG="steadyfire"
BRAND="SteadyFire"

say()  { echo "[$SLUG] $*"; }
fail() { echo "[$SLUG] ERROR: $*" >&2; exit 1; }

# ----------------------------------------------------------------------------
# run_as <user> <command-string> — run a shell command as another user.
# When we're root and the target user differs, drop privileges with runuser
# (matterjs-server's checkout is owned by the service user, not root). In a
# non-root dev install, just run it directly.
# ----------------------------------------------------------------------------
run_as() {
    local user="$1"; shift
    if [ "$(id -u)" -eq 0 ] && [ "$user" != "root" ]; then
        runuser -u "$user" -- bash -c "$*"
    else
        bash -c "$*"
    fi
}

# ----------------------------------------------------------------------------
# converge_matterjs <prefix> <target-ref> <service-user>
#
# Bring an installed matterjs-server checkout to the version THIS
# release is pegged to. matterjs-server is a pegged implementation detail of the
# release, so it is kept in step automatically by the installer/updater — there
# is no user-facing "update middleware" action.
#
# No-op when: Matter isn't installed (no checkout), the Matter adapter is
# disabled in config, no peg is declared, or it's already at the target.
#
# git/npm run as <service-user>, which must own the checkout; the service
# restart runs as root. Build-before-restart: the restart happens only after a
# successful build, so a failed convergence never restarts into broken middleware
# — the running process keeps its old code in memory. Returns non-zero on
# failure; callers warn and continue (a failed middleware build must not block
# the update).
#
# ★ "Converged" is read from the BUILD MARKER (matterjs_built_marker), not from
# the tag plus a built file. The build does not clean dist/, so a build that died
# after checkout left the OLD MatterServer.js in place: the tag matched, the
# file existed, and every later run said "already at pegged version" over a
# half-rebuilt tree that the next restart would run. The marker is removed
# before any checkout or build and written only after a build succeeds.
# ----------------------------------------------------------------------------
matterjs_built_marker() {
    printf '%s' "$1/.matterjs-server-built"
}

converge_matterjs() {
    local prefix="$1" target="$2" user="$3"
    local dir="$prefix/matterjs-server"

    [ -d "$dir/.git" ] || { say "matterjs-server not installed — skipping convergence."; return 0; }
    [ -n "$target" ]   || { say "No matterjs-server peg declared in this release — skipping convergence."; return 0; }

    # Skip when the Matter adapter is turned off — no point rebuilding middleware
    # the server won't connect to.
    if [ -f "$prefix/config.json" ]; then
        local disabled
        disabled=$(node -e "try{const c=require(process.argv[1]);process.stdout.write(String(c.matter&&c.matter.enabled===false))}catch(e){process.stdout.write('false')}" "$prefix/config.json" 2>/dev/null || echo false)
        if [ "$disabled" = "true" ]; then
            say "Matter adapter disabled — skipping matterjs-server convergence."
            return 0
        fi
    fi

    local built="$dir/packages/matter-server/dist/esm/MatterServer.js"
    local marker
    marker=$(matterjs_built_marker "$prefix")
    local built_ref
    built_ref=$(tr -d '[:space:]' 2>/dev/null < "$marker" || true)

    local installed
    installed=$(run_as "$user" "git -C '$dir' describe --tags --always 2>/dev/null" | tr -d '[:space:]' || true)

    # ★★ The CHECKOUT being right is not the same as the middleware being USABLE.
    # This used to return "already at pegged version" on the tag alone — so an
    # install whose `npm install` or `npm run build` died (disk full, network
    # drop, power cut on a Pi) left a correctly-checked-out tree with NO built
    # artifact, and every subsequent run of the installer or updater cheerfully
    # declared it converged. The unit's ExecStart points at a file that does not
    # exist, matterjs-server never starts, and the installer said it was fine.
    #
    # Same rule as the readiness model: check the END STATE, not a component of
    # it. A missing artifact falls through to the build below, which is idempotent.
    if [ "$installed" = "$target" ] && [ "$built_ref" = "$target" ] && [ -f "$built" ]; then
        say "matterjs-server already at pegged version ($target)."
        return 0
    fi

    run_as "$user" "rm -f '$marker'"

    if [ "$installed" = "$target" ]; then
        # Right code, no finished build on record. Skip the network entirely —
        # re-fetching a tag we already have can itself fail ("would clobber
        # existing tag") and would abort the one thing this box actually needs,
        # which is a build. Installs that predate the marker land here once.
        say "matterjs-server is at $target with no record of a finished build — building it."
    else
        say "Converging matterjs-server: ${installed:-unknown} -> $target (this can take several minutes)..."

        # Fetch + check out the target. Try it as a tag first (the pegged case, and
        # what makes 'git describe' report the clean version); fall back to a plain
        # ref for an explicit branch override. -f discards the generated
        # package-lock.json churn that 'npm install' leaves behind.
        if ! { run_as "$user" "git -C '$dir' fetch --depth 1 origin 'refs/tags/${target}:refs/tags/${target}'" \
                && run_as "$user" "git -C '$dir' checkout -f '$target'"; } \
           && ! { run_as "$user" "git -C '$dir' fetch --depth 1 origin '$target'" \
                && run_as "$user" "git -C '$dir' checkout -f FETCH_HEAD"; }; then
            say "WARNING: matterjs-server fetch/checkout to $target FAILED — running version left untouched."
            return 1
        fi
    fi

    if run_as "$user" "cd '$dir' && npm install --no-audit --no-fund --loglevel=error" \
       && run_as "$user" "cd '$dir' && npm run build" \
       && [ -f "$built" ]; then
        run_as "$user" "printf '%s\\n' '$target' > '$marker'"
        if command -v systemctl >/dev/null 2>&1 \
           && systemctl list-unit-files matterjs-server.service >/dev/null 2>&1; then
            say "Restarting matterjs-server..."
            systemctl restart matterjs-server.service || say "WARNING: matterjs-server restart failed."
        fi
        say "matterjs-server converged to $target."
        return 0
    fi

    say "WARNING: matterjs-server build for $target FAILED. The running process still has the old code in memory, but"
    say "         the files on disk are half-built — re-run the updater before restarting matterjs-server or rebooting."
    return 1
}

# ----------------------------------------------------------------------------
# render_unit <unit-name> <release-dir> <node-bin> <user> <workdir>
#
# Expand a systemd unit template into /etc/systemd/system. __WORKDIR__ is passed
# separately from __PREFIX__ so one template serves both a released install
# (which runs out of the `current` symlink) and a working checkout run in place.
# ----------------------------------------------------------------------------
render_unit() {
    local unit="$1" release_dir="$2" node_bin="$3" user="$4" workdir="$5"
    sed -e "s|__PREFIX__|$PREFIX|g" -e "s|__NODE__|$node_bin|g" -e "s|__USER__|$user|g" \
        -e "s|__WORKDIR__|$workdir|g" -e "s|__BRAND__|$BRAND|g" \
        "$release_dir/deploy/systemd/$unit.template" > "/etc/systemd/system/$unit"
}

# ----------------------------------------------------------------------------
# install_sudoers <service-user> — allow the exact privileged commands the
# server needs, and nothing else.
#
# ★ ONE FILE, listing every command this server may run as root. Before this,
# the only privileged action (restarting matterjs-server for a BLE adapter
# change) was granted by a sudoers line the CONFIG PAGE told the user to paste
# by hand — a setup step that reads like a workaround, that a reinstall loses,
# and that grows a new copy-paste ritual with every feature that needs root.
# Adding reboot and shutdown that way would have made three.
#
# Deliberately NOT a blanket rule. Each entry names an absolute path and its
# full argument list, so this grants precisely: restart one named unit, reboot,
# power off. It cannot start an arbitrary unit, edit a unit, or run systemctl
# with any other verb. The one wildcard is the WiFi adapter's name, which
# differs between machines: `nmcli device connect` joins a saved network with
# the secret NetworkManager already holds, and cannot read or change either. `sudo -n -l <cmd>` against these exact strings is how
# Host.js checks permission before promising the user anything.
#
# Written 0440 root:root via a temp file + visudo -c: a sudoers file that fails
# to parse can lock the machine out of sudo entirely, so it is validated before
# it is ever placed.
#
# The authoritative list is in the code that invokes it: Host.PRIVILEGED_COMMANDS
# plus each adapter's sudoCommands(). That is what the running server composes
# into the rule the config page tells the user to paste, so if this ever falls
# behind, the UI still prints the correct line. Keep this a superset of both.
# ----------------------------------------------------------------------------
install_sudoers() {
    local user="$1"
    local dest=/etc/sudoers.d/$SLUG
    local tmp

    [ "$(id -u)" -eq 0 ] || { say "Not root — skipping sudoers rule."; return 0; }
    [ -n "$user" ]       || { say "No service user — skipping sudoers rule."; return 0; }

    tmp=$(mktemp)
    cat > "$tmp" <<EOF
# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it.
# Grants the server the exact privileged commands it invokes:
#   MatterAdapter.restartServer()      — apply a Bluetooth adapter change
#   MatterAdapter.backupSettle()       — hold matterjs-server still during a backup
#   Host.reboot()               — Server Config -> Reboot
#   Host.shutdown()             — Server Config -> Shut Down
#   Host.reconnectWifi()        — health check: WiFi NetworkManager gave up on
#   Host.unblockBluetooth()     — Server Config -> Bluetooth -> Turn on
# (Bootable backups have their OWN file, written by setup-backup.sh.)
$user ALL=(root) NOPASSWD: /usr/bin/systemctl restart matterjs-server, /usr/bin/systemctl stop matterjs-server, /usr/bin/systemctl start matterjs-server, /usr/bin/systemctl reboot, /usr/bin/systemctl poweroff, /usr/bin/nmcli --wait 0 device connect *, /usr/sbin/rfkill unblock bluetooth
EOF

    if ! visudo -cqf "$tmp" 2>/dev/null; then
        rm -f "$tmp"
        say "WARNING: generated sudoers rule failed validation — NOT installed."
        say "         Reboot/shutdown and the Bluetooth adapter change will report a permission error."
        return 0
    fi

    install -m 0440 -o root -g root "$tmp" "$dest"
    rm -f "$tmp"
    say "Installed $dest (restart/stop/start matterjs-server, reboot, poweroff, reconnect WiFi, unblock Bluetooth)."
}

# ----------------------------------------------------------------------------
# install_backup_tools <release-dir> <service-user> — everything a bootable
# backup needs, on a Raspberry Pi. design/Backup_Design.md. Called by
# setup-backup.sh (the operator's opt-in) and by refresh_backup_tools.
#
#   /usr/local/sbin/$SLUG-backup    the one root entry point (deploy/backup-clone.sh)
#   /usr/local/lib/$SLUG/rpi-clone  the copier it drives, pinned
#   /etc/sudoers.d/$SLUG-backup     lets the service account run the first
#
# ★★ OPT-IN, NOT PART OF install.sh (user decision 2026-10-06, the TTS
# precedent). It is a root tool that erases disks: only a box whose operator
# asked for backups carries it, or the sudo permission to run it. Its own
# sudoers FILE, so it is added and removed without touching the main rule.
#
# ★★ ALL ROOT-OWNED IN ROOT-OWNED DIRECTORIES. The sudoers line lets the service
# account run $SLUG-backup as root with any arguments, so whoever can edit that
# file, or anything it executes, IS root. The release directory belongs to the
# service account, which is why nothing is run from there.
#
# rpi-clone is pinned by COMMIT and CHECKSUM and kept in /usr/local/lib/$SLUG,
# a private copy: a user's own /usr/local/sbin/rpi-clone is theirs and is never
# touched. It is fetched from upstream on this machine, not redistributed (see
# THIRD_PARTY_LICENSES.md). Its version string says 2.0.27 in both the abandoned
# original and the maintained fork, so only the checksum identifies it.
#
# Returns non-zero, with the reason, on anything it could not do.
# ----------------------------------------------------------------------------
RPI_CLONE_REPO="geerlingguy/rpi-clone"
RPI_CLONE_COMMIT="0b57706cf1aa096652240fb5c7e04d57eb2845ae"
RPI_CLONE_SHA256="5594dca9129c95154c1f2e28c496feb7f4e49e5a5c356534b1341871970e74ca"
BACKUP_BIN="/usr/local/sbin/$SLUG-backup"

install_backup_tools() {
    local release_dir="$1" user="$2"
    local src="$release_dir/deploy/backup-clone.sh"
    local lib=/usr/local/lib/$SLUG
    local rule=/etc/sudoers.d/$SLUG-backup
    local tmp

    [ "$(id -u)" -eq 0 ]             || { say "ERROR: backup tools need root."; return 1; }
    [ -f /boot/firmware/config.txt ] || { say "ERROR: bootable backups need a Raspberry Pi (no /boot/firmware/config.txt)."; return 1; }
    [ -f "$src" ]                    || { say "ERROR: $src is missing from this release."; return 1; }
    { [ -n "$user" ] && id "$user" >/dev/null 2>&1; } \
                                     || { say "ERROR: no such service user: '$user'."; return 1; }

    # rpi-clone first: without it the rest is a door to an empty room.
    if ! { [ -f "$lib/rpi-clone" ] && \
           [ "$(sha256sum "$lib/rpi-clone" | cut -d' ' -f1)" = "$RPI_CLONE_SHA256" ]; }; then
        tmp=$(mktemp)
        if ! curl -fsSL "https://raw.githubusercontent.com/$RPI_CLONE_REPO/$RPI_CLONE_COMMIT/rpi-clone" -o "$tmp"; then
            rm -f "$tmp"; say "ERROR: could not download rpi-clone from github.com."; return 1
        fi
        if [ "$(sha256sum "$tmp" | cut -d' ' -f1)" != "$RPI_CLONE_SHA256" ]; then
            rm -f "$tmp"; say "ERROR: the downloaded rpi-clone does not match its pinned checksum — NOT installed."; return 1
        fi
        install -d -m 0755 -o root -g root "$lib"
        install -m 0755 -o root -g root "$tmp" "$lib/rpi-clone"
        rm -f "$tmp"
        say "Installed rpi-clone ($RPI_CLONE_REPO@${RPI_CLONE_COMMIT:0:7}) to $lib."
    fi

    tmp=$(mktemp)
    sed "s|@SLUG@|$SLUG|g" "$src" > "$tmp"
    install -m 0755 -o root -g root "$tmp" "$BACKUP_BIN"
    rm -f "$tmp"
    say "Installed $BACKUP_BIN."

    tmp=$(mktemp)
    {
        echo "# Installed by $BRAND setup-backup.sh. Remove this file to withdraw the permission."
        echo "# Grants the server the bootable-backup tool, with any arguments (it validates"
        echo "# its own — see deploy/backup-clone.sh)."
        echo "$user ALL=(root) NOPASSWD: $BACKUP_BIN"
    } > "$tmp"
    if ! visudo -cqf "$tmp" 2>/dev/null; then
        rm -f "$tmp"; say "ERROR: the generated sudoers rule failed validation — NOT installed."; return 1
    fi
    install -m 0440 -o root -g root "$tmp" "$rule"
    rm -f "$tmp"
    say "Installed $rule."
}

# ----------------------------------------------------------------------------
# refresh_backup_tools <release-dir> — on UPDATE, bring an opted-in box's backup
# tools to this release. A box that never ran setup-backup.sh is left alone:
# the presence of $BACKUP_BIN is the opt-in. Never fatal to the update.
# ----------------------------------------------------------------------------
refresh_backup_tools() {
    [ -e "$BACKUP_BIN" ] || return 0
    install_backup_tools "$1" "$(awk -F= '/^User=/{print $2; exit}' \
        /etc/systemd/system/$SLUG-server.service 2>/dev/null)" \
        || say "WARNING: backup tools not refreshed — re-run: sudo bash $PREFIX/current/deploy/setup-backup.sh"
}

# ----------------------------------------------------------------------------
# grant_ble_capability [node-binary] — let a NON-ROOT node open raw HCI sockets.
#
# ★ Without this, Bluetooth commissioning does not work and NOTHING SAYS SO.
# matter.js talks to the BLE controller over raw HCI sockets, which the kernel
# gates behind CAP_NET_RAW. matterjs-server runs as the service user, so the
# scan simply returns nothing — no error, no warning, no log line. The only
# symptom is:
#
#   Commission failed: discovery of node with discriminator N failed:
#   No commissionable device was discovered
#
# which reads like a device problem and is not one. `bluetooth_enabled: true` in
# get_server_info is no help either — it only means an adapter id was accepted.
#
# This went unnoticed through the whole of development because the dev host's
# nvm node had the capability set BY HAND years earlier and nvm binaries are not
# replaced by package upgrades. Every fresh install had it broken.
#
# ⚠ Re-applied on every UPDATE as well as install, deliberately: a node upgrade
# REPLACES the binary and silently drops its capabilities. An apt-managed node
# (/usr/bin/node) therefore loses BLE on any `apt upgrade` of nodejs, with the
# same misleading message. Re-granting is idempotent and costs nothing.
#
# Never fatal — a host with no setcap, or no Bluetooth at all, installs fine and
# the System Monitor reports the gap rather than the installer refusing to run.
# ----------------------------------------------------------------------------
grant_ble_capability() {
    local node_bin="${1:-$(command -v node 2>/dev/null)}"
    local real

    [ "$(id -u)" -eq 0 ] || { say "Not root — skipping BLE capability grant."; return 0; }
    [ -n "$node_bin" ]   || { say "No node binary found — skipping BLE capability grant."; return 0; }

    if ! command -v setcap >/dev/null 2>&1; then
        say "WARNING: setcap not found (install libcap2-bin) — Bluetooth commissioning will not work."
        return 0
    fi

    # Capabilities attach to the real file. Setting them on a symlink succeeds
    # and does nothing, which would be the worst possible outcome here: a silent
    # non-fix for a silent failure.
    real=$(readlink -f "$node_bin")
    [ -f "$real" ] || { say "node binary not resolvable — skipping BLE capability grant."; return 0; }

    if setcap cap_net_raw,cap_net_admin+eip "$real" 2>/dev/null; then
        say "Granted cap_net_raw to $real (Bluetooth commissioning)."
    else
        say "WARNING: could not setcap $real — Bluetooth commissioning will not work."
    fi
}

# ----------------------------------------------------------------------------
# enable_bluetooth — switch every Bluetooth radio on, and keep it on.
#
# ★ A new Pi can arrive with its radio off — rfkill-blocked, or simply not
# powered — and pairing a new Matter device needs it. A warning in the install
# summary was the old answer, and it is one line in a long scroll: the first
# real symptom was a device that "would not pair", hours later. The installer
# is root and is already granting Bluetooth access above, so it turns it on.
#
# EVERY radio, not BlueZ's default one: with a USB dongle beside the built-in
# radio the default may not be the one the server picks (BluetoothChoice).
# Both switches stay thrown across reboots — systemd-rfkill saves the unblock,
# and BlueZ powers a known controller up when it starts (AutoEnable).
#
# INSTALL only, never update: on a box already in use, a radio that is off may
# be somebody's decision. The System Monitor says so there, with a Turn on
# button in Server Config → Bluetooth.
#
# Never fatal — a machine with no Bluetooth is a fine server.
# ----------------------------------------------------------------------------
enable_bluetooth() {
    local dev name turned_on="" failed=""

    [ "$(id -u)" -eq 0 ] || return 0
    command -v bluetoothctl >/dev/null 2>&1 || return 0   # preflight already warned
    ls -d /sys/class/bluetooth/hci* >/dev/null 2>&1 || return 0   # no radio

    systemctl enable --now bluetooth.service >/dev/null 2>&1 \
        || say "WARNING: could not start bluetooth.service — Bluetooth commissioning will not work."
    command -v rfkill >/dev/null 2>&1 && rfkill unblock bluetooth 2>/dev/null

    for dev in /sys/class/bluetooth/hci*; do
        name=${dev##*/}
        case "$name" in *:*) continue ;; esac   # hci0:12 is a connection, not a radio
        if busctl get-property org.bluez /org/bluez/$name org.bluez.Adapter1 Powered 2>/dev/null | grep -q true; then
            continue
        fi
        # A radio that was blocked since boot initialises first, and BlueZ
        # refuses the power-on until it has — hence the short retry.
        for _ in 1 2 3 4 5 6 7 8 9 10; do
            busctl set-property org.bluez /org/bluez/$name org.bluez.Adapter1 Powered b true 2>/dev/null && break
            sleep 0.5
        done
        if busctl get-property org.bluez /org/bluez/$name org.bluez.Adapter1 Powered 2>/dev/null | grep -q true; then
            turned_on="$turned_on $name"
        else
            failed="$failed $name"
        fi
    done

    [ -z "$turned_on" ] || say "Turned Bluetooth on:$turned_on."
    [ -z "$failed" ]    || say "WARNING: could not turn Bluetooth on:$failed — use Server Config → Bluetooth → Turn on."
}

# ----------------------------------------------------------------------------
# set_matterjs_env <key> <value> — set one key in matter_data/matterjs.env,
# preserving every other key in the file
#
# ★ THE FILE HAS TWO WRITERS AND THEY MUST NOT CLOBBER EACH OTHER. The other is
# the app (MatterAdapter.prepareBluetoothAdapter, for the Bluetooth picker). Whole-file
# writes are why this is a merge and not a `>`: one writer rewriting the file to
# set its own key silently deletes the other's, and the loss only shows up as
# behaviour — devices timing out again, or BLE going quiet — with nothing
# anywhere naming the setting that went missing.
#
# ★ An existing key is LEFT ALONE. Every value here is a host fact this script
# only guesses at; a value already in the file was either put there by the app
# or typed by someone who knew better than the guess, and an update is not the
# moment to overrule either. Removing the line is how you ask for a fresh guess.
# ----------------------------------------------------------------------------
set_matterjs_env() {
    local key="$1" value="$2" file="$PREFIX/matter_data/matterjs.env"

    [ -n "$key" ] && [ -n "$value" ] || return 0

    if [ -f "$file" ] && grep -q "^${key}=" "$file" 2>/dev/null; then
        return 0
    fi

    mkdir -p "$(dirname "$file")"
    printf '%s=%s\n' "$key" "$value" >> "$file"
    say "matterjs.env: ${key}=${value}"
}

# ----------------------------------------------------------------------------
# ensure_primary_interface — tell matterjs-server which interface link-local
# peer addresses belong to
#
# ★★ WITHOUT THIS, A WI-FI MATTER DEVICE GOES OFFLINE ON A HEALTHY NETWORK.
# matter.js ranks an fe80:: address above every other candidate
# (ServerAddress.SelectionPreference), and a link-local address names no
# interface of its own — so it expands to one candidate PER HOST INTERFACE and
# tries them in turn. On a box that also runs Thread (wpan0) or a VPN
# (tailscale0), two of the three candidates cannot carry the packet, each dud
# burns ~45s, and the read times out as "Operation aborted" before the real
# interface is ever tried. The device answers ping throughout, which is what
# makes it read as a device fault rather than a routing one.
#
# --primary-interface declares .env("PRIMARY_INTERFACE"), so this is the flag by
# another name, and it goes in the env file rather than the unit for the reason
# refresh_server_unit gives: matterjs-server.service is never re-rendered, so a
# value baked into ExecStart would never reach an existing install.
#
# The interface is DETECTED, never assumed — wlan0 on this Pi, eth0 on a wired
# box, something else entirely on a host with two NICs. No default route means
# no answer, and no answer is better than a wrong one: matter.js's own
# all-interfaces behaviour is what we would be falling back to anyway.
# ----------------------------------------------------------------------------
ensure_primary_interface() {
    command -v ip >/dev/null 2>&1 || return 0

    local iface
    iface=$(ip route show default 2>/dev/null | awk '{print $5; exit}')
    [ -n "$iface" ] || { say "No default route — leaving PRIMARY_INTERFACE unset."; return 0; }

    set_matterjs_env PRIMARY_INTERFACE "$iface"
}

# ----------------------------------------------------------------------------
# ensure_matterjs_loopback — keep matterjs-server off the network
#
# ★★ matterjs-server HAS NO AUTHENTICATION, and by default it listens on every
# interface. Anyone who could reach port 5580 could send any command to any
# Matter device — unlock a door, open a pairing window, unpair the lot — with
# no account, past every check this server makes. Only this server talks to it,
# over loopback.
#
# `lo`, not an address: matterjs-server expands an interface name to every
# address on it, so this binds 127.0.0.1 AND ::1 with the one value
# LISTEN_ADDRESS takes — and `localhost` in matterServerUrl may resolve to
# either.
#
# In the env file rather than ExecStart for the reason ensure_primary_interface
# gives (the unit is never re-rendered), and as LISTEN_ADDRESS rather than
# --listen-address so it cannot shadow a deliberate setting in the file. An
# existing key is left alone, so a host that genuinely needs the middleware
# reachable keeps what it chose — at the price stated above.
#
# ⚠ Restarts a RUNNING middleware when it adds the key — otherwise the port
# stays open until the next reboot on exactly the boxes this is for.
# ----------------------------------------------------------------------------
ensure_matterjs_loopback() {
    local file="$PREFIX/matter_data/matterjs.env"
    grep -q '^LISTEN_ADDRESS=' "$file" 2>/dev/null && return 0

    set_matterjs_env LISTEN_ADDRESS lo
    restart_running_matterjs "bind it to loopback"
}

# ----------------------------------------------------------------------------
# ensure_matterjs_time_sync — let matterjs-server keep device clocks
#
# A Matter device with no clock of its own is told the time by its controller,
# and asks for it with an hourly TimeFailure event until it is. matterjs-server
# answers — on that event, on reconnect and every 24 hours, with the host's time
# zone and DST to a device that keeps local time — but only with
# ENABLE_TIME_SYNC, off by default because a host with no reliable NTP would
# hand every device a wrong time. Ours run systemd-timesyncd. Off, a device
# asked forever and nobody answered.
#
# An existing key is left alone, so a host without reliable time can turn it off.
# ----------------------------------------------------------------------------
ensure_matterjs_time_sync() {
    local file="$PREFIX/matter_data/matterjs.env"
    grep -q '^ENABLE_TIME_SYNC=' "$file" 2>/dev/null && return 0

    set_matterjs_env ENABLE_TIME_SYNC true
    restart_running_matterjs "turn on device time sync"
}

# ----------------------------------------------------------------------------
# ensure_thread_routes — accept the route to a Thread network from the LAN
#
# ★★ A SERVER WITH NO BORDER ROUTER OF ITS OWN STILL NEEDS THIS. Its Thread
# devices are reached through another machine's border router, which advertises
# the route over the LAN. Linux ignores an advertised route unless this setting
# allows it, and defaults it to 0. OTBR's own installer sets it, which is why it
# only ever went wrong on a machine without one: pairing can look fine, then the
# device never answers. Harmless on a machine with a border router, so there is
# no branch for it.
#
# Every interface rather than the detected one, so a box that moves from Wi-Fi
# to wired keeps working: udev re-runs systemd-sysctl as an interface appears.
# accept_ra is left alone — NetworkManager manages it where it takes routes
# itself. A host that ignores advertisements altogether shows up on the Thread
# icon in the System Monitor as "no route".
#
# ⚠ Not under --no-systemd: like the units, this belongs to whatever install
# owns this MACHINE, not to a scratch prefix.
# ----------------------------------------------------------------------------
ensure_thread_routes() {
    [ "${NO_SYSTEMD:-0}" -eq 0 ] || return 0
    [ "$(id -u)" -eq 0 ] || { say "Not root — skipping the Thread route setting."; return 0; }

    cat > /etc/sysctl.d/60-thread-routes.conf <<EOF
# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it.
# Lets this machine reach Thread devices through a border router on the LAN.
net.ipv6.conf.*.accept_ra_rt_info_max_plen = 64
EOF

    # Now, not at the next reboot. No IPv6 on a kernel leaves nothing to set.
    local setting
    for setting in /proc/sys/net/ipv6/conf/*/accept_ra_rt_info_max_plen; do
        if [ -w "$setting" ]; then echo 64 > "$setting" || true; fi
    done
    say "Installed /etc/sysctl.d/60-thread-routes.conf (accept routes to Thread networks from border routers on the LAN)."
}

# ----------------------------------------------------------------------------
# restart_running_matterjs <why> — restart the middleware so a matterjs.env key
# just added takes effect now. converge_matterjs only restarts when it rebuilds,
# so on an update already at the peg the setting would otherwise wait for the
# next reboot. A middleware that is not running starts with the file as it is.
#
# ⚠ Not under --no-systemd: the running middleware belongs to whatever install
# owns this MACHINE, not to the scratch prefix whose env file was just written.
# update.sh called this outside its own guard, and a rehearsal against a
# scratch prefix restarted the live matterjs-server.
# ----------------------------------------------------------------------------
restart_running_matterjs() {
    if [ "${NO_SYSTEMD:-0}" -eq 0 ] && command -v systemctl >/dev/null 2>&1 \
       && systemctl is-active --quiet matterjs-server.service; then
        say "Restarting matterjs-server to $1..."
        systemctl restart matterjs-server.service || say "WARNING: matterjs-server restart failed."
    fi
}

# ----------------------------------------------------------------------------
# converge_host <release-dir> — bring this machine into line with that release:
# its units, sudoers rule, backup tools, Bluetooth capability and matterjs.env
# settings. Every step is idempotent, so running it twice changes nothing.
#
# ★★ ONE LIST, TWO CALLERS, because the updater that installs a release is the
# INSTALLED one — any older release. Its own copy of these steps runs, and a
# step added since it shipped never does: a 0.5.5 updater wrote its own sudoers
# rule over the newer one and had no matterjs loopback step at all. So update.sh
# calls this, and the NEW release's Verify.js — the one file of it every
# updater runs, last and as root — calls it again whenever the list that ran was
# not its own, which on an ordinary update it is not (deploy/Verify.js).
#
# ★★ --prefix does NOT confine the host half — it writes /etc/systemd/system and
# /etc/sudoers.d, which belong to whatever install owns this MACHINE. Run against
# a scratch prefix on a live box without --no-systemd, this re-rendered the real
# piper-tts.service to point into the scratch dir and restarted it. The service
# user comes from the unit rather than SUDO_USER — the person running the
# updater is not necessarily the account the service runs as.
# ----------------------------------------------------------------------------
converge_host() {
    local release_dir="$1"

    if [ "${NO_SYSTEMD:-0}" -eq 0 ]; then
        refresh_server_unit "$release_dir"
        refresh_piper_unit  "$release_dir"
        install_sudoers "$(awk -F= '/^User=/{print $2; exit}' \
            /etc/systemd/system/$SLUG-server.service 2>/dev/null)"
        refresh_backup_tools "$release_dir"

        # Re-grant on every update, not just at install: a node upgrade replaces
        # the binary and silently drops its capabilities, taking BLE
        # commissioning with it and reporting a device-discovery failure instead.
        # The binary comes from the matterjs unit — that is the node that opens
        # the HCI socket, and it need not be the one on this shell's PATH.
        grant_ble_capability "$(awk -F'=' '/^ExecStart=/{print $2; exit}' \
            /etc/systemd/system/matterjs-server.service 2>/dev/null | awk '{print $1}')"

        ensure_thread_routes
    fi

    # The install's own matterjs.env, so under --no-systemd too. An install that
    # predates a setting has a file without it, and nothing else would ever add
    # it; a key already there is left alone. Before converge_matterjs, which is
    # what restarts the middleware.
    ensure_primary_interface
    # The one that matters most: an install from before it has matterjs-server
    # listening, unauthenticated, on every interface.
    ensure_matterjs_loopback
    ensure_matterjs_time_sync
}

# ----------------------------------------------------------------------------
# refresh_server_unit <release-dir> — re-render the installed server unit
#
# ★ Units were rendered by install.sh and NEVER AGAIN. A fix to the unit — the
# Restart=always that makes an in-app restart actually come back, say — shipped
# in a release that only new installs would ever see, while every existing box
# kept the broken copy forever. The template is code; an update has to deliver
# it like code.
#
# Re-renders in place, reusing the User=, WorkingDirectory= and node binary the
# ORIGINAL install chose, so install-time decisions survive and only the
# template body changes. Re-deriving node from `command -v node` would be wrong:
# the updater runs under sudo, where an nvm-installed node is not on PATH.
#
# Deliberately does NOT touch matterjs-server.service. That unit is legitimately
# hand-tuned after install (BLE adapter index, log level), so re-rendering it
# would silently revert the user's Bluetooth selection. The server unit
# has no user-tunable content — every value in it is derived here.
# ----------------------------------------------------------------------------
refresh_server_unit() {
    local release_dir="$1"
    local unit=/etc/systemd/system/$SLUG-server.service

    command -v systemctl >/dev/null 2>&1 || return 0
    [ -f "$unit" ] || return 0
    [ "$(id -u)" -eq 0 ] || { say "Not root — leaving $unit untouched."; return 0; }

    local user workdir node_bin
    user=$(awk    -F= '/^User=/             {print $2; exit}' "$unit")
    workdir=$(awk -F= '/^WorkingDirectory=/ {print $2; exit}' "$unit")
    node_bin=$(awk '/^ExecStart=/ {sub(/^ExecStart=/, ""); print $1; exit}' "$unit")

    if [ -z "$user" ] || [ -z "$workdir" ] || [ -z "$node_bin" ]; then
        say "WARNING: could not parse $unit — leaving it untouched."
        return 0
    fi

    render_unit $SLUG-server.service "$release_dir" "$node_bin" "$user" "$workdir"
    systemctl daemon-reload
    say "Refreshed $SLUG-server.service from this release's template."
}

# ----------------------------------------------------------------------------
# refresh_piper_unit <release-dir> — re-render the speech unit, IF installed
#
# Same lesson as refresh_server_unit: a template fix that only reaches new
# installs is not shipped. Absent unit = TTS was never set up here, which is the
# ordinary case and not a failure — setup-tts.sh is what creates it.
#
# Safe to re-render for the same reason the server unit is: nothing in it is
# hand-tuned. The one host-specific value, which voice to preload, lives in
# <prefix>/piper.env and is not touched here.
# ----------------------------------------------------------------------------
refresh_piper_unit() {
    local release_dir="$1"
    local unit=/etc/systemd/system/piper-tts.service

    command -v systemctl >/dev/null 2>&1 || return 0
    [ -f "$unit" ] || return 0
    [ "$(id -u)" -eq 0 ] || { say "Not root — leaving $unit untouched."; return 0; }

    local user
    user=$(awk -F= '/^User=/ {print $2; exit}' "$unit")
    [ -n "$user" ] || { say "WARNING: could not parse $unit — leaving it untouched."; return 0; }

    render_unit piper-tts.service "$release_dir" "" "$user" "$PREFIX/voices"
    systemctl daemon-reload
    # Restarted, not just reloaded: the running process still holds the old
    # command line until it is replaced.
    systemctl try-restart piper-tts.service
    say "Refreshed piper-tts.service from this release's template."
}

# ----------------------------------------------------------------------------
# need <command> [hint] — preflight: fail with instructions if a tool is missing
# ----------------------------------------------------------------------------
need() {
    command -v "$1" >/dev/null 2>&1 || fail "'$1' is required but not installed.${2:+ $2}"
}

# ----------------------------------------------------------------------------
# check_node — require Node.js >= 22 (node:sqlite), recommend 24.x
# ----------------------------------------------------------------------------
check_node() {
    need node "Install Node.js 24.x (https://nodejs.org or your distro's NodeSource repo)."
    need npm
    local major
    major=$(node -p 'process.versions.node.split(".")[0]')
    [ "$major" -ge 22 ] || fail "Node.js >= 22 required (found $(node -v)). 24.x is recommended."
}

# ----------------------------------------------------------------------------
# GitHub access. Set GITHUB_TOKEN for private repos (e.g. pre-publication
# testing): GITHUB_TOKEN=$(gh auth token) or a PAT with repo read access.
# Public repos need no token. Assets are fetched through the API asset URL
# with Accept: octet-stream — that works both authenticated and anonymous.
# ----------------------------------------------------------------------------

# github_latest_release — set TAG and URL ("<tag>", "<asset-api-url>") for the
# newest release, or stop the script.
#
# ⚠ It sets globals rather than printing, and the difference is the bug it
# fixes. Callers used to read its output with `read TAG URL <<< "$(...)"`, and a
# failure inside that substitution does not trip `set -e`: TAG came back empty,
# an empty version sorts below every real one, and update.sh reported "Already
# up to date" whenever the lookup failed — offline, rate-limited, or a release
# with no tarball under this SLUG — while the app said an update was waiting.
github_latest_release() {
    _github_release "releases/latest" "the latest release"
}

# github_release_by_tag <tag> — the same, for one named release: the stepping
# stone a database too old for this release has to pass through first
# (deploy/SteppingStone.js).
github_release_by_tag() {
    _github_release "releases/tags/$1" "release $1"
}

_github_release() {
    local out
    out=$(curl -fsSL ${GITHUB_TOKEN:+-H "Authorization: Bearer $GITHUB_TOKEN"} \
        -H "Accept: application/vnd.github+json" \
        "https://api.github.com/repos/${REPO}/$1" | node -e '
        let raw = "";
        process.stdin.on("data", d => raw += d);
        process.stdin.on("end", () => {
            // An empty body means curl already failed and said why; a stack trace
            // on top of that would bury its one useful line.
            let rel;
            try { rel = JSON.parse(raw); } catch { process.exit(1); }
            const slug  = process.argv[1];
            const asset = (rel.assets || []).find(a => a.name.startsWith(slug + "-") && a.name.endsWith(".tar.gz"));
            if (!asset) { console.error("No " + slug + "-*.tar.gz asset on release " + rel.tag_name); process.exit(1); }
            console.log(rel.tag_name + " " + asset.url);
        });
    ' "$SLUG") || fail "Could not look up $2 of $REPO (see the message above)."
    read -r TAG URL <<< "$out"
    [ -n "$TAG" ] && [ -n "$URL" ] || fail "$2 of $REPO has no $SLUG-*.tar.gz to install."
}

# download_release_asset <asset-api-url> <dest-file>
download_release_asset() {
    curl -fL ${GITHUB_TOKEN:+-H "Authorization: Bearer $GITHUB_TOKEN"} \
        -H "Accept: application/octet-stream" -o "$2" "$1"
}

# ----------------------------------------------------------------------------
# unpack_release <tarball> — unpack into $PREFIX/releases/<version>/ and echo
# the version. Refuses to overwrite an existing release dir.
# ----------------------------------------------------------------------------
unpack_release() {
    local tarball="$1" stage version dest
    stage=$(mktemp -d)
    tar -xzf "$tarball" -C "$stage"
    # Tarball content is at the stage root (no wrapper dir).
    [ -f "$stage/server/package.json" ] || fail "Tarball is missing server/package.json — not a $BRAND release."
    version=$(node -p "require('$stage/server/package.json').version")
    dest="$PREFIX/releases/$version"

    # ⚠ mktemp -d is 0700, and moving that directory into place made the release
    # tree 0700 while every other directory here is 0775 — inherited rather than
    # chosen. Set it explicitly so the mode is a decision.
    chmod 0755 "$stage"

    if [ -e "$dest" ]; then
        # ★ Re-running the installer is the natural way to repair a run that died
        # partway (a matterjs build killed by a full disk, a dropped network).
        # Refusing outright turned that instinct into "rm -rf a path you must
        # retype correctly, while a service may still be running from it".
        # --force replaces the release tree, which holds ONLY tarball content —
        # config.json, .env, data/, certs/, logs/ and matter_data/ all live at
        # the prefix and are never touched.
        [ "${FORCE_REINSTALL:-0}" -eq 1 ] \
            || fail "Release $version already exists at $dest.
       Re-run with --force to replace it (your config and database are untouched)."

        # Swap rather than delete-then-extract, so an interrupted replace cannot
        # leave `current` pointing at nothing.
        rm -rf "$dest.replacing"
        mv "$dest" "$dest.replacing"
        mv "$stage" "$dest"
        rm -rf "$dest.replacing"
    else
        mkdir -p "$PREFIX/releases"
        mv "$stage" "$dest"
    fi

    echo "$version"
}

# ----------------------------------------------------------------------------
# wire_release <release-dir> — link the shared (update-surviving) files into a
# release dir and install the server's production dependencies.
#
# The server resolves config.json/.env/certs/logs relative to its code tree,
# so each release gets symlinks to the shared copies under $PREFIX.
# ----------------------------------------------------------------------------
wire_release() {
    local dir="$1"
    ln -sfn "$PREFIX/config.json" "$dir/config.json"
    ln -sfn "$PREFIX/.env"        "$dir/.env"
    ln -sfn "$PREFIX/certs"       "$dir/certs"
    ln -sfn "$PREFIX/logs"        "$dir/logs"
    say "Installing server dependencies (this can take a few minutes on a Pi)..."
    (cd "$dir/server" && npm install --omit=dev --no-audit --no-fund --loglevel=error)
}

# ----------------------------------------------------------------------------
# activate_release <version> — atomically point 'current' at a release
# ----------------------------------------------------------------------------
activate_release() {
    ln -sfn "$PREFIX/releases/$1" "$PREFIX/current"
}

# ----------------------------------------------------------------------------
# current_version — version of the active release, or "" if none
# ----------------------------------------------------------------------------
current_version() {
    [ -f "$PREFIX/current/server/package.json" ] || { echo ""; return; }
    node -p "require('$PREFIX/current/server/package.json').version"
}

# ----------------------------------------------------------------------------
# prune_releases <keep-n> — delete old release dirs, never the active one
# ----------------------------------------------------------------------------
prune_releases() {
    local keep="$1" active
    active=$(readlink -f "$PREFIX/current" 2>/dev/null || true)
    ls -1 "$PREFIX/releases" 2>/dev/null | sort -V | head -n -"$keep" | while read -r v; do
        [ "$(readlink -f "$PREFIX/releases/$v")" = "$active" ] && continue
        say "Pruning old release $v"
        rm -rf "$PREFIX/releases/$v"
    done
}
