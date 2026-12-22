#!/usr/bin/env bash
# Whether a live session can be restarted in place: idle with nothing
# running, in a tab that a prompt outlives. claude/restart-session.sh refuses
# on these, and claude/session-stale.sh offers a restart only where they
# pass, so the two never disagree about which sessions qualify.
#
# On Linux the prompt check also asks that claude was started by the `claude`
# shell function (restartable_wrapped), the one that resumes it afterwards.
#
# Sourced. The caller sets CONFIG_DIR (the session's config dir, no trailing
# slash), and may set $RESTART_SESSION_PS (a command printing `pid ppid args`
# for every process, default ps), $RESTART_SESSION_QUIET_MINS (default 5)
# and $RESTART_SESSION_FORCE (restart over running subagents).
# Each check returns 0 when it passes, else 1 with the reason in
# $restartable_why.
set -u

# Set to 1 by the caller after sourcing, never exported, when the user agreed
# to stop sessions as they are (ghostty-update --force): restartable_idle
# then passes. A shell variable rather than the environment, so it reaches
# only that run's checks, never a process it starts (Ghostty relaunched, a
# session resumed) and through them a later restart.
unset restartable_force
restartable_force=""

# What a restart types after the resume, and how a later restart of the same
# tab knows a prompt follows the session.
RESTARTABLE_HANDOVER="; exec /bin/zsh -il"

# How a restart gets the resume into the session's shell: `tab` types it into
# the tab through the tab helper (macOS, where Hammerspoon can); `marker`
# (Linux, where nothing outside Ghostty can type into a tab) leaves a marker
# for the shell's `claude` function (.shellrc) to find once claude has ended,
# which then runs the resume itself. $RESTART_SESSION_MODE overrides, for
# tests.
restartable_mode() {
	case "${RESTART_SESSION_MODE:-}" in
		tab | marker) echo "$RESTART_SESSION_MODE" ;;
		*) if [ "$(uname)" = Linux ]; then echo marker; else echo tab; fi ;;
	esac
}

# Where markers live: the same expression as `__claude-restart-cmd` in
# .shellrc, which reads them, and desk-surface/hook.mjs, which reports it to
# the desk surface for its own restarts.
restartable_marker_dir() { echo "${CLAUDE_RESTART_DIR:-${XDG_RUNTIME_DIR:-/tmp}/claude-restart}"; }

# restartable_wrapped <pid>: marker mode only. The process was started by the
# `claude` function of the interactive shell that is its parent, which is the
# one that will find the marker: the function puts that shell's pid in the
# process's environment (__CLAUDE_FN_SHELL). Needs $procs loaded.
restartable_wrapped() {
	local want have
	want="$(parent_of "$1")"
	have="$(tr '\0' '\n' < "/proc/$1/environ" 2> /dev/null | sed -n 's/^__CLAUDE_FN_SHELL=//p' | head -n 1)"
	[ -n "$want" ] && [ "$have" = "$want" ] && return 0
	restartable_why="it was not started through the \`claude\` shell function, or was started before restarts worked this way, so nothing in its shell can resume it: exit it and resume it once by hand, and restarts work from then on"
	return 1
}

# Loads the process table into $procs; 1 when it cannot be listed.
restartable_procs() {
	procs="$("${RESTART_SESSION_PS:-ps}" -A -ww -o pid= -o ppid= -o args= 2> /dev/null)"
}
args_of() { awk -v p="$1" '$1 == p { $1 = ""; $2 = ""; sub(/^  /, ""); print; exit }' <<< "$procs"; }
parent_of() { awk -v p="$1" '$1 == p { print $2; exit }' <<< "$procs"; }

