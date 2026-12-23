#!/usr/bin/env bash
# Claude Code status line. Reads JSON on stdin and prints a single line:
#   [<vim>] [[q:<queued> ][w<seat>] | ]t:<tokens> (<ctx%>) | [login <left>] [!mem:<rss>] [!]<5h|left>:<rem%> [!]<w|left>:<rem%>[ [!]<m>:<rem%>[·<age>] | fs:<share%>] | <model>[ th:<state>] | <dir>[ <branch>][ #<pr>]
# q:<queued> is how many messages wait in this session's queue, when any do.
# login <left> counts down the last seven days of this config dir's claude.ai login,
# which ends on a fixed date (login-expiry.sh): days, then hours on the last day, red
# in the last two, and "login expired" once past; a dim "login ?" when the date could
# not be read (an older Claude Code, no claude on PATH). /login in the session renews it.
# th:<state> is the effort level when thinking is on, "on" when thinking is on but the
# model has no effort parameter, or "off" when thinking is disabled.
# !mem: appears only above MEM_WARN_KB — see below.
# <m>:<rem%> and fs:<share%> are off by default: `touch ~/.config/claude-model-limits`
# (usage-pace.sh) shows them. Off, neither the reading nor the tally below runs.
# <m>:<rem%> is what is left of a model's own weekly limit (the strongest model's, on a
# Max plan), labelled by the model's initial, as f:16%: a separate meter on the
# provider's side, per account, that Claude Code does not hand the status line, so it
# comes from model-usage.sh's saved reading, read behind the render (below).
# fs:<share%> stands in when there is no recent reading: the strong tier's share of this
# seat's usage since the weekly window began (desk's strong_share), by API list-price
# cost from this machine's transcripts (claude-usage-tally --strong-share --since), from
# a cache and shown only once one exists for the current window (the last seven days
# when no reset time is sent). It is a share of use, not what is left, and understates
# the tier's draw on the limits. No figure when w: is not known.
# The 5h: and w: labels are the time left to their reset when Claude Code sends it: 3h (or
# 40m under an hour) and 4d (or 7h under a day), in calendar time on every seat; without a
# reset time they stay 5h and w. The desk's seats line says the day and hour of the week's
# reset instead. The week's elapsed share is counted in the seat's basis from
# usage-pace.sh: working hours on a work seat, calendar time on any other, unless
# configured. Both are marked, as !3h: and !4d:, when the window is ahead of pace by the
# rule in the same file (more than 10% more used than its elapsed share).
# On a work seat, w1 or w2 leads the line after q:; fs: then counts that seat's transcripts only.
# Segments are omitted when their source fields are absent.

input=$(cat)
# Optional hook point: a machine-local command (CLAUDE_STATUSLINE_SAVE_CMD) that
# receives the same JSON, e.g. to keep the usage figures for another tool. Detached
# and silent, so it can neither delay nor change the line, and its failure is ignored.
if [ -n "${CLAUDE_STATUSLINE_SAVE_CMD:-}" ]; then
    (printf '%s' "$input" | sh -c "$CLAUDE_STATUSLINE_SAVE_CMD") >/dev/null 2>&1 &
fi
# This script's own directory, through the ~/.claude symlink, for its helpers.
here=$(dirname "$(realpath "$0" 2>/dev/null || echo "$0")")
# shellcheck source=usage-pace.sh
. "$here/usage-pace.sh"

# STATUSLINE_NOW fixes the clock for tests.
now=${STATUSLINE_NOW:-${EPOCHSECONDS:-$(date +%s)}}

tot=$(jq -r '(.context_window.total_input_tokens + .context_window.total_output_tokens) // 0' <<<"$input")
if [ "$tot" -ge 1000 ]; then
    tok=$(awk -v n="$tot" 'BEGIN{printf "%.1fk", n/1000}')
else
    tok="$tot"
fi

used=$(jq -r '.context_window.used_percentage // empty' <<<"$input")
five_rem=$(jq -r 'if .rate_limits.five_hour.used_percentage != null then (100 - .rate_limits.five_hour.used_percentage | round | tostring) else empty end' <<<"$input")
week_rem=$(jq -r 'if .rate_limits.seven_day.used_percentage != null then (100 - .rate_limits.seven_day.used_percentage | round | tostring) else empty end' <<<"$input")

