# shellcheck shell=bash
# Session aliases: an old session id that now goes by a new one. A resume on
# another seat of the work account (move-session-seat.sh) can make Claude
# Code copy the session into a new id, carrying only what came since its
# last compaction; the old id's transcript stays as the history. The alias
# sends whatever still names the old id (notes, handoffs, a queued message,
# `session-status.sh resolve <old id>`) to the live new one.
#
#   $SESSION_ALIASES_FILE (default ~/.local/state/claude/session-aliases.json,
#   $CLAUDE_SESSION_ALIASES overrides):
#     {"aliases": {<old id>: {id: <new id>, seat: <config dir>,
#                             transcript: <new id's transcript>,
#                             history: <old id's transcript>,
#                             from_seat: <config dir it left>, at: <ISO time>}},
#      "pending": {<id>: {seat, from_seat, history, moved_at: <epoch>}}}
#   "pending" is a move whose files are on the new seat and whose resume is
#   not yet seen; move-session-seat.sh finishes it on its next run.
#
# Sourced by session-status.sh (the reader, which follows the aliases),
# desk-lib/follow.sh (so desk-follow and desk-queue given an old id reach
# the new one) and move-session-seat.sh (which writes them). Nothing here
# depends on common.sh or does work when sourced.

SESSION_ALIASES_FILE="${CLAUDE_SESSION_ALIASES:-$HOME/.local/state/claude/session-aliases.json}"

# The whole file as one JSON object, {} when it is missing or unreadable.
session_aliases_json() {
	local j
	j="$(jq -c 'if type == "object" then . else {} end' "$SESSION_ALIASES_FILE" 2> /dev/null)"
	[ -n "$j" ] || j='{}'
	printf '%s\n' "$j"
}

# {<old id>: <the id its chain of aliases ends at>}, {} when there are none.
# A chain stops after 20 hops, so a loop someone wrote by hand cannot hang.
session_aliases_map() {
	session_aliases_json | jq -c '
		(.aliases // {}) as $al
		| def fin($k; $n): if $n > 20 or ($al[$k].id // null) == null then $k else fin($al[$k].id; $n + 1) end;
		$al | with_entries(.value = fin(.key; 0))'
}

# session_alias_follow <id>: prints the id the alias chain from <id> ends at
# and returns 0, or returns 1 with nothing printed when <id> is no alias.
session_alias_follow() {
	local to
	to="$(session_aliases_map | jq -r --arg id "$1" '.[$id] // empty')"
	[ -n "$to" ] || return 1
	printf '%s\n' "$to"
}

# session_aliases_update <jq filter> [jq args...]: applies the filter to the
# file and writes it back atomically, under a lock directory beside it (a
# move is the only writer, so a short wait is plenty).
session_aliases_update() {
	local filter="$1" dir lock tmp i out
	shift
	dir="$(dirname "$SESSION_ALIASES_FILE")"
	lock="$SESSION_ALIASES_FILE.lock"
	mkdir -p "$dir" 2> /dev/null || return 1
	for i in 1 2 3 4 5 6 7 8 9 10; do
		mkdir "$lock" 2> /dev/null && break
		[ "$i" -lt 10 ] || return 1
		sleep 0.5
	done
	tmp="$dir/.tmp.aliases.$$"
	out=1
	if session_aliases_json | jq "$@" "$filter" > "$tmp" 2> /dev/null && [ -s "$tmp" ] && mv -f "$tmp" "$SESSION_ALIASES_FILE"; then
		out=0
	fi
	rm -f "$tmp"
	rmdir "$lock" 2> /dev/null
	return "$out"
}
