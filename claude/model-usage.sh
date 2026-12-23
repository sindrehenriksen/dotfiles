#!/usr/bin/env bash
# Each model's own weekly window, per config dir: the reading the status line
# shows and desk's usage input carries (docs/desk.md, `usage_read`), both only
# with ~/.config/claude-model-limits there (usage-pace.sh). The provider
# meters a separate weekly limit for some models (the strongest, on a Max plan)
# beside the all-models one, per account, so one reading covers every machine
# and cloud session on that account. Claude Code hands the status line only
# the five-hour and all-models weekly windows; /usage reads the rest from the
# server, and the SDK's `get_usage` control request returns the same, under
# rate_limits.model_scoped ("experimental", so the shape may change). This
# sends that request alone to a headless `claude -p`: no prompt, so no model
# call and no tokens, about a second.
#
# Usage: model-usage.sh [--now | --no-wait] [<config dir>]
# The config dir defaults to $CLAUDE_CONFIG_DIR; with neither, the read runs
# under Claude Code's own default and is kept as the .claude seat. It is passed
# on exactly as given (a leading ~ aside), since on macOS the login's Keychain
# entry is keyed by the exact path.
#
# The reading is kept in ~/.local/state/claude/model-usage-<dir name>.json:
#   {"checked_at": <epoch>, "seen_at": <epoch|null>,
#    "windows": {"<the provider's name>": {"used_percentage": n, "resets_at": <epoch>}},
#    "error": "<why the last read gave no figures>"}
# A failed read keeps the last figures and their seen_at, so a reader judges
# them by age, never as current. An answer without model_scoped (served from
# Claude Code's cache, or a version without it), or listing windows none of
# which has the fields read here, is a failed read; an empty list is a reading
# with no per-model window. By default a reading checked under
# FRESH seconds ago answers, else a read runs now; --now always reads; --no-wait
# never waits: it prints the reading as it stands (nothing when there is none)
# and, when it is not fresh, starts one detached read, for the status line.
# Prints the kept JSON on one line.
#
# Each fresh read that returned windows also appends one line to
# model-usage-<dir name>.history.jsonl: {"at", "windows" (as above), "seven_day"
# (the all-models week's used_percentage and resets_at, when the answer has it)}.
# It is for calibrating how fast the strongest model's allowance draws against
# list-price cost (claude-usage-tally), so a cached answer or a failed read adds
# nothing, and past 5,000 lines the oldest half is dropped.
#
# The call: --restricted (no user or project settings, so no hooks), no tools,
# no MCP servers, no slash commands, no session saved, dontAsk, from a scratch
# directory, a model and spend ceiling named in case it ever sends a prompt,
# and after MODEL_USAGE_TIMEOUT_SECS its process group is sent TERM, then KILL
# after MODEL_USAGE_KILL_GRACE_SECS. Only the per-model windows are kept: the
# answer also names the plan and the session's figures.
#
# Overrides: $MODEL_USAGE_CLAUDE_BIN (default claude),
# $MODEL_USAGE_TIMEOUT_SECS (default 30), $MODEL_USAGE_KILL_GRACE_SECS
# (default 2), $MODEL_USAGE_NOW (epoch seconds).
set -u

FRESH=900
# A lock older than this is a read that died.
LOCK_STALE_MIN=5
HISTORY_MAX=5000

CLAUDE_BIN="${MODEL_USAGE_CLAUDE_BIN:-claude}"
TIMEOUT_SECS="${MODEL_USAGE_TIMEOUT_SECS:-30}"
KILL_GRACE_SECS="${MODEL_USAGE_KILL_GRACE_SECS:-2}"
REQUEST_ID="model-usage-$$"

now() { printf '%s' "${MODEL_USAGE_NOW:-$(date +%s)}"; }

mode=cached
case "${1:-}" in
	--now) mode=now; shift ;;
	--no-wait) mode=nowait; shift ;;
	-*)
		echo "usage: model-usage.sh [--now | --no-wait] [<config dir>]" >&2
		exit 2
		;;
esac
dir="${1:-${CLAUDE_CONFIG_DIR:-}}"
dir="${dir/#\~/$HOME}"
seat=.claude
[ -z "$dir" ] || seat="$(basename "${dir%/}")"

state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/claude"
cache="$state_dir/model-usage-$seat.json"
history="$state_dir/model-usage-$seat.history.jsonl"

# history_append <result> <at>: one line per read that returned windows, in
# the history beside the reading, kept under HISTORY_MAX lines by dropping the
# oldest half. A failed read adds nothing.
history_append() {
	local line
	line="$(jq -c --argjson at "$2" 'select(has("windows")) | {at: $at, windows} + (if has("seven_day") then {seven_day} else {} end)' <<< "$1" 2> /dev/null)"
	[ -n "$line" ] || return 0
	mkdir -p "$state_dir" 2> /dev/null || return 0
	printf '%s\n' "$line" >> "$history" 2> /dev/null || return 0
	if [ "$(wc -l < "$history" | tr -d ' ')" -gt "$HISTORY_MAX" ]; then
		tail -n $((HISTORY_MAX / 2)) "$history" > "$history.$$" 2> /dev/null && mv -f "$history.$$" "$history"
	fi
}

