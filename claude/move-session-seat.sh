#!/usr/bin/env bash
# Moves a Claude Code session to another seat of the work account (when the
# seat it is on is out of usage, say) and carries on with it there: one
# command for the whole move.
#
# Usage: move-session-seat.sh [--end] [--desk <desk id>] [--new <id>] [--prompt <text>] <session id|name> <seat>
#   <seat> is 1 (~/.claude-work) or n (~/.claude-work-<n>).
#   --end   ends the session first when it is live, idle and hosted by the
#           desk surface; without it a live session is refused.
#   --desk  the desk terminal to resume it in, for a session already ended
#           there by hand.
#   --prompt  typed into the session as its next message once the move is
#           finished and it sits idle at an empty prompt in the desk, so a
#           session that moved itself carries on without the user. Say in
#           the text that the move typed it.
#   --new   the new id a move resumed by hand already gave it (one made
#           before this script finished moves, its transcript copied and
#           the original left as <id>.jsonl.moved-to-<seat>): skips to
#           step 5, after checking the new transcript is forkedFrom it.
#
# What Claude Code does on such a resume (2.1.35x). It looks for the
# session in its own config dir only, so the transcript has to be on the
# target seat first. When the transcript's owner (its `session-owner`
# records: account and organization) is not the seat's login, it copies the
# session into a NEW id, saying "Copied to <account> ... The original stays
# with <account>": the new transcript holds only what came since the last
# compaction, each record marked `forkedFrom` the old id, and is named after
# its first prompt plus " (Branch)", not the session's name. A seat whose
# login is the same account and organization resumes the old id as itself.
#
# The steps, each skipped when already done, so a run cut short is finished
# by running the same command again:
#  1. A live session: refused, or with --end ended as the desk would restart
#     it: idle by its pid file and with nothing running (desk-lib/
#     restartable.sh: no shell of its own, subagent or pending schedule),
#     and its prompt box empty on the desk's screen reading; then SIGTERM.
#     Only a session the desk hosts is ended: in a Ghostty tab there is no
#     box to read and no shell to type the resume into (/exit it instead).
#  2. Its transcript, its directory beside it (subagents, tool results,
#     custom-title.json) and its file history are moved to the same paths
#     under the target seat, and the move is recorded as pending in the
#     alias file (desk-lib/session-aliases.sh). Moved, not copied: the old
#     id's transcript is the session's full history and stays there,
#     searchable as <seat>/projects/<slug>/<id>.jsonl and listed by the
#     reader, once.
#  3. The resume: typed into its desk terminal's shell, once that shell is
#     back at its prompt (`cd <cwd> && CLAUDE_CONFIG_DIR=<seat> claude
#     --name <name> --resume <id>`, as the desk's own restart types). The
#     name (a user-set one) is what Remote Control titles the session by:
#     without it a new id is registered there as "Chat on <host>" or under
#     a title taken from a message, and a /rename made before Remote
#     Control connects does not change that. <cwd> is the
#     directory of the project its transcript is filed under, not where
#     its shell has since wandered: Claude Code files the resumed session
#     under the directory it starts in, and loads that directory's
#     instructions and permission rules. A session outside
#     the desk gets the command printed, and the move is finished by running
#     this again after resuming it (exit 4 until then).
#  4. Which session came up: a new transcript on the target seat, made since
#     the move, whose records are `forkedFrom` the old id; or the old id
#     itself live there, idle at its prompt. Claude Code first asks which
#     account continues it ("This session belongs to another organization":
#     Exit, Change login, Copy to <account> and continue, Continue and don't
#     ask again; in a short terminal only the first two show), and then to
#     confirm the copy (Continue, Go Back). In the desk this answers both:
#     it steps to "Copy to ... and continue" and to "Continue", reading the
#     screen before each key, since running the move is the user's word for
#     the copy. The session is live under its old id while the dialog
#     shows, so that alone is not taken for a resume. It waits up to
#     $MOVE_SESSION_WAIT_SECS (default 120).
#  5. For a new id: when the reader does not show the old name on it, the
#     name is given back by typing `/rename <name>` once the session is idle
#     at an empty prompt in the desk, else the command to type is printed;
#     everything keyed by session id moves to the new id: the follow list
#     and the follow pass's state
#     (under the follow pass's lock), and the session queue's waiting
#     messages and deliveries. The desk's own records follow the session by
#     its hooks. Then the alias old id -> new id is recorded, which
#     session-status.sh resolve, desk-follow and desk-queue follow.
#
# Run with --end from inside the session it moves, it starts itself again
# detached (a session of its own, output in
# ~/.local/state/claude/move-session-seat-<id>.log) and returns at once:
# the detached run waits up to $MOVE_SESSION_SELF_WAIT_SECS (default 300)
# for the turn to end and the session to sit idle at an empty prompt, then
# moves it as above.
#
# Refused: an id that is not a session's, a live session without --end (or
# one --end cannot end), a session the reader reports twice, a transcript
# under more than one seat, and a session already on that seat with no move
# pending (the resume command is printed).
#
# Exit 0 when moved and finished, 1 refused or failed, 2 usage, 4 moved but
# not finished (the resume is not seen yet): run it again.
#
# Overrides (tests): $HOME, $DESK_READER, $DESK_SURFACE_CLI,
# $RESTART_SESSION_PS, $CLAUDE_SESSION_ALIASES, $DESK_STATE_DIR,
# $DESK_LOCK_ROOT, $DESK_FOLLOW_FILE, $DESK_FOLLOW_STATE_FILE,
# $DESK_QUEUE_DIR, $MOVE_SESSION_WAIT_SECS, $MOVE_SESSION_GRACE_SECS
# (default 10), $MOVE_SESSION_POLL_SECS (default 1),
# $MOVE_SESSION_SELF_WAIT_SECS, $MOVE_SESSION_DETACH (the command that
# detaches the run, default a perl setsid).
set -u

