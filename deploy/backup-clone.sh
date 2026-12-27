#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# @SLUG@-backup — keep removable disks as bootable copies of this system
# ============================================================================
# Installed root-owned to /usr/local/sbin/@SLUG@-backup by deploy/_lib.sh
# (install_backup_tools), which replaces @SLUG@ on the way. The server runs it
# through `sudo -n` from Host.js; nothing else in the server runs as root.
# Design: design/Backup_Design.md.
#
#   probe  [adopted-ptuuid]...              list removable disks and say which can be used
#   mark   <dev> <serial|-> <size-bytes> <print>
#                                           ERASE the disk and give it an id of its own
#   first  <ptuuid>                         the first full copy, onto a marked disk
#   live   <ptuuid>                         incremental copy while everything runs
#   settle <ptuuid> --db <snapshot> <db-path> [--path P]... [--exclude NAME]...
#                                           overwrite what a live copy can get wrong
#   verify <ptuuid>                         read-only checks on the copy
#
# OUTPUT is line-based so the caller never parses rpi-clone's chatter:
#   STAGE <name>                          a step started
#   DISK <tab-separated fields>           probe: one per removable disk
#   HOST <tab-separated fields>           probe: facts about this machine
#   ADOPTED <ptuuid>                      mark, first: the identity to remember
#   CHECK <name> ok|fail <detail>         verify: one per check
#   RESULT ok|fail <code> <message>       ALWAYS the last line
# Anything else is rpi-clone talking, and is log material only.
#
# ★★ AN ADOPTED DISK IS NAMED BY ITS PARTITION-TABLE ID (PTUUID), NEVER BY
# /dev/sdX, AND THIS SCRIPT RESOLVES IT ITSELF, AS ROOT, EVERY TIME. Device
# names get renumbered — on a cascade of USB hubs, unplugging one device moves
# its siblings — and a name checked by the caller and written by root is a check
# on a different string than the one that runs. A serial number is no better: a
# USB card reader reports ITS serial, the same for every card put in it, so a
# serial-pinned backup would erase whatever card was in the slot that night.
# The PTUUID is written by `mark`, and again by rpi-clone at the first copy (it
# refuses to leave the source's), so only a disk WE initialized ever matches.
#
# ★ SEVERAL DISKS MAY BE ADOPTED, and rotated. Every phase works on the one it is
# given; which one that is, and what else is adopted, is the server's to know.
#
# ★★ THE RUNNING SYSTEM'S DISKS ARE REFUSED HERE, whatever the caller says. A
# destructive tool must hold that line on its own.
#
# ★ `live` passes rpi-clone -u, which ABORTS if the disk would need
# re-partitioning. Only `first` (-U) may initialize, and only a disk that `mark`
# has already erased. A scheduled run can therefore never erase a person's files.
#
# ★ -F is passed to rpi-clone on purpose. rpi-clone compares the source's
# df-used figure to the destination, which counts what we exclude (on the dev
# box, 24 GB of package and tool caches out of 50), so it would refuse disks
# that fit. The authoritative size check is _neededBytes below. Without -a, -F
# overrides nothing else.
#
# ★ An adopted disk is hidden from the desktop ($DESKTOP_RULE), and `live`
# repairs its file systems before copying. Both come from one failure: the
# desktop mounted the card at every boot, a crash while it was mounted left its
# FAT marked unclean, and since nothing clears that mark, every later verify
# failed on a copy that was fine.
# ============================================================================

set -uo pipefail
export LC_ALL=C
# The server runs under umask 077 and sudo keeps it. A FAT file system takes its
# permissions from the umask it is mounted under, so /boot/firmware, which
# rpi-clone mounts again while setting up a disk, came back root's alone.
umask 022

readonly SLUG="@SLUG@"
readonly RPI_CLONE="/usr/local/lib/$SLUG/rpi-clone"
readonly RUN_DIR="/run/$SLUG-backup"
readonly LOCK_FILE="$RUN_DIR/lock"
readonly MNT="$RUN_DIR/mnt"
readonly HEADROOM_MIN=$((4 * 1024 * 1024 * 1024))
readonly READ_WAIT_S=10   # long enough for a sleeping hard disk to spin up
readonly DESKTOP_RULE="/etc/udev/rules.d/90-$SLUG-backup.rules"

