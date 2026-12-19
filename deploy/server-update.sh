#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Larry Steere

# ============================================================================
# deploy/server-update.sh — install the latest release from the app, and go
# back to the release before by itself when the new one does not work
# ============================================================================
# The spec is design/Server_Update_Design.md; the § and D numbers below are its.
#
# Installed root-owned, beside a copy of _lib.sh, in /usr/local/lib/<slug>/update
# by deploy/_lib.sh (ensure_update_tool, which says where else and why), reached
# as /usr/local/sbin/<slug>-update, and run by two units:
#
#   <slug>-update.service           --run      started by the server (Update now)
#                                   --recover  its ExecStopPost, after every end
#   <slug>-update-recover.service   --recover --boot   at boot, before the server
#
# `sudo <slug>-update --recover` finishes an interrupted run by hand.
#
# ★★ THE BAR (§1). A run ends with the new release running and checked, or the
# old release running with its data exactly as it was when it stopped. The one
# exception, rollback_failed, changes nothing more and says how to finish by
# hand.
#
# ★★ THE ROLLBACK IS NEVER LEFT TO THE RELEASE BEING JUDGED (D4). --run copies
# this file and its _lib.sh into the state directory and carries on from that
# copy, which does the whole run and any rollback; the machine is put back by
# the OLD release's own converge_host. The new release's converge_host replaces
# the installed copy part-way through, which is why nothing after the copy
# reads it. --recover does one thing: hand an unfinished run to the copy that
# started it. ★ A CONTRACT (§15): every later release's --recover must keep
# doing exactly that, and nothing more.
#
# ★★ WRITE-AHEAD (D5). Each phase is recorded (state.env, synced) before it
# acts, so an interrupted run can always be finished from the phase it reached:
# by ExecStopPost after a kill, by the boot unit after a power cut (§9).
#
# ★ ROOT NEVER TOUCHES THE SERVER'S FILES ITSELF (D11). The snapshot, the
# restore, and every read of the request, the ready file and config.json run as
# the account that owns the data (as_owner), with a timeout and a size cap: a
# link planted in the prefix must not become a root read or write.
# ★ NOTHING THE SERVER WRITES CHOOSES CODE (§11). The release is GitHub's latest
# from REPO below, never a version, tarball or repository the server names (and
# never config.update_check.repo). The request carries an id and protocol names.
#
# Test hooks, set ONLY in a root-owned drop-in
# (/etc/systemd/system/<slug>-update.service.d/*.conf), out of the server's reach:
#   STEADYFIRE_UPDATE_TARBALL=<file>  install this tarball, not GitHub's latest
#   STEADYFIRE_UPDATE_FAULT=<phase>   kill -9 the run as it enters <phase>: a
#                                     power cut that leaves the machine up
#   STEADYFIRE_UPDATE_FAULT=<phase>:reboot
#                                     reboot as it enters <phase>, nothing more
#                                     written to disk (sysrq b): the power cut
#   GITHUB_TOKEN                      as for update.sh
#
# In STATE_DIR (/var/lib/<slug>/update), all root's:
#   state.env         the run's record, sourced by this script (0600)
#   status.json       the same record for the server (0644, no secrets)
#   runner/           the copy doing the current run (0700)
#   release.tar.gz    the download, while a run needs it
#   last-failure.log  the journal of a version that was put back (0640)
# ============================================================================

REPO="lsteere/SteadyFire"

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
# shellcheck source=deploy/_lib.sh
. "$SCRIPT_DIR/_lib.sh"

set -uo pipefail

# ── Fixed ───────────────────────────────────────────────────────────────────
SVC="$SLUG-server.service"
UPDATE_UNIT="$SLUG-update.service"
STATE_DIR=$UPDATE_STATE_DIR
STATE_ENV="$STATE_DIR/state.env"
STATUS_JSON="$STATE_DIR/status.json"
RUNNER_DIR="$STATE_DIR/runner"
TARBALL_PATH="$STATE_DIR/release.tar.gz"
FAILURE_LOG_PATH="$STATE_DIR/last-failure.log"
NODE_SAVE="$NODE_HOME.before-update"

# The verdict (§7.2).
READY_DEADLINE_S=600      # to reach ready, from the start
SETTLE_S=120              # then the same process, up, this long
MAX_RESTARTS=2            # a server may restart itself; a crash loop does more
POLL_S=5

# The run's record: every variable here goes into state.env and status.json.
STATE_VARS=(RUN_ID STARTED_AT PHASE PHASE_AT PHASES_DONE FROM_VERSION FROM_DIR
            TO_VERSION TO_DIR OWNER DB_NAME EXPECT_PROTOCOLS STOP_EPOCH
            SNAP_COMPLETE NODE_SAVED FINISHED_AT OK CODE MESSAGE ROLLED_BACK
            RESTARTS_SEEN PROTOCOLS_MISSING FAIL_CODE FAIL_MESSAGE FAILURE_LOG)

# Set by main from the arguments, and by prepare_env.
MODE=""; BOOT=0; ARG_PREFIX=""; ARG_ID=""; ARG_PROTOCOLS=""
PREFIX=""; SNAP=""; READY=""; REQUEST=""
STEP_CODE="error"; RESUMING=0
REQ_ID=""; REQ_PROTOCOLS=""
VERIFY_CODE=""; VERIFY_MESSAGE=""

reset_state() {
    local v
    for v in "${STATE_VARS[@]}"; do printf -v "$v" '%s' ""; done
    SNAP_COMPLETE=0; NODE_SAVED=0; ROLLED_BACK=false; RESTARTS_SEEN=0
}
reset_state

# ============================================================================
# ERRORS — _lib.sh's fail() lands here too, so every refusal is recorded
# ============================================================================

# What a failure means depends on how far the run got: before the stop nothing
# has changed; after it, everything is put back.
abort() {
    local code=$1 message=$2
    # A step's output may be redirected where it was called; this ends the
    # run, so from here everything goes to the journal.
    exec 1>&2
    say "ERROR ($code): $message"
    case "$MODE" in
        entry)    refuse "$code" "$message" ;;
        dispatch) exit 1 ;;
    esac
    case "$PHASE" in
        checking|downloading|installing|checking_database)
            cleanup_prepared
            finish false "$code" "$message" failed ;;
        stopping|saving)
            resume_old "$code" "$message" ;;
        configuring|starting|verifying)
            rollback "$code" "$message" ;;
        rolling_back)
            rollback_failed "$message" ;;
    esac
    exit 0
}