script_dir() {
	local src="${BASH_SOURCE[0]}" dir
	while [ -h "$src" ]; do
		dir="$(cd -P "$(dirname "$src")" && pwd)"
		src="$(readlink "$src")"
		[[ "$src" != /* ]] && src="$dir/$src"
	done
	cd -P "$(dirname "$src")" && pwd
}
HERE="$(script_dir)"
# shellcheck source=desk-lib/common.sh
source "$HERE/desk-lib/common.sh"
# shellcheck source=desk-lib/lock.sh
source "$HERE/desk-lib/lock.sh"
# shellcheck source=desk-lib/follow.sh
source "$HERE/desk-lib/follow.sh"
# shellcheck source=desk-lib/restartable.sh
source "$HERE/desk-lib/restartable.sh"
# shellcheck source=desk-lib/desk-surface.sh
source "$HERE/desk-lib/desk-surface.sh"

READER="${DESK_READER:-session-status.sh}"
WAIT="${MOVE_SESSION_WAIT_SECS:-120}"
GRACE="${MOVE_SESSION_GRACE_SECS:-10}"
POLL="${MOVE_SESSION_POLL_SECS:-1}"
SELF_WAIT="${MOVE_SESSION_SELF_WAIT_SECS:-300}"
UUID_RE='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

die() {
	printf 'move-session-seat: %s\n' "$1" >&2
	exit "${2:-1}"
}
say() { printf '%s\n' "$1"; }

end="" desk="" adopt="" prompt=""
while [ $# -gt 0 ]; do
	case "$1" in
		--end) end=1; shift ;;
		--new) [ $# -ge 2 ] || die "--new needs a session id" 2; adopt="$2"; shift 2 ;;
		--prompt) [ $# -ge 2 ] || die "--prompt needs a text" 2; prompt="$2"; shift 2 ;;
		--desk) [ $# -ge 2 ] || die "--desk needs a desk id" 2; desk="$2"; shift 2 ;;
		--*) die "unknown option $1" 2 ;;
		*) break ;;
	esac
done
[ $# -eq 2 ] || die "usage: move-session-seat.sh [--end] [--desk <desk id>] [--new <session id>] <session id|name> <seat: 1, 2, ...>" 2
[ -z "$adopt" ] || [[ "$adopt" =~ $UUID_RE ]] || die "--new takes a full session id" 2
token="$1" seat="$2"
[[ "$seat" =~ ^[0-9]+$ ]] || die "seat is a number: 1 for ~/.claude-work, n for ~/.claude-work-n" 2

seat_dir() { if [ "$1" = 1 ]; then printf '%s' "$HOME/.claude-work"; else printf '%s' "$HOME/.claude-work-$1"; fi; }
seat_label() { # config dir -> w1, w2, ...
	case "${1##*/}" in
		.claude-work) printf 'w1' ;;
		.claude-work-*) printf 'w%s' "${1##*/.claude-work-}" ;;
		*) printf '%s' "${1##*/}" ;;
	esac
}
target="$(seat_dir "$seat")"
[ -d "$target" ] || die "$target does not exist (run install_symlinks.sh and log in there first)"
# The session's name as --name on the resume, which is what Remote Control
# titles the session by: a cross-organization copy is otherwise registered
# under a title Claude Code picks, whatever /rename says locally.
name_flag() {
	[ -n "${name:-}" ] && [[ "$name" != *[[:cntrl:]]* ]] && printf ' --name %s' "$(restartable_shq "$name")"
}
resume_cmd() { # cwd id
	printf 'cd %q && claude-work%s%s --resume %s' "${1:-<its directory>}" "$([ "$seat" = 1 ] || printf -- '-%s' "$seat")" "$(name_flag)" "$2"
}

