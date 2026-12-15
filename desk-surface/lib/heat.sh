#!/usr/bin/env bash
# What the server needs to tell a resting session's warmth (lib/heat.mjs):
# whether it runs work of its own in the background, by the checks a
# restart goes by (claude/desk-lib/restartable.sh: a shell of its own, a
# subagent, a wakeup or a session cron in its process), and its prompt
# cache's clock (claude/desk-lib/cache-clock.sh, the follow pass's rule).
# One run for every session asked about, so the checks run as they do for a
# restart and the cache is judged as the follow pass judges it.
#
#   heat.sh <desk-lib dir> [<desk id> <config dir> <claude pid|-> <transcript|->]...
#
# One line per session, tab-separated:
#   <desk id> <kind: shell | subagents | schedule | -> <why|-> <last call epoch|-> <lifetime secs|->
set -u
lib=$1
shift
# shellcheck source=../../claude/desk-lib/restartable.sh
. "$lib/restartable.sh"
# shellcheck source=../../claude/desk-lib/cache-clock.sh
. "$lib/cache-clock.sh"
restartable_procs || procs=""

while [ $# -ge 4 ]; do
	id=$1 CONFIG_DIR=${2%/} pid=$3 transcript=$4
	shift 4
	[ "$transcript" = - ] && transcript=""
	pidfile="$CONFIG_DIR/sessions/$pid.json"
	kind=- why=-
	restartable_why=""
	# Without a process (gone with the holder) nothing runs.
	if [ "$pid" = - ]; then
		:
	elif [ -n "$procs" ] && ! restartable_shell "$pid"; then
		kind=shell why=$restartable_why
	elif [ -n "$transcript" ] && ! restartable_subagents "$pidfile" "$(dirname "$transcript")/$(basename "$transcript" .jsonl)/subagents"; then
		kind=subagents why=$restartable_why
	elif [ -n "$transcript" ] && ! restartable_schedules "$pidfile" "$transcript"; then
		kind=schedule why=$restartable_why
	fi
	at="" ttl=""
	read -r at ttl < <(desk_cache_clock "$transcript")
	printf '%s\t%s\t%s\t%s\t%s\n' "$id" "$kind" "${why//$'\t'/ }" "${at:--}" "${ttl:--}"
done