# A shell's argv: its name (a login shell's with a leading -), then option
# words. One running a command has a `c` among them; an interactive one has
# none and nothing after them.
is_shell() {
	local first="${1%% *}"
	first="${first#-}"
	case "${first##*/}" in zsh | bash | sh) return 0 ;; esac
	return 1
}
runs_command() {
	local word words
	read -r -a words <<< "$1"
	for word in "${words[@]:1}"; do
		case "$word" in
			--*) ;;
			-*c*) return 0 ;;
			-*) ;;
			*) return 0 ;;
		esac
	done
	return 1
}
interactive_shell() { is_shell "$1" && ! runs_command "$1"; }

restartable_shq() { printf "'%s'" "${1//\'/\'\\\'\'}"; }
restartable_mtime() { stat -c %Y "$1" 2> /dev/null || stat -f %m "$1" 2> /dev/null; }

# restartable_subagents <pidfile> [subagents-dir...]: no subagent is running
# under a subagents dir given: none whose meta file lacks `finished: true`
# wrote in the last $RESTART_SESSION_QUIET_MINS minutes, and none this process started has a
# `<agent>.meta.json` without `finished: true` and a write to it or its
# transcript in the last two hours. That catches a background subagent
# waiting on a long model call, when nothing is written for minutes. The
# bound is there because a subagent that was stopped or failed is left
# unfinished too: plenty here are, their transcripts untouched for days. One
# an earlier process left predates this process's start and does not count
# either. When some are running, $restartable_why says how many, how long
# since the last of them wrote, and what the first few are for (the
# description in their meta file, else their file's name);
# $restartable_agents names all of them, a line each.
restartable_subagents() {
	local pidfile=$1 quiet="${RESTART_SESSION_QUIET_MINS:-5}" now bound started dir kind f key m j desc age
	local seen=$'\n' n=0 newest=0 names=""
	shift
	now=$(date +%s)
	bound=$((now - 7200))
	# A pidfile that is gone (its claude ended since it was looked up) gives
	# jq nothing to read: count from 0, as one without a start time does.
	started="$(jq -r '.startedAt // 0' "$pidfile" 2> /dev/null)"
	started=$((${started:-0} / 1000))
	for dir in "$@"; do
		[ -d "$dir" ] || continue
		while IFS=$'\t' read -r kind f; do
			[ -n "$f" ] || continue
			key="${f%.meta.json}"
			key="${key%.jsonl}"
			m="$(restartable_mtime "$f")"
			j="$(restartable_mtime "$key.jsonl")"
			[ "${j:-0}" -gt "${m:-0}" ] && m="$j"
			m="${m:-0}"
			if [ "$kind" = unfinished ] && { [ "$m" -lt "$started" ] || [ "$m" -lt "$bound" ]; }; then
				continue
			fi
			# A subagent writes its last lines as it finishes, so a recent write
			# from one whose meta file says finished is not a running one.
			if [ "$kind" = recent ] && [ "$(jq -r '.finished // false' "$key.meta.json" 2> /dev/null)" = true ]; then
				continue
			fi
			[ "$m" -gt "$newest" ] && newest=$m
			case "$seen" in *$'\n'"$key"$'\n'*) continue ;; esac
			seen="$seen$key"$'\n'
			n=$((n + 1))
			[ "$n" -le 3 ] || continue
			desc="$(jq -r '.description // empty | gsub("\\s+"; " ") | .[0:60]' "$key.meta.json" 2> /dev/null)"
			names="${names:+$names; }${desc:-$(basename "$key")}"
		done < <(
			find "$dir" -type f -mmin "-$quiet" 2> /dev/null | sed $'s/^/recent\t/'
			find "$dir" -maxdepth 1 -name '*.meta.json' \
				-exec jq -r 'select(.finished != true) | "unfinished\t" + input_filename' {} + 2> /dev/null
		)
	done
	restartable_agents="$(sed 's|.*/||; /^$/d' <<< "$seen")"
	[ "$n" -gt 0 ] || return 0
	age=$((now - newest))
	if [ "$age" -lt 120 ]; then age="$((age > 0 ? age : 0))s"; else age="$((age / 60)) min"; fi
	[ "$n" -le 3 ] || names="$names; +$((n - 3)) more"
	restartable_why="$n subagent$([ "$n" -eq 1 ] || echo s) active, last write $age ago ($names)"
	return 1
}