cwd=$(jq -r '.cwd // "."' <<<"$input")
branch=$(git -C "$cwd" branch --show-current 2>/dev/null || true)
dir=${cwd/#$HOME/\~}

# Strip optional "Claude " prefix, lowercase family, keep family + version (e.g. "opus 4.7").
model=$(jq -r '.model.display_name // empty' <<<"$input" | sed -E 's/^Claude //' | awk 'NF>0 {n = tolower($1); if (NF >= 2) n = n " " $2; print n}')

effort=$(jq -r '.effort.level // empty' <<<"$input")
thinking=$(jq -r 'if has("thinking") then .thinking.enabled else empty end' <<<"$input")
# .vim is present only when vim mode is enabled. First letter of mode (N/I/V) — VISUAL and VISUAL LINE both collapse to V.
vim_mode=$(jq -r '.vim.mode // empty' <<<"$input")

left="t:${tok}"
[ -n "$used" ] && left="$left ($(printf '%.0f' "$used")%)"

# Messages waiting in this session's queue (claude/desk-queue): they are
# handed over when its next turn starts.
sid=$(jq -r '.session_id // empty' <<<"$input")
if [ -n "$sid" ]; then
    queued=0
    for f in "${DESK_QUEUE_DIR:-$HOME/.local/state/claude/session-queue}/$sid"/*.json; do
        [ -f "$f" ] && queued=$((queued + 1))
    done
fi
# Which work seat this session is on (w1 for ~/.claude-work, wN for ~/.claude-work-N),
# so two subscriptions side by side can be told apart. Nothing for any other config dir.
seat=""
case "${CLAUDE_CONFIG_DIR%/}" in
    */.claude-work) seat="w1" ;;
    */.claude-work-[0-9]*) seat="w${CLAUDE_CONFIG_DIR##*-}" ;;
esac
# The queue count and the seat lead the line, as one segment.
lead=""
[ "${queued:-0}" -gt 0 ] && lead="q:$queued"
[ -n "$seat" ] && lead="${lead:+$lead }$seat"
[ -n "$lead" ] && left="$lead | $left"
[ -n "$vim_mode" ] && left="[${vim_mode:0:1}] $left"

# Resident memory of the Claude Code process this status line was spawned from.
# Long sessions (many agents, forks especially) have grown past 7 GB on a 13 GiB
# box and been OOM-killed mid-run; this is the cue to /clear or start fresh.
# Takes the largest RSS among our ancestors rather than matching a process name:
# the native binary's comm is its version string ("2.1.232"), which would silently
# stop matching on upgrade — and a warning that fails quietly is worse than none.
# Only shells and Claude itself are above us, so the max is unambiguous.
MEM_WARN_KB=3145728 # 3 GiB — well clear of normal use (<2 GB), well under the 6 GiB cgroup cap
mem=""
mem_pid=$$
mem_max=0
for _ in 1 2 3 4 5 6; do
    [ -r "/proc/$mem_pid/status" ] || break
    mem_rss=0
    mem_next=""
    while read -r mem_k mem_v _; do
        case "$mem_k" in
            VmRSS:) mem_rss=$mem_v ;;
            PPid:) mem_next=$mem_v ;;
        esac
    done <"/proc/$mem_pid/status"
    [ "$mem_rss" -gt "$mem_max" ] && mem_max=$mem_rss
    [ -n "$mem_next" ] && [ "$mem_next" != "0" ] && [ "$mem_next" != "1" ] || break
    mem_pid=$mem_next
done
[ "$mem_max" -ge "$MEM_WARN_KB" ] && mem=$(awk -v k="$mem_max" 'BEGIN{printf "!mem:%.1fG", k/1048576}')

