#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/setup-tts.sh — install the optional Piper speech service
# ============================================================================
#   sudo bash setup-tts.sh
#
# Text-to-speech is OPTIONAL and is deliberately NOT part of install.sh: a
# headless server may have no audio output at all, and installing a 187MB
# speech stack there produces nothing but silence. Whoever wants spoken alerts
# runs this once.
#
# Installs OHF-Voice/piper1-gpl (`pip install piper-tts`) into a venv, downloads
# a voice if none is present, and runs it as piper-tts.service — a RESIDENT
# service rather than a process per sentence, because loading the voice is the
# expensive part (see the unit template for the measurements).
#
# Options:
#   --prefix DIR   install root (default /opt/steadyfire)
#   --user NAME    user the service runs as (default: the invoking user)
#   --voice NAME   voice to ensure is present (default: en_US-ljspeech-medium)
#   --no-start     create the unit but do not enable/start it
#
# ⚠ piper1-gpl is GPL-3.0 (it links espeak-ng, which is why the fork exists and
# why it is named that way). It is installed HERE, from upstream, at the
# operator's direction — this project never redistributes it, and runs it as a
# separate process. See THIRD_PARTY_LICENSES.md.
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/_lib.sh
. "$SCRIPT_DIR/_lib.sh"

PREFIX="/opt/$SLUG"
SERVICE_USER="${SUDO_USER:-$USER}"
VOICE="en_US-ljspeech-medium"
NO_START=0

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix)   PREFIX="$2";       shift 2 ;;
        --user)     SERVICE_USER="$2"; shift 2 ;;
        --voice)    VOICE="$2";        shift 2 ;;
        --no-start) NO_START=1;        shift ;;
        -h|--help)  sed -n '5,30p' "$0"; exit 0 ;;
        *)          fail "Unknown option: $1" ;;
    esac
done

[ "$(id -u)" -eq 0 ] || fail "Run with sudo: sudo bash setup-tts.sh"
need systemctl "systemd is required to run the speech service."
need python3   "Python 3.9+ is required (piper1-gpl ships as a Python wheel)."
need curl      "curl is used to confirm the service came up."
id "$SERVICE_USER" >/dev/null 2>&1 \
    || fail "No such user: '$SERVICE_USER'. Pass an existing account with --user NAME."

VENV="$PREFIX/piper-venv"
VOICES="$PREFIX/voices"
ENV_FILE="$PREFIX/piper.env"

# ----------------------------------------------------------------------------
# The venv. python3 -m venv rather than a system pip install: Debian and Pi OS
# mark their Python "externally managed" (PEP 668), so pip refuses to write into
# it — and asking people to pass --break-system-packages to install an optional
# feature is not an answer.
# ----------------------------------------------------------------------------
# ★ AS THE SERVICE ACCOUNT, never root: the venv is that account's, so as root
# this would run whatever it had put there.
SERVICE_GROUP=$(id -gn "$SERVICE_USER")
SERVICE_HOME=$(getent passwd "$SERVICE_USER" | cut -d: -f6)
as_user() { runuser -u "$SERVICE_USER" -- env HOME="$SERVICE_HOME" "$@"; }
for dir in "$VENV" "$VOICES"; do
    [ ! -L "$dir" ] || fail "$dir is a link; refusing to write through it."
    [ -d "$dir" ] || install -d -o "$SERVICE_USER" -g "$SERVICE_GROUP" "$dir"
    chown -hR "$SERVICE_USER":"$SERVICE_GROUP" "$dir"
done

say "Installing piper-tts into $VENV ..."
[ -x "$VENV/bin/python" ] || as_user python3 -m venv "$VENV"
as_user "$VENV/bin/pip" install --quiet --upgrade pip
# flask is what piper.http_server needs and the wheel does not pull in — the
# module ships in the package but its dependency is an extra.
as_user "$VENV/bin/pip" install --quiet --upgrade piper-tts flask

# ----------------------------------------------------------------------------
# A voice. Two files per voice, <name>.onnx and <name>.onnx.json; the service
# resolves them BY NAME out of this directory, which is also what lets the
# server ask for a different one per request.
# ----------------------------------------------------------------------------
if [ -f "$VOICES/$VOICE.onnx" ]; then
    say "Voice $VOICE already present."
else
    say "Downloading voice $VOICE ..."
    ( cd "$VOICES" && as_user "$VENV/bin/python" -m piper.download_voices "$VOICE" ) \
        || fail "Could not download voice '$VOICE'. Check the name against https://huggingface.co/rhasspy/piper-voices and your network."
fi

# Which voice to PRELOAD. Derived from config.json when it already names one, so
# this file never becomes a second opinion about the configured voice; requests
# name their own voice regardless, so being out of date costs one lazy load.
PRELOAD="$VOICE"
# This release's own Node, where the machine was given one (ensure_node).
[ ! -x "$NODE_HOME/bin/node" ] || PATH="$NODE_HOME/bin:$PATH"
if [ -f "$PREFIX/config.json" ] && command -v node >/dev/null 2>&1; then
    CONFIGURED=$(node -e '
        try {
            const fs = require("fs"), path = require("path");
            const c = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
            if (c.piper_model) process.stdout.write(path.basename(c.piper_model, ".onnx"));
        } catch { /* no config, or unreadable — fall back to the CLI voice */ }
    ' "$PREFIX/config.json" 2>/dev/null || true)
    if [ -n "$CONFIGURED" ] && [ -f "$VOICES/$CONFIGURED.onnx" ]; then
        PRELOAD="$CONFIGURED"
        say "Preloading the voice config.json already names: $PRELOAD"
    fi
fi
rm -f "$ENV_FILE"   # replaced, never written through a link
printf 'PIPER_VOICE=%s\n' "$PRELOAD" > "$ENV_FILE"
chown -h "$SERVICE_USER":"$SERVICE_GROUP" "$ENV_FILE"

# ----------------------------------------------------------------------------
# The unit. __NODE__ and __WORKDIR__ go unused by this template; render_unit
# takes them because the server unit needs them.
# ----------------------------------------------------------------------------
render_unit piper-tts.service "$SCRIPT_DIR/.." "" "$SERVICE_USER" "$VOICES"
systemctl daemon-reload

if [ "$NO_START" -eq 1 ]; then
    say "Unit created (not started; --no-start)."
    exit 0
fi

systemctl enable --now piper-tts.service
say "Waiting for the speech service to load its voice ..."
for _ in $(seq 1 30); do
    if curl -sf -o /dev/null --max-time 1 http://127.0.0.1:5000/info; then
        say "Speech service ready. Test it from Server Config → Text-to-speech."
        exit 0
    fi
    sleep 1
done
fail "piper-tts.service did not answer on 127.0.0.1:5000. Check: systemctl status piper-tts.service"
