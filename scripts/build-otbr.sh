#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# scripts/build-otbr.sh — the OpenThread Border Router a server installs
# ============================================================================
# Usage:
#   scripts/build-otbr.sh version          the version this builds, e.g. 2026.12.0-1
#   scripts/build-otbr.sh fetch DIR        upstream's source, at the pinned commit
#   scripts/build-otbr.sh build DIR OUT    build it, and write the bundle into OUT
#
# .github/workflows/otbr.yml runs it on machines GitHub provides, with upstream's
# own script/bootstrap between fetch and build for the build tools (it needs
# root). By hand, on a machine that has built OTBR before, fetch and build are
# enough. deploy/setup-otbr.sh installs the bundle, pinned there by sha256.
#
# WHAT IS BUILT: upstream's monthly release, refused unless its tag still names
# the commit pinned here, with the options upstream's script/setup uses on Linux
# (otbr_install in script/_otbr), except two:
#   - DBus off. Nothing of ours uses OTBR's DBus interface: the server talks to
#     it over REST. DBus is the only reason the agent links protobuf, whose
#     library name changes with every protobuf release, which is what tied a
#     build to the system it was built on.
#   - The web GUI off. It needs DBus, and nothing of ours uses it.
# No CMAKE_BUILD_TYPE, as upstream's setup: unoptimised, asserts on. It is the
# build every server ran when each compiled its own.
# ★ When the pin moves, compare OPTIONS with that release's otbr_install.
#
# THE BUNDLE, otbr-VERSION-linux-ARCH.tar.gz, with its .sha256 beside it:
#   sbin/otbr-agent, sbin/ot-ctl   stripped
#   script/                        upstream's, unchanged, plus host-setup:
#                                  script/setup without its two otbr lines. It
#                                  sets up the machine's networking (firewall,
#                                  forwarding, NAT, router adverts) exactly as
#                                  upstream's setup does, without building.
#   LICENSES/                      every license compiled into the agent
#   BUILD                          what was built, from what, and how
#
# ★ WHERE IT RUNS is set by what it links. Built on Ubuntu 22.04, it needs glibc
# 2.35 and libstdc++ 3.4.30 at most: Debian 12 and later, Ubuntu 22.04 and later,
# Raspberry Pi OS. A newer build machine raises that, so the build refuses
# anything above the floor. It refuses a library outside ALLOWED_LIBS too: every
# library it needs must be on every server, so a new one upstream adds is seen
# here, not as an agent that will not start on some machine.
# ============================================================================
set -euo pipefail

OTBR_TAG="v2026.12.0"
OTBR_COMMIT="5b0d73192274a325a311e2569c5324d244beabaf"
# Ours: raised when the same upstream release is built again differently.
BUILD=2
VERSION="${OTBR_TAG#v}-$BUILD"
OTBR_REPO="https://github.com/openthread/ot-br-posix"

OPTIONS=(
    -DBUILD_TESTING=OFF
    -DCMAKE_INSTALL_PREFIX=/usr
    -DOTBR_DBUS=OFF                 # upstream: ON
    -DOTBR_WEB=OFF                  # upstream on Debian, Ubuntu and Pi OS: ON
    -DOTBR_INFRA_IF_NAME=wlan0      # a default only: the unit always passes -B
    -DOTBR_DHCP6_PD_CLIENT=none
    -DOTBR_MDNS=openthread
    -DOTBR_VENDOR_NAME=OpenThread
    -DOTBR_PRODUCT_NAME=BorderRouter
    -DOTBR_NFTABLES=OFF
    -DOTBR_PF=OFF
    -DOTBR_VERSION=
    -DOT_PACKAGE_VERSION=
    -DOTBR_REST=ON
    -DCPPHTTPLIB_REQUEST_URI_MAX_LENGTH=2048
    -DOTBR_BACKBONE_ROUTER=ON
    -DOTBR_NAT64=ON
    -DOT_FIREWALL=ON
    -DOT_READLINE=OFF               # upstream: whatever the build machine has; its
                                    # bootstrap installs readline, and ncurses comes with it
)

# Libraries every systemd Linux has. ot-ctl needs only libc. The loader is
# glibc's own (an arm64 C++ program can name it); libsystemd only if the build
# machine has its headers, which Ubuntu's runners do not.
ALLOWED_LIBS="libc.so.6 libm.so.6 libstdc++.so.6 libgcc_s.so.1 libsystemd.so.0 libcap.so.2 ld-linux-aarch64.so.1 ld-linux-x86-64.so.2"
FLOOR_GLIBC="2.35"
FLOOR_GLIBCXX="3.4.30"

# The licenses of what is compiled into the agent, by the name each gets in the
# bundle. A missing one stops the build.
LICENSE_FILES=(
    "ot-br-posix:LICENSE"
    "openthread:third_party/openthread/repo/LICENSE"
    "mbedtls:third_party/openthread/repo/third_party/mbedtls/repo/LICENSE"
    "cJSON:third_party/cJSON/repo/LICENSE"
    "cpp-httplib:third_party/cpp-httplib/repo/LICENSE"
    "NOTICE:NOTICE"
)

