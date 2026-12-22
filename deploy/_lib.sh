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

# fetch <curl args> — curl, giving up on a network that stops answering. Without
# this, a connection that stalls mid-transfer (Wi-Fi that drops without a reset)
# waits for ever: in the app's server update that is the Node.js download, with
# the server STOPPED, for the update unit's 90 minutes. 20 s to connect, then
# under 1 KB/s for a whole minute is a stall. Every download here goes through it.
fetch() { curl --connect-timeout 20 --speed-limit 1024 --speed-time 60 "$@"; }

# json_string <text> — the text as a JSON string, for the status files the
# scripts here write and the server reads. One line: a newline becomes a space.
json_string() {
    local s=${1//\\/\\\\}
    s=${s//\"/\\\"}
    s=${s//$'\n'/ }
    s=${s//$'\t'/ }
    printf '"%s"' "$s"
}

# is_raspberry_pi — can this machine do bootable backups at all? The same test
# deploy/backup-clone.sh makes before it touches a disk. The app's own check is
# looser on purpose (Host.js backupSupported).
is_raspberry_pi() {
    [ -f /boot/firmware/config.txt ] && grep -qa '^Raspberry Pi' /proc/device-tree/model 2>/dev/null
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
# ★ ONE FILE, listing every command this server may run as root.
#
# Deliberately NOT a blanket rule. Each entry names an absolute path and its
# full argument list, so this grants precisely: reboot, power off, starting the OS update unit.
# The one entry with any arguments is the Thread radio chooser, a root-owned
# program that checks its own (ensure_thread_radio); it is listed even where
# it is not installed, and /usr/local/sbin is root's, so nobody else can put
# it there. It cannot start any other unit, edit a unit, or run systemctl
# with any other verb. No wildcard: in sudoers a `*` matches spaces too, so it
# would allow any arguments where it stands. The WiFi entries name the adapters
# this machine has now; one plugged in later waits for the next update, which
# writes this file again. `nmcli device connect` joins a saved network with
# the secret NetworkManager already holds, and cannot read or change either;
# `ip link set <adapter> down|up` restarts one that went deaf while connected,
# which the server's own CAP_NET_ADMIN already allows. `nmcli device wifi list
# --rescan yes` scans for networks, which polkit refuses a process with no
# login session; it reads no secret.
# `sudo -n -l <cmd>` against these exact strings is how Host.js checks
# permission before promising the user anything.
#
# Written 0440 root:root via a temp file + visudo -c: a sudoers file that fails
# to parse can lock the machine out of sudo entirely, so it is validated before
# it is ever placed.
#
# The authoritative list is in the code that invokes it: Host.privilegedCommands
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

    local wifi="" net name
    for net in /sys/class/net/*; do
        { [ -e "$net/phy80211" ] || [ -e "$net/wireless" ]; } || continue
        name=${net##*/}
        [[ "$name" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}$ ]] || continue
        wifi="$wifi, /usr/bin/nmcli --wait 0 device connect $name, /usr/sbin/ip link set $name down, /usr/sbin/ip link set $name up"
    done

    tmp=$(mktemp)
    cat > "$tmp" <<EOF
# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it.
# Grants the server the exact privileged commands it invokes:
#   Host.reboot()               — Server Config -> Reboot
#   Host.shutdown()             — Server Config -> Shut Down
#   Host.reconnectWifi()        — health check: WiFi NetworkManager gave up on
#   Host.restartWifi()          — health check: WiFi connected but passing nothing
#   Host.listWifiNetworks()     — Matter -> Wi-Fi Credentials: scan for networks
#   Host.unblockBluetooth()     — Server Config -> Bluetooth -> Turn on
#   Host.startOsUpdate()        — System Settings -> Operating System Updates
#   Host.startServerUpdate()    — System Maintenance -> Server Update
#   BorderRouterInstall.begin() — Matter -> Thread -> Install border router;
#                                 Update border router, and after a server
#                                 update that worked (the otbr-update unit)
#   Backup.setUp()              — System Maintenance -> Backup -> Set up backups
#   $SLUG-thread-radio          — Matter -> Thread -> Radio (any arguments: it
#                                 checks its own, and is root-owned)
# (Running a bootable backup has its OWN file, written by setup-backup.sh.)
$user ALL=(root) NOPASSWD: /usr/bin/systemctl reboot, /usr/bin/systemctl poweroff, /usr/bin/systemctl --no-block start $SLUG-os-update.service, /usr/bin/systemctl --no-block start $SLUG-update.service, /usr/bin/systemctl --no-block start $SLUG-otbr-install.service, /usr/bin/systemctl --no-block start $SLUG-otbr-update.service, /usr/bin/systemctl --no-block start $SLUG-backup-setup.service, /usr/bin/nmcli device wifi list --rescan yes, /usr/sbin/rfkill unblock bluetooth, $THREAD_RADIO_BIN$wifi
EOF

    if ! visudo -cqf "$tmp" 2>/dev/null; then
        rm -f "$tmp"
        say "WARNING: generated sudoers rule failed validation — NOT installed."
        say "         Reboot/shutdown and the Bluetooth adapter change will report a permission error."
        return 0
    fi

    install -m 0440 -o root -g root "$tmp" "$dest"
    rm -f "$tmp"
    say "Installed $dest (reboot, poweroff, start OS updates, update the server, install the border router, set up backups, reconnect, restart and scan WiFi, unblock Bluetooth, choose the Thread radio)."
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
# asked for backups carries it, or the sudo permission to run it. Asking is
# either the command or Set up backups on the Backup card (ensure_backup_setup,
# user 2026-12-20). Its own sudoers FILE, so it is added and removed without
# touching the main rule.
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
    is_raspberry_pi                  || { say "ERROR: bootable backups need a Raspberry Pi."; return 1; }
    [ -f "$src" ]                    || { say "ERROR: $src is missing from this release."; return 1; }
    { [ -n "$user" ] && id "$user" >/dev/null 2>&1; } \
                                     || { say "ERROR: no such service user: '$user'."; return 1; }

    # rpi-clone first: without it the rest is a door to an empty room.
    if ! { [ -f "$lib/rpi-clone" ] && \
           [ "$(sha256sum "$lib/rpi-clone" | cut -d' ' -f1)" = "$RPI_CLONE_SHA256" ]; }; then
        tmp=$(mktemp)
        if ! fetch -fsSL "https://raw.githubusercontent.com/$RPI_CLONE_REPO/$RPI_CLONE_COMMIT/rpi-clone" -o "$tmp"; then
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
# ensure_lan_ipv6 — keep IPv6 on the LAN connection after the link drops
#
# ★★ ONE WI-FI DROP SWITCHES IPV6 OFF FOR GOOD. Raspberry Pi Imager's
# network-config gives eth0 `dhcp6: true` and wlan0 only `dhcp4: true`, which
# netplan renders as ipv6.method=ignore on the Wi-Fi connection: NetworkManager
# leaves IPv6 to the kernel. That works from boot, so nothing looks wrong. But
# the first time the link fails, NetworkManager sets disable_ipv6=1 on the
# interface, and under `ignore` it never sets it back. IPv4 returns and the
# server looks fine; every Wi-Fi Matter device, and every Thread device reached
# through another machine's border router, is gone. On 2026-11-12 a 90-second
# router blip did this to two servers at once, and one stayed that way.
#
# ★ `auto`, not a repair after each drop. It is what the same file already
# gives eth0, and NetworkManager under `auto` installs the advertised routes to
# a Thread network itself — the one thing a server without a border router of
# its own needs (ensure_thread_routes covers the kernel's half).
#
# Only `ignore` is changed: it is the default nobody chose. `disabled`,
# `manual` and `link-local` are somebody's decision and are left alone. A host
# without NetworkManager is not affected by this and is skipped.
#
# A WIRED connection gets the change now (`device reapply`, which does not
# drop the link), so a server already stranded comes back without a reboot.
#
# ★★ NEVER `device reapply` A WI-FI CONNECTION. Re-running IPv6 setup on a link
# that is already up makes NetworkManager tell the Wi-Fi driver "addressing
# running, do not scan" (nl80211 crit_proto DHCP, act_stage3_ip_config), and it
# says "done" only on a state change, which a reapply never makes. Broadcom's
# brcmfmac — every Raspberry Pi from the 3 B+ on — then refuses EVERY scan
# ("Scanning suppressed: status (4)") until the link next drops. Both fresh
# installs on pi3 (2026-11-25) did this: the Wi-Fi chooser saw only the access
# point in use, and the Pi could not roam. So a Wi-Fi connection keeps its saved
# `auto` for its next connect, and gets IPv6 back now from the kernel switch the
# same way a failed reapply always did.
#
# ⚠ Not under --no-systemd: like the units, this belongs to whatever install
# owns this MACHINE, not to a scratch prefix.
# ----------------------------------------------------------------------------
ensure_lan_ipv6() {
    [ "${NO_SYSTEMD:-0}" -eq 0 ] || return 0
    [ "$(id -u)" -eq 0 ] || { say "Not root — leaving IPv6 on the network connections as it is."; return 0; }
    command -v nmcli >/dev/null 2>&1 || return 0
    [ "$(nmcli -t -f RUNNING general 2>/dev/null)" = "running" ] || return 0

    local uuid type dev
    while IFS=: read -r uuid type; do
        case "$type" in 802-11-wireless|802-3-ethernet) ;; *) continue ;; esac
        [ "$(nmcli -g ipv6.method connection show "$uuid" 2>/dev/null </dev/null)" = "ignore" ] || continue

        if ! nmcli connection modify "$uuid" ipv6.method auto </dev/null; then
            say "WARNING: could not turn on IPv6 for network connection $uuid — Wi-Fi Matter devices may drop off after a network outage."
            continue
        fi
        say "Turned on IPv6 for network connection $uuid (it was left to the system, and lost after any link drop)."

        # Applied now on the interface it is up on, if it is up at all — by a
        # reapply on a wired link only (see the header). The profile is saved
        # either way; the kernel switch only restores IPv6 until the next time
        # the connection comes up, which then uses `auto`.
        dev=$(nmcli -g GENERAL.DEVICES connection show "$uuid" 2>/dev/null </dev/null)
        [ -n "$dev" ] || continue
        if [ "$type" = "802-11-wireless" ] || ! nmcli device reapply "$dev" >/dev/null 2>&1 </dev/null; then
            [ -w "/proc/sys/net/ipv6/conf/$dev/disable_ipv6" ] \
                && echo 0 > "/proc/sys/net/ipv6/conf/$dev/disable_ipv6" || true
        fi
    done < <(nmcli -t -f UUID,TYPE connection show 2>/dev/null)
}

# ----------------------------------------------------------------------------
# ensure_wifi_reconnect <release-dir> — bring Wi-Fi back after NetworkManager
# gives up on it
#
# One failed WPA handshake makes NetworkManager ask for a new password; with
# nobody to answer on a headless machine it blocks the connection from ever
# autoconnecting again, and the server is off the network until a reboot
# (pi3, 2026-11-16: 20 hours). The why is in deploy/wifi-reconnect.sh.
#
#   /usr/local/sbin/$SLUG-wifi-reconnect             the script, root-owned
#   /etc/systemd/system/$SLUG-wifi-reconnect.service  runs it once
#   /etc/systemd/system/$SLUG-wifi-reconnect.timer    every two minutes
#
# ★ ROOT-OWNED, NEVER RUN FROM THE RELEASE: the release directory belongs to the
# service account, and a root unit executing it would make that account root.
# Same rule as the backup tools.
# ⚠ Not under --no-systemd: it belongs to whatever install owns this MACHINE.
# ----------------------------------------------------------------------------
ensure_wifi_reconnect() {
    local release_dir="$1"
    [ "${NO_SYSTEMD:-0}" -eq 0 ] || return 0
    [ "$(id -u)" -eq 0 ] || { say "Not root — leaving Wi-Fi reconnection to NetworkManager."; return 0; }
    command -v nmcli >/dev/null 2>&1 || return 0

    local src="$release_dir/deploy/wifi-reconnect.sh"
    [ -f "$src" ] || { say "WARNING: $src is missing from this release — Wi-Fi will not be brought back after NetworkManager gives up."; return 0; }

    local bin="/usr/local/sbin/$SLUG-wifi-reconnect"
    local unit="/etc/systemd/system/$SLUG-wifi-reconnect"
    local tmp changed=0
    tmp=$(mktemp)

    sed "s|@SLUG@|$SLUG|g" "$src" > "$tmp"
    if ! { [ -f "$bin" ] && cmp -s "$tmp" "$bin"; }; then
        install -m 0755 -o root -g root "$tmp" "$bin"; changed=1
    fi

    printf '%s\n' \
        "# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it." \
        "[Unit]" \
        "Description=$BRAND: bring Wi-Fi back after NetworkManager gives up" \
        "After=NetworkManager.service" \
        "" \
        "[Service]" \
        "Type=oneshot" \
        "ExecStart=$bin" > "$tmp"
    if ! { [ -f "$unit.service" ] && cmp -s "$tmp" "$unit.service"; }; then
        install -m 0644 -o root -g root "$tmp" "$unit.service"; changed=1
    fi

    printf '%s\n' \
        "# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it." \
        "[Unit]" \
        "Description=$BRAND: check Wi-Fi every two minutes" \
        "" \
        "[Timer]" \
        "OnBootSec=2min" \
        "OnUnitActiveSec=2min" \
        "AccuracySec=30s" \
        "" \
        "[Install]" \
        "WantedBy=timers.target" > "$tmp"
    if ! { [ -f "$unit.timer" ] && cmp -s "$tmp" "$unit.timer"; }; then
        install -m 0644 -o root -g root "$tmp" "$unit.timer"; changed=1
    fi
    rm -f "$tmp"

    [ "$changed" -eq 1 ] && systemctl daemon-reload
    if ! systemctl enable --now "$SLUG-wifi-reconnect.timer" >/dev/null 2>&1; then
        say "WARNING: could not start $SLUG-wifi-reconnect.timer — Wi-Fi will not be brought back after NetworkManager gives up."
        return 0
    fi
    [ "$changed" -eq 1 ] && say "Installed $SLUG-wifi-reconnect.timer (Wi-Fi comes back after NetworkManager gives up on it)."
    return 0
}

# ----------------------------------------------------------------------------
# ensure_os_updates <release-dir> — the operating system's automatic updates
#
#   /usr/local/sbin/$SLUG-os-update          the run (deploy/os-update.sh)
#   /etc/systemd/system/$SLUG-os-update.service  the oneshot that runs it
#
# The server starts the unit — the one thing the main sudoers rule grants it
# here — at the time System Settings says, or after each scheduled backup
# (server/classes/host/OsUpdates.js). Not enabled and no timer: the server is
# the one clock. Installed on every machine with apt; the SWITCH is the app's,
# and with it off nothing runs. The packages it needs (unattended-upgrades,
# needrestart) are installed by its own first run, not here, so a machine whose
# owner never switches updates on is left exactly as it was.
#
# ★ RefuseManualStop=yes is what needrestart reads as "never restart this", so
# the run cannot be killed by the restarts it asks for. It is also stopped only
# by a shutdown or its own time limit, never mid-dpkg by hand.
# ★ Root-owned under /usr/local/sbin, never run from the release directory —
# the backup tools' rule (see install_backup_tools).
# ⚠ Not under --no-systemd: it belongs to whatever install owns this MACHINE.
# ----------------------------------------------------------------------------
ensure_os_updates() {
    local release_dir="$1"
    [ "${NO_SYSTEMD:-0}" -eq 0 ] || return 0
    [ "$(id -u)" -eq 0 ] || { say "Not root — automatic operating system updates not installed."; return 0; }
    command -v apt-get >/dev/null 2>&1 || { say "No apt on this system — automatic operating system updates are not available."; return 0; }
    command -v systemctl >/dev/null 2>&1 || return 0

    local src="$release_dir/deploy/os-update.sh"
    [ -f "$src" ] || { say "WARNING: $src is missing from this release — automatic operating system updates are not available."; return 0; }

    local bin="/usr/local/sbin/$SLUG-os-update"
    local unit="/etc/systemd/system/$SLUG-os-update.service"
    local tmp changed=0
    tmp=$(mktemp)

    sed "s|@SLUG@|$SLUG|g" "$src" > "$tmp"
    if ! { [ -f "$bin" ] && cmp -s "$tmp" "$bin"; }; then
        install -m 0755 -o root -g root "$tmp" "$bin"; changed=1
    fi

    printf '%s\n' \
        "# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it." \
        "# Started by the $BRAND server (System Settings -> Operating System Updates)." \
        "[Unit]" \
        "Description=$BRAND: install the operating system's updates" \
        "After=network-online.target" \
        "Wants=network-online.target" \
        "RefuseManualStop=yes" \
        "" \
        "[Service]" \
        "Type=oneshot" \
        "ExecStart=$bin" \
        "TimeoutStartSec=3h" \
        "Nice=10" > "$tmp"
    if ! { [ -f "$unit" ] && cmp -s "$tmp" "$unit"; }; then
        install -m 0644 -o root -g root "$tmp" "$unit"; changed=1
    fi
    rm -f "$tmp"

    [ "$changed" -eq 1 ] || return 0
    systemctl daemon-reload
    say "Installed $SLUG-os-update (automatic operating system updates — switched on and off in System Settings)."
    return 0
}

# ----------------------------------------------------------------------------
# ensure_thread_radio <release-dir> — what lets the app choose the Thread radio
# (design/Network_Radio_Design.md D2, D5, D12)
#
#   /usr/local/lib/$SLUG/thread-radio/          root-owned copies of the four
#       ThreadRadioBridge.js ThreadRadioChooser.js ThreadRadio.js Mdns.js
#       package.json                            ("type": "module")
#   /usr/local/sbin/$SLUG-thread-radio-bridge   otbr-agent's child for a network
#                                               radio, and its --wait
#   /usr/local/sbin/$SLUG-thread-radio          the chooser the server runs
#                                               through sudo
#
# On every install and update, so choosing a radio never needs setup-otbr.sh
# re-run (that would rebuild the border router). Installs only; nothing here
# changes which radio is in use. A border router already running on its bridge
# keeps the code it started with until its next restart.
#
# ★★ ONLY WITH A NODE ROOT CAN TRUST. Both launchers run node as root, so a
# node anyone else can replace would make them root: on a box whose node is
# under a person's home (nvm), the chooser would hand root to that account.
# The node used must be owned by root, with no group or other write, and so
# must every directory above it. Without one nothing is installed and the app
# cannot choose a network radio here; a USB radio is unaffected.
# ★ The launchers clear the environment (NODE_OPTIONS could load any code) and
# run the node by its resolved path. The bridge's stderr is otbr-agent's pty,
# so its launcher sends it to /dev/null before node starts.
# ★ Root-owned under /usr/local, never run from the release directory — the
# backup tools' rule (see install_backup_tools).
# ⚠ Not under --no-systemd: it belongs to whatever install owns this MACHINE.
# ----------------------------------------------------------------------------
THREAD_RADIO_BIN="/usr/local/sbin/$SLUG-thread-radio"
THREAD_RADIO_FILES="ThreadRadioBridge.js ThreadRadioChooser.js ThreadRadio.js Mdns.js"

# A file root alone can change: root's, not group- or other-writable, and the
# same for every directory up to /. Its resolved path on stdout.
_root_trusted() {
    local p mode
    p=$(readlink -f "$1" 2>/dev/null) || return 1
    [ -f "$p" ] || return 1
    echo "$p"
    while :; do
        [ "$(stat -c %u "$p")" = 0 ] || return 1
        mode=$(stat -c %a "$p")
        (( (8#$mode & 8#022) == 0 )) || return 1
        [ "$p" = / ] && return 0
        p=$(dirname "$p")
    done
}

ensure_thread_radio() {
    local release_dir="$1"
    [ "${NO_SYSTEMD:-0}" -eq 0 ] || return 0
    [ "$(id -u)" -eq 0 ] || { say "Not root — the Thread radio chooser not installed."; return 0; }

    local src="$release_dir/server/classes/host" f
    for f in $THREAD_RADIO_FILES; do
        [ -f "$src/$f" ] || { say "WARNING: $src/$f is missing from this release — the Thread radio cannot be chosen in the app."; return 0; }
    done

    # The server's own node first, then the system's.
    local node="" candidate
    for candidate in \
        "$(awk '/^ExecStart=/ {sub(/^ExecStart=/, ""); print $1; exit}' /etc/systemd/system/$SLUG-server.service 2>/dev/null)" \
        "$(command -v node 2>/dev/null)" /usr/bin/node /usr/local/bin/node; do
        [ -n "$candidate" ] || continue
        node=$(_root_trusted "$candidate") && break
        node=""
    done
    if [ -z "$node" ]; then
        say "No Node.js here that only root can change, so the Thread radio cannot be chosen in the app (a USB radio still works)."
        return 0
    fi

    local lib="/usr/local/lib/$SLUG/thread-radio"
    local bridge="/usr/local/sbin/$SLUG-thread-radio-bridge"
    local tmp changed=0
    install -d -m 0755 -o root -g root "/usr/local/lib/$SLUG" "$lib"
    tmp=$(mktemp)

    for f in $THREAD_RADIO_FILES; do
        if ! cmp -s "$src/$f" "$lib/$f"; then
            install -m 0644 -o root -g root "$src/$f" "$lib/$f"; changed=1
        fi
    done
    for f in "$lib"/*; do
        case " $THREAD_RADIO_FILES package.json " in *" ${f##*/} "*) ;; *) rm -rf "$f"; changed=1 ;; esac
    done
    printf '{ "type": "module" }\n' > "$tmp"
    if ! cmp -s "$tmp" "$lib/package.json"; then
        install -m 0644 -o root -g root "$tmp" "$lib/package.json"; changed=1
    fi

    printf '%s\n' '#!/bin/sh' \
        "# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it." \
        "# otbr-agent's child for a network Thread radio. stderr is otbr-agent's pty." \
        "exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin $node $lib/ThreadRadioBridge.js --slug=$SLUG \"\$@\" 2>/dev/null" > "$tmp"
    if ! cmp -s "$tmp" "$bridge"; then
        install -m 0755 -o root -g root "$tmp" "$bridge"; changed=1
    fi

    printf '%s\n' '#!/bin/sh' \
        "# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it." \
        "# Chooses the Thread radio (the app's Thread card, through sudo)." \
        "exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin $node $lib/ThreadRadioChooser.js --slug=$SLUG \"\$@\"" > "$tmp"
    if ! cmp -s "$tmp" "$THREAD_RADIO_BIN"; then
        install -m 0755 -o root -g root "$tmp" "$THREAD_RADIO_BIN"; changed=1
    fi
    rm -f "$tmp"

    [ "$changed" -eq 1 ] && say "Installed $SLUG-thread-radio (the Thread radio is chosen in the app), on $node."
    return 0
}

# ----------------------------------------------------------------------------
# install_setup_unit <release-dir> <unit> <dir> <what> <from> <timeout> <command> <file>...
# — what lets the app run one of the optional setup scripts (deploy/setup-*.sh)
#
#   /usr/local/lib/$SLUG/<dir>/deploy/       root-owned copies of <file>...
#   /etc/systemd/system/$SLUG-<unit>.service  the oneshot that runs <command>,
#                                             the script and its options
#
# The server is granted only STARTING that unit (install_sudoers) and reads the
# status file the script writes. Nothing here sets anything up: a person
# pressing the button in the app does, and until then the machine is as it was.
# <what> finishes the sentence "the app can ...", <from> says where the button is.
#
# ★ The copy keeps the release's deploy/ layout, so the script finds _lib.sh and
# the rest where it always does.
# ★ RefuseManualStop=yes: stopped half-way, a setup can be left half done. Only
# a shutdown or its time limit stops it.
# ★ Root-owned under /usr/local, never run from the release directory — the
# backup tools' rule (see install_backup_tools).
# ⚠ Not under --no-systemd: it belongs to whatever install owns this MACHINE.
# ----------------------------------------------------------------------------
install_setup_unit() {
    local release_dir="$1" name="$SLUG-$2" dir="/usr/local/lib/$SLUG/$3" what="$4" from="$5" timeout="$6" command="$7"
    shift 7
    [ "${NO_SYSTEMD:-0}" -eq 0 ] || return 0
    [ "$(id -u)" -eq 0 ] || { say "Not root — the app cannot $what."; return 0; }
    command -v systemctl >/dev/null 2>&1 || return 0

    local f
    for f in "$@"; do
        [ -f "$release_dir/deploy/$f" ] || { say "WARNING: deploy/$f is missing from this release — the app cannot $what."; return 0; }
    done

    local unit="/etc/systemd/system/$name.service"
    local tmp changed=0
    install -d -m 0755 -o root -g root "/usr/local/lib/$SLUG" "$dir" "$dir/deploy"
    for f in "$@"; do
        install -d -m 0755 -o root -g root "$(dirname "$dir/deploy/$f")"
        if ! cmp -s "$release_dir/deploy/$f" "$dir/deploy/$f"; then
            install -m 0644 -o root -g root "$release_dir/deploy/$f" "$dir/deploy/$f"; changed=1
        fi
    done

    tmp=$(mktemp)
    printf '%s\n' \
        "# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it." \
        "# Started by the $BRAND server ($from)." \
        "[Unit]" \
        "Description=$BRAND: $what" \
        "After=network-online.target" \
        "Wants=network-online.target" \
        "RefuseManualStop=yes" \
        "" \
        "[Service]" \
        "Type=oneshot" \
        "ExecStart=/bin/bash $dir/deploy/$command" \
        "TimeoutStartSec=$timeout" > "$tmp"
    if ! { [ -f "$unit" ] && cmp -s "$tmp" "$unit"; }; then
        install -m 0644 -o root -g root "$tmp" "$unit"; changed=1
    fi
    rm -f "$tmp"

    [ "$changed" -eq 1 ] || return 0
    systemctl daemon-reload
    say "Installed $name (the app can $what: $from)."
    return 0
}

# ----------------------------------------------------------------------------
# ensure_otbr_install <release-dir> — what lets the app install the border
# router (design/Network_Radio_Design.md D19), and update one SteadyFire
# installed or switch one built by hand to ours (setup-otbr.sh --update).
# host/BorderRouterInstall.js follows both.
# On every machine with systemd, radio or none, since a radio can be plugged in
# later.
#
# ★ ONE copy for both units, so the two always run the same script and pin.
# ★ The copy has no server source beside it, so the script leaves the Thread
# radio programs to ensure_thread_radio, here.
# ----------------------------------------------------------------------------
ensure_otbr_install() {
    local files=(setup-otbr.sh _lib.sh otbr-release systemd/otbr-agent.service.template)
    install_setup_unit "$1" otbr-install otbr-setup \
        "install the Thread border router" "Matter Config -> Thread -> Install border router" 30min \
        "setup-otbr.sh --prefix $PREFIX" "${files[@]}"
    install_setup_unit "$1" otbr-update otbr-setup \
        "update the Thread border router" "Matter Config -> Thread -> Update border router, and after a server update" 30min \
        "setup-otbr.sh --prefix $PREFIX --update" "${files[@]}"
}

# ----------------------------------------------------------------------------
# ensure_backup_setup <release-dir> — what lets the app set up bootable backups.
# host/Backup.js follows it. Only on a Raspberry Pi, the one machine they work on.
#
# ★ THE OPT-IN STAYS A PERSON'S (install_backup_tools): this puts the means of
# asking in place, not the tool that erases disks or the permission to run it.
# ----------------------------------------------------------------------------
ensure_backup_setup() {
    is_raspberry_pi || return 0
    install_setup_unit "$1" backup-setup backup-setup \
        "set up bootable backups" "System Maintenance -> Backup -> Set up backups" 15min \
        setup-backup.sh \
        setup-backup.sh _lib.sh backup-clone.sh
}

# ----------------------------------------------------------------------------
# ensure_update_tool <release-dir> — what lets the app install the latest
# release, and go back by itself when it does not work (deploy/server-update.sh,
# design/Server_Update_Design.md)
#
#   /usr/local/lib/$SLUG/update/server-update.sh, _lib.sh   root-owned copies
#   /usr/local/sbin/$SLUG-update                    the same, for a person:
#                                                   --recover finishes a run
#   /etc/systemd/system/$SLUG-update.service         started by the server
#   /etc/systemd/system/$SLUG-update-recover.service enabled: at boot, before
#                                                   the server
#
# The OS update's shape: the server only STARTS the unit (one sudoers entry, no
# arguments) and reads the status file the run writes.
#
# ★★ ONLY WITH A NODE ROOT CAN TRUST — the Thread radio's rule. The run uses
# node and npm as root, so a node another account can replace (nvm, under a
# home directory) would hand that account root. Without one, the tool is taken
# away and the app says to update from a terminal; update.sh still works.
# ★★ NEVER TAKEN AWAY WHILE A RUN IS UNFINISHED: the recover unit is what
# finishes it.
# ★ The update unit has no Before/After on the server: it stops and starts the
# server itself, and an ordering would make those wait on each other. Its
# ExecStopPost runs after every end, killed included, and only hands an
# unfinished run to the copy that started it — so a NEWER release's copy here
# can finish an older one's run.
# ★ The recover unit is enabled, never started here: started now, it would find
# the update that is installing it and be refused. After network-online.target
# without wanting it costs nothing: the server already waits for it.
# ★ RefuseManualStop=yes, as the OS update's: only a shutdown or its time limit
# stops a run, and either way the run is finished (ExecStopPost, or at boot).
# ⚠ Not under --no-systemd: it belongs to whatever install owns this MACHINE.
# ----------------------------------------------------------------------------
UPDATE_TOOL_DIR="/usr/local/lib/$SLUG/update"
UPDATE_TOOL_BIN="/usr/local/sbin/$SLUG-update"
UPDATE_STATE_DIR="/var/lib/$SLUG/update"

# An update from the app has started and not finished. state.env is written by
# server-update.sh with printf %q, so an empty value reads ''.
update_run_unfinished() {
    local f="$UPDATE_STATE_DIR/state.env"
    [ -f "$f" ] && grep -qx "FINISHED_AT=''" "$f" && ! grep -qx "PHASE=''" "$f"
}

ensure_update_tool() {
    local release_dir="$1"
    [ "${NO_SYSTEMD:-0}" -eq 0 ] || return 0
    [ "$(id -u)" -eq 0 ] || { say "Not root — updating the server from the app is not set up."; return 0; }
    command -v systemctl >/dev/null 2>&1 || return 0

    local unit="/etc/systemd/system/$SLUG-update.service"
    local recover_name="$SLUG-update-recover.service"
    local recover="/etc/systemd/system/$recover_name"
    local node npm f tmp changed=0

    node=$(PATH="$UPDATE_TOOL_PATH"; command -v node || true)
    npm=$(PATH="$UPDATE_TOOL_PATH"; command -v npm || true)
    if ! { [ -n "$node" ] && [ -n "$npm" ] \
           && _root_trusted "$node" >/dev/null && _root_trusted "$npm" >/dev/null; }; then
        if update_run_unfinished; then
            say "WARNING: an update from the app has not finished, so its tool stays; finish it with: sudo $UPDATE_TOOL_BIN --recover --prefix $PREFIX"
            return 0
        fi
        if [ -e "$unit" ] || [ -e "$recover" ] || [ -e "$UPDATE_TOOL_DIR" ]; then
            systemctl disable "$recover_name" >/dev/null 2>&1 || true
            rm -f "$unit" "$recover" "$UPDATE_TOOL_BIN"
            rm -rf "$UPDATE_TOOL_DIR"
            systemctl daemon-reload
        fi
        say "Node.js here can be changed by an account other than root, so the server is updated from a terminal (update.sh), not from the app."
        return 0
    fi

    for f in server-update.sh _lib.sh; do
        [ -f "$release_dir/deploy/$f" ] || { say "WARNING: deploy/$f is missing from this release — the server cannot be updated from the app."; return 0; }
    done

    install -d -m 0755 -o root -g root "/usr/local/lib/$SLUG" "$UPDATE_TOOL_DIR"
    # install replaces a file rather than rewriting it, so a run reading the
    # old copy keeps reading the old copy.
    if ! cmp -s "$release_dir/deploy/server-update.sh" "$UPDATE_TOOL_DIR/server-update.sh"; then
        install -m 0755 -o root -g root "$release_dir/deploy/server-update.sh" "$UPDATE_TOOL_DIR/server-update.sh"; changed=1
    fi
    if ! cmp -s "$release_dir/deploy/_lib.sh" "$UPDATE_TOOL_DIR/_lib.sh"; then
        install -m 0644 -o root -g root "$release_dir/deploy/_lib.sh" "$UPDATE_TOOL_DIR/_lib.sh"; changed=1
    fi
    ln -sfn "$UPDATE_TOOL_DIR/server-update.sh" "$UPDATE_TOOL_BIN"

    tmp=$(mktemp)
    printf '%s\n' \
        "# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it." \
        "# Started by the $BRAND server (System Maintenance -> Server Update)." \
        "[Unit]" \
        "Description=$BRAND: install the latest release" \
        "After=network-online.target" \
        "Wants=network-online.target" \
        "RefuseManualStop=yes" \
        "" \
        "[Service]" \
        "Type=oneshot" \
        "ExecStart=/bin/bash $UPDATE_TOOL_DIR/server-update.sh --run --prefix $PREFIX" \
        "ExecStopPost=/bin/bash $UPDATE_TOOL_DIR/server-update.sh --recover --prefix $PREFIX" \
        "TimeoutStartSec=90min" \
        "TimeoutStopSec=60min" > "$tmp"
    if ! { [ -f "$unit" ] && cmp -s "$tmp" "$unit"; }; then
        install -m 0644 -o root -g root "$tmp" "$unit"; changed=1
    fi

    printf '%s\n' \
        "# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it." \
        "# Finishes an update from the app that a power cut interrupted, before the server starts." \
        "[Unit]" \
        "Description=$BRAND: finish an interrupted update" \
        "After=network-online.target" \
        "Before=$SLUG-server.service" \
        "" \
        "[Service]" \
        "Type=oneshot" \
        "ExecStart=/bin/bash $UPDATE_TOOL_DIR/server-update.sh --recover --boot --prefix $PREFIX" \
        "TimeoutStartSec=30min" \
        "" \
        "[Install]" \
        "WantedBy=multi-user.target" > "$tmp"
    if ! { [ -f "$recover" ] && cmp -s "$tmp" "$recover"; }; then
        install -m 0644 -o root -g root "$tmp" "$recover"; changed=1
    fi
    rm -f "$tmp"

    if [ "$changed" -eq 1 ]; then
        systemctl daemon-reload
    fi
    if ! systemctl is-enabled --quiet "$recover_name" 2>/dev/null \
       && ! systemctl enable "$recover_name" >/dev/null 2>&1; then
        say "WARNING: could not enable $recover_name — an update interrupted by a power cut is finished only by: sudo $UPDATE_TOOL_BIN --recover --prefix $PREFIX"
    fi
    if [ "$changed" -eq 1 ]; then
        say "Installed $SLUG-update (the server can be updated from System Maintenance)."
    fi
    return 0
}

# ----------------------------------------------------------------------------
# ensure_persistent_journal — keep the system journal across a reboot
#
# Raspberry Pi OS ships /usr/lib/systemd/journald.conf.d/40-rpi-volatile-storage.conf
# (Storage=volatile), so every log — ours, the kernel's, the Wi-Fi's — lives in
# /run and is gone at reboot. A reboot is often how a person "fixes" a fault, so
# it erased the only record of what broke. system_log keeps our own lines; this
# keeps the rest, and anything that crashes before our logger can write.
#
# A drop-in, never an edit to journald.conf, so a package upgrade cannot revert
# it. Drop-ins apply in filename order across /usr/lib and /etc, so 60- beats
# 40-rpi-. No size limit is set: journald's own default (10% of the disk, at
# most 4G, always leaving 15% free) already scales to a small SD card.
#
# ⚠ A restart alone keeps writing to /run; `journalctl --flush` moves it.
# ⚠ Not under --no-systemd: it belongs to whatever install owns this MACHINE.
# ----------------------------------------------------------------------------
ensure_persistent_journal() {
    [ "${NO_SYSTEMD:-0}" -eq 0 ] || return 0
    [ "$(id -u)" -eq 0 ] || { say "Not root — leaving the system journal as it is."; return 0; }
    command -v journalctl >/dev/null 2>&1 || return 0

    local conf="/etc/systemd/journald.conf.d/60-$SLUG-persistent.conf"
    local body
    body="# Installed by $BRAND. Do not edit by hand — reinstalling overwrites it.
# Keeps the system journal across a reboot, so a fault can still be read after one.
[Journal]
Storage=persistent"
    [ -f "$conf" ] && [ "$(cat "$conf")" = "$body" ] && return 0

    mkdir -p /etc/systemd/journald.conf.d /var/log/journal
    printf '%s\n' "$body" > "$conf"
    systemd-tmpfiles --create --prefix /var/log/journal >/dev/null 2>&1 || true
    systemctl restart systemd-journald || true
    journalctl --flush >/dev/null 2>&1 || true
    say "Installed $conf (the system journal now survives a reboot)."
}

# ----------------------------------------------------------------------------
# remove_matterjs_server — delete what the move off matterjs-server left behind
#
# v0.7.0-alpha moved Matter into the server and left the old checkout, its
# unit, env file and settings, and a root-only backup on disk, disabled, for one
# release, so the move could still be undone. This release removes them.
#
# Only after a move: the library's own store must be there, and matterjs-server
# must not be running. The unit goes only when it runs THIS prefix's checkout,
# so a scratch prefix rehearsed on a live box cannot take the live box's unit.
# The library keeps fabric/, certificates/, vendors/ and ota/; config/ and
# matterjs.env were matterjs-server's alone.
# ----------------------------------------------------------------------------
remove_matterjs_server() {
    local unit=/etc/systemd/system/matterjs-server.service
    local data="$PREFIX/matter_data"

    [ -d "$data/fabric" ] && [ ! -L "$data" ] || return 0   # never through a link: what follows deletes, as root
    [ "$(id -u)" -eq 0 ] || { say "Not root — leaving the old Matter server's files in place."; return 0; }
    if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet matterjs-server.service; then
        say "WARNING: matterjs-server is running — leaving it and its files in place."
        return 0
    fi

    local removed=0
    if [ -f "$unit" ] && [ "$(awk -F= '/^WorkingDirectory=/ {print $2; exit}' "$unit")" = "$PREFIX/matterjs-server" ]; then
        systemctl disable matterjs-server.service >/dev/null 2>&1 || true
        rm -f "$unit"
        systemctl daemon-reload
        removed=1
    fi

    local path
    for path in "$PREFIX/matterjs-server" "$PREFIX/.matterjs-server-built" \
                "$data/config" "$data/matterjs.env" \
                "$PREFIX"/migration-backup-* "$PREFIX"/.matter-move-*; do
        [ -e "$path" ] || continue
        rm -rf "$path"
        removed=1
    done

    [ "$removed" -eq 0 ] || say "Removed the old Matter server (matterjs-server), its settings and the backup from the move."
}

# ----------------------------------------------------------------------------
# ensure_host <release-dir> — every setting and tool this release puts on the
# machine outside its own prefix, for install.sh and converge_host alike.
#
# ★★ A step goes HERE, never into either caller. install.sh once kept its own
# copy of this list, and the Thread radio chooser and the border router install
# were added only to converge_host's: a fresh install could neither choose a
# radio nor install a border router from the app (found 2026-12-08). install.sh
# tells Verify.js it has converged, so nothing filled the gap.
# Each step returns at once under --no-systemd and when not root.
# ----------------------------------------------------------------------------
ensure_host() {
    local release_dir="$1"
    ensure_node
    ensure_thread_routes
    ensure_lan_ipv6
    ensure_wifi_reconnect "$release_dir"
    ensure_os_updates "$release_dir"
    ensure_thread_radio "$release_dir"
    ensure_otbr_install "$release_dir"
    ensure_backup_setup "$release_dir"
    ensure_update_tool "$release_dir"
    ensure_persistent_journal
    remove_matterjs_server
}

# ----------------------------------------------------------------------------
# converge_host <release-dir> — bring this machine into line with that release:
# its units (the server's carries its Bluetooth capability), sudoers rule,
# backup tools and OS update tool. Every step is idempotent, so running it twice changes nothing.
#
# ★★ ONE LIST, TWO CALLERS, because the updater that installs a release is the
# INSTALLED one — any older release. Its own copy of these steps runs, and a
# step added since it shipped never does: a 0.5.5 updater wrote its own sudoers
# rule over the newer one. So update.sh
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
# ★★ IT NEVER WAITS ON A UNIT'S JOB (--no-block on every start and restart). An
# update from the app that a power cut interrupted is put back at boot by a unit
# ordered BEFORE the server, and that runs this; a step waiting on the server's
# start, which is waiting on that unit, would hang the boot (server-update.sh).
# ----------------------------------------------------------------------------
converge_host() {
    local release_dir="$1"

    if [ "${NO_SYSTEMD:-0}" -eq 0 ]; then
        refresh_server_unit "$release_dir"
        refresh_piper_unit  "$release_dir"
        install_sudoers "$(awk -F= '/^User=/{print $2; exit}' \
            /etc/systemd/system/$SLUG-server.service 2>/dev/null)"
        refresh_backup_tools "$release_dir"

        ensure_host "$release_dir"
    fi

    secure_install "$release_dir" || say "WARNING: could not finish making $PREFIX private."
}

# ----------------------------------------------------------------------------
# install_owner — the account the server runs as: whoever owns the data.
# NOT the prefix's owner, which is root (secure_install), and NOT $SUDO_USER:
# the person running the updater is not necessarily that account, and a root
# shell has no SUDO_USER at all.
# ----------------------------------------------------------------------------
install_owner() {
    stat -c %U "$PREFIX/data" 2>/dev/null || stat -c %U "$PREFIX"
}

# ----------------------------------------------------------------------------
# secure_install <release-dir> — who may read the server's data, and who may
# change its code. Root only; safe to run again.
#
# ★★ THE CODE IS ROOT'S. The next update runs this release's scripts as root, so
# an account that could write them — and the server is the one part of this that
# answers the network — could become root by waiting. The release, the list of
# releases and the `current` link belong to root; the prefix does too, sticky
# and writable by the server's group, so the server still keeps its own files in
# it (setup code, lock, remote_access/) but cannot rename what is root's.
#
# ★★ ONLY THE RELEASE BEING INSTALLED. Releases before 0.13 write their lock
# inside their own directory and will not start if they cannot; they stay as
# they are, so rolling back still works, and prune_releases removes them.
#
# ★ THE DATA IS THE SERVER'S ALONE: the database (password hashes), the Matter
# fabric's private keys, the remote-access key. chmod runs AS THE OWNER — as
# root it would follow a link planted there to anything on the machine.
#
# It does not make the service account harmless: that account is normally the
# one a person logs in to and uses sudo from.
# ----------------------------------------------------------------------------
secure_install() {
    local release_dir prefix owner group path
    [ "$(id -u)" -eq 0 ] || return 0
    prefix=$(readlink -f "$PREFIX")
    release_dir=$(readlink -f "$1")
    case "$release_dir" in "$prefix"/releases/?*) ;; *) return 0 ;; esac
    owner=$(install_owner)
    group=$(id -gn "$owner")

    for path in config.json .env data matter_data remote_access certs logs; do
        [ -e "$prefix/$path" ] || continue
        runuser -u "$owner" -- chmod go= "$prefix/$path" \
            || say "WARNING: could not make $prefix/$path private."
    done

    # X, not x: execute only where something already may. An updater run under a
    # strict umask leaves files only root can read, and the server must start.
    chown -R root:root "$release_dir"
    chmod -R u=rwX,go=rX "$release_dir"
    chown -h root:root "$prefix/releases"
    chmod 0755 "$prefix/releases"
    [ ! -L "$prefix/current" ] || chown -h root:root "$prefix/current"

    chown "root:$group" "$prefix"
    chmod 1775 "$prefix"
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
# The server unit has no user-tunable content: every value in it is derived here.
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
    systemctl --no-block try-restart piper-tts.service
    say "Refreshed piper-tts.service from this release's template."
}

# ----------------------------------------------------------------------------
# need <command> [hint] — preflight: fail with instructions if a tool is missing
# ----------------------------------------------------------------------------
need() {
    command -v "$1" >/dev/null 2>&1 || fail "'$1' is required but not installed.${2:+ $2}"
}

# ----------------------------------------------------------------------------
# take_update_lock — one install or update at a time on this machine
#
# Two at once each unpack, run npm, rewrite the units, stop and start the
# server, and flip `current`, and nothing says which one ends up running. Held
# on fd 9 until the script exits; refused at once rather than waited for, so a
# person (or the app's update, design/Server_Update_Design.md D13) is told.
#
# ★ ROOT ONLY. The lock guards the machine's install, which only root can
# change. An unprivileged run (a scratch install into a prefix of its own)
# skips it, and could not create a lock in /run/lock that root had made.
# ★ A stepping stone's own update.sh runs INSIDE this update (SteppingStone.js)
# and would be refused by its parent's lock. $UPDATE_LOCK_HELD, exported here
# and inherited by every child, says the lock is already this update's.
# ★ Updaters from before this lock do not take it, so one of those run by hand
# can still overlap. Every release from this one on does.
# ⚠ fd 9 is inherited by children. Nothing started here outlives the script
# (the server is started by systemd, not as a child), so the lock goes with it.
# ⚠ /run/lock is world-writable and sticky. A file another account left there
# under this name is refused by the kernel (fs.protected_regular) rather than
# followed, so the worst it can do is make this fail.
# ----------------------------------------------------------------------------
UPDATE_LOCK="/run/lock/$SLUG-update.lock"

take_update_lock() {
    [ "$(id -u)" -eq 0 ] || return 0
    # Resolved before the comparison below, so a parent and its child agree.
    [ -d "$(dirname "$UPDATE_LOCK")" ] || UPDATE_LOCK="/run/$SLUG-update.lock"
    [ "${UPDATE_LOCK_HELD:-}" = "$UPDATE_LOCK" ] && return 0
    command -v flock >/dev/null 2>&1 \
        || { say "WARNING: flock is missing, so another update running at the same time cannot be detected."; return 0; }
    exec 9>>"$UPDATE_LOCK" || fail "Could not open $UPDATE_LOCK."
    flock -n 9 || fail "Another $BRAND install or update is running on this machine. Wait for it to finish, then run this again."
    export UPDATE_LOCK_HELD="$UPDATE_LOCK"
}

# ----------------------------------------------------------------------------
# ensure_node — a Node.js this release can run on, installed when there is none
# (design/Roadmap.md Step 15)
#
# A Node already on the machine at NODE_MIN_MAJOR or newer, with npm, is used as
# it is and never replaced. Otherwise this release installs its OWN copy, the
# official nodejs.org build at NODE_PIN_VERSION, checked against the sha256
# pinned below (so the trust is our release's, not the download's), into
# NODE_HOME. Nothing else on the machine changes: not the PATH, not a package
# source. Debian trixie's own nodejs is 20, too old for node:sqlite.
#
# ★ NODE_HOME is under /usr/local, root's, never in the prefix: the prefix is
# writable by the server's group, and the Thread radio chooser runs only a node
# that root alone can change (_root_trusted).
# ★ A server given our copy keeps it, and every update moves it to the version
# that release pins (ensure_host), restarting the server if it changed.
# ★ To move the pin: the version, and both sums from that release's
# SHASUMS256.txt — check its signature first (docs/release-process.md).
# ----------------------------------------------------------------------------
NODE_MIN_MAJOR=22
NODE_PIN_VERSION="24.24.0"
NODE_PIN_SHA256_ARM64="b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8"
NODE_PIN_SHA256_X64="dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937"
NODE_HOME="/usr/local/lib/$SLUG/node"
# The PATH the app's server update runs with (server-update.sh): our Node.js
# first, then root's own directories, never a caller's.
UPDATE_TOOL_PATH="$NODE_HOME/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

ensure_node() {
    # Ours, where this machine was given it: first on PATH for every script
    # here, since sudo's PATH would not find it.
    if [ -x "$NODE_HOME/bin/node" ]; then
        export PATH="$NODE_HOME/bin:$PATH"
        if [ "$("$NODE_HOME/bin/node" -v 2>/dev/null)" != "v$NODE_PIN_VERSION" ]; then
            if _install_node; then
                say "Node.js for $BRAND is now $NODE_PIN_VERSION."
                systemctl --no-block try-restart "$SLUG-server.service" 2>/dev/null || true
            else
                say "WARNING: Node.js for $BRAND stays at $("$NODE_HOME/bin/node" -v); $NODE_PIN_VERSION could not be installed."
            fi
        fi
        return 0
    fi

    local found major
    found=$(command -v node 2>/dev/null || true)
    if [ -n "$found" ]; then
        major=$("$found" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
        [ "$major" -ge "$NODE_MIN_MAJOR" ] && command -v npm >/dev/null 2>&1 && return 0
    fi

    [ "$(id -u)" -eq 0 ] \
        || fail "Node.js $NODE_MIN_MAJOR or newer is needed${found:+ (found $("$found" -v 2>/dev/null))}. Run with sudo and $BRAND installs its own copy."
    _install_node || fail "Node.js could not be installed (see above). Install Node.js 24 yourself and run this again."
    export PATH="$NODE_HOME/bin:$PATH"
}

# _install_node — NODE_PIN_VERSION into NODE_HOME, checked, swapped in whole.
_install_node() {
    local arch sum
    case "$(uname -m)" in
        aarch64) arch=arm64; sum="$NODE_PIN_SHA256_ARM64" ;;
        x86_64)  arch=x64;   sum="$NODE_PIN_SHA256_X64" ;;
        *) say "No Node.js build is pinned for $(uname -m)."; return 1 ;;
    esac
    command -v sha256sum >/dev/null 2>&1 || { say "sha256sum is missing, so Node.js cannot be checked."; return 1; }

    local name="node-v$NODE_PIN_VERSION-linux-$arch"
    local tmp; tmp=$(mktemp -d)
    say "Installing Node.js $NODE_PIN_VERSION for $BRAND into $NODE_HOME..."
    if ! fetch -fsSL "https://nodejs.org/dist/v$NODE_PIN_VERSION/$name.tar.gz" -o "$tmp/node.tar.gz"; then
        rm -rf "$tmp"; say "Could not download Node.js $NODE_PIN_VERSION from nodejs.org."; return 1
    fi
    if ! echo "$sum  $tmp/node.tar.gz" | sha256sum -c --status -; then
        rm -rf "$tmp"; say "The Node.js download does not match its pinned checksum — not installed."; return 1
    fi
    mkdir "$tmp/node"
    tar -xzf "$tmp/node.tar.gz" -C "$tmp/node" --strip-components=1 --no-same-owner \
        || { rm -rf "$tmp"; say "Could not unpack Node.js."; return 1; }
    chown -R root:root "$tmp/node"
    chmod -R u=rwX,go=rX "$tmp/node"
    "$tmp/node/bin/node" -v >/dev/null 2>&1 || { rm -rf "$tmp"; say "The downloaded Node.js does not run here."; return 1; }

    install -d -m 0755 -o root -g root "/usr/local/lib/$SLUG"
    rm -rf "$NODE_HOME.new" "$NODE_HOME.old"
    mv "$tmp/node" "$NODE_HOME.new"
    [ ! -e "$NODE_HOME" ] || mv "$NODE_HOME" "$NODE_HOME.old"
    mv "$NODE_HOME.new" "$NODE_HOME"
    rm -rf "$NODE_HOME.old" "$tmp"
}

