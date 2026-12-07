#!/usr/bin/env bash
# Telling the user a Claude Code login is about to end, or has (docs/desk.md,
# "Login expiry"). A claude.ai login ends on a fixed date, and a session
# running past it stops quietly, desk's own sends included. Sourced by
# desk-run, after model-call.sh, brief.sh and notify.sh. When a login ends
# is read by claude/login-expiry.sh alone, the reading the status line's
# countdown uses too, and its cache is theirs to share.
set -u

DESK_LOGIN_EXPIRY_BIN="$DESK_REPO_DIR/claude/login-expiry.sh"
DESK_LOGIN_MARKER="[desk-login]"
# A check lock older than this is a run that died.
DESK_LOGIN_LOCK_STALE_MIN=10

# desk_login_read [--now] <config dir>: login-expiry.sh's line for the dir,
# "<state> <end|-> [<why>]", any lookup made with desk's own claude.
desk_login_read() {
	local out
	out="$(LOGIN_EXPIRY_CLAUDE_BIN="$DESK_CLAUDE_BIN" LOGIN_EXPIRY_NOW="${DESK_NOW:-}" "$DESK_LOGIN_EXPIRY_BIN" "$@" 2> /dev/null)"
	printf '%s\n' "${out:-unknown - login-expiry.sh gave no answer}"
}

_desk_login_dir_label() { printf '%s' "${1/#$HOME/\~}"; }

# _desk_login_time <epoch>: as the user's clock shows it, "Fri 4 Dec 14:03 CET".
_desk_login_time() {
	if desk_is_linux; then
		date -d "@$1" '+%a %e %b %H:%M %Z'
	else
		date -r "$1" '+%a %e %b %H:%M %Z'
	fi | tr -s ' '
}

# _desk_login_left <epoch>: how far off it is, "in 3 days".
_desk_login_left() {
	local left=$(($1 - $(desk_now))) n unit
	if [ "$left" -ge 86400 ]; then
		n=$((left / 86400)) unit=day
	elif [ "$left" -ge 3600 ]; then
		n=$((left / 3600)) unit=hour
	else
		printf 'within the hour'
		return
	fi
	[ "$n" -eq 1 ] || unit="${unit}s"
	printf 'in %s %s' "$n" "$unit"
}

# desk_login_line <config dir> <state> <end> [<why>]: one sentence on that
# login, for a state worth telling the user about.
desk_login_line() {
	local d end="$3" why="${4:-}"
	d="$(_desk_login_dir_label "$1")"
	case "$2" in
		soon) printf '%s: the login ends %s, %s.' "$d" "$(_desk_login_time "$end")" "$(_desk_login_left "$end")" ;;
		expired) printf '%s: the login ended %s.' "$d" "$(_desk_login_time "$end")" ;;
		out) printf '%s: not logged in.' "$d" ;;
		*) printf '%s: when the login ends could not be read (%s), so there is no warning before it does.' "$d" "${why:-no reason given}" ;;
	esac
}

# desk_login_cause <config dir>: the likely cause of a send under that dir
# failing, as far as its login tells, read now.
desk_login_cause() {
	local state end why d
	read -r state end why <<< "$(desk_login_read --now "$1")"
	d="$(_desk_login_dir_label "$1")"
	case "$state" in
		expired) printf 'Likely cause: the login of %s ended %s. /login in a session of that account renews it.' "$d" "$(_desk_login_time "$end")" ;;
		out) printf 'Likely cause: %s is not logged in. /login in a session of that account logs it in.' "$d" ;;
		unknown) printf 'Cause unknown: when the login of %s ends could not be read (%s).' "$d" "$why" ;;
		*) printf 'Cause unknown.' ;;
	esac
}