fail() { abort "$STEP_CODE" "$*"; }

# The run never started (no request, another update running). Answered in
# status.json for the server, unless an unfinished run owns the record.
refuse() {
    local code=$1 message=$2 owner=$OWNER
    if load_state && run_unfinished; then
        say "An earlier update has not finished; not recording this refusal over it."
        exit 1
    fi
    reset_state
    # One request, one answer: the request goes, so nothing acts on it later.
    OWNER=$owner; RUN_ID=$REQ_ID; STARTED_AT=$(now_iso); FROM_VERSION=$(current_version 2>/dev/null || true)
    finish false "$code" "$message" failed
    exit 0
}

# ============================================================================
# THE RECORD — state.env (for this script) and status.json (for the server)
# ============================================================================

now_iso() { date -u +%Y-%m-%dT%H:%M:%SZ; }

json_str() {
    local s=$1
    s=${s//\\/\\\\}; s=${s//\"/\\\"}
    s=${s//$'\n'/\\n}; s=${s//$'\r'/\\r}; s=${s//$'\t'/\\t}
    s=$(printf '%s' "$s" | tr -d '\000-\037')
    printf '"%s"' "$s"
}
json_or_null() { if [ -n "$1" ]; then json_str "$1"; else printf 'null'; fi; }
json_bool()    { case "$1" in true|false) printf '%s' "$1" ;; *) printf 'null' ;; esac; }
json_list() {
    local item first=1
    printf '['
    for item in $1; do
        [ "$first" -eq 1 ] || printf ', '
        json_str "$item"; first=0
    done
    printf ']'
}

write_status_json() {
    local tmp
    tmp=$(mktemp "$STATE_DIR/.status.XXXXXX") || return 1
    {
        printf '{\n'
        printf '  "schema": 1,\n'
        printf '  "id": %s,\n'                "$(json_or_null "$RUN_ID")"
        printf '  "phase": %s,\n'             "$(json_or_null "$PHASE")"
        printf '  "phase_at": %s,\n'          "$(json_or_null "$PHASE_AT")"
        printf '  "phases_done": %s,\n'       "$(json_list "$PHASES_DONE")"
        printf '  "from_version": %s,\n'      "$(json_or_null "$FROM_VERSION")"
        printf '  "to_version": %s,\n'        "$(json_or_null "$TO_VERSION")"
        printf '  "from_release_dir": %s,\n'  "$(json_or_null "$FROM_DIR")"
        printf '  "started_at": %s,\n'        "$(json_or_null "$STARTED_AT")"
        printf '  "finished_at": %s,\n'       "$(json_or_null "$FINISHED_AT")"
        printf '  "ok": %s,\n'                "$(json_bool "$OK")"
        printf '  "code": %s,\n'              "$(json_or_null "$CODE")"
        printf '  "message": %s,\n'           "$(json_or_null "$MESSAGE")"
        printf '  "cause": %s,\n'             "$(json_or_null "$FAIL_CODE")"
        printf '  "cause_message": %s,\n'     "$(json_or_null "$FAIL_MESSAGE")"
        printf '  "rolled_back": %s,\n'       "$(json_bool "$ROLLED_BACK")"
        printf '  "restarts_seen": %s,\n'     "${RESTARTS_SEEN:-0}"
        printf '  "protocols_missing": %s,\n' "$(json_list "$PROTOCOLS_MISSING")"
        printf '  "failure_log": %s\n'        "$( [ -n "$FAILURE_LOG" ] && echo true || echo false )"
        printf '}\n'
    } > "$tmp" && chmod 0644 "$tmp" && sync "$tmp" && mv -f "$tmp" "$STATUS_JSON" \
        || { rm -f "$tmp"; return 1; }
}

# Written whole, synced, then renamed into place: a power cut leaves the old
# record or the new one, never half of one.
save_state() {
    local tmp v
    tmp=$(mktemp "$STATE_DIR/.state.XXXXXX") || return 1
    { for v in "${STATE_VARS[@]}"; do printf '%s=%q\n' "$v" "${!v}"; done; } > "$tmp" \
        && chmod 0600 "$tmp" && sync "$tmp" && mv -f "$tmp" "$STATE_ENV" \
        || { rm -f "$tmp"; return 1; }
    write_status_json || say "WARNING: could not write $STATUS_JSON."
    sync "$STATE_DIR" 2>/dev/null || true
}

# Sourced only when it is root's and nobody else can write it.
load_state() {
    reset_state
    [ -f "$STATE_ENV" ] || return 1
    [ "$(stat -c %u "$STATE_ENV")" = 0 ] || return 1
    (( (8#$(stat -c %a "$STATE_ENV") & 8#022) == 0 )) || return 1
    # shellcheck disable=SC1090
    . "$STATE_ENV"
}

run_unfinished() { [ -n "$PHASE" ] && [ -z "$FINISHED_AT" ]; }

phase() {
    [ -z "$PHASE" ] || PHASES_DONE="${PHASES_DONE:+$PHASES_DONE }$PHASE"
    PHASE=$1; PHASE_AT=$(now_iso)
    say "Phase: $PHASE"
    save_state || abort state_unwritable "Could not record the update's progress in $STATE_DIR."
    fault_point "$PHASE"
}

# final_phase: done | failed | rolled_back | rollback_failed
finish() {
    local ok=$1 code=$2 message=$3 final=$4
    [ -z "$PHASE" ] || [ "$PHASE" = "$final" ] || PHASES_DONE="${PHASES_DONE:+$PHASES_DONE }$PHASE"
    PHASE=$final; PHASE_AT=$(now_iso); FINISHED_AT=$PHASE_AT
    OK=$ok; CODE=$code; MESSAGE=$message
    [ -z "$OWNER" ] || as_owner rm -f -- "$REQUEST" 2>/dev/null || true
    save_state || say "WARNING: could not record how the update ended."
    say "Finished: $final ($code). $message"
}

fault_point() {
    [ "$MODE" = run ] || return 0
    case "${STEADYFIRE_UPDATE_FAULT:-}" in
        "$1")
            say "TEST: stopping in $1, as a power cut would."
            kill -9 $$ ;;
        "$1:reboot")
            say "TEST: rebooting in $1 without writing anything more, as a power cut would."
            echo b > /proc/sysrq-trigger ;;
    esac
}

# ============================================================================
# HELPERS
# ============================================================================

as_owner() { runuser -u "$OWNER" -- "$@"; }

unit_prop() { timeout 10 systemctl show "$SVC" -p "$1" --value 2>/dev/null; }

semver_ok()   { [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]]; }
token_ok()    { [[ $1 =~ ^[A-Za-z][A-Za-z0-9]{0,31}$ ]]; }
run_id_ok()   { [[ $1 =~ ^[A-Za-z0-9-]{1,64}$ ]]; }

