# shellcheck shell=bash
# Sourced, never run: when a session's prompt cache was last refreshed and
# for how long, read from the end of its transcript. The follow pass
# (desk_follow_cache_cold in follow.sh) decides by it whether a message
# would start a turn on a cold cache, and the desk surface whether a card
# shows a session as warm or cold, so the two never disagree.
#
# Every model call a session makes refreshes its cache, whoever started the
# turn, so the clock runs from its last assistant record (not a subagent's,
# not a synthetic one). The lifetime is the one its last cache write used
# (`usage.cache_creation`): five minutes when any of it went to the
# five-minute cache, an hour when it all went to the one-hour one, and an
# hour when no record says.

# desk_cache_clock <transcript path>: "<epoch of the last call> <lifetime
# seconds>", or nothing when there is no transcript or no assistant record
# near its end.
desk_cache_clock() {
	local file="$1"
	[ -n "$file" ] && [ -f "$file" ] || return 0
	tail -c 4000000 "$file" 2> /dev/null | rg -N '"type":"assistant"' | tail -n 200 | jq -rRn '
		[inputs | fromjson? | select(.type == "assistant" and .isSidechain != true and .message.model != "<synthetic>" and .timestamp != null)]
		| if length == 0 then empty else
			(last | .timestamp | sub("\\.[0-9]+"; "") | fromdateiso8601) as $at
			| ([.[] | .message.usage.cache_creation // empty
				| if (.ephemeral_5m_input_tokens // 0) > 0 then 300 elif (.ephemeral_1h_input_tokens // 0) > 0 then 3600 else empty end]
				| last // 3600) as $ttl
			| "\($at) \($ttl)" end' 2> /dev/null
}

# A minute is taken off the lifetime for the time a send takes to start a
# turn: a cache this close to its end counts as cold.
DESK_CACHE_MARGIN_SECS=60

# desk_cache_cold <transcript path> <now> [<lifetime minutes>]: whether a
# turn started now would find the cache expired. A lifetime given replaces
# the cache's own. Unknown (no transcript, no assistant record) counts as
# cold.
desk_cache_cold() {
	local file="$1" now="$2" minutes="${3:-}" at ttl
	read -r at ttl < <(desk_cache_clock "$file")
	[ -n "${at:-}" ] || return 0
	[ -z "$minutes" ] || ttl=$((minutes * 60))
	[ $((now - at)) -ge $((ttl - DESK_CACHE_MARGIN_SECS)) ]
}