# _desk_login_send <pass> <config> <message file>: the message to the
# central session, as a brief goes (desk_follow_send), with the first
# brief's `send`. Returns 0 only for a confirmed send: one that ran
# unconfirmed may not have landed, so it does not count as telling the user.
_desk_login_send() {
	local pass="$1" config="$2" msg="$3" central send="" name work result first
	central="$(jq -r '.central_session // empty' <<< "$config")"
	first="$(desk_brief_passes "$config" | head -n1)"
	[ -z "$first" ] || send="$(jq -c --arg p "$first" '.passes[$p].brief.send // empty' <<< "$config")"
	if [ -z "$central" ] || [ -z "$send" ]; then
		desk_log "$pass" "login check: no central_session or send configured — not sent to the central session"
		return 1
	fi
	if ! name="$(desk_follow_address "$central")"; then
		desk_log "$pass" "login check: the central session cannot be addressed ($name) — not sent to it"
		return 1
	fi
	work="$(desk_scratch_dir "$pass-login-check")"
	if ! cp "$DESK_LIB_DIR/deny-unlisted-tool.sh" "$work/deny-unlisted-tool.sh" 2> /dev/null; then
		desk_log "$pass" "login check: couldn't copy the deny hook — not sending"
		rm -rf "$work"
		return 1
	fi
	result="$(DESK_DENY_HOOK_SCRIPT="$work/deny-unlisted-tool.sh" desk_follow_send "$pass" "$send" "$name" "$msg" "$work" "$(desk_follow_seat "$central")")"
	rm -rf "$work"
	case "${result%%$'\t'*}" in
		confirmed)
			desk_log "$pass" "login check: sent to $name"
			return 0
			;;
		unconfirmed) desk_log "$pass" "login check: the send to $name ran but was not confirmed (${result#*$'\t'})" ;;
		*) desk_log "$pass" "login check: the send to $name failed (${result#*$'\t'})" ;;
	esac
	return 1
}

# desk_login_check <pass> <config> <check config>: once a day per config
# dir, tells the user each login of `config_dirs` (default: the one desk
# runs under) that ends within the week, has ended, is logged out, or
# whose end cannot be read: one message to the central session and one
# desktop notification, saying it comes from a scheduled check. A dir is
# done for the day once the message was confirmed or the notification
# shown; otherwise the next run tries again. desk-run calls it on every
# pass when the config has `login_check`; it never fails the pass.
desk_login_check() {
	local pass="$1" config="$2" lc="$3" lock d key stamp today state end why
	local -a dirs=() lines=() keys=()
	mapfile -t dirs < <(jq -r '.config_dirs // [] | .[] | strings' <<< "$lc")
	[ "${#dirs[@]}" -gt 0 ] || dirs=("${CLAUDE_CONFIG_DIR:-$HOME/.claude}")
	mkdir -p "$DESK_STATE_DIR/login-warned" 2> /dev/null
	lock="$DESK_STATE_DIR/login-check.lock"
	if [ -d "$lock" ] && [ -n "$(find "$lock" -maxdepth 0 -mmin +"$DESK_LOGIN_LOCK_STALE_MIN" 2> /dev/null)" ]; then
		rmdir "$lock" 2> /dev/null
	fi
	if ! mkdir "$lock" 2> /dev/null; then
		desk_log "$pass" "login check: another run is checking — skipped"
		return 0
	fi
	today="$(if desk_is_linux; then date -d "@$(desk_now)" +%F; else date -r "$(desk_now)" +%F; fi)"
	for d in "${dirs[@]}"; do
		d="${d/#\~/$HOME}"
		key="$(basename "${d%/}")"
		stamp="$DESK_STATE_DIR/login-warned/$key"
		[ "$(cat "$stamp" 2> /dev/null)" = "$today" ] && continue
		read -r state end why <<< "$(desk_login_read "$d")"
		case "$state" in ok | none) continue ;; esac
		# The cached reading may predate a /login.
		read -r state end why <<< "$(desk_login_read --now "$d")"
		case "$state" in ok | none) continue ;; esac
		lines+=("$(desk_login_line "$d" "$state" "$end" "$why")")
		keys+=("$key")
		desk_log "$pass" "login check: $key is $state"
	done
	if [ "${#lines[@]}" -gt 0 ]; then
		local work msg went=""
		work="$(desk_scratch_dir "$pass-login-message")"
		msg="$work/message.txt"
		{
			printf '%s Sent by desk'"'"'s daily login check, not typed by the user.\n\n' "$DESK_LOGIN_MARKER"
			printf -- '- %s\n' "${lines[@]}"
			printf '\n/login in a session of that account renews its login. Until then this comes once a day. Bring it to the user.\n'
		} > "$msg"
		_desk_login_send "$pass" "$config" "$msg" && went=1
		if desk_notify "Claude Code login (desk's daily check)" \
			"$(printf '%s\n' "${lines[@]}")
/login in a session of that account renews it."; then
			went=1
		else
			desk_log "$pass" "login check: the desktop notification could not be shown"
		fi
		rm -rf "$work"
		if [ -n "$went" ]; then
			for key in "${keys[@]}"; do printf '%s\n' "$today" > "$DESK_STATE_DIR/login-warned/$key"; done
		else
			desk_log "$pass" "login check: nothing reached the user — the next run tries again"
		fi
	fi
	rmdir "$lock" 2> /dev/null
	return 0
}