# The server's own files, saved before the switch and put back by a rollback
# (D7), relative to the prefix.
snapshot_set() {
    printf '%s\n' "data/$DB_NAME" "data/$DB_NAME-wal" "data/$DB_NAME-shm" \
        config.json .env matter_data remote_access
}

# Only the trees this script makes may be removed by it.
remove_tree() {
    case "$1" in
        "$PREFIX"/releases/?*|"$STATE_DIR"/?*|"$NODE_SAVE"|"$NODE_HOME.rollback") rm -rf -- "$1" ;;
        *) say "WARNING: not removing $1 (not one of the update's own)."; return 1 ;;
    esac
}

# A function from a release's OWN _lib.sh — what that release says to do,
# as Verify.js's runLib runs it.
run_lib() {
    local dir=$1; shift
    bash -c 'set -e; . "$1"; PREFIX="$2"; shift 2; "$@"' run_lib "$dir/deploy/_lib.sh" "$PREFIX" "$@"
}

# Is $2 newer than $1, by shared/Version.js (never sort -V, update.sh's trap
# with pre-release suffixes). "newer" or "same": anything else is an error, so a
# broken comparison cannot read as "up to date".
compare_versions() {
    timeout 20 node --input-type=module -e '
        const { isNewerVersion } = await import(process.argv[1]);
        console.log(isNewerVersion(process.argv[2], process.argv[3]) ? "newer" : "same");
    ' "file://$FROM_DIR/shared/Version.js" "$1" "$2" 2>/dev/null
}

# Point `current` at a release: a new link beside it in releases/ (root's
# alone), renamed over the old one, so there is never a moment without one.
flip_current() {
    local tmp="$PREFIX/releases/.current-update"
    rm -f -- "$tmp"
    ln -s -- "$1" "$tmp" && mv -T -- "$tmp" "$PREFIX/current"
}

stop_server() {
    timeout 300 systemctl stop "$SVC" 2>/dev/null
    case "$(unit_prop ActiveState)" in inactive|failed) return 0 ;; esac
    return 1
}

start_server() {
    systemctl reset-failed "$SVC" 2>/dev/null || true
    timeout 60 systemctl --no-block start "$SVC"
}

# The ready file (host/ReadyFile.js), read as the owner. Sets R_VERSION, R_PID
# and R_ON (the protocols it says are connected).
read_ready() {
    local raw out
    R_VERSION=""; R_PID=""; R_ON=""
    raw=$(as_owner timeout 10 head -c 65536 -- "$READY" 2>/dev/null) || return 1
    out=$(printf '%s' "$raw" | timeout 10 node -e '
        let s = "";
        process.stdin.on("data", d => s += d).on("end", () => {
            let r; try { r = JSON.parse(s); } catch { process.exit(1); }
            const version = typeof r?.version === "string" && /^[0-9A-Za-z.+-]{1,64}$/.test(r.version) ? r.version : null;
            const pid = Number.isInteger(r?.pid) && r.pid > 0 ? r.pid : null;
            if (!version || !pid) process.exit(1);
            const on = Object.entries(r.protocols ?? {})
                .filter(([name, up]) => up === true && /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(name))
                .map(([name]) => name);
            console.log([version, pid, ...on].join(" "));
        });' 2>/dev/null) || return 1
    read -r R_VERSION R_PID R_ON <<< "$out"
    [[ $R_PID =~ ^[0-9]+$ ]]
}

# The expected protocols the ready file does not say are connected.
missing_protocols() {
    local want missing=""
    for want in $1; do
        case " $2 " in *" $want "*) ;; *) missing="${missing:+$missing }$want" ;; esac
    done
    printf '%s' "$missing"
}

# ============================================================================
# THE VERDICT (§7.2)
# ============================================================================
# Passes when, within READY_DEADLINE_S, the ready file names `version` and the
# unit's current MainPID, with every protocol in `expect` connected, and that
# same process is still up SETTLE_S later. Sets VERIFY_CODE / VERIFY_MESSAGE on
# a failure. With `record`, the run's record follows it (RESTARTS_SEEN,
# PROTOCOLS_MISSING): only for the version being installed, or the rollback's
# check of the old one would overwrite what made the new one fail.
verify() {
    local version=$1 expect=$2 record=${3:-}
    local start now state pid last_pid="" ok_pid="" ok_since=0 restarts=0 ready_seen=0 missing waiting_for="" down=0
    start=$(date +%s)
    [ -z "$record" ] || PROTOCOLS_MISSING=""
    while :; do
        now=$(date +%s)
        state=$(unit_prop ActiveState)
        pid=$(unit_prop MainPID)

        if [ "$state" = failed ]; then
            VERIFY_CODE=crash_loop; VERIFY_MESSAGE="Version $version stopped and could not be started again."
            return 1
        fi
        # Inactive is not "about to restart" (that reads activating): nothing
        # will start it now.
        if [ "$state" = inactive ]; then down=$((down + 1)); else down=0; fi
        if [ "$down" -ge 4 ]; then
            VERIFY_CODE=crash_loop; VERIFY_MESSAGE="Version $version stopped and was not started again."
            return 1
        fi
        if [[ $pid =~ ^[1-9][0-9]*$ ]]; then
            if [ -n "$last_pid" ] && [ "$pid" != "$last_pid" ]; then
                restarts=$((restarts + 1))
                [ -z "$record" ] || { RESTARTS_SEEN=$restarts; save_state; }
                say "Version $version restarted ($restarts)."
            fi
            last_pid=$pid
            if [ "$restarts" -gt "$MAX_RESTARTS" ]; then
                VERIFY_CODE=crash_loop; VERIFY_MESSAGE="Version $version kept restarting."
                return 1
            fi
        fi

        # Started, and waiting out the settle: the same process, still up.
        if [ -n "$ok_pid" ]; then
            if [ "$pid" = "$ok_pid" ] && [ "$state" = active ]; then
                [ $((now - ok_since)) -lt "$SETTLE_S" ] || return 0
            else
                say "Version $version stopped while it was being checked."
                ok_pid=""
            fi
        fi

        if [ -z "$ok_pid" ] && [ "$state" = active ] && [[ $pid =~ ^[1-9][0-9]*$ ]] \
           && read_ready && [ "$R_VERSION" = "$version" ] && [ "$R_PID" = "$pid" ]; then
            ready_seen=1
            missing=$(missing_protocols "$expect" "$R_ON")
            if [ "$missing" != "$waiting_for" ]; then
                waiting_for=$missing
                [ -z "$record" ] || { PROTOCOLS_MISSING=$missing; save_state; }
                [ -z "$missing" ] || say "Version $version has started; waiting for $missing to connect."
            fi
            if [ -z "$missing" ]; then
                ok_pid=$pid; ok_since=$now
                say "Version $version has started; checking that it stays up."
            fi
        fi

        if [ -z "$ok_pid" ] && [ $((now - start)) -ge "$READY_DEADLINE_S" ]; then
            if [ "$ready_seen" -eq 1 ] && [ -n "$waiting_for" ]; then
                VERIFY_CODE=protocol_missing
                VERIFY_MESSAGE="Version $version started, but $waiting_for did not connect."
            else
                VERIFY_CODE=not_ready
                VERIFY_MESSAGE="Version $version did not finish starting within $((READY_DEADLINE_S / 60)) minutes."
            fi
            return 1
        fi
        sleep "$POLL_S"
    done
}

