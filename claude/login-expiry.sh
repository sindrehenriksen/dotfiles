#!/usr/bin/env bash
# When a Claude Code login ends, per config dir: the one reading the status
# line's countdown and desk's warnings share (docs/desk.md, "Login expiry").
# A claude.ai login has a fixed end that using Claude Code does not move;
# `claude auth status` reports it as loginExpiresAt (since 2.1.318). The end
# is a countdown, not proof the login works: loggedIn has been seen true
# while sessions failed.
#
# Usage: login-expiry.sh [--now | --no-wait] [<config dir>]
# The config dir defaults to $CLAUDE_CONFIG_DIR; with neither, the lookup
# runs under Claude Code's own default. It is passed on exactly as given (a
# leading ~ aside), since on macOS the login's Keychain entry is keyed by
# the exact path. Prints one line:
#   <state> <end in epoch seconds, or -> [<why>]
# state: ok (ends more than WARN_DAYS away), soon (within them), expired,
# out (not logged in), none (logged in with no fixed end, such as an API
# key), or unknown (could not be read, <why> saying why).
#
# Each answer is cached in ~/.local/state/claude/login-expiry[-<dir name>]
# as "<checked at> <login|out|none|unknown> <end|-> [<why>]", the state
# worked out from the end at every read. A cached answer counts as fresh
# for a day while it is ok or none, and for an hour otherwise, so a /login
# clears a warning within the hour. By default a fresh cache answers, else
# a lookup runs now. --now always looks up. --no-wait never waits: it prints
# the cache as it stands (nothing when there is none) and, when that is not
# fresh, starts one detached lookup, for the status line.
#
# Never prints or keeps what `claude auth status` printed: that carries the
# account's email and organization.
#
# Overrides: $LOGIN_EXPIRY_CLAUDE_BIN (default claude),
# $LOGIN_EXPIRY_TIMEOUT_SECS (default 20), $LOGIN_EXPIRY_NOW (epoch seconds).
set -u

WARN_DAYS=7
FRESH_LONG=86400
FRESH_SHORT=3600
# A lock older than this is a lookup that died.
LOCK_STALE_MIN=5

CLAUDE_BIN="${LOGIN_EXPIRY_CLAUDE_BIN:-claude}"
TIMEOUT_SECS="${LOGIN_EXPIRY_TIMEOUT_SECS:-20}"

now() { printf '%s' "${LOGIN_EXPIRY_NOW:-$(date +%s)}"; }

mode=cached
case "${1:-}" in
	--now) mode=now; shift ;;
	--no-wait) mode=nowait; shift ;;
	-*)
		echo "usage: login-expiry.sh [--now | --no-wait] [<config dir>]" >&2
		exit 2
		;;
esac
dir="${1:-${CLAUDE_CONFIG_DIR:-}}"
dir="${dir/#\~/$HOME}"

state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/claude"
cache="$state_dir/login-expiry"
[ -z "$dir" ] || cache="$cache-$(basename "${dir%/}")"

