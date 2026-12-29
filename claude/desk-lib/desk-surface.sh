# shellcheck shell=bash
# The desk surface (desk-surface/ in this repo: one window over Claude Code
# sessions hosted in ptys, desk-surface/README.md) asked before a session
# tool acts on a Ghostty tab: a session the desk hosts has no tab, and is
# restarted, shown or brought back there instead.
#
#   desk_surface_where <session-id>
#       0 when a desk has the session, setting desk_surface_dir (which
#       desk, by its state dir; there can be a second), desk_surface_id (its
#       id there) and desk_surface_state: running, or stopped (its holder went,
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
#       desk-surface/cli.mjs with those arguments, on the desk the last
#       desk_surface_where found: an id means nothing in another.
#
# $DESK_SURFACE_CLI replaces the command (tests). Before a session is found,
# the desk is cli.mjs's own default, or $DESK_SURFACE_DIR.

DESK_SURFACE_ROOT="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/../../desk-surface" 2> /dev/null && pwd)"

desk_surface_dir=""

desk_surface() {
	local -x DESK_SURFACE_DIR="${desk_surface_dir:-${DESK_SURFACE_DIR:-}}"
	if [ -n "${DESK_SURFACE_CLI:-}" ]; then
		"$DESK_SURFACE_CLI" "$@"
		return
	fi
	[ -n "$DESK_SURFACE_ROOT" ] && [ -f "$DESK_SURFACE_ROOT/cli.mjs" ] && command -v node > /dev/null || return 127
	node "$DESK_SURFACE_ROOT/cli.mjs" "$@"
}

desk_surface_where() {
	desk_surface_id="" desk_surface_state="" desk_surface_dir=""
	local out
	out="$(desk_surface where --session "$1" 2> /dev/null < /dev/null)" || return 1
	IFS=$'\t' read -r desk_surface_id desk_surface_state desk_surface_dir <<< "$out"
	[ -n "$desk_surface_id" ]
}

desk_surface_running() {
	desk_surface_where "$1" && [ "$desk_surface_state" = running ]
}
