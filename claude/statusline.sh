#!/usr/bin/env bash
# Claude Code status line. Reads JSON on stdin and prints a single line:
#   [<vim>] [[q:<queued> ][w<seat>] | ]t:<tokens> (<ctx%>) | [!mem:<rss>] 5h:<rem%> w:<rem%>[ [!]f:<share%>] | <model>[ th:<state>] | <dir>[ <branch>][ #<pr>]
# q:<queued> is how many messages wait in this session's queue, when any do.
# th:<state> is the effort level when thinking is on, "on" when thinking is on but the
# model has no effort parameter, or "off" when thinking is disabled.
# !mem: appears only above MEM_WARN_KB — see below.
# f:<share%> is the strong tier's share of the last seven days' usage (claude-usage-tally
# --strong-share), read from a cache and shown only once one exists; a seat may use the
# strong tier for at most half of the weekly limit, so it reads !f: above 50%.
# On a work seat, w1 or w2 leads the line after q:; f: then counts that seat's transcripts only.
# Segments are omitted when their source fields are absent.

input=$(cat)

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
# Which work seat this session is on (w1 for ~/.claude-work, w2 for ~/.claude-work-2),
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
    now=${EPOCHSECONDS:-$(date +%s)}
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

# Strong-tier share of the last seven days, from claude-usage-tally. That takes
# around 30 s, so a render never runs it: it prints the cached value and, once the
# cache is STRONG_TTL old, starts one detached refresh (the lock directory keeps
# it to one at a time; one older than STRONG_LOCK_STALE is a crashed refresh's).
# Cache line: "<epoch> [percent]". A failed refresh keeps the old percent with a new
# epoch, so a broken tally is retried hourly rather than on every render.
STRONG_TTL=3600
STRONG_LOCK_STALE=900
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
[ -r "$strong_cache" ] && read -r strong_at strong <"$strong_cache"
case $strong_at in '' | *[!0-9]*) strong_at=0 ;; esac
case $strong in '' | *[!0-9]*) strong="" ;; esac
now=${EPOCHSECONDS:-$(date +%s)}
if [ $((now - strong_at)) -ge "$STRONG_TTL" ]; then
    strong_tally="${CLAUDE_USAGE_TALLY:-$(dirname "$(realpath "$0" 2>/dev/null || echo "$0")")/claude-usage-tally}"
    strong_lock="$strong_dir/$strong_key.lock"
    mkdir -p "$strong_dir" 2>/dev/null
    if [ -x "$strong_tally" ]; then
        if [ -d "$strong_lock" ] && [ -n "$(find "$strong_lock" -maxdepth 0 -mmin +$((STRONG_LOCK_STALE / 60)) 2>/dev/null)" ]; then
            rmdir "$strong_lock" 2>/dev/null
        fi
        if mkdir "$strong_lock" 2>/dev/null; then
            (
                strong_new=$("$strong_tally" --strong-share "${strong_roots[@]}" 2>/dev/null)
                case $strong_new in '' | *[!0-9]*) strong_new=$strong ;; esac
                printf '%s %s\n' "${EPOCHSECONDS:-$(date +%s)}" "$strong_new" >"$strong_cache.$$"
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

middle=""
[ -n "$mem" ] && middle="$mem"
[ -n "$five_rem" ] && middle="${middle:+$middle }5h:${five_rem}%"
[ -n "$week_rem" ] && middle="${middle:+$middle }w:${week_rem}%"
if [ -n "$strong" ]; then
    strong_mark=""
    [ "$strong" -gt 50 ] && strong_mark="!"
    middle="${middle:+$middle }${strong_mark}f:${strong}%"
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