all=""
refresh() { all="$("$READER" < /dev/null 2> /dev/null)" || die "the session reader ($READER) failed"; }
entry_of() { jq -c --arg id "$1" 'select(.id == $id)' <<< "$all" 2> /dev/null; }
field() { jq -r --arg id "$1" "select(.id == \$id) | $2 // empty" <<< "$all" 2> /dev/null | head -n 1; }

# --- which session ---

refresh
if [[ "$token" =~ $UUID_RE ]]; then
	id="$token"
else
	id="$("$READER" resolve "$token" < /dev/null 2> /dev/null | jq -r '.id // empty' 2> /dev/null)"
	[ -n "$id" ] || die "no single session matches '$token'"
fi
if to="$(session_alias_follow "$id")"; then
	say "$id now goes on as $to (an alias); moving that"
	id="$to"
fi
n="$(entry_of "$id" | jq -s 'length')"
[ "$n" -le 1 ] || die "the reader reports $n entries for $id"
name="$(field "$id" 'select(.name_source == "user") | .name')"
cwd="$(field "$id" '.cwd')"
pending="$(session_aliases_json | jq -c --arg id "$id" '.pending[$id] // empty')"
on_target_live() { [ "$(field "$1" '.live')" = true ] && [ "$(field "$1" '.config_dir' | sed 's:/*$::')" = "$target" ]; }

# --- 1. a live session ---

