# ============================================================================
# deploy/_lib.sh — shared helpers for install.sh and update.sh
# ============================================================================
# Sourced, not executed. Requires bash. All functions use the globals
# REPO and PREFIX set by the calling script.
# ============================================================================

say()  { echo "[rapidfyer] $*"; }
fail() { echo "[rapidfyer] ERROR: $*" >&2; exit 1; }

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
