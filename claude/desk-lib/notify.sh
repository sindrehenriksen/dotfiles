#!/usr/bin/env bash
# A desktop notification, for what has to reach the user outside any
# session. Sourced by desk-run; needs nothing else from desk-lib.
set -u

# desk_notify <title> <text> [urgent]: shows it, best effort, and returns
# whether it could be handed over. $DESK_NOTIFY_BIN, given the title and
# the text, replaces it. On Linux through notify-send, `urgent` making it
# critical, which GNOME leaves on screen until it is dismissed. On macOS
# through Hammerspoon, whose notification stays in Notification Center
# (and on screen when its notifications are set to Alerts), else through
# osascript.
desk_notify() {
	if [ -n "${DESK_NOTIFY_BIN:-}" ]; then
		"$DESK_NOTIFY_BIN" "$1" "$2"
		return
	fi
	if [ -r /proc/stat ]; then
		notify-send --app-name=desk ${3:+--urgency=critical} "$1" "$2" > /dev/null 2>&1
		return
	fi
	# shellcheck source=../../hammerspoon/hs-call.sh
	declare -F run_hs > /dev/null || source "$(dirname "${BASH_SOURCE[0]}")/../../hammerspoon/hs-call.sh"
	run_hs "hs.notify.new({title = $(lua_string "$1"), informativeText = $(lua_string "$2"), withdrawAfter = 0}):send(); return true" > /dev/null 2>&1 \
		|| osascript -e 'on run argv' -e 'display notification (item 2 of argv) with title (item 1 of argv)' -e 'end run' "$1" "$2" > /dev/null 2>&1
}