# ============================================================================
# THE SNAPSHOT (§6.2) — as the owner, always
# ============================================================================

take_snapshot() {
    local rel present=()
    # The last update's snapshot goes here, mark first: a power cut part-way
    # through the delete must not leave a gutted copy still marked complete.
    as_owner rm -f -- "$SNAP/COMPLETE" 2>/dev/null && as_owner sync
    as_owner rm -rf -- "$SNAP" || return 1
    as_owner mkdir -m 0700 -- "$SNAP" "$SNAP/data" || return 1
    while read -r rel; do
        if as_owner test -e "$PREFIX/$rel" || as_owner test -L "$PREFIX/$rel"; then
            as_owner cp -a -- "$PREFIX/$rel" "$SNAP/$rel" || { say "Could not copy $rel."; return 1; }
            present+=("$rel")
        fi
    done < <(snapshot_set)
    printf '%s\n' "${present[@]}" | as_owner tee "$SNAP/MANIFEST" >/dev/null || return 1
    # For a person going back by hand (TROUBLESHOOTING.md): the version these
    # files are from. status.json cannot say: it is about the last run, and this
    # copy outlives a later run that stopped before making its own.
    printf '%s\n' "$FROM_VERSION" | as_owner tee "$SNAP/VERSION" >/dev/null || return 1
    as_owner sync || return 1
    as_owner touch "$SNAP/COMPLETE" && as_owner sync
}

# Each member of the set back as it was, and one that did not exist removed
# (a -wal the new version made). Safe to run again from any point: a member is
# moved aside, copied back, then the aside copy goes.
restore_snapshot() {
    local rel manifest
    as_owner test -f "$SNAP/COMPLETE" || { say "The snapshot is not complete."; return 1; }
    manifest=$(as_owner timeout 10 head -c 65536 -- "$SNAP/MANIFEST") || return 1
    while read -r rel; do
        as_owner rm -rf -- "$PREFIX/$rel.restoring" || return 1
        if printf '%s\n' "$manifest" | grep -qxF -- "$rel"; then
            if as_owner test -e "$PREFIX/$rel" || as_owner test -L "$PREFIX/$rel"; then
                as_owner mv -T -- "$PREFIX/$rel" "$PREFIX/$rel.restoring" || return 1
            fi
            as_owner cp -a -- "$SNAP/$rel" "$PREFIX/$rel" || { say "Could not put back $rel."; return 1; }
            as_owner rm -rf -- "$PREFIX/$rel.restoring"
        else
            as_owner rm -rf -- "$PREFIX/$rel" || return 1
        fi
    done < <(snapshot_set)
    as_owner sync
}

# Node.js as it was, when this machine runs our own copy and the new release
# moved its pin. Hard links: the new release's ensure_node swaps directories
# rather than rewriting files, so the links keep the old binaries.
save_node() {
    [ -d "$NODE_HOME" ] || return 0
    [ ! -e "$NODE_SAVE" ] || remove_tree "$NODE_SAVE" || return 1
    cp -al -- "$NODE_HOME" "$NODE_SAVE" || return 1
    NODE_SAVED=1
}

restore_node() {
    [ "$NODE_SAVED" = 1 ] && [ -d "$NODE_SAVE" ] || return 0
    if [ "$("$NODE_SAVE/bin/node" -v 2>/dev/null)" != "$("$NODE_HOME/bin/node" -v 2>/dev/null)" ]; then
        remove_tree "$NODE_HOME.rollback"
        [ ! -e "$NODE_HOME" ] || mv -T -- "$NODE_HOME" "$NODE_HOME.rollback" || return 1
        mv -T -- "$NODE_SAVE" "$NODE_HOME" || return 1
        remove_tree "$NODE_HOME.rollback"
        say "Node.js is back to $("$NODE_HOME/bin/node" -v 2>/dev/null)."
    else
        remove_tree "$NODE_SAVE"
    fi
}

# ============================================================================
# ENDINGS
# ============================================================================

# Undo what preparing made. The running release is never touched.
cleanup_prepared() {
    if [ -n "$TO_DIR" ] && [ "$(readlink -f -- "$TO_DIR")" != "$(readlink -f -- "$PREFIX/current")" ]; then
        [ ! -e "$TO_DIR" ] || remove_tree "$TO_DIR"
        [ ! -e "$TO_DIR.replacing" ] || remove_tree "$TO_DIR.replacing"
    fi
    rm -f -- "$TARBALL_PATH"
    [ ! -e "$STATE_DIR/tmp" ] || remove_tree "$STATE_DIR/tmp"
}

# Stopped, but nothing new has touched the data or the machine: start the
# release that was running.
resume_old() {
    local code=$1 message=$2
    if [ "$RESUMING" -eq 1 ]; then finish false "$code" "$message" failed; exit 0; fi
    RESUMING=1
    # Only a snapshot without its COMPLETE mark goes: this run's, cut short
    # (take_snapshot drops the mark before anything else). One still marked is
    # whole — the last update's, the way back D16 keeps until a run makes its
    # own, or this run's own, finished just before the stop.
    as_owner test -f "$SNAP/COMPLETE" || as_owner rm -rf -- "$SNAP" 2>/dev/null || true
    [ ! -e "$NODE_SAVE" ] || remove_tree "$NODE_SAVE"
    cleanup_prepared
    # At boot the server's own start is already queued behind this.
    [ "$BOOT" -eq 1 ] || start_server || say "WARNING: could not start $SVC."
    finish false "$code" "$message" failed
}