# Caches the system rebuilds by itself. Fixed here, not a setting: whether a
# path is safe to lose is knowledge about the software, not a house choice.
# rsync patterns, anchored at /. Contents only — the directories stay, because
# apt expects archives/partial to exist.
readonly EXCLUDES=(
    '/var/cache/apt/archives/*.deb'
    '/home/*/.cache/*'
    '/home/*/.npm/*'
    '/root/.cache/*'
    '/root/.npm/*'
)

# ----------------------------------------------------------------------------
# Output
# ----------------------------------------------------------------------------
stage()  { echo "STAGE $1"; }
result() { echo "RESULT $1 $2 ${3:-}"; }
die()    { result fail "$1" "$2"; exit 1; }

# ----------------------------------------------------------------------------
# Facts about this machine
# ----------------------------------------------------------------------------
_isPi() {
    [ -f /boot/firmware/config.txt ] && grep -qa '^Raspberry Pi' /proc/device-tree/model 2>/dev/null
}

# The whole disk a mounted path lives on, e.g. / → /dev/nvme0n1.
_diskOf() {
    local src
    src=$(findmnt -no SOURCE "$1" 2>/dev/null) || return 1
    echo "/dev/$(lsblk -no PKNAME "$src" | head -n1)"
}

# Partition number of the device mounted at a path (2 for / on a stock Pi).
_partNumOf() {
    local src
    src=$(findmnt -no SOURCE "$1") || return 1
    cat "/sys/class/block/$(basename "$src")/partition"
}

# Every disk the running system needs: root, boot, and any swap partition.
_systemDisks() {
    _diskOf /
    _diskOf /boot/firmware
    awk 'NR > 1 && $2 == "partition" { print $1 }' /proc/swaps | while read -r part; do
        echo "/dev/$(lsblk -no PKNAME "$part" | head -n1)"
    done
}

# ⚠ Never `_systemDisks | grep -q`: grep -q exits at the first match, the
# producer takes SIGPIPE, and under pipefail the pipeline FAILS — so the check
# that keeps us off the running disk answered "not a system disk" by timing.
_isSystemDisk() {
    local disks
    disks=$(_systemDisks)
    grep -qxF -- "$1" <<< "$disks"
}

# SD slot, USB, or flagged removable. The Pi's own SD slot reports RM=0, which
# is why the name and transport are checked too. eMMC boot areas are not disks.
_isRemovable() {
    local dev=$1 name
    name=$(basename "$dev")
    case "$name" in *boot[0-9]|*rpmb) return 1 ;; esac
    [ "$(_field "$dev" RM)" = "1" ] && return 0
    case "$(_field "$dev" TRAN)" in usb|mmc) return 0 ;; esac
    case "$name" in mmcblk*) return 0 ;; esac
    return 1
}

# One lsblk field for one whole disk, trimmed. One field per call, so a model
# string from device firmware is never split, evaluated or mis-parsed.
_field() {
    lsblk -dnbo "$2" "$1" 2>/dev/null | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'
}

# What tells this disk from another of the same make and size: its partition
# table and file systems, as one short string. A card reader reports ONE serial
# for all its slots, so two cards of a kind swapped between them pass a check on
# serial and size alone.
_print() {
    lsblk -bnro PTUUID,PARTUUID,FSTYPE,UUID,LABEL,SIZE "$1" 2>/dev/null | sha256sum | cut -c1-16
}

# Can the disk be read, at its start and its end? A card reader on a bad port
# answers for the card's size and then fails every read, 30 seconds at a time:
# its card looked like a disk with nothing on it, ready to be erased (dev Pi,
# 2026-12-27, a good backup).
#
# ★ A READ THAT HANGS IS LEFT BEHIND, not waited for: it cannot be killed until
# the kernel gives up on it. So it holds nothing of ours, the lock included.
_readable() {
    local dev=$1 size=$2 pid n
    (
        dd if="$dev" of=/dev/null bs=64K count=16 iflag=direct \
            && dd if="$dev" of=/dev/null bs=64K count=1 skip=$((size / 65536 - 1)) iflag=direct
    ) </dev/null >/dev/null 2>&1 9>&- &
    pid=$!
    for ((n = 0; n < READ_WAIT_S * 10; n++)); do
        kill -0 "$pid" 2>/dev/null || { wait "$pid"; return; }
        sleep 0.1
    done
    kill "$pid" 2>/dev/null
    return 1
}

