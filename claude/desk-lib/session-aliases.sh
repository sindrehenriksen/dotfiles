# shellcheck shell=bash
# Session aliases: an old session id whose work now goes on under a new
# one, so whatever still names the old id (notes, handoffs, a follow, a
# queued message, `session-status.sh resolve <old id>`) reaches the new
# one. Two kinds:
#   moved    a resume on another seat of the work account
#            (move-session-seat.sh) made Claude Code copy the session into
#            a new id, carrying only what came since its last compaction;
#            the old id's transcript stays as the history.
#   renewed  a fresh session took over: it took the user-set name an older
#            session had, after that one, while that one is not live
#            (session-status.sh records it as it lists the sessions), or
#            `session-status.sh renew <old> <new>` said so by hand.
#
#   $SESSION_ALIASES_FILE (default ~/.local/state/claude/session-aliases.json,
#   $CLAUDE_SESSION_ALIASES overrides):
#     {"aliases": {<old id>: {id: <new id>, kind: "moved" | "renewed",
#                             seat: <new id's config dir>,
#                             transcript: <new id's transcript>,
#                             history: <old id's transcript>,
#                             from_seat: <old id's config dir>, at: <ISO time>,
#                             name: <the name taken, renewed only>,
#                             by: "auto" | "hand" (renewed only)}},
#      "pending": {<id>: {seat, from_seat, history, moved_at: <epoch>}}}
#   A record without kind is a move (written before renewals were).
#   "pending" is a move whose files are on the new seat and whose resume is
#   not yet seen; move-session-seat.sh finishes it on its next run.
#
# Sourced by session-status.sh (the reader, which follows the aliases,
# records renewals and prunes), desk-lib/follow.sh (so desk-follow and
# desk-queue given an old id reach the new one) and move-session-seat.sh
# (which records moves). Nothing here depends on common.sh or does work
# when sourced.

SESSION_ALIASES_FILE="${CLAUDE_SESSION_ALIASES:-$HOME/.local/state/claude/session-aliases.json}"

# The jq def every chain walk shares: fin($k; 0) is the id the chain from
# $k ends at, given the aliases object as $al. A chain stops after 20 hops,
# so a loop someone wrote by hand cannot hang.
SESSION_ALIASES_FIN='def fin($k; $n): if $n > 20 or ($al[$k].id // null) == null then $k else fin($al[$k].id; $n + 1) end;'

# The whole file as one JSON object, {} when it is missing or unreadable.
session_aliases_json() {
	local j
	j="$(jq -c 'if type == "object" then . else {} end' "$SESSION_ALIASES_FILE" 2> /dev/null)"
	[ -n "$j" ] || j='{}'
	printf '%s\n' "$j"
}

# {<old id>: <the id its chain of aliases ends at>}, {} when there are none.
session_aliases_map() {
	session_aliases_json | jq -c "(.aliases // {}) as \$al | $SESSION_ALIASES_FIN"'
		$al | with_entries(.value = fin(.key; 0))'
}

# {<old id>: {id: <its chain's end>, kind: <its own record's kind>}}: an id
# that moved and then was renewed is listed as moved, to the renewed end.
session_aliases_ends() {
	session_aliases_json | jq -c "(.aliases // {}) as \$al | $SESSION_ALIASES_FIN"'
		$al | with_entries(.value = {id: fin(.key; 0), kind: (.value.kind // "moved")})'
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
# file and writes it back atomically, under a lock directory beside it
# (every writer holds it for one jq call, so a short wait is plenty).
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

# session_alias_record_renewal <old> <new> <old config dir> <new config dir>
# <old transcript> <new transcript> <name> <auto|hand>: records old -> new
# as a renewal. Returns 1 without writing when the old id already has a
# record, also one written since the caller looked, so two readers racing
# record it once.
session_alias_record_renewal() {
	session_aliases_update '
		if .aliases[$o] != null then error("recorded already") else . end
		| .aliases[$o] = {id: $n, kind: "renewed", seat: $seat, from_seat: $from,
			transcript: $t, history: $h, name: $name, by: $by, at: $at}' \
		--arg o "$1" --arg n "$2" --arg from "$3" --arg seat "$4" --arg h "$5" --arg t "$6" \
		--arg name "$7" --arg by "$8" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}

# The prune, as a jq filter over the file, given $known ({<id>: true} for
# every id a full reader run knows: a transcript, an event record or a pid
# file) and $seats (the config dirs that run covered). It judges whole
# chains: the records whose chains end at one id, with that id, go together
# once none of those ids is known, which Claude Code's transcript retention
# (cleanupPeriodDays) brings about, and only when every seat they name is
# among $seats, so a run over the personal dir never prunes the work seats'
# records. While any id in a chain is known, all of it stays, so every old
# id in it still resolves to the end, a hop whose own files are gone too.
SESSION_ALIASES_PRUNE_FILTER="(.aliases // {}) as \$al | $SESSION_ALIASES_FIN"'
	def norm: sub("/+$"; "");
	($seats | map(norm)) as $s
	| [[$al | to_entries[] | {k: .key, v: .value, e: fin(.key; 0)}]
		| group_by(.e)[]
		| select(([.[].v | .seat, .from_seat] | map(select(. != null and . != "") | norm)) as $named
			| ($named | length) > 0 and all($named[]; . as $x | $s | index($x) != null))
		| select(all((map(.k) + [.[0].e])[]; ($known[.] // false) == false))
		| .[].k] as $drop
	| if ($drop | length) == 0 then .
	  else .aliases = ($al | with_entries(select(.key as $k | $drop | index($k) == null))) end'

# session_aliases_prune <known ids file> <seat>...: drops what
# SESSION_ALIASES_PRUNE_FILTER drops, given a file of the known ids one a
# line. Writes only when there is something to drop.
session_aliases_prune() {
	local ids="$1" known seats before after
	shift
	[ -f "$SESSION_ALIASES_FILE" ] || return 0
	known="$(jq -R -s -c 'split("\n") | map(select(length > 0) | {(.): true}) | add // {}' "$ids")" || return 1
	seats="$(printf '%s\n' "$@" | jq -R -s -c 'split("\n") | map(select(length > 0))')"
	before="$(session_aliases_json | jq '.aliases // {} | length')"
	after="$(session_aliases_json | jq --slurpfile k <(printf '%s\n' "$known") --argjson seats "$seats" \
		"\$k[0] as \$known | $SESSION_ALIASES_PRUNE_FILTER | .aliases // {} | length")" || return 1
	[ "$after" -lt "$before" ] || return 0
	session_aliases_update "\$k[0] as \$known | $SESSION_ALIASES_PRUNE_FILTER" \
		--slurpfile k <(printf '%s\n' "$known") --argjson seats "$seats"
}
