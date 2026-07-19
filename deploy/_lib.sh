# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/_lib.sh — shared helpers for install.sh and update.sh
# ============================================================================
# Sourced, not executed. Requires bash. All functions use the globals
# REPO and PREFIX set by the calling script.
# ============================================================================

say()  { echo "[rapidfyer] $*"; }
fail() { echo "[rapidfyer] ERROR: $*" >&2; exit 1; }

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
# Bring an installed matterjs-server checkout to the version THIS RapidFyer
# release is pegged to. matterjs-server is a pegged implementation detail of the
# release, so it is kept in step automatically by the installer/updater — there
# is no user-facing "update middleware" action.
#
# No-op when: Matter isn't installed (no checkout), the Matter adapter is
# disabled in config, no peg is declared, or it's already at the target.
#
# git/npm run as the checkout owner; the service restart runs as root.
# Build-before-restart: the restart happens only after a successful build, so a
# failed convergence never restarts into broken middleware — the running process
# keeps its old code in memory. Returns non-zero on failure; callers warn and
# continue (a failed middleware build must not block the RapidFyer update).
# ----------------------------------------------------------------------------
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

    local installed
    installed=$(run_as "$user" "git -C '$dir' describe --tags --always 2>/dev/null" | tr -d '[:space:]' || true)
    if [ "$installed" = "$target" ]; then
        say "matterjs-server already at pegged version ($target)."
        return 0
    fi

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

    if run_as "$user" "cd '$dir' && npm install --no-audit --no-fund --loglevel=error" \
       && run_as "$user" "cd '$dir' && npm run build" \
       && [ -f "$dir/packages/matter-server/dist/esm/MatterServer.js" ]; then
        if command -v systemctl >/dev/null 2>&1 \
           && systemctl list-unit-files matterjs-server.service >/dev/null 2>&1; then
            say "Restarting matterjs-server..."
            systemctl restart matterjs-server.service || say "WARNING: matterjs-server restart failed."
        fi
        say "matterjs-server converged to $target."
        return 0
    fi

    say "WARNING: matterjs-server build for $target FAILED. The running middleware is untouched; re-run the updater to complete it."
    return 1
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

# github_latest_release — print "<tag> <asset-api-url>" for the newest release
github_latest_release() {
    curl -fsSL ${GITHUB_TOKEN:+-H "Authorization: Bearer $GITHUB_TOKEN"} \
        -H "Accept: application/vnd.github+json" \
        "https://api.github.com/repos/${REPO}/releases/latest" | node -e '
        let raw = "";
        process.stdin.on("data", d => raw += d);
        process.stdin.on("end", () => {
            const rel   = JSON.parse(raw);
            const asset = (rel.assets || []).find(a => /^rapidfyer-.*\.tar\.gz$/.test(a.name));
            if (!asset) { console.error("No rapidfyer-*.tar.gz asset on release " + rel.tag_name); process.exit(1); }
            console.log(rel.tag_name + " " + asset.url);
        });
    '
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
    [ -f "$stage/server/package.json" ] || fail "Tarball is missing server/package.json — not a RapidFyer release."
    version=$(node -p "require('$stage/server/package.json').version")
    dest="$PREFIX/releases/$version"
    [ ! -e "$dest" ] || fail "Release $version already exists at $dest. Remove it first to re-install."
    mkdir -p "$PREFIX/releases"
    mv "$stage" "$dest"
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