# lookup: the cache line for a lookup made now.
lookup() {
	local at tmp pid i line rc="" parsed=""
	at="$(now)"
	if ! command -v "$CLAUDE_BIN" > /dev/null 2>&1; then
		printf '%s unknown - %s is not on PATH\n' "$at" "$CLAUDE_BIN"
		return
	fi
	tmp="$(mktemp "${TMPDIR:-/tmp}/login-expiry.XXXXXX")" || {
		printf '%s unknown - no temporary file for the lookup\n' "$at"
		return
	}
	# claude's output goes straight into jq, so what reaches the file is the
	# parsed line and claude's exit, never the status itself, even when this
	# is killed halfway.
	(
		[ -z "$dir" ] || export CLAUDE_CONFIG_DIR="$dir"
		"$CLAUDE_BIN" auth status 2> /dev/null < /dev/null | jq -r '
			if (.loggedIn | type) != "boolean" then "unknown - claude auth status has no loggedIn"
			elif .loggedIn == false then "out -"
			elif (.loginExpiresAt | type) == "string" then
				(try (.loginExpiresAt | sub("\\.[0-9]+"; "") | sub("\\+00:00$"; "Z") | fromdateiso8601 | floor | "login \(.)")
				 catch "unknown - loginExpiresAt is not a date this can read")
			elif .authMethod == "claude.ai" then "unknown - claude auth status has no loginExpiresAt (older than 2.1.318?)"
			else "none -" end' 2> /dev/null
		printf 'exit %s\n' "${PIPESTATUS[0]}"
	) > "$tmp" &
	pid=$!
	for ((i = 0; i < TIMEOUT_SECS * 10; i++)); do
		kill -0 "$pid" 2> /dev/null || break
		sleep 0.1
	done
	if kill -0 "$pid" 2> /dev/null; then
		# claude and jq first: they outlive the subshell otherwise.
		pkill -P "$pid" 2> /dev/null
		kill "$pid" 2> /dev/null
		wait "$pid" 2> /dev/null
		rm -f "$tmp"
		printf '%s unknown - claude auth status did not answer within %ss\n' "$at" "$TIMEOUT_SECS"
		return
	fi
	wait "$pid"
	while IFS= read -r line; do
		case "$line" in
			"exit "*) rc="${line#exit }" ;;
			*) [ -n "$parsed" ] || parsed="$line" ;;
		esac
	done < "$tmp"
	rm -f "$tmp"
	[ -n "$parsed" ] || parsed="unknown - claude auth status gave no status (exit ${rc:-unknown})"
	printf '%s %s\n' "$at" "$parsed"
}

# answer <cache line>: the printed line, the state worked out from the end.
answer() {
	local at kind end why state left
	read -r at kind end why <<< "$1"
	state="$kind"
	if [ "$kind" = login ]; then
		left=$((end - $(now)))
		if [ "$left" -le 0 ]; then
			state=expired
		elif [ "$left" -le $((WARN_DAYS * 86400)) ]; then
			state=soon
		else
			state=ok
		fi
	fi
	printf '%s %s%s\n' "$state" "$end" "${why:+ $why}"
}

# fresh <cache line>: whether it still answers without a lookup.
fresh() {
	local at kind state age
	read -r at kind _ <<< "$1"
	case "$at" in '' | *[!0-9]*) return 1 ;; esac
	read -r state _ <<< "$(answer "$1")"
	age=$(($(now) - at))
	[ "$age" -ge 0 ] || return 1
	case "$state" in
		ok | none) [ "$age" -lt "$FRESH_LONG" ] ;;
		*) [ "$age" -lt "$FRESH_SHORT" ] ;;
	esac
}

store() {
	mkdir -p "$state_dir" 2> /dev/null &&
		printf '%s\n' "$1" > "$cache.$$" &&
		mv -f "$cache.$$" "$cache"
}

cached=""
[ -r "$cache" ] && read -r cached < "$cache"
# A line of any other shape counts as no cache, so it is looked up again.
[[ "$cached" =~ ^[0-9]+\ (login\ [0-9]+|(out|none|unknown)(\ .*)?)$ ]] || cached=""

case "$mode" in
	nowait)
		[ -z "$cached" ] || answer "$cached"
		if [ -z "$cached" ] || ! fresh "$cached"; then
			mkdir -p "$state_dir" 2> /dev/null
			if [ -d "$cache.lock" ] && [ -n "$(find "$cache.lock" -maxdepth 0 -mmin +"$LOCK_STALE_MIN" 2> /dev/null)" ]; then
				rmdir "$cache.lock" 2> /dev/null
			fi
			if mkdir "$cache.lock" 2> /dev/null; then
				(
					store "$(lookup)"
					rmdir "$cache.lock"
				) < /dev/null > /dev/null 2>&1 &
			fi
		fi
		;;
	cached | now)
		if [ "$mode" = now ] || [ -z "$cached" ] || ! fresh "$cached"; then
			cached="$(lookup)"
			store "$cached" 2> /dev/null
		fi
		answer "$cached"
		;;
esac