say()  { echo "[build-otbr] $*"; }
fail() { echo "[build-otbr] ERROR: $*" >&2; exit 1; }

# The newest symbol version of <prefix> a binary asks for, e.g. 2.35 for GLIBC_.
newest_version() {
    { readelf --dyn-syms -W "$1" | grep -o "$2[0-9.]*" || true; } | sed "s/^$2//" | sort -V | tail -n 1
}
# The functions a binary or library defines, one per line, sorted.
functions_in() {
    nm --defined-only "$1" 2>/dev/null | awk '$2 == "T" { print $3 }' | sort -u
}
# Is version $1 at most $2?
at_most() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$2" ]; }

fetch() {
    local dir="$1"
    [ ! -e "$dir" ] || fail "$dir already exists."
    # Every commit, but only the files the pinned one needs (a partial clone):
    # OpenThread's full history is hundreds of MB. Not shallow: a shallow fetch
    # of a submodule commit behind upstream's branch can fail.
    git clone --quiet --filter=blob:none "$OTBR_REPO" "$dir"
    git -C "$dir" checkout --quiet --detach "$OTBR_COMMIT"
    # A tag can be moved; the commit cannot. A release that no longer names the
    # commit pinned here is not the one that was checked.
    [ "$(git -C "$dir" rev-parse "$OTBR_TAG^{commit}")" = "$OTBR_COMMIT" ] \
        || fail "$OTBR_TAG no longer names $OTBR_COMMIT."
    git -C "$dir" submodule update --quiet --init --recursive --filter=blob:none
    # Every submodule at the commit the release records, none missing.
    ! git -C "$dir" submodule status --recursive | grep -q '^[^ ]' \
        || fail "A submodule is not at the commit $OTBR_TAG records."
    say "Fetched $OTBR_TAG ($OTBR_COMMIT) into $dir"
}