# Open PR for the checked-out branch, as "#1234". Asking GitHub is a network
# round trip and this line re-renders several times a second, so a render never
# waits on one: it prints whatever the cache holds and, once that is PR_TTL old,
# hands the refresh to a detached process whose result lands in time for a later
# render. Cache lines are "<epoch> [number]" — an empty number is a cached "no
# open PR", which is what stops a branch without one being asked about forever.
# The gh account comes from the GH_CONFIG_DIR the `claude` wrapper exports; an
# unauthenticated or ambiguous repo just reads as no PR.
PR_TTL=120
pr=""
# No local origin/<branch> means nothing was pushed, so there is no PR to find,
# and the default branch is not where PRs come from. Both checks are local and
# free, which is the point of doing them before spending a network call.
pr_git_dir=$(git -C "$cwd" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
pr_default=$(git -C "$cwd" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null)
if [ -n "$branch" ] && [ -n "$pr_git_dir" ] && [ "origin/$branch" != "$pr_default" ] &&
    git -C "$cwd" rev-parse --verify --quiet "refs/remotes/origin/$branch" >/dev/null &&
    command -v gh >/dev/null 2>&1; then
    # Keyed on the common git dir, so every worktree of a repo shares one cache.
    pr_dir="${XDG_CACHE_HOME:-$HOME/.cache}/claude-statusline"
    pr_cache="$pr_dir/pr-$(printf '%s#%s' "$pr_git_dir" "$branch" | tr -c 'A-Za-z0-9._-' '_')"
    pr_at=0
    [ -r "$pr_cache" ] && read -r pr_at pr <"$pr_cache"
    case $pr_at in '' | *[!0-9]*) pr_at=0 ;; esac
    case $pr in *[!0-9]*) pr="" ;; esac
    if [ $((now - pr_at)) -ge "$PR_TTL" ]; then
        # Stamp the cache before forking, so renders landing while gh is in
        # flight see a fresh entry instead of each forking a query of its own.
        mkdir -p "$pr_dir"
        printf '%s %s\n' "$now" "$pr" >"$pr_cache"
        (
            cd "$cwd" || exit
            pr_new=$(gh pr list --head "$branch" --state open --json number --jq '.[0].number // empty' 2>/dev/null)
            printf '%s %s\n' "${EPOCHSECONDS:-$(date +%s)}" "$pr_new" >"$pr_cache.$$"
            mv -f "$pr_cache.$$" "$pr_cache"
        ) </dev/null >/dev/null 2>&1 &
    fi
    [ -n "$pr" ] && pr="#$pr"
fi

# Strong-tier share of the seat's usage since the current weekly window began (the
# last seven days when its reset time is not known), from claude-usage-tally. That
# takes around 30 s, so a render never runs it: it prints from the cached share and,
# once the cache is STRONG_TTL old or was made for another window, starts one
# detached refresh (the lock directory keeps it to one at a time; one older than
# STRONG_LOCK_STALE is a crashed refresh's).
# Cache line: "<epoch> <percent|-> <window start>", the start being epoch seconds, or 0
# for the trailing seven days. A failed refresh keeps the old percent (when it was for
# this window) with a new epoch, so a broken tally is retried hourly rather than on
# every render. A share cached for an earlier window is not shown: the week reset.
STRONG_TTL=3600
STRONG_LOCK_STALE=900
week_start=$(jq -r 'if (.rate_limits.seven_day.resets_at | type) == "number" then (.rate_limits.seven_day.resets_at - 604800 | floor | tostring) else "0" end' <<<"$input")
case $week_start in '' | *[!0-9]*) week_start=0 ;; esac
week_used=$(jq -r '.rate_limits.seven_day.used_percentage // empty' <<<"$input")
strong_dir="${XDG_STATE_HOME:-$HOME/.local/state}/claude"
# Per config dir, since each seat has a limit of its own: the tally reads that dir's
# transcripts alone, and its cache and lock carry the dir's name.
strong_key="strong-share"
strong_roots=()
if [ -n "${CLAUDE_CONFIG_DIR:-}" ]; then
    strong_key="strong-share-$(basename "${CLAUDE_CONFIG_DIR%/}")"
    strong_roots=(--root "${CLAUDE_CONFIG_DIR%/}/projects")
fi
strong_cache="$strong_dir/$strong_key"
strong_at=0
strong=""
strong_since=0
[ -r "$strong_cache" ] && read -r strong_at strong strong_since <"$strong_cache"
case $strong_at in '' | *[!0-9]*) strong_at=0 ;; esac
case $strong in '' | *[!0-9]*) strong="" ;; esac
case $strong_since in '' | *[!0-9]*) strong_since=0 ;; esac
# Another window's share is neither shown nor kept.
[ "$strong_since" != "$week_start" ] && strong=""
if ! usage_model_limits_on; then
    strong=""