if [ "$(field "$id" '.live')" = true ]; then
	if on_target_live "$id"; then
		[ -n "$pending" ] || die "it is already live on seat $seat"
	else
		[ -n "$end" ] || die "the session is live; pass --end to end it here while idle (in the desk), or /exit it first"
		[ "$(field "$id" '.duplicate_pids')" != true ] || die "more than one process holds this session"
		if [ "${CLAUDE_CODE_SESSION_ID:-}" = "$id" ]; then
			log="${XDG_STATE_HOME:-$HOME/.local/state}/claude/move-session-seat-$id.log"
			mkdir -p "$(dirname "$log")" || die "could not create $(dirname "$log")"
			detach=(perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127')
			[ -z "${MOVE_SESSION_DETACH:-}" ] || read -r -a detach <<< "$MOVE_SESSION_DETACH"
			(env -u CLAUDE_CODE_SESSION_ID MOVE_SESSION_SELF=1 "${detach[@]}" "$HERE/move-session-seat.sh" --end ${prompt:+--prompt "$prompt"} "$id" "$seat" \
				< /dev/null > "$log" 2>&1 &)
			say "this is the session running the command: the move runs detached once this turn has ended and the session is idle at an empty prompt (it waits up to ${SELF_WAIT}s); log: $log"
			exit 0
		fi
		pid="$(field "$id" '.pid')"
		[[ "$pid" =~ ^[0-9]+$ ]] || die "the reader gives no pid"
		comm="$(ps -o comm= -p "$pid" 2> /dev/null)"
		case "$comm" in claude | */claude) ;; *) die "pid $pid is not a claude process" ;; esac
		desk_surface_running "$id" || die "it is not hosted by the desk surface, where --end can read its prompt box and type the resume; /exit it, then run this again"
		desk="$desk_surface_id"
		CONFIG_DIR="$(field "$id" '.config_dir' | sed 's:/*$::')"
		pidfile="$CONFIG_DIR/sessions/$pid.json"
		transcript="$(field "$id" '.transcript_path')"
		[ -n "$transcript" ] || die "no transcript, so no way to tell whether subagents are running"
		box_empty() {
			desk_surface screen --id "$desk" < /dev/null 2> /dev/null | tail -n 1 \
				| jq -e '.state == "idle" and .box.empty == true' > /dev/null 2>&1
		}
		if [ -n "${MOVE_SESSION_SELF:-}" ]; then
			self_idle() {
				restartable_procs && restartable_idle "$pid" "$pidfile" "$(dirname "$transcript")/$id/subagents" \
					&& restartable_schedules "$pidfile" "$transcript" && box_empty
			}
			until_s=$((SECONDS + SELF_WAIT))
			until self_idle || [ "$SECONDS" -ge "$until_s" ]; do sleep 2; done
		fi
		restartable_procs || die "could not list processes"
		restartable_idle "$pid" "$pidfile" "$(dirname "$transcript")/$id/subagents" || die "$restartable_why"
		restartable_schedules "$pidfile" "$transcript" || die "$restartable_why"
		box_empty || die "its prompt box is not empty, or it is not at its prompt (desk terminal $desk)"
		kill -TERM "$pid" 2> /dev/null || die "could not signal pid $pid"
		until_s=$((SECONDS + GRACE))
		while kill -0 "$pid" 2> /dev/null && [ "$SECONDS" -lt "$until_s" ]; do sleep 0.2; done
		! kill -0 "$pid" 2> /dev/null || die "pid $pid survived SIGTERM for ${GRACE}s; nothing more done"
		say "ended it (pid $pid) in desk terminal $desk"
		refresh
	fi
fi

# --- 2. its files ---

src=""
for d in "$HOME/.claude-work" "$HOME"/.claude-work-[0-9]*; do
	for t in "$d"/projects/*/"$id".jsonl; do
		[ -f "$t" ] || continue
		[ -z "$src" ] || die "the transcript is under more than one seat ($src and $t)"
		src="$t"
	done
done
[ -n "$src" ] || die "no transcript for that session on any work seat"
# The directory its project is filed under, when its shell is elsewhere.
slug() { printf '%s' "$1" | sed 's/[^A-Za-z0-9]/-/g'; }
proj="$(basename "$(dirname "$src")")"
if [ "$(slug "$cwd")" != "$proj" ]; then
	while IFS= read -r c; do
		[ "$(slug "$c")" = "$proj" ] && [ -d "$c" ] && { cwd="$c"; break; }
	done < <(jq -R -r 'fromjson? | .cwd? // empty' "$src" 2> /dev/null | awk '!seen[$0]++')
fi
from="${src%/projects/*}"
history="$target/projects/$(basename "$(dirname "$src")")/$id.jsonl"
if [ "$from" = "$target" ]; then
	if [ -n "$pending" ]; then
		moved_at="$(jq -r '.moved_at' <<< "$pending")"
		from="$(jq -r '.from_seat // empty' <<< "$pending")"
	elif [ -n "$adopt" ]; then
		moved_at=0 from=""
		for d in "$HOME/.claude-work" "$HOME"/.claude-work-[0-9]*; do
			for t in "$d"/projects/*/"$id".jsonl.moved-to-*; do [ -f "$t" ] && from="${t%/projects/*}"; done
		done
	else
		die "it is already on seat $seat; resume: $(resume_cmd "$cwd" "$id")"
	fi
