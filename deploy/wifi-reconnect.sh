#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# @SLUG@-wifi-reconnect — bring a dropped Wi-Fi connection back
# ============================================================================
# Installed root-owned to /usr/local/sbin/@SLUG@-wifi-reconnect by
# deploy/_lib.sh (ensure_wifi_reconnect), which replaces @SLUG@ on the way, and
# run every two minutes by the systemd timer of the same name.
#
# ★★ NETWORKMANAGER GIVES UP FOR GOOD ON A HEADLESS MACHINE. One failed WPA
# handshake — a router roaming the Pi between its radios, a router rebooting —
# makes it ask for a new password. Nothing on a headless box can answer, so it
# fails the connection 'no-secrets' and BLOCKS it from autoconnecting until a
# password agent registers, the profile changes, or someone brings it up by
# hand. None of those ever happens, so the Wi-Fi stays down until a reboot:
# pi3, 2026-11-16, 20 hours. No setting changes this. Bringing the connection
# up is the "by hand" that clears the block, which is all this script does.
#
# Acts only on a Wi-Fi interface NetworkManager reports as `disconnected`, and
# only with a saved, autoconnecting profile whose network is in range — most
# recently used first. Connecting, connected, unavailable and unmanaged
# interfaces are left alone, and so is everything while the Wi-Fi radio is
# switched off: `nmcli radio wifi off` is how to keep Wi-Fi down on purpose.
# ============================================================================
set -u

command -v nmcli >/dev/null 2>&1 || exit 0
[ "$(nmcli -t -f RUNNING general 2>/dev/null)" = "running" ] || exit 0
[ "$(nmcli -t -f WIFI general 2>/dev/null)" = "enabled" ] || exit 0

while IFS=: read -r dev type state; do
    [ "$type" = "wifi" ] && [ "$state" = "disconnected" ] || continue

    in_range=$(nmcli -g SSID device wifi list ifname "$dev" --rescan auto 2>/dev/null </dev/null)
    [ -n "$in_range" ] || continue

    # Saved Wi-Fi profiles that autoconnect, most recently used first.
    while IFS=: read -r ts uuid ctype auto; do
        [ "$ctype" = "802-11-wireless" ] && [ "$auto" = "yes" ] || continue

        bound=$(nmcli -g connection.interface-name connection show "$uuid" 2>/dev/null </dev/null)
        [ -z "$bound" ] || [ "$bound" = "$dev" ] || continue
        ssid=$(nmcli -g 802-11-wireless.ssid connection show "$uuid" 2>/dev/null </dev/null)
        [ -n "$ssid" ] && grep -Fqx -- "$ssid" <<<"$in_range" || continue

        name=$(nmcli -g connection.id connection show "$uuid" 2>/dev/null </dev/null)
        if nmcli --wait 45 connection up "$uuid" ifname "$dev" >/dev/null 2>&1 </dev/null; then
            echo "Brought $dev back up on '$name' — NetworkManager had stopped trying."
            break
        fi
        echo "Could not bring $dev up on '$name'; trying again next run."
    done < <(nmcli -t -f TIMESTAMP,UUID,TYPE,AUTOCONNECT connection show 2>/dev/null | sort -t: -k1,1nr)
done < <(nmcli -t -f DEVICE,TYPE,STATE device status 2>/dev/null)

exit 0