elif [ $((now - strong_at)) -ge "$STRONG_TTL" ] || [ "$strong_since" != "$week_start" ]; then
    strong_tally="${CLAUDE_USAGE_TALLY:-$here/claude-usage-tally}"
    strong_lock="$strong_dir/$strong_key.lock"
    mkdir -p "$strong_dir" 2>/dev/null
    if [ -x "$strong_tally" ]; then
        if [ -d "$strong_lock" ] && [ -n "$(find "$strong_lock" -maxdepth 0 -mmin +$((STRONG_LOCK_STALE / 60)) 2>/dev/null)" ]; then
            rmdir "$strong_lock" 2>/dev/null
        fi
        if mkdir "$strong_lock" 2>/dev/null; then
            (
                strong_since_args=()
                [ "$week_start" -gt 0 ] && strong_since_args=(--since "$week_start")
                strong_new=$("$strong_tally" --strong-share "${strong_since_args[@]}" "${strong_roots[@]}" 2>/dev/null)
                case $strong_new in '' | *[!0-9]*) strong_new=${strong:--} ;; esac
                printf '%s %s %s\n' "${EPOCHSECONDS:-$(date +%s)}" "$strong_new" "$week_start" >"$strong_cache.$$"
                mv -f "$strong_cache.$$" "$strong_cache"
                rmdir "$strong_lock"
            ) </dev/null >/dev/null 2>&1 &
        fi
    fi
fi

# Rate-limit windows as last seen, for readers outside the status line (the desk's
# usage input): every window Claude Code sends, with its used percentage and
# reset time (epoch seconds) when present. Same per-config-dir naming as the share
# cache; nothing for the shared default. Written atomically, and never allowed to
# break or slow the line: any failure is silent.
if [ -n "${CLAUDE_CONFIG_DIR:-}" ]; then
    usage_file="$strong_dir/usage-$(basename "${CLAUDE_CONFIG_DIR%/}").json"
    {
        usage_json=$(jq -c --argjson now "$now" '
            [(.rate_limits // {}) | to_entries[]
             | select((.value | type) == "object" and (.value.used_percentage | type) == "number")
             | {key, value: ({used_percentage: .value.used_percentage}
                 + (if (.value.resets_at | type) == "number" then {resets_at: .value.resets_at} else {} end))}
            ] | if length == 0 then empty else {seen_at: $now, windows: from_entries} end' <<<"$input")
        if [ -n "$usage_json" ]; then
            mkdir -p "$strong_dir" &&
                printf '%s\n' "$usage_json" >"$usage_file.$$" &&
                mv -f "$usage_file.$$" "$usage_file"
        fi
    } 2>/dev/null || rm -f "$usage_file.$$" 2>/dev/null
fi

# The countdown to this config dir's login ending. login-expiry.sh --no-wait answers
# from its cache at once and refreshes a stale one behind the render, so a slow or
# failed `claude auth status` never holds the line up. Until a first lookup has
# answered there is no segment; one that could not read the date shows a dim
# "login ?", so a countdown that cannot run is not mistaken for a login far off.
login=""
read -r login_state login_end _ < <("$here/login-expiry.sh" --no-wait 2>/dev/null)
case "$login_state" in
    soon)
        login_left=$((login_end - now))
        if [ "$login_left" -ge 86400 ]; then
            login="login $((login_left / 86400))d"
        elif [ "$login_left" -ge 3600 ]; then
            login="login $((login_left / 3600))h"
        else
            login="login <1h"
        fi
        [ "$login_left" -lt 172800 ] && login=$'\e[31m'"$login"$'\e[0m'
        ;;
    expired) login=$'\e[31m'"login expired"$'\e[0m' ;;
    unknown) login=$'\e[2m'"login ?"$'\e[0m' ;;
esac

# Pace of a rate-limit window, from usage-pace.sh (shared with desk): "!" when its
# use is ahead of the share of it elapsed, and the time left until its reset.
# window_pace <used%> <reset epoch> <window seconds> <basis...>
# prints "<mark>|<seconds left>"; empty when the reset time is not usable.
window_pace() {
    local used=$1 reset=$2 len=$3 elapsed left mark=""
    shift 3
    case $reset in '' | *[!0-9]*) return ;; esac
    left=$((reset - now))
    [ "$left" -le 0 ] && return
    elapsed=$(usage_elapsed_percent "$reset" "$len" "$now" "$@")
    [ -n "$elapsed" ] && usage_ahead "$used" "$elapsed" && mark="!"
    printf '%s|%s' "$mark" "$left"
}
# Whole hours, or minutes under an hour.
left_hours() { if [ "$1" -ge 3600 ]; then echo "$(($1 / 3600))h"; else echo "$(($1 / 60))m"; fi; }
# Whole days, or as above under a day.
left_days() { if [ "$1" -ge 86400 ]; then echo "$(($1 / 86400))d"; else left_hours "$1"; fi; }