else
	moved_at="$(date +%s)"
	dest="$(dirname "$history")"
	mkdir -p "$dest" || die "could not create $dest"
	mv "$src" "$history" || die "could not move the transcript to $dest"
	if [ -d "$(dirname "$src")/$id" ]; then
		if [ -e "$dest/$id" ]; then
			say "note: $dest/$id already exists; its directory stays at $(dirname "$src")/$id"
		else
			mv "$(dirname "$src")/$id" "$dest/$id" || say "note: could not move $(dirname "$src")/$id"
		fi
	fi
	if [ -d "$from/file-history/$id" ] && [ ! -e "$target/file-history/$id" ]; then
		if ! { mkdir -p "$target/file-history" && mv "$from/file-history/$id" "$target/file-history/$id" 2> /dev/null; }; then
			say "note: could not move its file history"
		fi
	fi
	session_aliases_update '.pending[$id] = {seat: $seat, from_seat: $from, history: $h, moved_at: ($at | tonumber)}' \
		--arg id "$id" --arg seat "$target" --arg from "$from" --arg h "$history" --arg at "$moved_at" \
		|| say "note: could not record the move as pending in $SESSION_ALIASES_FILE"
	say "moved ${name:-$id} ($id) from $(seat_label "$from") to $(seat_label "$target"): $history"
fi
[ -n "$cwd" ] || cwd="$(jq -r 'select(.cwd != null) | .cwd' "$history" 2> /dev/null | head -n 1)"

# --- 3 and 4. the resume, and which session came up ---

# The newest transcript on the target seat made since <epoch> whose records
# are forkedFrom <id>: Claude Code's copy of it. Made since, by birth time
# where the file system keeps one, so a /branch of it from before is not
# taken for the copy.
marker="$(mktemp)"
trap 'rm -f "$marker"' EXIT
birth_of() { stat -c %W "$1" 2> /dev/null || stat -f %B "$1" 2> /dev/null; }
find_fork() { # id since
	local f b best="" best_b=-1
	perl -e 'utime $ARGV[0], $ARGV[0], $ARGV[1]' "$2" "$marker" 2> /dev/null
	while IFS= read -r f; do
		[ "$(basename "$f" .jsonl)" != "$1" ] || continue
		b="$(birth_of "$f")"
		[[ "$b" =~ ^[0-9]+$ ]] || b=0
		[ "$b" = 0 ] || [ "$b" -ge "$2" ] || continue
		head -n 50 "$f" | jq -R -r 'fromjson? | .forkedFrom.sessionId? // empty' 2> /dev/null | grep -qx "$1" || continue
		[ "$b" -lt "$best_b" ] || { best="$f"; best_b="$b"; }
	done < <(find "$target/projects" -mindepth 2 -maxdepth 2 -name '*.jsonl' -newer "$marker" 2> /dev/null)
	printf '%s' "$best"
}