# §8. Run from the top every time; every step can be run again.
rollback() {
    local code=$1 message=$2
    if [ "$PHASE" != rolling_back ]; then
        FAIL_CODE=$code; FAIL_MESSAGE=$message
        phase rolling_back
    fi
    STEP_CODE=rollback_failed

    capture_failure_log

    # ⚠ Not at boot: a stop there would cancel the start the boot has queued.
    if [ "$BOOT" -ne 1 ]; then
        stop_server || say "WARNING: $SVC did not stop cleanly."
        systemctl reset-failed "$SVC" 2>/dev/null || true
    fi

    # Every step that can be done is done, so what is left by hand is short; only
    # the start waits on all of them. Old code on the new version's data is
    # never started.
    local lost=""
    flip_current "$FROM_DIR" || lost="Could not point $PREFIX/current back at $FROM_DIR."
    if [ "$SNAP_COMPLETE" != 1 ]; then
        lost="${lost:+$lost }There is no complete copy of the server's files to put back."
    elif ! restore_snapshot; then
        lost="${lost:+$lost }Could not put the server's files back from $SNAP."
    fi

    restore_node || say "WARNING: could not put Node.js back; the old release's own steps will try."

    run_lib "$FROM_DIR" converge_host "$FROM_DIR" \
        || say "WARNING: the old release could not bring this machine fully back into line."

    as_owner rm -f -- "$READY" 2>/dev/null || true
    [ -z "$lost" ] || rollback_failed "$lost"

    if [ "$BOOT" -ne 1 ]; then
        start_server || say "WARNING: could not start $SVC."
        if ! verify "$FROM_VERSION" ""; then
            say "Version $FROM_VERSION did not come back ($VERIFY_CODE); one more try."
            stop_server; start_server
            verify "$FROM_VERSION" "" \
                || rollback_failed "$VERIFY_MESSAGE" \
                       "Its files are back as they were before the update; why it does not start is in its log (journalctl -u $SVC)."
        fi
    fi

    if [ -n "$TO_DIR" ] && [ "$(readlink -f -- "$TO_DIR")" != "$(readlink -f -- "$PREFIX/current")" ]; then
        [ ! -e "$TO_DIR" ] || remove_tree "$TO_DIR"
    fi
    rm -f -- "$TARBALL_PATH"
    [ ! -e "$STATE_DIR/tmp" ] || remove_tree "$STATE_DIR/tmp"
    ROLLED_BACK=true
    finish false "$FAIL_CODE" "$FAIL_MESSAGE The server went back to $FROM_VERSION." rolled_back
    exit 0
}

# Nothing more is changed, and the server is not started. `steps` is what is
# left to do by hand; by default all of it, each step safe to repeat.
rollback_failed() {
    local why=$1
    # The hand version of restore_snapshot: a member MANIFEST does not list is
    # DELETED — above all a -wal the failed version made, which SQLite would
    # otherwise replay into the database put back.
    local steps=${2:-"To finish by hand: sudo systemctl stop $SVC; sudo ln -sfn $FROM_DIR $PREFIX/current; then as $OWNER, for each of data/$DB_NAME, data/$DB_NAME-wal, data/$DB_NAME-shm, config.json, .env, matter_data and remote_access in $PREFIX: replace it with its copy from $SNAP if $SNAP/MANIFEST lists it, and delete it if MANIFEST does not; then sudo systemctl start $SVC."}
    say "The rollback did not finish: $why"
    # The copy may be the only good one now: kept until a person moves it,
    # however many updates are refused meanwhile (check_run).
    if as_owner test -d "$SNAP"; then
        printf '%s\n' "$RUN_ID" | as_owner tee "$SNAP/KEPT" >/dev/null \
            || say "WARNING: could not mark $SNAP as kept; move it somewhere else before the next update."
        steps="$steps Then move $SNAP somewhere else: no update runs while it is there."
    fi
    finish false rollback_failed "$why The server could not be put back on $FROM_VERSION by itself. $steps" rollback_failed
    exit 0
}

# The failed version's own words, before the database that held them is
# replaced: the server's journal and this run's, since the stop. Without the
# two lines PAM logs for every as_owner (70% of the 400 on tst's 10-minute
# failures), and cut after that filter so they cannot push the version's own
# lines out.
capture_failure_log() {
    local tmp
    [ -z "$FAILURE_LOG" ] && [ -n "$STOP_EPOCH" ] || return 0
    tmp=$(mktemp "$STATE_DIR/.log.XXXXXX") || return 0
    journalctl -u "$SVC" -u "$UPDATE_UNIT" --since "@$STOP_EPOCH" -o short-iso --no-pager 2>/dev/null \
        | grep -v ' runuser\[[0-9]*\]: pam_unix(runuser:session)' | tail -n 400 > "$tmp" || true
    chgrp "$(id -gn "$OWNER")" "$tmp" 2>/dev/null || true
    chmod 0640 "$tmp" && mv -f "$tmp" "$FAILURE_LOG_PATH" && FAILURE_LOG=$FAILURE_LOG_PATH
    save_state
}

finish_done() {
    prune_releases 3
    [ ! -e "$NODE_SAVE" ] || remove_tree "$NODE_SAVE"
    rm -f -- "$TARBALL_PATH"
    [ ! -e "$STATE_DIR/tmp" ] || remove_tree "$STATE_DIR/tmp"
    finish true ok "Updated from $FROM_VERSION to $TO_VERSION." done
}

# ============================================================================
# THE RUN (§6)
# ============================================================================

prepare_env() {
    umask 022
    export LC_ALL=C
    export HOME="${HOME:-/root}"
    export PATH=$UPDATE_TOOL_PATH
    # The server's account runs commands from here too, and cannot read /root.
    cd / || exit 1
    [ "$(id -u)" -eq 0 ] || { echo "Run as root, through its unit." >&2; exit 1; }
    install -d -m 0755 -o root -g root "$(dirname "$STATE_DIR")" "$STATE_DIR" || { echo "Cannot make $STATE_DIR." >&2; exit 1; }

    PREFIX=$(readlink -f -- "${ARG_PREFIX:-/opt/$SLUG}")
    SNAP="$PREFIX/update-snapshot"
    READY="$PREFIX/$SLUG-server.ready"
    REQUEST="$PREFIX/update-request.json"
}