# read_now <previous reading or ""> <at>: the reading after a read made now.
read_now() {
	local prev="$1" at="$2" scratch out pid i result
	[ -n "$prev" ] || prev='{"seen_at":null}'
	result="$(
		if ! command -v "$CLAUDE_BIN" > /dev/null 2>&1; then
			jq -cn --arg why "$CLAUDE_BIN is not on PATH" '{error: $why}'
			exit
		fi
		scratch="$(mktemp -d "${TMPDIR:-/tmp}/model-usage.XXXXXX")" || {
			jq -cn '{error: "no scratch directory for the read"}'
			exit
		}
		out="$scratch/out"
		# Job control puts the read in a process group of its own, whose id is
		# its pid, so a timeout reaches claude and anything it started.
		set -m
		(
			cd "$scratch" || exit 2
			[ -z "$dir" ] || export CLAUDE_CONFIG_DIR="$dir"
			exec "$CLAUDE_BIN" -p --input-format stream-json --output-format stream-json --verbose \
				--restricted --tools "" --strict-mcp-config --disable-slash-commands \
				--no-session-persistence --permission-mode dontAsk --model haiku --max-budget-usd 0.05 \
				<<< "{\"type\":\"control_request\",\"request_id\":\"$REQUEST_ID\",\"request\":{\"subtype\":\"get_usage\",\"skip_behaviors\":true}}" \
				> "$out" 2> /dev/null
		) &
		pid=$!
		set +m
		for ((i = 0; i < TIMEOUT_SECS * 10; i++)); do
			kill -0 "$pid" 2> /dev/null || break
			sleep 0.1
		done
		if kill -0 "$pid" 2> /dev/null; then
			# TERM to the group, a grace, then KILL to whatever ignored it.
			kill -TERM -- "-$pid" 2> /dev/null
			for ((i = 0; i < KILL_GRACE_SECS * 10; i++)); do
				kill -0 -- "-$pid" 2> /dev/null || break
				sleep 0.1
			done
			kill -KILL -- "-$pid" 2> /dev/null
			wait "$pid" 2> /dev/null
			rm -rf "$scratch"
			jq -cn --arg why "claude did not answer within ${TIMEOUT_SECS}s" '{error: $why}'
			exit
		fi
		wait "$pid"
		jq -cnR --arg id "$REQUEST_ID" '
				def epoch: sub("\\.[0-9]+"; "") | sub("\\+00:00$"; "Z") | fromdateiso8601 | floor;
			[inputs | fromjson? | objects | select(.type == "control_response" and .response.request_id == $id)] | last
			| if . == null then {error: "claude gave no answer to the usage request"}
			  elif .response.subtype != "success" then {error: "the usage request failed"}
			  elif (.response.response.rate_limits | type) != "object" then {error: "no plan rate limits in the answer"}
			  elif (.response.response.rate_limits.model_scoped | type) != "array" then {error: "no per-model windows in the answer"}
			  else .response.response.rate_limits as $rl | $rl.model_scoped as $listed
				| ($listed
					| map(select((.display_name | type) == "string" and (.utilization | type) == "number")
						| {key: .display_name, value: ({used_percentage: .utilization}
							+ (try {resets_at: (.resets_at | epoch)} catch {}))})
					| from_entries) as $windows
				# Only an empty list means no per-model window; listed ones none of
				# which can be read mean the shape changed.
				| if ($listed | length) > 0 and ($windows | length) == 0
				  then {error: "per-model windows in a shape this cannot read"}
				  else {windows: $windows}
						# Kept for the history line only, not in the reading.
						+ ($rl.seven_day | if type == "object" and (.utilization | type) == "number"
							then {seven_day: ({used_percentage: .utilization} + (try {resets_at: (.resets_at | epoch)} catch {}))}
							else {} end) end
			  end' < "$out" 2> /dev/null || jq -cn '{error: "the answer could not be read"}'
		rm -rf "$scratch"
	)"
	jq -e 'objects' > /dev/null 2>&1 <<< "$result" || result='{}'
	history_append "$result" "$at"
	jq -cn --argjson prev "$prev" --argjson r "$result" --argjson at "$at" '
		if ($r | has("windows")) then {checked_at: $at, seen_at: $at, windows: $r.windows}
		else {checked_at: $at, seen_at: ($prev.seen_at // null)}
			+ (if $prev | has("windows") then {windows: $prev.windows} else {} end)
			+ {error: ($r.error // "the read gave nothing")}
		end'
}

fresh() {
	local at
	at="$(jq -r '.checked_at // empty' <<< "$1" 2> /dev/null)"
	case "$at" in '' | *[!0-9]*) return 1 ;; esac
	[ $(($(now) - at)) -ge 0 ] && [ $(($(now) - at)) -lt "$FRESH" ]
}

store() {
	mkdir -p "$state_dir" 2> /dev/null &&
		printf '%s\n' "$1" > "$cache.$$" &&
		mv -f "$cache.$$" "$cache"
}

cached=""
[ -r "$cache" ] && cached="$(jq -c 'objects' "$cache" 2> /dev/null)"

case "$mode" in
	nowait)
		[ -z "$cached" ] || printf '%s\n' "$cached"
		if [ -z "$cached" ] || ! fresh "$cached"; then
			mkdir -p "$state_dir" 2> /dev/null
			if [ -d "$cache.lock" ] && [ -n "$(find "$cache.lock" -maxdepth 0 -mmin +"$LOCK_STALE_MIN" 2> /dev/null)" ]; then
				rmdir "$cache.lock" 2> /dev/null
			fi
			if mkdir "$cache.lock" 2> /dev/null; then
				(
					store "$(read_now "$cached" "$(now)")"
					rmdir "$cache.lock"
				) < /dev/null > /dev/null 2>&1 &
			fi
		fi
		;;
	cached | now)
		if [ "$mode" = now ] || [ -z "$cached" ] || ! fresh "$cached"; then
			cached="$(read_now "$cached" "$(now)")"
			store "$cached" 2> /dev/null
		fi
		printf '%s\n' "$cached"
		;;
esac