# Does the system know the disk by the id really on it? udev reads that once, as
# the disk appears, and a read that failed then leaves it with none. Asked to look
# again when they differ.
_identified() {
    local dev=$1 real part
    real=$(blkid -p -s PTUUID -o value "$dev" 2>/dev/null)
    [ "$real" = "$(_field "$dev" PTUUID)" ] && return 0
    for part in $(lsblk -lnpo NAME "$dev"); do
        udevadm trigger --action=change "$part" 2>/dev/null
    done
    udevadm settle --timeout=5 2>/dev/null
    [ "$real" = "$(_field "$dev" PTUUID)" ]
}

# What is on a disk, for the person about to erase it, without mounting it:
# system (a Pi's boot and root partitions, which a copy of ours is too), data,
# or blank (no file system this machine recognizes).
_contents() {
    local types
    types=$(lsblk -nro FSTYPE "$1" 2>/dev/null)
    if grep -qx vfat <<< "$types" && grep -qx ext4 <<< "$types"; then echo system
    elif grep -q . <<< "$types"; then echo data
    else echo blank; fi
}

_labels() {
    lsblk -nro LABEL "$1" 2>/dev/null | grep . | sed 's/\\x20/ /g' | paste -sd, | sed 's/,/, /g' | tr -d '\t'
}