# restartable_shell <pid>: the process has no shell of its own running: a
# child `<shell> -c source <config dir>/shell-snapshots/snapshot-…`, how
# Claude Code runs a Bash call, in the foreground or the background. Needs
# $procs loaded. One found is in $restartable_shell_pid.
restartable_shell() {
	local running
	running="$(awk -v p="$1" -v pat=" -c source $CONFIG_DIR/shell-snapshots/snapshot-" \
		'$2 == p && index($0, pat) { print $1 }' <<< "$procs" | head -n 1)"
	[ -n "$running" ] || return 0
	restartable_shell_pid="$running"
	restartable_why="it is running a shell command (pid $running)"
	return 1
}

# restartable_idle <pid> <pidfile> [subagents-dir...]: its pid file's status
# is idle; it has no shell of its own running (restartable_shell); and no
# subagent is running under a subagents dir given
# (restartable_subagents). With $RESTART_SESSION_FORCE set the subagents are
# not looked at: the user has seen what a restart ends and asked for it
# anyway. Other children, the MCP servers, do not count. Needs $procs
# loaded.
restartable_idle() {
	local pid=$1 pidfile=$2 state
	shift 2
	state="$(jq -r '.status // empty' "$pidfile" 2> /dev/null)"
	if [ -z "$state" ]; then
		restartable_why="no status in its pid file ($pidfile)"
		return 1
	fi
	# Asked from a command the session itself is running (restart-self.sh's
	# first press): its own status and shell are the asker, and are gone by
	# the time a restart acts.
	if [ -n "${RESTARTABLE_FROM_INSIDE:-}" ]; then
		state=idle
	fi
	[ -n "$restartable_force" ] && return 0
	if [ "$state" != idle ]; then
		restartable_why="not idle: its status is $state"
		return 1
	fi
	if [ -z "${RESTARTABLE_FROM_INSIDE:-}" ] && ! restartable_shell "$pid"; then
		restartable_why="not idle: $restartable_why"
		return 1
	fi
	if [ $# -gt 0 ] && [ -z "${RESTART_SESSION_FORCE:-}" ] && ! restartable_subagents "$pidfile" "$@"; then
		restartable_why="not idle: $restartable_why"
		return 1
	fi
	return 0
}

# restartable_schedules <pidfile> [transcript...]: nothing is scheduled in
# the process itself, which a restart would lose: a ScheduleWakeup still to
# fire, or a CronCreate that is not durable and not deleted, recurring or
# still to fire, made since this process started. Read from the tool
# results in its transcripts, so one made any other way goes unseen. That a
# CronDelete names its cron by `input.id` is assumed: no transcript here
# had one to read. What was found is in $restartable_scheduled.
restartable_schedules() {
	local pidfile=$1 since t found
	shift
	since="$(jq -r '.startedAt // 0' "$pidfile" 2> /dev/null)"
	for t in "$@"; do
		[ -f "$t" ] || continue
		found="$(grep -E '"(scheduledFor|nextFireAt)"|"name":"CronDelete"' "$t" 2> /dev/null \
			| jq -rs --argjson since "${since:-0}" --argjson now "$(($(date +%s) * 1000))" '
				def at: (.timestamp // "" | sub("\\.[0-9]+Z$"; "Z") | (fromdateiso8601? // 0)) * 1000;
				map(select(at >= $since)) as $recs
				| [$recs[] | .message.content[]? | objects | select(.type == "tool_use" and .name == "CronDelete") | .input.id] as $deleted
				| [$recs[] | .toolUseResult? | objects
					| if has("scheduledFor") then
						select(.scheduledFor > $now) | "a wakeup due at \(.scheduledFor / 1000 | floor | strflocaltime("%H:%M"))"
					elif has("nextFireAt") and .durable != true then
						select(.id as $i | $deleted | index($i) | not)
						| select(.recurring == true or .nextFireAt > $now)
						| "a session cron (\(.humanSchedule // .id))"
					else empty end][0] // empty' 2> /dev/null)"
		if [ -n "$found" ]; then
			restartable_scheduled="$found"
			restartable_why="it has $found scheduled in the process, which a restart would lose"
			return 1
		fi
	done
	return 0
}

# restartable_argv <pid>: the process's exact argv, a NUL after each word:
# /proc on Linux, KERN_PROCARGS2 on macOS (proc-argv.py), or the command in
# $RESTART_SESSION_ARGV, given the pid. Fails when it cannot be read.
restartable_argv() {
	if [ -n "${RESTART_SESSION_ARGV:-}" ]; then
		"$RESTART_SESSION_ARGV" "$1"
	elif [ -r "/proc/$1/cmdline" ]; then
		cat "/proc/$1/cmdline"
	else
		python3 -I "$(dirname "${BASH_SOURCE[0]}")/proc-argv.py" "$1"
	fi
}

# restartable_flags <pid> <cwd>: the flags claude was started with that a
# resume should carry, from its exact argv, into $restartable_carry as
# words quoted for a shell (empty when there are none). Each word is read
# against the options below, with their arities as `claude --help` gives
# them, so a value and a prompt are never mistaken for an option.
#   Left out, since the resume supplies its own: a leading `--settings
#   <file>`, which the user's `claude` function adds; `--plugin-dir
#   $DESK_SURFACE_PLUGIN`, which the function adds in a desk surface slot;
#   -n/--name <name>; -r/--resume [value]; --session-id <id>;
#   -c/--continue; --fork-session; and the prompt, any word that is not an
#   option or an option's value, or after `--`.
#   Carried: --model, --effort, --fallback-model, --permission-mode (but see
#   below), --add-dir <directories...>, --verbose, --ide, --chrome and
#   --no-chrome.
# Refused (returns 1, why in $restartable_why): an argv that cannot be read;
# any other option, which a resume would silently drop; an --add-dir value
# that is not an existing directory from <cwd>; and, whatever else the argv
# says, a flag that bypasses permissions or may: --dangerously-skip-
# permissions, --allow-dangerously-skip-permissions, --permission-mode
# bypassPermissions, and a --settings or --agent passed by hand, whose file
# a resume reads again as it is then and which can set a permission mode.
# A restart never passes those on its own: the user passes them again by
# hand.
restartable_flags() {
	local cwd=$2 word name val has_val i n words=()
	local skip=""
	while IFS= read -r -d '' word; do
		if [ -n "$skip" ]; then
			skip=""
			[ "$word" = "${DESK_SURFACE_PLUGIN:-}" ] && continue
			words+=(--plugin-dir)
		fi
		if [ "$word" = --plugin-dir ] && [ -n "${DESK_SURFACE_PLUGIN:-}" ]; then
			skip=1
			continue
		fi
		words+=("$word")
	done < <(restartable_argv "$1" 2> /dev/null)
	[ -z "$skip" ] || words+=(--plugin-dir)
	n=${#words[@]}
	if [ "$n" -eq 0 ]; then
		restartable_why="its argv could not be read, so the flags it was started with are unknown"
		return 1
	fi
	restartable_carry=""
	_rf_carry() { restartable_carry="${restartable_carry:+$restartable_carry }$1"; }
	_rf_at() { case "$1" in /*) [ -e "$1" ] ;; *) [ -e "$cwd/$1" ] ;; esac; }
	_rf_bypass() {
		restartable_why="it was started with $1, which bypasses permissions and a restart never passes on; restart it by hand"
		return 1
	}
	# The next word as the value, unless an = gave one.
	_rf_take() {
		[ -n "$has_val" ] && return 0
		if [ "$i" -ge "$n" ]; then
			restartable_why="its $name has no value"
			return 1
		fi
		val="${words[$i]}" has_val=1
		i=$((i + 1))
	}
	i=1
	[ "${words[1]:-}" = --settings ] && i=3
	while [ "$i" -lt "$n" ]; do
		word="${words[$i]}"
		i=$((i + 1))
		name="$word" val="" has_val=""
		if [[ "$word" == --*=* ]]; then
			name="${word%%=*}" val="${word#*=}" has_val=1
		fi
		case "$name" in
			--)
				break ;;
			-n | --name) _rf_take || return 1 ;;
			-r | --resume)
				if [ -z "$has_val" ] && [ "$i" -lt "$n" ] && [[ "${words[$i]}" != -* ]]; then i=$((i + 1)); fi ;;
			--session-id) _rf_take || return 1 ;;
			-c | --continue | --fork-session) ;;
			--dangerously-skip-permissions | --allow-dangerously-skip-permissions)
				_rf_bypass "$name"
				return 1 ;;
			--permission-mode)
				_rf_take || return 1
				if [ "$val" = bypassPermissions ]; then
					_rf_bypass "--permission-mode $val"
					return 1
				fi
				_rf_carry "$name $(restartable_shq "$val")" ;;
			--model | --effort | --fallback-model)
				_rf_take || return 1
				_rf_carry "$name $(restartable_shq "$val")" ;;
			--settings | --agent)
				restartable_why="it was started with $name by hand, which a resume would read again as it is now and which can set permissions; restart it by hand"
				return 1 ;;
			--add-dir)
				if [ -z "$has_val" ]; then
					[ "$i" -lt "$n" ] && [[ "${words[$i]}" != -* ]] || {
						restartable_why="its --add-dir has no directory"
						return 1
					}
				fi
				# The = form takes its one value, as commander parses it; the
				# spaced form takes every word up to the next option.
				local one="$has_val"
				_rf_carry --add-dir
				while :; do
					if [ -z "$has_val" ]; then
						[ -z "$one" ] && [ "$i" -lt "$n" ] && [[ "${words[$i]}" != -* ]] || break
						val="${words[$i]}"
						i=$((i + 1))
					fi
					has_val=""
					if ! _rf_at "$val"; then
						restartable_why="its --add-dir $val is not a directory a restart can find"
						return 1
					fi
					_rf_carry "$(restartable_shq "$val")"
				done ;;
			--verbose | --ide | --chrome | --no-chrome) _rf_carry "$name" ;;
			-*)
				restartable_why="it was started with $name, which a resume would drop; restart it by hand"
				return 1 ;;
			*) ;;
		esac
	done
	return 0
}

# restartable_prompt <pid>: the tab is left at a prompt when claude ends:
# claude's own shell is an interactive one, the command typed into one, or
# the form a restart types. A tab whose only shell is the one running
# claude, which tabs opened before desk-open-tab.sh left a prompt have,
# closes with it. Needs $procs loaded.
restartable_prompt() {
	local parent parent_args grand_args
	parent="$(parent_of "$1")"
	parent_args="$(args_of "$parent")"
	grand_args="$(args_of "$(parent_of "$parent")")"
	if interactive_shell "$parent_args"; then
		:
	elif is_shell "$parent_args" && [[ "$parent_args" == *"$RESTARTABLE_HANDOVER" ]]; then
		:
	elif is_shell "$parent_args" && interactive_shell "$grand_args"; then
		:
	else
		restartable_why="its tab would close with it: no shell in the tab outlives claude (${parent_args:-no parent})"
		return 1
	fi
	# In marker mode that shell must also be the one that will find the marker.
	[ "$(restartable_mode)" = tab ] || restartable_wrapped "$1"
}
