#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# notes-agent.sh — on-demand notes triage agent
# ============================================================================
# Runs Claude Code headless in the repo to triage flagged notes and (only when a
# note's reply approves AND the working tree is clean) implement the change and
# commit it to main, one atomic commit per note. Spawned on demand by the server
# when a human posts to the Notes chat (Commands._triggerNotesAgent) — there is
# no timer; the agent runs only when you talk to it.
#
# Safety model:
#   • Tools are restricted (note tools + read/edit + a small git allowlist, NO
#     push, NO arbitrary bash). Code changes happen only on explicit "apply"
#     reply (enforced by the prompt) and only from a clean tree on main (enforced
#     here), so each commit contains only its own change.
#   • A flock prevents overlapping runs.
# ============================================================================
set -euo pipefail

REPO="/home/lsteere/auto"
NODE_BIN="/home/lsteere/.nvm/versions/node/v24.13.0/bin"   # nvm node/claude
LOG_DIR="$REPO/logs"
LOG="$LOG_DIR/notes-agent.log"
LOCK="/tmp/auto-notes-agent.lock"

# Agent identity shown on this agent's chat replies in the app (Notes AI card).
# The bridge stamps these onto every chat_post (the LLM can't set them). MODEL_ID
# / MODEL_LABEL are chosen per-run below from the work tier (cheaper model when
# the run can only propose), so the friendly label stays truthful.
AGENT_LABEL="Claude Code"
export AUTO_MCP_AGENT_LABEL="$AGENT_LABEL"

# Advertise ONLY the tools this agent uses (mirrors --allowedTools below) so the
# bridge doesn't inject the entire command catalogue's schemas into every
# cold-start run's context. Unset elsewhere → full catalogue (interactive path).
export AUTO_MCP_TOOLS="note_getFlagged,chat_get,chat_post"

export HOME="/home/lsteere"
export PATH="$NODE_BIN:$PATH"

mkdir -p "$LOG_DIR"

log() { echo "$(date -Is) $*" >> "$LOG"; }

# Single-flight: skip if a previous run is still going.
exec 9>"$LOCK"
if ! flock -n 9; then
    log "skip: previous run still active"
    exit 0
fi

cd "$REPO"

# The bridge talks to the home server on ws://localhost:8080 — skip if it's down.
if ! (exec 3<>/dev/tcp/127.0.0.1/8080) 2>/dev/null; then
    log "skip: home server not listening on 8080"
    exit 0
fi
exec 3>&- 2>/dev/null || true

# ── Run gate ─────────────────────────────────────────────────────────────────
# Cheap, non-LLM check (one WS round-trip): is there anything newer than the
# agent's last reply to act on? A wake can race an already-handled post, so
# skipping the claude spawn here avoids a full uncached cold-start run — the
# dominant token cost. The gate also picks the model tier:
#   idle    → nothing new; skip entirely.
#   propose → new flagged items only; this run can only propose (read-only),
#             never apply, so a cheaper model is safe.
#   respond → a new user message (possible "apply" approval); use the strong
#             model, since this run may edit + commit code.
TIER="$(node --env-file="$REPO/.env" "$REPO/scripts/notes-agent-gate.mjs" 2>>"$LOG" || echo respond)"
case "$TIER" in
    idle)
        log "skip: nothing new to act on (gate=idle)"
        exit 0
        ;;
    propose)
        MODEL_ID="claude-sonnet-5"; MODEL_LABEL="Sonnet 5"
        ;;
    *)
        MODEL_ID="claude-opus-4-8"; MODEL_LABEL="Opus 4.8"
        ;;
esac
export AUTO_MCP_AGENT_MODEL="$MODEL_LABEL"

# Applies are allowed on main. Commits stay scoped via the per-file staging rule
# (the agent stages ONLY files it changed, never 'git add -A') plus the prompt's
# same-file entanglement check — not by requiring a pristine tree. This lets the
# agent also commit work you left uncommitted before leaving the workstation.
APPLY_ALLOWED=false
branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"
if [ "$branch" = "main" ] && [ "$TIER" != "propose" ]; then
    APPLY_ALLOWED=true
fi

# What the run may touch. A propose run can only read: it is woken by flagged
# notes, not by an approval, so it gets no tool that edits or commits — its
# prompt saying "read-only" is not the only thing keeping it so.
TOOLS=(
    "mcp__auto-home__note_getFlagged" "mcp__auto-home__chat_get" "mcp__auto-home__chat_post"
    "Read" "Grep" "Glob"
    "Bash(git status:*)" "Bash(git diff:*)" "Bash(git log:*)"
)
if [ "$APPLY_ALLOWED" = true ]; then
    TOOLS+=("Edit" "Write" "Bash(git add:*)" "Bash(git commit:*)")
fi

RUNTIME="RUNTIME: APPLY_ALLOWED=${APPLY_ALLOWED}. Current branch=${branch}. \
If APPLY_ALLOWED is false, do not edit code or git this run — defer applies per your rules."

log "=== run start (tier=${TIER}, model=${MODEL_LABEL}, apply_allowed=${APPLY_ALLOWED}, branch=${branch}) ==="

# --permission-mode default + an explicit allowlist: only these tools run; any
# other tool request is denied (safe no-op) since headless can't prompt.
# Capture output so we can detect/report a failed run (errexit off around it).
set +e
out="$(claude -p "$(cat "$REPO/scripts/notes-agent.prompt.md")

$RUNTIME" \
    --mcp-config "$REPO/.mcp.json" \
    --strict-mcp-config \
    --model "$MODEL_ID" \
    --permission-mode default \
    --allowedTools "${TOOLS[@]}" \
    --append-system-prompt "You are an unattended agent woken by a chat post. Make code changes ONLY when a user message approves AND APPLY_ALLOWED is true. Commit each applied note as its own atomic commit on main; stage ONLY the files you changed (never 'git add -A'/'git add .'). Never git push. Never run non-git shell commands. Reply via chat_post; keep messages concise." \
    2>&1)"
rc=$?
set -e
printf '%s\n' "$out" >> "$LOG"

# If the run failed (e.g. usage/rate limit), tell the user IN THE APP — the agent
# can't, since it's the thing that died. Posted as a 'system' chat message via a
# direct WS call; sender='system' so it does NOT wake the agent again.
if [ "$rc" -ne 0 ]; then
    log "claude exited non-zero ($rc)"
    if printf '%s' "$out" | grep -qiE "usage limit|rate limit|limit reached|quota|exceeded"; then
        msg="⚠️ Stopped — your Claude usage limit looks reached. Check /usage and re-run after it resets."
    else
        msg="⚠️ The AI run failed (exit ${rc}). $(printf '%s' "$out" | tail -n 1)"
    fi
    node --env-file="$REPO/.env" "$REPO/scripts/chat-post.mjs" "$msg" system \
        >> "$LOG" 2>&1 || log "could not post failure notice"
fi

# Safety net: never leave the repo parked on a non-main branch.
cur="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"
if [ "$cur" != "main" ] && [ "$cur" != "unknown" ]; then
    git switch main >> "$LOG" 2>&1 || log "warning: could not switch back to main (on $cur)"
fi

log "=== run end ==="