# A desktop automount (udisks, under /media or /run/media) happens to every
# card the moment it is inserted, so refusing those would refuse every backup on
# a Pi with a desktop. They are released before writing. Anything mounted
# anywhere else was mounted on purpose (fstab, by hand) and is refused.
_isAutomount() {
    case "$1" in /media/*|/run/media/*) return 0 ;; esac
    return 1
}

# Any partition of this disk mounted somewhere that is not a desktop automount?
_isMounted() {
    local m
    while IFS= read -r m; do
        [ -n "$m" ] || continue
        _isAutomount "$m" || return 0
    done < <(lsblk -nro MOUNTPOINTS "$1" 2>/dev/null)
    return 1
}

_releaseAutomounts() {
    local part m
    for part in $(lsblk -lnpo NAME "$1" | tail -n +2); do
        while IFS= read -r m; do
            [ -n "$m" ] && _isAutomount "$m" || continue
            umount "$m" || die mounted "Could not release $m."
        done < <(lsblk -nro MOUNTPOINTS "$part" 2>/dev/null)
    done
}

# Keep the desktop from mounting an adopted disk. Left to it, the card sat
# mounted from every boot until the next backup released it — exposed to every
# crash, and to hands. Only adopted disks: other cards still mount as usual.
#
# One line per disk, added when it is first written to. A disk taken off the
# server's list keeps its line, which stops mattering when the disk is
# reformatted: that changes its id. `old` is an id this disk no longer has.
_hideFromDesktop() {
    local dev=$1 ptuuid=$2 old=${3:-} want part
    want="ENV{ID_PART_TABLE_UUID}==\"$ptuuid\", ENV{UDISKS_IGNORE}=\"1\""
    [ -f "$DESKTOP_RULE" ] && grep -qxF -- "$want" "$DESKTOP_RULE" && return 0
    [ -f "$DESKTOP_RULE" ] \
        || echo "# Written by $SLUG-backup: these backup disks are not the desktop's to mount." > "$DESKTOP_RULE"
    [ -n "$old" ] && sed -i "/==\"$old\"/d" "$DESKTOP_RULE"
    echo "$want" >> "$DESKTOP_RULE"
    udevadm control --reload 2>/dev/null
    for part in $(lsblk -lnpo NAME "$dev"); do
        udevadm trigger --action=change "$part" 2>/dev/null
    done
    udevadm settle 2>/dev/null
    return 0
}

# Clear the unclean mark a crash or power cut leaves on a disk that was mounted
# at the time. Nothing else clears it: Linux keeps a FAT dirty bit it finds at
# mount, and verify only reads. Left alone, every later backup fails its check.
# The disk is unmounted here. fsck exits 0 (clean) or 1 (repaired); anything
# higher is damage it would not fix on its own.
_repairFilesystems() {
    local part rc
    for part in $(lsblk -lnpo NAME "$1" | tail -n +2); do
        case "$(lsblk -no FSTYPE "$part" 2>/dev/null)" in
            vfat) fsck.vfat -a "$part"; rc=$? ;;
            ext4) e2fsck -p "$part";    rc=$? ;;
            *)    continue ;;
        esac
        [ "$rc" -le 1 ] || die repair_failed "$part needs a repair fsck will not make on its own (exit $rc)."
    done
}

# The partition of a disk with a given number (sysfs, so nvme0n1p2 and sda2 are
# found the same way).
_partDev() {
    local disk=$1 num=$2 part
    for part in $(lsblk -lnpo NAME "$disk" | tail -n +2); do
        if [ "$(cat "/sys/class/block/$(basename "$part")/partition" 2>/dev/null)" = "$num" ]; then
            echo "$part"
            return 0
        fi
    done
    return 1
}

# Bytes a copy needs: what / and /boot/firmware use, less the excluded caches,
# plus room to keep growing (logs, telemetry) — the larger of 25% or 4 GiB.
_neededBytes() {
    local used boot cache=0 dir n headroom
    used=$(df -B1 --output=used / | tail -n1 | tr -d ' ')
    boot=$(df -B1 --output=used /boot/firmware | tail -n1 | tr -d ' ')
    shopt -s nullglob
    for dir in /var/cache/apt/archives /home/*/.cache /home/*/.npm /root/.cache /root/.npm; do
        n=$(du -sxb "$dir" 2>/dev/null | cut -f1)
        cache=$((cache + ${n:-0}))
    done
    shopt -u nullglob
    used=$((used - cache + boot))
    headroom=$((used / 4))
    [ "$headroom" -lt "$HEADROOM_MIN" ] && headroom=$HEADROOM_MIN
    echo $((used + headroom))
}

# The adopted disk, found by its partition-table id. Exactly one, or stop.
# Sets DEV rather than printing: called as $(...), a die() inside would have its
# RESULT line captured into the variable instead of reaching the caller.
DEV=""
_resolve() {
    local want=$1 found=() dev
    [ -n "$want" ] || die usage "No disk identity given."
    for dev in $(lsblk -dnpo NAME); do
        [ "$(_field "$dev" PTUUID)" = "$want" ] && found+=("$dev")
    done
    [ "${#found[@]}" -eq 0 ] && die not_attached "The backup disk ($want) is not attached."
    [ "${#found[@]}" -gt 1 ] && die ambiguous "More than one disk carries the id $want; refusing to choose."
    DEV=${found[0]}
}

# Everything a disk must be before anything is written to it.
_requireWritable() {
    local dev=$1
    _isSystemDisk "$dev" && die running_disk "$dev is the disk this system is running from."
    _isRemovable  "$dev" || die not_removable "$dev is not a removable disk."
    _isMounted    "$dev" && die mounted "$dev is mounted; refusing to write to it."
    _releaseAutomounts "$dev"
    return 0
}

_requireFits() {
    local dev=$1 size need
    size=$(_field "$dev" SIZE)
    need=$(_neededBytes)
    [ "$size" -ge "$need" ] || die too_small "$dev holds $size bytes; a copy needs $need."
}

_requireTools() {
    _isPi             || die not_pi "Bootable backups need a Raspberry Pi."
    [ -x "$RPI_CLONE" ] || die no_rpi_clone "$RPI_CLONE is not installed."
}

_excludeFile() {
    local file="$RUN_DIR/excludes"
    printf '%s\n' "${EXCLUDES[@]}" > "$file"
    echo "$file"
}

_unmountAll() {
    local m
    for m in "$MNT/boot" "$MNT/root"; do
        mountpoint -q "$m" && umount "$m"
    done
    return 0
}

# ----------------------------------------------------------------------------
# Phases
# ----------------------------------------------------------------------------
phaseProbe() {
    local dev verdict size need model ptuuid
    need=$(_neededBytes)
    if _isPi; then
        printf 'HOST\tpi\t%s\t%s\n' "$need" "$([ -x "$RPI_CLONE" ] && echo ready || echo missing)"
    else
        printf 'HOST\tother\t%s\tmissing\n' "$need"
    fi
    for dev in $(lsblk -dnpo NAME); do
        [ "$(_field "$dev" TYPE)" = "disk" ] || continue
        # The disk this system runs from is not listed (user, 2026-12-20): nobody
        # plugged it in to back up to, and on a Pi run from its SD card it kept
        # "no disk, plug one in" from ever being said. phaseMark still refuses it.
        _isSystemDisk "$dev" && continue
        _isRemovable "$dev" || continue
        # A card reader's empty slot is a disk of size 0.
        size=$(_field "$dev" SIZE)
        [ "${size:-0}" -gt 0 ] || continue
        ptuuid=$(_field "$dev" PTUUID)
        if _isMounted "$dev"; then
            verdict=mounted
        elif [ -n "$ptuuid" ] && [[ " $* " == *" $ptuuid "* ]]; then
            verdict=adopted
        else
            if [ "$size" -lt "$need" ]; then verdict=too_small
            elif ! _readable "$dev" "$size" || ! _identified "$dev"; then verdict=unreadable
            else
                verdict=eligible
                # Only now known for certain: it may be one of ours after all.
                ptuuid=$(_field "$dev" PTUUID)
                [ -n "$ptuuid" ] && [[ " $* " == *" $ptuuid "* ]] && verdict=adopted
            fi
        fi
        # An SD card has no MODEL; its CID name (e.g. SM128) is what it has.
        model=$(_field "$dev" MODEL)
        [ -n "$model" ] || model=$(cat "/sys/block/$(basename "$dev")/device/name" 2>/dev/null)
        printf 'DISK\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$dev" \
            "$size" "$(_field "$dev" TRAN)" "$(_field "$dev" SERIAL)" \
            "$ptuuid" "$model" "$verdict" "$(_print "$dev")" "$(_contents "$dev")" "$(_labels "$dev")"
    done
    result ok probed
}

# Erase a disk and give it one empty partition under the partition-table id
# named. The partition is what lets the server see the disk is plugged in
# (/dev/disk/by-partuuid) without asking root.
_writeMark() {
    local dev=$1 id=$2 part
    for part in $(lsblk -lnpo NAME "$dev" | tail -n +2); do wipefs -aq "$part"; done
    wipefs -aq "$dev" || return 1
    printf 'label: dos\nlabel-id: 0x%s\ntype=83\n' "$id" \
        | sfdisk -q --wipe always --wipe-partitions always "$dev" || return 1
    sync
    partprobe "$dev" 2>/dev/null; udevadm settle 2>/dev/null
    [ "$(_field "$dev" PTUUID)" = "$id" ]
}

# Make a disk a backup disk: ERASE it and give it an id of its own, which is
# what every later run finds it by. Nothing is copied (user decision,
# 2026-12-21): the first backup does that. ★ Erased HERE, not then, so a
# scheduled run never erases what a person put on the disk since, and only a
# disk this tool initialized ever matches.
phaseMark() {
    local dev=${1:-} serial=${2:-} size=${3:-} print=${4:-} ptuuid
    [ -n "$dev" ] && [ -n "$serial" ] && [ -n "$size" ] && [ -n "$print" ] \
        || die usage "mark <dev> <serial|-> <size-bytes> <print>"
    [ -b "$dev" ] && [ "$(_field "$dev" TYPE)" = "disk" ] || die not_found "$dev is not a disk."
    _requireTools
    # The disk the person chose, not whatever took its name since: serial, size
    # AND what is on it must still match what the probe showed them.
    # "-" stands for a disk that reports no serial.
    [ "$serial" = - ] && serial=""
    [ "$(_field "$dev" SERIAL)" = "$serial" ] \
        || die identity_mismatch "$dev is no longer the disk that was chosen."
    [ "$(_field "$dev" SIZE)" = "$size" ] \
        || die identity_mismatch "$dev is no longer the disk that was chosen."
    { _readable "$dev" "$size" && _identified "$dev"; } \
        || die unreadable "$dev cannot be read. Try another USB port or card reader."
    [ "$(_print "$dev")" = "$print" ] \
        || die identity_mismatch "$dev is no longer the disk that was chosen."
    _requireWritable "$dev"
    _requireFits "$dev"

    ptuuid=$(od -A n -t x4 -N 4 /dev/urandom | tr -d ' \n')
    _writeMark "$dev" "$ptuuid" || die mark_failed "Could not erase $dev."
    _hideFromDesktop "$dev" "$ptuuid"
    echo "ADOPTED $ptuuid"
    result ok marked
}

# rpi-clone gives the new disk the running disk's id for a few seconds, and
# systemd can unmount /boot/firmware over it. rpi-clone mounts it again before
# copying it; one that failed first leaves it unmounted, and then every later
# phase says this is not a Raspberry Pi.
_remountBoot() {
    mountpoint -q /boot/firmware || mount /boot/firmware
}

# A first copy that failed: release whatever rpi-clone left mounted on the disk
# (nothing was, before it started) and mark the disk again under the id the
# server knows, so the next run can try again.
_restoreMark() {
    local dev=$1 id=$2 m
    while IFS= read -r m; do
        [ -n "$m" ] && umount "$m"
    done < <(lsblk -nro MOUNTPOINTS "$dev" 2>/dev/null | sort -r)
    _writeMark "$dev" "$id"
}

# The first copy onto a marked disk. rpi-clone writes a partition table of its
# own, so the disk comes out under a NEW id, which the caller must remember.
phaseFirst() {
    local marked=${1:-} dev ptuuid
    _requireTools
    _resolve "$marked"; dev=$DEV
    _requireWritable "$dev"
    _requireFits "$dev"

    stage copying
    if ! "$RPI_CLONE" "$(basename "$dev")" -f -U -F --exclude-from="$(_excludeFile)"; then
        _restoreMark "$dev" "$marked"
        _remountBoot
        die clone_failed "rpi-clone could not make the first copy to $dev."
    fi
    partprobe "$dev" 2>/dev/null; udevadm settle 2>/dev/null
    _remountBoot

    ptuuid=$(_field "$dev" PTUUID)
    [ -n "$ptuuid" ] || die clone_failed "$dev has no partition-table id after the copy."
    [ "$ptuuid" != "$(_field "$(_diskOf /)" PTUUID)" ] \
        || die clone_failed "$dev kept the running system's partition-table id."
    _hideFromDesktop "$dev" "$ptuuid" "$marked"
    echo "ADOPTED $ptuuid"
    result ok copied
}

phaseLive() {
    local dev
    _requireTools
    _resolve "${1:-}"; dev=$DEV
    _requireWritable "$dev"
    _requireFits "$dev"
    # Every run, so a disk adopted before the rule existed gets it too.
    _hideFromDesktop "$dev" "$(_field "$dev" PTUUID)"

    stage copying
    _repairFilesystems "$dev"
    "$RPI_CLONE" "$(basename "$dev")" -u -F --exclude-from="$(_excludeFile)" \
        || die clone_failed "rpi-clone did not finish the copy to $dev."
    result ok copied
}

# The caller (the server, not root) may only settle files it OWNS: it hands us
# paths, and root copying arbitrary paths onto a bootable disk would let the
# service account write, say, the copy's sudoers. Owning the file means it could
# already write it, so this grants nothing new. Symlinks are resolved first and
# the TARGET's owner is what counts.
_requireOwned() {
    local real
    real=$(realpath -e -- "$1" 2>/dev/null) || die not_found "$1 does not exist."
    [ "$real" = "$1" ] || die not_owned "$1 is not a plain path (resolves to $real)."
    if [ -n "${SUDO_UID:-}" ] && [ "$(stat -c %u -- "$real")" != "$SUDO_UID" ]; then
        die not_owned "$1 does not belong to the calling account."
    fi
}

# A path on the COPY must be a plain path too. Mounted here, an absolute link on
# the copy points back into the RUNNING system, and root would write through it.
_requirePlainOnCopy() {
    local root want
    root=$(realpath -- "$MNT/root")
    want="$root$1"
    [ "$(realpath -m -- "$want")" = "$want" ] \
        || die not_owned "$1 passes through a link on the copy; refusing to write there."
}

phaseSettle() {
    local ptuuid=${1:-} dev snapshot="" db_path="" paths=() names=() p n root_part left
    shift || true
    while [ $# -gt 0 ]; do
        case "$1" in
            --db)      snapshot=${2:-}; db_path=${3:-}; shift 3 || die usage "--db <snapshot> <db-path>" ;;
            --path)    paths+=("${2:-}"); shift 2 || die usage "--path <path>" ;;
            --exclude) names+=("${2:-}"); shift 2 || die usage "--exclude <name>" ;;
            *)         die usage "Unknown settle argument: $1" ;;
        esac
    done
    [ -n "$snapshot" ] && [ -n "$db_path" ] || die usage "settle needs --db <snapshot> <db-path>"
    for n in "${names[@]}"; do
        case "$n" in */*|''|.|..) die usage "An exclude is a file name, not a path: $n" ;; esac
    done

    # Arguments first: a refusal must not have touched the disk.
    _requireOwned "$snapshot"
    _requireOwned "$db_path"
    for p in "${paths[@]}"; do _requireOwned "$p"; done
    _requireTools
    _resolve "$ptuuid"; dev=$DEV
    _requireWritable "$dev"

    root_part=$(_partDev "$dev" "$(_partNumOf /)") || die clone_failed "$dev has no root partition."
    mkdir -p "$MNT/root"
    trap _unmountAll EXIT
    mount "$root_part" "$MNT/root" || die mount_failed "Could not mount $root_part."

    _requirePlainOnCopy "$db_path"
    for p in "${paths[@]}"; do _requirePlainOnCopy "$p"; done

    stage settling
    local rsync_ex=()
    for n in "${names[@]}"; do rsync_ex+=(--exclude="$n"); done
    for p in "${paths[@]}"; do
        mkdir -p "$MNT/root$(dirname "$p")"
        if [ -d "$p" ]; then
            rsync -aHAX --delete "${rsync_ex[@]}" "$p/" "$MNT/root$p/" || die copy_failed "Could not copy $p."
        else
            rsync -aHAX "$p" "$MNT/root$p" || die copy_failed "Could not copy $p."
        fi
        if [ -d "$MNT/root$p" ]; then
            for n in "${names[@]}"; do find "$MNT/root$p" -name "$n" -delete; done
            for n in "${names[@]}"; do
                left=$(find "$MNT/root$p" -name "$n" | head -n1)
                [ -z "$left" ] || die copy_failed "$left is still on the copy."
            done
        fi
    done

    # The snapshot replaces the live-copied database, keeping the original's
    # owner and mode. Its -wal/-shm on the copy belonged to the live file and
    # would be replayed over the snapshot, so they go.
    mkdir -p "$MNT/root$(dirname "$db_path")"
    install -o "$(stat -c %u "$db_path")" -g "$(stat -c %g "$db_path")" -m "$(stat -c %a "$db_path")" \
        "$snapshot" "$MNT/root$db_path.settle" || die copy_failed "Could not copy the database."
    mv -f "$MNT/root$db_path.settle" "$MNT/root$db_path"
    rm -f "$MNT/root$db_path-wal" "$MNT/root$db_path-shm"
    sync
    cmp -s "$snapshot" "$MNT/root$db_path" || die copy_failed "The database on the copy does not match the snapshot."

    # When this copy was made, for the "running from the backup disk" banner
    # a restored system shows. Written here because the copy's own database
    # cannot say: its snapshot is taken mid-run, before this run's row exists.
    # Only ever on the COPY — the live pass deletes it each run (it is not on
    # the source), and this rewrites it.
    mkdir -p "$MNT/root/var/lib/$SLUG"
    date -u +%Y-%m-%dT%H:%M:%SZ > "$MNT/root/var/lib/$SLUG/backup-copied-at"
    chmod 0644 "$MNT/root/var/lib/$SLUG/backup-copied-at"
    sync

    result ok settled
}