# ----------------------------------------------------------------------------
# GitHub access, for a public repo.
#
# ★★ THE WEBSITE'S ADDRESSES, NEVER api.github.com. The API allows 60 anonymous
# lookups an hour per internet connection, shared with everything else on it, and
# then refuses: an update could not even ask what the latest version was (prd,
# 2026-12-19). The website counts none of these. releases/latest there redirects
# to the newest release's page, whose address ends in its tag, and where a
# release's files are follows from the tag (make-release.sh names them).
# ----------------------------------------------------------------------------

# github_latest_release — set TAG and URL (the tarball's address) for the newest
# release, or stop the script. The reason goes in fail()'s own message, which is
# all the app's Server Update card shows.
#
# ⚠ It sets globals rather than printing, and the difference is the bug it
# fixes. Callers used to read its output with `read TAG URL <<< "$(...)"`, and a
# failure inside that substitution does not trip `set -e`: TAG came back empty,
# an empty version sorts below every real one, and update.sh reported "Already
# up to date" whenever the lookup failed.
github_latest_release() {
    local out
    out=$(fetch -sSIL -o /dev/null -w '%{http_code} %{url_effective}' "https://github.com/$REPO/releases/latest") \
        || fail "Could not look up the latest release of $REPO: GitHub could not be reached. Check the internet connection and try again."
    [ "${out%% *}" = 200 ] \
        || fail "Could not look up the latest release of $REPO: GitHub answered ${out%% *}. Try again later."
    [[ $out == */releases/tag/* ]] || fail "$REPO has no release to install."
    github_release_by_tag "${out##*/releases/tag/}"
}

# github_release_by_tag <tag> — the same, for one named release: the stepping
# stone a database too old for this release has to pass through first
# (deploy/SteppingStone.js).
github_release_by_tag() {
    [[ $1 =~ ^v[0-9][0-9A-Za-z.+-]*$ ]] || fail "\"$1\" is not the name of a release."
    TAG=$1
    URL="https://github.com/$REPO/releases/download/$TAG/$SLUG-${TAG#v}.tar.gz"
}

# check_release_digest <file> — the download is the one published: its sha256
# against the .sha256 file beside it. Releases before 0.16.2 have none; those are
# checked by HTTPS alone, and it says so. Any other answer stops, a later release
# without one included.
check_release_digest() {
    local out want got first=0.16.2
    command -v sha256sum >/dev/null 2>&1 || fail "sha256sum is missing, so the download cannot be checked."
    out=$(fetch -sSL -w '\n%{http_code}' "$URL.sha256") \
        || fail "Could not read the checksum of $TAG from GitHub, so it was not installed. Check the internet connection and try again."
    case "${out##*$'\n'}" in
        200) ;;
        404) [ "$(printf '%s\n%s\n' "$first" "${TAG#v}" | sort -V | head -n1)" != "$first" ] \
                 || fail "Release $TAG was published without its checksum, so it was not installed. Try again later."
             say "Release $TAG is from before checksums were published; relying on HTTPS alone."
             return 0 ;;
        *)   fail "Could not read the checksum of $TAG: GitHub answered ${out##*$'\n'}. It was not installed. Try again later." ;;
    esac
    want=${out%% *}
    got=$(sha256sum "$1" | awk '{print $1}')
    [ "$got" = "$want" ] || fail "The download does not match the checksum published with $TAG — not installed."
}

