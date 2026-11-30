#!/usr/bin/env bash
# The session queue: messages for a Claude Code session that wait on disk
# until a turn starts there, instead of starting one (docs/desk.md, "The
# session queue"). Sourced by claude/desk-queue, the follow pass and
# claude/hooks/session-queue.sh, which runs on every prompt: nothing here
# may depend on common.sh or do work when sourced.
#
#   $DESK_QUEUE_DIR/<session id>/<id>.json   one waiting message:
#                                            {from, from_session, at, text}
#   $DESK_QUEUE_DIR/.delivered/<session id>/ each delivery, kept a week:
#                                            <stamp>.txt as the session was
#                                            shown it, <stamp>.msgs/ the
#                                            message files it was made from,
#                                            <stamp>.ack once the model
#                                            responded to it or it was put
#                                            back by itself, <stamp>.again
#                                            the names of its messages that
#                                            were put back, <stamp>.failed
#                                            a record that putting it back
#                                            failed
#   $DESK_QUEUE_DIR/.delivered/<sid>/pending the deliveries not yet
#                                            responded to, one stamp a line;
#                                            a stamp that leaves it is not
#                                            put back again by itself
#
# A message's id is its file's name, which starts with the second it was
# queued, so a directory listing is oldest first.

DESK_QUEUE_DIR="${DESK_QUEUE_DIR:-$HOME/.local/state/claude/session-queue}"
DESK_QUEUE_MARKER="[session-queue]"

# desk_queue_put <session id> <from> <from session id or ""> <text file>
# Prints the new message's id.
desk_queue_put() {
	local sid="$1" from="$2" from_sid="$3" file="$4" dir id tmp
	dir="$DESK_QUEUE_DIR/$sid"
	mkdir -p "$dir" 2> /dev/null || return 1
	id="${DESK_NOW:-$(date +%s)}-$$-$RANDOM"
	# Dotted, so a reader never takes a half-written file for a message.
	tmp="$dir/.tmp.$id"
	if jq -n --arg from "$from" --arg sid "$from_sid" --rawfile text "$file" --argjson at "${id%%-*}" \
		'{from: ($from | gsub("[\\r\\n\\t]+"; " ") | .[0:80]), from_session: (if $sid == "" then null else $sid end), at: $at, text: $text}' \
		> "$tmp" 2> /dev/null && mv -f "$tmp" "$dir/$id.json"; then
		printf '%s\n' "$id"
	else
		rm -f "$tmp"
		return 1
	fi
}

# desk_queue_files <session id>: the waiting messages' paths, oldest first.
desk_queue_files() {
	local f
	for f in "$DESK_QUEUE_DIR/$1"/*.json; do
		[ -f "$f" ] && printf '%s\n' "$f"
	done
	return 0
}

desk_queue_count() {
	desk_queue_files "$1" | wc -l | tr -d ' '
}

# desk_queue_latest <session id>: the newest delivery's path without its
# extension; returns 1 when there is none. Ordered by number, not by string:
# a stamp is <epoch>-<pid>.
desk_queue_latest() {
	local arch="$DESK_QUEUE_DIR/.delivered/$1" latest
	latest="$(cd "$arch" 2> /dev/null && ls -1 ./*.txt 2> /dev/null | sed 's|^\./||' | sort -t- -k1,1n -k2,2n | tail -n1)"
	[ -n "$latest" ] || return 1
	printf '%s\n' "$arch/${latest%.txt}"
}

# desk_queue_mark <delivery path without extension>: acknowledges a delivery.
# The mark carries the delivery's own age, so the week-old cleanup removes
# the two together.
desk_queue_mark() {
	{ : > "$1.ack" && touch -r "$1.txt" "$1.ack"; } 2> /dev/null
	return 0
}

# desk_queue_track <delivery path without extension> <message file>...: after
# a delivery is archived, records which of its messages were put back by
# desk_queue_unfinished (named in DESK_QUEUE_BACK) and whether the delivery
# still needs a response. One made only of put-back messages is written
# acknowledged: a message comes back by itself at most once. Any other is
# listed in the session's `pending` file, which the ack hook tests for first
# so that a session with nothing pending costs one stat.
desk_queue_track() {
	local base="$1" f name b back fresh=0
	shift
	for f in "$@"; do
		name="${f##*/}" back=0
		for b in ${DESK_QUEUE_BACK[@]+"${DESK_QUEUE_BACK[@]}"}; do
			[ "$b" = "$name" ] && back=1
		done
		if [ "$back" = 1 ]; then
			printf '%s\n' "$name" >> "$base.again"
		else
			fresh=$((fresh + 1))
		fi
	done
	if [ "$fresh" -gt 0 ]; then
		printf '%s\n' "${base##*/}" >> "${base%/*}/pending"
	else
		: > "$base.ack"
	fi
}

# desk_queue_ack <session id>: acknowledges the deliveries the session's
# pending file names, the ones the model has now responded to (it called a
# tool, or its turn finished). The file is claimed by rename first, so a
# delivery made meanwhile is listed in a new one and not acknowledged by
# this call.
desk_queue_ack() {
	local arch="$DESK_QUEUE_DIR/.delivered/$1" stamp
	mv "$arch/pending" "$arch/pending.$$" 2> /dev/null || return 0
	while IFS= read -r stamp; do
		[ -f "$arch/$stamp.txt" ] && desk_queue_mark "$arch/$stamp"
	done < "$arch/pending.$$"
	rm -f "$arch/pending.$$"
	return 0
}