build() {
    local src="$1" out="$2" arch
    case "$(uname -m)" in
        aarch64) arch=arm64 ;;
        x86_64)  arch=x64 ;;
        *)       fail "No border router is built for $(uname -m)." ;;
    esac
    [ "$(git -C "$src" rev-parse HEAD)" = "$OTBR_COMMIT" ] || fail "$src is not at $OTBR_COMMIT."
    src=$(cd "$src" && pwd)
    mkdir -p "$out"
    out=$(cd "$out" && pwd)

    local name="otbr-$VERSION-linux-$arch"
    local bundle="$out/$name" root="$out/.install-$arch"
    rm -rf "$bundle" "$root" "$src/build/otbr"

    # ★ REPRODUCIBLE: the same commit gives the same bytes, on any machine of
    # the same system. The compiler writes the commit's time where it would
    # write the clock (OpenThread's version string carries __DATE__ __TIME__),
    # and the source as ot-br-posix/ where it would write this path (the agent's
    # log lines carry __FILE__). Set here, not inherited, so nothing else in the
    # environment changes the build.
    local stamp flags
    stamp=$(git -C "$src" log -1 --format=%ct)
    flags="-ffile-prefix-map=$src=ot-br-posix"

    # Upstream's own wrapper: cmake, then ninja, in build/otbr.
    (cd "$src" && SOURCE_DATE_EPOCH="$stamp" CFLAGS="$flags" CXXFLAGS="$flags" \
        ./script/cmake-build "${OPTIONS[@]}")
    DESTDIR="$root" ninja -C "$src/build/otbr" install

    # OpenThread's TCP stack (tcplp, BSD-licensed file by file, with no license
    # file to ship) is linked only with OpenThread's TCP on; OTBR turns it off.
    # Refused if any function its library defines is in the agent.
    local tcplp
    tcplp=$(find "$src/build/otbr" -name 'libtcplp-ftd.a' | head -n 1)
    [ -n "$tcplp" ] || fail "The build has no libtcplp-ftd.a: how OpenThread builds its TCP stack has changed. Read it."
    ! comm -12 <(functions_in "$tcplp") <(functions_in "$root/usr/sbin/otbr-agent") | grep -q . \
        || fail "The agent has OpenThread's TCP stack (tcplp) in it: add its notices to LICENSES before shipping it."

    mkdir -p "$bundle/sbin" "$bundle/LICENSES"
    local bin
    for bin in otbr-agent ot-ctl; do
        install -m 0755 "$root/usr/sbin/$bin" "$bundle/sbin/$bin"
        strip --strip-unneeded "$bundle/sbin/$bin"
    done
    rm -rf "$root"

    # Upstream's scripts, and its setup without the two lines that uninstall and
    # install otbr itself. Refused if setup no longer has exactly those two, or
    # no longer sets up the host: its shape has changed and needs reading.
    cp -a "$src/script" "$bundle/script"
    sed -E '/^[[:space:]]*otbr_(un)?install[[:space:]]*$/d' "$src/script/setup" > "$bundle/script/host-setup"
    chmod 0755 "$bundle/script/host-setup"
    [ $(( $(wc -l < "$src/script/setup") - $(wc -l < "$bundle/script/host-setup") )) -eq 2 ] \
        || fail "script/setup no longer has exactly one otbr_uninstall and one otbr_install line."
    ! grep -qE 'otbr_(un)?install' "$bundle/script/host-setup" \
        || fail "script/setup still names otbr_install or otbr_uninstall elsewhere."
    grep -qE '^[[:space:]]*firewall_install[[:space:]]*$' "$bundle/script/host-setup" \
        && grep -qE '^[[:space:]]*border_routing_install[[:space:]]*$' "$bundle/script/host-setup" \
        || fail "script/setup no longer sets up the firewall and border routing."
    # Setup also reads examples/platforms/<platform>/: its defaults (today only
    # the web GUI, REST and macOS's pf, none of them host setup) and its
    # before_setup/after_setup hooks, which the bundle does not carry. None
    # exists today; one that appears would be skipped silently.
    local hook
    for hook in "$src"/examples/platforms/*/before_setup "$src"/examples/platforms/*/after_setup; do
        [ ! -e "$hook" ] || fail "${hook#"$src/"} is a setup hook, which the bundle would skip. Read it."
    done

    local entry
    for entry in "${LICENSE_FILES[@]}"; do
        [ -f "$src/${entry#*:}" ] || fail "No license at ${entry#*:}."
        install -m 0644 "$src/${entry#*:}" "$bundle/LICENSES/${entry%%:*}"
    done

    # What the binaries need, against what every server has.
    local lib needed=""
    for bin in otbr-agent ot-ctl; do
        for lib in $(readelf -d "$bundle/sbin/$bin" | sed -n 's/.*(NEEDED).*\[\(.*\)\]/\1/p'); do
            case " $ALLOWED_LIBS " in
                *" $lib "*) case " $needed " in *" $lib "*) ;; *) needed="$needed $lib" ;; esac ;;
                *) fail "$bin needs $lib, which is not on every server. Read why before adding it to ALLOWED_LIBS." ;;
            esac
        done
    done
    "$bundle/sbin/otbr-agent" --version >/dev/null || fail "The agent built does not run."

    local glibc glibcxx
    glibc=$(newest_version "$bundle/sbin/otbr-agent" GLIBC_)
    glibcxx=$(newest_version "$bundle/sbin/otbr-agent" GLIBCXX_)
    {
        echo "OpenThread Border Router $OTBR_TAG, built for SteadyFire (build $BUILD)"
        echo "version:     $VERSION"
        echo "source:      $OTBR_REPO $OTBR_TAG $OTBR_COMMIT"
        echo "openthread:  $(git -C "$src/third_party/openthread/repo" rev-parse HEAD)"
        echo "arch:        $arch"
        echo "built on:    $(. /etc/os-release && echo "$PRETTY_NAME"), $(c++ --version | head -n 1)"
        echo "needs:       glibc $glibc, libstdc++ $glibcxx,$needed"
        echo "options:     ${OPTIONS[*]}"
        echo "flags:       SOURCE_DATE_EPOCH=$stamp CFLAGS=CXXFLAGS=-ffile-prefix-map=<source>=ot-br-posix"
    } > "$bundle/BUILD"
    cat "$bundle/BUILD"

    # Checked last, so a bundle above the floor stays on disk to be looked at.
    at_most "$glibc" "$FLOOR_GLIBC" \
        || fail "The agent needs glibc $glibc; the floor is $FLOOR_GLIBC. Build on an older system."
    at_most "${glibcxx:-0}" "$FLOOR_GLIBCXX" \
        || fail "The agent needs libstdc++ $glibcxx; the floor is $FLOOR_GLIBCXX. Build on an older system."

    # Owner, modes and times fixed, so the archive depends on what is in it.
    tar -C "$out" --sort=name --owner=0 --group=0 --numeric-owner --mode=go-w --mtime="@$stamp" -cf - "$name" \
        | gzip -9n > "$out/$name.tar.gz"
    (cd "$out" && sha256sum "$name.tar.gz" > "$name.tar.gz.sha256")
    rm -rf "$bundle"
    say "Built $out/$name.tar.gz"
    cat "$out/$name.tar.gz.sha256"
}

case "${1:-}" in
    version) echo "$VERSION" ;;
    fetch)   [ $# -eq 2 ] || fail "Usage: $0 fetch DIR"; fetch "$2" ;;
    build)   [ $# -eq 3 ] || fail "Usage: $0 build DIR OUT"; build "$2" "$3" ;;
    *)       sed -n '5,17p' "$0"; exit 1 ;;
esac