phaseVerify() {
    local dev boot_part root_part failed=0 cmd_root ref refs ours used avail headroom
    _requireTools
    _resolve "${1:-}"; dev=$DEV
    _requireWritable "$dev"
    boot_part=$(_partDev "$dev" "$(_partNumOf /boot/firmware)") || die verify_failed "$dev has no boot partition."
    root_part=$(_partDev "$dev" "$(_partNumOf /)")             || die verify_failed "$dev has no root partition."

    check() { echo "CHECK $1 $2 $3"; [ "$2" = ok ] || failed=1; }

    stage checking
    # On failure, quote fsck's own first finding rather than a generic phrase:
    # "Dirty bit is set" (a card pulled while mounted) and real corruption are
    # different news.
    local out
    if out=$(fsck.vfat -n "$boot_part" 2>&1); then check fsck_boot ok "$boot_part"
    else check fsck_boot fail "$boot_part: $(sed -n '2p' <<< "$out")"; fi
    if out=$(e2fsck -fn "$root_part" 2>&1); then check fsck_root ok "$root_part"
    else check fsck_root fail "$root_part: $(grep -v '^e2fsck\|^Pass ' <<< "$out" | head -n1)"; fi

    mkdir -p "$MNT/boot" "$MNT/root"
    trap _unmountAll EXIT
    mount -o ro "$boot_part" "$MNT/boot" || die mount_failed "Could not mount $boot_part."
    mount -o ro "$root_part" "$MNT/root" || die mount_failed "Could not mount $root_part."

    # What makes the copy BOOT: it must name its own partitions, not ours.
    ours=$(lsblk -nro PARTUUID "$dev" | grep .)
    cmd_root=$(grep -o 'root=PARTUUID=[^ ]*' "$MNT/boot/cmdline.txt" 2>/dev/null | cut -d= -f3)
    if [ "$cmd_root" = "$(lsblk -no PARTUUID "$root_part")" ]; then check cmdline ok "root=PARTUUID=$cmd_root"
    else check cmdline fail "cmdline.txt names root=PARTUUID=${cmd_root:-none}, not this disk's root"; fi
    refs=$(grep -o '^PARTUUID=[^[:space:]]*' "$MNT/root/etc/fstab" 2>/dev/null | cut -d= -f2)
    ref=$(for r in $refs; do grep -qxF -- "$r" <<< "$ours" || echo "$r"; done | head -n1)
    if [ -n "$refs" ] && [ -z "$ref" ]; then check fstab ok "every PARTUUID is on this disk"
    else check fstab fail "fstab names PARTUUID=${ref:-none} that is not on this disk"; fi

    # The date a restored system shows on Home (settle writes it).
    local copied
    copied=$(cat "$MNT/root/var/lib/$SLUG/backup-copied-at" 2>/dev/null)
    if [ -n "$copied" ]; then check copied_at ok "$copied"
    else check copied_at fail "the copy has no date stamp"; fi

    used=$(df -B1 --output=used "$MNT/root" | tail -n1 | tr -d ' ')
    avail=$(df -B1 --output=avail "$MNT/root" | tail -n1 | tr -d ' ')
    headroom=$((used / 4)); [ "$headroom" -lt "$HEADROOM_MIN" ] && headroom=$HEADROOM_MIN
    if [ "$avail" -ge "$headroom" ]; then check space ok "$avail bytes free"
    else check space fail "$avail bytes free; wants $headroom"; fi

    [ "$failed" -eq 0 ] || die verify_failed "The copy failed a check."
    result ok verified
}

# ----------------------------------------------------------------------------
# Main
# ----------------------------------------------------------------------------
[ "$(id -u)" -eq 0 ] || die not_root "Run as root (the server uses sudo -n)."

mkdir -p "$RUN_DIR"
chmod 700 "$RUN_DIR"
# One run at a time, across phases and callers. A second caller is told, not
# queued: the server's own single-flight decides what to do about it.
exec 9>"$LOCK_FILE"
flock -n 9 || die busy "A backup is already running."

phase=${1:-}
shift || true
case "$phase" in
    probe)  phaseProbe  "$@" ;;
    mark)   phaseMark   "$@" ;;
    first)  phaseFirst  "$@" ;;
    live)   phaseLive   "$@" ;;
    settle) phaseSettle "$@" ;;
    verify) phaseVerify "$@" ;;
    *)      die usage "Usage: $SLUG-backup probe|mark|first|live|settle|verify ..." ;;
esac
