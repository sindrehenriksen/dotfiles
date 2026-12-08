# shellcheck shell=bash
# The desk surface (desk-surface/ in this repo: one window over Claude Code
# sessions hosted in ptys, desk-surface/README.md) asked before a session
# tool acts on a Ghostty tab: a session the desk hosts has no tab, and is
# restarted, shown or brought back there instead.
#
#   desk_surface_where <session-id>
#       0 when the desk has the session, setting desk_surface_id (its desk
#       id) and desk_surface_state: running, or stopped (its holder went,
#       or the machine restarted; `cli.mjs restore` brings it back). 1 when
#       it does not, or cannot be asked (no node, no desk running and no
#       restore file).
#   desk_surface_running <session-id>
#       0 when the desk runs the session now (desk_surface_where, running),
#       which is the only answer a tool acts on in the desk's place. A
#       stopped record outlives `cli.mjs stop` and a crash nobody restored,
#       and the session may since have been resumed in a tab, so it says
#       nothing of where the session runs.
#   desk_surface <args>...
#       desk-surface/cli.mjs with those arguments.
#
# $DESK_SURFACE_CLI replaces the command (tests). The desk's state dir is
# its own default, or $DESK_SURFACE_DIR.

DESK_SURFACE_ROOT="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/../../desk-surface" 2> /dev/null && pwd)"

desk_surface() {
	if [ -n "${DESK_SURFACE_CLI:-}" ]; then
		"$DESK_SURFACE_CLI" "$@"
		return
	fi
	[ -n "$DESK_SURFACE_ROOT" ] && [ -f "$DESK_SURFACE_ROOT/cli.mjs" ] && command -v node > /dev/null || return 127
	node "$DESK_SURFACE_ROOT/cli.mjs" "$@"
}

desk_surface_where() {
	desk_surface_id="" desk_surface_state=""
	local out
	out="$(desk_surface where --session "$1" 2> /dev/null < /dev/null)" || return 1
	IFS=$'\t' read -r desk_surface_id desk_surface_state <<< "$out"
	[ -n "$desk_surface_id" ]
}

desk_surface_running() {
	desk_surface_where "$1" && [ "$desk_surface_state" = running ]
}