five_used=$(jq -r '.rate_limits.five_hour.used_percentage // empty' <<<"$input")
five_reset=$(jq -r 'if (.rate_limits.five_hour.resets_at | type) == "number" then (.rate_limits.five_hour.resets_at | floor | tostring) else empty end' <<<"$input")
five_mark="" five_label="5h"
if [ -n "$five_used" ] && [ -n "$five_reset" ]; then
    IFS='|' read -r five_mark five_left <<<"$(window_pace "$five_used" "$five_reset" 18000 calendar)"
    [ -n "$five_left" ] && five_label=$(left_hours "$five_left")
fi
week_reset=$(jq -r 'if (.rate_limits.seven_day.resets_at | type) == "number" then (.rate_limits.seven_day.resets_at | floor | tostring) else empty end' <<<"$input")
week_mark="" week_label="w"
if [ -n "$week_used" ] && [ -n "$week_reset" ]; then
    # A session with no config dir runs on the default one, ~/.claude.
    week_seat=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
    week_seat=${week_seat%/}
    week_seat=${week_seat##*/}
    week_basis=$(usage_week_basis "$week_seat")
    # shellcheck disable=SC2086 # the basis is words by design
    IFS='|' read -r week_mark week_left <<<"$(window_pace "$week_used" "$week_reset" 604800 $week_basis)"
    [ -n "$week_left" ] && week_label=$(left_days "$week_left")
fi

# Each model's own weekly window (the strongest model's, on a Max plan), from
# model-usage.sh's reading for this seat: what is left, labelled by the model's
# initial, with the "!" pace mark in the seat's basis as w: has it. --no-wait
# answers from the saved reading and starts a read behind the render when it is
# over 15 minutes old (no model call: a second, no tokens). A reading over an
# hour old carries its age (f:16%·2h); one over MODEL_MAX_AGE, or whose reset has
# passed, is not shown, and fs: stands in.
MODEL_MAX_AGE=21600
models=""
model_seat=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
model_seat=${model_seat%/}
model_seat=${model_seat##*/}
if usage_model_limits_on; then
    while IFS='|' read -r m_name m_used m_reset m_seen; do
        [ -n "$m_name" ] || continue
        m_age=$((now - m_seen))
        [ "$m_age" -le "$MODEL_MAX_AGE" ] || continue
        # shellcheck disable=SC2046 # the basis is words by design
        IFS='|' read -r m_mark m_left <<<"$(window_pace "$m_used" "$m_reset" 604800 $(usage_week_basis "$model_seat"))"
        [ -n "$m_left" ] || continue
        m_seg="${m_mark}$(printf '%s' "${m_name:0:1}" | tr '[:upper:]' '[:lower:]'):$(awk -v u="$m_used" 'BEGIN { printf "%d", 100 - u + 0.5 }')%"
        [ "$m_age" -ge 3600 ] && m_seg="${m_seg}·$((m_age / 3600))h"
        models="${models:+$models }$m_seg"
    done < <("$here/model-usage.sh" --no-wait 2>/dev/null | jq -r '
        (.seen_at | numbers | floor) as $s | (.windows // {}) | to_entries | sort_by(.key)[]
        | select((.value.used_percentage | type) == "number" and (.value.resets_at | type) == "number")
        | "\(.key)|\(.value.used_percentage)|\(.value.resets_at | floor)|\($s)"' 2>/dev/null)
fi

middle=""
[ -n "$login" ] && middle="$login"
[ -n "$mem" ] && middle="${middle:+$middle }$mem"
[ -n "$five_rem" ] && middle="${middle:+$middle }${five_mark}${five_label}:${five_rem}%"
[ -n "$week_rem" ] && middle="${middle:+$middle }${week_mark}${week_label}:${week_rem}%"
if [ -n "$models" ]; then
    middle="${middle:+$middle }$models"
elif [ -n "$strong" ] && [ -n "$week_used" ]; then
    middle="${middle:+$middle }fs:${strong}%"
fi

right="$model"
case "$thinking" in
    true)  right="${right:+$right }th:${effort:-on}" ;;
    false) right="${right:+$right }th:off" ;;
esac

out="$left"
[ -n "$middle" ] && out="$out | $middle"
[ -n "$right" ] && out="$out | $right"
prompt="$dir"
if [ -n "$branch" ]; then
    # A worktree directory is usually named after the branch checked out in it,
    # so printing both spends 30-odd columns of a line the terminal truncates.
    # The separator is part of the match, or a directory ending in "…-domain"
    # would swallow the "main" it happens to end with.
    case $cwd in
        */"$branch" | *[-_.]"$branch") ;;
        *) prompt="$prompt $branch" ;;
    esac
fi
[ -n "$pr" ] && prompt="$prompt $pr"
out="$out | $prompt"
echo "$out"