if [ -n "$adopt" ]; then
	fork=""
	for t in "$target"/projects/*/"$adopt".jsonl; do [ -f "$t" ] && fork="$t"; done
	[ -n "$fork" ] || die "no transcript for $adopt on seat $seat"
	head -n 50 "$fork" | jq -R -r 'fromjson? | .forkedFrom.sessionId? // empty' 2> /dev/null | grep -qx "$id" \
		|| die "$adopt is not a copy of $id (its records are not forkedFrom it)"
else
	fork="$(find_fork "$id" "$moved_at")"
fi
if [ -z "$fork" ] && ! on_target_live "$id"; then
	if [ -z "$desk" ]; then
		say "resume: $(resume_cmd "$cwd" "$id")"
		say "then run this again to finish the move (name, follow list, queue, alias)"
		exit 4
	fi
	# The terminal's shell, once nothing named claude runs under it.
	shell_pid="$(desk_surface list < /dev/null 2> /dev/null | jq -r --arg d "$desk" '.[]? | select(.id == $d) | .pid // empty' 2> /dev/null)"
	[[ "$shell_pid" =~ ^[0-9]+$ ]] || die "the desk has no terminal $desk; resume: $(resume_cmd "$cwd" "$id")"
	claude_under() {
		restartable_procs && awk -v p="$shell_pid" '$2 == p { print $3 }' <<< "$procs" | grep -Eq '(^|/)claude$'
	}
	until_s=$((SECONDS + 15))
	while claude_under && [ "$SECONDS" -lt "$until_s" ]; do sleep 0.25; done
	! claude_under || die "claude still runs in desk terminal $desk; resume: $(resume_cmd "$cwd" "$id")"
	sleep 0.5
	keys() { desk_surface keys --id "$desk" --data "$(jq -cn --arg s "$1" '$s')" < /dev/null > /dev/null 2>&1; }
	keys $'\003' || die "could not type into desk terminal $desk; resume: $(resume_cmd "$cwd" "$id")"
	sleep 0.3
	keys " cd $(restartable_shq "$cwd") && CLAUDE_CONFIG_DIR=$(restartable_shq "$target") claude$(name_flag) --resume $id"$'\r' \
		|| die "could not type the resume into desk terminal $desk; resume: $(resume_cmd "$cwd" "$id")"
	say "resuming it in desk terminal $desk"
		# Claude Code's two dialogs on a session another account or
	# organization started, answered a key at a time from what the screen
	# shows: down to "Copy to ... and continue", then up to "Continue".
	told="" steps=0 scr=""
	answer_dialog() {
		local sel want key
		sel="$(grep -F '❯' <<< "$scr" | tail -n 1)"
		if grep -q 'Copy this session to' <<< "$scr"; then
			want='❯ Continue *$' key=$'\033[A'
		else
			want='❯ Copy to .* and continue' key=$'\033[B'
		fi
		if grep -Eq "$want" <<< "$sel"; then key=$'\r'; fi
		keys "$key"
	}
	until_s=$((SECONDS + WAIT))
	while [ "$SECONDS" -lt "$until_s" ]; do
		fork="$(find_fork "$id" "$moved_at")"
		[ -z "$fork" ] || break
		scr="$(desk_surface screen --id "$desk" < /dev/null 2> /dev/null)"
		if grep -Eq 'This session belongs to another|Copy this session to|Continue this session as' <<< "$scr"; then
			if [ -z "$told" ]; then
				say "Claude Code asks which account continues it: choosing \"Copy to ... and continue\" in desk terminal $desk"
				told=1
			fi
			steps=$((steps + 1))
			if [ "$steps" -le 12 ]; then
				answer_dialog
			elif [ "$steps" -eq 13 ]; then
				say "could not find that choice: choose it in desk terminal $desk; waiting"
			fi
		elif tail -n 1 <<< "$scr" | jq -e '.state == "idle"' > /dev/null 2>&1; then
			refresh
			! on_target_live "$id" || break
		fi
		sleep "$POLL"
	done
	if [ -z "$fork" ] && ! on_target_live "$id"; then
		say "no resumed session seen on $(seat_label "$target") within ${WAIT}s; look at desk terminal $desk, then run this again to finish the move"
		exit 4
	fi
fi

# --prompt: typed once the session sits idle at an empty prompt in the desk.
type_prompt() { # session id
	[ -n "$prompt" ] || return 0
	local sid=$1 pdesk
	if [[ "$prompt" =~ [[:cntrl:]] ]] || ! desk_surface_running "$sid"; then
		say "the prompt was not typed (the desk does not host it, or it holds a control character)"
		return 0
	fi
	pdesk="$desk_surface_id"
	at_prompt() {
		desk_surface screen --id "$pdesk" < /dev/null 2> /dev/null | tail -n 1 \
			| jq -e '.state == "idle" and .box.empty == true' > /dev/null 2>&1
	}
	until_s=$((SECONDS + WAIT))
	until at_prompt || [ "$SECONDS" -ge "$until_s" ]; do sleep "$POLL"; done
	# Text and Enter go as two writes: in one, a long text arrives as a paste
	# and the Enter becomes a line break in the box.
	if at_prompt && desk_surface keys --id "$pdesk" --data "$(jq -cn --arg s "$prompt" '$s')" < /dev/null > /dev/null 2>&1 \
		&& sleep 1 && desk_surface keys --id "$pdesk" --data '"\r"' < /dev/null > /dev/null 2>&1; then
		say "typed the prompt"
	else
		say "the prompt was not typed (not idle at an empty prompt within ${WAIT}s)"
	fi
}

if [ -z "$fork" ]; then
	session_aliases_update 'del(.pending[$id])' --arg id "$id" > /dev/null 2>&1
	say "resumed as itself on $(seat_label "$target"): nothing else to carry over"
	type_prompt "$id"
	exit 0
fi
new="$(basename "$fork" .jsonl)"
say "Claude Code copied it to a new id: $new (the old id's transcript is the history, at $history)"

# --- 5. the name, what is keyed by id, the alias ---

refresh
named() { [ "$(field "$new" '.name')" = "$name" ] && [ "$(field "$new" '.name_source')" = user ]; }
if [ -n "$name" ] && ! named; then
	if [[ "$name" =~ [[:cntrl:]] ]]; then
		say "name it by hand: /rename $name"
	elif desk_surface_running "$new"; then
		ndesk="$desk_surface_id"
		ready() {
			[ "$(field "$new" '.live')" = true ] && [ "$(field "$new" '.status')" = idle ] \
				&& desk_surface screen --id "$ndesk" < /dev/null 2> /dev/null | tail -n 1 \
				| jq -e '.state == "idle" and .box.empty == true' > /dev/null 2>&1
		}
		until_s=$((SECONDS + WAIT))
		until ready || [ "$SECONDS" -ge "$until_s" ]; do sleep "$POLL"; refresh; done
		if ready && desk_surface keys --id "$ndesk" --data "$(jq -cn --arg s "/rename $name"$'\r' '$s')" < /dev/null > /dev/null 2>&1; then
			until_s=$((SECONDS + 15))
			until named || [ "$SECONDS" -ge "$until_s" ]; do sleep "$POLL"; refresh; done
			if named; then say "named it $name"; else say "typed /rename $name, but the reader does not show the name yet"; fi
		else
			say "it was not idle at an empty prompt within ${WAIT}s; name it by hand: /rename $name"
		fi
	else
		say "name it: /rename $name"
	fi
fi

# The follow list, the follow pass's state and the session queue
# (desk-lib/follow.sh's desk_session_rekey says how).
desk_session_rekey "$id" "$new"

session_aliases_update '.aliases[$o] = {id: $n, kind: "moved", seat: $seat, transcript: $t, history: $h, from_seat: $from, at: $at} | del(.pending[$o])' \
	--arg o "$id" --arg n "$new" --arg seat "$target" --arg t "$fork" --arg h "$history" --arg from "$from" \
	--arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
	|| die "could not record the alias $id -> $new in $SESSION_ALIASES_FILE"
say "alias: $id -> $new (session-status.sh resolve $id gives the new one)"
type_prompt "$new"