# download_release_asset <address> <dest-file>
download_release_asset() {
    fetch -fL -o "$2" "$1"
}

# ----------------------------------------------------------------------------
# unpack_release <tarball> — unpack into $PREFIX/releases/<version>/ and echo
# the version. Replaces a leftover release dir; the running one only with
# FORCE_REINSTALL=1 (install.sh --force).
# ----------------------------------------------------------------------------
unpack_release() {
    local tarball="$1" stage version dest
    stage=$(mktemp -d) || fail "Could not make a directory to unpack into."
    # ★★ ROOT'S, AND NOBODY ELSE'S TO WRITE, FROM THE MOMENT IT EXISTS. As root,
    # tar keeps the owner and modes stored in the archive: the account that built
    # it, which is usually the account the server runs as, with group write. The
    # new release's scripts run as root before secure_install takes the tree back
    # (SchemaCheck, converge_host), so that account could rewrite them in between.
    # The stage is mktemp's 0700 until this is done.
    tar -xzf "$tarball" -C "$stage" --no-same-owner --no-same-permissions \
        || { rm -rf "$stage"; fail "Could not unpack $tarball."; }
    [ "$(id -u)" -ne 0 ] || chown -R root:root "$stage"
    # ⚠ This also sets the stage itself 0755: mktemp -d is 0700, and moving it
    # into place once made the release tree 0700 — inherited rather than chosen.
    chmod -R u=rwX,go=rX "$stage"
    # Tarball content is at the stage root (no wrapper dir).
    [ -f "$stage/server/package.json" ] || { rm -rf "$stage"; fail "Tarball is missing server/package.json — not a $BRAND release."; }
    version=$(node -p "require('$stage/server/package.json').version")
    # It names a directory that may be replaced below.
    [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] \
        || { rm -rf "$stage"; fail "The release's version ($version) is not one this can install."; }
    dest="$PREFIX/releases/$version"

    if [ -e "$dest" ]; then
        # ★ Re-running the installer is the natural way to repair a run that died
        # partway (a full disk, a dropped network).
        # Refusing outright turned that instinct into "rm -rf a path you must
        # retype correctly, while a service may still be running from it".
        # A release tree holds ONLY tarball content — config.json, .env, data/,
        # certs/, logs/ and matter_data/ all live at the prefix and are never
        # touched — so one that is not running is replaced without asking: a run
        # that died partway, or a release a rollback stepped off. Only
        # the RUNNING release asks for install.sh --force. update.sh has no
        # --force, and before this an updater re-run always ended here.
        if [ "$(readlink -f "$dest")" = "$(readlink -f "$PREFIX/current" 2>/dev/null || true)" ]; then
            [ "${FORCE_REINSTALL:-0}" -eq 1 ] \
                || fail "Release $version is the one running, at $dest.
       Run install.sh with --force to reinstall it (your config and database are untouched)."
        fi

        # Swap rather than delete-then-extract, so an interrupted replace cannot
        # leave `current` pointing at nothing.
        rm -rf "$dest.replacing"
        mv "$dest" "$dest.replacing" || fail "Could not move the old $dest aside."
        mv "$stage" "$dest" || { mv "$dest.replacing" "$dest"; fail "Could not put release $version in place."; }
        rm -rf "$dest.replacing"
    else
        mkdir -p "$PREFIX/releases" || fail "Could not make $PREFIX/releases."
        mv "$stage" "$dest" || fail "Could not put release $version in place."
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
    # The server's own sounds live outside every release — an update unpacks a
    # new one, and a sound kept inside the old one stayed behind with it. The
    # server reads ./house_sounds beside the shipped library
    # (Notification._houseSoundsDir).
    mkdir -p "$PREFIX/sounds"
    ln -sfn "$PREFIX/sounds"      "$dir/server/house_sounds"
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