# desk_queue_putback <session id> <delivery path without extension> [all]:
# moves a delivery's messages from <stamp>.msgs back into the session's
# queue, adding their names to DESK_QUEUE_BACK. Without "all", messages an
# earlier put-back already returned (named in <stamp>.again) stay. The
# delivery is acknowledged once everything has moved; on a failure it is
# not, one line goes to stderr and <stamp>.failed records it. The stamp has
# left `pending` by then, which is what stops further automatic attempts.
desk_queue_putback() {
	local sid="$1" stamp="$2" f name again="" failed=0
	[ -d "$stamp.msgs" ] || { desk_queue_mark "$stamp"; return 0; }
	[ -z "${3:-}" ] && [ -f "$stamp.again" ] && again="$(< "$stamp.again")"
	mkdir -p "$DESK_QUEUE_DIR/$sid" 2> /dev/null || failed=1
	if [ "$failed" = 0 ]; then
		for f in "$stamp.msgs"/*.json; do
			[ -f "$f" ] || continue
			name="${f##*/}"
			case $'\n'"$again"$'\n' in *$'\n'"$name"$'\n'*) continue ;; esac
			if mv -n "$f" "$DESK_QUEUE_DIR/$sid/" 2> /dev/null; then
				DESK_QUEUE_BACK+=("$name")
			else
				failed=1
			fi
		done
	fi
	if [ "$failed" = 1 ]; then
		printf 'session-queue: could not put back the messages delivered at %s; desk-queue redeliver restores them\n' "${stamp##*/}" >&2
		{ : > "$stamp.failed" && touch -r "$stamp.txt" "$stamp.failed"; } 2> /dev/null
		return 1
	fi
	rmdir "$stamp.msgs" 2> /dev/null
	desk_queue_mark "$stamp"
}

# desk_queue_unfinished <session id> <grace seconds>: puts back the
# deliveries in the session's pending file that nothing acknowledged, oldest
# first, so the turn starting now is delivered them with its own messages.
# The names of what came back are left in DESK_QUEUE_BACK. A delivery stays
# pending until a full second more than <grace> has passed since its stamp,
# since stamps are whole seconds: a prompt a moment after a delivery belongs
# to the same turn, whichever side of a clock second it falls on. A
# pending.<pid> left more than ten seconds ago by a hook that died is folded
# back into pending first. Returns 1 when nothing came back.
desk_queue_unfinished() {
	local arch="$DESK_QUEUE_DIR/.delivered/$1" stamp now left mtime
	DESK_QUEUE_BACK=()
	now="${DESK_NOW:-$(date +%s)}"
	for left in "$arch"/pending.*; do
		[ -f "$left" ] || continue
		mtime="$(stat -c %Y "$left" 2> /dev/null || stat -f %m "$left" 2> /dev/null)" || continue
		[ $((now - mtime)) -gt 10 ] || continue
		cat "$left" >> "$arch/pending" 2> /dev/null && rm -f "$left"
	done
	mv "$arch/pending" "$arch/pending.$$" 2> /dev/null || return 1
	while IFS= read -r stamp; do
		[[ "$stamp" =~ ^[0-9]+-[0-9]+$ ]] && [ -f "$arch/$stamp.txt" ] && [ ! -f "$arch/$stamp.ack" ] || continue
		if [ $((now - ${stamp%%-*})) -le "$2" ]; then
			printf '%s\n' "$stamp" >> "$arch/pending"
		else
			desk_queue_putback "$1" "$arch/$stamp"
		fi
	done < "$arch/pending.$$"
	rm -f "$arch/pending.$$"
	[ "${#DESK_QUEUE_BACK[@]}" -gt 0 ]
}

# desk_queue_redeliver <session id>: puts the session's latest delivery back
# in its queue and prints "<count> <epoch it was delivered>"; returns 1 when
# that delivery has nothing to put back. Only the newest .txt counts, so
# once its .msgs is emptied a second call finds nothing rather than an older
# delivery. Works on an acknowledged delivery too.
desk_queue_redeliver() {
	local sid="$1" stamp f
	stamp="$(desk_queue_latest "$sid")" || return 1
	[ -d "$stamp.msgs" ] || return 1
	DESK_QUEUE_BACK=()
	desk_queue_putback "$sid" "$stamp" all
	[ "${#DESK_QUEUE_BACK[@]}" -gt 0 ] || return 1
	f="${stamp##*/}"
	printf '%s %s\n' "${#DESK_QUEUE_BACK[@]}" "${f%%-*}"
}

# desk_queue_has_from <session id> <from>: whether a message from that
# sender waits there.
desk_queue_has_from() {
	local f
	while IFS= read -r f; do
		jq -e --arg f "$2" '.from == $f' "$f" > /dev/null 2>&1 && return 0
	done < <(desk_queue_files "$1")
	return 1
}

# desk_queue_render <token> <message file>...: the messages as a session is
# shown them, each between two lines carrying <token>, which the text
# around them names: a message cannot end its own quotation without it.
desk_queue_render() {
	local token="$1"
	shift
	jq -rn --arg k "$token" '
		[inputs] | length as $n | to_entries[]
		| (.key + 1) as $i | .value
		| "--- queued message \($i) of \($n) [\($k)], from \(.from | gsub("[\\r\\n\\t]+"; " ") | .[0:80]), queued \(.at | strflocaltime("%a %d %b %H:%M")) ---\n"
		  + (.text | sub("\\s+$"; "")) + "\n--- end of queued message \($i) [\($k)] ---\n"' "$@"
}