# What the server asked for, read as its account and checked field by field.
read_request() {
    local raw out
    raw=$(as_owner timeout 10 head -c 65536 -- "$REQUEST" 2>/dev/null) \
        || abort no_request "There is no update request from the server."
    out=$(printf '%s' "$raw" | timeout 10 node -e '
        let s = "";
        process.stdin.on("data", d => s += d).on("end", () => {
            let r; try { r = JSON.parse(s); } catch { process.exit(1); }
            const id = typeof r?.id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(r.id) ? r.id : null;
            const ps = r?.expect_protocols;
            if (!id || !Array.isArray(ps) || ps.length > 8
                || !ps.every(p => typeof p === "string" && /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(p))) process.exit(1);
            console.log([id, ...ps].join(" "));
        });' 2>/dev/null) || abort no_request "The server's update request could not be read."
    read -r REQ_ID REQ_PROTOCOLS <<< "$out"
    run_id_ok "$REQ_ID" || abort no_request "The server's update request has no usable id."
}

# --run: take the lock, finish any earlier run, then hand over to a copy of
# this script that nothing will replace part-way through.
run_entry() {
    MODE=entry
    prepare_env
    [ -d "$PREFIX/releases" ] || abort not_ours "No $BRAND install at $PREFIX."
    OWNER=$(install_owner)
    id -u "$OWNER" >/dev/null 2>&1 || abort not_ours "Cannot tell which account runs the server at $PREFIX."
    read_request

    STEP_CODE=busy
    take_update_lock

    if load_state && run_unfinished; then
        say "An earlier update did not finish; finishing it first."
        bash "$SCRIPT_DIR/server-update.sh" --recover --prefix "$PREFIX"
        if load_state && run_unfinished; then
            say "The earlier update could not be finished. Run: sudo $UPDATE_TOOL_BIN --recover --prefix $PREFIX"
            exit 1
        fi
    fi

    rm -rf -- "$RUNNER_DIR"
    install -d -m 0700 "$RUNNER_DIR" \
        && install -m 0700 "$SCRIPT_DIR/server-update.sh" "$RUNNER_DIR/server-update.sh" \
        && install -m 0600 "$SCRIPT_DIR/_lib.sh" "$RUNNER_DIR/_lib.sh" \
        || abort runner_copy_failed "Could not keep a copy of the updater in $RUNNER_DIR."
    exec bash "$RUNNER_DIR/server-update.sh" --run-saved --prefix "$PREFIX" \
        --id "$REQ_ID" --protocols "$REQ_PROTOCOLS"
}

run_saved() {
    MODE=run
    prepare_env
    reset_state
    RUN_ID=$ARG_ID; EXPECT_PROTOCOLS=$ARG_PROTOCOLS; STARTED_AT=$(now_iso)
    OWNER=$(install_owner)

    phase checking
    check_run
    phase downloading
    download
    phase installing
    install_new
    phase checking_database
    check_database

    phase stopping
    STOP_EPOCH=$(date +%s)
    STEP_CODE=stop_failed
    stop_server || abort stop_failed "The server did not stop."

    phase saving
    save_everything

    phase configuring
    STEP_CODE=configure_failed
    run_lib "$TO_DIR" converge_host "$TO_DIR" \
        || abort configure_failed "Version $TO_VERSION could not set up this machine."

    phase starting
    STEP_CODE=start_failed
    as_owner rm -f -- "$READY" 2>/dev/null || true
    flip_current "$TO_DIR" || abort start_failed "Could not point $PREFIX/current at $TO_DIR."
    start_server || abort start_failed "Could not start $SVC."

    phase verifying
    if verify "$TO_VERSION" "$EXPECT_PROTOCOLS" record; then
        finish_done
    else
        rollback "$VERIFY_CODE" "$VERIFY_MESSAGE"
    fi
}

check_run() {
    local out db_type db_path bad rel unit bl
    local release_mb set_mb db_mb snap_mb need_mb free_mb tarball_mb=100 margin_mb=300 paths=()

    STEP_CODE=no_request
    run_id_ok "$RUN_ID" || abort no_request "The update request has no usable id."
    for rel in $EXPECT_PROTOCOLS; do token_ok "$rel" || abort no_request "The update request names a protocol this cannot read."; done

    STEP_CODE=not_ours
    [ -d "$PREFIX/releases" ] || abort not_ours "No $BRAND install at $PREFIX."
    id -u "$OWNER" >/dev/null 2>&1 || abort not_ours "Cannot tell which account runs the server at $PREFIX."
    FROM_DIR=$(readlink -f -- "$PREFIX/current")
    case "$FROM_DIR" in "$PREFIX"/releases/?*) ;; *) abort not_ours "$PREFIX/current does not point at a release." ;; esac
    [ "$(readlink -f -- "$(unit_prop WorkingDirectory)")" = "$FROM_DIR/server" ] \
        || abort not_ours "$SVC does not run the install at $PREFIX."
    FROM_VERSION=$(current_version)
    semver_ok "$FROM_VERSION" || abort not_ours "Cannot read the version installed at $FROM_DIR."
    save_state

    STEP_CODE=node_not_trusted
    _root_trusted "$(command -v node)" >/dev/null && _root_trusted "$(command -v npm)" >/dev/null \
        || abort node_not_trusted "Node.js is installed where an account other than root can change it, so the update must be run from a terminal."

    STEP_CODE=database_not_sqlite
    out=$(as_owner timeout 10 head -c 1048576 -- "$PREFIX/config.json" 2>/dev/null | timeout 10 node -e '
        let s = "";
        process.stdin.on("data", d => s += d).on("end", () => {
            let c; try { c = JSON.parse(s); } catch { process.exit(1); }
            // Server.js initializeDatabase: absent reads as SQLite, ./data/auto.db.
            console.log(String(c?.db?.type || "sqlite").toLowerCase() + "\t" + String(c?.db?.path || "./data/auto.db"));
        });' 2>/dev/null) || abort database_not_sqlite "Could not read $PREFIX/config.json."
    IFS=$'\t' read -r db_type db_path <<< "$out"
    case "$db_type" in sqlite*) ;; *) abort database_not_sqlite "This server's database is not SQLite, so the update must be run from a terminal." ;; esac
    # Relative to the server's working directory, as at boot.
    case "$db_path" in /*) ;; *) db_path="$FROM_DIR/server/$db_path" ;; esac
    [ "$(readlink -f -- "$(dirname -- "$db_path")")" = "$PREFIX/data" ] && [[ $(basename -- "$db_path") =~ ^[A-Za-z0-9._-]+$ ]] \
        || abort database_not_sqlite "This server's database is not in $PREFIX/data, so the update must be run from a terminal."
    DB_NAME=$(basename -- "$db_path")
    save_state

    STEP_CODE=job_running
    for unit in "$SLUG-os-update.service" "$SLUG-otbr-install.service"; do
        case "$(timeout 10 systemctl show "$unit" -p ActiveState --value 2>/dev/null)" in
            active|activating|deactivating|reloading) abort job_running "$unit is running. Try again when it finishes." ;;
        esac
    done
    bl="/run/$SLUG-backup/lock"
    if [ -e "$bl" ] && ! flock -n "$bl" true 2>/dev/null; then
        abort job_running "A backup is running. Try again when it finishes."
    fi

    STEP_CODE=file_not_owned
    while read -r rel; do
        [ -e "$PREFIX/$rel" ] || continue
        bad=$(find "$PREFIX/$rel" ! -user "$OWNER" -print -quit 2>/dev/null)
        [ -z "$bad" ] || abort file_not_owned "$bad belongs to another account, so it cannot be saved before the update. Give it back with: sudo chown -R $OWNER $PREFIX/$rel"
    done < <(snapshot_set)

    # A rollback that could not finish leaves its snapshot as the only good
    # copy, marked KEPT inside it (rollback_failed). The mark, not the last
    # run's ending, is what refuses: a refusal for this or any other reason
    # becomes the last run, and the attempt after it would delete the copy.
    STEP_CODE=snapshot_kept
    if as_owner test -e "$SNAP/KEPT"; then
        abort snapshot_kept "The last update could not put the server back, and its copy of the server's files is still in $SNAP. Move it somewhere else to update again."
    fi

    # Clear what the last run left: its download and its failure log. Not its
    # snapshot: that is the way back from the last update (D16), replaced only
    # when this run makes its own (take_snapshot), so a run that stops before
    # then — refused at the download, the database check, the disk — leaves it.
    rm -f -- "$TARBALL_PATH" "$FAILURE_LOG_PATH"
    [ ! -e "$STATE_DIR/tmp" ] || remove_tree "$STATE_DIR/tmp"

    STEP_CODE=github_unreachable
    if [ -n "${STEADYFIRE_UPDATE_TARBALL:-}" ]; then
        say "TEST: installing $STEADYFIRE_UPDATE_TARBALL instead of GitHub's latest."
        TAG=""; URL=""; DIGEST=""
    else
        github_latest_release
        TO_VERSION=${TAG#v}
        semver_ok "$TO_VERSION" || abort github_unreachable "GitHub named a release this cannot read ($TAG)."
        case "$(compare_versions "$FROM_VERSION" "$TO_VERSION")" in
            newer) ;;
            same)  TO_VERSION=""; cleanup_prepared
                   finish true up_to_date "Already up to date ($FROM_VERSION)." done; exit 0 ;;
            *)     abort version_check_failed "Could not compare $FROM_VERSION with $TO_VERSION." ;;
        esac
        save_state
    fi

    STEP_CODE=no_space
    for rel in "data/$DB_NAME" "data/$DB_NAME-wal" "data/$DB_NAME-shm" config.json .env matter_data remote_access; do
        [ -e "$PREFIX/$rel" ] && paths+=("$PREFIX/$rel")
    done
    release_mb=$(du -sm -- "$FROM_DIR" 2>/dev/null | awk '{print $1}')
    set_mb=0
    [ "${#paths[@]}" -eq 0 ] || set_mb=$(du -smc -- "${paths[@]}" 2>/dev/null | awk 'END {print $1}')
    db_mb=$(du -sm -- "$PREFIX/data/$DB_NAME" 2>/dev/null | awk '{print $1}')
    # The last update's snapshot is deleted before this one is written, so
    # its space is this run's to use.
    snap_mb=0
    [ ! -d "$SNAP" ] || snap_mb=$(du -sm -- "$SNAP" 2>/dev/null | awk '{print $1}')
    need_mb=$(( ${release_mb:-0} + ${set_mb:-0} + ${db_mb:-0} + margin_mb - ${snap_mb:-0} ))
    if [ "$(stat -c %d "$PREFIX")" = "$(stat -c %d "$STATE_DIR")" ]; then
        need_mb=$(( need_mb + tarball_mb ))
    else
        free_mb=$(df -Pm "$STATE_DIR" | awk 'NR==2 {print $4}')
        [ "${free_mb:-0}" -ge "$tarball_mb" ] \
            || abort no_space "The update needs ${tarball_mb} MB free on $(df -P "$STATE_DIR" | awk 'NR==2 {print $6}'), and there are ${free_mb:-0} MB."
    fi
    free_mb=$(df -Pm "$PREFIX" | awk 'NR==2 {print $4}')
    [ "${free_mb:-0}" -ge "$need_mb" ] \
        || abort no_space "The update needs about ${need_mb} MB free, and there are ${free_mb:-0} MB. $((need_mb - ${free_mb:-0})) MB more is needed."
}

download() {
    local pkg
    STEP_CODE=download_failed
    if [ -n "${STEADYFIRE_UPDATE_TARBALL:-}" ]; then
        install -m 0600 -- "$STEADYFIRE_UPDATE_TARBALL" "$TARBALL_PATH" \
            || abort download_failed "Could not copy $STEADYFIRE_UPDATE_TARBALL."
    else
        rm -f -- "$TARBALL_PATH"
        ( umask 077; download_release_asset "$URL" "$TARBALL_PATH" ) \
            || abort download_failed "Could not download $TAG from GitHub."
        STEP_CODE=download_corrupt
        check_release_digest "$TARBALL_PATH"
    fi

    STEP_CODE=download_corrupt
    tar -tzf "$TARBALL_PATH" >/dev/null 2>&1 || abort download_corrupt "The download is damaged."

    # Its version, before anything is unpacked, so the directory it makes is
    # recorded before it exists.
    pkg=$(tar -xzOf "$TARBALL_PATH" ./server/package.json 2>/dev/null || tar -xzOf "$TARBALL_PATH" server/package.json 2>/dev/null)
    pkg=$(printf '%s' "$pkg" | timeout 10 node -e '
        let s = "";
        process.stdin.on("data", d => s += d).on("end", () => {
            try { console.log(JSON.parse(s).version ?? ""); } catch { process.exit(1); }
        });' 2>/dev/null)
    semver_ok "$pkg" || abort download_corrupt "The download is not a $BRAND release."
    if [ -n "$TO_VERSION" ] && [ "$pkg" != "$TO_VERSION" ]; then
        abort download_corrupt "GitHub's release $TAG holds version $pkg."
    fi
    TO_VERSION=$pkg
    case "$(compare_versions "$FROM_VERSION" "$TO_VERSION")" in
        newer) ;;
        same)  TO_VERSION=""; cleanup_prepared
               finish true up_to_date "Already up to date ($FROM_VERSION)." done; exit 0 ;;
        *)     abort version_check_failed "Could not compare $FROM_VERSION with $TO_VERSION." ;;
    esac
    TO_DIR="$PREFIX/releases/$TO_VERSION"
    save_state
}

install_new() {
    local version
    STEP_CODE=install_failed
    export TMPDIR="$STATE_DIR/tmp"
    install -d -m 0700 "$TMPDIR" || abort install_failed "Could not make $TMPDIR."
    unpack_release "$TARBALL_PATH" >/dev/null \
        || abort install_failed "Could not unpack version $TO_VERSION."
    version=$(node -p 'require(process.argv[1]).version' "$TO_DIR/server/package.json" 2>/dev/null)
    [ "$version" = "$TO_VERSION" ] || abort install_failed "Unpacked version $version, expected $TO_VERSION."

    run_lib "$TO_DIR" wire_release "$TO_DIR" \
        || abort install_failed "Could not install version $TO_VERSION's dependencies."
    # As update.sh: made by wire_release as root; the server keeps its sounds there.
    chown -h "$OWNER":"$(id -gn "$OWNER")" "$PREFIX/sounds" 2>/dev/null || true
}

check_database() {
    local out rc
    STEP_CODE=database_refused
    # The new release's own rule, which never takes a stepping stone with
    # --check-only (D10). As the owner, whose files it reads.
    out=$(cd / && as_owner timeout 300 node --no-warnings "$TO_DIR/deploy/SchemaCheck.js" --check-only 2>&1)
    rc=$?
    [ -z "$out" ] || printf '%s\n' "$out"
    case "$rc" in
        0) ;;
        2) abort stepping_stone_needed "$(printf '%s\n' "$out" | tail -n1 | sed 's/^\[SchemaCheck\] //') Update from a terminal." ;;
        *) abort database_refused "$(printf '%s\n' "$out" | tail -n1 | sed 's/^\[SchemaCheck\] //')" ;;
    esac
}

save_everything() {
    STEP_CODE=snapshot_failed
    case "$(unit_prop ActiveState)" in inactive|failed) ;; *) abort snapshot_failed "The server was running when it should have stopped." ;; esac
    take_snapshot || abort snapshot_failed "Could not save the server's files in $SNAP."
    case "$(unit_prop ActiveState)" in inactive|failed) ;; *) abort snapshot_failed "The server was started while its files were being saved." ;; esac
    save_node || abort snapshot_failed "Could not keep a copy of Node.js."
    SNAP_COMPLETE=1
    save_state || abort snapshot_failed "Could not record that the server's files were saved."
}

# ============================================================================
# RECOVERY (§9)
# ============================================================================

# --recover: if a run is unfinished, hand it to the copy that started it.
recover_entry() {
    MODE=dispatch
    prepare_env
    load_state || exit 0
    run_unfinished || exit 0
    # Killed by a shutdown: nothing started now would be let finish, and the
    # boot unit takes the run up before the server starts again.
    if [ "$BOOT" -ne 1 ] && [ "$(systemctl is-system-running 2>/dev/null)" = stopping ]; then
        say "The machine is shutting down; the update stopped in phase $PHASE is finished when it starts again."
        exit 0
    fi
    STEP_CODE=busy
    take_update_lock
    [ -f "$RUNNER_DIR/server-update.sh" ] \
        || { say "An update stopped in phase $PHASE, and the copy of the updater that ran it is missing."; exit 1; }
    if [ "$BOOT" -eq 1 ]; then
        exec bash "$RUNNER_DIR/server-update.sh" --recover-saved --boot --prefix "$PREFIX"
    fi
    exec bash "$RUNNER_DIR/server-update.sh" --recover-saved --prefix "$PREFIX"
}

recover_saved() {
    MODE=recover
    prepare_env
    load_state || exit 0
    run_unfinished || exit 0
    say "Finishing an update that stopped in phase $PHASE$([ "$BOOT" -eq 1 ] && echo ' (at boot)')."
    case "$PHASE" in
        checking|downloading|installing|checking_database)
            cleanup_prepared
            finish false interrupted "The update was interrupted before anything changed. The server is still on ${FROM_VERSION:-the version it was on}." failed ;;
        stopping|saving)
            resume_old interrupted "The update was interrupted before anything changed. The server is still on $FROM_VERSION." ;;
        configuring|starting|verifying)
            rollback interrupted "The update was interrupted." ;;
        rolling_back)
            rollback "$FAIL_CODE" "$FAIL_MESSAGE" ;;
        *)
            say "Unknown phase '$PHASE'; leaving it as it is."; exit 1 ;;
    esac
}

# ============================================================================

usage() {
    echo "Usage: $UPDATE_TOOL_BIN --run [--prefix DIR]       (started by the server)" >&2
    echo "       $UPDATE_TOOL_BIN --recover [--prefix DIR]   (finish an interrupted update)" >&2
    echo "       DIR defaults to /opt/$SLUG." >&2
}

main() {
    local mode=""
    while [ $# -gt 0 ]; do
        case "$1" in
            --run|--recover|--run-saved|--recover-saved) mode=$1; shift ;;
            --boot) BOOT=1; shift ;;
            --prefix|--id|--protocols)
                [ $# -ge 2 ] || { echo "$1 needs a value." >&2; exit 2; }
                case "$1" in
                    --prefix)    ARG_PREFIX=$2 ;;
                    --id)        ARG_ID=$2 ;;
                    --protocols) ARG_PROTOCOLS=$2 ;;
                esac
                shift 2 ;;
            *) echo "Unknown option: $1" >&2; usage; exit 2 ;;
        esac
    done
    case "$mode" in
        --run)           run_entry ;;
        --recover)       recover_entry ;;
        --run-saved)     run_saved ;;
        --recover-saved) recover_saved ;;
        *)               usage; exit 2 ;;
    esac
}

# Last line, so bash has read the whole file before any of it runs.
main "$@"; exit $?
